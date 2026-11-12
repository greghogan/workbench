import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { git } from "./adoption.mjs";
import { repositoryTemplate } from "./git-template.mjs";
import { fixtureToolTable } from "./project-pin.mts";

const template = repositoryTemplate();

function initializeGit(root: string): void {
  git(root, "init", "-q");
  // A detached Git maintenance process can remove objects/maintenance.lock
  // while another test copies the baseline.
  git(root, "config", "maintenance.auto", "false");
}

function seedProject(root: string, initialize: (root: string) => void, extraConfig: string): void {
  initialize(root);
  mkdirSync(join(root, "workbench/decisions"), { recursive: true });
  writeFileSync(
    join(root, "workbench/config.toml"),
    `schema_version=1\n${fixtureToolTable}[markdown]\nwrap_width=120\n[compatibility]\nrequired=false\n` + extraConfig,
  );
  writeFileSync(join(root, "workbench/projects.toml"), '[[project]]\nid="demo"\npath="."\n');
  writeFileSync(join(root, "workbench/CHARTER.md"), "# Charter\n\nHuman intent.\n");
  writeFileSync(
    join(root, "workbench/decisions/ADR-00.md"),
    "---\nsummary: Keep files authoritative.\n---\n\n# ADR-0: Files\n\nKeep files authoritative.\n",
  );
  git(root, "add", ".");
  git(root, "commit", "-qm", "Baseline");
}

export function recordProject(initialize = initializeGit, extraConfig = ""): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "workbench-web-")));
  try {
    if (initialize === initializeGit && !extraConfig)
      template(root, undefined, (directory) => {
        seedProject(directory, initializeGit, "");
      });
    else seedProject(root, initialize, extraConfig);
    return root;
  } catch (error) {
    rmSync(root, { recursive: true, force: true });
    throw error;
  }
}
