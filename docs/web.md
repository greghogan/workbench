# Local browser interface

[Workbench overview](../README.md).

Run the service to open the registered Projects dashboard:

```sh
workbench serve
workbench serve --port 8081
workbench serve --demo
```

Open the printed URL and enter the username and generated password in the browser's sign-in prompt. The credential
expires when the server stops. Links and forms continue to work with JavaScript disabled.

On Linux and macOS, running `workbench serve` again prints the active service's sign-in instructions and exits. This
also works with `--demo` to open the demonstration on the active listener. Stop the active service before changing its
listener address or Workbench release.

With `workbench serve --daemon`, the private server continues after the CLI exits. Stop it with `kill PID`, using the
printed server PID. A supervisor can run `workbench serve --service` in the foreground. Use a separate `workbench serve`
invocation to get sign-in instructions for that listener. A supervised server waits for an existing private listener
to stop before taking over.

On an installed Linux system service, `workbench serve` prints sign-in for the shared listener. Each signed-in account
sees its own projects and settings. System sign-in remains valid for 30 days by default, including across a server
restart at the same address. Each account retains its 32 most recent active sign-ins. Use **Sign out** on Projects to
revoke the browser's credential. The administrator can configure `daemon.system_port`, `daemon.worker_idle_seconds`,
and `daemon.session_seconds`. Forwarding must preserve the loopback address and port printed by the CLI.

The private listener starts at `127.0.0.1:8080` by default and uses the first available port in the next 32 ports,
including the starting port. Set `daemon.private_port` in your global configuration or pass `--port` to change the
start. Use `--host ::1` for IPv6 loopback or `--port 0` to let the OS choose the port. If you are working on a remote
host, configure forwarding and open the forwarded URL in your browser. Ctrl-C stops admission, cancels read-only cache
scans, and waits for admitted collection changes and cache deletions to finish.

The dashboard lists registered consuming projects, including Workbench itself when registered. Open a project to browse
its records; **Projects** returns to the dashboard. If a workspace cannot open, **Project status** shows the checkout's
readiness and any repair steps. Project records and adopted collections remain separate sources within that project.
For a registered checkout, open `/projects/PROJECT_ID/status` on the service to distinguish the running service,
the selected executable, the active project worker, and imported collection revisions. Opening the report does not start
a worker.

Identical record IDs in different checkouts do not identify the same file.

The Projects table shows **Project**, **Reviews**, **Cache**, and **Actions**. Review counts link to each checkout's
pending review queue, including its subprojects and adopted collections. Counts load independently of cache sizes and
refresh after record changes and acknowledgments; unavailable counts are not shown as zero.

Counts use a lightweight review inventory; unrelated record parsing, document diffs, and cache discovery are not needed.
An open project's completed view supplies its count directly. Project monitoring continues while its browser connection
is open, then for `server.project_idle_seconds` (default: 1800). Dashboard polling does not extend that period. After
inactivity, only the compact summary remains; later dashboard reads validate it in a background worker. Idle views can
be released earlier to make room for another project.

Cache directories report logical file sizes. Hard links can count more than once, and sparse files can occupy less
disk space. Removing a cache may therefore free less space than the displayed total.

Hover, focus, or select a cache size to open its breakdown: **Owned**, **Eligible**, **Retained**, **Tools**,
**Shared**, and **Images**. Escape dismisses the popup. **Cache details** opens the complete cache page. The size shown
in the table is the project-owned filesystem estimate; shared tools and logical images remain separate quantities.

Linked Git worktrees appear in an expandable list beneath their registered main checkout. Each link opens that
worktree's records; its **Cache** link opens checkout-specific cache management. Registrations, queues, and cache
ownership remain separate. The dashboard's sizes and cleanup actions apply to the named checkout; the **Caches** page
also lists worktrees individually. Independent clones remain separate projects even when they share a name. If the main
checkout is not registered, one registered worktree represents the group.

Missing worktrees remain in their repository's group while Git retains their checkout metadata. Unavailable checkouts
skip review scans; restoring the checkout resumes its counts. Registration and cache cleanup remain explicit actions.

Use **Add project** or `workbench project add PATH` to register an existing checkout. The web form takes a directory on
the machine running the server, including when the browser connects through SSH forwarding. Initialization registers the
newly created project. An unfamiliar checkout asks before its first substantive interactive command; noninteractive
callers must register it explicitly. Declining blocks project operations and prints the manual registration command
without asking again. Registration is personal state and does not alter project files.

