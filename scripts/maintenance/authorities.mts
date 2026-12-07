import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { openVerificationKeyring } from "../../app/src/core/toolchains/acquisition/openpgp-keyring.ts";
import { verifiedSignatureStatus } from "../../app/src/core/review/signature-status.ts";
import { processFailure } from "../../app/src/core/runtime/process-outcome.mjs";
import { required } from "../../app/src/core/runtime/values.mjs";
import type { MaintenanceSources } from "./sources.mjs";

const fingerprint = /^[A-F0-9]{40}(?:[A-F0-9]{24})?$/;

/** A publisher's current roster is evidence. Only a reviewed checkout can grant installation authority. */
export function activeNodePublishers(document: string) {
  const inventories = [
    ...document.matchAll(/<!-- Active releasers keys -->([\s\S]+?)<!-- \/Active releasers keys -->/g),
  ];
  const block = inventories.length === 1 ? inventories[0]?.[1] : undefined;
  if (!block || block.includes("<!--")) throw new Error("Missing or ambiguous Node active release-key list");
  const fingerprints = [...block.matchAll(/\(\.\/keys\/([A-F0-9]+)\.asc\)/g)].map((match) =>
    required(match[1], "Missing fingerprint"),
  );
  if (
    !fingerprints.length ||
    fingerprints.length > 32 ||
    fingerprints.some((key) => !fingerprint.test(key)) ||
    new Set(fingerprints).size !== fingerprints.length ||
    fingerprints.length !== block.split("./keys/").length - 1
  )
    throw new Error("Invalid Node release-key inventory");
  return fingerprints.sort();
}

export function authorityChanges(active: readonly string[], local: readonly string[]) {
  const added = active.filter((key) => !local.includes(key));
  const removed = local.filter((key) => !active.includes(key));
  return [
    ...(added.length ? ["upstream only: " + added.join(", ")] : []),
    ...(removed.length ? ["local only: " + removed.join(", ")] : []),
  ].join("; ");
}

const shared = new WeakMap<MaintenanceSources, Promise<Awaited<ReturnType<typeof nodePublishers>>>>();
async function nodePublishers(sources: MaintenanceSources) {
  const id = required(
    (await sources.branch("nodejs/release-keys", "main"))[0],
    "Missing Node authority revision",
  ).version;
  if (!/^[0-9a-f]{40}$/.test(id)) throw new Error("Invalid Node authority revision");
  const authority = "https://github.com/nodejs/release-keys/tree/" + id;
  const document = await sources.githubFile("nodejs/release-keys", id, "README.md", "text/plain");
  const active = activeNodePublishers(document);
  const material = await Promise.all(
    active.map(async (key) => {
      const armor = await sources.githubFile("nodejs/release-keys", id, "keys/" + key + ".asc", "text/plain");
      if (!armor.startsWith("-----BEGIN PGP PUBLIC KEY BLOCK-----") || Buffer.byteLength(armor) > 512 * 1024)
        throw new Error("Invalid Node signing certificate at " + authority + "/keys/" + key + ".asc");
      return armor;
    }),
  );
  return { authority, active, material };
}

async function inKeyring<T>(
  material: Buffer,
  work: (home: Awaited<ReturnType<typeof openVerificationKeyring>>) => Promise<T>,
) {
  const home = await openVerificationKeyring(material, AbortSignal.timeout(60000), { name: "maintainer-authority" });
  try {
    return await work(home);
  } finally {
    home.release();
  }
}

async function primaryKeys(bytes: Buffer) {
  return inKeyring(bytes, async (home) => {
    const listed = await home.capture(["--with-colons", "--list-keys"], 512 * 1024);
    const failure = processFailure("enumerate upstream publishers", listed, { stderr: listed.stderr });
    if (failure) throw failure;
    const primary = [];
    let expectFingerprint = false;
    for (const row of listed.stdout.split("\n")) {
      const fields = row.split(":");
      if (fields[0] === "pub") expectFingerprint = true;
      else if (expectFingerprint && fields[0] === "fpr") {
        const key = required(fields[9], "Missing primary signing fingerprint");
        if (!fingerprint.test(key)) throw new Error("Unexpected publisher key identity");
        primary.push(key);
        expectFingerprint = false;
      }
    }
    if (!primary.length || expectFingerprint) throw new Error("Incomplete publisher inventory");
    return primary.sort();
  });
}

