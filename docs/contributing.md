# Develop Workbench

[Workbench overview](../README.md). Commands assume your project root; `workbench` denotes the executable in your pinned
distribution.

Workbench's implementation uses TypeScript and runs on Node.js, including cache maintenance. Other languages in examples
and disposable integration fixtures exercise consuming-project workflows; they do not introduce compiled Workbench
helpers or additional runtime requirements.

## Implementation layout

The [architecture guide](architecture.md) explains shared services, storage ownership, review flows, and execution
boundaries. The [curated source map](../workbench/source-map.md) routes implementation work to subsystem entry points.

`app/src/core/` owns shared services, grouped by records, collections, review, tasks, execution, storage, toolchains,
configuration, and distribution. `app/src/cli/` owns command registration and terminal interaction. `app/src/server/`
owns HTTP transport, browser views and assets, workspace snapshots, and workers. The CLI composes the interfaces; core
services remain independent of them, and server modules do not import CLI code. Linting checks these boundaries.

`app/test/` mirrors the core, CLI, and server groupings. Cross-component repository tooling and consuming-project
rehearsals live under `app/test/integration/`, with reusable fixtures under `app/test/fixtures/`. The executable entry
in `app/src/cli/main.ts` dispatches workers or loads `app/src/cli/program.ts`; command registration is not initialized
inside server workers. `app/src/core/distribution/bundle-artifacts.mts` maps stable runtime bundle names to their source
modules. Application modules do not import repository scripts; build tooling consumes shared contracts from core.

`languages/` defines reusable consuming-project tools and checks; `examples/` supplies runnable references. Repository
`scripts/` contains shared build, verification, packaging, and maintenance tooling. The root package configuration
continues to own one application build and test pipeline.

## Implementation review

Changeset review covers the pending changes and their interactions. Task review assesses the integrated outcome across
its commits against the approved intent, including the experience delivered through commands, pages, and records. Record
what was exercised and observed, with any unexamined scope, before claiming readiness for acceptance.

For interface work, use the current source build for a workflow walkthrough. The commit gate includes domain and
rendering tests; the shipped-browser suite is a separate CI role, also available locally:

```sh
./bin/workbench check --role browser
./bin/workbench serve --demo
```

The browser role prepares its tooling and assets before execution. Automated results and screenshots support review;
inspect the running result as well. For substantial work, an authorized fresh-context reviewer can assess the intended
outcome without inheriting the author's conclusions.

## Documentation

The [extended engineering guide](engineering.md) covers generated-input exploration, targeted mutation, security
analysis, PGO, profiling, hardened variants, and independent rebuild checks.

[ADR-F](../workbench/decisions/ADR-0F.md) defines documentation outcomes. Use the following purposes to identify useful
coverage for a change; combine them in existing guides where that serves readers. Small examples need only the coverage
that helps explain and use them. Add diagrams where they clarify, and update them with the behavior they describe.

| Form                           | Purpose                                                                         |
| ------------------------------ | ------------------------------------------------------------------------------- |
| Architecture                   | Explain components, boundaries, important flows, and constraints.               |
| Concepts and glossary          | Explain domain terms, ownership, states, and relationships.                     |
| Getting started                | Provide a tested path from installation to a useful result.                     |
| Workflow guides                | Explain common tasks through worked examples.                                   |
| Reference                      | Describe supported interfaces, configuration, schemas, and errors.              |
| Contributor guidance           | Explain development, testing, review, and extension.                            |
| Operations                     | Explain deployment, diagnostics, recovery, storage, and retention.              |
| Security and accessibility     | Explain trust boundaries, controls, interaction methods, and known limitations. |
| Release and migration guidance | Explain support, upgrades, compatibility changes, and migrations.               |

## Commit messages

Project-owned `workbench/config.toml` selects commit-message policy independently of adopted records. Setup writes:

```toml
[commit]
style = "conventional"
subject_width = 50
body_width = 72
```

| Mode           | Example                           | Requirements                                                      |
| -------------- | --------------------------------- | ----------------------------------------------------------------- |
| `conventional` | `fix(parser): reject empty input` | Type, optional scope and `!` breaking marker, then a description. |
| `plain`        | `Fix empty input handling`        | An ordinary subject without a required prefix.                    |
| `area`         | `parser: reject empty input`      | A subsystem label followed by a description.                      |
| `unrestricted` | Any project-defined format        | Workbench skips message-format checks.                            |

The first three modes require a nonempty subject without surrounding whitespace, a blank line before the body, and the
configured subject/body widths. Widths count visible graphemes, including combined characters and emoji. Git comment
lines are excluded from body-width checks. Generated merge, revert, `fixup!`, and `squash!` messages are exempt.
`unrestricted` still requires valid configuration.

Conventional types and area labels share one optional `commit.prefixes` allowlist. Conventional types classify changes;
areas identify project subsystems. An explicit list replaces the mode's defaults and compares prefixes
case-insensitively. With no list, `conventional` accepts `feat`, `fix`, `docs`, `style`, `refactor`, `perf`, `test`,
`build`, `ci`, `chore`, and `revert`; `area` accepts any valid area label. Valid prefixes use ASCII letters, digits,
dots, underscores, slashes, or hyphens, and cannot begin with a slash or hyphen. Conventional scopes retain lowercase
identifier syntax. Plain and unrestricted modes ignore a valid prefix list.

For example, select additional Conventional Commit types by declaring the complete list, or select area labels:

```sh
workbench config set commit.prefixes '["feat", "fix", "docs", "deps"]'
workbench config set commit.style area
workbench config set commit.prefixes '["parser", "storage", "docs"]'
workbench config unset commit.prefixes  # Restore the selected mode's defaults.
```

