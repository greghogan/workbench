# Work with records

Use `workbench review --explain PATH` to inspect the confirmation for a project-relative file on disk.
Add `--commit REVISION` to inspect a retained commit. A confirmation applies to that exact change, including its
prior version. Comments, task acceptance and agent verification are separate decisions. Run
`workbench update COMMIT --plan` with the target Workbench commit to preview the update. The target executable
checks the proposed configuration and record links and reads local review and task state before changing the pin.
Use `workbench validate` to check the current checkout with the current executable.

[Workbench overview](../README.md). Commands assume your project root; `workbench` denotes the executable in your pinned
distribution.

## Records and maps

`workbench` prints context-sensitive help: project commands appear inside a configured project, including its
subdirectories. Explicit command help and the full catalog remain available outside projects. Add `--help` to any
command, use `workbench help record add` for a command path, or `workbench help --all` (also `--help-all`) for the full
public command tree.

Use `workbench record add TYPE TITLE` to create a task, decision, experiment, hardware environment, manual citation, or
release record. Creation allocates an ID, writes canonical metadata and paths, formats the result, and refreshes maps.
Read generated maps for navigation and use ordinary file tools to inspect or search records:

```sh
cat workbench/task-map.md
rg -n "parser" workbench
workbench record add task "Implement parser"
workbench record add decision "Parser contract" --project api
workbench sync
```

Creation selects the deepest registered scope containing the current directory; use `--project ID` to select another
scope. Examples using `--project api` assume that scope is already registered; a language check root alone does not
create a project scope. Hardware environment records describe execution hardware; development environments are
configured separately.

In record prose, `ADR-2` refers to the decision in that record's own scope; use `company:ADR-2` to name another scope's
decision. Structured relationship fields, including `parent`, `depends_on`, require scoped references. Imported
decisions retain their provider's namespace. Record numbers from different scopes do not imply ordering. ADR references
cannot form cycles, including across scopes; task dependency and completion relationships have their own cycle checks.
Contextual links between other records do not by themselves create dependencies.

Web record views provide previous and next controls beside the document, ordered by record identity within the same
scope and type. Review controls follow the pending review queue. Resolvable prose references become links with title and
summary previews on hover or keyboard focus; unqualified references resolve in the record's own scope.

Task creation accepts `--parent` and repeatable `--depends-on`; short IDs such as `TSK-0` resolve in the selected
project scope and are stored as qualified references. `record add citation TITLE` starts a manual bibliography entry;
prefer `citation add` when an arXiv ID or DOI is available. `record add experiment TITLE` creates a named draft. Supply
`--protocol PATH` to start with an existing Markdown protocol. `record add release PATH` creates a release from a
specification, as shown below.

After the owning record has an ID, add supporting files under its sibling directory. A supporting directory without
its owning record is rejected.

Creation writes canonically formatted records and refreshes their maps. Decisions, environment records, and manual
citations start as drafts; creation reports the fields to complete. Environment drafts need a hardware description.
Manual citations need authors, an issued date or literal, an HTTPS URL, and a corresponding acquisition source. For an
undated source, use `"issued": { "literal": "n.d." }` and record the access date in `accessed.date-parts`. Validation
keeps these requirements and reports bibliography and acquisition problems together. Supply a task body from a Markdown
file or stdin when the content is already available:

```sh
workbench record add task "Improve parser" --from draft.md
cat draft.md | workbench record add task "Improve parser" --from - --project api
```

The input is the body below the task title, without frontmatter. Task metadata comes from the command's options.
Omitting `--from` creates the section scaffold. Directly editing a record is equally supported; format it and
synchronize maps before validation.

### Record metadata

ADR, TSK, EXP, and ENV files begin with a YAML mapping followed by the Markdown title and body. For example:

```markdown
---
status: Planned
---

# TSK-0: Improve parser

## Review summary

Explain why the work matters, what changes, and how the approach works. Summarize verification and remaining decisions;
use a visual when it helps the human understand the work. Keep implementation detail below this overview.

## Progress

- [ ] Implement the parser.
- [ ] api:TSK-1 (Approved): Verify parser behavior.

## Context

Describe the intended outcome.
```

Prose records use the workspace schema version. Their fields are:

| Type | Required metadata                               | Optional metadata                                                    |
| ---- | ----------------------------------------------- | -------------------------------------------------------------------- |
| ADR  | `summary`                                       | `agent_instruction`                                                  |
| TSK  | `status`                                        | `parent` (TSK reference or null), `depends_on` (TSK reference array) |
| EXP  | `status`, `environment` (ENV reference or null) |                                                                      |
| ENV  |                                                 |                                                                      |

Every prose type also permits an `extensions` mapping for project-specific metadata. Unknown top-level fields and
duplicate keys are errors. Omit `parent` for root tasks and `depends_on` when there are no dependencies; explicit `null`
and `[]` are also valid, respectively. References remain scoped, such as `api:TSK-4`. Task statuses are `Planned`,
`Approved`, `Accepted`, and `Canceled`; experiment statuses are `Planned`, `Running`, `Accepted`, `Rejected`, and
`Inconclusive`. Summaries and agent instructions contain one logical line of text; YAML folding may wrap their source
representation across physical lines. ADR references in summaries and agent instructions obey the same scope and
ordering rules as references in the body. Relative links retain their record-relative targets when summaries or
instructions appear in maps or generated context.

Experiment protocols also use frontmatter with `environment`. Approval checks the six protocol sections, gives the
draft its numbered record title, and adds empty evidence sections. Citations use CSL-JSON with acquisition YAML;
release records use their separate YAML schema described below.

For example, write a protocol file before creating an experiment:

```markdown
---
environment: null
---

## Hypothesis

State the expected observable effect.

## Candidate and baseline

Identify what will be compared.

## Independent variable

Name the one intentional change.

## Controls and correctness

Define correctness checks and the conditions held constant.

## Workload

Specify inputs and repetitions.

## Evaluation rule

Set the rule for interpreting results before execution.
```

Run `workbench record add experiment "TITLE" --protocol protocol.md` to create the draft. Edit it from its browser
page or with `workbench experiment edit DRAFT-REFERENCE --protocol protocol.md`. Incomplete drafts and
incomplete numbered protocols appear in Plans. Delete a named draft there or use
`workbench experiment discard DRAFT-REFERENCE --yes`. Keep execution evidence in the numbered record after approval.
Use **Start review** on the experiment plan to comment on the proposed protocol. Submitting comments leaves protocol
approval pending. Use the record review for comments on outcomes, environment descriptions, and supporting files.

When the protocol is complete, it appears under Reviews → Awaiting approval automatically. The developer can approve
it there or run `workbench experiment approve DRAFT-REFERENCE` in a terminal. Approval creates the numbered
experiment record. A planned experiment that already has a number keeps it.
Drafts and protocol approvals are stored in local Workbench state for the checkout.

