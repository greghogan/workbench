---
status: Accepted
---

# TSK-F: Document reviews and comments

## Review summary

Read a document once and review its later changes. The diff starts from the latest version you reviewed or confirmed for
that document in the current review unit. **Approve plan**, **Confirm changes**, and **Accept outcome** also advance the
comparison when you use them. Submitting a reading review leaves any pending decision in place.

Keep live records, plans, and linked files in place when they change. Show a notice and a **Refresh** button to load the
newer version on request. Workflow counts can update while the document stays in place.

### Review controls

**Start review** opens a draft for the displayed document. Add comments on the whole document or on selected text in the
document or its diff, including changes. Triple-click a paragraph to comment on all of its text on the selected side.
Use the gutter at the right edge of the diff to jump to added text, removed text, or a commented passage. Each document
has its own draft, comments, and actions. Returning to a document restores its draft.

![A draft comment and right-side gutter in a plan diff, followed by the submitted review on the Reviews page.](TSK-0F/document-comments-wireframe.svg)

**Clear review** discards the draft. **Submit review** saves the version you read, with or without comments. If a newer
version arrives while you are reading, you can submit the version you read and then refresh to see the new changes.

### Comparisons and decisions

Use the same comparison in **Unified** and **Side by side** layouts. Until the developer has reviewed or confirmed a
version in the current review unit, use the comparison that the workflow already provides. If the document is unchanged
since that baseline, show the document with a short message and keep any pending decision action visible. Each decision
applies to the exact version shown. Use **Confirm authorship** for pending charters in Reviews, including versions held
in provisional commits.

Experiments can start as named drafts. Complete protocols appear in Reviews for approval. Approval assigns an EXP
identifier to a named draft and binds execution to the approved protocol. A revised protocol needs fresh approval.
Completed results receive their own review.

### Submitted comments

**Submit review** copies a short instruction with the review ID when the review contains comments. Paste it into the
agent chat. The agent reads the comments through Workbench and responds in chat. The document returns to its regular
controls.

Show submitted comment reviews in **Awaiting agent** on Plans or Reviews. Each entry links to the document and offers
**Copy instruction** with that review's ID. **Copy all instructions** reads all open comments from both Plans and
Reviews in the selected project or collection when the command runs, including entries beyond the current page. Both
pages show the total and link to outstanding comments on the other page. The agent replies to each review, marks each
resolved ID addressed and reports remaining questions. The developer can close an entry directly. A comment-free review
only records the version read.

## Delivery checklist

- [x] Review exact record versions, hand comments to the agent, and approve experiment protocols before execution.

## Implementing-agent detail

- Keep displayed content, text selection, and unsaved input stable while background updates arrive. An explicit refresh
  preserves the draft and each comment’s original context. If a newer version is displayed, identify the draft’s version
  and let the developer explicitly switch the draft to the newer version after reading it. An immutable view stays at
  its selected revision.
- Store independent drafts and submitted reviews in durable personal project state. Retain the document identity,
  presented version, and source location of a passage, including the exact quote and its diff side. The CLI returns that
  context by review ID even after the passage changes or disappears.
- Resolve the comparison baseline from the latest reviewed or confirmed version for the document in that review unit.
  Keep submitted reviews and decision evidence independent. An older submission preserves what was read while leaving a
  newer baseline in effect. Retrying submission returns the same review ID.
- Save the review independently of clipboard access. If copying fails, show where to recover the instruction in Reviews.
  Keep addressed and closed reviews retrievable by ID. Filter **Awaiting agent** by the selected project scope.
- Reuse the existing comparison renderer. Describe explicit refresh and the comparison baseline in the application
  decisions on browser updates and document review.

## Verification

- Open a record, named plan, and linked live file. Edit each while it is displayed. Verify that the page stays in place
  until **Refresh** and preserves its view and draft. Verify that immutable views stay at their selected revision.
- Submit a comment-free review of version A after version B is saved. Refresh to see A → B in both layouts and confirm B
  through the applicable decision action. Edit the document again and verify the comparison starts from B. Submit an
  older review and verify that B remains the baseline. Verify that an empty diff still shows a pending decision action
  and submission leaves that decision pending.
- Open drafts on two documents. Submit one and clear the other. Verify that each action affects only its own document
  and that navigating away and back restores an unsent draft.
- Submit a comment on the second occurrence of a repeated passage in a diff. Check that submission copies the
  instruction and that the CLI returns the original occurrence and diff side after the passage changes. Deny clipboard
  access, retry submission, and restart the browser. Verify that there is one review and the instruction stays
  recoverable on the Reviews page. Reading it leaves the entry open. Mark it addressed and verify that it leaves
  **Awaiting agent** and remains readable by ID. Exercise submission and copy with the keyboard.
- Select across added and removed text, save a comment, and switch diff layouts. Verify that the comment stays attached
  to the same version. Use the gutter to navigate changes and comments with the pointer and keyboard.
- Keep open reviews on each workflow page and in a descendant project. Verify that **Copy all instructions** reads the
  matching reviews, including later pages, and reflects reviews opened or closed after copying.
- Open a root ADR in a subproject task review. Verify that submission, comparison, and refresh preserve the task scope
  and the document’s review unit.

## Implementation account

Reading reviews retain the exact version and passage context and advance the reading baseline independently of approval
or acceptance. Baselines follow presentation order and retain linked image versions within the preview limit.

Submission stays disabled while adding or editing a comment, even with saved comments. Opening or clearing a draft keeps
the document in place. Each tab keeps its unsent text and can act only on the saved comments it displayed. Edited
comments retain their attachment after the selection clears, including comments below a record metadata field after
reload. Plan renames preserve drafts and open review links. The review gutter joins adjacent highlighted lines and
leaves gaps for unchanged lines.

Submission returns to the applicable workflow page. Each page lists its own open reviews. The shared agent instruction
keeps the checkout and project or collection scope and reads both queues together. Submitted comments remain retrievable
by ID after the handoff closes.

Experiment drafts and approvals use checkout-local state. Incomplete protocols appear in Plans. The project selector,
Reviews, and the CLI use the same approval state. Existing numbered experiments keep their IDs, and recording execution
evidence preserves approval for an unchanged protocol. Protocol drafts and numbered proposals use the document comment
editor. A submitted review keeps the protocol pending. The record links to a separate review of the outcome or hardware
environment and its supporting evidence.