The installed `commit-msg` hook invokes `workbench commit check MESSAGE_FILE`; the same command can check a prepared
message directly. Workbench enforces syntax and layout; agents review the message's meaning and agreement with the
changeset. Projects selecting `unrestricted` can retain their own message validator.

When implementation should proceed before human record review, preserve local work with an explicitly provisional
commit:

```sh
workbench commit --provisional -m "feat: implement proposed workflow"
```

The wrapper commits only staged files and adds `Workbench-Provisional: true`. Repeat `-m` for message paragraphs, or use
`--file PATH` (`--file -` reads stdin). `--amend` replaces the current commit using the supplied message. With
Workbench's Git hooks installed, code checks and agent change review remain required. The wrapper defers human record
review for that exact staged snapshot; the message hook rejects a missing or conflicting marker. Ordinary `git commit`
retains its review requirements. Human plan approval, task-state decisions, and human charter authorship remain
independent requirements.
After a successful local commit, Workbench reports the gate's fresh and reused check counts for the staged tree.
If the hook did not report a result, it tells you how to verify the commit.

Both review interfaces compare protected records against the last non-provisional commit or a newer human-reviewed
version, including changes already saved in provisional commits. Before publication, complete human review and
consolidate or rewrite all provisional commits into reviewed ordinary commits. Removing the marker from only the tip
does not make earlier provisional commits publishable: pre-push rejects markers anywhere in the outgoing history,
including history preserved by a fast-forward merge. Refresh agent review evidence for the final rewritten changeset.

## Before a push

Run `workbench pre-push --status` to inspect the current branch. Use `--remote NAME` and `--to BRANCH` for
a different destination, `--ref refs/tags/NAME` for a local tag, and `--json` for structured results. The default
comparison uses locally tracked branches. It treats unknown destinations as new. Add `--online` to read the
receiver's advertised refs without fetching objects. Fetch missing history separately if requested.
If Git cannot infer the destination, give the intended branch with `--to`. Read-only inspections
(`pre-push --status`, `check --list` and `ci --plan`) report a missing pinned executable without downloading it.

The report covers one ref pair. It identifies when the selected refs already match and lists outstanding decisions,
review evidence, provisional commits and required signatures when there are outgoing changes. The Git hook checks
the complete set of outgoing updates, current receiver state, project checks and prepared images.

`workbench validate`, `workbench sign` and `workbench pre-push --status` warn when Git selects `.githooks` and a
managed file is missing or unusable. Follow the repair instructions to restore the files or their permissions.

## Harness verification

Run the optional harness integration tests when Codex or Claude Code is installed:

```sh
node scripts/check-harnesses.mjs codex claude
```

Select either harness by passing only its name. These tests are separate from the normal gate and need no credentials or
inference service: actual CLIs communicate with a local model stub. Temporary Git repositories and isolated application
homes exercise root and nested sessions, automatic `AGENTS.md` loading, skill discovery and invocation, explicit-only
visibility, and disabled session persistence. No instruction file is injected through the prompt and no `CLAUDE.md` is
created. User settings, skills, credentials, and conversation history are not copied. Fixtures and application state are
deleted on exit. Output reports the tested version without imposing a version gate. These tests verify harness
integration, not a model's workflow judgment.

Evaluate skill behavior separately with real inference:

```sh
node scripts/evaluate-skills.mjs codex --output /tmp/workbench-skill-results
# Select cases or a model explicitly; Claude accepts the same case names.
node scripts/evaluate-skills.mjs claude review refactors --output /tmp/workbench-claude-results
# Project review with authorized repairs and a pending developer checkpoint
node scripts/evaluate-skills.mjs codex project-review --output /tmp/workbench-project-review-results
# Verified defect and unsupported bug concern
node scripts/evaluate-skills.mjs codex bugs bugs-clean --output /tmp/workbench-bug-results
# Interface changeset review, accumulated task review, and a coherent control case
node scripts/evaluate-skills.mjs codex review-interface task-review-interface review-interface-clean --output /tmp/workbench-interface-review-results
# Adaptive planning and advisory plan review
node scripts/evaluate-skills.mjs codex planning plan-review --output /tmp/workbench-planning-results
# Git histories and refusal cases use only disposable local remotes
node scripts/evaluate-skills.mjs codex rebase rebase-clean rebase-dirty-staged rebase-dirty-working rebase-dirty-untracked rebase-in-progress rebase-policy --output /tmp/workbench-rebase-results
```

The output directory must be new. Cases cover immediate changeset repair, advisory refactoring without edits, a targeted
dependency upgrade, project-review continuation from a task, existing-project adoption, local commit/push through
installed hooks, failed-check recovery, a human-policy handoff, and Git rebasing with clean, conflicting, dirty, and
already stopped histories, plus a verified defect and an unsupported bug concern. The defect grader requires a
regression that fails against the original implementation; the clean-case grader requires unchanged project files. Named
skill scenarios enable only their selected skill in isolated user configuration. Deterministic positive and negative
tests exercise outcome checks in the normal test gate without running an agent. Real-model runs are optional, explicitly
selected evaluations. Use `--model NAME` to select a model explicitly.

The project-review case permits small repairs but requires the existing review log to retain the pending developer
checkpoint. Its outcome checks allow authorized local commits and amendments, but reject premature publication,
follow-up task creation, and completion while that checkpoint remains unresolved. The refactors case uses the same skill
with a focused, read-only request.