Pilot runs can refine the measurement procedure before a confirmatory run. Use matched conditions and interleave
candidate and baseline when drift could affect the comparison. Decide how repetitions will stop before interpreting
results; if sampling changes in response to observations, account for that adaptation in confidence claims. Small
effects relative to measured noise need more independent evidence. Preserve the observations and protocol revisions that
explain the conclusion, including unsuccessful refinements.

Start the numbered experiment with `workbench experiment start REFERENCE` once its protocol is approved. Return the
experiment for another approval with `workbench experiment replan REFERENCE` if the protocol changes. Retain
exploratory observations alongside the protocol revisions that produced them. Append execution provenance, evidence,
and the decision after the protocol. Before recommending rejection, assess whether
reasonable design, implementation, or measurement improvements could change the result. Explain which refinements were
evaluated and the limits of the conclusion.

Finish with `workbench experiment finish REFERENCE --result Accepted|Rejected|Inconclusive`. The verdict describes the
candidate, not human acceptance of the work. Review completed evidence with `workbench experiment accept REFERENCE` or
the web review page. Completed records and each changed supporting file require human acknowledgment before commit;
protocol approvals are recorded separately. Changes to already committed conclusions still require review, including
when reopening an experiment. Numbered experiments appear in Records, with completed results awaiting human review
listed in Reviews. A rejected or inconclusive candidate can still have a fully reviewed, complete experiment. Use
`workbench experiment start REFERENCE` to continue refining a concluded candidate without discarding earlier evidence.
Agents maintain execution state through the CLI; the browser presents completed evidence for human review.

Give each completed experiment its own commit, including any accepted implementation. Compare the candidate against that
commit's parent. Keep enough observations, material conditions, and explanation to assess the findings and guide
follow-on work; a complete replay bundle is unnecessary. Retain an applicable candidate patch against the parent
baseline for rejected and inconclusive experiments so later work can revisit the candidate. Do not duplicate accepted
implementation as a patch or add a self-referential commit hash.

Microbenchmarks isolate a mechanism: exclude setup from the timed region and retain correctness results alongside
measurements. Workflow comparisons include the work needed for their end-to-end claim.

Tasks have four shared states: **Planned**, **Approved**, **Accepted**, and **Canceled**. Approving authorizes the
current plan; accepting confirms that its outcome meets the developer's expectations. A plan can stay Planned while it
is refined. Material changes require renewed approval.

Use these peer Markdown headings in this order by default. Include the sections the work needs.

- `## Review summary` explains the problem, the intended outcome, and what the developer needs to review. Use
  task-specific subsections such as `### Developer workflow` or `### Supported platforms`. When choices remain, put
  `### Decisions before approval` before other subsections. Fold resolved choices into the relevant part of the plan.
- `## Delivery checklist` lists one reviewable delivery per commit, in order, with a checkbox for each. A single-commit
  task may omit the checklist.
- `## Implementing-agent detail` gives the implementer supporting design details and constraints, such as an interface
  to reuse or an invariant to preserve. Put design choices and constraints that affect approval in the review summary.
- `## Verification` describes what to exercise and what result to expect. Use bullets for independent scenarios and
  numbered steps when the sequence matters. Use a paragraph for a short requirement. A task covered by routine checks
  may omit this section.
- `## Implementation account` records delivered behavior, significant decisions, material departures, and useful
  verification results once implementation begins.

Frame the plan around the general problem and solution. Use representative examples when they clarify the desired
behavior. Write the plan as it would read before work starts and keep progress and results in the implementation
account. State decisions and their reasons directly. Record approval through the task workflow.

Keep unresolved recommendations distinct from agreed requirements. Record significant decisions, their reasons, and
important rejected or deferred alternatives. Include dates when they help explain a decision. Record model and
reasoning settings in the experiment protocol when needed to reproduce an experiment.

When a choice changes, update the affected plan and briefly explain the change. At completion, describe the actual
implementation, material departures from the plan, and verification results. Preserve significant reasoning, rather than
a conversation transcript. Move useful planning documents into the task or its supporting directory instead of
maintaining duplicate accounts under `docs/`; keep current user and architecture guidance in the normal guides.

Updating the implementation account or checking off delivery steps does not itself revise the approved plan.

Reviews lists pending working copies of protected documents separately. When a commit delivers exactly one task,
Workbench groups the documents in that commit with the task for review. Ordinary references provide context.

CLI and browser plan review format the selected document before presenting it. Approval survives prose reflow and
equivalent list spacing; wording, links, deliberate breaks, code, and supporting-file changes remain significant. The
exact approved version remains the comparison baseline. Personal drafts need no formatting validation or formatting gate
on the planning branch.

The task schema allows one parent and multiple dependencies, rejects missing relationships and cycles, and keeps task
state authoritative over its checklist. The default task view and generated map preserve nesting; state history and the
local queue provide other orders. Finishing a parent requires its demonstrated outcome, accepted prerequisites, and
accepted or canceled children.

Web task lists show subtasks beneath their parent and load more as needed. Workflow phases preserve nesting and link to
parents in another phase; the selected execution queue retains its explicit run order.

`workbench task` lists unfinished plans and nested work. Use `--all` or `--status Accepted` for history,
`--project <id>` for a scope, and `--json` for structured output. `workbench task show <reference>` reads the full
record; `task show <reference> --diff` compares it with the retained approved plan. Human decisions use
`workbench task approve`, `accept`, `replan`, or `cancel` followed by the task reference. `--expected <sha256>` binds a
decision to the digest returned by `task show --json`. Supply an optional `--reason "Why work stopped"` when canceling.
Pass several scoped references to `task approve` or `task accept` for one terminal confirmation. When supplying digests,
repeat `--expected` in reference order. `task approve` also accepts scoped named plans.

Future plans can remain outside implementation history. `workbench task plan configure --branch workbench/plans` enables
an independent planning branch; the branch name is configurable and storage is disabled by default. An optional
`--remote <remote> --destination <branch>` records the exact destination for manual pushes. Saving or approving never
pushes it. Only that exact remote, push URL, and destination branch receive the planning exception; every retained
checkpoint must contain planning material only. Push manually with Git. Provisional implementation remains unpublished,
and planning history cannot be rebased or merged into application ancestry.

Local auto-pruning is enabled by default; `configure --no-auto-prune --branch NAME` retains empty planning history.
Pruning waits for empty planning and execution queues, no drafts or unfinished transfers, and no saves awaiting manual
publication. Use `task plan configure --disable` after preserving and emptying planning storage. Remote branches are
never removed automatically. A missing local planning branch is recreated from new checkpoints; unresolved references to
missing plans remain errors instead of empty results.

