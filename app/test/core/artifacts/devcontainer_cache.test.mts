import { requires } from "../../fixtures/prerequisite.mts";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { expect, test, vi } from "vitest";
import { executeDevcontainer } from "../../../src/core/artifacts/devcontainers.ts";
import { finishDependencyPreparation } from "../../../src/core/artifacts/devcontainer-cache.ts";
import { dockerQuery } from "../../../src/core/artifacts/docker-query.ts";
import * as containerTools from "../../../src/core/artifacts/container-tools.ts";
import * as profiles from "../../../src/core/artifacts/offline-profiles.ts";
import * as projectContext from "../../../src/core/projects/project-context.ts";
import * as nativeTools from "../../../src/core/toolchains/native/native-tools.ts";
import * as environments from "../../../src/core/execution/environments/environments.ts";
import { withExecutionEnvironment } from "../../../src/core/execution/environments/execution-context.ts";
import { distribution } from "../../fixtures/adoption.mjs";
import { recordProject } from "../../fixtures/record-project.mjs";

// Same pinned Node base as the native toolchain recipe.
const nodeImage = "node:24-trixie@sha256:6e5d4c38403930b420404f190be8563396dca2bd156a6cb4722707b0efcf6fc1";

test(
  "a toolchain Dev Container prepares and reuses a private host cache across user IDs",
  {
    ...requires(
      "Local registry with a non-root Linux host",
      process.env.WORKBENCH_TEST_OCI_REGISTRY === "1" && process.platform === "linux" && process.getuid?.() !== 0,
    ),
    timeout: 200_000,
  },
  async () => {
    const scratch = await mkdtemp(join(tmpdir(), "workbench-devcontainer-cache-"));
    const root = recordProject();
    const tag = "workbench-cache-fixture:" + randomUUID();
    const signal = AbortSignal.timeout(180_000);
    const docker = (args: string[], deadline = signal) =>
      dockerQuery(["--host", "unix:///var/run/docker.sock", ...args], deadline);
    try {
      const uid = process.getuid?.();
      const imageUid = uid === 23140 ? 23141 : 23140;
      await writeFile(
        join(scratch, "Dockerfile"),
        `FROM ${nodeImage}\nRUN usermod --uid ${String(imageUid)} node && chown -R ${String(imageUid)} /home/node\n`,
      );
      await docker(["build", "--network=none", "--tag", tag, scratch]);
      const image = await docker(["image", "inspect", "--format", "{{.Id}}", tag]);
      const toolEnvironment = { ...process.env, DOCKER_HOST: "unix:///var/run/docker.sock" };
      containerTools.installContainerCLI(distribution, toolEnvironment);
      const cli = containerTools.containerCLI(distribution);
      vi.stubEnv("DOCKER_HOST", toolEnvironment.DOCKER_HOST);
      const storage = join(scratch, "storage");
      vi.stubEnv("WORKBENCH_STORAGE_ROOT", storage);
      vi.stubEnv("WORKBENCH_STATE_HOME", join(scratch, "state"));
      vi.stubEnv("WORKBENCH_DATA_HOME", join(scratch, "data"));
      vi.spyOn(containerTools, "containerCLI").mockReturnValue(cli);
      vi.spyOn(projectContext, "distributionRoot").mockReturnValue(root);
      vi.spyOn(nativeTools, "nativeEnvironment").mockReturnValue(toolEnvironment);
      const profile = {
        name: "fixture",
        builder: "native",
        workspace: "devcontainer",
        container_config: "devcontainer.json",
        dependency_cache: "read-only",
        offline: { kind: "toolchain", inputs: ["devcontainer.json"], verify: ["true"] },
      } as const;
      const selected = vi.spyOn(environments, "selectedDevelopmentProfile").mockReturnValue({
        ...profile,
        offline: { ...profile.offline, inputs: ["devcontainer.json"], verify: ["true"] },
      });
      vi.spyOn(profiles, "preparedOfflineProfile").mockReturnValue({
        version: 1,
        profile: profile.name,
        image,
        platform: `linux-${process.arch}`,
        inputs: "a".repeat(64),
        verified: new Date().toISOString(),
      });
      await writeFile(
        join(root, "devcontainer.json"),
        JSON.stringify({
          build: { dockerfile: "Dockerfile" },
          workspaceFolder: "/workbench",
          remoteUser: "node",
        }),
      );
      await writeFile(join(root, "Dockerfile"), `FROM ${nodeImage}\n`);
      await mkdir(join(root, "bin"));
      await writeFile(
        join(root, "bin/workbench.mjs"),
        `
        import { spawnSync } from 'node:child_process';
        const result = spawnSync('sh', ['-ec', process.argv.at(-1)], { stdio: 'inherit' });
        process.exit(result.status ?? 1);
      `,
      );
      const first = await mkdtemp(join(scratch, "failed-"));
      const run = (script: string, prepare?: string) =>
        withExecutionEnvironment({ ...process.env, WORKBENCH_PREPARE_HOST_CACHE: prepare }, () =>
          executeDevcontainer(root, root, [script]),
        );
      const owned = () =>
        docker([
          "ps",
          "-aq",
          "--filter",
          `label=devcontainer.local_folder=${root}`,
          "--filter",
          "label=workbench.dependency-session",
        ]);
      await expect(run("true")).rejects.toThrow(/workbench prepare/);
      await expect(run("printf partial > /opt/workbench/cache/go-mod/dependency; exit 9", first)).rejects.toThrow();
      expect(await owned()).toBe("");
      await finishDependencyPreparation(storage, first);
      await expect(run("true")).rejects.toThrow(/unprepared/);
      const successful = await mkdtemp(join(scratch, "success-"));
      await run(
        `test "$(id -u)" = ${String(uid)}; printf prepared > /opt/workbench/cache/go-mod/dependency`,
        successful,
      );
      await expect(run("true")).rejects.toThrow(/unprepared/);
      expect(await owned()).toBe("");
      await finishDependencyPreparation(storage, successful);
      await run('test "$(cat /opt/workbench/cache/go-mod/dependency)" = prepared; test "$GOPROXY" = off');
      await expect(run("printf changed > /opt/workbench/cache/go-mod/dependency")).rejects.toThrow();
      await run('test "$(cat /opt/workbench/cache/go-mod/dependency)" = prepared');
      const readOnlyProfile = selected.getMockImplementation()?.(root);
      if (!readOnlyProfile) throw new Error("Missing selected test profile");
      selected.mockReturnValue({ ...readOnlyProfile, dependency_cache: "read-write" });
      await expect(run("printf changed > /opt/workbench/cache/go-mod/dependency; exit 9")).rejects.toThrow();
      expect(await owned()).toBe("");
      selected.mockReturnValue(readOnlyProfile);
      await expect(run("true")).rejects.toThrow(/unprepared/);
    } finally {
      vi.unstubAllEnvs();
      vi.restoreAllMocks();
      try {
        const cleanup = AbortSignal.timeout(25_000);
        const ids = (await docker(["ps", "-aq", "--filter", "label=devcontainer.local_folder=" + root], cleanup))
          .split(/\s+/)
          .filter(Boolean);
        if (ids.length) await docker(["rm", "--force", "--volumes", ...ids], cleanup);
        const derived = (
          await docker(
            [
              "image",
              "ls",
              "--filter",
              `reference=vsc-${basename(root).toLowerCase()}-*-uid`,
              "--format",
              "{{.Repository}}:{{.Tag}}",
            ],
            cleanup,
          )
        )
          .split(/\s+/)
          .filter(Boolean);
        if (derived.length) await docker(["image", "rm", "--no-prune", ...derived], cleanup);
        if (await docker(["images", "-q", tag], cleanup)) await docker(["image", "rm", tag], cleanup);
      } finally {
        await Promise.all([rm(root, { recursive: true, force: true }), rm(scratch, { recursive: true, force: true })]);
      }
    }
  },
);
