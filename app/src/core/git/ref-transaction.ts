import { gitBytes } from "./git-snapshot.js";

export type RefEdit =
  | { kind: "create"; ref: string; after: string }
  | { kind: "update"; ref: string; before: string; after: string }
  | { kind: "delete"; ref: string; before: string }
  | { kind: "verify"; ref: string; before?: string };

export function refEditCommands(edit: RefEdit, direct = false): string[] {
  const fields = [edit.kind, edit.ref];
  if ("after" in edit) fields.push(edit.after);
  if ("before" in edit) fields.push(edit.before);
  const command = fields.join(" ");
  return direct ? ["option no-deref", command] : [command];
}

export function runRefTransaction(root: string, commands: readonly string[], reflog = false): void {
  if (commands.length)
    gitBytes(
      root,
      ["update-ref", ...(reflog ? ["--create-reflog"] : []), "--stdin"],
      `start\n${commands.join("\n")}\nprepare\ncommit\n`,
    );
}
