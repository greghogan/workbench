---
name: external-project-review
description:
  Commission an independent review of a project or selected area through another agent harness. Use when the developer
  requests an external review or explicitly includes one in a project audit.
---

# External project review

Use the developer's requested project, revision, focus, and boundaries. Default to the current committed revision even
when the request is for a full review. Include staged or unstaged files only when requested and identify their exact
snapshot. For a full review, cover the main developer and consuming-project workflows, architecture, failure and
recovery paths, tests, and documentation. Follow relevant callers beyond a narrow focus when the approved source
permits it.

Honor any harness, model, reasoning effort, and budget the developer specifies. Otherwise choose an available harness
that can start a fresh session under the required access constraints. Prefer an independent model family when available.
Choose effort for the scope and start with one reviewer. Use another pass for a consequential disputed finding or a
distinct area requiring more depth. Read the harness's instructions or help to verify how to start a fresh session,
limit access, and capture the report. Tell the developer if an explicit selection is unavailable.

Before starting, tell the developer what revision or snapshot will be sent, the focus, the receiving harness or
provider and model, and whether the reviewer can run checks. Show the brief when requested or when a material scope
choice needs their input. Resolve unclear authorization for sharing unpublished or private material before sending it.
A local commit does not establish that authorization. Follow the repository's applicable publication policy.

Give the reviewer an isolated, read-only export of the authorized files. Exclude repository metadata, local policy
state, credentials, and unrelated paths. A detached worktree can be useful for local review with access to existing
Git metadata. When external review genuinely needs Git history, use a separate checkout with only the authorized
history. Check exported contents, including tracked credentials and symlinks that could point outside the export.
For a small static review, attach the authorized files in a session with tools disabled. Give approved checks a
disposable writable location. Enforce access through the execution environment and avoid inheriting unrelated
credentials, configured integrations, or permission overrides. If no available harness can respect the approved
boundary, keep the brief local and report what prevented the review.

Give the fresh reviewer the intended behavior, relevant project instructions, scope, and available verification.
Withhold the lead's preliminary findings on the first pass. Ask the reviewer to challenge assumptions by tracing real
callers and failure paths. For each finding, request the file and line, triggering workflow, expected and observed
behavior, user impact, and evidence or uncertainty. Ask for the smallest plausible correction and how to check it.
Ask the reviewer to identify material gaps in what it inspected.

Treat the report as evidence. Verify material claims against the reviewed snapshot and applicable policy. Compare
findings with existing project feedback where available. Tell the developer which findings are confirmed, which are
duplicates or unsupported, and which require further evidence or a design decision. Keep the brief, snapshot identity,
reviewer settings, and report available through that assessment. The calling agent remains responsible for authorized
fixes, verification, review receipts, and history.
