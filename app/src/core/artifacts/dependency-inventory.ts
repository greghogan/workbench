/** Paths below the prepared cache root and the workflows that can reuse their contents. */
const inputs: readonly {
  path: string;
  archive?: "toolchain" | "development";
  oci?: boolean;
  nativeOnly?: boolean;
  managedPath?: string;
}[] = [
  { path: "authentication", archive: "toolchain", oci: true },
  { path: "downloads", archive: "toolchain", oci: true },
  { path: "go-mod", archive: "development", oci: true },
  { path: "npm", archive: "development", oci: true },
  { path: "pip", archive: "development", oci: true },
  { path: "uv", archive: "development", oci: true },
  { path: "xdg", archive: "development", oci: true },
  // These paths are tied to a prepared environment, SDK or package-manager layout.
  { path: "package-managers" },
  { path: "toolchains/vcpkg", nativeOnly: true },
  { path: "toolchains/xdebug", nativeOnly: true },
  // Gradle needs the verified compiler receipt and archives from the acquisition guest.
  { path: "toolchains/kotlin-native", nativeOnly: true },
  { path: "vcpkg" },
  { path: "ci/cargo/registry", managedPath: "cargo/registry" },
  { path: "ci/cargo/git", managedPath: "cargo/git" },
];

export const portableOciDevelopmentRoots = inputs.filter(({ oci }) => oci).map(({ path }) => path);

export function portableNativeRoots(kind: "toolchain" | "development") {
  return inputs.filter(({ archive }) => archive === "toolchain" || archive === kind).map(({ path }) => path);
}

export function preparedDependencyPaths(managed: boolean) {
  return inputs.flatMap(({ path, nativeOnly, managedPath }) => {
    // Managed images can use either Cargo home, depending on the profile command.
    if (managed && nativeOnly) return [];
    return managed && managedPath ? [path, managedPath] : [path];
  });
}
