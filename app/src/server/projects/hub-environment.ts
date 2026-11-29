/** A multi-project service resolves checkout preferences for each selected project, not its launcher's build session. */
export function projectHubEnvironment(environment: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const result = { ...environment };
  const scopedStorage = Boolean(environment.WORKBENCH_STORAGE_PROJECT);
  for (const name of [
    "WORKBENCH_PROJECT_ROOT",
    "WORKBENCH_LOCAL_CONFIG_ROOT",
    "WORKBENCH_EPHEMERAL_CHECKOUT",
    "WORKBENCH_CONTAINER_CHECKOUT",
    "WORKBENCH_STORAGE_PROJECT",
    "WORKBENCH_BUILD_DIR",
    "WORKBENCH_DEPENDENCIES_DIR",
    "WORKBENCH_DIST_DIR",
    "WORKBENCH_TOOLCHAIN",
    "WORKBENCH_TOOLCHAIN_ROOT",
    "WORKBENCH_PROFILE_CONTEXT",
    "WORKBENCH_WORKSPACE_CONTEXT",
    "WORKBENCH_POLICY_REVIEW",
    "WORKBENCH_COLLECTIONS_MATERIALIZED",
    "WORKBENCH_CI_TARGET",
    "WORKBENCH_CI_TARGETS",
  ])
    Reflect.deleteProperty(result, name);
  if (scopedStorage)
    for (const name of ["WORKBENCH_STORAGE_ROOT", "WORKBENCH_STORAGE_EXTERNAL"]) Reflect.deleteProperty(result, name);
  return result;
}
