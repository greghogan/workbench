export interface SupportingFileChange {
  name: string;
  change: "added" | "changed" | "removed";
}

interface SupportingFile {
  name: string;
  executable: boolean;
}

export function taskFileChanges<T extends SupportingFile>(
  beforeFiles: readonly T[],
  afterFiles: readonly T[],
  identity: (file: T) => string,
): SupportingFileChange[] {
  const previous = new Map(beforeFiles.map((file) => [file.name, file])),
    current = new Map(afterFiles.map((file) => [file.name, file]));
  return [...new Set([...previous.keys(), ...current.keys()])].sort().flatMap((name): SupportingFileChange[] => {
    const before = previous.get(name),
      after = current.get(name);
    if (!before) return [{ name, change: "added" }];
    if (!after) return [{ name, change: "removed" }];
    return identity(before) !== identity(after) || before.executable !== after.executable
      ? [{ name, change: "changed" }]
      : [];
  });
}
