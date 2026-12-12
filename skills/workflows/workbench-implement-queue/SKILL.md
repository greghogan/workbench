---
name: workbench-implement-queue
description: Implement an approved Workbench task or work through the local queue when the developer directs it.
---

# Implement queued work

1. Use `workbench queue --ready` to find work eligible in the selected checkout. Follow the developer's direction
   or take the first eligible item. For an experiment (`EXP`), follow `run-experiment` and use `workbench experiment start REF`
   unless already running. The remaining steps apply to tasks. Claim a task with `workbench queue start REF`. Use the
   numbered reference returned when starting a named plan. Read the approved task and applicable decisions before editing.
2. If the approved scope needs to change materially, use `workbench task replan REF` and wait for the revised
   approval. Use `workbench queue block REF "Reason"` for an independent blocker. The queue retains the task's position.
3. Keep the owning record current across its delivery commits. Use `review-changes` to review the pending changes and
   the accumulated delivery. Run the applicable configured checks. Where configured, record the exact change and task
   review receipts using the inspected digests and actual verification.
4. Record the verified delivery with `workbench queue implemented REF --evidence "Checks and outcome"`. Inspect the
   queue to confirm that the current delivery is ready for human acceptance. If a later edit or squash makes
   verification stale, verify the revised delivery and record its evidence again.

Report the verification and the next human decision. Continue in queue order when the developer asked to work
through the queue and the next task is eligible. Human approval, outcome acceptance, and publication authorization
remain separate.

When preparing for publication, inspect `workbench pre-push --status` for the intended destination. Resolve each
outstanding review against the reported revisions. Leave human decisions to the developer.
