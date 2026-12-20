import { readArtifactCatalog, releasePackageRows } from "../../../src/core/artifacts/artifact-catalog.ts";
import { readConfig, readLanguageRoots, readProjects } from "../../../src/core/projects/project-configuration.ts";
import { required } from "../../../src/core/runtime/invariants.ts";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { managedPreparationFixtures } from "../../fixtures/managed-preparation.mjs";
import { expect, test } from "vitest";

const repository = resolve(import.meta.dirname, "../../../..");
test("each reference project declares both managed release builders and source-owned behavioral verification", () => {
  const config = readConfig(repository);
  const packages = releasePackageRows(readArtifactCatalog(repository));
  const owners = new Map(readProjects(repository).map(({ id, path }) => [path, id]));
  for (const root of readLanguageRoots(repository).filter(({ path }) => path !== ".")) {
    expect(readFileSync(join(repository, root.path, "LICENSE"))).toEqual(readFileSync(join(repository, "LICENSE")));
    for (const profile of required(
      required(config.development, "Expected fixture value: config.development").profiles,
      "Expected fixture value",
    ).filter((profile) => profile.offline && profile.offline.kind !== "toolchain")) {
      if (profile.offline?.paths && !profile.offline.paths.includes(root.path)) continue;
      const names =
        profile.builder === "nix"
          ? ["package.nix"]
          : profile.builder === "guix"
            ? ["package.scm", "guix-toolchain.scm"]
            : [];
      for (const name of names) {
        const authority = join(root.path, name).split("\\").join("/");
        if (existsSync(join(repository, authority)))
          expect(required(profile.offline, "Expected fixture value").inputs).toContain(authority);
      }
    }
    const owner = owners.get(root.path);
    if (!owner) {
      // A secondary build root shares the enclosing example's packaging owner.
      expect([...owners.keys()].some((path) => path !== "." && root.path.startsWith(path + "/"))).toBe(true);
      continue;
    }
    const builders = packages.filter(({ definition }) => definition.owner === owner).map(({ builder }) => builder);
    expect(builders).toEqual(expect.arrayContaining(["nix", "guix"]));
    if (root.language === "go") continue;
    const check = JSON.parse(readFileSync(join(repository, root.path, "managed-release-check.json"), "utf8")) as {
      image: string;
      site?: string;
      commands?: { stdout?: string; status?: number }[];
    };
    expect(check.image).toMatch(/@sha256:[a-f0-9]{64}$/);
    if (check.site) expect(check.site).toBe("share/site");
    else {
      expect(required(check.commands, "Expected fixture value").length).toBeGreaterThan(0);
      expect(
        required(check.commands, "Expected fixture value").every(
          (command) => command.stdout !== undefined || command.status !== undefined,
        ),
      ).toBe(true);
    }
  }
});

