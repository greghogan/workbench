import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync } from "node:fs";
import { ImageBuildReporter } from "./image-build-progress.js";
import { dirname, join } from "node:path";
import { settleCleanup } from "../diagnostics/diagnostic-errors.mjs";
import { snapshotCIProject } from "../execution/ci/ci-workspace.js";
import { CILifecycle, executeCI, withCIScratch } from "../execution/ci/support/ci-lifecycle.mjs";
import { managedStorePin, type ManagedStorePin } from "../execution/environments/managed/managed-contract.mjs";
import { readBoundedFile } from "../runtime/file-reads.js";
import { ownedPath } from "../runtime/paths.js";
import { storePinForImage } from "./local-images.js";
import { completeManagedPreparation } from "../storage/managed-preparation.js";
import { cacheScratchRoot } from "../storage/storage.js";
import { acquireRegistryImage } from "../toolchains/acquisition/image-acquisition.mts";
import { withProjectBuilder } from "./buildkit.js";
import { containerStartup } from "./container-startup.js";
import { imageDigest as imageId, imageAcceptanceReceipt } from "./image-contract.js";
import { profileRequiresBinfmt } from "./image-emulation.js";
import { finalizeImage } from "./image-finalization.js";
import { acceptImageTag } from "./image-publication.js";
import { preparedImageSource, recordPreparedImage } from "./prepared-images.js";
import { type PreparedImageReceipt as Receipt } from "./prepared-image-receipt.js";
import {
  offlineProfile,
  offlineInputs,
  offlineReceiptPath,
  preparedOfflineProfile,
  readPreparedReceipt,
  executionEvidence,
  imageReferenceForInputs,
  offlineCandidateReference,
} from "./offline-inputs.js";
import { devcontainerCLI, definition } from "./offline-container.js";
import { qualifyPreparedCandidate } from "./offline-qualification.js";
import { withOfflineProfileLock, workingBuilderCaches, maintainPreparedImages } from "./offline-profile-lock.js";
import { executeManagedPreparation } from "./offline-managed-package.js";
import { stagePreparedTag } from "./offline-publish.js";

