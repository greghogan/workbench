# Checks, coverage, and human review

[Workbench overview](../README.md). Commands assume your project root; `workbench` denotes the executable in your pinned
distribution.

## Consumer check helpers

Checks that share a checkout serialize access to their outputs. If a check is already running, Workbench shows the
owner, the wait limit and a UTC deadline. Press Ctrl-C to cancel the wait. A timeout leaves the running check alone.
Set `workbench config set execution.gate_wait_seconds 3600 --scope global` to wait an hour instead of the default
30 minutes. The limit applies to admission, not to the runtime of an admitted check.

Use the configured command when it already performs the work. Custom runners can import these modules from
`WORKBENCH_DISTRIBUTION_ROOT` in the pinned Workbench installation.

- `scripts/cpu-budget.mjs` exports `cpuBudget()` for the worker limit available to this command.
- `scripts/check-helpers.mjs` exports `emitCheckDetail` for structured results, `ciCoverageOutput` for the report
  location, and `withEngineeringRun` and `processFailure` for managed subprocesses.
- [The Java runner](java-dependencies.md#consumer-runner-interface) handles Maven staging and evidence.

Application internals under `app/src/` can move between releases.

## Change gates

`workbench check` runs the commit gate, then attempts fresh online checks. `make check` does the same. If the
connectivity probe cannot reach its endpoint, the command reports that online checks were skipped; offline success
remains useful, but is not an online verification result. The default probe is an HTTP HEAD request to
`https://api.osv.dev/`, with a five-second timeout. Use `--connectivity-url URL` to select an endpoint suitable for your
project. DNS, routing, and connection timeouts permit a reported skip. Certificate errors and other unexpected errors
fail. Any HTTP response establishes connectivity; online checks then run and their failures remain failures, including
advisories, authentication errors, unavailable services, or a connection lost during execution.

Use `workbench pre-commit` or `make pre-commit` for the commit-stage gate alone. Use `workbench pre-push` or
`make pre-push` for required online checks without repeating offline tests. Pre-push never skips for lack of
connectivity. Both gates validate project records. Online results always run fresh and include required setup.
Pre-push also verifies published CI images.

Run `workbench prepare` to acquire locked dependencies. Use `--staged` to select the Git index when the next commit has
different inputs from the working tree. Preparation runs on a private checkout of the selected Git snapshot.
Use the same project, path, environment, and toolchain selectors for preparation and checks.
Repeat `--path` to select multiple registered roots. Each explicit path is validated. To prepare another root used by
a focused check, select both roots during preparation and then select the check's root.

```sh
workbench prepare --path services/platform --path apps/demo
workbench check --path services/platform
```

### Preparing verified test fixtures

A project can add an acquisition command alongside a language suite in `workbench/automation.toml`. For example, a
Java service can download test executables before Maven runs its offline checks. Declare the acquisition script,
all its helpers and the fixture pins as inputs so that preparation sees them and changes invalidate the CI cache key.

```toml
[input_groups.source-test-tools]
paths = ["services/source/scripts", "services/source/tools", "services/source/fixtures.lock"]

[[check]]
name = "Prepare source test tools"
path = "services/source"
role = "acquire"
environment = "native"
requires_setup = false
command = ["node", "scripts/check.mjs", "acquire"]
input_groups = ["source-test-tools"]
stages = []
```

Run `workbench prepare --path services/source` before the offline checks. Use `--staged` when preparing the index.
The acquisition role runs during preparation even with an empty stage list. It needs its own runtime available and
can run before the language's setup.

For native checks with external build storage, add `services/source/fixtures.lock` to the input group above to opt
into atomic preparation. Include every tool version, platform and verified digest. The project owns the file format.
Workbench selects a directory under `WORKBENCH_FIXTURES_DIR` by the SHA-256 of its bytes. Supply all fixtures for that
root in one acquisition command. During preparation this variable points to a private staging directory. Only a
successful command with unchanged inputs can publish the set. An offline check sees the matching generation or gets a
preparation diagnostic. Without the lock, the existing fixture directory remains project-managed.

Use the same `WORKBENCH_FIXTURES_DIR` variable to write fixtures during acquisition and read them during checks.
`WORKBENCH_DEPENDENCIES_DIR` can differ between the preparation snapshot and the checkout running offline checks.

For example, use a JSON object keyed by tool name, with a pinned SHA-256 and download URL per entry. Declare the
helper and lock as inputs of both checks. This example assumes the project's normal signature policy also runs before
publication and use when required.

```js
import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

const role = process.argv[2];
const directory = process.env.WORKBENCH_FIXTURES_DIR;
if (!directory) throw new Error("Run this script through Workbench with external build storage");
const pins = JSON.parse(await readFile("fixtures.lock", "utf8"));
const properties = {};
for (const [name, pin] of Object.entries(pins)) {
  if (!/^[a-z][a-z0-9-]*$/.test(name)) throw new Error("Invalid fixture name");
  const path = join(directory, name);
  let bytes;
  if (role === "acquire") {
    const response = await fetch(pin.url, { signal: AbortSignal.timeout(60000), redirect: "error" });
    if (!response.ok) throw new Error(name + ": HTTP " + response.status);
    bytes = Buffer.from(await response.arrayBuffer());
  } else {
    bytes = await readFile(path);
  }
  if (createHash("sha256").update(bytes).digest("hex") !== pin.sha256) throw new Error(name + ": digest mismatch");
  if (role === "acquire") await writeFile(path, bytes, { flag: "wx", mode: 0o700 });
  properties[name] = path;
}
if (role !== "acquire") await runJavaCheckCommand({ distribution, role, properties });
```

Run `workbench prepare --path services/source` with an empty cache, then run the offline integration check. Change one
digest and interrupt the next acquisition. The new offline run must ask for preparation. Restoring the prior lock reuses
the last complete set. Keep generated data under `WORKBENCH_BUILD_DIR`.
`WORKBENCH_DEPENDENCIES_DIR` follows the temporary checkout and can be empty in the next check.

Linux runs ordinary checks and builds with external networking blocked. A private network namespace preserves
loopback for tests that start their own servers. Linux containers that already have only loopback use that network.
The combined gate runs live checks separately. macOS permits networking because App Sandbox's TCP permissions also
cover loopback. Windows runs with its regular network access and whole-project inputs.

`workbench check --list` displays separate **Pre-commit checks** and **Online pre-push checks** sections without
probing the network. Its `--json` output contains `preCommit` and `prePush` plans. `pre-commit --list` and
`pre-push --list` inspect individual gates. Explicit `check --stage STAGE` or
`check --role ROLE` runs only that selection. Repeat `--role` to select a union of roles, and repeat `--exclude-role` to
omit roles. For example, `workbench check --role lint --role type` runs those roles in configured order with required
setup once per session. Exclusions alone retain the commit-stage defaults; use `--stage ci` for CI selection. Unknown
roles, overlapping includes/excludes, and exclusion of required setup fail before execution. Select `clean` or
`distclean` alone. These flags apply to `check`; commit and push gates retain their complete configured requirements.
Use `--path` or `--project` to focus any gate, and `--verbose` to stream full logs. The matching Make targets support
the same root and project selectors.

Add `--extended` to run the extended checks configured for the selected roots and platform. Combine it with
`--list` to preview the selection. Declare an extended check with `extended = true` in project automation or in
a language suite. It stays outside the ordinary gates unless you also assign regular `stages`. The check's
`[check.ci]` or `[command.ci]` table restricts the platforms and environments where it can run in the extended
suite. Online extended checks follow the combined gate's connectivity probe. Extended runs that select these checks
execute fresh, since an installed service or external guest image can change independently of project source.

Workbench's extended suite includes Miri, mutation and generated-input checks, reproducibility, managed-store
preparation, and [installed service checks](installations.md#extended-service-checks).

The installed system service coordinates check launches across projects and accounts on Linux, macOS, and Windows.
It admits native checks individually and treats an isolated environment as one session. Each command runs as the calling
OS account. The service rotates among projects and delays new launches when available slots, CPU contention, or memory
require it. Without a running system service, checks report standalone scheduling and use the local allocation.

The service administrator can set `[daemon]` preferences `job_limit`, `worker_slots`, and `memory_reserve_bytes`.
The first two default to the available logical CPU count. The memory reserve defaults to 5% of host RAM, capped at
1 GiB. Project and invocation settings can still limit local concurrency. Starting the service is explicit.

On Linux and macOS, compatible GNU Make, Ninja, CMake with Ninja, and Cargo commands share worker slots through the
GNU jobserver FIFO protocol. On Windows, native Ninja and CMake with Ninja use named semaphores. Each command receives
its implicit slot and can borrow available slots up to its local worker limit. Explicit parallel arguments and an
inherited jobserver keep their own scheduling. Isolated build environments and other commands use command-level
admission.

On Linux and macOS, the launcher acquires its permit before entering the sandbox. A compatible scoped check can
borrow worker slots through its own FIFO. The service endpoint and other jobs' pipes stay outside the scope.

Set `parallel = true` on independent offline `docs`, `format`, `license`, `lint`, `test`, or `type` checks that do not modify
shared inputs or outputs. Adjacent opted-in checks within a native session may run together while other roots are
active. Concurrent checks share the local job budget and respect CPU and memory limits. Each completion can admit the
next opted-in check. Setup and other non-parallel checks wait for the active checks to finish. Verbose runs execute
each session's commands in sequence.
Tests and their coverage variants require a private scoped workspace to overlap with other checks. Concurrent commands
each honor the configured or inherited worker limit.

Setup installs Git's `pre-commit`, `pre-push`, `commit-msg`, and `post-commit` hooks. Commit checks use the staged tree;
push checks use each distinct outgoing tip tree from Git's ref updates. Deletions require no online checks. Annotated
tags are checked at their commit; tags pointing to non-commit objects have no project gate. Push checks leave the
working tree and index untouched and never prompt for human record approval. The command `workbench pre-push` itself
checks the selected project tree; it neither pushes commits nor installs hooks.

In a consuming project, `workbench commit` finishes review bookkeeping in the same CLI that started the commit.
Direct Git commits use the Workbench launcher on `PATH`. If Git saved the commit and bookkeeping failed, verify
that `git rev-parse HEAD` matches the saved commit and run `workbench review finish-commit` with the project pin.
Keep the saved commit while you recover its review evidence.

`workbench secrets [path]` scans regular text files for recognized credentials. It includes tracked files in generated
and dependency directories such as `dist`, `coverage`, and `vendor`. Untracked files in those directories are skipped.
In a working checkout it reads current file contents. The commit hook scans the staged snapshot.

Linux commit checks can mount declared inputs from the private staged checkout when Bubblewrap supports the required
mounts. Setup writes to a disposable overlay, and scoped commands receive private output directories. Scoped checks
verify and copy generated inputs that differ from the read-only checkout. Hosts without the required mounts use a
verified private view. The commit gate also uses that view when the machine jobserver is available, so the gate can
verify the socket's host ownership and coordinate its checks. Edit notifications are not used to certify a reusable result.

Declare network-dependent commands with `online = true` in project checks or language automation. They default to the
`pre-push` and `ci` stages. `workbench pre-push` selects the `pre-push` stage and reports when it has no checks.

`workbench validate` checks the registry, record schemas and relationships, canonical record formatting, generated-file
freshness, documentation links, and source coverage. It does not rewrite files. Formatting and semantic checks are
separate: an incomplete draft can be formatted even when it is not ready to pass validation.

```sh
workbench format workbench/decisions/ADR-00.md     # Print formatted Markdown
workbench format workbench/citations/CIT-00.json --write
workbench format --all --write                     # Format registered records
workbench format --all --project api --check       # Check one scope without writing
workbench sync                                    # Refresh derived files after edits
```

Explicit paths accept Markdown, JSON, or YAML. `--all` requires `--write` or `--check` and covers records and their
citation acquisition metadata in registered scopes; it excludes retained upstream metadata, dependency records,
charters, generated files, and ordinary documentation. Batch formatting parses all selected files before writing, so
syntax errors leave the batch unchanged. Individual writes are atomic.

The formatter is bundled with Workbench and uses its pinned Markdown/JSON/YAML plugins. It normalizes layout and reflows
prose toward `[markdown].wrap_width` in `workbench/config.toml` (120 by default). The width is a target, not a hard
maximum for URLs, tables, or code. YAML values, sequence order, comments, and deliberate Markdown hard breaks are
preserved. Embedded code formatting is disabled so record evidence is not reformatted as source code. Canonical
formatting means that another pass produces identical output. CLI and browser review automatically format protected
records before presenting them; a separate formatting command is optional.

`workbench sync` refreshes maps, agent context, record sequences, release indexes, and skill discovery. Generated files
are verified against their renderers, which preserve embedded human-written charters.

`workbench/config.toml` contains project choices: environment and CI selection, formatting, compatibility, commit style,
citation storage, and distribution license policy. `workbench/automation.toml` contains agent-maintained commands, check
ordering, and documentation wiring. `workbench/projects.toml` registers document scopes and language roots. Unknown keys
are rejected; custom metadata belongs under `extensions`. Automation settings may be kept inline in small projects, but
the same section cannot be defined in both files.

Workbench configuration updates, development selection, collection reconciliation, and record allocation preserve TOML
comments and formatting outside the changed values. Removing a setting retains its comments as separate lines; replacing
a commented container keeps its comments beside the declaration.

Language references use compact suites in automation configuration:

```toml
[[check_suite]]
language = "rust"
path = "examples/languages/rust"
```

A suite uses the selected language's commands from the pinned Workbench distribution. `workbench check --list` displays
the expanded plan. Use explicit checks when a project needs different commands; do not select both forms for the same
suite. Names describe operations and do not determine execution order. The examples are independent language roots
sharing Workbench's charter and decisions; separate document scopes are needed only for distinct intent or records.

Automation configuration binds portable roles such as `format`, `lint`, `test`, and `docs` to project-owned commands:

```toml
[[check]]
name = "web tests"
role = "test"
project = "web"
command = ["{packageManager}", "run", "test"]
stages = ["commit", "ci"]

[check.coverage]
command = ["{packageManager}", "run", "coverage"]
stages = ["commit", "ci"]
environments = ["native"]

[check.coverage.ci]
operating_systems = ["linux"]
architectures = ["x64"]
toolchain = false
```

A command's optional `ci` table can restrict `operating_systems`, `architectures`, and `environments`, using the same
target names as CI coverage. Omitted lists select every supported target; lists must not be empty. These filters apply
to `ci` and `pre-push`. Explicit manual role selection remains available for testing other targets.

Omitted `stages` selects `commit` and `ci` for ordinary checks and `ci` and `pre-push` for online checks. An online
check can use `stages = ["pre-push"]` when a dedicated hosted workflow already provides the same coverage. Use
`stages = ["ci"]` for CI-only coverage and `stages = []` for a manual-only operation. To retain both gates when
updating an online check that explicitly used `stages = ["ci"]` on an older Workbench, select both stages.

Checks require their root's setup by default. Setup with no stage declaration is available to all three stages.
A command that can run without dependency installation may
declare `requires_setup = false`; built-in lockfile advisory checks do so. A group still runs setup first when any
selected check requires it. This does not bypass environment selection or tool requirements, and online checks remain
fresh. Explicitly selecting the setup role still executes it.

The bundled Elixir, Haskell, Nim, OCaml, and Racket commands declare `prepared_inputs` when they consume their setup's
package tree. Workbench verifies the tree and mounts it read-only for scoped checks that declare it. A check that skips
setup cannot request a prepared tree.

Roots normally wait for their ancestors to finish. A project can explicitly allow an independent root to start after
another root's setup, or order sibling roots by completion:

```toml
[[check_order]]
root = "examples/languages/typescript"
after = "."
phase = "setup" # "complete" waits for all selected checks in the predecessor root.
```

Both paths must name configured check roots. Each rule changes only the named pair; other ancestor barriers and the
ordering of environments within one root remain in effect. Unknown roots, duplicate pairs, self-dependencies, and cycles
fail before execution. Keep rules alongside checks in `workbench/automation.toml`, or inline in the project config.

Ordering applies when both roots are selected. Focusing `--path`, a project, or a CI target does not add other roots to
the selection. Each root retains its own setup and one shared session for setup and dependent checks. Setup overlap
applies to automatic stage gates; explicit role operations, different environments, or predecessors without selected
setup wait for full completion. Declare overlap only when the roots can safely share the checkout after setup. Commands
that rewrite shared source files still need completion ordering.

A test check's optional `coverage` table supplies an alternative command for the same suite. On matching stages,
operating systems, architectures, and environments, it replaces the ordinary command. Its defaults are commit and CI,
all supported operating systems and architectures, and native tools. Development commands such as `make test`
explicitly select ordinary tests.
A coverage command can write its output to `WORKBENCH_COVERAGE_DIR`, the directory Workbench creates for that
check. Set `coverage.report` to `coverage-summary.json`, `report.json`, or `profile.out` when the check must produce
that report. A legacy command can still write under `coverage/`. Workbench only reads files it created or updated
during that check. Earlier reports cannot satisfy a later check.

`coverage.stages = []` permits only explicit coverage runs. Coverage enforces the same behavioral tests plus the
existing floors, without a suite timing cap.

An optional `coverage.ci` table narrows CI independently of local commit gates. Its `operating_systems`,
`architectures`, and `environments` inherit the common coverage selections when omitted. Use `x64` and `arm64` to
select architectures. Set `toolchain = false` for the default toolchain or name a profile. Omission allows all
profiles. The reference definitions use coverage for native commit gates and the default Linux x64 CI target for each
root; other CI targets run ordinary tests. Configured CI coverage must match at least one matrix target. Narrowing
required stages or targets requires human review.

Coverage remains limited by each adapter's supported platforms. The PHP reference uses native coverage on Linux; its
macOS and Windows commit gates retain ordinary tests.

`workbench check --list --stage ci` displays the selected plan; add `--role`, `--project`, `--path`, or `--environment`
to inspect a narrower selection. Explicit `workbench check --role coverage` runs coverage regardless of its automatic
schedule. Other explicit roles work likewise; supplying `--stage` additionally restricts selection. Unknown stages and
unintended empty gates fail. `{workbench}/...` in command arguments resolves relative to the selected root, including
inside disposable environments; it locates shared scripts without repeating relative paths.

`[checks].environment` in `workbench/config.toml` supplies the shared default, normally `native`. Each `[[check]]` may
set its own default. For this checkout's local builds and tests, create `workbench/local.toml`:

```toml
[checks]
environment = "nix" # native, nix, guix, or devcontainer
```

Setup and updates maintain `workbench/.gitignore` so this preference stays local. Change the value to switch tools;
remove the file to return to shared defaults. This file accepts `[checks].environment` and `[storage].external`/`root`.
Environment selection precedence is: explicit `--environment`, active Workbench shell, local override, individual check
default, shared default. A local selection applies across check roots; Guix/Nix definitions belong to each root; Dev
Containers use the workspace descriptor. Missing definitions fail. `workbench check --list` shows the effective
selection.

Local preferences do not change CI matrices, project commands, or generated shared context and skill links. Git's
staged-tree gate uses the working checkout's local preference with the staged commands and environment definitions.
`workbench update` preserves ignored local preferences.

Use the same environment selection for an interactive shell or a single build command:

```sh
workbench shell --path examples/languages/rust
workbench shell --path examples/languages/rust -- cargo build --locked
workbench check --path examples/languages/rust
workbench check --path examples/languages/rust --environment native
```

The shell works in the checkout and exposes `workbench`. Inside Guix/Nix shells, checks require the same root and
environment; exit before switching. A Dev Container shell supports every registered root in its workspace, selecting
each root's native pins. Interactive sessions select PowerShell 7 (`pwsh`) on Windows. On Unix they use `SHELL`,
defaulting to zsh on macOS and Bash elsewhere. Selection occurs inside the chosen environment, so a Linux container uses
its own shell. Supported Unix shells include Bash, zsh, fish, sh, dash, ksh, csh, tcsh, and PowerShell. Personal startup
files are disabled to retain the selected tools. Node initializes the session and exposes the selected Workbench
distribution to nested shells without exported Bash functions. Commands supplied after `--` retain their literal
arguments. Closing an interactive session returns the shell's exit status without a failure diagnostic; nonzero
command-mode exits still report failure.
In command mode, stdout belongs to the selected command. Pass one-off Maven selectors as literal arguments, such as
`workbench shell --path services/platform -- mvn -Dtest=GatewayTest test`. Native shells use the same caller environment
allowlist as checks. Use `checks.pass_environment` for variables intentionally inherited from the caller.

The reference automation still uses POSIX utilities and requires Bash and Node; automatic interactive-shell selection
does not remove these tool dependencies. The supplied references also include Git. Direct language commands outside
Workbench use the current shell's tools. Opening a Workbench shell never changes the parent shell or `.envrc`.

### Agent command execution

Agent commands can use tools directly when their environment is already correct. An agent launched from a configured
shell may inherit its exports, but changing directories in a noninteractive subprocess does not trigger direnv's prompt
hook, even when the hook is installed and approved.

Run configured gates through `workbench check`. For other commands, `workbench shell --path ROOT -- COMMAND ...` selects
the root's environment, tools, and storage. It is a convenience when that environment is not already established; direct
commands remain valid with the correct environment. Reading and editing files needs no environment wrapper.

For an already configured and approved direnv hook, `direnv exec ROOT COMMAND ...` explicitly loads its exports without
an interactive prompt. The generated hook exports storage paths only; tool selection still applies. Direnv activation
alone does not establish that a native command is using the selected Nix/Guix tools.

Guix uses `manifest.scm` in each check root. Its `channels.scm` completely replaces the project-root default when
present; otherwise Guix uses the project-root pin. Both Nix modes need `flake.nix` and `flake.lock`: `nix` uses the host
CLI, while `nix-docker` uses Docker and the pinned `checks.nix_docker_image`. Setting `checks.environment` or `ci.environments` to use `nix-docker` with
`workbench config set` also writes the image digest if the project has none. A native project needs no image pin.
`nix-docker` is an explicit check/CI mode,
rather than an interactive development selection. Docker checks use an ephemeral project copy; checks with the same root
and environment share one session, preserving setup results. Copies omit dependency and build caches. The `nix-docker`
check runner uses its own Docker volume keyed by the bootstrap image digest. It opens a temporary Nix development
shell. Garbage collection inside that volume can reclaim check dependencies, which the next check must acquire again.
Each root's owned build cache is mounted separately, with host ownership restored after execution. Temporary Git
snapshot checks discard their build caches on completion. Each root's
`coverage/` reports are exported back to the checkout, including on check failure. Explicit build, release, and
formatting runs therefore require native, Guix, direct Nix, or a Dev Container. Environment pin updates remain
human-initiated.

Host checks verify exact versions from `.node-version`, `rust-toolchain.toml`, `.python-version`, `.go-version`,
`.llvm-version`, and `.tool-versions` when present in the check root. Each `.tool-versions` line names a standalone tool
and its exact version; checks inspect its `--version` output. A mismatch fails before the command runs. The
`{packageManager}` command prefix reads the exact package-manager selection from `package.json`, so check definitions do
not repeat its version. Workbench bootstraps that manager with `npm ci` using the committed manifest and lockfile in
`scripts/package-manager/`. npm verifies the recorded package integrity hashes and runs `npm audit signatures` before
activation; bootstrap lifecycle scripts are disabled. An offline version probe must also pass before activation. The
installation lives under `package-managers/` in Workbench's platform cache. pnpm's wrapper cannot download a fallback
native binary. A different package-manager selection requires a matching bootstrap lock; a complete project-owned
`workbench/package-manager/` directory in the language root replaces the shared bootstrap definition. Generate its lock
with `npm install --package-lock-only --ignore-scripts --no-audit --no-fund` in that directory and review the hashes.

Guix and Nix use their own pinned toolchains as explicit compatibility targets. They may differ from host pins; all
environments share language dependency lockfiles. Checks report actual tool versions inside the selected environment.
Python checks explicitly use its selected interpreter and disable automatic interpreter downloads. Versions supplied by
one environment are not silently replaced with another environment's tools.

Setup detects languages and reports recommended roles, but does not guess an existing project's commands. Add
`[[check]]` entries before treating setup as complete. A project that needs only structural validation explicitly sets
`allow_empty = true` under `[checks]`; otherwise a full run with no configured commands fails.

A command may invoke plain language tools, an xtask, or another project runner. Workbench orchestrates the command but
does not reproduce its implementation. `workbench check --list` shows configured roles and language recommendations;
`workbench pre-commit` validates Workbench structure and runs the commit stage. CI uses `check --stage ci`.
`workbench check --role ROLE` runs that role with its root's setup; use it for focused checks, not a complete gate.
Setup precedes dependent commands once per root and environment session; automatic gates reject setup excluded by their
stage. `--project ID` selects a registered scope and its descendant roots; it cannot be combined with `--path`.
`workbench check --path PATH` selects a registered language root; add `--environment native|guix|nix|nix-docker` to
override the local selection. Without `--path`, an explicit environment applies to every configured check root.

The Git adapter materializes the complete staged index as a temporary tree, including unchanged tracked files and
excluding unstaged edits and untracked files. Workbench verifies that preparation and checks preserve the tracked
snapshot before retaining success evidence. Every commit requires successful complete commit-stage evidence for this
tree using its staged launcher. Matching local gate evidence can be reused as described below. Filenames do not select
which checks are required. Source, dependency, toolchain, and executable configuration changes invalidate code evidence.
Record changes receive fresh validation without invalidating unrelated code evidence. Tools may also use their own
incremental caches. The hook materializes the proposed tree and invokes its source launcher when developing Workbench,
or the installed `workbench` command in consumers. Editable collection records travel as tracked files. Running the gates
requires no upstream collection checkout or download.

Before the first commit, stage the project configuration and the files needed by its configured checks. A working
checkout's untracked `workbench/config.toml` and `workbench/projects.toml` do not configure its staged tree; an ADR-only
initial commit cannot pass this gate.

Compatibility inspection with `--staged` reads immutable Git contents from registered scopes and declared adopted
collections. Changes to those policies or their applicability require another compatibility review; unrelated code
staging does not. Exported collections and test fixtures are not active project policy.

Compatibility acknowledgments are retained by policy digest. Reviewing a different working or staged policy version
preserves earlier acknowledgments; a policy version without its own acknowledgment still requires review.

If Node coverage collection encounters an invalid report, it fails and saves bounded metadata in
`coverage/collection-error.json` before removing scratch files. Diagnostics identify the report, byte count, and process
and thread IDs when available; they do not retain source contents.

Concise output shows coverage for the selected check root. The full logs include fixture reports. When checks fail
together, Workbench lists each available check log and shows an excerpt from the first failure with a log. Use
`--verbose` to stream complete output. Staged coverage compares against the owning checkout's committed baseline.
When a check produces a fresh supported line-level coverage report, Workbench retains it with the run logs, even if
the check fails. The check's JSON result lists the report paths in `coverageReports`.

### Native tool environments

Native checks run with an explicitly constructed environment. Workbench supplies selected tool paths, build and package
storage, and CPU allocations. Language definitions in `languages/LANGUAGE/config.toml` declare accepted caller variables
with `pass_environment`; complete local language replacements own that list too. Each root receives only its registered
languages' settings. Agent/session identifiers and terminal settings are not passed to tools.

Built-in definitions retain SDK and package-manager locations, authentication, certificates, and network settings.
Ambient compiler selections, compiler/linker flags, header/library search paths, runtime options, and test options are
not inherited. For example, shell `CC`, `CXX`, `C_INCLUDE_PATH`, `LIBRARY_PATH`, `NODE_OPTIONS`, and `GOFLAGS` do not
change native checks. Put stable build choices in project configuration or check commands; explicitly forward caller
overrides only when they are intentional inputs. The resulting effective environment controls both execution and cache
identity.

Native tools inherit `LANG` for locale selection. `LC_*` and `LANGUAGE` overrides require explicit forwarding; agent
locale overrides therefore do not change checks run with the same `LANG` in a terminal. Projects testing other locales
can declare those caller inputs or select locales within their tests.

Project-specific inputs can be forwarded explicitly:

```toml
[checks]
pass_environment = [ "APPLICATION_MODE", "SERVICE_ENDPOINT" ]
environment_files = [ "${HOME}/.config/company/build.toml" ]
```

Names are literal, without patterns. Forwarded values are inherited from the caller; an unset variable remains absent,
and an empty value remains empty. Workbench's selected toolchain and required storage settings remain authoritative.
`environment_files` paths are project-relative or absolute and may reference `${NAME}` from the tool environment. Their
contents, including whether a file is absent, become cache inputs. File contents and environment values are never
printed in cache diagnostics.

The default tool search path uses selected SDKs and resolved host utility locations. Unrelated caller `PATH` entries are
omitted. A project needing additional executable search paths can explicitly forward `PATH`; the resulting path then
contributes to cache identity. Prefer declaring tools or using explicit executable paths.

On Windows, checks prefer the selected Git installation's native tools and MSYS utilities. Git null-configuration paths
have the same identity in direct commands and hooks, preserving cached evidence across MSYS path conversion. Git's
launchers prepend their runtime paths for hooks; selecting them for ordinary checks too avoids switching between Git and
a separate MSYS installation when committing. Go roots additionally retain the host GCC needed by race-detector checks.

Common selected Git, npm, uv, Cargo, Maven, Ruby, certificate, and PHP configuration files are fingerprinted. Declare
additional configuration and indirectly referenced files with `environment_files`. This does not isolate filesystem or
network access; use fresh checks when relevant external inputs cannot be identified. Nix and Guix retain their managed
environments and currently run fresh.

### Reusing successful checks

`workbench pre-commit` and the commit phase of `workbench check` save successful native gates in the selected user cache
storage. Repeated working-directory runs and the commit hook reuse that evidence when their code inputs, selected
checks, tools, and environment match. Security checks, together with their required setup, run fresh on a cache hit.
Reuse reports cached and refreshed check counts and the original verification time. Use `workbench check --no-cache` to
run fresh and replace the saved evidence. Cache misses report changed input categories and, when available, changed
environment variable names from the prior result, without their values; `--verbose` also reports lookup time and the
result location. CI and explicit role operations always run fresh.

The gate report measures total elapsed time through result validation in `durationMs`. The interval from the first
fresh check starting to the last one finishing is `checksElapsedMs` (zero for complete reuse). Overlapping checks
share that interval. Each fresh run’s `completionChain` traces the group indices that released the last group to finish.
Phase timings help separate preparation and validation from execution.

Every executed gate retains detailed results and logs. `--report PATH` exports machine-readable results without forcing
fresh execution or preventing successful evidence from being cached. Reused results retain their original timings and
include `reused.verified`; setup and security checks refreshed during the invocation appear as separate fresh runs.
Workbench reserves the output path in user state before execution. Choose an unused path for each concurrent export. Cached success
details follow cache retention independently of check logs. Use `--no-cache` when the report must describe fresh
execution.

Concurrent gates for the same checkout sharing the Workbench user cache wait for the active gate, including working-tree
checks and Git's staged snapshots. After waiting, each caller validates its selected tree and rereads the check plan and
inputs. Matching successful evidence can then be reused; changed inputs require fresh checks. Failed or canceled gates
supply no new success evidence. `--no-cache` also waits for ownership and then runs fresh. Different checkouts have
independent queues. A wait that exceeds 30 minutes fails with the lock location for inspection.

The source fingerprint covers the whole project by default. The source inventory includes tracked files and
non-ignored untracked files, with contents and executable modes. Project
records and sidecars, adopted collections, charters, record/source maps, generated `AGENTS.md`, and each registered
root's `coverage/coverage-summary.json` are excluded by default. Test-owned fixtures remain inputs, as do executable
files such as `workbench/config.toml`, `projects.toml`, `automation.toml`, and `quality.json`. Record/map validation,
required approvals, and policy compatibility remain independent of cached checks. Executable README examples retain
their evidence with unchanged code and documentation inputs; restoring their build products is unnecessary on a hit.

Declare record material deliberately used by a build or test under `[checks]`:

```toml
[checks]
inputs = [ "workbench/experiments/EXP-00/driver.py" ]
```

Entries are literal project-relative file or directory paths; directories include their descendants. Explicit inputs
also include otherwise ignored files. Missing inputs become part of the inventory when created. Symlinks are not
permitted in explicit input paths. Staged snapshots use their own files, never unstaged contents in the owning checkout.

Projects can opt in to a narrower cache key by declaring the complete inputs of their reusable checks and required
setup in `workbench/automation.toml`. A launcher suite can declare its directory and the shared license it reads.

```toml
[input_groups.shared]
paths = ["LICENSE"]

[input_groups.launcher]
paths = ["services/launcher"]
depends_on = ["shared"]

[[check_suite]]
language = "go"
path = "services/launcher"
input_groups = ["launcher"]
```

Paths are literal repository-relative names. A directory includes tracked and non-ignored untracked descendants,
including additions, removals, and renames. A named file or an entry in `checks.inputs` can include ignored material.
Use `input_groups` on an individual `[[check]]`, or set an override in `check_inputs` on a suite, keyed by the
check's name in its language automation. Groups may depend on other groups. Workbench includes project configuration
and `checks.inputs` in every scoped gate. Include any shared fixtures, scripts, and other files the commands read.
Use `outputs` for generated checkout-relative directories a check must write. Workbench gives each scoped run empty,
private copies of those directories and rejects overlap with captured files.

A check that needs another command's generated files can list its build checks by name with
`requires_build = ["Build application"]`. Declare each producer as a `build` check, with its source inputs and
output directories in `input_groups`. The named builds run ahead of their consumers in the same root and
environment. An isolated check receives a read-only view of the declared products. A matching retained build
supplies verified output when available. Missing or damaged output triggers a rebuild.

`workbench check --list` and `--json` show the effective scopes. Native gates with declared inputs can reuse successful
results independently for checks with different input scopes in the same root and environment. Commands still run in
their configured order. Put outputs needed by other checks in declared setup so fresh checks can recreate them when
their neighbors are reused. A fresh scoped check and its subprocesses see the declared source read-only. They have
private build and temporary directories, and coverage commands can write a separate report. When native isolation or
the declared inputs cannot be verified, Workbench uses whole-project inputs or runs fresh.

Scoped setup uses the prepared package stores for its selected toolchain. Checks using the standard Ruby runner mount
verified installed gems read-only and verify the bundle inside the scope. Other installation directories and writable
package-manager metadata stay private. Package stores that need writes get a private copy-on-write view or copy. Run
`workbench prepare` for the affected root when locked packages are missing.

Native `workbench prepare` uses the selected Git snapshot's declarations. When every selected setup and acquisition
command declares complete inputs, Workbench checks out those paths and the configuration and toolchain pins needed to run
them. It checks project and local policy compatibility against the selected snapshot separately. Otherwise it uses the
complete snapshot.

When checking Workbench itself, its generated helpers and launcher are refreshed before the gate captures its inputs.
The gate rebuilds those files using prepared dependencies and then verifies that the selected dependency graph remains
available to the checks.

Linux isolation requires Bubblewrap (`bwrap`) with working user namespaces. macOS uses a signed App Sandbox launcher.
On Windows, AppContainer honors existing access grants to app packages, so a file outside the declared scope can still
be readable. Windows uses whole-project verification with the runner's network access.

The execution report's `cache` field shows which checks ran fresh or reused results, the input scope, and any fallback.
Fresh security checks can read the whole project. A source change during those scans prevents reuse from satisfying the
current gate.

The key also covers committed coverage baseline contents, Workbench distribution, resolved command and tool executable
contents, tool version probes, host identity, effective tool environments and selected configuration files, storage
selection, and CPU/job allocation. Environment values contribute only to the hash; saved results do not contain them.
Input lookup reads source bytes rather than trusting modification times on network filesystems.

Failed or interrupted gates do not save success. Inputs are checked again after execution; code input edits made during
a gate prevent that run from being cached. Updating an excluded generated summary does not invalidate code evidence. The
message identifies changed input categories without exposing source contents or environment values. Damaged results
trigger fresh verification. Human record approval, local policy compatibility, and structural validation remain separate
from cached command evidence.

Managed environments, projects without a usable Git inventory, initialized submodules, and unsupported source links
currently run fresh. Use `--no-cache` when checks depend on additional external state. Reuse proves the earlier check
outcome; it does not restore deleted build products or reports. Explicit build/release roles still execute their work.

`workbench cache` includes saved check results and retained logs; `workbench cache prune` removes them along with owned
build products. Active runs are protected, and installed dependencies require `--dependencies`.

Commit-message modes, shared prefix restrictions, width settings, and Git hook enforcement are documented in the
[contributing guide](contributing.md#commit-messages).

The review gate protects charters, ADRs, completed experiments, hardware environments, and supporting files beside those
records. Changes to previously committed experimental conclusions remain protected. Experiment protocol approval is
required before execution. Humans approve current record contents with `workbench review`; staged contents must match
an acknowledged version. Ordinary implementation and configuration changes need no human record acknowledgment.
Configured agent change/task review and human task decisions remain separate requirements; see
[agent review evidence](records.md#agent-review-evidence). Human approval is still required before weakening quality
checks under ADR-B.

Advisory roles run in CI and can be requested with `workbench check --role advisory`. They query OSV using exact npm,
Cargo, uv, Go, RubyGems, Packagist, and Maven dependency identities. Network failures or incomplete responses fail the
check. Findings name the locked package and version, link to the advisory, and include its description, severity, and
fixed release boundaries when that metadata is available. Missing advisory details never suppress a finding. Findings
identify locked inputs, not proven exploitability; fix or review them without weakening the check. Distribution bundling
requires each included package's declared SPDX expression in `[licenses].allow` and retains its license notice. This
policy covers dependencies included in Workbench's distributed executable; it is not a license audit of system packages
or every development dependency.

### Worker limits and timings

Set `max_workers` in a check definition to supply a project default. To tune a checkout, use `workbench/local.toml`
and key the overrides by the exact names shown by `workbench check --list`.

```toml
[execution.check_workers]
"TypeScript tests" = 12
"TypeScript lint" = 4
```

Try a temporary limit with the named check and its prerequisites.

```sh
workbench check --check "TypeScript tests" --max-workers 16 --measure --report /tmp/coverage-16.json
```

A temporary limit takes precedence over the checkout override and the project default. Workbench caps it at the
available or inherited per-command budget and passes it to supported tools. This is a worker ceiling for one check.
Independent checks may still overlap, and cooperative tools use their jobserver grants. Direct Make and Ninja checks
receive the worker flag when running without Workbench jobserver grants. Set a single limit for commands that support
their own parallelism flag. The check plan shows the effective limit and whether it came from the project, checkout,
or invocation.

Use `--measure` for a fresh run with command timings and sampled peak process-tree RSS where supported. The JSON
report includes start and finish times and distinguishes the available CPU budget, the configured worker ceiling, and any worker count reported by the tool. Compare the full fresh gate after
saving a local change. A named trial leaves successful-gate maintenance to the full gate.

Successful ordinary gates record durations in the checkout’s check cache. Among ready work, workbench gives longer
measured dependency paths priority, accounting for successors that can start as soon as setup finishes. It preserves
serial barriers and configured order for ties and independent checks without timings.

## Daily commands

`languages/<id>/automation.toml` defines each language's reusable commands under `[[command]]`, including gate checks
and manual build, release, formatting, and cleanup operations. `[[check_suite]]` selects these definitions for a
registered language root; command roles and stages control when they run. `workbench validate` and `workbench ci
validate` warn when custom automation omits bundled roles for a root without a suite. For a root intentionally using
its own commands, set `checks = "custom"` on its `[[language_root]]` in `workbench/projects.toml`.

`manifest.scm` lists the development tools. Select it explicitly for local development; Workbench and `.envrc` do not
load Guix automatically. Optional [direnv integration](adoption.md#optional-direnv-integration) exports storage settings
for interactive use and loads ignored `.envrc.local` additions. This repository also adds `bin/` to `PATH`.

The optional static top-level Makefile delegates to Workbench configuration. `make` or `make build` builds all
configured roots; `make check` runs the commit gate followed by online checks when reachable; `make pre-commit` runs
only the commit gate; `make test` runs ordinary tests; `make coverage` runs instrumented tests and enforces floors.
`make release` prepares local release artifacts without tagging or publishing. `make fmt` writes formatting changes,
`make lint` runs lint checks, and `make help` lists targets. Release, formatting writes, and cleanup are manual-only
operations. Setup adds this Makefile only when one is absent; it preserves existing consumer files.

Workbench and its TypeScript, JavaScript, and React examples lint source, tests, scripts, launchers where present, and
ESLint/Vitest configuration. Strict typed presets are supplemented with correctness rules for comparisons, callbacks,
throws, and dead assignments. Unused lint suppressions fail. Focused tests are rejected by lint and by Vitest, including
local runs. Prettier owns layout; lint rule details remain in each project's standalone configuration.
Workbench's typed lint uses up to four workers, bounded by the assigned CPUs and available memory.
Workbench retains recent Vitest file timings in build storage to schedule longer tests earlier. A fresh test run
still executes every selected test.

Select a project and descendants with `make build/service` or `make build PROJECT=service`; the same patterns support
check, pre-commit, pre-push, test, coverage, release, fmt, lint, clean, and distclean. Select exactly one language root
with `make build ROOT=examples/languages/rust`. Adding projects or roots requires no Makefile edits.
`ENVIRONMENT=native|guix|nix|devcontainer` overrides the local environment. Multiple requested Make targets run
sequentially. The direct Workbench CLI remains available without Make; the reference-directory Makefiles are static
wrappers selecting their own root.

Inspect the same resolved plans with `workbench check --list`. The tables show each check's root, role, environment,
name, plan number, and definition source. `--all` adds excluded checks and their reasons. `--json` also includes commands.
Both imply `--list` and never execute checks. Selection flags match execution, including `--stage ci` and `--role test`.
A focused role includes its setup but skips structural validation. `make pre-commit` and `workbench pre-commit` run
complete commit gates. `make check` and `workbench check` additionally attempt online checks.

## Check output

Each running, passed, or failed check shows its number and the size of the run, such as `[4/27]`. Numbers follow plan
order and stay with their checks when execution overlaps. After partial cache reuse, the fresh checks are numbered as
their own run. The final line reports how many checks finished and whether the gate passed.

Independent check roots run concurrently up to the user's `execution.max_jobs`, bounded by the available CPU count. CPU
allowances do not reserve capacity for a group. Ancestor roots finish before descendants start unless an applicable
`check_order` rule permits setup overlap. Environments for the same root run in order.
Setup and dependent checks retain a shared shell and build lock. Use `workbench config set execution.max_jobs 1` for
serial execution; add `--scope local` for this checkout alone. Ordinary checks leave tool parallelism at its default. An
explicit `execution.cpus_per_job`, `WORKBENCH_CPUS`, or inherited CI budget caps supported tool workers, independently
of the active group limit. `--list` and `--json` show ordering and optional limits. These limits do not count every
internal thread in a command. See [CPU budgets and check concurrency](execution.md). Cleanup runs serially. Failure
stops new admission and lets active groups finish. Ctrl-C cancels active commands, stops subsequent steps and queued
groups, and waits for shutdown and cleanup before releasing locks, tool leases, and disposable checkouts. Cancelled
gates exit with status 130 and never save successful check evidence.

Canceling a waiting command leaves the active gate and other waiters running. Workers also stop their commands if their
coordinator disappears. A later gate can recover an abandoned lock only when its recorded local owner and all tracked
workers or command groups have exited. Foreign, damaged, incomplete, and otherwise uncertain ownership is preserved for
inspection; elapsed time alone never makes a lock safe to remove.

On Windows, managed commands require Windows 10 or Windows Server 2016 and newer, with built-in Windows PowerShell. Each
command enters an operating-system job before it can execute. Its descendants remain owned after the original command
exits; cancellation or loss of the controlling process terminates the job. Locks and scratch files are released only
after the supervisor confirms the entire job has emptied. Missing or invalid completion evidence preserves the owned
files for inspection rather than inferring safety from an exited process ID.

Interactive terminals retain completed tasks with their runtimes and redraw a bounded list of active tasks with
continuously updated elapsed times. A separate elapsed-time row below the active tasks tracks the overall runtime,
including cleanup. The final summary replaces the active display and reports the count and total runtime once.
Redirected output prints start and completion events without cursor controls. Failures name the check and display
bounded diagnostics with a link to its full log. Compact coverage percentages and changes against the committed baseline
accompany each completed coverage check; advisory slow-test warnings stay with their check. The final check count closes
the task display without a second set of coverage tables. Use `workbench check --verbose` for full streamed command
output, or `WORKBENCH_VERBOSE=1 git commit` for verbose pre-commit checks. Native command logs are retained in local
cache storage and reported with the run, including for disposable pre-commit checkouts.

Retained logs preserve complete output, with credential redaction. Closed logs use the configured compression after
verification; compression failure preserves the complete plain log and reports the failure. The parent run owns its
group output and child step logs together. Read either a reported path or its `.zst` or `.gz` form with:

```sh
workbench logs read /path/to/group-0.log
```

Retention removes whole completed runs, oldest first. Active, locked, damaged, and uncertain runs are preserved, as is
the newest completed run even if it exceeds the soft size budget. The budget measures stored bytes, including compressed
files. Age-off runs first, followed by size pruning; zero disables the corresponding policy. Defaults are 30 days and 1
GB per checkout/root namespace. Set user defaults or checkout overrides:

```sh
workbench config set logs.check_max_age_days 14 --scope global
workbench config set logs.check_max_bytes 2000000000 --scope local
workbench config set logs.compression auto --scope global
```

Older logs without a completion receipt remain available to explicit cache pruning. Automatic retention preserves them
because completion is uncertain. Compression uses Node's built-in codecs. `logs.compression=auto` prefers Zstd and uses
gzip when Zstd is unavailable; `zstd`, `gzip`, and `none` select an explicit format. Unavailable explicit codecs or
compression failures are reported and preserve the plain output. Reading detects each file's format independently of the
current preference. Exported local CI job logs are also compressed; their report directories remain explicitly retained
evidence. Diagnostic events and log locations use stderr, leaving structured command results on stdout.

Each executed run writes versioned `results.json` beside its logs, including completed checks, pending work, failures,
cancellation, durations, and structured coverage and slow-test details. `workbench check --report PATH` additionally
writes one JSON document covering both phases of a combined gate. It requires a new destination and preserves normal
cache reuse; add `--no-cache` to require fresh execution. An existing file is never replaced. `--json` continues to
describe the plan without execution and cannot be combined with `--report`.

The external document has `version: 1`, `kind: "workbench-check-report"`, start and finish timestamps, `success`, a
bounded `error` message on failure, timed `phases`, and a `runs` array. Phases include structural validation,
dependency preparation, input planning and revalidation, worker preparation, and cache maintenance when performed.
Structural validation includes the timings reported for its individual steps. Worker phases identify their root and environment. Each run has `version: 1`,
`kind: "workbench-check-run"`, an ID, start/finish timestamps, a
status, its retained `logs` directory when allocated, a bounded `error` message on failure, `checks`, `groups`, and
`logIssues`. Checks include their name, role, root, environment, status, start/finish timestamps, duration in
milliseconds when started, a source-specific `log` when retained, a structured error when known, and `details`. Groups
identify preparation failures even when no check starts, stdout/stderr log locations, and observed process termination.
For each admitted group, `admission` records its slot grant, dependency time, the last prerequisite and phase
that released it, time waiting once ready, and any limiting resource observed. The machine jobserver can then
queue a whole session or an individual command. The corresponding admission or check records `machineWaitMs`.
For a check, `commandMs` excludes that wait so machine contention does not inflate future runtime estimates.
Start with `lastFinishedGroup`
and follow the predecessor group indexes to trace the last completion. The cache section explains reuse.
Error records preserve bounded cause graphs and OS codes. Check statuses are `pending`, `running`, `passed`, `failed`,
`cancelled`, or `blocked`; completed failures explain blocked checks through `blockedReason`. Cancellation also marks
queued work cancelled, without implying it ran. Final run statuses are `passed`, `failed`, or `cancelled`. Nonempty
`logIssues` means expected diagnostic evidence could not be fully retained or finalized. Run completion and the
displayed total runtime include parent log finalization; `logFinalizationDurationMs` reports that work separately from
individual check durations. Detail records have `version: 1` and kinds `coverage`, `coverage-unavailable`, or `slow`;
coverage contains current and available baseline totals, and slow records contain scope, name, elapsed seconds, and
advisory threshold seconds. Reports retain up to 32 details per check and 16 KiB per record, count excess records in
`omittedDetails`, and report omissions visibly. Human-readable coverage tables and warning text are presentations of
these records, not report parsing interfaces. Full retained logs remain available for diagnosis.

## Review receipts and coverage evidence

Run `workbench review` in a terminal to inspect current protected records using Git's colored diff and configured pager,
then answer the approval prompt. Changed charters require a separate confirmation of human authorship. Declining or
interrupting the review records no new acknowledgment. `workbench review --plain` displays an uncolored diff without a
pager and uses a line-oriented approval prompt. `NO_COLOR=1` disables diff color independently. See
[terminal presentation](tooling.md#terminal-presentation) for saved preferences and environment selection. Changes to
files during review leave the presented version acknowledged and the additional edits pending. New and unstaged records
participate; review never stages files. Comparisons use the last acknowledged version since the last non-provisional
commit, with that commit as the fallback. Provisional commits do not acknowledge records or advance the review baseline.
Redirected input or output displays the diff without offering approval.

Project/local policy compatibility is reviewed separately. An agent may inspect both policy sets and acknowledge their
compatibility, referring conflicts to the human. Record approval does not acknowledge compatibility, and compatibility
review does not approve protected records. See the [collection guide](collections.md#local-context-and-compatibility).

The local receipt at `git rev-parse --git-path workbench/review.json` retains independent acknowledgments of exact file
contents and is separate for linked worktrees. Approving another file preserves unchanged acknowledgments; editing one
file invalidates that file’s acknowledgment. Supporting files need their own review. The
[local browser interface](web.md) uses the same gate and receipt. Ordinary code edits do not invalidate approvals.
Receipts are cooperative guards, not signatures or proof of authorship. Agents must not supply human approval.

`[[check]].warn_seconds` enables advisory elapsed-time reporting. It includes everything in that command, including
build/setup. Exceeding it never kills the command or changes a successful result. Interpret warnings using host
resources and build context. Coverage variants omit this advisory cap; floors remain enforced by each language's
configured tool.

Workbench's coverage runner and the Rust, C/C++, and Go check adapters read `workbench/quality.json` relative to their
language root. It owns coverage floors; C/C++ and Go also use its advisory `slow_test_seconds`. Python and the
TypeScript reference keep these settings in `pyproject.toml` and `vitest.config.mjs`; Rust's slow-test settings live in
`.config/nextest.toml`. Each value has one authoritative source.

The root coverage runner retains test outcomes, failure diagnostics, and timings in ignored `coverage/tests.json`.
The detailed unit and CLI coverage map lives in ignored `coverage/coverage-final.json`. As subprocesses write raw V8
reports, the runner validates each completed report, merges its ranges in memory, and removes the raw file. The runner
retries incomplete writes and fails coverage if Node reports a write error or a report is still invalid when the
suite finishes. Report collection and independent script conversion use bounded worker pools within CPU and available
memory budgets. Coverage builds retain one full source map per bundle in the runner. Node's reports carry a compact
bundle reference, including when a test copies the executable. Coverage reports use original source locations. Stack
traces from these CLI bundles use generated locations.

Ignored `coverage/timings.json` records raw bytes, worker time spent reading and merging reports, and elapsed time
draining reports after the suite. Use the total duration for the complete run because report processing overlaps test
execution and workers run concurrently. Git retains each root's `coverage/coverage-summary.json` with measured counts
by relative source path. Reporting calculates project totals and percentages from those counts. The root runner
replaces its baseline atomically after the coverage floors pass.

`make coverage` presents totals and per-file changes against the summary committed at `HEAD`, including covered/total
counts and percentage-point differences. Native CI coverage checks use the pull request base revision, or the previous
revision for a push, and append the comparison to the GitHub job summary. The checkout fetches history for these
comparisons. `WORKBENCH_COVERAGE_BASE` selects another baseline revision explicitly. A missing summary or unavailable
revision is reported as an unavailable comparison; it never implies zero coverage or a successful comparison. The first
run establishes a summary to review and commit. Floors are still enforced independently of the comparison. Other
configured coverage commands need a supported report format to participate; built-in references cover Vitest,
coverage.py, LLVM coverage, and Go profiles. Comparison data and detailed reports are excluded from runnable release
packaging.

### Workbench workflow coverage

The application gate reports line coverage for `app/src/` separately from the integration runners and tooling. The
application-source figure is advisory. The coverage floors still apply to the full measured suite.

Workbench CI retains line evidence for the application gate, Chromium browser scenarios, consumer integration, and
installed service and signed archive qualification. Managed store rehearsals also produce evidence when run with a CI
report destination. Each report records the source revision, target, workflow, collector, and a digest of each measured
source file. Local application coverage records the checkout revision and whether there were pending edits when
the run started, when Git is available. Compare the content inventory before attributing measurements to a
rewritten revision. Identical files alone cannot establish that the commands or dependencies were identical.
Browser and consumer source maps accompany the CI candidate and are checked against the executed bytes.
Workflow reports describe the measured processes and pages.
Installed programs whose environments deliberately drop instrumentation and browser pages outside the measured scenario
page can add behavioral evidence without adding line counts.

A separate advisory GitHub job combines the available measurements in the workflow-lines artifact. Its summary shows
application-gate and combined counts by subsystem. Each column uses the executable lines measured by its own collectors.
A line is exclusive to a workflow when no other workflow covers it on any target. The report also lists unavailable
collectors, configured language omissions and skipped cases with their prerequisites and passing targets. When
job metadata is available, a rerun without evidence leaves a gap for that job. Otherwise the summary uses the
latest uploaded results. With a common base it identifies uncovered changed lines and files without evidence.
A force push may leave the previous revision unavailable.

The application coverage directory includes `skipped-tests.json`. Run Linux namespace cases directly on a host with
Bubblewrap, macOS sandbox cases on macOS, and Windows process and service cases on Windows. Installed service
qualification uses the native platform jobs. A skipped case contributes no execution evidence.

Run the maintainer report tool from the checkout for the measured revision. Pass the downloaded line evidence files
explicitly. `--base` adds an advisory view of measured executable lines added or changed since the merge base.

```bash
node scripts/workflow-coverage.mjs merge --output coverage/workflow-lines.json \
  --base HEAD^ application-line-coverage.json consumer/line-coverage.json client-coverage.json
```

The result retains per-target executable and covered lines, their deduplicated union, and counts by source area. A
missing or unavailable workflow contributes no measurements. Keep language reports separate. Their coverage tools
define executable lines differently, and some platforms run ordinary tests without collecting coverage.

## Project-owned release verification

When a native CI target has a `release` role, both hosted and local CI invoke a separate `release-verify` role before
retaining its artifacts from `dist/`. Declare that check in the consuming project's automation; it should exercise
copied artifacts outside the checkout. A missing verifier fails the release phase. For example:

```toml
[[check]]
name = "Verify packaged application"
role = "release-verify"
path = "."
command = ["node", "scripts/verify-release.mjs"]
stages = []
```

The Workbench examples explicitly select their sample artifact verifier. That verifier is specific to the sample APIs;
consumers supply their own command. Read the artifacts from `WORKBENCH_DIST_DIR`. Workbench sets this to the extracted
package when available, otherwise to `WORKBENCH_RELEASE_OUTPUT` if set, then the normal distribution directory.
Artifact recipes independently declare their `build` and `verify` commands in the shared profile catalog. See the
[profile guide](profiles.md).

Failed checks print a copyable `workbench logs read PATH` command. The reader accepts the reported logical path even
after retention compresses it with Zstandard. The terminal shows the failed step once; full group logs and structured
results retain the remaining diagnostic context.

Native command operations resolve an immutable view of tool declarations and artifact metadata. Leases, build
identities, and child environments share that selection; executable and installation probes still run against the actual
filesystem. A later operation reads a new view. Development and release selections belong to the current operation and
propagate to its children without changing other operations' environments.