test.skipIf(process.platform !== "linux")(
  "managed release preparation preserves literal paths and verifies the exported package in isolation",
  () => {
    const root = mkdtempSync(join(tmpdir(), "workbench-managed-contract-"));
    const source = join(root, 'source ", space 雪;$(touch unexpected-source)'),
      output = join(root, 'artifacts ", space 雪;$(touch unexpected-output)'),
      commands = join(root, "commands");
    const image = `fixture/image@sha256:${"a".repeat(64)}`;
    const packagePath = `/nix/store/${"a".repeat(32)}-application`;
    const check = {
      image,
      commands: [
        { argv: ["{bin}/count", "a", "banana"], stdout: "3\n" },
        { argv: ["{bin}/count", "a", ""], stdout: "0\n" },
        { argv: ["{bin}/count", "invalid", "banana"], status: 2 },
      ],
    };
    try {
      for (const path of [source, output, commands]) mkdirSync(path);
      writeFileSync(join(source, "managed-release-check.json"), JSON.stringify(check));
      writeFileSync(
        join(commands, "nix"),
        `#!/usr/bin/env node
require('node:fs').appendFileSync(process.env.CALLS,JSON.stringify(['nix',...process.argv.slice(2)])+'\\n');
process.stdout.write(process.env.PACKAGE+'\\n');
`,
      );
      writeFileSync(
        join(commands, "nix-store"),
        `#!/usr/bin/env node
process.stdout.write(process.argv.includes('--export')?'fixture closure':process.env.PACKAGE+'\\n');
`,
      );
      chmodSync(join(commands, "nix-store"), 0o755);
      chmodSync(join(commands, "nix"), 0o755);
      const docker = join(commands, "docker");
      writeFileSync(
        docker,
        `#!/usr/bin/env node
const fs=require('node:fs'); const args=process.argv.slice(2);
fs.appendFileSync(process.env.CALLS,JSON.stringify(args)+'\\n');
if(args[0]==='run') {
  process.stdout.write(args.includes('--export')?'fixture closure':process.env.PACKAGE+'\\n');
} else if(args.includes('--import')) { if(fs.readFileSync(0,'utf8')!=='fixture closure') process.exit(5); }
else if(args[0]==='exec' && args.includes('--workdir')) {
  if(args.includes('invalid')) process.exit(2);
  process.stdout.write(process.env.BAD_RESULT ? '999\\n' : args.at(-1)==='' ? '0\\n' : '3\\n');
}
`,
      );
      chmodSync(docker, 0o755);
      const env = {
        ...process.env,
        PATH: `${commands}:${dirname(process.execPath)}:${String(process.env.PATH)}`,
        WORKBENCH_CI_DOCKER: docker,
        WORKBENCH_RELEASE_OUTPUT: output,
        WORKBENCH_CPUS: "2",
        PACKAGE: packagePath,
        CALLS: join(root, "calls.jsonl"),
      };
      const run = (script: string, args: string[] = [], extra: NodeJS.ProcessEnv = {}) =>
        spawnSync(process.execPath, [join(repository, "scripts", script), ...args], {
          cwd: source,
          env: { ...env, ...extra },
          encoding: "utf8",
        });
      const prepared = run("package-managed.mjs", ["nix"]);
      expect(prepared.status, prepared.stdout + prepared.stderr).toBe(0);
      expect(existsSync(join(source, "unexpected-source"))).toBe(false);
      expect(existsSync(join(source, "unexpected-output"))).toBe(false);
      const metadata = JSON.parse(readFileSync(join(output, "managed-release.json"), "utf8")) as {
        check: typeof check;
      };
      expect(metadata).toEqual({ version: 1, builder: "nix", package: packagePath, check });
      expect(existsSync(join(output, "package-path.txt"))).toBe(false);
      const verify = () => run("verify-managed.mjs", [output, source, image, "nix"]);
      const verified = verify();
      expect(verified.status, verified.stdout + verified.stderr).toBe(0);
      const calls = () =>
        readFileSync(env.CALLS, "utf8")
          .trim()
          .split("\n")
          .map((line) => JSON.parse(line) as string[]);
      const reference = required(
        calls()
          .find((args) => args[0] === "nix" && args.includes("build"))
          ?.at(-1),
        "Missing Nix source reference",
      );
      expect(fileURLToPath(reference.replace(/^path:/, "file://").replace(/#default$/, ""))).toBe(source);
      const creation = calls().find((args) => args[0] === "create");
      expect(creation).toContain("--network=none");
      expect(
        required(creation, "Expected fixture value").filter((value: string) => value.startsWith("type=bind")),
      ).toEqual([`type=bind,"src=${output.replaceAll('"', '""')}",dst=/artifacts,readonly`]);
      expect(readFileSync(join(output, "closure.nar"), "utf8")).toBe("fixture closure");
      const failed = run("verify-managed.mjs", [output, source, image, "nix"], { BAD_RESULT: "1" });
      expect(failed.status).not.toBe(0);
      expect(required(calls().at(-1), "Expected fixture value").slice(0, 2)).toEqual(["rm", "--force"]);
      const before = calls().length;
      required(metadata.check.commands[0], "Expected fixture value").stdout = "999\n";
      writeFileSync(join(output, "managed-release.json"), JSON.stringify(metadata));
      const changed = verify();
      expect(changed.status).not.toBe(0);
      expect(changed.stderr).toContain("source-owned verification contract");
      expect(calls()).toHaveLength(before);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
);

const { storeProject, run } = managedPreparationFixtures();
test.skipIf(process.platform !== "linux").each(["nix", "guix"] as const)(
  "%s release recipes run in the registered builder store with read-only sources",
  async (builder) => {
    const project = storeProject(builder, 'checkout, "quoted"');
    const output = join(project.base, 'release, "quoted"');
    mkdirSync(output);
    const command = ["node", "/workbench/scripts/package-managed.mjs", builder];
    const result = await run(project, builder, [
      "scripts/prepare-managed-release.mjs",
      builder,
      project.root,
      "other",
      output,
      ...command,
    ]);
    expect(result.code, result.output).toBe(0);
    const call = required(
      result.calls.find(({ name, args }) => name === "docker" && args[0] === "create"),
      "Expected managed release container",
    ).args;
    expect(call).toContain(`type=bind,"src=${project.root.replaceAll('"', '""')}",dst=/preparation,readonly`);
    expect(call).toContain(`type=bind,"src=${output.replaceAll('"', '""')}",dst=/output`);
    expect(call).toContain("/preparation/other");
    expect(call).toEqual(
      expect.arrayContaining([expect.stringMatching(`^type=volume,src=workbench-managed-${builder}-`)]),
    );
    expect(call.slice(-6)).toEqual(["/workbench/scripts/managed-builder-daemon.sh", builder, "release", ...command]);
    expect(call.includes("--security-opt=apparmor=unconfined")).toBe(builder === "guix");
  },
);
