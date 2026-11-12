---
summary: Feedback from developers and agents using Workbench.
agent_instruction:
  Record actionable feedback for the responsible project. When asked to review feedback, assess the reported need and
  any proposed solution and record the disposition.
---

# ADR-0: Improving Workbench through use

Developers and agents using Workbench can report feedback about Workbench or any project that receives feedback through
it. Address each report to the project responsible for the improvement. The reporting project identifies where the
developer or agent encountered the issue.

Describe the observed problem or opportunity, the supporting evidence, and the desired outcome. A proposed solution is
optional. If you suggest one, explain its expected benefits and material tradeoffs. When behavior differs from
expectations, distinguish documented intent from inference and identify uncertainties about the cause. For feedback
about shared tools, record conventions, guidance, or examples, explain any relevant project-specific adaptations.

Give each report a stable ID and keep it local until the reporter deliberately transfers it. The receiving project may
require additional evidence. When a developer requests a review, assess the feedback, record the decision and its
rationale, and link any resulting work when available.

Rationale: Use in diverse projects reveals unmet needs and opportunities that Workbench's own examples and reviews
cannot anticipate. People who encounter a problem can often explain its impact before they know how to solve it.
