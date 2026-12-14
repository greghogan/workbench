---
status: Accepted
---

# TSK-J: Git publication readiness

## Review summary

Use `workbench pre-push --status` to find outstanding work before pushing. Show the selected destination and outgoing
revision, group independent blockers, and order next steps so that decisions and review precede finalization and
signing. Include the affected tasks, commits and applicable commands in JSON.

Share eligibility rules with the Git hook. Inspect the configured destination or an explicit selection, respecting
ordinary branches, temporary branches, tags and planning storage. Use local evidence by default and make remote
verification explicit. Report what remains unknown, including checks that only the actual push can establish.

Offer `review.serialized_tasks` for projects that deliver tasks in order. Apply it from the enabling commit onward.
Require linear outgoing history, one task per delivery commit, and consecutive delivery commits in task ID order within
each project. Enable the policy for Workbench.

Inspection does not publish, run project checks, change Git references or record decisions. The pre-push hook checks the
exact updates selected by Git.

## Delivery checklist

- [x] Share publication eligibility inspection with Git hook enforcement.
- [x] Report readiness, unresolved requirements and remedies in the CLI, JSON and hook diagnostics.
- [x] Integrate agent workflows and exercise publication across the supported Git histories and destinations.
- [x] Enforce opt-in serialized task delivery in readiness inspection and the Git hook.

## Verification

Compare inspection and enforcement in local repositories with missing reviews, provisional history, signature
requirements and multiple destinations. Exercise unavailable receivers, new branches, temporary transfers and changed
outgoing revisions. Confirm that inspection leaves repository and review state unchanged. Exercise the serialized policy
with linear and merged history, ordered and interrupted deliveries, multiple projects, and activation after an earlier
merge.

## Implementation account

Readiness and the Git hook share the eligibility rules for human decisions, accumulated review, provisional commits,
signatures, and serialized delivery. They identify deliveries from the committed task records and supporting files.
Serialized delivery uses the same outgoing range as review enforcement and reports the commits and tasks to reorder. The
hook applies the rules to the updates Git actually selected.

The CLI reports the selected local and destination refs, orders blockers, and gives exact review boundaries. It states
which conclusions depend on contacting the receiver. Agent workflows use the report before publication, and repository
tests cover tracked and unavailable destinations, temporary branches, tags, and multiple push URLs.
