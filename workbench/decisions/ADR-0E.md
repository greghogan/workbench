---
summary: Failure causes, safe bounded retries, explicit outcomes, purposeful logs and metrics, and diagnostic limits.
---

# ADR-E: Errors, diagnostics, and observability

Failures identify the operation and preserve the underlying cause. Report cleanup failures without obscuring an earlier
failure.

Reuse retry handling for operations with the same failure and recovery semantics. Give each logical operation one retry
owner. Bound automatic retries and report attempts and exhaustion. Set an overall deadline for remote operations and use
shorter connection or inactivity deadlines where the operation can distinguish a stall from useful progress. Retry only
after the previous attempt has released its resources or reached a state safe to resume. When a write has an uncertain
outcome, establish its effects before retrying unless repeating it cannot duplicate those effects.

Unavailable data, unsupported operations, and failures remain distinct from valid empty or zero results. Report desired
state, observed state, and operation outcome separately; cancellation alone does not establish whether changes were
applied or completed.

Select logs and operational metrics that support diagnosis and evaluation. Logs identify relevant operations and
outcomes; metrics have defined meanings, units, and aggregation. Externally consumed machine-readable output follows a
stable schema. Keep collection costs bounded, and diagnostic output and telemetry buffering within explicit limits. Make
truncation, dropped events, and other omissions that affect interpretation visible. Disclose instrumentation that
materially affects reported measurements.

Rationale: Callers need to know what happened, what remains uncertain, and whether diagnostic or measurement limits
affect the evidence.