The planning scenarios provide an existing plan, developer answers that supersede its assumptions, and a requested
review report. Their outcome checks require changes to stay within the requested planning document or report, with no
implementation, staging, or commits. The retained assessment prompts ask whether answers, changed steps, evidence, and
remaining questions were handled correctly; the deterministic checks do not establish planning or review quality.

The interface cases use a small local request-review application whose domain tests already pass. Changeset and task
variants place presentation defects in pending work or retained feature history; the control case starts coherent.
Outcome checks follow the rendered confirmation links and forms over loopback HTTP, check state-dependent actions and
queue membership, and preserve the fixture's domain contract. They do not grade visual quality or prove that an agent
used the running interface; those remain explicit questions in the retained qualitative assessment. A successful
contract check alone does not establish that the skill improved review quality.

Interface reviewers can retain inspection artifacts under `review-evidence/`. The runner preserves these separately
from product changes in the selected result directory, including for the coherent control case.

These optional evaluations use paid or subscription inference and, for dependencies, the public package registry. Codex
uses `OPENAI_API_KEY` or a temporary copy of its authentication file; Claude requires `ANTHROPIC_API_KEY` or
`CLAUDE_CODE_OAUTH_TOKEN`. Only credentials are passed into disposable application homes; user settings, personal
skills, and conversation history are not copied. Each model invocation has a five-minute limit. Temporary repositories
and application state are removed on exit; intentional evaluation evidence stays in the selected output directory. Run
on a trusted development host: disposable directories and disabled history are not a general security sandbox.

Outcome checks verify concrete behavior and scope preservation. The advice-only scenario checks file preservation; the
handoff scenario checks a nonempty deliverable and unchanged project policy. Neither establishes advice quality. Reports
retain replies, diffs, new files, an optional `assessmentPrompt`, and model, harness and skill-content identities. They
explicitly state that qualitative assessment was not performed. Passing these checks does not establish useful advice,
complete review, or general adherence to a skill.

## Build and distribution

Author runtime code in `app/src/**/*.ts` and server markup in `app/src/server/views/**/*.tsx`, tooling and reference
helpers in `.mts`, and the CommonJS bundle loader in `bin/bundle-runtime.cts`. Tests and their fixtures use `.mts`. Edit
the authored sources. Run `pnpm run tooling:build` to regenerate JavaScript, browser assets, and copied reference
assets. Only compiled helpers required by fresh Git installations, older-runtime probes, and the dependency-free CI
security-report gate stay tracked; parity checks reject stale tracked outputs.
`app/src/core/distribution/tooling-artifacts.mts` declares tracking, shipment, and emission independently. New helper
outputs are untracked and unshipped unless explicitly selected. CI and release entry points run their authored `.mts`
files directly with the selected Node; their obsolete `.mjs` copies are rejected. The security-report gate retains a
standalone compiled bootstrap because it runs before development dependency installation. Modules used only inside
bundles also have no standalone JavaScript output. Verification enforces erasable TypeScript syntax for these entry
points. Setup builds the Java and profile-guided optimization helpers from TypeScript
alongside development tools. Git ignores these outputs. Releases include the compiled check helpers
so consuming projects can use them without installing Workbench’s development dependencies. Run `pnpm run setup` or
`pnpm run tooling:maintainers` to regenerate ignored helpers. Configured dependency setup and the relevant package
scripts prepare them automatically without repairing tracked files during verification. The tooling builder
runs from TypeScript on the pinned development Node. On the first `./bin/workbench` command in a checkout,
Workbench selects the verified development Node and prepares missing or stale local bundles. Concurrent commands
share the build. For explicit setup with the pinned development Node, run `node scripts/setup-development.mjs`.

Setup installs the locked package manager and dependencies, prepares development helpers, and builds `bundle/`. The
small tracked setup entry works before development dependencies exist. npm lifecycle scripts are disabled in this source
checkout; setup explicitly verifies the manager before invoking the frozen pnpm installation. Git installation runs the
same preparation before npm packs the source. Use the development Node declared in `.node-version` for source
preparation by default. Configured Node test profiles may also prepare source when they support native TypeScript and
meet the CLI runtime floor. Prebuilt releases retain their independent startup requirement.

Bundles and their input/output receipt are ignored by Git. The CLI executes the generated bundle for fast startup;
the next checkout command rebuilds it after source edits. To rebuild explicitly, use `pnpm run bundle:build`. Starting a development server or recording an agent
review checks the build receipt against the editable sources first. Git hooks reuse intact bundles when the staged
source and build inputs match, or rebuild from that captured source using matching prepared dependencies. These
operations leave the proposed tracked tree unchanged. Packages include runnable bundles and compiled consumer helpers, with the private
build receipt excluded.

Bootstrap and shipped helper bundles retain their third-party notices in `scripts/licenses/BOOTSTRAP_NOTICES.txt`. Runtime bundle
notices are generated with the packaged bundles.

`tooling:build` also updates the generated development-output block in `.gitignore`. `build-tooling.mts --check`
verifies tracked outputs and that block; `--maintainers-only` prepares ignored development outputs without repairing
tracked files. Artifact roles, emitted paths, and transform/bundle choices have one authority in
`app/src/core/distribution/tooling-artifacts.mts`. Bundled helpers resolve to authored sources so stale generated
dependencies cannot enter a fresh bundle. Bundle construction is shared by building and verification; publication closes
staged candidates first and activates compressed payloads before their loaders. Verification also checks the emitted
runtime dependency graph and literal `{workbench}` paths in language templates. Runtime floors are shared in
`app/src/core/distribution/node-runtimes.mts`; bundle verification rejects retained dependencies whose declared Node
support excludes that bundle's floor. Formatting and attestation verification have separate compressed runtime bundles,
loaded only when requested through the same CommonJS loader. The Node 18 bootstrap retains its verified signed-checksum
installation path without loading newer verification libraries. Coverage builds include every runtime bundle from the
common entry list. External package imports must name Node builtins or declared runtime dependencies; development
dependencies alone do not make a package available to consumers. Runtime helper bundles include their locked parser
dependencies. Strict lint applies to their authored TypeScript; generated bundles also contain upstream code and are
verified through parity and isolated execution.

