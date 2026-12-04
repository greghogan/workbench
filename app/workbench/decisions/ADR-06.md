---
summary: Exact presented versions, meaningful comparisons, review continuity, and preserved concurrent edits.
---

# ADR-6: Document review experience

CLI and browser review share the exact per-file acknowledgments and human authority defined by workbench:ADR-1. Format
working records canonically under workbench:ADR-4 before presenting them for review. Retained commit reviews use their
immutable contents. Acknowledgment covers the presented version; reviewing does not stage or commit files.

Present pending decisions across retained commit units and current work, with progress within the selected unit.
Finalization preserves source contents, authorship, and recoverable original history while removing provisional markers.

Use the decision baseline defined by workbench:ADR-1 until the developer submits a reading review in the same unit. The
comparison then starts from the latest version read or confirmed in that unit. A reading review leaves any pending
decision in place. A new record without a baseline is presented in full. Deletions show the version being removed. ADR
comparisons retain full document context in both layouts and compare words independently of paragraph reflow.

Commit-file inspection presents source-line changes with expandable surrounding context, including for Markdown files.
Show the complete experiment against its approved protocol when that version can be verified. A single confirmation
covers the experiment and its listed attachment changes. Preserve a separate acknowledgment for each changed file. Show
the change, size, and text line count for each attachment. Allow inspection in place, identify omitted content in
bounded previews, and offer the full file. If the set or contents change before confirmation, require a fresh review.

Both presentations preserve the contents and ordering of each compared version. When detailed matching is unavailable,
present both complete versions with unmatched content explicitly identified.

A later on-disk change does not erase the user's ability to acknowledge the presented version. Make that change visible
and allow the user to load the newer version. Acknowledging older contents leaves newer changes pending. Keep a record
open while any of its files need review; otherwise remove it from the pending queue and continue to the next item.

Protected-document reviews and flagged policy incompatibilities share a unified review queue. Approval of a proposed
policy resolution authorizes that resolution; it neither applies the edits nor acknowledges their resulting contents.
Policy changes and compatibility reassessment retain their separate requirements under workbench:ADR-L.

Browser content editing supports charters, ADRs, and future plans; saves reject conflicting on-disk changes and preserve
unsaved input on failure. Other record types remain read-only in the browser except for explicit workflow actions.

Rationale: Exact independent acknowledgments preserve human control. Meaningful comparisons and continuity reduce the
attention required for review without confusing a changed file with what was actually presented.