/** Acquire a dependency image, then establish or reuse evidence for the frozen source without network or host caches. */
export async function prepareOfflineProfile(
  root: string,
  name: string,
  options: {
    build?: boolean;
    pullOnly?: boolean;
    fresh?: boolean;
    refreshBootstrap?: boolean;
    architecture?: string;
    assembleOnly?: boolean;
    allowHostedBuild?: boolean;
    checkout?: string;
  } = {},
): Promise<void> {
  if (process.platform !== "linux" || !["x64", "arm64"].includes(process.arch))
    throw new Error("Offline preparation requires a Linux x64 or ARM64 host; use WSL 2 on Windows");
  const architecture = options.architecture ?? process.arch;
  if (!["x64", "arm64"].includes(architecture)) throw new Error("Image architecture must be x64 or arm64");
  const profile = offlineProfile(root, name);
  const checkout = options.checkout ?? root;
  const build = [options.build, options.refreshBootstrap].includes(true);
  if (options.refreshBootstrap && (profile.builder !== "guix" || !profile.offline.prepare))
    throw new Error("Only managed Guix preparation supports --refresh-bootstrap");
  const emulated = architecture !== process.arch;
  if (emulated && profileRequiresBinfmt(architecture))
    throw new Error(
      "Foreign image preparation requires enabled binfmt_misc with a persistent F-flag emulator for the selected architecture",
    );
  await maintainPreparedImages(root, checkout);
  const hosted = [process.env.CI, process.env.GITHUB_ACTIONS, process.env.GITLAB_CI].some(
    (value) => value && value !== "false" && value !== "0",
  );
  const pullOnly =
    options.pullOnly === true ||
    (hosted &&
      !emulated &&
      !options.assembleOnly &&
      !options.allowHostedBuild &&
      ["nix", "guix"].includes(profile.builder));
  if (pullOnly && build) throw new Error("Registry-only preparation cannot build locally");
  if (pullOnly && !profile.offline.registry)
    throw new Error(`Registry-only preparation requires offline.registry for '${name}'`);
  const path = offlineReceiptPath(checkout, name, architecture);
  await withOfflineProfileLock(
    root,
    name,
    architecture,
    async () => {
      const inputs = offlineInputs(root, profile, architecture);
      const accepting = imageAcceptanceReceipt(path);
      if (!build && !options.fresh && !options.assembleOnly && existsSync(accepting)) {
        let pending: Receipt | undefined;
        try {
          const candidate = readPreparedReceipt(accepting, name, inputs, architecture);
          const image = await executeCI("docker", ["image", "inspect", "--format", "{{.Id}}", candidate.image], {
            capture: true,
          });
          if (image.trim() === candidate.image) pending = candidate;
        } catch {
          // Lost images or superseded inputs require normal qualification.
        }
        if (pending) {
          await acceptImageTag(
            checkout,
            name,
            imageReferenceForInputs(checkout, profile, inputs, architecture),
            pending,
            path,
          );
          console.log(`Recovered prepared image for ${name}: ${pending.image}.`);
          return;
        }
      }
      let previous: Receipt | undefined;
      try {
        previous = preparedOfflineProfile(root, profile, architecture, checkout);
      } catch {
        /* Missing or uncertain evidence requires fresh execution. */
      }
      devcontainerCLI(root);
      return withCIScratch(cacheScratchRoot(), "workbench-offline", async (temporary) => {
        const lifecycle = new CILifecycle();
        const tag = `workbench-offline:prepare-${randomUUID()}`;
        let staging: "absent" | "building" | "built" = "absent";
        let failure: unknown;
        let storePin: ManagedStorePin | undefined;
        let progress: ImageBuildReporter | undefined;
        try {
          progress = new ImageBuildReporter(root, name, profile.builder, architecture);
          const source = join(temporary, "source");
          await snapshotCIProject(root, source, lifecycle);
          await lifecycle.checkpoint();
          if (offlineInputs(source, profile, architecture) !== inputs)
            throw new Error("Offline inputs changed during preparation; preserving the previous profile");
          const config = await definition(root, profile, source);
          if (options.refreshBootstrap && config.image)
            throw new Error("Only managed Guix preparation supports --refresh-bootstrap");
          const { cli, env } = devcontainerCLI(root);
          const platform = `linux/${architecture === "x64" ? "amd64" : "arm64"}`;
          const reference = imageReferenceForInputs(checkout, profile, inputs, architecture);
          progress.set("acquire");
          staging = "building";
          const acquired =
            !build &&
            (await stagePreparedTag(root, profile, reference, tag, architecture, inputs, pullOnly, lifecycle));
          staging = acquired ? "built" : "absent";
          if (acquired) {
            const labels = JSON.parse(
              await executeCI("docker", ["image", "inspect", "--format", "{{json .Config.Labels}}", tag], {
                capture: true,
              }),
            ) as Record<string, string> | null;
            if (labels?.["org.workbench.inputs"] !== inputs)
              throw new Error("Prepared image input label does not match this configuration");
          } else if (config.image) await acquireRegistryImage(config.image, { platform, quiet: false });
          else if (profile.offline.prepare) {
            progress.set("build");
            const preparationResult = join(temporary, "store-pin.json");
            staging = "building";
            await executeManagedPreparation(
              root,
              source,
              profile,
              architecture,
              inputs,
              {
                destination: tag,
                preparationResult,
                refreshBootstrap: options.refreshBootstrap ?? false,
                signal: lifecycle.signal,
              },
              env,
            );
            staging = "built";
            if (existsSync(preparationResult)) {
              storePin = managedStorePin(
                JSON.parse(readBoundedFile(preparationResult, 64 * 1024, "managed store preparation").toString("utf8")),
              );
              if (profile.builder !== storePin.builder)
                throw new Error("Image preparation reported a different store manager");
            }
          } else {
            staging = "building";
            progress.set("build");
            await withProjectBuilder(
              root,
              (client) =>
                containerStartup(
                  "node",
                  [
                    cli,
                    "build",
                    "--docker-path",
                    client.docker,
                    "--platform",
                    platform,
                    "--workspace-folder",
                    source,
                    "--config",
                    ownedPath(source, profile.container_config ?? ""),
                    "--image-name",
                    tag,
                  ],
                  { ...env, ...client.env },
                  progress?.native,
                ),
              lifecycle.signal,
            );
            staging = "built";
          }
          const candidate = offlineCandidateReference(checkout, name, inputs, architecture);
          progress.set("assemble");
          const output = !acquired || options.assembleOnly ? candidate : reference;
          if (!acquired) {
            const sourceURL = preparedImageSource(root);
            await finalizeImage(config.image ?? tag, output, {
              "org.workbench.inputs": inputs,
              "org.workbench.builder": profile.builder,
              "org.workbench.architecture": architecture,
              "org.workbench.preparation-host": `linux-${process.arch}`,
              "org.workbench.preparation-method": emulated ? "binfmt" : "native",
              ...(sourceURL ? { "org.opencontainers.image.source": sourceURL } : {}),
            });
          } else if (output === candidate) {
            await executeCI("docker", ["tag", tag, output]);
          }
          const image = (
            await executeCI(
              "docker",
              ["image", "inspect", "--format", "{{.Id}}", output === reference ? tag : output],
              {
                capture: true,
              },
            )
          ).trim();
          if (!imageId.test(image)) throw new Error("Build did not produce an immutable image ID");
          storePin ??= storePinForImage(checkout, name, reference, image, inputs);
          if (output === candidate) {
            recordPreparedImage(checkout, name, output, {
              image,
              inputs,
              platform: `linux-${architecture}`,
              assembled: new Date().toISOString(),
              ...(storePin ? { storePin } : {}),
            });
            if (storePin)
              completeManagedPreparation({
                checkout,
                profile: name,
                architecture,
                inputs,
                builder: storePin.builder,
                key: storePin.key,
              });
          }
          if (options.assembleOnly) {
            console.log(
              `Assembled ${name} for linux-${architecture}: ${image}. Offline verification is required before publication.`,
            );
            return;
          }
          await lifecycle.checkpoint();
          const fresh = join(temporary, "verification");
          progress.set("verify");
          const { reuse, qualification, verification, inputManifest } = await qualifyPreparedCandidate(
            root,
            profile,
            fresh,
            architecture,
            { image, inputs },
            { lifecycle, previous: !hosted && !options.fresh && !options.build ? previous : undefined },
          );
          const receipt: Receipt = {
            version: 1,
            profile: name,
            inputs,
            inputManifest,
            image,
            platform: `linux-${architecture}`,
            verified: reuse && previous ? previous.verified : new Date().toISOString(),
            qualification,
            ...executionEvidence(architecture),
            ...(storePin ? { storePin } : {}),
            builderCaches: reuse && previous?.builderCaches ? previous.builderCaches : workingBuilderCaches(root),
            ...(verification ? { verification } : {}),
            ...(previous?.image === image &&
            typeof previous.published === "string" &&
            /^[^\s@]+@sha256:[a-f0-9]{64}$/.test(previous.published)
              ? { published: previous.published }
              : {}),
          };
          mkdirSync(dirname(path), { recursive: true });
          await acceptImageTag(checkout, name, reference, receipt, path);
          if (output === candidate) await executeCI("docker", ["image", "rm", candidate]);
          console.log(
            `Prepared ${name}: ${image}; ${reuse ? "matching offline verification reused" : "fresh offline build passed"}.`,
          );
        } catch (error) {
          failure = error;
          throw error;
        } finally {
          progress?.close();
          await settleCleanup(
            [
              async () => {
                if (
                  staging === "built" ||
                  (staging === "building" &&
                    (
                      await executeCI("docker", ["image", "ls", "--quiet", "--filter", `reference=${tag}`], {
                        capture: true,
                      })
                    ).trim())
                )
                  await executeCI("docker", ["image", "rm", tag]);
              },
              () => {
                lifecycle.close();
              },
            ],
            failure,
          );
        }
      });
    },
    checkout,
  );
  await maintainPreparedImages(root, checkout);
}