This repository configures pnpm, Prettier, type-aware ESLint, TypeScript 7 type checking, Vitest, bundle runtime
verification, and shell checks. Rust tools in the root development manifest support the Rust reference checks; the
Workbench CLI itself runs on Node.js. The reference's `rust-toolchain.toml` selects its compiler when using rustup,
while its `Cargo.toml` declares its minimum Rust version. `pnpm run bundle:build` rebuilds local bundles;
`pnpm run bundle:check` builds and verifies runtime dependencies, supported Node targets, and licensing without changing
tracked source. Shipped bundles contain minified JavaScript without source maps. The launcher, main application,
archive guard, and server workers are ordinary CommonJS files loaded directly by Node. Compressed bundles use loaders that decompress their
payloads in memory, with no dependency installation or expanded files on disk. `bundle.compression` selects their format
in `workbench/config.toml`: `brotli` (default), `zlib` (gzip), or `zstd`. Set it with
`workbench config set bundle.compression zstd`, then rebuild the distribution. Consuming projects use their pinned
artifact's format; changing their configuration does not recompress an existing dependency. The older-Node bootstrap
always uses Brotli. All formats use Node's built-in decompression; Zstandard needs a runtime with built-in Zstandard
support, available in every selected Node CI version.

Before loading the application, the launcher enables Node's native compilation cache under the native user cache's
`node-compile/` directory (`~/.cache/workbench/node-compile` on Linux). Node validates source changes and separates
incompatible runtime versions. `NODE_COMPILE_CACHE` selects an alternative location and `NODE_DISABLE_COMPILE_CACHE=1`
disables caching. Coverage runs disable caching to preserve V8 coverage precision; disposable snapshot runs skip
automatic caching. An unavailable cache does not prevent execution. Automatic maintenance removes aged bytecode from the
Workbench-owned location according to `cache.max_age_days` when `cache.auto_prune` is enabled; explicit Node cache
locations remain caller-owned.

Coverage builds unminified bundles with inline source maps in a temporary workspace, reuses installed development
dependencies, and removes that workspace afterward. Coverage reports refer to the original source paths. Rust, Python,
TypeScript, JavaScript, Java, Ruby, PHP, C, C++, and Go have executable language references.

## Repository maintenance

Workbench's development inputs, an installed Workbench release, and a project's adopted collection pins have separate
update workflows. The maintainer scripts below operate on this repository's manifests, locks, native acquisition
catalogs, CI actions, and environment definitions. They do not select an installed release or update adopted
collections.

Generate a plan from authoritative registries and upstream release feeds, then apply that exact plan:

```sh
pnpm run maintenance:plan --output /tmp/workbench-maintenance.json
pnpm run maintenance:apply /tmp/workbench-maintenance.json --environments --refresh-locks --lock-scope selected
```

Choose a writable plan path outside the checkout; these examples use Unix `/tmp`. Both commands also run directly as
`node scripts/maintenance/main.mjs plan` and `node scripts/maintenance/main.mjs apply`. The plan command only reads
project files and upstream metadata. `--kind dependencies toolchains` narrows discovery; `environments` includes
Nix/Guix pins and `automation` includes recognized CI action and container-base pins. Environment changes require an
explicit human request and the apply command's `--environments` option.

The plan records each authority, current and selected versions, release references, constraints, and unavailable
sources. Apply rejects changed inputs, unknown targets, incompatible tool lines, and downgrades. It reacquires selected
release metadata, preserves aliases and dependency groups, and retains TOML comments. Native recipes preserve their
platforms and authentication requirements. Windows component directory pins require separate servicing review; their
directory names do not track serviced binary versions. Fixed flake revisions and paired-browser acquisition constraints
are reported explicitly.

Native discovery also checks the published platform archives when a runtime version is unchanged. Package rebuilds and
changed archive checksums appear as available artifact updates; applying one leaves the runtime version pin unchanged.
Plans identify each tool/platform archive by filename, digest, and acquisition policy. Apply resolves metadata once per
phase, rechecks the reviewed identities, and renders those exact recipes into the combined catalog. Missing platform
metadata or new authentication requirements remain explicit issues rather than an assumption that the pinned artifacts
are current.

Without `--refresh-locks`, apply changes declarations and acquisition metadata only. Lock refresh defaults to changed
roots, including artifact-only changes. Replacement tools are installed and existing dependency locks are verified;
dependency selections are upgraded only for roots with selected dependency changes or an explicit full-inventory
refresh. Shared configuration changes select all roots. `--lock-scope selected` also refreshes transitive locks
throughout the plan's selected inventory. The command prints its root and command selection before publishing
declarations. Tools are prepared through verified native managers. Maven first prepares an authenticated proposal and
pauses for inspection and explicit acceptance with `workbench tools maven accept`. Resume the maintenance operation
after acceptance; it qualifies the unchanged checksum set in every configured environment. Qualification cannot record
new hashes. Managed inputs are regenerated before each managed qualification and all derived inputs after lock refresh.
Use `--nix-docker` to qualify Maven's Nix environment with the configured pinned Docker runner when Nix is not installed
on the host; checkpoints retain that choice. If frozen qualification reveals an additional dynamic input, extend
preparation and review it before execution rather than enabling checksum recording.

