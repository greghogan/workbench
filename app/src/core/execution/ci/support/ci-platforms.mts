export const ciPlatforms = {
  "linux-x64": { os: "linux", architecture: "x64", github: "ubuntu-26.04" },
  "linux-arm64": { os: "linux", architecture: "arm64", github: "ubuntu-26.04-arm" },
  "macos-arm64": { os: "macos", architecture: "arm64", github: "macos-26" },
  "windows-x64": { os: "windows", architecture: "x64", github: "windows-2025" },
} as const;

export type CIPlatform = keyof typeof ciPlatforms;
export function isCIPlatform(value: unknown): value is CIPlatform {
  return typeof value === "string" && Object.hasOwn(ciPlatforms, value);
}

export function ciPlatform(os: string, architecture: string) {
  const key = `${os}-${architecture}`;
  if (!isCIPlatform(key)) throw new Error(`Unsupported CI platform: ${key}`);
  return ciPlatforms[key];
}

export const defaultCIArchitectures = { linux: ["x64"], macos: ["arm64"], windows: ["x64"] };

export function ciToolProfileApplies(
  profile: { paths: readonly unknown[]; platforms?: readonly unknown[] },
  path: string,
  platform: string,
): boolean {
  return profile.paths.includes(path) && (!profile.platforms || profile.platforms.includes(platform));
}
