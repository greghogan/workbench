import { execFileSync } from "node:child_process";
import { readConfig } from "../../projects/project-configuration.js";
import {
  CIProvider,
  repositoryIdentity,
  repositoryTransport,
  type CIDestination,
  type ImageBuilder,
} from "./ci-hosting.js";

export function remoteTransport(root: string, remote: string): string {
  if (!/^[A-Za-z0-9][A-Za-z0-9_./-]*$/.test(remote)) throw new Error("Invalid Git remote name");
  const urls = execFileSync("git", ["-C", root, "remote", "get-url", "--push", "--all", remote], { encoding: "utf8" })
    .trim()
    .split("\n");
  if (urls.length !== 1) throw new Error("Select a remote with exactly one push URL for CI setup");
  repositoryTransport(urls[0] ?? "");
  return urls[0] ?? "";
}

export const remoteRepository = (root: string, remote: string) => repositoryIdentity(remoteTransport(root, remote));

/** Match the actual push destination, so an alias moved to another server cannot reuse its old CI declaration. */
export function pushCIDestinations(root: string, remote?: string, url?: string): (CIDestination | undefined)[] {
  const destinations = readConfig(root).ci?.destinations ?? [];
  if (!destinations.length) return [undefined];
  if (!remote && !url) return destinations;
  const transport = url ?? remoteTransport(process.env.WORKBENCH_LOCAL_CONFIG_ROOT ?? root, remote ?? "");
  const key = repositoryTransport(transport);
  const exact = destinations.filter((entry) => entry.transports?.some((alias) => repositoryTransport(alias) === key));
  const selected = exact[0] ?? destinations.find((entry) => entry.repository === repositoryIdentity(transport));
  if (!selected)
    throw new Error(
      "Push destination has no CI declaration; run workbench ci setup --remote REMOTE, or configure ci.destinations explicitly",
    );
  return [selected];
}

export function ciDestination(root: string, name: string): CIDestination {
  const destinations = readConfig(root).ci?.destinations ?? [];
  const selected = destinations.find((entry) => entry.remote === name);
  if (!selected)
    throw new Error(
      destinations.length
        ? `Unknown CI destination '${name}'. Configured destinations: ${destinations.map((entry) => entry.remote).join(", ")}.`
        : "No CI destinations are configured. Run 'workbench ci setup --remote REMOTE' to configure one.",
    );
  return selected;
}

export function rehearsalDestination(root: string, remote?: string): CIDestination | undefined {
  if (remote) return ciDestination(root, remote);
  const destinations = readConfig(root).ci?.destinations ?? [];
  const selected = destinations.find(({ remote }) => remote === "origin") ?? destinations[0];
  if (destinations.length > 1 && selected?.remote !== "origin")
    throw new Error("Select a local CI destination with --remote");
  return selected;
}

export function pairedRegistries(
  provider: CIProvider,
  repository: string,
  images: readonly (readonly [string, "development" | "toolchain"])[],
  registry?: string,
) {
  const url = new URL(repository);
  const base =
    registry ??
    (provider === CIProvider.GitHub && url.hostname === "github.com"
      ? `ghcr.io${url.pathname}`
      : provider === CIProvider.GitLab && url.hostname === "gitlab.com"
        ? `registry.gitlab.com${url.pathname}`
        : undefined);
  if (!base && images.length)
    throw new Error("Self-hosted CI requires --registry HOST/NAMESPACE when prepared images are configured");
  if (!base) return {};
  return Object.fromEntries(
    images.map(([builder, kind]) => [builder, `${base}/${kind}-${builder}`.toLowerCase()]),
  ) as Partial<Record<ImageBuilder, string>>;
}