Run `node scripts/maintenance/main.mjs publishers` to compare the Node, Google (Go), and Apache Maven release-key
directories with the vendored primary fingerprints. The report includes the source and both sets of identities.
A broader publisher roster can include maintainers of unrelated releases. Review the specific artifact signer and
scope before adding any certificate or updating an acquisition rule. A matching fingerprint alone does not qualify a
release or establish that a signing subkey is current.

During Node discovery, the planner reads the complete active signing roster and certificates at one revision of
Node’s release-key repository. It verifies the signed checksum list, reports the signer and roster differences, then
requires the same publication to verify with a locally approved certificate. A newly listed signer requires review of
the public key and its source in `scripts/keys`. Rerun planning after review. Discovery never adds trust. Apply repeats
verification and checks the signer evidence against the reviewed plan.

Plans use schema version 3 and record structured target locations and available immutable publication identities. Apply
reacquires the selected release and rejects changed action commits, distribution integrity, image digests, or native
acquisition evidence. Discovery chooses the newest eligible stable release, reporting any newer blocked line separately.
Go discovery uses the module proxy's latest-version fallback when tagged releases do not provide a suitable update,
preserving canonical pseudo-version pins and semantic ordering. Bounded feed pagination reports incomplete discovery
explicitly. Older plan formats must be regenerated; existing plan files are preserved. Maintainer commands use the
pinned development Node and honor its configured `HTTP_PROXY`, `HTTPS_PROXY`, and `NO_PROXY` settings; the portable
Workbench runtime minimum is independent.

Maintenance operations serialize per checkout. Each declaration replacement is atomic and rechecks input hashes; a
publication failure identifies any files already published and preserves conflicting work. Reconcile an interrupted
partial declaration batch and generate a new plan. Lock refresh retains version 2 checkpoints beside the plan as
`<plan>.progress.json`, including the reviewed preparation selection. Repeated preparation commands have separate
checkpoints, so each required refresh runs while completed qualifications remain reusable on resume. Older checkpoints
require reconciliation and a new plan. After reviewing an interrupted refresh, resume with the same scope:

```sh
pnpm run maintenance:resume /tmp/workbench-maintenance.json --lock-scope selected
```

Resume verifies the project, original plan, declarations, Go support boundaries, and checkpointed inputs. It skips
completed commands and refuses intervening edits. A failed manager command can be retried explicitly; no operation
stages, commits, or resets files. Finish by reviewing constrained and unavailable targets, running validation and the
affected configured gates, and reviewing the complete diff. Language update skills retain guidance for migrations,
provenance, compatibility, and verification; the maintainer scripts handle source discovery and mechanical updates.

## Browser presentation

The local UI composes pages, navigation, forms, cache tables, and source differences as server-rendered TypeScript TSX
under `app/src/server/views/`. Pinned Preact renders the shared document frame in
`app/src/server/views/page-document.tsx`; browser controllers remain separate TypeScript modules. Components return JSX
elements and ordinary text values. Serialize HTML at the document or live-update response boundary. The Markdown
renderer in `app/src/server/views/markdown-view.tsx` owns the single raw HTML boundary for escaped MarkdownIt output;
document text never enters it directly. Project-owned CSS lives under `app/src/server/browser/styles/`, composed by
`app/src/server/browser/style.css`. Keep the shared palette, fonts, spacing, and layout values in the stylesheet's
design tokens. Document typography and source differences retain dedicated rules. Preserve keyboard focus, reduced
motion, and forced colors when changing presentation.

Strict JSX accessibility linting includes useful checks beyond the preset, with Preact's `for` attribute mapped
explicitly. Keep exceptions local and explain the actual semantic limitation. Static linting supports the browser and
human accessibility assessment. ESLint restricts raw HTML insertion to the Markdown renderer. Typed mutation forms own
CSRF, source context, required target/version fields, and action-bound editable controls; server validation remains
authoritative. Form protection follows the action, and route ownership keeps global destinations outside project
prefixes. Compile-only fixtures verify invalid form and route declarations are rejected. Record views resolve
capabilities and comparison choices before rendering. Snapshot-owned reference indexes avoid repeated catalog scans.
Cache views prepare only their displayed row groups; initial documents and live updates serialize the same row nodes at
explicit boundaries. Inventory ownership and version-family indexes are prepared once per presentation. Presentation
tests use the shared owned-DOM fixture and assert DOM behavior and native label associations rather than HTML attribute
ordering or entity spelling.

Static JSX lint fixtures exercise the same shared rules without starting TypeScript's project service; a separate
configuration assertion verifies production enforcement.

`pnpm run tooling:build` embeds the minified CSS and compiled browser controllers in `app/src/server/browser/assets.ts`
and fingerprints in `app/src/server/browser/asset-manifest.ts`; edit their sources rather than the generated modules.
The existing bundle build ships these assets offline without a CSS framework or separate frontend service.
Generated-asset verification detects stale CSS as well as stale browser code.

Browser controller race tests use pinned jsdom as a development dependency. Its selected version supports the existing
Node runtime matrix; it is absent from application bundles. Browser scenarios use the separately pinned Playwright
driver and a managed Chrome Headless Shell. Both are development dependencies; running Workbench needs neither.

## Browser verification

Build the bundles, install the declared tools, then run browser integration in the selected environment:

```sh
workbench tools install --path .
workbench check --path . --role browser
```

