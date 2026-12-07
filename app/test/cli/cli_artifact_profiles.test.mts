import { Command } from "commander";
import { registerDevelopmentCommands } from "../../src/cli/development.ts";
import assert from "node:assert/strict";
import { fixture, snapshot } from "../fixtures/cli-browsing.mjs";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "vitest";
import { stringify } from "smol-toml";
import { artifactHost } from "../../src/core/artifacts/artifact-catalog.ts";
import { git } from "../fixtures/adoption.mjs";

test("profile discovery is symmetric and release tables keep roots separate from targets", () =>
  fixture(({ root, run }) => {
    assert.deepEqual(JSON.parse(run("development", "profiles", "--json")), JSON.parse(run("development", "--json")));
    const program = new Command();
    registerDevelopmentCommands(program, root);
    const development = program.commands.find((command) => command.name() === "development");
    assert.ok(development);
    assert.match(development.helpInformation(), /profiles/);
    assert.match(run("release", "profiles"), /No release profiles configured/);
    const config = join(root, "workbench/config.toml");
    writeFileSync(
      join(root, "workbench/projects.toml"),
      readFileSync(join(root, "workbench/projects.toml"), "utf8") +
        '\n[[language_root]]\nlanguage = "go"\npath = "."\n',
    );
    writeFileSync(
      config,
      readFileSync(config, "utf8") +
        '\n[[release.profiles]]\nname = "app"\npath = "."\nbuilder = "native"\nformat = "directory"\nplatform = "linux-x64"\nprepare = ["build"]\nverify = ["verify"]\n',
    );
    const before = snapshot(root);
    const profiles = JSON.parse(run("release", "profiles", "--json")) as { profiles: { name: string }[] };
    assert.deepEqual(
      profiles.profiles.map((profile) => profile.name),
      ["app"],
    );
    const table = run("release", "profiles");
    assert.match(table, /\n\.\n/);
    assert.deepEqual(
      table
        .split("\n")
        .filter((line) => line.startsWith("|"))
        .map((line) =>
          line
            .split("|")
            .slice(1, -1)
            .map((cell) => cell.trim()),
        ),
      [
        ["PROFILE", "BUILDER", "FORMAT", "TARGET"],
        ["app", "native", "directory", "linux-x64"],
      ],
    );
    assert.deepEqual(snapshot(root), before);
  }));

test.skipIf(process.platform !== "linux")("the artifact CLI builds, verifies, and transfers a portable release", () =>
  fixture(({ root, temporary, run, fail }) => {
    const file = join(root, "workbench/profiles.toml");
    const fixtureInput = join(root, "payload.txt");
    writeFileSync(fixtureInput, "fixture delivery");
    writeFileSync(
      file,
      stringify({
        schema_version: 1,
        targets: { workstation: { platform: artifactHost() } },
        recipes: {
          sample: {
            owner: "demo",
            inputs: ["payload.txt"],
            build: [
              "{node}",
              "-e",
              "require('node:fs').copyFileSync(process.argv[1], process.argv[2])",
              "{source}/payload.txt",
              "{artifact}",
            ],
            verify: [
              "{node}",
              "-e",
              "if(require('node:fs').readFileSync(process.argv[1], 'utf8') !== 'fixture delivery') process.exit(2)",
              "{artifact}",
            ],
          },
        },
        profiles: {
          standard: {
            builder: "native",
            projects: ["demo"],
            variants: [{ target: "workstation", kind: "release", recipe: "sample", formats: ["archive"] }],
          },
        },
      }),
    );
    git(root, "init", "-q");
    git(root, "add", ".");
    git(root, "commit", "-qm", "Artifact fixture");
    const options = ["--profiles-file", file, "--kind", "release", "--target", "workstation", "--json"];
    run("artifact", "build", "standard", ...options);
    assert.match(run("artifact", "verify", "standard", ...options), /"verification"/);
    const [listed] = JSON.parse(run("artifact", "list", "--profiles-file", file, "--json")) as { local: string }[];
    assert.equal(listed?.local, "verified");
    const transfer = JSON.parse(run("artifact", "export", "standard", join(temporary, "transfer"), ...options)) as {
      directory: string;
      manifestSha256: string;
    };
    assert.match(
      fail("artifact", "import", "standard", transfer.directory, "--sha256", "0".repeat(64), ...options),
      /supplied SHA-256/,
    );
    assert.match(
      run("artifact", "import", "standard", transfer.directory, "--sha256", transfer.manifestSha256, ...options),
      /"verification"/,
    );
  }),
);