Project navigation is available while cache sizes load. Sizes refresh without replacing an active control or an
unfinished Add project form. Inventory events update visible detail measurements and publish project totals when
measurement finishes. Each cache breakdown links to **Caches**. Use the controls beneath a cache table to inspect more
entries. Totals cover the complete inventory. Referenced tool sizes can overlap; the shared subtotal
identifies installations used by multiple projects. The inventory counts an installation once and shows its consumers,
current protections, older versions, and retention choices. Build roots can serve several subprojects, such as crates
sharing one Cargo workspace. **Clear root** clears that shared build root together. Shared package downloads are
preserved; image layers may remain after their owned tags are removed. Filesystem and builder sizes are estimates.
Owned, eligible, and retained filesystem totals are shown separately from logical image footprints; shared image-layer
reclamation remains unknown. A failed inventory component reports its cause while other components remain available.
Docker volume accounting only delays totals for projects with a recorded BuildKit builder.

Open **Caches → Toolchains** to compare native toolchain and Workbench pins across registered checkouts. Sorting by
**Tool** groups C with C++ and JavaScript with TypeScript and keeps **General tools** last. Other columns sort all tools
together. Expand a tool to see its versions, consumers, pin sources, and local installed sizes. The page shows local
declarations first and checks official upstream release sources in the background. The **Storage** tab retains checkout
and shared cache totals, including Workbench-managed Nix and Guix storage.