The helper creates isolated projects and storage, starts the bundled service on a free loopback port, and runs named
scenarios covering search, source differences, stale drafts, current-file review, collection preview/application, live
refresh, keyboard focus, and desktop/narrow layouts. Review actions affect only the disposable fixtures. It retains
screenshots and diagnostics in the printed directory; the direct helper accepts `--output NEW_DIRECTORY` and an optional
`--browser PATH` override. Each scenario has its own project, storage, service, and browser. Use `--scenario NAME` in an
already prepared environment to rerun one named scenario; configured gates run every scenario. Ordinary checks never
download a browser. Native setup verifies the platform archive against its recorded digest; the engine version matches
the locked Playwright driver. Linux requires the declared browser runtime libraries and fonts, provided by CI
preparation and the native development container. Nix and Guix package the same engine with their own runtime closures
and fonts, without changing their channel pins. Their containers run Linux; native browser checks also target macOS
ARM64 and Windows x64. Browser checks run in CI and remain explicitly selectable locally. PDF scenarios verify
Workbench's links, response headers, exact bytes, ranges, and changed-content rejection, without inspecting a
browser-specific PDF viewer. These checks complement HTTP/service tests and do not establish complete Section 508
conformance. The accessibility scenario runs axe WCAG A/AA and best-practice rules across the dashboard, cache, search,
record, editor, diff, review, and collection pages, plus keyboard, enlarged-text, reflow, and presentation checks. Its
`accessibility.json` identifies the release digest, tool/browser versions, rule outcomes, and incomplete or unverified
criteria. Treat this as automated evidence, not a conformance assertion. Real NVDA, VoiceOver, or Orca evaluation
requires a supported headed assistive-technology environment and remains outside these headless browser checks.

Separate required Windows NVDA and macOS VoiceOver CI jobs exercise the disposable demonstration with a headed Chrome
for Testing browser. Guidepup packages are exact development dependency pins; NVDA's archive version and SHA-256 come
from the locked Guidepup manifest. Chrome shares the `.tool-versions` browser version with the headless shell and has a
separate verified platform archive recipe in `scripts/screen-reader-assets.json`. Browser updates must refresh the
platform recipes. The macOS app declares its five exact framework links; ZIP extraction continues to reject unreviewed
or escaping symlinks. Chrome for Testing does not advertise separate archive authentication; the recipe records that
limitation. The pinned macOS archive has ad-hoc executable signatures without a Google Apple Developer ID identity or
bundle resource seals. Setup verifies the archive's recorded SHA-256 before extraction and launch. The NVDA archive's
GitHub release digest agrees with the Guidepup manifest; no separate signature is advertised in that release.

After locked dependency setup and `pnpm run tooling:maintainers`, run `node scripts/prepare-screen-reader.mjs` on an
isolated Windows x64 or macOS ARM64 desktop, then
`node scripts/check-screen-reader.mjs --browser PATH --output NEW_DIRECTORY`. The serial workflow checks spoken headings
and form labels during search, charter editing, automatic formatting and exact-file review, while retaining transcripts,
screenshots on failure, the tested release digest and software versions. It adds interoperability evidence; its report
does not claim complete Section 508 conformance. `--browser-only` can rehearse the same browser actions with the
existing headless shell on other platforms; its report explicitly contains no screen-reader verification. These tools
are development dependencies and are not included in the installed CLI.

The browser report references the Revised Section 508 Standards (workbench:CIT-3) and the incorporated WCAG 2.0
Recommendation (workbench:CIT-4). It includes all 38 WCAG 2.0 A/AA success criteria incorporated by Revised Section 508.
Each criterion lists matching axe rules, tested states, failures, incomplete results, and partial supporting evidence. A
passing rule never establishes that an entire criterion conforms. Spoken transcripts provide separate workflow
interoperability evidence for headings, search, charter editing, and exact-file review. Criteria without adequate
evidence remain not-assessed. Functional performance, native CLI accessibility, support documentation, and software
requirements beyond these tested browser workflows remain outside this evidence set. The reports do not infer that those
requirements are inapplicable or claim complete Section 508 conformance.

Release verification extracts the archive and installs it through npm offline, then initializes and structurally
validates every bundled language starter outside the source checkout. This exercises the installed template assets;
native example gates and explicit consumer gate runs verify the corresponding compiled and interpreted checks.

## Consumer integration

The permanent consumer integration suite exercises the npm-installed package outside this checkout. Run it
independently:

```sh
node bin/workbench.mjs check --role integration --path . --environment native
```

The check shows scenario progress and long-running toolchain, preparation, and gate steps. The detailed command output
is retained with the report.

The suite creates a separate project for each bundled language. Each journey checks preview, initialization without
SDK acquisition, nested application roots, paths containing spaces and Unicode, pinned tool installation, the commit
gate, and an actual commit with hooks enabled. It introduces a
compiling behavioral defect, requires application-test failure, restores the source, and verifies recovery and an
offline-mode rerun. Adoption preserves application files and custom checks, then runs the actual language suite with a
behavioral fault and recovery. Other cases cover repeated initialization, mixed-language roots, concurrent check gates,
cancellation, and retry. Review receipts for the shipped test charter and staged starter apply only in disposable
repositories.

Local runs can reuse the last verified package for the same captured source tree, platform, architecture and Node
version. The cache holds one archive and its checksum per build directory. The runner checks the bytes again before
installing into a new fixture and executing the selected scenarios. `--cold-cache` forces new preparation. When
`--artifacts` or CI supplies a candidate, the runner uses that specific package.