Create a named draft with `workbench task plan create service --file plan.md`. `task plan show service --json` returns
its inspected version. Use that digest with `task plan save service --file plan.md --expected <digest>` to retain an
edit. Incomplete drafts remain available. Supporting files use
`task plan attach service requirements.md --expected <digest>` and `detach`; `--name <path>` selects their path within
the plan. These saves do not create commits. Valid new plans receive `added_at`, a UTC timestamp shown as an Added date
in the CLI and browser. Editing and renaming preserve the date. Starting work leaves it with the named plan.
Numbered tasks omit the date and use their IDs for ordering.

Use `task plan checkpoint service` to commit selected drafts together, or omit names for all drafts. Human approval
through `task plan approve service --expected <digest>` or the browser also checkpoints the approved plan when storage
is enabled. Approval retains the exact Markdown and supporting files even without planning storage. Inspect a supporting
file with `task plan show service --file requirements.md`; `--approved` selects its approved version. `--output <path>`
saves exact bytes to a new file and refuses to replace an existing file. Use `--output -` to stream the exact bytes to
standard output. Later changes are available through `task plan show service --diff` and the browser's Diff view.
Renaming with `task plan rename service background-service --expected <digest>` updates saved relationships and queue
references together. Related edits checkpoint together; unrelated drafts remain uncommitted.

Plans orders the backlog by Added date, oldest first. Run `workbench task request-approval demo:plan/service` or
`workbench task request-approval demo:TSK-1` when a plan is ready for human approval. One request moves it into Reviews
for this checkout, including subsequent edits. Use `workbench task defer` with the same reference to return it to Plans.
These actions work with either planning storage mode and never authorize implementation. Approval appends work to the
local queue. A task awaiting revised approval moves to Reviews and retains its queue position and completed work.
`workbench queue --ready` lists eligible started tasks and running experiments before unstarted work. Starting requires approval and satisfied
prerequisites. `queue start plan/service` assigns a numeric task ID and copies the plan, its supporting files, and
approval into implementation. Starting a child also preserves its ancestor context without approving that context or
starting siblings. The numeric task becomes authoritative. The start command returns it as `startedReference` in JSON.
Queue entries include structured blockers with a reason and any related reference. After its first implementation commit
is verified, Workbench retires the saved plan and updates remaining references. `task plan recover` resumes interrupted
transfers, renames, deletions, and checkpoints while preserving intervening edits.

Create future plans and checkpoint drafts through the CLI. The browser supports editing, approval, cancellation, and
deletion of existing plans. Approval checkpoints the approved version when planning storage is enabled.

The planning branch can also be edited with Git and an ordinary editor. A separate worktree is optional. Checkpoints
preserve editor changes and stop on conflicting edits rather than replacing them.

`task plan cancel NAME --expected DIGEST [--reason TEXT]` retains the canceled plan and any supplied reason. Preview
deletion with `task plan delete NAME`; apply its deletion digest with `--apply --expected DIGEST`. Incoming
relationships and queue selections must be resolved first. The deletion stays a durable draft until checkpointed, and
its output identifies a recovery reference. The preview lists affected review drafts, comparison baselines, and open
submissions by checkout. Submitted comments remain available through the review command. Retry an interrupted deletion
with the same digest or use `task plan recover`. If the plan list shows a leftover transfer, deletion also clears its
completed claim and keeps the prior transfer in recovery. The linked task and its decisions are left intact.

`task delete REFERENCE` previews removal of an unmixed unpublished task suffix. Apply the inspected operation with
`--apply --expected DIGEST`; deletion refreshes configured remotes before verifying that those commits are unpublished.
`task revert REFERENCE --reason TEXT` instead prepares an inverse change, retaining the task account and later unrelated
work. Applying it stages files without committing and returns the outcome to verification: review and commit normally,
then obtain human acceptance of the revised result. Mixed task commits must be separated first. Both operations retain
recovery references; `task recover` resumes an interrupted application. To cancel a task with committed work, open its
task actions in the browser and choose whether to remove the commits locally or add an inverse commit. The preview
shows the affected files and any known publication. Release or block active work before cancellation. Reopen or revert
accepted work from its task page.

Use `workbench commit history --branches` to list local branches, or `commit history BRANCH` to read its retained
first-parent history. `--from REVISION` continues an older page; `--diff` and optional `--file PATH` show one commit's
patch. A task's Commits section opens each delivery with its message and file comparisons. Code uses syntax
highlighting; Markdown retains formatted document comparisons. Unified and side-by-side views preserve the selected
commit. Larger deliveries load more file comparisons as needed, with ordinary links available without JavaScript.
Individual file links provide the full preview or download when an inline comparison is unavailable. Commit inspection
neither switches branches nor approves records.

`workbench queue` shows the local execution order and the next eligible task. Approval appends work automatically.
Restore previously removed approved work with `workbench queue add <references...>` and reorder it with
`queue move <reference> --before <other>` or `--after <other>`. The queue records ordering, readiness, and progress; it
does not schedule agents or select serial or parallel execution. The developer initiates work in agent chat and may
authorize a particular batch to run in parallel; that permission applies only to the requested batch.
Approved experiments join the queue automatically. Use `experiment start` and `experiment finish` to track execution.
`queue --ready --json` shows approved experiments and tasks with satisfied prerequisites. There is no separate `next` command or command
abbreviation.

The browser separates Plans, Work, and Reviews. Plans holds drafts. Work shows approved tasks and experiments, including
running experiments. Reviews brings together plan and protocol approvals, completed results, document acknowledgments
and task acceptance. Record browsing remains separate.

Use `queue start <reference>` to claim a task; `queue implemented <reference> --evidence "Checks and outcome"` records a
verified result pending acceptance. `queue block <reference> "Reason"` suspends work; `queue release <reference>`
returns it to queued and discards its local evidence. `queue remove <reference>` removes inactive work from the
selection. Agents maintain this execution progress through the CLI. The browser shows progress and blockers and provides
human approval, ordering, and acceptance; it does not dispatch agents or change their execution progress.

Add `--check` to `queue implemented` to run the configured native commit checks. The receipt records the passed checks,
platform, input fingerprint, and source tree. Checks use their usual input-based reuse policy.

Keep delivery notes in the task's Implementation account. After squashing fixes, use `workbench queue` to check the
task's readiness. If its verification is stale, verify the revised delivery and run `queue implemented` again before
requesting acceptance.

When a change needs revised plan approval, pause implementation and run `workbench task replan <reference>`. This
sends the task to Reviews, releases its active claim, and keeps its queue position. Approval makes the task eligible
to resume once its other prerequisites are satisfied. Use `queue block` for an independent obstacle.

