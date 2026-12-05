const groups = {
  "check-scheduling": {
    files: ["app/test/core/execution/checks/check_scheduling.test.mts"],
  },
  "windows-process-ownership": {
    target: "windows-x64",
    files: ["app/test/integration/tooling/windows_process.test.mts"],
  },
  "rust-release": {
    files: ["app/test/core/toolchains/rust_release.test.mts"],
  },
} satisfies Record<string, { target?: string; files: string[] }>;

export function diagnosticFiles(group: string, target: string): readonly string[] {
  if (!Object.hasOwn(groups, group)) throw new Error(`Unknown diagnostic test group: ${group}`);
  const selection: { target?: string; files: string[] } = groups[group as keyof typeof groups];
  if (selection.target && selection.target !== target) throw new Error(`${group} requires ${selection.target}`);
  return selection.files;
}
