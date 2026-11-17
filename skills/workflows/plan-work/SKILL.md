---
name: plan-work
description:
  Create or refine a requested work plan through repository investigation and developer clarification. Keep future work
  adaptable; do not select merely because implementation is underway.
---

# Collaborative planning

Read the applicable decisions and inspect the affected system before asking questions the repository can answer. Use the
developer's chosen planning method and existing document conventions. Reuse the requested plan and related records; do
not invent a record type or impose a specification framework. A plan describes future work; a task can aggregate
coherent work across several commits. Keep substantive context searchable in files.

In a Git-backed Workbench project, inspect `workbench task plan` and `workbench queue` before creating future work. Use
named plan drafts and the CLI's save/checkpoint operations; ordinary saves do not commit or push. Starting an approved
plan through `queue start plan/NAME` assigns its task ID and preserves approval. Queue order is not a numeric identity.

For Workbench plans, use the default task-record outline in workbench:ADR-7, following any project-specific convention.
Develop the intended outcome, scope, constraints, acceptance criteria, approach, dependencies, and verification to the
depth the work needs. Describe the general problem and planned behavior from the perspective of the start of the task.
Use representative examples and visuals where they help understanding. Preserve open choices. Record resolved choices
and their reasons in the relevant part of the plan and link authoritative requirements.

For changes to interface layout or interaction, include an SVG wireframe with representative content in the human-facing
plan. Show the actual arrangement of controls and content. Annotate the action, what changes, what stays available, and
any state that must survive navigation or reload. Use flow diagrams for material branching or state transitions. Tie
visuals to observable acceptance scenarios. Resolve ordinary presentation details within the established design and
surface consequential choices for approval.

Distinguish planning acceptance, readiness to execute, verified implementation, and any reserved developer completion
acceptance using the project's supported lifecycle. Explain dependency constraints and preferred order separately;
record the authorized batch and serial or parallel execution when specified. Do not invent record states or treat a
position in a task map as permission to begin work.

Ask a few consequential questions at a time, explaining trade-offs and recommending a direction. Keep open questions
visible. State confirmed decisions and their reasons directly, and identify assumptions and proposals as such. Preserve
important reasons when a decision changes. Keep credentials out of the record.

Revise the plan as investigation, implementation experience, and new tasks change the understanding. Reconcile affected
steps, acceptance criteria, dependencies, and questions; do not merely append discoveries to an obsolete plan. Group
coherent work, using checklist steps or linked tasks according to independent scheduling and evidence needs. Distinguish
necessary discoveries within the authorized outcome from proposed scope expansion. Refer material unresolved choices to
the developer while continuing independent work; honor decisions and delegation already given.

Before asking for human approval, apply `review-plan` to the current draft. Resolve findings within the agreed scope and
bring remaining product decisions to the developer. Repeat for material revisions that require renewed approval.

When the plan is ready for its first decision, run `workbench task request-approval REFERENCE` so the developer sees it
alongside other decisions in Reviews. Keep future ideas in Plans. Use `workbench task defer REFERENCE` to return a
request to the backlog. Submitting a request or answering comments does not approve a plan.

Obtain human approval of the concrete current plan before implementing a major feature. Make significant changes to
public behavior, interfaces, data, or architecture explicit. Record the actual approval and its scope; plan readiness,
agent review, and passing checks do not establish approval. Adapt ordinary steps within existing authorization and
preserve authorized small audit fixes and refinements of the current implementation.

Report the current direction, important changes, and remaining questions with a link to the plan. Record readiness
honestly without manufacturing approval. A planning request does not itself authorize implementation, staging, commits,
or publication.
