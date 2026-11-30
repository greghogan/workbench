---
name: run-experiment
description:
  Plan, run, and record a requested testable experiment in a Workbench project. Use for candidate-versus-baseline
  measurements and EXP evidence, not routine tests or exploratory profiling.
---

# Recorded experiment

Read the applicable experiment, execution-resource, and environment-record decisions. Find related experiments and the
owning scope before starting a new experiment.

When presenting the protocol for approval, give the developer a rough elapsed time range in chat. Account for setup,
repetitions, concurrency, verification and cleanup. Use previous timings when available. If the estimate is uncertain,
explain why and propose a small representative pilot within the protocol.

After an approved pilot, update the estimate before the full run. If a shorter design would save substantial time, explain
what evidence it would sacrifice and pause for the developer’s choice. Obtain approval for any protocol change before
proceeding. Update the developer if the run falls materially outside the estimate. Keep estimates in chat and measured
results in the experiment record.

1. Define baseline and candidate, controlled difference, workload, correctness condition, and metric. Use
   `workbench record add experiment --help` for the record interface; record the intended comparison and protocol. Use
   the protocol to describe pilot measurements, evaluation and stopping decisions, and how adaptive sampling affects
   confidence. Resolve a missing success criterion before running a comparison that cannot answer the question.
2. Identify baseline and candidate source and build selections. Link an environment record and record material hardware,
   software, resource, and scheduling conditions following the
   [environment profile guide](../../../docs/records.md#experiment-provenance-and-environment-profiles).
3. Obtain human approval in Reviews or with `workbench experiment approve REFERENCE`. Start the approved numbered
   experiment with `workbench experiment start REFERENCE`. Keep correctness checks distinct from measurements and
   account for drift, exclusions, and failures. Preserve refinements and their measurements. Return a revised protocol
   for approval with `workbench experiment replan REFERENCE` before continuing. Create a new record for a distinct
   comparison.
4. Verify extracted measurements against raw reports. Retain enough evidence to assess the conclusion after temporary
   reports are gone, including variation where relevant. Explain accepted, rejected, or inconclusive results against the
   declared rule; favorable measurements alone do not authorize acceptance.

Before recommending rejection, review the candidate's design and implementation and the measurement method for avoidable
weaknesses. Improve and retest plausible alternatives in proportion to their expected benefit and cost. Explain
refinements attempted and why further work is unwarranted. An unsuccessful implementation does not alone reject the
underlying approach; leave broader claims inconclusive when material limitations remain unresolved. Refer work outside
the authorized scope or budget to the developer.

Record the candidate conclusion with `workbench experiment finish REFERENCE --result Accepted|Rejected|Inconclusive`.
Present completed evidence, conclusions, and changed environment records and supporting files for human review before
commit. `workbench experiment accept REFERENCE` reviews results independently of the candidate conclusion: a rejected or
inconclusive candidate can still be a completed experiment. Use a dedicated experiment commit whose parent is the
baseline, including any accepted implementation. Retain an applicable candidate patch for rejected and inconclusive
results; do not duplicate accepted code as a patch. Do not commit without the user's authorization and required record
approval, or insert a placeholder for the commit's own hash.
