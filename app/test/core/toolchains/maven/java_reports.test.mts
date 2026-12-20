import { afterEach, expect, test, vi } from "vitest";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { retainJavaTestReports } from "../../../../../scripts/java-test-reports.mjs";
import { javaCoverageSummary } from "../../../../../scripts/java-coverage.mjs";

vi.mock("node:fs", async (original) => {
  const fs = await original<typeof import("node:fs")>();
  return { ...fs, renameSync: vi.fn(fs.renameSync) };
});
const actual = await vi.importActual<typeof import("node:fs")>("node:fs");
const temporary: string[] = [];

test("JaCoCo retains distinct Java and Kotlin sources in a mixed Maven package", () => {
  const xml = `<?xml version="1.0"?>
<report>
  <package name="org/example">
    <sourcefile name="Count.java"><counter type="LINE" missed="1" covered="3"/></sourcefile>
    <sourcefile name="Count.kt"><counter type="LINE" missed="2" covered="0"/></sourcefile>
  </package>
</report>`;
  const sources = ["src/main/java/org/example/Count.java", "src/main/kotlin/app/Count.kt"];
  expect(javaCoverageSummary(xml, sources)).toEqual({
    "src/main/java/org/example/Count.java": { lines: { covered: 3, total: 4 } },
    "src/main/kotlin/app/Count.kt": { lines: { covered: 0, total: 2 } },
  });
  expect(() => javaCoverageSummary(xml, sources.slice(0, 1))).toThrow(/was not staged/);
  expect(() => javaCoverageSummary(xml, [...sources, "src/main/kotlin/other/Count.kt"])).toThrow(/matches multiple/);
});

afterEach(() => {
  vi.mocked(renameSync).mockImplementation(actual.renameSync);
  for (const path of temporary.splice(0)) rmSync(path, { recursive: true, force: true });
});
function fixture() {
  const root = mkdtempSync(join(tmpdir(), "workbench-java-reports-"));
  temporary.push(root);
  const reports = join(root, "build/surefire-reports");
  mkdirSync(reports, { recursive: true });
  writeFileSync(join(reports, "OldTest.xml"), '<testsuite tests="3"/>');
  const run = { role: "test", startedAt: "2026-01-01T00:00:00.000Z", status: 0, signal: null };
  retainJavaTestReports(reports, root, run);
  const destination = join(root, "coverage/surefire");
  const metadata = () =>
    JSON.parse(readFileSync(join(destination, ".workbench-run.json"), "utf8")) as {
      runId: string;
      outcome: string;
      status: number | null;
    };
  return { root, reports, run, destination, metadata };
}

test("each report set replaces its predecessor, including failing and missing runs", () => {
  const f = fixture();
  const first = f.metadata();
  expect(first.outcome).toBe("passed");
  rmSync(join(f.reports, "OldTest.xml"));
  writeFileSync(join(f.reports, "RenamedTest.xml"), '<testsuite tests="2" failures="1"/>');
  retainJavaTestReports(f.reports, f.root, { ...f.run, status: 1 });
  expect(readdirSync(f.destination).filter((name) => name.endsWith(".xml"))).toEqual(["RenamedTest.xml"]);
  const second = f.metadata();
  expect(second.outcome).toBe("failed");
  expect(second.status).toBe(1);
  expect(second.runId).not.toBe(first.runId);
  rmSync(f.reports, { recursive: true });
  retainJavaTestReports(f.reports, f.root, { ...f.run, status: null, error: "Maven could not start" });
  expect(readdirSync(f.destination)).toEqual([".workbench-run.json"]);
  expect(f.metadata().outcome).toBe("missing");
  expect(readdirSync(join(f.root, "coverage"))).toEqual(["surefire"]);
});

test("reactor failures retain their source module and test cause; diagnostics do not replace full-run reports", () => {
  const f = fixture(),
    upstream = join(f.root, "provider/target/surefire-reports"),
    xml =
      '<testsuite tests="1" errors="1"><testcase classname="example.UnixHttpTest" name="servesRequest"><error message="connection refused">socket setup failed</error></testcase></testsuite>';
  mkdirSync(upstream, { recursive: true });
  writeFileSync(join(upstream, "TEST-http.xml"), xml);
  const failures = retainJavaTestReports(join(f.root, "missing"), f.root, { ...f.run, status: 1 }, [
    { id: "http", path: "services/http", reports: upstream },
  ]);
  expect(failures).toEqual([
    "services/http: example.UnixHttpTest#servesRequest: connection refused socket setup failed",
  ]);
  expect(readFileSync(join(f.destination, "modules/http/TEST-http.xml"), "utf8")).toBe(xml);
  expect(f.metadata()).toMatchObject({ outcome: "failed", status: 1 });
  const complete = readFileSync(join(f.destination, ".workbench-run.json"));
  retainJavaTestReports(upstream, f.root, {
    ...f.run,
    role: "diagnostic",
    tests: "UnixHttpTest#servesRequest",
    status: 1,
  });
  expect(readFileSync(join(f.destination, ".workbench-run.json"))).toEqual(complete);
  expect(JSON.parse(readFileSync(join(f.root, "coverage/java-diagnostic/.workbench-run.json"), "utf8"))).toMatchObject({
    role: "diagnostic",
    tests: "UnixHttpTest#servesRequest",
    outcome: "failed",
  });
});

