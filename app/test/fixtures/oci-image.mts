import { createHash } from "node:crypto";
import tar from "tar-stream";

export const sha256 = (bytes: Buffer | string) => createHash("sha256").update(bytes).digest("hex");
export const jsonBytes = (value: unknown) => Buffer.from(JSON.stringify(value));

export async function tarBytes(files: readonly (readonly [string, Buffer | string])[]) {
  const pack = tar.pack();
  for (const [name, contents] of files) pack.entry({ name, mode: 0o600 }, contents);
  pack.finalize();
  const chunks = [];
  for await (const bytes of pack as AsyncIterable<Buffer>) chunks.push(bytes);
  return Buffer.concat(chunks);
}

export function ociImage(layers: Buffer[], architecture = "amd64") {
  const files = new Map<string, Buffer>();
  const blob = (bytes: Buffer, mediaType: string) => {
    const digest = sha256(bytes);
    files.set(`blobs/sha256/${digest}`, bytes);
    return { digest: `sha256:${digest}`, size: bytes.length, mediaType };
  };
  const config = blob(
    jsonBytes({
      os: "linux",
      architecture,
      rootfs: { type: "layers", diff_ids: layers.map((layer) => `sha256:${sha256(layer)}`) },
    }),
    "application/vnd.oci.image.config.v1+json",
  );
  const manifest = blob(
    jsonBytes({
      schemaVersion: 2,
      mediaType: "application/vnd.oci.image.manifest.v1+json",
      config,
      layers: layers.map((layer) => blob(layer, "application/vnd.oci.image.layer.v1.tar")),
    }),
    "application/vnd.oci.image.manifest.v1+json",
  );
  files.set("oci-layout", jsonBytes({ imageLayoutVersion: "1.0.0" }));
  files.set(
    "index.json",
    jsonBytes({
      schemaVersion: 2,
      manifests: [{ ...manifest, annotations: { "org.opencontainers.image.ref.name": "fixture" } }],
    }),
  );
  return { files, config, manifest };
}
