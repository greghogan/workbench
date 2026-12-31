import { imageDigest } from "../../artifacts/image-contract.js";
import { resolve } from "node:path";
import { readRouting } from "./ci-routing.js";
import { request, retained, remoteTask, sourceStore, workerSession } from "./worker-coordinator.js";
import { assertPublicationAllowed } from "./worker-delivery.js";
import { imageSelection, readImage, storeSource } from "./worker-inputs.js";
import { workerSnapshot } from "./worker-snapshot.js";

type Output =
  { operation: "publish"; reference: string; replace?: string } | { operation: "export"; directory: string };

export async function workerOutput(
  root: string,
  alias: string,
  profile: string,
  architecture: string,
  output: Output,
  routing = readRouting(root),
) {
  const host = routing.hosts.get(alias);
  const platform = "linux-" + architecture;
  if (host?.platform !== platform || !host.actions.includes(output.operation))
    throw new Error(alias + " is not authorized for " + output.operation + " on " + platform);
  if (output.operation === "publish") {
    assertPublicationAllowed(output, host.registries);
    if (output.replace !== undefined && !imageDigest.test(output.replace))
      throw new Error("Invalid expected registry digest");
  }
  const selection = imageSelection(root, profile, architecture);
  const store = retained(root);
  return workerSession(root, host, output.operation, async (link) => {
    const inventory = await link.request({ op: "selection", platform, ...selection });
    if (!inventory.image) throw new Error("Prepare " + profile + " on " + alias + " before " + output.operation);
    const selected = readImage(inventory.image);
    if (selected.profile !== profile || selected.inputs !== selection.inputs || selected.architecture !== architecture)
      throw new Error("Worker offered a different prepared image");
    const source = await storeSource(root, await workerSnapshot(root), sourceStore(store, host));
    const task = {
      ...request(source, platform),
      operation: output.operation,
      profile,
      inputs: selection.inputs,
      ...(output.operation === "publish"
        ? { publication: { ...publicationFields(output), manifest: selected.manifest } }
        : { expectedManifest: selected.manifest }),
    };
    const result = await remoteTask(
      root,
      host,
      link,
      task,
      store,
      output.operation === "export" ? resolve(output.directory) : undefined,
    );
    if (!result) throw new Error("Missing worker delivery evidence");
    return result;
  });
}

function publicationFields(output: Extract<Output, { operation: "publish" }>) {
  return { reference: output.reference, ...(output.replace !== undefined ? { replace: output.replace } : {}) };
}
