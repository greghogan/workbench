---
summary:
  Self-contained collections, editable adopted copies, reconciliation, and reviewed local activation and compatibility.
agent_instruction:
  Obtain human approval before activating local policy changes; acknowledge project/local compatibility only after
  review, referring conflicts to the human.
---

# ADR-L: Adopted record collections

Collections distribute a human-written collection charter and independently maintained records, initially ADRs, maps,
and supporting files, mirroring the Workbench hierarchy. Exported collections are self-contained: their references
resolve within the collection, without depending on other collections. Collection charters retain the contextual role
defined by ADR-2 after adoption. Installation does not adopt provider project charters, unrelated records,
configuration, or executable tools. Added content types must define ownership, discovery, and review.

Each project declares its collection sources, exact revisions, content digests, and applicable scopes once. Keep
editable copies in the project as the authority for agent instructions. Preserve collection namespaces and reject
collisions. Projects can read, adapt, and validate their adopted policy offline.

Checkouts can share verified originals. Before using an original for comparison or reconciliation, verify that its
identity and contents match the project's pin, even when the original is already available locally. If the selected
original is missing, require explicit acquisition. Changing one project's pin must preserve other checkouts' baselines.

Inspection reports additions, edits, and removals against the pinned original, including committed adaptations. Updates
perform three-way reconciliation between the retained original, the project's edited copy, and the verified incoming
version, preserving supporting files and local edits. Conflicts leave project files unchanged and retain a reviewable
proposal. Check resulting identities and references before publishing the configuration and adopted copies together.
Adoption and updates leave staging and committing to the project. Human approval covers reconciled ADR additions, edits,
and removals, including supporting files. One confirmation may accept an entire adopted collection, bound to its exact
imported snapshot. Later edits invalidate the affected acknowledgments. A clean text merge does not establish policy
consistency.

Optional machine/user/checkout-local collections retain verified originals, editable drafts, and approved snapshots.
Installations, updates, edits, and removals change active policy only after human approval of the exact reviewed digest.
Regenerate local decision maps and agent context from approved contents; pending drafts never supply active
instructions. Local collections cannot satisfy shared project requirements. Resolve conflicts by reviewing and editing
the appropriate adopted copies, without implicit source precedence.

Keep a compatibility acknowledgment per checkout, bound to the current project charters and ADR contents, applicable
local policies, and their scopes. Changed inputs invalidate it. Agents may acknowledge a performed compatibility review;
semantic contradictions require explicit human resolution. Workbench execution checks freshness, while inspection and
reconciliation remain available. Equivalent disposable snapshots may inherit a current acknowledgment only for identical
policy contents. Static guidance supports discovery outside Workbench without promising automatic enforcement there.

Rationale: Projects that share an original can reuse one verified download. A single declaration keeps the selection
consistent, while project-owned copies keep policy editable and available offline.
