import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { cpanLockFile, readCpanLock } from "../../../src/core/toolchains/cpan-lock.mjs";
import { cpanCatalogChecksums } from "../../../src/core/toolchains/acquisition/artifact-signatures.ts";

const installer = "M/MI/MIYAGAWA/Module-CPANfile-1.1004.tar.gz";
const carton = "M/MI/MIYAGAWA/Carton-v1.0.35.tar.gz";
const json = "M/ML/MLEHMANN/JSON-XS-4.06.tar.gz";
const sha256 = "a".repeat(64);

test("the CPAN lock checks every bootstrap and snapshot archive before installation", () => {
  const root = mkdtempSync(join(tmpdir(), "workbench-cpan-lock-"));
  try {
    writeFileSync(
      join(root, "cpanfile.snapshot"),
      `# carton snapshot format: version 1.0\nDISTRIBUTIONS\n  JSON-XS-4.06\n    pathname: ${json}\n`,
    );
    const writeLock = (archives: Record<string, string>) => {
      writeFileSync(
        join(root, cpanLockFile),
        JSON.stringify({ schema_version: 1, bootstrap: [installer, carton], archives }),
      );
    };
    const bootstrap = { [installer]: sha256, [carton]: sha256 };
    writeLock(bootstrap);
    expect(() => readCpanLock(root)).toThrow(`Missing CPAN archive checksum: ${json}`);
    writeLock({ ...bootstrap, [json]: "altered" });
    expect(() => readCpanLock(root)).toThrow(`Missing CPAN archive checksum: ${json}`);
    writeLock({ ...bootstrap, [json]: sha256 });
    expect(readCpanLock(root).archives.get(json)).toEqual({
      url: `https://cpan.metacpan.org/authors/id/${json}`,
      sha256,
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("the signed catalog must bind the archive to the exact CPAN author", () => {
  const author = "M/ML/MLEHMANN";
  const catalog = `$cksum = {
  'JSON-XS-4.06.tar.gz' => {
    'cpan_path' => '${author}',
    'sha256' => '${sha256}',
    'size' => 89273
  },
  'Copy-4.06.tgz' => {
    'cpan_path' => 'M/MI/MIYAGAWA',
    'sha256' => '${sha256}'
  }
};
__END__
`;
  expect([...cpanCatalogChecksums(catalog, author)]).toEqual([["JSON-XS-4.06.tar.gz", sha256]]);
  expect(cpanCatalogChecksums(catalog, "P/PE/PETDANCE").size).toBe(0);
});
