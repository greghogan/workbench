---
status: Accepted
depends_on:
  - workbench-app:TSK-3
---

# TSK-8: Shared jobserver and adaptive work admission

## Review summary

The machine-wide jobserver runs in the installed Workbench system service. It owns one worker pool and one admission
queue shared by all projects and OS accounts. Rotate among projects with ready work and take jobs in arrival order
within each project. Each job runs under its caller's OS identity, using the protected local connection and process
ownership established by workbench-app:TSK-3.

Use available worker slots, recent host CPU use and contention, and available memory to decide when to start expensive
work. Give each new job time to ramp up. Delay launches when the worker pool is full, memory is under pressure, or high
CPU use coincides with contention. Background work can occupy every CPU while yielding to new jobs.

Compatible build tools on Linux, macOS, and Windows draw worker slots from the pool. Other commands take one admission
permit and manage their own workers.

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
- [x] Share worker slots on macOS and qualify the native service with a per-job FIFO.
- [x] Share worker slots on Windows through per-job named semaphores.

## Implementing-agent detail

### Admission

- Default to one cooperative slot per available logical CPU and a separate active-job cap of that same size. The system
  administrator owns the machine limits. Caller settings such as `execution.max_jobs` and inherited CI allocations can
  lower an invocation's limits within the service's budget.
- Sample recent host CPU utilization and use CPU contention signals where the OS provides them. Allow a settling
  interval after launch and look for sustained recovery before resuming admission after saturation. Brief
  oversubscription is acceptable. Without a contention signal, use slot, job and memory limits.
- Let the system administrator configure a minimum amount of available memory. Defer launches below that reserve or
  under OS-reported memory pressure. With memory observations unavailable, admit one expensive command at a time across
  the machine.
- Keep scheduling and lease accounting in the shared TypeScript core. Authenticate callers through the local API and
  keep execution, cancellation, and detailed job state scoped to the owning account. Preserve dependency ordering and
  setup ownership. Report the reason for delays and separate time waiting for admission from command runtime.
- If the coordinator is lost mid-run, stop further admission and drain or cancel already-owned work. A normal standalone
  invocation uses the existing local scheduler.

### Worker cooperation

- Use the GNU jobserver FIFO for compatible Linux and macOS tools. Assign each worker's FIFO before the service admits
  the command.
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

## Verification

- Run independent checks from different projects and OS accounts. Verify a common hard cap, project rotation, and
  isolated execution and cancellation. Exercise an invocation requesting a lower limit.
- Use controlled clocks and activity samples to cover full worker capacity, CPU saturation and contention, the
  configured memory reserve, OS-reported memory pressure, and missing observations. Verify that running jobs continue
  and waiting jobs start after recovery.
- Verify with pinned tools that independent builds share the worker budget, including across accounts wherever native
  sharing is enabled. Exercise cancellation, abrupt termination, and recovery without duplicated or stranded slots.
- On macOS, verify that GNU Make and its subprocesses borrow and return slots through their FIFO.
- On Windows, verify concurrent native builds share the worker budget across user sessions and recover capacity after
  service restart. Exercise command admission for a tool without semaphore support.
- Verify standalone invocation, coordinator loss mid-run, and service restart. Exercise representative builds on small
  and large hosts to choose and document default admission tuning and the memory reserve. Keep timing estimates out of
  test assertions.

## Implementation account

The installed service admits native checks individually and managed environments as a session. Admission rotates among
projects and uses one shared job limit, CPU and memory observations, and the caller's execution limits. Checks run under
the requesting account. Linux and macOS use protected local sockets. Windows uses the authenticated SCM channel and
Windows Job Objects. A lease remains assigned until interrupted processes exit. When the service is unavailable, checks
use the local scheduler. Structural validation and cleanup need no worker slots.

On Linux and macOS, compatible GNU Make, Ninja, CMake with Ninja, and Cargo builds borrow slots through job-owned FIFOs.
On Windows, Ninja and CMake with Ninja use per-job named semaphores that only the requesting account and service can
open. Both mechanisms use the same service pool. Each cooperative command retains its implicit slot, and the service
reclaims borrowed slots after the job and its subprocesses exit. It makes idle capacity available to waiting projects
and pauses admission when token accounting needs recovery. Commands with explicit parallel settings or inherited
jobservers keep those settings.