Saved cache measurements survive server restarts and are reused while their directories are unchanged. Automatic
inventory refreshes are spaced fifteen minutes apart; explicit refreshes and cache maintenance can refresh sooner.
Filesystem notifications invalidate affected directory measurements without rediscovering the whole inventory. Periodic
reconciliation covers missed notifications, including on network filesystems. Completed totals publish only when their
required measurements are available; failed refreshes retain the last complete values and retry with backoff.
Recalculation keeps the previous estimate visible until a new value is ready and has no elapsed deadline. Use
**Recalculate sizes** on the Caches page after changes made outside Workbench. Locked or changing directories can retain
an older estimate. Size estimates never establish permission to delete. See
[storage and cleanup](tooling.md#build-and-dependency-storage).

Registry writes can be cancelled while waiting for another writer. After an interrupted writer,
`workbench project recover` releases a metadata lock only if its local process is provably gone; active, foreign, and
uncertain owners remain protected.

The trash button prepares a cache cleanup preview. **Remove** prepares a combined cache deletion and registration
removal. Both require reviewing and confirming the exact selection; changes invalidate the preview. Removal preserves
project files and needed shared installations. Active or explicitly retained project caches block removal. Incomplete
cleanup preserves registration. Successful removal records a declined state, preventing accidental re-registration.

### Demonstration

`workbench serve --demo` opens a disposable demonstration project with multiple examples of every record type, a
retained PDF, current record reviews, and ADR differences. **Open demonstration** on the dashboard opens
`/demonstration/` with a subtle **Demonstration** label. Direct demo links work without first opening the dashboard. The
header’s **Switch project** control returns to the normal Projects dashboard. Reopening the demonstration retains its
edits until the server stops. If its child process fails, the next visit reconnects using the existing demonstration
files; restarting the whole server resets the demonstration. Real projects and personal caches stay outside the demo
service. Collection preview fields select a bundled local repository, and external collection acquisition is rejected.

Demonstration sources live under `demo/` in the distribution. Each service session uses a private copy. Edits and
confirmations affect that copy; stopping the server discards them. Abrupt termination can leave temporary files for
manual removal.

This is a local, single-user interface with the invoking user's filesystem permissions. It has no shared-user login or
non-loopback listener. Browser requests protect the local origin and require an explicit acknowledgment for review or
collection application. Receipts remain cooperative acknowledgments, not authenticated signatures.

The **Charters** page provides onboarding guidance and **Create charter** links for registered scopes lacking a
charter. The form starts empty. The human writes the charter and confirms authorship of the submitted text. Creation
rejects an existing or concurrently created charter and preserves the browser draft on failure. Run `workbench sync`
after saving to refresh maps and agent context.

## Browse and follow records

Interface text is English. Visible timestamps use minute precision and an explicit time zone: browsers use their locale
and time zone, while pages without JavaScript use English and UTC. Stored timestamps and machine-readable responses
retain their exact ISO values.

**Tasks** under **Records** counts and shows numeric task records in all states as a hierarchy, with nested subtasks.
Use the state filter to find tasks at a particular stage. Matching subtasks stay under their ancestors. Record lists and
document arrows follow newest IDs first within each scope and record type. Global search includes every task state and
named future plans. Invalid or missing metadata remains visible under **Tasks needing attention**.

Task and plan comparisons show the complete documents in unified or side-by-side form, without a separate Read tab.
**Auto** starts with a unified comparison. It uses side-by-side columns when a single replacement changes at least
six consecutive source lines on each side. Separate edits do not add up. Pure insertions and deletions stay unified.
Set the minimum with `workbench config set review.split_lines 8 --scope global` and restart the server.

Choosing a layout leaves the comparison link and its baseline unchanged. Each tab uses the session preference
when loading a comparison.

Choose **Unified** or **Side-by-side** to override Auto across projects in this browser session. Select **Auto** to
resume choosing per comparison. Sharing a link leaves the recipient's preference intact.

Reviews compare against the most recent approval or acceptance, including checklist progress, implementation-account
updates, and supporting files. Reopening a task preserves that comparison.

Task pages list their associated commits alongside outcome acceptance. Open a commit to inspect its changed files in
unified or side-by-side views, then return through the task breadcrumb. Inspection preserves the selected scope and does
not grant document review or task acceptance. All changed files appear in one continuous list. Small diffs appear when
the commit opens or load automatically in batches. Large diffs use **Load diff**. The searchable file tree stays open
and links directly to each file’s comparison. **Show plan actions** and **Show task actions** reveal the choices
available for the current state. Canceling an inactive task with commits offers removal or reversion with an inspectable
preview. Cancellation can retain an optional reason. Removing published commits requires explicit confirmation and
changes the local branch. Related protected-document reviews remain visible from a task even when they belong to another
project scope.

**Workflow** has three pages, each with a count for the selected project or subproject and its descendants:

- **Plans** lists the backlog, oldest first by Added date. Open a plan and choose **Request approval** under **Show plan
  actions** to send it to Reviews. **Return to Plans** defers a first request. You can also approve directly from the
  backlog.
- **Work** shows the local execution queue, progress, and prerequisites. Use the row controls to reorder tasks and experiments together.
  Approved experiments stay in Work through execution. A changed protocol needs renewed approval and keeps its place.
  Recording a result removes the experiment from Work and sends its outcome to Reviews.
  Agents claim work and record progress through the CLI, as directed in chat.
- **Reviews** shows **Awaiting approval** first and **Awaiting acceptance** second. A revised task retains its queue
  position while awaiting approval. Each task outcome group lists pending documents before the outcome. Standalone
  protected records and policy findings have direct links. Experiments receive record review after completion.

Approval, document review, and task acceptance remain separate decisions. Acceptance also authorizes the same plan and
supporting files. Later delivery changes may require a new outcome review. Material plan revisions need renewed approval
and implementation evidence before acceptance. Completed tasks remain discoverable in Records. Queue changes refresh
connected browsers and survive server restarts and cache cleanup. Workflow pages update when the visible rows or counts
change. Workbench requests notification permission on the first interaction with the page if the browser has no saved
choice. When allowed, an open background tab can alert you to new decisions in Reviews. Notification permission is
managed in the browser. Review decisions apply to the displayed versions.

The project control in the header opens the **Projects** dashboard. **Switch project** appears beside the current
project name. The sidebar lists the project, its registered subprojects as an expandable hierarchy, and installed
collections. Selecting a name opens that source directly. The **Collections** link opens acquisition and update
controls. **Charters** is the landing page for a project or collection. It offers charter creation for project scopes
that need one. The Workbench wordmark is an identity label.

Only declared subprojects appear in the tree; language check roots are independent. Nested scopes attach to their
nearest registered parent. Labels use each scope's optional `name`, falling back to its ID. Breadcrumbs use those same
names, such as `GraphAI/GraphMP`, and never insert intermediate directory names. Linked breadcrumbs above the page
heading return to parent sources and pages, including Reviews and record lists. Expand/collapse buttons support the
keyboard, remember disclosure choices for the browser session, and reveal the selected node's ancestors on navigation.
Links remain usable when JavaScript or browser storage is unavailable.

Record navigation and counts follow the selected scope or collection. A subproject shows records it owns; its parent and
children remain separately selectable. Header search spans the open project's records and subprojects, keeping
collections separate. Selecting a collection searches only that collection. Search is case-insensitive and includes file
contents. Its record-type selector defaults to **All types**; search results retain the query and selected type. Record
lists use this same header search rather than a separate form. It does not search other registered projects. A record
reference selects its owning scope. **Workflow** appears above **Records** and links **Plans**, **Work**, and
**Reviews** while retaining the selected source. Workflow views include the selected project scope and its descendants;
the root shows the unified project workflow. Selecting a different source retains the workflow view. Counts, review
continuation, and action redirects follow that selection. Project-wide policy compatibility appears in the root Reviews
page; source filtering does not waive project-wide review or publication requirements.

A pending review count beside a subproject opens its Reviews page, including descendant work. Reviews opened from a task
group keep the selected queue scope, including for documents owned elsewhere. The breadcrumbs link back to that queue and
the task outcome. The arrows follow the Reviews page order across tasks and standalone records, with each task's pending
documents before its outcome.
Within a retained commit, root-project documents come before subproject documents. Confirming the last document in a
task opens its pending outcome. Accepting the outcome advances to the next pending review
in the selected scope, preserving the diff layout. If you accept the last item and earlier reviews remain, Workbench
returns to the first pending item. When the queue is empty, it returns to Reviews.

Lists load as you scroll, with an accessible **Load more** link as a fallback. **Load previous records** returns to
earlier entries, and the URL retains the current range for reload and browser navigation. Automatic loading pauses
before removing a focused row. Search matches identities, titles, metadata, and file text. Local collections are
read-only; adopted project copies remain editable. Collection charters supply context; the consuming project's charter
governs adapted decisions.

Read views show metadata directly with section headings. ADRs show **Summary** and **Agent instructions** when present;
tasks, experiments, environments, and releases show their relevant fields and relationships. Citations show titles,
authors, year, publication, identifiers, and other bibliographic details. Embedded HTML is displayed as text. Remote
images do not load. Links between registered documents open their record views; referenced record IDs also appear below
the document. Supporting Markdown files use the same formatted view and record previews. Breadcrumbs open the owning
record and its supporting folders; folder views list their files. Other text files retain source previews, and files can
be downloaded for inspection. Active file content is never executed in a record view. Individual text previews and
editable documents are limited to 2 MiB.

### Task commit inspection

The Reviews page groups each task's pending document reviews and outcome, with document links first. Task outcomes
link to their delivered commits. Select the commit hash in a document review to inspect all changed files in that
commit. The searchable file list stays open and scrolls independently. Selecting a file jumps to its comparison within
the full commit diff. The URL retains that destination for reloads and shared links. The list highlights the file in
view and outlines the file under the pointer.
Commit-file comparisons use numbered source lines for every format, including Markdown. Choose Unified or Side-by-side.
Arrows reveal unchanged lines above or below a change, and **Expand all lines** shows the complete
comparison within the viewer's display limits. Large comparisons start with **Load diff**. File downloads retain the
original committed bytes. These inspections do not record document acknowledgment or task acceptance.

![Commit inspection with tasks.ts highlighted in the file tree and its numbered source diff alongside it.](images/commit-viewer.png)

Record review separately shows complete formatted documents using paragraph comparisons, including rendered diagrams.

Fenced `mermaid` blocks render as diagrams using the locally shipped Mermaid Tiny build. Diagrams load only when needed,
scroll within the document when wide, and offer **Diagram** and **Source** views. Changed diagrams retain their graphic
colors inside removal and addition borders; one view switch controls both versions. Unified comparisons stack the
versions; side-by-side comparisons place them in their respective columns. Source view highlights the exact text
changes. Unsupported or invalid diagrams and unavailable rendering select readable source with a retry action. Without
JavaScript, source remains readable. Rendering is isolated from the page and cannot acquire external resources.

Citation dates display at their recorded precision, such as **2026-11-08** for a complete access date. Undated sources
omit the Year field.

HTML citations retain both original sources and extracted reader copies with separate checksums. **Original** opens an
isolated rendering of the complete source body. Remote images are blocked by default; **Enable images** permits HTTPS
images for that view. Explicit external links remain available, with referrers suppressed. Scripts, forms, frames, and
external styles remain blocked. **Download original** exports the exact acquired bytes.

Citation pages show whether each source document is present locally. **Read** opens a local copy and **Download** saves
it as a PDF or self-contained HTML file. Both actions appear only when a local copy exists. **Source** opens the
original source page. Read is an ordinary link, so the browser's **Save link as** action also saves the document. A
bookmarked document URL follows the original source if the local copy is later missing. Browsing never acquires missing
sources.

Webpage acquisition keeps the article's headings, emphasis, lists, quotations, code, tables, and figures, removes active
content and site navigation, and embeds supported images in a standalone HTML document. The library stores this document
with Brotli compression. Opening a copy verifies its recorded SHA-256; a mismatched file is rejected rather than
replaced. The ignored library is separate from record supporting files, so acquired sources can be locally missing after
cloning. Library changes refresh the displayed presence. PDFs support byte ranges; document responses support files up
to 256 MiB.

The service detects external edits and collection changes. Browsing uses the last complete workspace while refresh runs.
Routine refresh is silent; failure shows a notice while retaining the previous view. Recovery clears that notice without
removing draft or review warnings. Opening an editor or the review queue waits for a fresh view. Admitted saves and
confirmations finish during shutdown, including after a browser disconnects.

Task lists show subtasks beneath their parent and load more as needed. Parent context, expanded or collapsed branches,
and keyboard focus survive loading and refresh. Continuation links also work without JavaScript.

Restart the service after rebuilding or updating Workbench to activate the new server code.

An open document, editor, or collection proposal keeps its displayed contents when files change. Use **Refresh** in the
change notice to inspect the latest version. Workflow lists and counts can update while the document stays in place.
A disconnected live connection reports its state and reconnects automatically. Periodic filesystem reconciliation
recovers missed file-change notifications.

### Document comments

In a document comparison, click anywhere in the gutter at the right edge to jump to that position. Red shows removed
text, green shows added text, and amber shows a passage with a comment. Focus the gutter and use Up or Down to jump to
the previous or next colored location.

Select **Start review** in the center of the document toolbar. The **Auto**, **Unified**, and **Side-by-side** controls stay on
the left. Finish selecting text to open and focus a comment box beside the passage. Double-click to select a word or
triple-click to select the entire paragraph on that side of the comparison. Click a rendered diagram to comment on
its source. A changed diagram accepts separate comments on its old and new versions. In Unified, a selection spanning both
versions attaches to the current wording unless you start the selection in removed text. Use **Whole-document
comments** below the document for general feedback or to identify an image by name or caption. Passage anchors stay
underlined after selection clears. Hover or focus a note to emphasize its passage when notes overlap. **Add comment**
or **Shift+Enter** saves a passage note beside its text while keeping the document open. Click a saved draft note to edit it in place,
then choose **Save comment** or **Cancel**. Use the circled **×** to remove a saved note. **Cancel** in the passage
editor discards that unsaved note.
**Clear review** discards the draft in place. If another tab changes the draft, refresh to see the saved comments
before adding, editing, clearing, or submitting. Unsent text stays with the tab where you wrote it.

**Submit review** saves the version you read, with or without comments, and includes any text still in either comment
box. The next comparison uses the latest version you reviewed or confirmed for that document in the same task or
standalone review. Confirm record changes, approve a plan, or accept an outcome through its usual action.

When a document or displayed supporting file changes, **Refresh** loads the new version. A draft stays with the
earlier version until you select **Review this version**. Saved comments keep their original passages. Open a
supporting file from the review page to inspect and confirm it separately.
If the original passage can't be placed in the displayed version, its draft comment appears below the document with
the original passage. Working and planned SVGs linked from a document can be kept with the version you read, within
the review preview size limit. Retained commit reviews use images from their recorded Git revisions.

Submitting comments on a backlog plan returns you to Plans. A requested plan returns you to Reviews. Other document
reviews return to Reviews. Submitting with comments copies a single-line instruction to paste into your agent chat.
Workbench looks up each requested review ID in the current checkout. If any ID is missing, the command names the
checkout it searched and returns no comments. **Awaiting agent** at the top of each page can copy an individual
instruction or all open instructions in the selected scope, including when the initial copy fails. The counts cover both
queues. Follow the other queue’s link to see its remaining comments. Use **Open review** to read
comments and original passages even when the document shows no changes. **Cancel** discards edits. **Submit review**
replaces changed comments and copies a new instruction. Send it to the agent. Addressing the old ID leaves the new
review open. **Withdraw review** removes a review from the open list while keeping it retrievable by ID. A single-review instruction includes the actual ID in both
commands. **Copy all instructions** includes comments from **both Plans and Reviews** in the selected scope, even on
later pages. It copies `workbench review comments --all --checkout ID` with `--project ID` for a project and its
descendants or `--collection ID` for a collection. The CLI checks the checkout ID and reads the reviews open when the
command runs. To limit the command to one page, add `--workflow plans` or `--workflow reviews`. The agent marks each
review addressed by ID.

## Edit charters and decisions

Project-owned charters and ADRs provide an **Edit** view. Saving writes the submitted source exactly, including
comments; it does not format, stage, approve, or commit it. A save based on an older file version is rejected and the
draft remains in the editor. The browser warns before leaving a changed draft. Charters must be written by a human.

Other record types and published local collections are read-only. Use the existing record workflows to create records,
retain evidence, format documents, and regenerate maps and agent context with `workbench sync`.

The **Changes** tab appears when an ADR differs from its reviewed record or pinned upstream. Explicit comparison links
remain usable when unchanged and show **No changes**. Unavailable comparisons show their cause.

An ADR's **Changes** view shows the entire formatted document, including all unchanged context. **Unified** groups
nearby word edits into removed passages followed by their replacements, retaining complete unchanged sentences between
edits. Removed text is red and added text is green. **Side-by-side** shows the complete
previous and current documents with corresponding blocks aligned and edits highlighted. Both layouts preserve headings,
lists, tables, links, and the normal Summary and Agent instructions sections. Edited passages align related paragraphs
in document order, leaving gaps for inserted or deleted paragraphs. Word order helps distinguish similar passages. Soft
line wrapping does not count as a word change. Fine comparison shares one allowance across the body and metadata;
exhausting it preserves complete values rather than omitting content. Raw Git diffs remain available from the command
line. Notices identify changed frontmatter comments and reference definitions, including when paragraphs also changed.
Column names remain available to assistive technology without visible labels. When fine matching reaches its work limit,
complete edited blocks remain visible as separate removals and additions and that fallback is identified. Project
decisions use the most recently reviewed contents since the last non-provisional commit, or that commit when no such
review exists. A new record without a previous review opens as a complete file instead of an empty-file comparison.
Reviews persist across server restarts; a new non-provisional commit becomes the baseline until another review occurs.
Adopted collection decisions also offer **Pinned upstream → project copy**, so committed adaptations remain visible.
**Adapted**, **Added to collection**, and removed-decision entries identify divergence; switch to **Compare with
reviewed record** to inspect changes since the automatic review baseline. Comparison reads verified retained originals
without fetching. Unavailable originals leave normal reading usable and explain the explicit fetch and refresh steps.

Formatted comparisons include frontmatter values and identify comment or reference-definition changes. Wide comparisons
scroll within the document panel.

While a form is submitting, its text stays selectable but cannot be edited until the response arrives. Failed requests
restore the controls and retain the draft. Completing one form does not discard unsaved entries in another; the page
stays open with a completion notice instead of navigating away.

## Review records

Open **Reviews** to review current records and their supporting files in the selected project scope and its descendants,
or in the selected collection. The root scope provides a unified project queue, including adopted collections. Record
listings link **Needs review** tags to the owning record, including when only its supporting files changed. Each record
appears once in the queue, and each file has its own acknowledgment. Reviewed files leave the queue; records remain only
while they have unreviewed files. Later changes return a record to the queue.

When a task's pending ADR also has working edits, its entry opens a comparison of that commit with the working copy.
If several tasks changed the same ADR, each entry compares its own commit. Turn off **Show working copy** to review the
committed version. The switch stays disabled while you draft comments.

Confirming the working copy removes the version it replaces from **Reviews** and advances to the next decision. Further
edits reopen the ADR. Supporting files keep their own review status. The agent must fold the confirmed edit into its
delivery before publication. `workbench commit reviews` still reports unconfirmed versions retained in history.

The queue separates each project's records into a named section. Main-project records come first, followed by
subprojects in hierarchy order; headings use registered name breadcrumbs. Adopted collections have separate sections
after project scopes. Previous and next follow that order within the selected Reviews page.

For an existing ADR, experiment, or environment record, review offers **Unified** and **Side-by-side**
comparisons against the latest review since the last non-provisional commit, falling back to that commit when there has
been no subsequent review. Both comparisons show the full content. A new record without a comparison baseline opens as a
complete file. A deletion opens the complete last-reviewed document, without an empty comparison column. Supporting
files show contents and offer downloads for binary inspection.

Record links use canonical scoped IDs: `/projects/PROJECT_ID/records/workbench:ADR-0` opens the record and its `/review`
subresource opens review. Supporting files use `/files?path=...`, and citation documents use `/document?source=...`.
Project identities are assigned at registration and survive `workbench project relocate SOURCE NEW_PATH` after
moving a checkout. Cold navigation and reload require no preceding dashboard visit. Explicit presentation choices,
such as the comparison baseline remain in links. The layout belongs to the browser session. Background event,
review-status, and inventory locations are supplied by the page rather than derived by browser controllers. Supporting
files retain independent exact-file acknowledgments within their record's review page.
Opening a known route redirects any URL with unrecognized query parameters to its cleaned address.

Inspect the record and its supporting evidence, then select **Confirm new file**, **Confirm changes**, or **Confirm
deletion**. Use **Previous** and **Next** to move
between records. Confirmation keeps the record open while another file needs review, then advances to the next
unreviewed record. After the final standalone item, Workbench returns to the queue.

Use **Charters** to write or edit a project charter. Select the authorship checkbox and save to record authorship of
the exact text submitted. **Reviews** lists charter versions awaiting authorship confirmation, including versions in
provisional commits. Read the displayed version, attest that the text was human-written, and select
**Confirm authorship**. To inspect and confirm a staged version that differs from the working file, use
`workbench review`.

Records are formatted automatically before review. Confirmation acknowledges the version shown and never rewrites the
file. Later on-disk edits remain intact and pending review. Without JavaScript, **Review file** starts preparation.

The layout selector marks the current choice and preserves it when moving through the review queue. The server retains
the exact versions presented for review. If a file changes on disk, **Refresh** appears beside that file's **Confirm**
button. Refresh loads the latest contents without recording acknowledgment. Confirm acknowledges the displayed version;
if newer edits remain, the same record reopens with those edits compared against the acknowledgment. It advances only
after no review work remains for that record. Unrelated file changes do not interrupt review.

An old review page can expire after a restart or when the service needs room for newer presentations. Reload before
confirming an expired page; Workbench never substitutes the current disk file for the version shown. Recorded
acknowledgments persist across restarts. Files beyond the browser preview limit require terminal review.

Interactive terminal review likewise captures immutable current file contents before displaying them; later edits remain
pending rather than replacing the presented version. Neither interface requires staging before human review.

The commit gate independently requires review of the exact contents being committed. Reviewing a current file never
approves different contents selected for a commit. The web interface has no Git staging controls or review modes.

Concrete local/project incompatibilities appear in the same review queue as document changes. The compatibility item
shows affected ADRs, the agent's explanation, and its proposed resolution. **Approve resolution** records the human's
choice without changing the policy files; those edits still receive normal ADR review. **Dismiss finding** rejects a
false positive. Approval leaves execution blocked until the agent implements the resolution and records a fresh clean
compatibility assessment. The latest resolved findings and decisions remain inspectable from **Collections**.

A changed policy fingerprint requests agent reassessment and creates no human queue item by itself. Agents acknowledge
clean assessments through the CLI. Browser approval of a proposal does not acknowledge compatibility or establish that a
draft ADR has been accepted by commit.

## Add and update collections

**Collections** lists both project-adopted and local collections. A monitor icon distinguishes local collections in the
sidebar; their cards identify the installation scope and read-only status. Collections remain separate from project
search. Local collections are excluded from document review: their activation is approved at installation, while each
affected checkout separately acknowledges project/local compatibility. To add a project collection, supply its Git
repository, full immutable commit, collection directory, and audience. For an update, select an existing project
collection and the incoming revision.

**Prepare preview** explicitly acquires and verifies source objects and prepares the same reconciliation used by the
CLI. It leaves project files and the Git index unchanged. Inspect the proposed files, then select **Apply proposal**.
Application rechecks the exact proposed result and rejects stale proposals. It preserves project adaptations through the
existing reconciliation rules; conflicts retain a proposal for manual resolution using the CLI.

Application changes project files without staging or committing them, synchronizes generated project context, validates
the result, and opens the unified review queue. Preparation issues remain visible without misreporting the applied files
as unchanged. Review protected records there and acknowledge compatibility as appropriate. Browser previews expire after
15 minutes and when the service restarts. Oversized proposals require the CLI. Local policy preparation and activation
continue to use the existing CLI commands.

## Accessibility

References within record content and metadata show the target's scoped ID, title, and summary on hover or keyboard
focus. The preview remains available while hovered and closes with Escape. Links retain normal browser navigation;
record maps and record lists do not show reference popups.

Text follows browser font-size preferences, and narrow navigation wraps rather than requiring horizontal scrolling. Wide
document tables remain independently scrollable with the keyboard. Live updates retain focus on stable controls; if a
control disappears, focus returns to the main content.

The interface uses semantic navigation, labeled controls, keyboard focus indicators, text change markers, and a skip
link. It supports narrow windows, browser zoom, reduced motion, and forced colors. Live updates preserve active drafts
and do not silently replace a review snapshot. These provisions support the project's Section 508 requirement; a full
conformance claim requires the release-specific automated and human assessment described by ADR-18.

Reviews lists the main project first, followed by subprojects and collections with pending items. Documents delivered
by a task appear under that task’s project, alongside its outcome. Standalone working document reviews within a scope
list charters, ADRs in canonical numeric order, environment records, and experiments. Supporting files stay with their
record.

## Request failures

`workbench serve` saves structured diagnostics by default and reports the session directory at startup. Use
`workbench logs read /path/to/logs/server/SESSION_ID` to read its retained segments in order, including compressed
segments from the running server. Logging preferences, locations, and retention are described in the
[tooling guide](tooling.md#diagnostics).

The local HTTP interface distinguishes invalid input (`400`), rejected origin or session (`403`), missing resources
(`404`), stale versions or concurrent operations (`409`), oversized requests or proposals (`413`), unexpected failures
(`500`), and a stopping service (`503`). Requests have an `X-Workbench-Request-Id` correlation identity. Unexpected
failures return a controlled message with that identity; operator diagnostics retain the cause. Stale saves preserve the
submitted draft. Action diagnostics distinguish requested work, confirmed completion, rejected requests, and unconfirmed
effects. A failed refresh after a confirmed action does not imply that the action failed. Expired reviews and previews
offer links to the appropriate page for recovery; those links navigate without repeating the failed action.

Cache updates retain displayed measurements during temporary network failures. Repeated connection failures, invalid
responses, and missing background endpoints show a refresh notice. A successful inventory update clears that notice.

The service reports watcher degradation and recovery, worker failures, and failed or recovered refreshes. It reports
stream failures and slow-client disconnections without logging form bodies, document contents, proposal tokens, or
request query strings. Ordinary browser live-connection closure is not an application failure. Structured diagnostics
from collection workers retain their severity; successful unstructured stderr is reported as a warning.

`GET /metrics` returns the versioned `workbench-web-metrics` snapshot. Counters are cumulative for one service lifetime;
duration totals and maxima use milliseconds. Ordinary HTTP durations include complete response handling and transfer;
`requestDurationSamples` is their count. Live connections have separate closure counts and duration totals/maxima.
Refresh totals/maxima measure the full refresh attempt, including failed attempts. HTTP status failures, refresh
failures, watch failures/recoveries, stream failures, slow-client disconnections, rejected connections, applied
mutations, prepared previews, action failures, and post-action refresh failures have separate counts. Gauges report
current watcher and collection-operation counts, refresh activity, and snapshot age in milliseconds; unavailable
snapshot age is `null`, not zero. Workspace capture and reuse counters distinguish fresh acquisition from cached reads.
Metrics use fixed names rather than record IDs or URLs as labels. These observations include instrumentation cost; debug
and persistent logging can add work.

Document reads reuse a complete in-memory workspace view while background reconciliation checks for changes. Concurrent
readers share refresh work. Read acquisition only reports whether a record needs preparation. A review action saves
canonical formatting in a worker before the formatted file is presented. Reviews acknowledge the version actually shown,
independently of later edits.

Preparation updates only the affected record maps and agent context. It is separate from acknowledgment in action
diagnostics; preparing a file never approves it. A failed generation can be retried without reformatting an already
current file.

CSS and JavaScript use content-versioned URLs, browser caching, and negotiated Brotli or gzip compression. Document
pages remain uncached in the browser. Original citation renderings reuse bounded server-side results only while the
verified source and its decoding metadata match; remote-image consent remains a per-view choice.

`Server-Timing` headers identify request preparation, rendering, and citation verification where applicable. The metrics
`phases` field reports fixed phase names with sample counts, total milliseconds, and maximum milliseconds; workspace
collection and formatting include worker time. These timings distinguish filesystem and Git acquisition from rendering
and transfer.

Review-summary jobs, reuse, discarded generations, failures, and inventory retries have separate counters. The
`reviews`, `projectDirectory`, `cacheDiscovery`, and `cacheMeasurement` phases separate overview acquisition costs. Use
`node scripts/profile-workbench.mjs --case reviews --output DIR` inside the prepared development environment for cold
and warm read-only review-inventory samples. Timings are advisory and do not establish a performance threshold.

Run `workbench shell -- node scripts/check-web-browser.mjs --scenario "Document loading performance" --output DIR` from
a source checkout for repeatable cold/warm document navigation, concurrent reviews, asset-cache reuse, and invalidation
after an edit. The configured browser checks include this workflow. `performance.json` retains platform and browser
versions, corpus size, individual samples, medians, and ranges. CI summaries display timings from the current run.
Historical comparisons and timing thresholds are deferred; correctness assertions enforce freshness and cache reuse
independently of host speed.

`requests` counts responses that have finished or whose connection has ended, including live connections.
`requestFailures` counts HTTP status codes of 400 or higher; `requestAborts` counts interrupted non-live responses.
Capacity rejections count against `rejectedConnections`. Action failures include rejected or unconfirmed preview, save,
review, and application requests. Applied mutations and prepared previews count confirmed operation completions, not
unique changed records.

Collection installation and updates synchronize generated context and validate the resulting project through the same
service in the CLI and browser. Diagnostics distinguish already-applied files from preparation problems. Record
approval, staging collection references, and committing remain explicit actions.

## URL design background

ADR-19 keeps resource identities independent of storage and makes navigation work directly from a shared URL. Tim
Berners-Lee explains why addresses should survive implementation changes in workbench:CIT-1. Roy T. Fielding describes
hypermedia controls as the way clients discover available transitions in workbench:CIT-2. These sources explain the
design; the ADR states the project requirement. HTTP method semantics are defined in RFC 9110 (workbench:CIT-6).
