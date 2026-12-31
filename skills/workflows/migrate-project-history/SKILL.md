---
name: migrate-project-history
description: Review and reconcile a Git project commit by commit on a separate migration branch before a developer decides whether to replace the original history. Use for an explicitly requested history migration or full-series audit.
---

# Review and reconcile project history

Review each commit as a release someone can check out and use. A reader should understand it using that snapshot
and its ancestors. Start at the first commit and continue through the selected tip.

## Preserve the starting point

Record the original branch and tip, create a backup ref, and use a separate migration branch in a dedicated
worktree. Leave the original branch, index, and working files intact. For a review-only request, report findings
before making any edits.

Read the project’s agent instructions, charter, decision records, and quality configuration. Identify the
required checks, review rules, and signing process before rewriting history.

List all commits reachable from the selected tip in parent-before-child order. Preserve merge topology and
review each merge resolution against its parents. Map the commits to their owning tasks and delivery checklist
items where those records exist. Judge early commits against the records then available.

Flag gaps, misplaced changes, and dependencies that appear in the wrong order. Follow the project’s delivery
rules. Prefer one commit per checklist item when the project has no rule. Split, combine, or reorder commits
within a task when that improves coherence.

## Review each commit in order

1. **Read the message and the complete diff.** Explain what the commit delivers, why it belongs here, and
   whether a user can exercise it at this point. Look for unrelated changes, missing prerequisites, and
   references to other branches, superseded implementations, or future work.
2. **Compare the implementation with the records.** Check the owning task, any added or edited ADRs, environment
   and experiment records, user documentation, examples, and generated files. Confirm that claims match what
   this snapshot implements and what the evidence demonstrates.
3. **Exercise the affected workflows.** Use the normal entry points. Check successful use, invalid input,
   partial failure, interruption, retry, and recovery where relevant. Follow the effects on existing callers and
   stored data.
4. **Review test quality.** Remove or refactor redundant, brittle, or superficial tests. Replace weak assertions
   with checks of meaningful behavior. Exercise both outcomes of critical decisions, especially those governing
   publication, deletion, and recovery.
5. **Update toolchains and dependencies at first introduction.** Choose current supported versions. Verify
   origin and compatibility, then carry the pins through lockfiles, installers, examples, images, and CI. If a
   later commit only upgrades an already current pin, record its disposition in the ledger. Follow project
   approval rules for protected changes.
6. **Fix findings where they originate.** Fold each correction and its regression coverage into the commit that
   introduced the behavior. Recheck later commits that depend on it. Avoid cleanup commits that leave earlier
   snapshots broken.
7. **Check the commit message.** Make the subject describe the actual delivery. Use the body to explain
   significant behavior and reasoning. Follow the project’s style and width limits.

## Keep records coherent across history

Reconcile every affected record, including previously approved or accepted records. Respect the project's
authorship rules. Refer human-only edits to the author, and submit revised records for the required human
review. Preserve the evidence of earlier decisions. Never infer a fresh approval from an old one.

ADRs explain durable decisions and their rationale. Update them as those decisions evolve. Task records describe
the scope, user-visible behavior, and verification for that delivery. Keep implementation detail in code and
operational instructions in the documentation.

Carry the reviewed task plan consistently through its commits. Advance the checklist and implementation account
with each delivery. Record final status and acceptance only when applicable. Review the accumulated task as a
whole after its last commit.

## Verify every retained commit

Choose fast checks from the project's configured gate and run them first. Once the commit is coherent, run the
full configured gate on its exact tree. Enforce the project's configured coverage scope, exclusions, and
thresholds. Report actual line, function, region, and branch counts where available. Keep the project's minimums
unchanged.

Keep a resumable ledger outside the worktree. For each original commit, record the replacement commit or
disposition, parent and tree IDs, task and checklist item, findings, upgrades, check results, coverage, evidence
paths, and outstanding decisions. Include the backup ref and migration branch in the ledger.

Stop at the first failing snapshot. Fix the cause at its introduction, replay affected descendants, and resume
verification from the earliest changed tree. Reuse evidence only when its inputs still match. Recheck message,
ancestry, and signature rules after metadata changes and repeat any checks that depend on them.

## Finish the series

Audit the entire history for commit order, messages, progressive task records, signatures, and clean
intermediate snapshots. Compare the final tree with the starting tip and account for every intentional
difference. Report any remaining human approvals or hosted checks separately.

Present the migration branch and ledger to the developer. Leave signing to the developer. After signing, verify
the signatures, reviewed trees, messages, and parent chain. Require explicit developer confirmation before
replacing the original branch, including `main`. Check that the original tip still matches the recorded starting
point before moving it. Obtain separate authorization before publishing.

### Compare the proposed series before signing

From the repository root run `node PATH/compare-deliveries.mjs ORIGINAL CANDIDATE`, using the helper beside this
skill. Save its JSON with the migration ledger. Compare the resolved tips, final delta, affected paths, record changes,
and paths shared across deliveries. A changed subject or series length requires aligning the series with the ledger
before comparing individual commits. For a pure squash, compare the candidate tree to the reviewed snapshot, including
any previously untracked files. Use the project's serialized-delivery validation for checklist progression.

For each generator identified in an affected snapshot, verify its output at the first changed input and each later
change to the inputs, generator, tool pin, or outputs until the trees converge. Include both sides of file moves and
splits. Use each snapshot's own declared generation check in its isolated migration worktree. Record the revision,
command, and result alongside the commit check. Reuse a passing result only for identical inputs and generator.
Check the signature report again after signing. A file list alone cannot establish the correctness of a delivery.