When an accepted delivery needs renewed plan approval, **Approve plan** records the new approval and preserves the
accepted task relationships. Verify the revised delivery and review its outcome against the latest plan approval or
outcome acceptance. A dependent outcome can be accepted after the revised prerequisite is accepted.

Shared-state changes retain a bounded recovery record while publishing record files, regenerated maps, queue progress,
and human decisions. A later task mutation recovers interrupted publication; conflicting user edits or newer human
decisions stop recovery with a diagnostic rather than overwriting them.

The queue persists under the native Workbench state directory, is never committed, and survives cache cleanup. These
commands coordinate work; they do not launch agents or commit, squash, or push changes. Publication restrictions are
workflow policy rather than an automatic inference of task ownership from arbitrary commits. Dependencies can be
accepted shared tasks or locally verified implementations in the selected batch. Parent acceptance waits for accepted or
canceled children. Publish implementation only after human acceptance; the exact configured planning destination may
receive planning-only history.

Human task confirmations live in a project decision store, separately from execution queues. Delegated agents can use
the recorded approval of their plan without copying queue entries or obtaining approval again. Related local checkouts
share decisions through repository identity; approval lookup does not require a particular branch or ancestry. Projects
without Git retain decisions by project directory. Unrelated projects do not share confirmations merely because their
task IDs match. Outcome acceptance covers the task record and its supporting files. Distinct versions retain their own
confirmations, which remain valid when Git history is rewritten with the same reviewed material.

Linked Git worktrees keep separate queue order, claims, and local progress. Recording an implementation also retains
repository-wide evidence bound to the task plan and complete Git-normalized source snapshot. Another worktree
automatically recognizes that evidence when the tested snapshot is a committed ancestor of its checkout and the plan is
unchanged. CLI and web views identify the source checkout, verification time, evidence, and committed baseline. This
establishes historical implementation, not fresh verification of later edits or human acceptance. Human acceptance still
requires accepted prerequisites and children. Evidence reuse does not copy active claims or infer human decisions.

Queue claims are exclusive and persist across restarts; updates reject stale ownership or task versions. Only tasks in
the selected batch are eligible. Local execution states are Queued, Active, Blocked, and Implemented; these do not
replace the four shared task states. Meaningful shared state and task-record changes belong with their related work;
local starts, blocks, and implementation reports do not require commits. See ADR-C for publication authority.

Earlier draft files using Active, Blocked, or Done need an explicit status edit before validation. Use Approved only for
an authorized plan and Accepted only for a human-accepted outcome; Done alone does not establish acceptance. Move
ongoing execution or blocking information into the local queue. Workbench does not silently migrate consuming projects.

Task Progress includes inline steps and linked child tasks. `workbench sync` derives a linked child’s checkbox and
status from its record; Accepted and Canceled children are checked, with their distinct status displayed. Ordinary steps
are manually updated. Validation rejects stale child statuses and Accepted tasks with unchecked steps. Completing the
checklist does not automatically complete the parent.

The task map includes unfinished tasks; other maps retain every record. Humans review new or changed ADRs before commit;
the commit accepts the reviewed text. Experiment and environment review follows the experiment ADR. Staging selects
files for a commit; it neither establishes nor proves human approval. Agents may implement and test within the
authorized scope while record review remains pending. Major features require human approval of a concrete plan before
implementation; that approval does not replace required record review before commit. Generated `AGENTS.md` needs no
separate approval.

For work tracked by tasks, every retained commit includes a meaningful update to each owning task record. Write the
task's contribution and relevant verification before committing, alongside the work. Keep significant decisions and
their reasons in that account, and consolidate checkpoint entries when amending or squashing unpublished history. Parent
tasks summarize child outcomes and integration work while child records retain their detailed accounts. Moving unchanged
records between storage locations needs no implementation entry.

Commit messages summarize individual changes; task records remain useful without embedded commit IDs or a special
message label. Git history identifies commits that changed the record, including record-only updates. Agent review
checks that retained commits delivering task work include the required substantive record updates.

Pad each base-36 record ID to an even number of digits in filenames. The examples below start under the scope's
`workbench/` directory. Each pair before the last forms a directory level. Omit leading `00` levels and preserve any
interior `00` pair. Titles and references use the unpadded ID.

| Reference       | Record path within the scope              | Supporting directory                            |
| --------------- | ----------------------------------------- | ----------------------------------------------- |
| `app:ADR-0`     | `decisions/ADR-00.md`                     | `decisions/ADR-00/`                              |
| `app:ADR-100`   | `decisions/01/ADR-0100.md`                | `decisions/01/ADR-0100/`                         |
| `app:ADR-10000` | `decisions/01/00/ADR-010000.md`           | `decisions/01/00/ADR-010000/`                    |

Workbench maintains each scope's next record IDs under `[next]` in
`workbench/state.toml`, separately from user-edited configuration. Commit this state with records. Sync advances it for
manually authored records; IDs are never recycled. A failed allocation may leave a gap. The
`workbench/.record-allocation.lock` directory records allocator ownership and prevents simultaneous writers. Workbench
recovers provably abandoned local ownership; uncertain locks require checking the recorded host and process before
manual recovery. Never remove a live allocator's lock. The current Git gate rejects deletion or relocation of committed
record files; ordinarily change their status or supersede them instead. Human-approved migrations under ADR-4 preserve
record contents and supporting material, retain the old-to-new identity correspondence, and update references.
Migration-aware gate support is required before relocating committed records through that workflow.

Keep supporting files beside their owning record in a directory with the same filename stem. For example,
`workbench/decisions/ADR-00.md` may link a diagram at `ADR-00/design.svg`; the directory is
`workbench/decisions/ADR-00/`. This convention applies to every record type. Supporting files are not discovered as
records. Acquired citation PDFs and published release artifacts retain their separately configured storage.

A record can link to its own supporting files and to other records. Use a record ID such as `ADR-4` for navigation and
state any requirement that the reader needs to understand the decision. Keep embedded images in the record's supporting
directory so the reviewed version travels with the record. If a guide uses the same diagram, link from the guide to the
record's copy. Links to ordinary project files and another record's supporting files fail validation. External links
remain available.

After publishing immutable artifacts, `workbench record add release SPECIFICATION_PATH` computes their sizes and SHA-256
digests and creates a `REL` record. `workbench sync` derives `workbench/release-index.tsv`; setup does not use that
index to acquire the Workbench app.

The specification names local artifacts and their final published URLs; Workbench derives filenames, sizes, digests, and
the record ID:

```yaml
version: 0.1.0
revision: 0123456789abcdef0123456789abcdef01234567
tag: v0.1.0
released: 2026-09-20
notes:
  summary: First portable release.
  changes:
    - Add the checked-in Node bundle.
artifacts:
  - target: node22
    path: bundle/main.cjs
    url: https://example.org/releases/0.1.0/main.cjs
```

