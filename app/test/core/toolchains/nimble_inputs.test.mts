import { lockChanges } from "../../../src/core/toolchains/lock-change.ts";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import {
  frozenNimbleTree,
  literalNimbleManifest,
  resolveNimbleGraph,
  type ResolvedNimbleCandidate,
} from "../../../src/core/toolchains/nimble-inputs.mts";

function candidate(name: string, version: string, requirements: ResolvedNimbleCandidate["requirements"]) {
  return {
    source: {
      name,
      revision: "a".repeat(40),
      srcDir: "src",
      url: `https://codeload.github.com/acme/${name}/tar.gz/${"a".repeat(40)}`,
      hash: "sha256-" + Buffer.alloc(32).toString("base64"),
      destination: `nimble/${name}.tar.gz`,
    },
    archiveDir: `${name}-${"a".repeat(40)}`,
    sha256: "0".repeat(64),
    repository: `https://github.com/acme/${name}`,
    sha1: "0".repeat(40),
    version,
    requirements,
  };
}

test("Nimble lock authoring resolves reviewed revisions in dependency order", () => {
  const root = literalNimbleManifest(
    "main.nimble",
    Buffer.from('version = "1.0.0"\nrequires "nim >= 2.2.12", "outer >= 1.0.0 && < 2.0.0" # ext\n'),
  );
  const packages = new Map([
    ["outer", candidate("outer", "1.2.0", [{ name: "inner", range: "== 1.1.0" }])],
    ["inner", candidate("inner", "1.1.0", [])],
  ]);
  expect(
    resolveNimbleGraph(root, packages, "2.4.4").map(({ source, dependencies }) => [source.name, dependencies]),
  ).toEqual([
    ["inner", []],
    ["outer", ["inner"]],
  ]);
  expect(() => resolveNimbleGraph(root, packages, "2.2.0")).toThrow(/does not accept version/);
  packages.set("inner", candidate("inner", "1.2.0", []));
  expect(() => resolveNimbleGraph(root, packages, "2.4.4")).toThrow(/inner.*does not accept version/);
});

test("Nimble lock authoring rejects conditional manifest code", () => {
  expect(() =>
    literalNimbleManifest(
      "main.nimble",
      Buffer.from('version = "1.0.0"\nwhen defined(windows):\n  requires "unreviewed"\n'),
    ),
  ).toThrow(/requires literal top-level metadata/);
});

test("the shared Nimble verification rejects a same-size changed source file", async () => {
  const directory = mkdtempSync(join(tmpdir(), "workbench-nimble-inputs-"));
  try {
    const entry = candidate("library", "1.0.0", []);
    const root = join(directory, entry.archiveDir);
    const file = join(root, "src", "library.nim");
    mkdirSync(join(root, "src"), { recursive: true });
    const text = "echo 1\n";
    writeFileSync(file, text);
    const sha1 = createHash("sha1").update("src/library.nim").update(text).digest("hex");
    const lock = { ...entry, sha1, dependencies: [] };
    const signal = new AbortController().signal;
    await expect(frozenNimbleTree(directory, lock, signal)).resolves.toMatchObject({ path: join(root, "src") });
    writeFileSync(file, "echo 2\n");
    await expect(frozenNimbleTree(directory, lock, signal)).rejects.toThrow(/lock checksum mismatch/);
  } finally {
    rmSync(directory, { recursive: true });
  }
});

test("refresh reports package changes in stable name order without unchanged versions", () => {
  const ref = (name: string, version = "1") => ({ name, version });
  expect(lockChanges([ref("b"), ref("c"), ref("d")], [ref("a"), ref("c", "2"), ref("d")])).toEqual([
    "a new → 1",
    "b 1 → removed",
    "c 1 → 2",
  ]);
});
