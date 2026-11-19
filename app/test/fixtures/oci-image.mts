import tar from "tar-stream";

export async function tarBytes(files: readonly (readonly [string, Buffer | string])[]) {
  const pack = tar.pack();
  for (const [name, contents] of files) pack.entry({ name, mode: 0o600 }, contents);
  pack.finalize();
  const chunks = [];
  for await (const bytes of pack as AsyncIterable<Buffer>) chunks.push(bytes);
  return Buffer.concat(chunks);
}
