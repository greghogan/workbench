import { repositoryIdentityPath } from "../git/local-identity.js";
import { checkoutRegistrationPath } from "../projects/checkout-identity.js";
import { realpathSync } from "node:fs";
import { join } from "node:path";
import { gitEnvironment } from "../distribution/update-git.js";
import { repositoryLayout } from "../git/refs.js";
import { userDirectory } from "../storage/storage.js";

/** Repository identity groups related checkouts without depending on their branch or history. */
export function taskRepositoryDirectory(root: string): string | undefined {
  const layout = repositoryLayout(root, gitEnvironment(), true);
  return layout ? realpathSync.native(layout.common) : undefined;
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