### Reused task numbers after a history rewrite

An unrelated earlier decision can appear in `workbench task show REF --diff` and prevent an initial review. If
the repository history was replaced and a new Planned task reused the same number, run
`workbench task retire-reviews REF`. Inspect the titles, timestamps and decision digests first. Confirm that the earlier
reviews belong to the old task. Repeat with `--apply TOKEN` using the token from that preview. Workbench archives the
original local decisions with their snapshot references, then removes them from active review and comparison. The new
task still needs its own review. Other worktrees sharing the repository use the same local decision store.

Do not retire decisions to replan work, correct a title or update an implementation. A change since the preview requires
a fresh inspection. A committed, queued or implemented task keeps its existing history.

### Project feedback

Run `workbench feedback add "TITLE" --target PROJECT --from evidence.md` in the reporting checkout.
Workbench records the reporting project and returns a stable ID. Reports addressed to Workbench include the executable
revision when available. Check it with `workbench executable --selection --json` in the reporting checkout. The
`selectedPin` identifies the executable. A collection revision identifies imported decisions and may differ. Explain
what happened, the affected tool version, and what result would help. Include only evidence suitable for the
recipient. Without `--from`, the command creates a draft you can fill in. Use `--json` to obtain the ID and stored path.

The recipient can list open reports with `workbench feedback --target PROJECT`. Use `--source PROJECT` and literal search
text to narrow the list, `--all` to include resolved reports, and `--json` for structured output. Read one report with
`workbench feedback show ID`. Resolve it with
`workbench feedback resolve ID accepted|rejected EXPLANATION [--record REF]`, linking an accepted improvement to its
project record when available.

Feedback goes to a shared local inbox for checkouts under the same user account. To send one report to another
account or machine, run `workbench feedback export ID > report.json` and review the export before transferring it.
The receiver runs `workbench feedback import report.json`, which preserves the ID. Reimporting an identical report
reuses that record. Different contents using the same ID require reconciliation.

The shared [filesystem policy](../workbench/decisions/ADR-0I.md) selects native locations for Linux, macOS, and Windows.
Linux uses XDG; macOS uses application-specific Library directories; Windows uses Known Folders, with local storage by
default and roaming storage only by deliberate choice. Feedback defaults to `$XDG_DATA_HOME/workbench/feedback` on
Linux, falling back to `~/.local/share/workbench/feedback` for unset, empty, or relative XDG values. On macOS it uses
`~/Library/Application Support/workbench/feedback`; on Windows it uses `%LOCALAPPDATA%/workbench/data/feedback`.
`WORKBENCH_DATA_HOME` explicitly overrides the Workbench data directory on every platform and must be absolute; feedback
then lives in its `feedback` subdirectory. Existing data is never moved automatically.

Project records stay under `workbench/`, and acquired PDFs stay in the configured project library. User tool
installations and caches follow the platform locations documented below; records remain project-owned. Hosted native
verification covers Linux x64/ARM64, macOS ARM64, and Windows x64.

