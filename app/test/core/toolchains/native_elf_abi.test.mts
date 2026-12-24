import { expect, test } from "vitest";
import { readElfAbi } from "../../../src/core/toolchains/native/native-elf-abi.ts";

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
