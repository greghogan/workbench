import { repositoryIdentityPath } from "../git/local-identity.js";
import { checkoutRegistrationPath } from "../projects/checkout-identity.js";
import { spawnSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { join, resolve } from "node:path";
import { gitEnvironment } from "../distribution/update-git.js";
import { repositoryLocation } from "../git/repository-reads.js";
import { userDirectory } from "../storage/storage.js";

/** Repository identity groups related checkouts without depending on their branch or history. */
export function taskRepositoryDirectory(root: string): string | undefined {
  const env = gitEnvironment();
  const common = repositoryLocation(
    root,
    "--git-common-dir",
    () => {
      const result = spawnSync("git", ["-C", root, "rev-parse", "--path-format=absolute", "--git-common-dir"], {
        encoding: "utf8",
        env: { ...env, GIT_OPTIONAL_LOCKS: "0" },
      });
      if (result.error && (!("code" in result.error) || result.error.code !== "ENOENT")) throw result.error;
      return result.status === 0 ? result.stdout.trim() : "";
    },
    env,
  );
  return common ? realpathSync.native(resolve(root, common)) : undefined;
}

export function taskProjectStateFile(id: string, category: "task-decisions" | "task-implementations"): string {
  return join(userDirectory("state"), category, id + ".json");
}

/** A first write changes which queue and decision files a workspace needs to watch. */
export function taskStateInputs(root: string): string[] {
  const checkout = checkoutRegistrationPath(root);
  const common = taskRepositoryDirectory(root);
  return [...(checkout ? [checkout] : []), ...(common ? [repositoryIdentityPath(common)] : [])];
}
