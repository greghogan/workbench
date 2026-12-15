---
status: Accepted
---

# TSK-K: Rename projects and relocate checkouts

## Review summary

Let developers find a registered checkout by its name, previous path, or registration ID when it moves. Support a
project ID rename on its own and as part of relocation. A project ID is the prefix in a record reference such as
`example-project:TSK-0`. A registration identifies one checkout in the local project list. Multiple checkouts or
worktrees can share the same project name.

Changing a scope ID can leave pending publication reviews pointing to task references that no longer resolve. Apply the
scope change and local reference updates together so pending work and its review history stay connected.

### Developer workflow

```sh
workbench project relocate old-project /new/path/example-project --rename example-project
workbench project rename old-project example-project
```

After moving the checkout, the first command shows the proposed registration update and root scope rename. Omit
`--rename` for a directory move alone. The second command shows the proposed rename of a root or subproject scope in the
current repository.

Resolve the relocation source by an exact saved name when it identifies one registered checkout. Accept an explicit
previous path or the registration ID from `workbench project --json` to disambiguate. If a name selects multiple
checkouts, show their saved paths and registration IDs and ask for one of those selectors. Show the selected source
path, destination path, and old and new scope IDs in the preview. At registration, store the registration ID in the
checkout's Git worktree metadata. Keep the path and last registered scope in the local registry. Require a matching
marker at the destination before transferring the registration. If the marker is missing, explain that the checkout must
be registered before moving it. Show any affected paths that already have staged changes.

In an interactive terminal, show the preview and apply it when the user confirms. For noninteractive use, print the
preview and its digest. Apply it with `--apply --expected DIGEST`. Revalidate the preview at apply time in both modes.
Refuse an invalid or occupied scope ID, an occupied destination registration, a stale preview, and conflicts with
concurrent work. Apply repository edits as unstaged changes and preserve the index. Review them through the normal
workflow. A developer or agent can fold the rename into an appropriate existing commit or commit it separately.

If the scope ID was already corrected, preview repairing its remaining local associations with the same
`workbench project rename OLD_ID NEW_ID` command. Require retained evidence that ties both IDs to the same scope
directory and the affected records. If the evidence is incomplete or ambiguous, show what needs resolving.

### Reference and review continuity

Update the scope declaration, structured project-owned references in records and configuration, and generated maps and
agent context. Match the complete scope ID where the reference resolves to the renamed scope. Retain unrelated prose and
adopted upstream snapshots. Report references outside the editable scope for the developer to review.

Carry the active queue, named plans, pending publication associations, and current review state to the new reference
where ownership is established. A move preserves the checkout that owns a transfer. Finish affected transfers or delete
their redundant drafts before renaming a scope. Carry pending plan deletions with the saved versions they identify.
Preserve source snapshots and original receipts. Carry review or implementation evidence forward only where its exact
reviewed inputs and provenance satisfy the relevant gate. Present changed reviewable records with their last reviewed
baseline and request renewed review where required. Preserve access to the checkout through its existing registry entry.

Make registration, repository edits, and local state migration part of one recoverable operation. Apply file edits in
the selected checkout. List linked worktrees whose branches still declare the old ID. They keep their local references
until their branches adopt the rename. Report the affected checkout or state when edits conflict. From the destination
checkout, `workbench project recover` resumes an interrupted migration. Recovery applies each change once and preserves
intervening user edits.

#### Serialized task history

Match tasks across a verified scope rename by scope directory and record identity. Carry task ordering across the
rename. Recognize changes to scoped references introduced by the rename when comparing task delivery across adjacent
commits. Evaluate accompanying task changes under the existing delivery rules. Keep original review receipts bound to
their snapshots. Scope mapping used to compare delivery history does not change which bytes a review covers.

## Delivery checklist

- [x] Identify and relocate registered checkouts by name, previous path, or registration ID.
- [x] Rename a project ID in place or during relocation and preserve task and review continuity.

## Implementing-agent detail

Reuse relocation's registry update and evidence validation, the project identity validator, structured reference and
Markdown link handling, map generation, and existing locks and recovery support. Share one migration path between a
rename in place and a rename during relocation. Bind confirmation to the observed registration, repository files and
refs, and local state. Document checkout relocation, scope renaming, and the combined workflow in the adoption guide.

## Verification

- Relocate by a unique saved name, a previous path, and a registration ID. Verify that duplicate names list every
  matching registration. Use two registered clones with the same name and Git history to verify that selecting the wrong
  destination is detected. Check refusal for a missing or mismatched marker and an occupied destination. Verify that
  interactive confirmation applies the shown preview and declining it preserves state. Verify that noninteractive
  application requires the matching digest.
- Move and rename a root scope together in a fixture with tasks, plans, open reviews, and pending publication
  associations. Also rename a subproject in place. Verify record lookups, generated maps, and browser registration.
- Create a stale pending task association by changing a scope ID before updating local review state. Confirm that repair
  leaves committed contents intact and that publication recognizes the current task and still checks required
  acceptance, review, and signatures.
- Check serialized history with several existing tasks, for a rename by itself and for a rename folded into an otherwise
  valid delivery commit. Verify that an accompanying change delivering multiple tasks is still refused. Check that later
  delivery order follows the task's original scope.
- Check that a protected record changed by the rename returns to review against the correct baseline. Preserve readable
  receipts for historical commits even when the scope name in those commits differs.
- Verify invalid and occupied IDs, a linked branch that still uses the old ID, conflicting edits, and stale previews.
  Interrupt after updating the registry and before migrating the queue. Recover from the destination checkout and
  confirm each change applies once. Verify the proposed file changes are unstaged and existing index entries are
  preserved.
- Start a transfer, move its checkout, and retire its draft after committing the numbered task. Verify an affected
  transfer blocks scope rename with its task identified. Delete a saved plan, rename its scope, and checkpoint the
  deletion. Recover an interrupted rename from the owning checkout after trying a sibling worktree.

## Implementation account

Each Git worktree stores its registration ID. Relocation resolves a saved name, path, or ID, checks the matching marker
at the new location, and revalidates the preview under the registry lock. The existing registration keeps its browser
address, queue, reviews, and ownership of ongoing transfers. Temporary registration retirement requires a matching local
CI recovery receipt and preserves retained caches and evidence.

A scope rename applies the reviewed edits to the working tree and migrates pending task associations, saved plans, and
review links. Linked worktrees retain their scope declarations until their branches adopt the change. Workbench checks
for conflicting decision history before applying files or refs. Returning to a former scope can preserve exact decisions
for the same task when Git proves continuity. Original decisions and review snapshots remain tied to the contents
reviewed. Serialized delivery uses the record path to preserve task order across the rename and identify changes limited
to scoped references.

Moves and renames share recovery. The recovery record keeps the expected versions of affected files, queue entries, and
planning refs, so resuming from the owning checkout preserves intervening edits and stops on conflicts.
