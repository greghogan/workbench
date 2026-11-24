/** Network access, manual invocation and reuse are independent check policies. */
export const acquisitionRoles = ["setup", "acquire"];
const releases = ["release", "release-verify"];
const maintenance = ["clean", "distclean", ...releases, "compatibility-setup", "compatibility-test"];
export const manualCheckRoles = [...maintenance, "format-write"];
export const connectedOperations = new Set([
  ...acquisitionRoles,
  ...maintenance,
  "dependency-lock",
  "advisory",
  "integration",
]);
export const regularRunnerRoles = new Set([...acquisitionRoles, ...releases, "build", "format-write", "docs"]);