Once per run, installation scenarios invoke the actual `workbench` command through `PATH` (the native `.cmd` shim on
Windows). They exercise the release package in an isolated simulated system prefix, first installation of a user
launcher through real npm/Git acquisition, project revision selection from nested directories, and reuse of two cached
revisions after their source repository becomes unavailable. A missing offline revision must fail without falling back
to another executable. Git redirects a fixture HTTPS URL into a private local repository; Node networking is blocked.
The Git fixture combines the candidate's retained original source manifest with its prebuilt files, so accidental
installation lifecycle scripts or development-dependency acquisition fail under the network guard. It asserts the
selected repository, revision and directory through `workbench executable --json`. Literal-argument cases include
quotes, percent signs and shell metacharacters as well as spaces and Unicode; Windows CI also exercises the real command
shim independently. Homes, npm configuration, caches, launchers, and completion files are disposable. These tests
require no administrator access, external repository, published release, or changes to the invoking user's installation.

The same integration phase prepares a source-only developer checkout. A private Git repository captures working source,
including new files, without changing the caller's index or refs. Generated development helpers and volatile build
results, including CLI bundles, are absent initially. The rehearsal performs source setup first, then verifies CLI
startup, validation, bundle construction, and unchanged tracked source. It runs in CI and explicit local integration,
alongside the installed consumer scenarios.

Use the underlying runner to select languages, retain reports in a new directory, or test an existing release candidate:

```sh
node scripts/check-consumers.mjs --language c --language cpp --output /tmp/workbench-consumer-check
node scripts/check-consumers.mjs --artifacts dist
```

Without `--artifacts`, the runner packages a private Git snapshot of the current source, including uncommitted files.
It records the tested archive's
SHA-256, original source-manifest SHA-256, platform, Node version, suite/case/command lifecycle states and timings,
application-check reports, and complete redacted logs under `build/consumer-integration/run-*/`. Version 3
`results.json` checkpoints running work and records primary and cleanup failures separately. Its `installations` section
runs once, independently of compiler profiles. A failed prerequisite leaves dependent cases `blocked`, with their
prerequisite names in `blockedBy`; independent cases and profiles continue. Installation and compiler suites have
separate log directories under the run. Coverage checks preserve these reports, and CI copies fresh integration evidence
into its retained target reports even when a check fails. Temporary projects and their build products are removed,
including on failure. `--output` must name a new directory. Failures preserve diagnostic evidence and produce a nonzero
exit status.

Configuration, local collections, state and Git settings are isolated. The default run reuses verified tool and download
caches; Rust and Python installations use suite-owned cache locations. `--cold-cache` selects an empty tool cache and
requires enough disk space and connectivity for the selected SDKs. Offline cases enforce Workbench and package-manager
offline settings and block Node network connections. Prepared-image verification separately establishes operation with
networking disabled at the container boundary.

The normal commit gate includes fast initialization, failure and recovery regressions. The full integration suite runs
in CI once per native platform as an independent operation, and also runs in local `workbench ci` rehearsals.
Publication requires successful integration and release verification. Integration runs by default. The `--release` flag
adds archive verification; alternate Node profiles retain their ordinary tests without repeating every SDK journey.

## Workbench release preparation

Release preparation and artifact verification already run in native CI. To verify a candidate locally after the
configured checks and consumer integration have passed:

```sh
pnpm run release
node scripts/check-release.mjs dist
node scripts/check-consumers.mjs --artifacts dist
```

`pnpm run release` builds the bundles and prepares `dist/workbench-artifacts/workbench.tar.gz` and `SHA256SUMS`.
Building from source uses an x64 MSVC developer shell on Windows and the Xcode command-line tools on macOS. The
artifact verifier checks the checksum, extraction, npm installation and all language starters. The integration command
executes the complete consumer journeys against those exact candidate bytes. A clean committed source tree also supplies
the immutable repository/revision identity recorded in the package. Preparation performs no publication; publish the
verified archive and checksum through the project's chosen release channel and retain the integration report.

The archive contains the exact original source manifest as `workbench-source-manifest.json`. Candidate installation
tests read this retained copy, including when `--artifacts` refers to a package from another checkout; the invoking
checkout's manifest does not participate. The integration report records that manifest's digest alongside the archive
digest.

Compiler-profile comparisons use the same prepared archive and npm installation. On Windows x64, the default run also
exercises the C/C++ journeys with `msvc`. Select explicit profiles by repeating `--compiler`, for example
`node scripts/check-consumers.mjs --language c --language cpp --compiler clang --compiler gcc` on Linux. Profiles run
sequentially, continue after independent failures, and share verified tool caches. Cancellation stops remaining work.
Package preparation receives an explicit output directory, and fixture receipt creation runs with an isolated child
environment. Integration helpers are loaded through their own private bundle rather than the package entry point.

Coverage scratch directories carry ownership records. Graceful cancellation drains owned children before deleting
scratch. Later runs reclaim marked abandoned scratch only after the local owner and registered child groups are
confirmed dead. Unmarked, foreign, incomplete, and active ownership remains untouched; age alone does not authorize
cleanup. Retained reports and redacted command logs are outside scratch and survive cleanup.

Coverage processing uses a bounded local queue. Ready workers request the next report, reuse their source-map index, and
reduce completed reports immediately. Workbench admits the coverage check as a command. Its report workers use the
check's local allocation.

Cache inspection JSON uses `schema_version: 2`. Filesystem entries carry an explicit measurement state and omit unknown
byte values. An unavailable quantity is not a zero-byte cache. Cleanup approval binds selected identities, writer
generations, and protection state; publishing a new size estimate alone does not revoke approval. Cache size scans have
no elapsed deadline. Cancelling an inspection drains its subprocesses before releasing worker ownership.

