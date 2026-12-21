import { expect, test } from "vitest";
import {
  abiPrefix,
  nativeAbiBaseline,
  nativeAbiChanges,
  readElfAbi,
} from "../../../src/core/toolchains/native/native-elf-abi.ts";

test("retains unversioned libraries and groups required symbol versions by provider", () => {
  const output = `
  0x0000000000000001 (NEEDED)             Shared library: [libxml2.so.2]
  0x0000000000000001 (NEEDED)             Shared library: [libc.so.6]
  0x0000000000000001 (NEEDED)             Shared library: [libatomic.so.1]
  0x000000000000000e (SONAME)             Library soname: [libfixture.so.1]
  0x000000000000001d (RUNPATH)            Library runpath: [$ORIGIN/../lib]
Version definition section '.gnu.version_d' contains 1 entry:
  000000: Rev: 1  Flags: BASE  Index: 1  Cnt: 1  Name: libfixture.so.1
Version needs section '.gnu.version_r' contains 2 entries:
  000000: Version: 1  File: libxml2.so.2  Cnt: 1
  0x0010:   Name: LIBXML2_2.6.0  Flags: none  Version: 3
  0x0020: Version: 1  File: libc.so.6  Cnt: 2
  0x0030:   Name: GLIBC_2.34  Flags: none  Version: 4
  0x0040:   Name: GLIBC_2.17  Flags: none  Version: 2
`;
  expect(readElfAbi(output)).toEqual({
    needed: ["libatomic.so.1", "libc.so.6", "libxml2.so.2"],
    soname: "libfixture.so.1",
    runpath: "$ORIGIN/../lib",
    versions: {
      "libc.so.6": ["GLIBC_2.17", "GLIBC_2.34"],
      "libxml2.so.2": ["LIBXML2_2.6.0"],
    },
  });
});

test("version definitions do not leak into the last required library", () => {
  const output = [
    "Version needs section '.gnu.version_r' contains 1 entry:",
    "  000000: Version: 1 File: libc.so.6 Cnt: 1",
    "  0x0010: Name: GLIBC_2.29 Flags: none Version: 3",
    "Version definition section '.gnu.version_d' contains 1 entry:",
    "  0x0000: Name: PROVISION_1 Flags: none Version: 1",
  ].join("\n");
  expect(readElfAbi(output).versions).toEqual({ "libc.so.6": ["GLIBC_2.29"] });
});

test("ABI changes belong to the importing file, provider, platform, and prior archive", () => {
  const pin = { platform: "linux-x64", tool: "llvm", version: "1", sha256: "a".repeat(64) };
  const prior = { path: "bin/clang", needed: ["libc.so.6"], versions: { "libc.so.6": ["GLIBC_2.17"] } };
  const row = abiPrefix + JSON.stringify({ ...pin, components: [prior] });
  const baseline = nativeAbiBaseline("qualifying\n" + row + "\n" + row, pin.platform);
  const next = {
    ...prior,
    needed: [...prior.needed, "libxml2.so.2"],
    versions: { "libc.so.6": ["GLIBC_2.17", "GLIBC_2.28"] },
  };
  expect(nativeAbiChanges(baseline, "llvm", [prior])).toMatchObject({ additions: [] });
  expect(nativeAbiChanges(baseline, "llvm", [next])).toEqual({
    version: "1",
    sha256: pin.sha256,
    additions: [
      { path: prior.path, libraries: ["libxml2.so.2"], symbols: [{ library: "libc.so.6", versions: ["GLIBC_2.28"] }] },
    ],
  });
  expect(() => nativeAbiBaseline(row, "linux-arm64")).toThrow(/No native ABI evidence/);
  expect(() => nativeAbiBaseline(row + "\n" + row.replace(pin.sha256, "b".repeat(64)), pin.platform)).toThrow(/single/);
});

test("ABI evidence separates installations and rejects conflicting evidence for one installation", () => {
  const component = { path: "bin/compiler", needed: [], runpath: "$ORIGIN/lib" };
  const report = (installation: string, runpath = component.runpath) =>
    abiPrefix +
    JSON.stringify({
      installation,
      platform: "linux-x64",
      tool: "compiler",
      version: "1",
      sha256: "a".repeat(64),
      components: [{ ...component, runpath }],
    });
  expect(() => nativeAbiBaseline(report("x") + "\n" + report("x", "/bad"), "linux-x64")).toThrow(/Conflicting ABI/);
  const evidence = nativeAbiBaseline(report("x") + "\n" + report("y", "/lib"), "linux-x64");
  expect(() => nativeAbiChanges(evidence, "compiler", [component])).toThrow(/single installation/);
  expect(nativeAbiChanges(evidence, "compiler", [component], "y")).toMatchObject({
    loaderChanges: [{ path: component.path, before: { runpath: "/lib" }, after: { runpath: component.runpath } }],
  });
});