test("a failed report-directory replacement restores the complete previous run", () => {
  const f = fixture();
  const before = f.metadata();
  vi.mocked(renameSync).mockImplementation((from, to) => {
    if (String(from).endsWith("incoming")) throw new Error("injected publication failure");
    actual.renameSync(from, to);
  });
  expect(() => {
    retainJavaTestReports(f.reports, f.root, f.run);
  }).toThrow(/injected publication failure/);
  expect(f.metadata()).toEqual(before);
  expect(readFileSync(join(f.destination, "OldTest.xml"), "utf8")).toContain('tests="3"');
  expect(readdirSync(join(f.root, "coverage"))).toEqual(["surefire"]);
});

test("failed replacement and rollback retain the previous reports for explicit recovery", () => {
  const f = fixture();
  vi.mocked(renameSync).mockImplementation((from, to) => {
    if (String(to) === f.destination) throw new Error("injected replacement and recovery failure");
    actual.renameSync(from, to);
  });
  expect(() => {
    retainJavaTestReports(f.reports, f.root, f.run);
  }).toThrow(/previous output retained at/);
  const retained = readdirSync(join(f.root, "coverage")).find((name) => name.startsWith(".surefire-"));
  expect(retained).toBeDefined();
  expect(readFileSync(join(f.root, "coverage", retained ?? "", "previous/OldTest.xml"), "utf8")).toContain('tests="3"');
});

test("linked report output or input cannot replace retained evidence or modify another directory", () => {
  const f = fixture();
  const outside = join(f.root, "outside");
  mkdirSync(outside);
  symlinkSync(outside, join(f.reports, "linked"), process.platform === "win32" ? "junction" : "dir");
  expect(() => {
    retainJavaTestReports(f.reports, f.root, f.run);
  }).toThrow(/symbolic links/);
  expect(existsSync(join(f.destination, "OldTest.xml"))).toBe(true);
  rmSync(join(f.reports, "linked"));
  rmSync(f.destination, { recursive: true });
  symlinkSync(outside, f.destination, process.platform === "win32" ? "junction" : "dir");
  expect(() => {
    retainJavaTestReports(f.reports, f.root, f.run);
  }).toThrow(/symbolic link/);
  expect(readdirSync(outside)).toEqual([]);
});

test("coverage retains every suite and skipped reason independently of terminal diagnostics and later runs", () => {
  const f = fixture();
  for (let i = 0; i < 10; i++)
    writeFileSync(
      join(f.reports, `TEST-${String(i)}.xml`),
      '<testsuite tests="1" failures="1"><testcase name="case"><failure message="failed"/></testcase></testsuite>',
    );
  writeFileSync(
    join(f.reports, "TEST-Z.xml"),
    '<testsuite tests="1" skipped="1"><testcase name="browser"><skipped message="Chromium unavailable"/></testcase></testsuite>',
  );
  const failures = retainJavaTestReports(f.reports, f.root, {
    ...f.run,
    status: 1,
    role: "coverage",
    profiles: ["coverage", "browser"],
    jacocoSha256: "a".repeat(64),
  });
  expect(failures).toHaveLength(8);
  const run = join(f.root, "coverage/java-coverage/.workbench-run.json");
  expect(JSON.parse(readFileSync(run, "utf8"))).toMatchObject({
    profiles: ["coverage", "browser"],
    outcome: "failed",
    modules: [{ tests: 14, failures: 10, skipped: 1, skipReasons: ["browser: Chromium unavailable"] }],
  });
  const contents = readFileSync(run);
  retainJavaTestReports(join(f.root, "missing"), f.root, { ...f.run, status: 1 });
  expect(readFileSync(run)).toEqual(contents);
});
test("provider reports, malformed reports and missing coverage cannot certify a successful Maven exit", () => {
  const f = fixture();
  expect(() =>
    retainJavaTestReports(join(f.root, "missing"), f.root, f.run, [{ id: "lib", path: "lib", reports: f.reports }]),
  ).toThrow(/selected module/);
  expect(f.metadata().outcome).toBe("incomplete");
  expect(() => retainJavaTestReports(f.reports, f.root, { ...f.run, role: "coverage" })).toThrow(/fresh JaCoCo/);
  writeFileSync(join(f.reports, "bad.xml"), "<not-a-suite/>");
  expect(() => retainJavaTestReports(f.reports, f.root, f.run)).toThrow(/bad.xml/);
  expect(f.metadata().outcome).toBe("incomplete");
});
