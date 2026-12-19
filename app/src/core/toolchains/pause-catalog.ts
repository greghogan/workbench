import { mapWork } from "../execution/checks/work-admission.mjs";
import type { InheritedWindowsJob } from "../runtime/windows-process.mjs";
import {
  cpanCatalogChecksums,
  cpanCatalogTrust,
  verifyCpanCatalogDigest,
  withClearSignedCatalogVerifier,
} from "./acquisition/artifact-signatures.js";

/** Authenticate each author's catalog once before downloading its pinned archives. */
export async function verifyPauseArchives(
  distribution: string,
  entries: Iterable<readonly [string, { sha256: string }]>,
  signal: AbortSignal,
  inheritedWindowsJob?: InheritedWindowsJob,
): Promise<void> {
  const authors = new Map<string, [string, { sha256: string }][]>();
  for (const [path, asset] of entries) {
    const author = path.slice(0, path.lastIndexOf("/"));
    const archives = authors.get(author);
    if (archives) archives.push([path, asset]);
    else authors.set(author, [[path, asset]]);
  }
  if (!authors.size) return;
  const trust = cpanCatalogTrust(distribution);
  await withClearSignedCatalogVerifier(
    trust.keys,
    trust.signers,
    signal,
    true,
    async (verify) => {
      await mapWork([...authors], { capacity: 4, signal }, async ([author, archives]) => {
        const catalog = await verify({ url: `https://cpan.metacpan.org/authors/id/${author}/CHECKSUMS` });
        const checksums = cpanCatalogChecksums(catalog, author);
        for (const [path, asset] of archives) verifyCpanCatalogDigest(checksums, path, asset.sha256);
      });
    },
    inheritedWindowsJob,
  );
}
