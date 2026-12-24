/** Report additions, removals and version changes without exposing repository URLs or credentials. */
export function lockChanges(
  before: readonly { name: string; version: string }[],
  after: readonly { name: string; version: string }[],
) {
  const packages = (items: typeof before) => new Map(items.map((item) => [item.name, item.version]));
  const old = packages(before),
    current = packages(after);
  return [...new Set([...old.keys(), ...current.keys()])].sort().flatMap((name) => {
    const left = old.get(name),
      right = current.get(name);
    return left === right ? [] : [name + " " + (left ?? "new") + " → " + (right ?? "removed")];
  });
}
export function reportLockChanges(
  manager: string,
  before: Parameters<typeof lockChanges>[0],
  after: Parameters<typeof lockChanges>[1],
) {
  const lines = lockChanges(before, after);
  if (lines.length) console.log(manager + " changes:\n" + lines.join("\n"));
}
