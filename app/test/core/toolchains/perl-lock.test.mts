import { writePreparedTreeReceipt } from "../../../src/core/toolchains/prepared-tree.ts";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { cpanLockFile, readCpanLock } from "../../../src/core/toolchains/cpan-lock.mjs";
import {
  cpanCatalogChecksums,
  expiredCatalogSigningTime,
  verifyCpanCatalogDigest,
} from "../../../src/core/toolchains/acquisition/artifact-signatures.ts";
import {
  cleanPerlEnvironment,
  cpanInstallationReady,
  verifyCpanInstallation,
} from "../../../src/core/toolchains/perl-manager.ts";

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
  const checksums = cpanCatalogChecksums(catalog, author);
  expect([...checksums]).toEqual([["JSON-XS-4.06.tar.gz", sha256]]);
  verifyCpanCatalogDigest(checksums, json, sha256);
  expect(() => {
    verifyCpanCatalogDigest(checksums, json, "b".repeat(64));
  }).toThrow("does not match the locked archive");
  expect(cpanCatalogChecksums(catalog, "P/PE/PETDANCE").size).toBe(0);
});

test("a retired PAUSE key is retried at signing time only when today's verifier reports no rejection", () => {
  const expired = "[GNUPG:] EXPKEYSIG 123456789ABCDEF0 PAUSE\n[GNUPG:] VALIDSIG FINGERPRINT 2020-01-01 1577836800 0 4";
  expect(expiredCatalogSigningTime(expired, 1_700_000_000)).toBe("1577836800");
  expect(expiredCatalogSigningTime("[GNUPG:] GOODSIG KEY PAUSE", 1_700_000_000)).toBeUndefined();
  expect(() => expiredCatalogSigningTime(expired, 1_577_836_800)).toThrow("historical checksum catalog");
  for (const failure of ["REVKEYSIG", "BADSIG", "EXPSIG"])
    expect(() => expiredCatalogSigningTime(`${expired}\n[GNUPG:] ${failure} KEY`, 1_700_000_000)).toThrow(
      "historical checksum catalog",
    );
});

test("preparation detects missing files even when the Perl library directory still exists", async () => {
  const root = mkdtempSync(join(tmpdir(), "workbench-cpan-repair-"));
  try {
    const library = join(root, "local", "lib", "perl5");
    mkdirSync(library, { recursive: true });
    const module = join(library, "Example.pm");
    writeFileSync(module, "1;\n");
    await writePreparedTreeReceipt(join(root, ".workbench-cpan"), join(root, "local"), sha256);
    expect(await verifyCpanInstallation(root, sha256, "shape")).toBe(true);
    expect(await verifyCpanInstallation(root, "b".repeat(64), "shape")).toBe(false);
    rmSync(module);
    expect(await verifyCpanInstallation(root, sha256, "shape")).toBe(false);
    rmSync(library, { recursive: true });
    expect(cpanInstallationReady(root, sha256)).toBe(false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("Perl checks ignore inherited module paths and startup options", () => {
  expect(
    cleanPerlEnvironment({ PERLLIB: "parent", Perl5lib: "parent", PERL5OPT: "-MParent", TEMP: "scratch" }),
  ).toEqual({
    TEMP: "scratch",
  });
});
