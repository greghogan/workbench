import { tmpdir } from "node:os";
import { join } from "node:path";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { expect, test } from "vitest";
import { verifyCountRelease } from "../../../../scripts/standalone-count-release.mts";

test.skipIf(process.platform === "win32")(
  "relocation runs all protocols with empty homes and rejects a dependency outside the release",
  () => {
    const root = mkdtempSync(join(tmpdir(), "wb verify-"));
    try {
      const bin = join(root, "bin");
      mkdirSync(bin);
      const ok =
        '#!/bin/sh\n[ "$HOME" = "$PWD" ] && exit 4\n[ -z "$WORKBENCH_BUILD_DIR" ] || exit 5\ncase "$1" in\n  "one two three") echo \'{"words":3}\';;\n  *) echo \'{"words":0}\';;\n esac\n';
      const output = join(bin, "workbench-count");
      writeFileSync(
        output,
        ok.replace('case "$1"', 'if [ "$#" = 0 ];then echo "usage: workbench-count TEXT" >&2;exit 1;fi\ncase "$1"'),
        { mode: 0o700 },
      );
      expect(() => {
        verifyCountRelease("haskell", root);
        verifyCountRelease("zig", root);
      }).not.toThrow();
      writeFileSync(output, "#!/bin/sh\nexit 4\n");
      expect(() => {
        verifyCountRelease("haskell", root);
      }).toThrow();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
);

test.skipIf(process.platform === "win32")("a release cannot use a working symlink into the checkout", () => {
  const root = mkdtempSync(join(tmpdir(), "wb-links-"));
  try {
    const payload = join(root, "payload");
    mkdirSync(payload);
    writeFileSync(join(root, "compiler"), "local");
    symlinkSync("../compiler", join(payload, "workbench-count"));
    expect(() => {
      verifyCountRelease("nim", payload);
    }).toThrow(/outside|escapes/);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});