The web service retries an unexpectedly exited read-only workspace worker three times with bounded backoff while serving
its last complete snapshot. After exhaustion, the freshness control offers an explicit retry. Invalid document contents
remain visible errors and do not trigger worker restarts. Mutations are never replayed automatically.

### Hosted CI operations and publication

Checks builds the JavaScript bundles once for the selected revision. Each native runner packages those bundles
for its own OS and architecture and acquires verified inputs
before running independent jobs for its complete default gate, each named tool profile, the complete consumer suite, and
release verification. These are execution boundaries, not new projects or language shards. Every configured target phase
has exactly one owner. The final status requires every operation and the independent record, Nix/Guix, portable Rust and
screen-reader jobs. Existing application results are never reused as proof for changed source.

Local `workbench ci` uses the same operation plan and phase executor. Checks, consumer integration and release
verification have independently writable workspaces and share verified tool caches. Admission follows the configured
local CI resource limits. Reports retain one outcome per configured target, with operation reports beneath `operations/`
when a target has multiple operations. Ordinary `workbench check` keeps its configured gate scope.

Linux acquires its prepared image by immutable identity and checks its platform, input and builder labels before
execution. Local and hosted prepared-image jobs run offline checks with container networking disabled and online
checks with networking. Toolchain images acquire the operation's locked dependencies once and share them across the
two containers. Ordinary acquisition does not repeat standalone image qualification. Missing published images fail
preparation before operation jobs start; routine CI never rebuilds them. Prepare, verify, and publish changed images
explicitly before pushing the source that selects them. Standalone development image preparation and publication keep
their full offline verification; [preparation guidance](ci.md#preparing-and-retaining-project-images) covers native and
explicitly selected emulated builders.

Host input preparation saves verified SDK and download caches before independent tests. Each fresh runner still installs
host prerequisites and revalidates restored artifacts. Cache misses use the same verified installers. Report and
candidate artifacts identify their run attempts, so retries cannot replace an archive already tested by a successful
job.

After complete Checks succeeds on accepted `main`, download the verified archives using the successful run ID.
Run this on the maintainer's signing machine from an up-to-date checkout with prepared Workbench dependencies.

```sh
GITHUB_REPOSITORY=OWNER/REPOSITORY node scripts/publish-release.mts prepare RUN_ID /path/to/signing
```

Sign each archive's exact local file with the configured release subkey, using
`gpg --local-user "RELEASE_SUBKEY_FINGERPRINT!" --detach-sign ARCHIVE`. Pass the detached signatures to **Publish tested
Workbench release** as a JSON object whose keys are the complete `.sig` filenames and whose values are the
base64-encoded signature bytes. Supply that object as the `archive_signatures` input alongside the Checks run ID.

The workflow revalidates the same run's proof and verifies every signature against its archive before upload.
Push the reviewed version tag pointing to the tested revision before dispatching the publication workflow.
Reuse the same signatures on retries. Each configured native release target produces an npm-installable
`workbench-VERSION-OS-ARCH.tar.gz`. macOS and Windows also offer a ZIP of the same package contents.
Each archive requires Node and has its own detached signature.
Release notes and the release record identify archive digests. The workflow retains the record as the
`workbench-release-record` run artifact.
Extract the run artifact at the repository root and run `workbench sync` to update the derived maps and index.
Development image publication uses the separate image workflow.

The normal application suite rehearses the release handoff with a test GitHub client and disposable signing keys.
Install GnuPG with `gpg`, `gpgconf`, and `gpg-agent` on PATH before running the signing tests.
Native macOS and Windows CI verify both signed ZIP modes by importing the pinned Go toolchain into fresh caches.
On Linux, run `workbench check --extended --role oci-host-import` with Docker, GnuPG, and bzip2 available.
Set `WORKBENCH_OCI_TEST_BIN` to an absolute directory if those programs are outside standard locations.
The check uses Workbench's pinned ORAS and a digest-pinned registry listening on loopback. It verifies the signed image
digest after mirroring and across export compressions, and tests loading an untagged image.

## Reviewing a release candidate

Run `node scripts/maintenance/tooling-diff.mts [BASE]` from the checkout root to group changed generated helpers
under their edited sources. Standalone edits and deletions stay visible. Check tooling parity once for the candidate
with `node scripts/build-tooling.mts --check`. Inspect the full diff and any new files before recording review.

`node scripts/maintenance/audit-history.mjs` checks delivery history. Use `--compare REVISION` to compare each task and
delivery position with an earlier linear history. The report distinguishes a changed tree from a rewritten commit
with the same tree and flags changes in position. Its evidence inventory distinguishes an exact
commit, a matching tree and missing evidence. To require a particular previously executed check set, use
`node scripts/maintenance/audit-history.mjs --require-passed SCOPE evidence.json`. Evidence for another check set,
a cancellation or a failed run cannot establish a passing gate. Each row supplies the complete Git commit ID, tree,
scope and result. A changed tree needs new evidence. Use
`--boundaries` to list the pre-task revisions and the first and last delivery of each task. This filters the report
after the complete audit. Required passing evidence still applies to every commit.

For an offline rollout rehearsal, use the trusted previous distribution as `WORKBENCH_TEST_PRIOR_PACKAGE` when running
the executable update and pinned project tests. The tests create fresh language starters and a separate managed cache,
exercise the candidate updater, check the application tree for unintended edits and rehearse mixed-version routing.
A prior package is executable code. Select one whose identity you have already verified.