function nodeInventory(sources: MaintenanceSources) {
  let query = shared.get(sources);
  if (!query) {
    query = nodePublishers(sources);
    shared.set(sources, query);
  }
  return query;
}

// Compare complete publisher inventories independently of any selected version.
// Some publishers (notably Apache) distribute a much wider roster than we authorize.
const directories: Readonly<Record<string, string>> = {
  google: "https://dl.google.com/linux/linux_signing_key.pub",
  maven: "https://downloads.apache.org/maven/KEYS",
};
export function publisherBlocks(text: string) {
  const keys = text.match(/-----BEGIN PGP PUBLIC KEY BLOCK-----[\s\S]*?-----END PGP PUBLIC KEY BLOCK-----/g);
  if (
    !keys ||
    keys.length > 512 ||
    keys.length !== text.split("-----BEGIN PGP PUBLIC KEY BLOCK-----").length - 1 ||
    keys.length !== text.split("-----END PGP PUBLIC KEY BLOCK-----").length - 1
  )
    throw new Error("Incomplete upstream publisher roster");
  return Buffer.from(keys.join("\n") + "\n");
}

export async function publisherInventory(sources: MaintenanceSources) {
  const rows: string[] = [];
  for (const name of ["node", ...Object.keys(directories)]) {
    const local = readFileSync(join(sources.project, "scripts/keys", name + ".asc"));
    const publisher = name === "node" ? await nodeInventory(sources) : undefined;
    const url = publisher?.authority ?? required(directories[name], "Missing publisher source");
    const keys = publisher
      ? Buffer.from(publisher.material.join("\n"))
      : publisherBlocks(await sources.request(url, "text/plain"));
    const [current, pinned] = await Promise.all([primaryKeys(keys), primaryKeys(local)]);
    if (publisher && current.join(",") !== publisher.active.join(","))
      throw new Error("Node publisher inventory mismatch at " + url);
    rows.push(
      [
        name,
        url,
        "upstream: " + current.join(", "),
        "local: " + pinned.join(", "),
        authorityChanges(current, pinned) || "same primary fingerprints",
      ].join("\n"),
    );
  }
  return rows;
}

/** Authenticate the signed catalog first, then bind the precise observed signer to this release. */
export async function nodePublication(sources: MaintenanceSources, version: string, approved: Buffer) {
  const { active, authority, material } = await nodeInventory(sources);
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error("Invalid Node release number");
  const catalog = await sources.request(`https://nodejs.org/dist/v${version}/SHASUMS256.txt.asc`, "text/plain");
  const upstream = Buffer.from(material.join("\n"));
  const [local, presented] = await Promise.all([primaryKeys(approved), primaryKeys(upstream)]);
  if (presented.join(",") !== active.join(","))
    throw new Error("Node release-key files differ from their published list at " + authority);
  const changes = authorityChanges(active, local);
  const info = authority + (changes ? "; " + changes : "");
  const check = async (bytes: Buffer, allowed: readonly string[]) =>
    inKeyring(bytes, async (home) => {
      const verified = await home.capture(["--status-fd", "2", "--decrypt"], 3 * 1024 * 1024, { input: catalog });
      const failure = processFailure("verify signed Node checksums", verified, { stderr: verified.stderr });
      if (failure) throw failure;
      const signer = required(
        verifiedSignatureStatus(verified.stderr, allowed)[0],
        "No valid Node catalog signature",
      ).primaryFingerprint;
      return { signer, checksums: verified.stdout };
    });
  const candidate = await check(upstream, active);
  if (!local.includes(candidate.signer))
    throw new Error(
      `Node ${version}: publisher ${candidate.signer} needs review before selection (${info}). Review scripts/keys/node.asc and rerun discovery.`,
    );
  const verified = await check(approved, [candidate.signer]);
  if (verified.checksums !== candidate.checksums) throw new Error("Node release catalog differs across authorities");
  return { ...verified, authority: info, fingerprint: createHash("sha256").update(catalog).digest("hex") };
}