Citation records preserve selected sources for later reference as standalone one-item CSL-JSON bibliographies. The
upstream input data model is described by the
[CSL-JSON schema](https://github.com/citation-style-language/schema/blob/master/schemas/input/csl-data.json). Use
ordinary links for regularly updated documentation and release information. Import metadata from an arXiv ID or DOI,
fetch an explicit direct source, or import a PDF obtained through a human browser flow:

```sh
workbench citation
workbench citation --missing
workbench citation add 1706.03762
workbench citation fetch
workbench citation fetch workbench:CIT-0 --source arxiv
workbench citation import workbench:CIT-1 ~/Downloads/paper.pdf --source published
```

Plain `citation` shows one row per source with the citation ID, title, source kind, local file presence, recorded
acquisition state, and whether a direct PDF URL is configured. It is read-only and does not create library directories.
`--missing` filters absent documents; `--project ID` and `--source KIND` filter the table. `--json` returns structured
rows with absolute original-document paths and a separate `readerPath` for HTML. Presence is not an integrity check;
fetching verifies stored PDFs against their recorded digests. An `acquired` source can be locally missing after a clone
because documents are ignored.

Without an ID, `citation fetch` verifies existing PDFs and acquires missing sources across all project scopes;
`--project ID` restricts it to one scope, and `--source KIND` limits the source kinds attempted. Use an explicit
citation ID to acquire a single source, with `--source KIND` when needed. Existing documents are verified without
replacement. Only new downloads receive individual output lines, using checkout-relative paths, followed by a summary.
Missing `download-url` metadata is reported explicitly; it does not establish that the paper is paywalled or requires
browser access.

IDs may be unqualified (`0` or `CIT-0`) or scoped (`workbench:CIT-0`). Unqualified IDs use the containing project scope,
unless `--project ID` selects another; an explicit scope must agree with `--project` when both are supplied.
`--source KIND` selects the `kind` label in acquisition metadata, such as `published`, `arxiv`, or `preprint`. Labels
are unique within a citation and are not a fixed global list. Fetching a single citation with several sources requires
an explicit source; bulk fetching considers every declared source unless filtered by kind. There is no separate `--kind`
option.

The `citation add` command requests CSL-JSON metadata and retains the complete response unchanged. The canonical record
keeps bibliographic fields, with the project citation ID and selected source URL. Acquisition state and upstream
provenance live in `acquisition.yaml` beside the record:

```text
workbench/citations/CIT-00.json
workbench/citations/CIT-00/
  acquisition.yaml
  upstream.json
library/citations/CIT-00-published.pdf   # ignored
```

`acquisition.yaml` has a `sources` array. Each entry identifies its `kind`, `landing-url`, optional `download-url`, and
`status`; only `acquired` entries have `sha256`. The optional `upstream` mapping identifies the original metadata's
relative `file`, optional source `url`, and SHA-256. Validation checks that the file exists and its bytes match.
Optional `reason` text explains an unavailable source; successful acquisition clears that obsolete blocking reason.

Automatic identifier import stores `upstream.json`. When preparing a citation through another tool, retain its original
input in the same supporting directory, for example `upstream.bib`, and identify it in `upstream`. Workbench does not
convert BibTeX itself. Manual records need no fabricated upstream provenance. Use `workbench record add citation TITLE`
for an incomplete starter, then fill its CSL-JSON and acquisition metadata. Notes and explanations belong in supporting
files, since JSON does not support comments.

Batch formatting includes the canonical JSON and acquisition YAML but leaves original upstream files untouched.
Synchronization adds a `.gitattributes` rule preserving citation supporting bytes across Git checkouts, without line
ending conversion. Fetch never bypasses authentication or CAPTCHA challenges. PDFs use source-specific names such as
`CIT-00-published.pdf` and `CIT-00-arxiv.pdf`. They live under `citations.library_dir`, initially `library/citations/`,
relative to each owning project scope; synchronization adds tracked `.gitignore` entries for that configured location.
These exclusions survive cloning. A citation may retain both published and preprint sources and their distinct digests.

Sources use these reversible states:

| State         | Meaning                                                                                      |
| ------------- | -------------------------------------------------------------------------------------------- |
| `pending`     | Acquisition remains outstanding.                                                             |
| `acquired`    | Document bytes have been obtained and their digest recorded.                                 |
| `unavailable` | Access is currently blocked under the available conditions; bulk fetching skips this source. |

A transient download failure leaves the source pending. Set `unavailable` explicitly when appropriate, recording the
reason when known. Reset it to `pending` to resume bulk attempts, or explicitly fetch or import the document to acquire
it directly. Unavailability makes no claim about future access. The generated citation map indexes bibliographic records
rather than local documents.

Citation metadata acquisition is limited to 1,048,576 bytes (about 1.05 MB), PDFs to 268,435,456 bytes (about 268 MB),
and each HTTPS redirect/download chain to five minutes. Failed or incomplete metadata is rejected; use
`record add citation TITLE` for manual entry.

For a webpage source, set `format: html` and a direct HTTPS `download-url` in `acquisition.yaml`; omitted `format` means
PDF. Fetching or importing HTML extracts and sanitizes the article, retains its semantic formatting, and embeds PNG,
JPEG, GIF, WebP, and AVIF figures. Failed or unsupported images prevent publication of an incomplete copy. Webpages are
limited to 8 MiB before extraction and individual images to 16 MiB; the completed document is limited to 256 MiB.

The library retains exact HTML source bytes as `CIT-00-published.original.html.br` and the extracted reader as
`CIT-00-published.html.br`. Both use Brotli compression. The source's `sha256` identifies the original bytes before
compression, decoding, or extraction; `extracted-sha256` identifies the compressed reader. PDFs retain one file and its
checksum. Downloads and manual imports use the same document limits, verification, and publication rules. Existing
sources and readers are verified separately; a changed source is never replaced implicitly. Retained originals can
supply a missing reader without reacquiring the source HTML, but extraction may still need remote images. Preserve both
library files in backups: changed images or extraction software can prevent reproducing the recorded reader checksum.
`charset`, when supplied, records its text encoding; `document-url` records the final URL used for resolving relative
references.

The web UI offers **Read** for the extracted document and **Original** for a safe rendering of the complete retained
HTML body. Original documents run in an isolated frame without scripts, forms, nested frames, or external styles. Remote
images are blocked until **Enable images** is selected. Ordinary external links remain clickable and omit referrers.
Image consent applies to that URL; reopening the original without the selection blocks remote images again. **Download
original** saves the exact source bytes, while **Download** on the citation page saves the self-contained reader.
Viewing a document never acquires source files or updates citation metadata.

## Experiment provenance and environment profiles

An ENV record identifies a hardware platform and helps readers assess which experimental comparisons are meaningful. It
can cover a single machine or a family such as Amazon EC2 8a. Include useful characteristics such as processor
architecture, frequency, SIMD capabilities, core/thread mapping, and memory options. A sourced table and links to public
provider and processor specifications can supply this context without a separate machine inventory.

Only **Hardware configuration** is required. Add configuration profiles, measurements, or supporting captures when they
help explain relevant differences; there is no mandatory inventory, characterization benchmark, or Limits section. Label
base, maximum, sustained, and fixed CPU frequencies accurately.

Each experiment's Execution provenance identifies the hardware, allocated resources, software versions, and execution
conditions that materially affect its results. Link source, build, and dependency selections rather than repeating facts
fixed by the tested revision. A retained host report belongs with the experiment whose execution it describes. Software
changes can reuse the same hardware ENV. Preserve evidence referenced by earlier experiments.

Human review covers changed ENV records, completed experiments, and their supporting files. Changes to previously
committed experimental conclusions also require review. `workbench review` presents current files and asks for approval
in an interactive terminal, independently of staging. Each acknowledgment covers the presented file version; additional
edits need another review. This uses the same receipt as ADR review; it does not require a separate environment approval
command.

## Curated source maps

A source map explains where implementation responsibilities live. Use a short index linking subsystem maps when a single
document becomes difficult to navigate. Directory entries are sufficient where finer detail adds little value.

Configure `source_map`, `source_paths`, and optional `source_excludes` in a `[[documentation]]` table in
`workbench/automation.toml`. Workbench validation checks entries against the selected source roots, reports uncovered or
missing paths and exact duplicate entries, and follows links to subsystem maps. Exclusions apply to a path and its
contents; overlapping directory and file entries are allowed. Standard generated directories such as `node_modules`,
`build`, `target`, and `coverage` are ignored.

Map authored TypeScript helpers rather than their optional emitted copies. An adjacent `.mjs` or `.cjs` file carrying
Workbench's `Generated from …; edit the TypeScript source.` header is covered by its mapped `.mts` or `.cts` source. The
source must exist and have its own file entry. Handwritten JavaScript still requires an entry; explicitly mapping a
generated file still requires that file to exist. Unpublished UUID-named atomic-write candidates are temporary state and
do not require source-map entries.

Start a bullet or the first table cell with a code-formatted project-relative path. Multiple leading paths may share a
responsibility. Start a bullet with a Markdown link to another map, relative to the containing map. Paths mentioned only
within explanatory prose are not entries. Source code remains authoritative; review the explanations when
responsibilities change. Counts and exhaustive per-file descriptions are unnecessary.

## Agent review evidence

Workbench requires agent review of each change, review of accumulated work and human decisions on tracked tasks by
default. To opt out of a requirement, set its option (`changes`, `tasks` or `task_approvals`) to `false` under `[review]`
in `workbench/config.toml`. These defaults also apply to existing configurations that omit the options. Installing Git
hooks enables automatic enforcement. Protected-record review remains independent. Commit signing remains opt-in.

`review.tasks` requires review of accumulated work before publication, including work without a task record.
`review.task_approvals` governs human decisions for task records that are present; it does not require creating them.

`workbench review` presents current protected records, including unstaged and new records, independently of Git staging.
It acknowledges the captured versions even when files change during confirmation; additional edits remain pending.
Subsequent edits within a review unit compare against its last acknowledgment, or its parent commit. Provisional commits
preserve pending review. Staging later requires no repeated human review when those exact contents have already been
acknowledged.

Review automatically prepares canonical record formatting, including paragraph reflow, before presenting the contents.
Both interfaces save formatting before presenting the file. Confirmation acknowledges the retained version shown; later
edits remain intact and pending review. Formatting does not stage files or grant approval. Retained supporting files
keep their original bytes.

Preparation also updates the selected records' generated maps and, for charters and ADRs, agent context. It leaves
unrelated maps alone. If generation fails after saving a record, the saved formatting is preserved: retry review
preparation to finish the affected outputs, or run `workbench sync` for a full repair. Local preparation state keeps
repair pending across refreshes and server restarts. An older presented version can still be acknowledged; newer
contents remain pending until preparation succeeds and those contents are reviewed.

`workbench review changes` identifies current project files, including untracked implementation, and their baseline
without staging them. After reviewing and correcting the work, record its printed digest with
`--record --expected DIGEST --summary TEXT --verification TEXT`. The receipt becomes applicable when those exact
contents are staged. Select `--staged` explicitly when reviewing a partial commit. Use `--amend` when reviewing an
amended commit. `--task REFERENCE` explicitly associates work; changed approved task records and active queued tasks
also provide associations. Receipts are local, uncommitted Git metadata and contain no executable instructions.

Before publication, use `workbench review task --base REVISION` with the same recording options to assess the
accumulated outgoing work against the destination's current tip. Use `--task REFERENCE` to review a specific task
against the start of its delivery. Review all associated tasks before publication. After fetching and rebasing,
collaborators' commits form the baseline. The commit hook checks local change review, and the push hook checks the
accumulated outgoing review. File content, mode, path, and baseline changes invalidate the applicable review.

Retained provisional commits keep their matching change receipts. Task reviews retain evidence for their selected
tasks and Git snapshots. Explicit task associations remain attached to pending branch work across rebases. The hook uses
the committed Workbench distribution or installed command, so unstaged launcher changes and project registration leave
review enforcement intact. The push hook lists the outstanding task decisions for the outgoing snapshot. Failed pushes
can reuse matching evidence. After the upstream tracking branch confirms publication, commit bookkeeping retires
covered receipts and associations while preserving evidence used by unpublished work. Human acknowledgments and task
decisions are stored separately.

With human task decisions enabled, task approval and acceptance require confirmation through the interactive task CLI or
task page. Local implementation commits may precede acceptance. Task acceptance covers the exact record and supporting
files, including their names and executable modes. An unchanged outcome remains accepted across commits, squashes, and
rebases. Update the task record when the delivered outcome changes so the new version receives human acceptance.
Agent review still covers the outgoing project snapshot. Planning records can be published before implementation approval.
Review receipts attest the reviewer's assessment; they do not authenticate a human identity or prove review quality.

## Archived-record storage

Archive configuration is optional and requires Git 2.45 or newer for offline object access. `[records]` selects
`archive_branch` and a positive integer `archive_group_size` (default 1296). `[integration]` selects `branch` and
optionally `remote`; discovery proposes the remote default, then an existing `main` or `master`, and requires an
explicit choice when remotes are ambiguous.

The root `workbench/state.toml` records `archive.revision`. Reads use that immutable commit, independently of the moving
archive branch tip. Archive trees contain tasks, experiments, and their owned supporting files. They have independent
Git history and do not require a checkout. Identical live copies appear once; differing contents or file modes require
explicit reconciliation. Missing objects require fetching the archive history rather than treating records as absent.

Enable archival with `workbench record archive enable`, optionally selecting `--branch`, `--group-size`,
`--integration-branch`, and `--remote`. Commit that configuration before transferring records.
`workbench record archive` or `workbench record archive status` previews fixed ID ranges separately for each scope and
record type. Every existing record in a range must be completed and eligible; gaps do not require placeholder records. A
completed experiment's last committed version must have passed human review, rather than being marked provisional.

`workbench record archive run` previews and confirms two local commits. `--yes` authorizes those commits without a
terminal; `--include-partial` explicitly includes eligible incomplete final groups. `--json` returns transfer details.
Unrelated staged or working files remain intact. Affected edits, uncommitted supporting files, or an archive branch
checked out in another worktree block the transfer.

Use `workbench record archive recover` after interruption. Recovery reuses the recorded commits and stops if an affected
file has changed. `workbench record archive disable` restores the selected archive and clears archival configuration,
then retires those copies from the archive tip. Earlier archive versions remain available to older branches. Restore
records this way before editing or changing their workflow state; changing the archive destination also requires
restoration first.

`workbench record archive fetch` explicitly acquires archive history from the integration remote. Use
`--from <revision>` to acquire the archive referenced by another branch before integrating it; this leaves the current
checkout's configuration unchanged. `--remote <name>` selects an acquisition remote explicitly. Ordinary reads use local
Git objects and do not contact the network. `workbench record archive publish` requests publication of both branches,
atomically when supported. Its fallback verifies each published counterpart before continuing: archive copies precede
removals, while restored project records precede retirement of archive copies.

Enabling installs repository-local hook routing that preserves existing hooks and protects archive history even when
archival is later disabled or an archive-only branch is checked out. Local Git hooks can be bypassed; remote branch
protection is a separate repository setting. Keep archive and integration branches on the configured integration remote.

Archived records remain available in the browser and through `workbench record show REFERENCE`. Search metadata and full
text with `workbench record search QUERY`, optionally selecting `--project ID` or `--type TSK`. Archive views are
read-only; disabling archival restores records for editing. Supporting-file previews and downloads read Git objects
without creating working-tree copies.

## Rebase and merge

Use `workbench rebase [target]` or `workbench merge <source>` to combine development histories while preserving logical
record access. Rebase defaults to the configured integration target; an explicit remote branch is fetched before its
revision is captured. Both commands require an attached branch and a clean index and working tree, including untracked
files. Ignored build artifacts may remain.

The operation retains recovery references and checks live and archived records even when Git reports no textual
conflict. It repairs archive references when an existing pinned revision contains the required records. Conflicting
record versions or divergent archive inventories require explicit reconciliation; the archive history is preserved.
Missing archive objects require explicit acquisition before retrying.

After resolving and staging conflicts, run `workbench rebase --continue` or `workbench merge --continue`. Use the
matching `--status` to inspect recovery state or `--abort` to return to the original branch. Status and abort remain
available when conflicted project configuration cannot be parsed. An abort after Git has completed requires a clean
checkout and retains the abandoned result for recovery. Do not start another Git operation while one is awaiting
recovery. Successful integration does not replace semantic review, configured checks, or human approval.

### Review retained commits

`workbench commit reviews` lists provisional review units in parent order. Review a unit with
`workbench review --commit REVISION`, or open it from the browser review queue. The queue and Projects review count
follow the selected worktree's checked-out history. If a retained review cannot be opened, the queue identifies the
commit and continues to show the available reviews. A merge shows a comparison against
each parent in order, including files that match the first parent but differ from another. Current files are a
separate unit. Each acknowledgment applies to its displayed versions, so an amendment that changes those versions
requires another review. During a merge, `workbench review` presents the staged result against each parent.

When a reviewer confirms a working ADR, the browser skips the exact version it replaces in the provisional delivery.
Fold the confirmed edit into the delivery commit, then run `workbench commit reviews` again. If you keep the earlier
version in history, it still needs its own confirmation. The working copy's receipt covers only the comparison shown.

Agents inspect a retained unit with `workbench review changes --commit REVISION`. After reviewing it and verifying its
source snapshot, record its printed digest with `--record --expected DIGEST --summary TEXT --verification TEXT`. Rebased
units reuse document acknowledgments when both sides of the comparison remain the same. For merges, keeping the
result tree and all parent trees in order preserves the acknowledgment even if the commit IDs change. Changed project
trees require renewed agent review and verification.

`workbench commit finalize` previews which commits are ready and reports why others are waiting. Use
`workbench commit finalize --apply --expected DIGEST` to finalize the ready history. Only complete accepted task
deliveries qualify. An independent reviewed side of a merge can qualify while another side waits. Finalization keeps
waiting commits provisional, preserves source trees, authorship, and checkout files, and updates affected local branches
and tags together. Original and prepared histories remain available through local recovery references. Published
checkpoints and active Git operations block finalization. When a tag would move, Workbench checks the configured remotes
for that tag before applying.

Task acceptance and document review schedule finalization in the background. When an outcome is accepted in the working
files, finalization waits for that version to enter Git history. An active Git operation, active task, or signed work
attributed to another author can also delay the rewrite. The server retries after observing the Git operation end.
Workbench also checks after a commit or another handoff on the branch. `workbench commit finalize` reports any
remaining wait.

Background finalization creates unsigned replacements for locally authored history. Manual finalization can retain
signatures when the original keys are available. Signed originals remain in recovery references. Run `workbench sign`
before publishing if the project requires signed commits.

### Commit signing

`workbench commit` uses Git's configured signer when running in a terminal with `commit.gpgSign` enabled. If signing is
unavailable, the reviewed local commit remains unsigned. Background finalization can finish unsigned work without
opening a signing prompt.

Run `workbench sign` to sign your unsigned unpublished commits reachable from the current branch, including merge
parents. The recorded author name and email must match your Git configuration. Supply a local branch or tag to sign
another history. Git opens any signing prompt in the terminal. Workbench checks locally known publication history and
requires per-remote tag information if signing would move a tag. When that information is missing, Workbench explains
what to fetch. It verifies the replacements before moving affected local branches and tags together.
Signing and finalization retain both Git dates. By default, `workbench commit --amend` also retains them. When Git uses
GnuPG, `workbench sign` timestamps new commit signatures at the later of the original author date and the selected signing
key's creation date.
Other signers use their own timestamp rules.
Use `workbench commit recovery` to inspect retained originals.

Declare temporary branch prefixes per remote to share snapshots of work in progress. For example,
`[git.temporary_branch_prefixes]` with `origin = ["ci/"]` covers the `ci/` namespace on `origin`. Prefixes end with
`/` and the default table is empty. Signing and finalization can rewrite a local branch while the temporary remote
branch keeps pointing to the same commit. A branch outside a configured namespace or a published tag still protects
its ancestry. The push hook reads the checked-out commit's configuration. A push to a temporary branch on the named
remote can carry provisional or unsigned commits for authorized testing or backup. Custom Git hooks receive ordinary
and temporary updates. Workbench checks archive and planning transfers separately. Publishing from temporary history
to an ordinary branch or tag requires the usual reviews and configured signatures, including through another remote
name for the same repository.
Removing a configured prefix closes the temporary push exception. Workbench remembers temporary ref and commit pairs
in the local repository so a squash of the configuration does not give those refs publication credit. Delete the remote
diagnostic refs before retiring a prefix so a fresh clone can establish the same publication boundaries. Publish reviewed
work under an ordinary branch or tag.

To require trusted signatures on outgoing commits, set `signed_commits = true` under `[review]` in `workbench/config.toml`
and use the Workbench pre-push hook. The policy defaults to `false`. The hook uses the destination and ref update supplied
by `git push` and reports unsigned commits, expired or revoked keys, and other signature verification failures. Sign the
unsigned history or resolve the reported Git signature issue, then retry `git push`.

Keep each delivered decision with its task when asking for acceptance. Workbench groups committed decisions with the
pending task outcome. A working edit still needs its own confirmation. Task grouping works for every delivery order.

Set `review.serialized_tasks = true` to require linear outgoing history and consecutive delivery commits for each
numbered task. A delivery commit updates an approved or accepted task's record or supporting files. Each delivery
belongs to one task, and tasks are delivered in increasing ID order within each project. Commits outside a task
delivery can sit between delivery groups. If a delivery checklist spans several outgoing commits, keep its approved plan
and supporting files stable. Complete one more item in order in each subsequent delivery. Update the implementation
account as work lands and record acceptance in the final delivery. The policy defaults to `false` and starts at the commit that enables it.
`workbench pre-push --status` and the Git hook both report violations for ordinary publication.

Fold accepted task-state changes into their owning delivery before finalizing, rather than adding approval-only commits.
For an earlier retained snapshot, agents may use `review task --commit REVISION --base START` after checking that
revision in a disposable checkout. During integration, finalized Git history can carry a document review forward when
the versions on both sides of the comparison still match. The original local receipt is optional in that case.

### Git recovery references

The next `workbench sign`, `workbench commit`, or `workbench commit finalize` resumes interrupted signing or
finalization. A scheduled finalization can also resume the rewrite. Workbench uses the original checkout and keeps
prepared signatures. If a branch or tag now points somewhere unexpected or was deleted, Workbench names it and preserves
the retained histories. `git push` checks its original outgoing revisions.

`workbench commit recovery` lists retained backups from integration, signing, finalization, and deletion. Inspect a
reference with Git before releasing it. `workbench commit recovery --delete REFERENCE --expected OBJECT --yes` removes
that exact reference without changing project branches. Cleanup refuses unfinished repository operations and changed
references. Recovery references have no expiry. After removal, Git can collect objects once its ordinary retention rules
allow it.

### Git reference storage

Both Git ref formats support linked worktrees. Reftable updates shared branch and tag refs atomically and can prevent
the kind of partial update Workbench reports for the files format. To migrate, check `git rev-parse --show-ref-format`
and confirm that Git and any other tools using the repository support reftable. Back up the repository, stop Workbench
and other Git writers, and remove linked worktrees after preserving their work. Use
`git refs migrate --ref-format=reftable --dry-run` to inspect the conversion, then run it without `--dry-run` and check
`git refs verify` before recreating the worktrees. See the [Git refs manual](https://git-scm.com/docs/git-refs).
