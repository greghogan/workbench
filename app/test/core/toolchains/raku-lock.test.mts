import { describe, expect, it } from "vitest";
import {
  assertRakuIdentity,
  orderRakuDependencies,
  type RakuMetadata,
} from "../../../src/core/toolchains/raku-lock.mjs";

function distribution(name: string, depends: readonly string[] = [], provides: readonly string[] = []): RakuMetadata {
  return { name, depends, provides, auth: "zef:example", api: "1", version: "1.0" };
}

function order(root: RakuMetadata, locked: RakuMetadata[]) {
  return orderRakuDependencies(
    root,
    locked,
    (version, constraint) => version === constraint || (version === "1.0" && constraint === "0.9+"),
    (name) => name === "Test",
  ).map(({ name }) => name);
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
