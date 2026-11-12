import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { userInfo } from "node:os";
import { basename, dirname, isAbsolute, join } from "node:path";
import { writeAtomic, writeNew } from "../runtime/file-publication.mjs";
import { compactDigest } from "../runtime/compact-digest.js";
import { ownedPath } from "../runtime/paths.js";
import { distributionRoot } from "../projects/project-context.js";
import type { BuildPaths } from "./builds.js";

type ProfileRole = "environment" | "pending" | "runtime" | "manager" | "image";
const roles: ProfileRole[] = ["environment", "pending", "runtime", "manager", "image"];
const receipt = (role: ProfileRole) => `.workbench-guix-${role === "environment" ? "" : `${role}-`}root.json`;
const suffix = (role: ProfileRole) => (role === "environment" ? "" : `-${role}`);
const owner = (directory: string) => createHash("sha256").update(directory).digest("hex") + "\n";
const rootName = (directory: string, role: ProfileRole) => `workbench-${compactDigest(directory)}${suffix(role)}`;
const legacyRootName = (directory: string, role: ProfileRole) => `workbench-${owner(directory).trim()}${suffix(role)}`;
const ownerFile = (profile: string) => join(dirname(profile), `.${basename(profile)}.owner`);

function profileLink(profile: string): boolean {
  const metadata = lstatSync(profile, { throwIfNoEntry: false });
  if (metadata && (!metadata.isSymbolicLink() || metadata.uid !== process.getuid?.()))
    throw new Error(`${profile}: expected your registered Guix profile symlink`);
  return metadata !== undefined;
}

function ownsProfile(profile: string, directory: string): boolean {
  const linked = profileLink(profile);
  const marker = ownerFile(profile);
  const metadata = lstatSync(marker, { throwIfNoEntry: false });
  if (!metadata) {
    if (linked) throw new Error(`${profile}: Guix profile has no ownership marker`);
    return false;
  }
  if (!metadata.isFile() || metadata.uid !== process.getuid?.() || readFileSync(marker, "utf8") !== owner(directory))
    throw new Error(`${profile}: Guix root belongs to another dependency cache`);
  return true;
}

function recordedProfile(directory: string, role: ProfileRole): string | undefined {
  const path = ownedPath(directory, receipt(role));
  if (!existsSync(path)) return;
  const { path: profile } = JSON.parse(readFileSync(path, "utf8")) as { path?: unknown };
  const names = [rootName(directory, role), legacyRootName(directory, role)];
  if (
    typeof profile !== "string" ||
    !isAbsolute(profile) ||
    !names.some((name) => profile.endsWith(`/${join("profiles/per-user", userInfo().username, name)}`))
  )
    throw new Error(`${path}: invalid Guix root ownership`);
  ownedPath("/", dirname(profile).slice(1));
  profileLink(profile);
  return profile;
}

export function managedProfilePath(paths: BuildPaths, role: ProfileRole = "environment"): string {
  if (paths.identity.environment !== "guix") return join(paths.dependencies, "profile");
  const state = process.env.GUIX_STATE_DIRECTORY ?? "/var/guix";
  if (!isAbsolute(state)) throw new Error("GUIX_STATE_DIRECTORY must be absolute");
  // An unprivileged daemon cannot traverse private XDG cache directories. Keep only the public store link here.
  return join(state, "profiles/per-user", userInfo().username, rootName(paths.dependencies, role));
}

export function prepareManagedProfile(paths: BuildPaths, profile: string, role: ProfileRole = "environment"): void {
  if (paths.identity.environment !== "guix") return;
  const parent = dirname(profile);
  try {
    mkdirSync(parent, { recursive: true, mode: 0o755 });
  } catch (error) {
    if (!["EACCES", "EPERM"].includes((error as NodeJS.ErrnoException).code ?? "")) throw error;
    // Opening the store lets the daemon create its per-user directory on a user's first invocation.
    const result = spawnSync("guix", ["gc", "--list-roots"], { stdio: "ignore" });
    if (result.error || result.status !== 0)
      throw new Error("Could not initialize the Guix profile directory", { cause: error });
    mkdirSync(parent, { recursive: true, mode: 0o755 });
  }
  ownedPath("/", realpathSync(parent).slice(1));
  if (lstatSync(parent).uid !== process.getuid?.())
    throw new Error(`${parent}: Guix profile directory is not owned by you`);
  const directory = paths.dependencies;
  const current = join(realpathSync(parent), basename(profile));
  const previous = recordedProfile(directory, role);
  const legacy = join(dirname(current), legacyRootName(directory, role));
  if (basename(current) !== rootName(directory, role) || (previous && previous !== current && previous !== legacy))
    throw new Error(`${current}: Guix root ownership changed; prune the previous environment first`);
  if (!ownsProfile(current, directory)) {
    try {
      writeNew(ownerFile(current), owner(directory), 0o600);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST" || !ownsProfile(current, directory)) throw error;
    }
  }
  if (previous === legacy && profileLink(legacy)) {
    const target = realpathSync(legacy);
    if (!profileLink(current)) symlinkSync(target, current);
    else if (realpathSync(current) !== target) throw new Error(`${current}: conflicting Guix profile migration`);
    // Keep the old registration until the daemon has accepted its replacement.
    const bootstrap = join(distributionRoot(paths.identity.checkout), "scripts/ci-guix-bootstrap.scm");
    const registered = spawnSync("guix", ["repl", bootstrap, "register-root", current], { stdio: "inherit" });
    if (registered.error || registered.status !== 0)
      throw new Error(`${current}: could not register the replacement Guix root`, { cause: registered.error });
    rmSync(legacy);
  }
  writeAtomic(ownedPath(directory, receipt(role)), JSON.stringify({ path: current }) + "\n", 0o600);
}

/** Validate every registration before deleting any member of a cache selection. */
export function guixProfileRegistrations(directory: string): { role: ProfileRole; path: string }[] {
  return roles.flatMap((role) => {
    const profile = recordedProfile(directory, role);
    if (!profile) return [];
    const current = join(dirname(profile), rootName(directory, role));
    const active = ownsProfile(current, directory);
    // A failed migration may retain both names. Pruning must release both roots.
    return profile !== current && active
      ? [
          { role, path: profile },
          { role, path: current },
        ]
      : [{ role, path: profile }];
  });
}

export function releaseGuixProfiles(directory: string): void {
  for (const { path, role } of guixProfileRegistrations(directory)) {
    rmSync(path, { force: true });
    if (basename(path) === rootName(directory, role)) rmSync(ownerFile(path), { force: true });
  }
}
