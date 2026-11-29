import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdirSync } from "node:fs";
import type { ProcessLock } from "../../core/storage/process-lock.js";
import { userDirectory } from "../../core/storage/storage.js";
import { createOwnedScratch, type OwnedScratch } from "../../core/runtime/owned-scratch.mjs";
import { join } from "node:path";
import { distributionRoot } from "../../core/projects/project-context.js";
import { copyFileToDescriptor, readBoundedFile, readFilePrefix } from "../../core/runtime/file-reads.js";
import { writeNew } from "../../core/runtime/file-publication.mjs";
import {
  applicationWorkerBundle,
  applicationWorkerFile,
  bundleBuildReceipt,
} from "../../core/distribution/bundle-layout.mts";
import {
  bundleDefinition,
  bundleFormats,
  bundleLoader,
  decodeBundle,
  lazyBundles,
  type BundleCompression,
} from "../../core/distribution/bundle-artifacts.mjs";
import { record } from "../../core/runtime/values.mjs";
import { StateConflict } from "../../core/runtime/input-errors.js";

export interface RuntimeBundles {
  readonly cliPath: string;
  readonly workerPath: string;
  readonly owner?: ProcessLock;
}

/** A listener retains executable bytes from one build until all admitted work has drained. */
export class WorkerGeneration implements RuntimeBundles {
  readonly directory: string;
  private readonly scratch: OwnedScratch;
  private closed = false;
  readonly cliPath: string;
  readonly workerPath: string;

  constructor(root: string) {
    const distribution = distributionRoot(root);
    const receipt = join(distribution, bundleBuildReceipt);
    const rebuild = () =>
      new StateConflict("Workbench bundles differ from their build receipt. Rebuild before starting the server.");
    const build = lstatSync(receipt, { throwIfNoEntry: false })
      ? record(
          JSON.parse(readBoundedFile(receipt, 65536, "bundle build receipt").toString()) as unknown,
          "Invalid bundle build receipt",
        )
      : undefined;
    if (build ? build.version !== 1 : existsSync(join(distribution, bundleDefinition("main").source))) throw rebuild();
    const outputs = build ? record(build.outputs, "Invalid bundle build outputs") : undefined;
    const maximum = 16 * 1024 * 1024;
    const verify = (path: string, digest: string) => {
      if (outputs && digest !== outputs[path]) throw rebuild();
    };
    const parent = join(userDirectory("state"), "runtime");
    mkdirSync(parent, { recursive: true, mode: 0o700 });
    this.scratch = createOwnedScratch(parent, "workers");
    this.directory = this.scratch.directory;
    this.cliPath = join(this.directory, "main.cjs");
    this.workerPath = join(this.directory, applicationWorkerFile);
    try {
      for (const name of ["main", applicationWorkerBundle, ...lazyBundles]) {
        const file = `${name}.cjs`,
          path = `bundle/${file}`;
        const source = join(distribution, path);
        const destination = join(this.directory, file);
        const loader = bundleDefinition(name).compression === "none" ? undefined : readFilePrefix(source, 512);
        const compression =
          loader &&
          (Object.keys(bundleFormats) as BundleCompression[]).find((format) => loader.equals(bundleLoader(format)));
        if (compression) {
          verify(path, createHash("sha256").update(loader).digest("hex"));
          const payloadPath = `${path}.${bundleFormats[compression]}`;
          const payload = readBoundedFile(join(distribution, payloadPath), maximum, "server runtime bundle");
          verify(payloadPath, createHash("sha256").update(payload).digest("hex"));
          writeNew(destination, decodeBundle(payload, compression), 0o600);
        } else {
          writeNew(
            destination,
            (descriptor) => {
              const hash = outputs ? createHash("sha256") : undefined;
              let bytes = 0;
              copyFileToDescriptor(source, descriptor, (block) => {
                bytes += block.length;
                if (bytes > maximum) throw rebuild();
                hash?.update(block);
              });
              if (hash) verify(path, hash.digest("hex"));
            },
            0o600,
          );
        }
      }
    } catch (error) {
      this.close();
      throw error;
    }
  }

  get owner(): ProcessLock {
    return this.scratch.owner;
  }

  close(): void {
    if (this.closed) return;
    this.scratch.release();
    this.closed = true;
  }
}
