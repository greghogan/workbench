---
status: Approved
depends_on:
  - workbench-app:TSK-3
added_at: 2026-11-12T12:39:15.000Z
---

# TSK-8: Shared jobserver and adaptive work admission

## Review summary

The machine-wide jobserver runs in the installed Workbench system service. It owns one worker pool and one admission
queue shared by all projects and OS accounts. Rotate among projects with ready work and take jobs in arrival order
within each project. Each job runs under its caller's OS identity, using the protected local connection and process
ownership established by workbench-app:TSK-3.

Use available worker slots, recent host CPU use and contention, and available memory to decide when to start expensive
work. Give each new job time to ramp up. When CPU is saturated, the worker pool is full, or memory is under pressure,
delay new launches while running jobs continue.

Compatible build tools on Linux, macOS, and Windows draw worker slots from the pool. Worker sharing includes scoped
checks on Linux and macOS. Other commands take one admission permit and manage their own workers.

```mermaid
flowchart LR
  A[Project A · account A] --> Admission[Machine-wide admission]
  B[Project B · account B] --> Admission
  Metrics[Host CPU and memory observations] --> Admission
  Admission --> Pool[Shared worker pool]
  Pool --> Cooperative[Cooperative builds]
  Admission --> Other[Other commands]
```

When the system service is unavailable, checks use per-invocation scheduling and report standalone execution. Starting
the service is explicit.

## Delivery checklist

- [x] Share adaptive command admission across projects and accounts through the system service.
- [x] Share worker slots on Linux through per-job FIFOs.
- [x] Share worker slots on macOS through per-job FIFOs, including in scoped checks.
- [x] Share worker slots on Windows through per-job named semaphores.

## Implementing-agent detail

### Admission

- Default to one cooperative slot per available logical CPU and a separate active-job cap of that same size. The system
  administrator owns the machine limits. Caller settings such as `execution.max_jobs` and inherited CI allocations can
  lower an invocation's limits within the service's budget.
- Sample recent host CPU utilization and use CPU contention signals where the OS provides them. Allow a settling
  interval after launch and look for sustained recovery before resuming admission after saturation. Brief
  oversubscription is acceptable. With CPU observations unavailable, use the pool and job limits.
- Let the system administrator configure a minimum amount of available memory. Defer launches below that reserve or
  under OS-reported memory pressure. With memory observations unavailable, admit one expensive command at a time across
  the machine.
- Keep scheduling and lease accounting in the shared TypeScript core. Authenticate callers through the local API and
  keep execution, cancellation, and detailed job state scoped to the owning account. Preserve dependency ordering and
  setup ownership. Explain when capacity, CPU use, or memory is delaying a job.
- If the coordinator is lost mid-run, stop further admission and drain or cancel already-owned work. A normal standalone
  invocation uses the existing local scheduler.

### Worker cooperation

- Use the GNU jobserver FIFO for compatible Linux and macOS tools. For scoped macOS checks, prepare the job's FIFO
  before signing the launcher and grant read-write access to that exact path. Keep the service endpoint and other jobs'
  pipes outside the sandbox.
- On Windows, implement GNU Make's named-semaphore jobserver protocol. Grant the owning account access to its job's
  semaphore and account for its slots through the shared pool. Enable the protocol for tools verified with native
  Windows builds. Other tools continue to use command-level admission.
- Use a verified capability list for built-in runners. Enable native cooperation in custom or sandboxed environments
  after verifying access to the protocol. With CMake/Ninja on the shared pool, leave explicit parallel overrides unset
  so Ninja can join.
- Account for a cooperative command's implicit slot once. Qualify native access only where grants are scoped to the
  owning job and accounted for against the single machine pool. Use command admission when that boundary cannot be
  provided.
- On suspected token loss, stop new admissions to the affected pool and drain its participating processes before
  replacing it. Reclaim a command lease after its work has ended or responsibility for cleanup has transferred.

## Implementation account

The installed service admits native checks individually and managed environments as a session. Admission rotates among
projects and uses one shared job limit, CPU and memory observations, and the caller's existing execution limits. Checks
execute under the requesting account. Linux and macOS use protected local sockets, and Windows uses the authenticated
SCM channel and Windows Job Objects. Interrupted work keeps its lease until its processes exit. Ordinary checks use
local scheduling when the service is unavailable.

On Linux and macOS, compatible GNU Make, Ninja, CMake with Ninja, and Cargo builds share worker slots through job-owned
FIFOs. Scoped macOS launchers can open their own FIFO, with the service endpoint and other jobs' pipes outside the
scope. Each command keeps its implicit slot. The service lends and reclaims extra slots, gives waiting projects access
to idle slots, and pauses admission when token accounting needs recovery. Commands with explicit parallel settings or
inherited jobservers use those settings.

Windows Ninja and CMake builds using Ninja share slots through per-job semaphores. Only the requesting account and the
system service can open each semaphore. The service accounts for its slots until the job and its subprocesses finish.

## Verification

- Run independent checks from different projects and OS accounts. Verify a common hard cap, project rotation, and
  isolated execution and cancellation. Exercise an invocation requesting a lower limit.
- Use controlled clocks and activity samples to cover full worker capacity, CPU saturation and contention, the
  configured memory reserve, OS-reported memory pressure, and missing observations. Verify that running jobs continue
  and waiting jobs start after recovery.
- Verify with pinned tools that independent builds share the worker budget, including across accounts wherever native
  sharing is enabled. Exercise cancellation, abrupt termination, and recovery without duplicated or stranded slots.
- On macOS, verify a scoped build and its subprocesses can borrow and return slots through their FIFO while adjacent
  files and other jobs' FIFOs remain inaccessible. Cover ordinary unscoped worker sharing as well.
- On Windows, verify concurrent native builds share the worker budget across user sessions and recover capacity after
  service restart. Exercise command admission for a tool without semaphore support.
- Verify standalone invocation, coordinator loss mid-run, and service restart. Exercise representative builds on small
  and large hosts to choose and document default admission tuning and the memory reserve. Keep timing estimates out of
  test assertions.
