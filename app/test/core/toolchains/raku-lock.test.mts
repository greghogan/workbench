import { requirePassingTap, rakuCheckInstallation } from "../../../src/core/toolchains/raku-manager.ts";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { describe, expect, it } from "vitest";
import { assertRakuIdentity, rakuDependencyGraph, type RakuMetadata } from "../../../src/core/toolchains/raku-lock.mjs";

function distribution(name: string, depends: readonly string[] = [], provides: readonly string[] = []): RakuMetadata {
  return { name, depends, provides, auth: "zef:example", api: "1", version: "1.0" };
}

function order(root: RakuMetadata, locked: RakuMetadata[]) {
  return rakuDependencyGraph(root, locked)
    .order(
      (version, constraint) => version === constraint || (version === "1.0" && constraint === "0.9+"),
      (name) => name === "Test",
    )
    .map(({ name }) => name);
}

describe("Raku dependency locks", () => {
  it("orders build and test dependencies by their transitive module requirements", () => {
    const root = distribution("Application", ["Middle:auth<zef:example>:api<1>", "Test"]);
    const middle = distribution("Middle", ["Leaf::Module:ver<0.9+>"], ["Middle"]);
    const leaf = distribution("Leaf", [], ["Leaf::Module"]);
    expect(order(root, [middle, leaf])).toEqual(["Leaf", "Middle"]);
    expect(() => order(root, [middle])).toThrow("Middle: expected one locked provider of Leaf::Module:ver<0.9+>");
    expect(() => order(root, [middle, leaf, distribution("Extra")])).toThrow("unused distributions");
  });

  it("rejects ambiguous and cyclic graphs", () => {
    const root = distribution("Application", ["Middle"]);
    const middle = distribution("Middle", ["Leaf"]);
    const leaf = distribution("Leaf", ["Middle"]);
    expect(() => order(root, [middle, leaf])).toThrow("Raku dependency cycle at Middle");
    expect(() => order(root, [middle, distribution("Other", [], ["Middle"]), leaf])).toThrow("found 2");
  });

  it("checks archive metadata against the full locked distribution identity", () => {
    const leaf = distribution("Leaf");
    const archive = { ...leaf, url: "https://example.test/leaf.tar.gz", sha256: "a".repeat(64) };
    expect(() => {
      assertRakuIdentity(archive, leaf);
    }).not.toThrow();
    expect(() => {
      assertRakuIdentity(archive, { ...leaf, api: "2" });
    }).toThrow("different api in its archive");
  });
});

it("a producer observes runtime replacements while a mount retains its original identity", () => {
  const root = mkdtempSync(join(tmpdir(), "wb-runtime-"));
  try {
    const env = { PATH: root, WORKBENCH_RAKU_RUNTIME: "a".repeat(64) };
    for (const file of ["raku", "zef", "META6.json", "raku.lock.json"])
      writeFileSync(join(root, file), file, { mode: 0o755 });
    const current = rakuCheckInstallation(root, env);
    expect(current.runtime).not.toBe(env.WORKBENCH_RAKU_RUNTIME);
    writeFileSync(join(root, "zef"), "changed");
    expect(rakuCheckInstallation(root, env).identity).not.toBe(current.identity);
    expect(rakuCheckInstallation(root, env, current.runtime).identity).toBe(current.identity);
    writeFileSync(join(root, "raku.lock.json"), "changed");
    expect(rakuCheckInstallation(root, env, current.runtime).identity).not.toBe(current.identity);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it("recognizes namespaced core modules without weakening explicit constraints", () => {
  for (const name of ["NativeCall::Types", "Pod::To::Text"]) {
    const graph = rakuDependencyGraph(distribution("App", [name]), []);
    expect([...graph.probes.values()]).toEqual([["core", name, ""]]);
    expect(
      graph.order(
        () => false,
        () => true,
      ),
    ).toEqual([]);
    for (const spec of [":auth<zef:example>", ":api<1>", ":ver<1>"]) {
      const explicit = rakuDependencyGraph(distribution("App", [name + spec]), []);
      expect(explicit.probes.size).toBe(0);
      expect(() =>
        explicit.order(
          () => false,
          () => true,
        ),
      ).toThrow(/locked provider/);
    }
  }
});
it("orders a deeply nested frozen graph without consuming the call stack", () => {
  const lock = Array.from({ length: 5000 }, (_, i) =>
    distribution("D" + String(i), i === 4999 ? [] : ["D" + String(i + 1)]),
  );
  const names = order(distribution("App", ["D0"]), lock);
  expect(names).toHaveLength(5000);
  expect(names[0]).toBe("D4999");
});

it("requires complete passing Raku TAP even for a zero process exit", () => {
  for (const output of ["", "ok 1", "1..2\nok 1", "1..1\nnot ok 1", "Bail out!", "1..1\nok 2", "1..0"])
    expect(() => {
      requirePassingTap(output, "case");
    }).toThrow();
  for (const output of [
    "1..0 # SKIP unsupported",
    "not ok 1 # TODO deferred\n1..1",
    "    ok 1\n    1..1\nok 1 - nested\n1..1",
  ])
    requirePassingTap(output, "case");
});
