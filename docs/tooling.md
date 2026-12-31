# Native tools, caches, and cleanup

[Workbench overview](../README.md). Commands assume your project root; `workbench` denotes the executable in your pinned
distribution.

Install the declared native tools without Guix, Nix, or a universal version manager:

```sh
./bin/workbench tools                        # Pins in the current checkout
./bin/workbench tools --all --tool rust      # Compare Rust pins across registered checkouts
./bin/workbench tools install                # All registered roots
./bin/workbench tools install --path examples/languages/rust
make build
```

Outside a Workbench project, `workbench tools` compares registered checkouts by default. The comparison includes native
tools and Workbench executable pins. Nix and Guix environments have their own package definitions. **Installed size**
counts matching local installations once. The report labels incomplete estimates and keeps declared pins visible even
if they are absent from the local cache. Workbench entries show the package version, Git revision, and commit date when
available. Latest stable releases are advisory. Native tools use their upstream release sources. Workbench uses the
repository of each executable pin and keeps the pin visible when release metadata is unavailable. Both lookups preserve
cached results offline.

Bootstrap with a Node version satisfying `package.json`'s `engines.node`, Git, Bash, and the system archive tools (`tar`
and `xz` on POSIX; Windows includes `tar.exe` and needs Git Bash). Workbench downloads verified upstream artifacts for
Node, Go, LLVM, and standalone tools; Rust uses rustup and Python uses pinned uv. GCC uses stripped, relocatable Linux
x64/ARM64 packages from [gcc-releases](https://github.com/foss-mirror/gcc-releases/releases), verified against recorded
SHA-256 values and the publisher's workflow attestation. These packages require glibc 2.28 or newer, zlib, and the host
libc development SDK; the installer rejects older or unidentified libc before acquisition. Their producer already
filters the package; Workbench streams and validates the complete SDK and records its integrity manifest. Native
development, hosted CI, and local rehearsal acquire the same GCC packages. Workbench installs rustup when absent and
each Rust root's declared components, including rust-analyzer. Rust roots may also declare `rust-toolchain-miri.toml`
for a separately pinned Miri nightly; see the Rust reference for its explicit check role. GitHub API downloads use
`GH_TOKEN` or `GITHUB_TOKEN` when supplied, solely for `api.github.com`; redirects to asset hosts do not receive those
credentials. Signature and attestation verification still applies. Native Dev Container preparation forwards `GH_TOKEN`
as a temporary build secret when supplied, allowing authenticated proof downloads without retaining the token in image
layers. Obtain it from your credential provider before preparation to avoid GitHub's anonymous API rate limit.

Checks that acquire tools, including Workbench's consuming-project integration checks, must explicitly forward the
required API token through `checks.pass_environment`. Workbench declares `GH_TOKEN` and `GITHUB_TOKEN` for its own
checks. Consuming projects choose their own forwarding; credentials are not added to their defaults.

The Rust reference selects rustup's `minimal` profile with Clippy, rustfmt, rust-analyzer, rust-src, and matching
`llvm-tools-preview` coverage tools. Preserve these declared components during updates even when rustup shares an
installation across roots. `rust-toolchain-miri.toml` separately supplies the dated nightly's Miri and standard-library
sources. Cargo profiles own Rust LTO; GCC's `full` LTO and LLVM's `thin` LTO are separate C/C++ selections described in
the [language guide](languages.md).

Installations do not replace system packages or change the parent shell's `PATH`. Checks and `workbench shell` select
the installed pins; ordinary checks never install or repair compiler versions. Package setup still uses the configured
dependency locks.

Language definitions can declare required native selections with `native_tools`. The shared Java definition requires a
JDK and Maven. Native preparation diagnoses missing selections before launching a runner, identifying the language root
and supported selector files. Declaring a tool does not install it or permit a fallback to an undeclared host version.
Complete project-owned language replacements may declare different requirements. Nix and Guix retain their independent
tool authority.

For an explicit Rust lockfile update, run Cargo in that selected environment, for example
`workbench shell --path cli -- cargo update --workspace` for a workspace rooted at `cli`. Review the resulting
`Cargo.lock` change before running locked checks. This uses the ordinary shell interface rather than a separate
Workbench operation.

Native gates construct a pristine host `PATH` from standard platform installation locations and selected toolchains,
independently of the invoking shell's `PATH`. Agent checks and commit hooks therefore select the same host Git, shell
and utilities. Windows includes Git for Windows, PowerShell and the MSYS2 location used by native SDK preparation; macOS
includes standard Homebrew and MacPorts locations. Selected pinned SDKs retain precedence. These host tools remain
platform prerequisites; changing their binaries invalidates cached evidence. A project needing custom host locations can
explicitly forward its caller's `PATH` through `checks.pass_environment = ["PATH"]`; that effective environment also
participates in cache identity.

For read-only SDK inspection, `workbench tools --path ROOT --json` reports native pins, installation-receipt state, bin
directories, and available executable paths, including SDK utilities such as `javap`. An alias such as `clang++`
also reports its `invocationPath`. Invoke that path to select the alias's driver mode. Inspection does not execute tools, install
packages, or acquire the source build lock. An installed receipt records prior acquisition verification; inspection does
not rerun version probes or rehash every executable. These are native-host paths; managed/container shells have their
own package-selected paths. An unavailable artifact reports the retained metadata path under the active
`WORKBENCH_STATE_HOME`. To share a previously verified installation with an isolated state directory, copy its
matching provenance record from your trusted state directory to that path. The tool pin and host must match.

Package-manager bootstrap uses each ecosystem's verified installer. Maven's reference pins dependencies and plugins in
the POM and commits an artifact checksum allowlist; Maven verifies resolved bytes, including cached artifacts, against
it. [Java dependency preparation](java-dependencies.md) separates authenticated acquisition, proposal acceptance, and
frozen execution. RubyGems installs the lockfile's Bundler version from a verified local gem. Composer's pinned PHAR is
verified with its recorded digest and upstream signature; the project-owned Composer plugin checks dependency
distribution archives against reviewed SHA-256 values before extraction. Ordinary checks never learn new hashes.
Explicit dependency updates regenerate the corresponding lock/checksum data for review. See the
[Java](../examples/languages/java/README.md), [Ruby](../examples/languages/ruby/README.md), and
[PHP](../examples/languages/php/README.md) references for the commands.

Native Ruby source builds use authenticated release sources and private staging; Windows uses signed RubyInstaller
archives. PHP uses signed sources for Unix CLI builds and official Windows x64 ZIPs. The currently pinned PHP
Windows ZIPs and Xdebug sources have explicit proof-absence metadata where publishers provide no applicable signatures
or attestations. The recorded digests remain mandatory. Native extension caches are specific to their runtime and ABI;
source builds require the host development SDK. Configure, compilation, and installation use the host tool search path
and ignore shell compiler, linker, and library-search overrides. macOS discovers the declared Homebrew dependencies
explicitly. Linux host caches distinguish distributions, versions, and variants while ignoring release display labels.
Distributions without a version use the full release record. Prepared containers use the installation paths selected
when the image was built. Build-recipe changes invalidate the compiled runtime cache without changing the pinned release.

Bundled artifact metadata covers Linux x64/arm64, Windows x64, and macOS arm64 for the declared native tooling. Windows
ARM64 is unsupported. Compilers, runtimes, and installed helpers use native architecture artifacts. GCC installation and
compatibility coverage support Linux x64 and arm64 only; Clang supports every declared native platform. This policy is
documented for both languages in [ADR-12](../workbench/decisions/ADR-12.md). Unlisted pins require a reviewed artifact
definition in `scripts/native-assets.json` (LLVM uses `scripts/llvm-assets.json`) or retained metadata from an earlier
verified installation. Managed pins never fall back to matching tools on the host `PATH`. Pins remain authoritative in
each root; artifact metadata records acquisition URLs, SHA-256 digests, upstream proofs, and explicit proof absence.
[Pinned trust material](../scripts/keys/README.md) records the verification authorities. OpenPGP verification requires
GnuPG; Linux runtime package extraction also requires binutils and XZ utilities.

Installation metadata is retained in Workbench's state directory. Updating the executable or pruning a disposable SDK
payload preserves the selected artifact's acquisition identity and verification inputs. A missing or incomplete managed
installation blocks execution with installation guidance. Platform prerequisites and explicitly selected runtime
managers retain their own installation responsibilities. A consuming project without a Node pin keeps Workbench's
running interpreter; an explicit compatibility run keeps its selected interpreter. Neither is discovered through the
host search path.

Node, Go, Maven, Ruby source, and Windows PHP downloads have official alternate endpoints where verified; these may
share upstream infrastructure and do not guarantee independent availability. GitHub-only artifacts such as LLVM and GCC
retain their declared upstream release source. Python, Rust, and project dependencies keep their package managers'
source selection rather than adding a separate Workbench mirror policy.

Artifact metadata may declare ordered `backupUrls` for the same pinned bytes, including separate backups for signed
checksum catalogs and detached signatures. Workbench tries a backup when a source is missing, rate-limited, unavailable,
or unreachable after its connection retries, using the same overall deadline. It reports the fallback and still requires
the original checksum and upstream authentication. Authentication failures, invalid proofs, checksum failures, and
interrupted body transfers stop acquisition. Backups never select another version or bypass a managed environment's
declared local sources. Backup locations appear in provenance but do not change installation identity: verified bytes,
required proofs, extraction policy, and build recipes remain authoritative.

When adding a language, commit the reference project, pins, native download metadata, and dependent checks together.
Run the bundle build before retaining each revision. If pruning changes the inventory, reconcile the affected entries in
the commit that introduced the pins.

Bundle builds automatically prune `scripts/native-assets.json` of tool/version entries no longer referenced by native
pins, compiler support configuration, bootstrap declarations, or implicit runtime dependencies. Every supported platform
entry for a retained version is preserved. The bundle gate rejects obsolete entries without modifying files; missing
required metadata fails before pruning. This maintains the shipped inventory and does not delete installed toolchains.
Python compatibility CI reuses the authenticated uv artifact installer with
`workbench tools install --path ROOT --tool uv`; uv continues to own Python acquisition and locked Python dependencies.

`--tool NAME` installs the selected package and its required package dependencies. It does not require unrelated
development tools. Installation then probes the selected executables using explicit package definitions: executable
paths, harmless arguments, and version-matching rules. These are shared with full toolchain checks. A package may supply
several executables (LLVM), or only libraries (the private LLVM runtime); its package name does not imply an executable
name. New executable tool packages need declared probes. Probes use the verified installation directly, allowing
contained upstream executable symlinks, and report execution or version failures separately from acquisition failures.

`--exclude-tool NAME` omits a tool from installation or inspection and can be repeated. It cannot be combined with
`--tool`; toolchain checks still enforce their required tools. Ordinary CI excludes the optional Miri installation; full
development setup includes it, and `--tool miri` installs it explicitly.

The bootstrap supplies launchers for nested package scripts too, preserving the selected package manager and Node
runtime without requiring a global package-manager installation.

CI caches package-manager bootstrap installations separately from native tools and project dependencies. Native cache
keys cover the selected artifacts, their authentication and extraction policy, trust material, and acquisition code.
Unused inventory entries do not invalidate those caches; bootstrap implementation changes do not invalidate native tool
caches. LLVM and GCC caches retain only the selected installation directories.

Workbench-managed toolchains live in `toolchains/` below the platform cache directory: `$XDG_CACHE_HOME/workbench`
(default `~/.cache/workbench`), `~/Library/Caches/workbench`, or `%LOCALAPPDATA%/workbench/cache`. Downloads share this
cache root. Absolute `WORKBENCH_CACHE_HOME` overrides it; `WORKBENCH_DATA_HOME` controls durable user records
separately. Rustup and uv retain their own documented storage locations and configuration; `rustup show home` and
`uv python dir` report them. CI explicitly places uv-managed Python installations in its cache too. Project cleanup
preserves shared toolchains. Clearing the toolchain cache requires `workbench tools install` again; network access may
be needed. Ordinary checks never download replacements. Verified patch replacements can retire obsolete owned
installations under the [automatic retention rules](#build-and-dependency-storage); other shared-tool deletion is
explicit. Existing installations in the former data directory are not moved automatically; reinstall into the selected
cache and preserve any installation still used elsewhere.

`workbench tools --path ROOT` reports expected installation paths and receipt status. This inspection does not rehash installed
files; explicit installation verifies filtered cache contents before reuse. Filtered LLVM installation streams the
authenticated archive without retaining it. When selecting archive inputs, prefer suitable upstream Zstandard archives.
The following sizes are decimal approximations of byte limits. LLVM 23's pinned Zstandard artifacts require an explicit
1.07 GB decompression-window cap; the default for other filtered artifacts remains 134 MB. Private staging uses the
installation filesystem; failures remove owned staging, and successful installations activate by atomic rename. Ordinary
tar downloads pass a bounded streaming preflight before platform extraction; ZIP files use lazy directory iteration and
bounded file streams. The default limits are 4.29 GB incoming, 25.8 GB decompressed, 4.29 GB retained, 1.07 GB per file,
65.5 kB per metadata entry, 100,000 entries, and a 30-minute acquisition or extraction deadline. Source checksums remain
mandatory independently of these limits. `workbench tools --json` exposes expected installation paths and acquisition
policy identities without downloading or rehashing tools. Filtered manifests bind retained content to the source,
filter, resource limits, proof identities, and trust digests. Changing those inputs selects a distinct filtered
installation and CI cache. Local integrity hashes do not replace publisher authentication.

Direct native extraction validates paths, entry types, duplicates, and links before their filesystem effects. Writes
cannot traverse links, and retained link targets must resolve inside the installation. Filtering does not bound archive
expansion, and private staging does not sandbox parsers; acquisition and extraction enforce their limits independently
of retained contents.

For filtered archives, incoming and retained content hashes are computed while streaming. Integrity manifests cover
retained paths, contents, permissions, and link targets. Compressed filtered-cache output is hashed as written; packing
preserves the integrity manifest and upstream proof bytes needed for offline revalidation against the selected trust and
artifact identity.

On Linux x64 and ARM64, the LLVM archive catalog selects any private runtimes required by the exact archive. The
retained LLVM 23.1.4 tools use the system libraries. Older archives still select ICU 70, with LLVM 21.1.8 and 22.1.8
also selecting the older libxml2 linker ABI from a pinned Ubuntu snapshot. These packages are verified through the
signed release catalog, pinned package index, and exact package digest. Debian runtime extraction retains the declared
library directory and copyright notices, excluding documentation links into separate packages. Native selection adds
their private library directories for LLVM. The local CI image authenticates its initial Node runtime before activation
and uses the same native tool installer afterward.

Linux toolchain image qualification and compiler compatibility jobs use `readelf` from binutils to report the library
names, symbol-version requirements, and embedded search paths of retained ELF components. The report identifies the
target, tool version, artifact digest, and retained installation. It includes cached shared libraries so reviewers can
follow dependencies such as LLD through libxml2 to ICU. Qualify every new native toolchain version on its supported
targets, including an updated archive published under the same version. For Linux LLVM, use the report and a
representative compile, link, and run on the supported host baseline to record `runtimeLibraries` for each new
archive. An empty list records that no private runtime is needed. Qualification requires this decision and maintenance
carries it forward only for identical archive bytes on the same target. Runtime checks cover features that load
libraries and plugins on demand.

For a pin change, save the previous `image-tool-probe native --inspect-abi` output and repeat the same probe with
`--compare-abi <log>`. The comparison reports new libraries and symbol versions per file against the prior platform,
version and archive digest. Select one baseline pin per tool and platform. Keep the new inspection with that pin's
qualification evidence. A clean comparison still requires testing the installed tools.

LLVM supplies the compiler and its tools, not a platform SDK. Linux needs system libc/C++ development headers and
libraries (for example, `gcc-c++` and `glibc-devel` on Amazon Linux); macOS needs Xcode Command Line Tools; Windows
needs Visual Studio C++ Build Tools and the Windows SDK. Clang uses an initialized developer environment; the `msvc`
selection constructs its own environment from the pinned toolset and SDK. Native selection removes inherited Guix/Nix
header paths when using installed LLVM. Select Guix/Nix explicitly when their SDK is intended.

GCC packages use the current Linux host's libc SDK and include multiarch search support for Debian and Ubuntu. Native
selection exposes the package's runtime libraries for executables built with that compiler.

The C/C++ references use vcpkg manifest mode. `.vcpkg-version` pins the tool checkout; `vcpkg-configuration.json` pins
the builtin registry baseline, available in that checkout for offline use. `vcpkg.json` declares dependencies. The C CLI
uses yyjson and C++ uses fmt. vcpkg additionally needs curl, zip, pkg-config, and the usual POSIX text utilities. Builds
acquire the pinned tool in the Workbench toolchain cache and use the selected compiler through a generated CMake
triplet. Sources use the Workbench download cache (or `VCPKG_DOWNLOADS`); build trees and installed libraries use the
root's selected build cache. vcpkg's standard binary cache is shared, keyed by compiler, triplet, recipes, and declared
ABI-relevant environment. `VCPKG_BINARY_SOURCES` can configure a remote cache. Baselines set version floors; use
explicit overrides when a dependency needs an exact exception. The C/C++ dependency-refresh skills cover both
declarations.

### Ruby gem publishers

During frozen installation Workbench checks the publisher evidence for each public registry archive in the lock.
For a signed gem, `workbench/gem-publishers.json` records the full archive name, the expected publisher workflow URI,
and the selected Sigstore bundle. `proof_sha256` identifies the UTF-8 bytes of that bundle in compact JSON form.
Review the upstream workflow and the selected bundle before adding the pin. The lock supplies the archive digest.
For a public archive without a publisher pin, an empty registry response records the absence of a Sigstore proof.

Workbench verifies the signature over the archive before Bundler installs it. The prepared bundle's
`.workbench-gem-authentication.json` reports the verified Sigstore publisher and the presence of an embedded
RubyGems signature independently. Native, Nix, and Guix preparation use the retained bundle for signed gems.

### CMake target selection

The shared C and C++ runner reads CMake's configured targets. Coverage includes the root project's executables and
shared or module libraries. Release verification and hardening use the installed executable, or the sole executable
when the project has no installation rule. Workbench follows the target's output name and directory.

Projects with several shipped executables can select one by target name in `workbench/quality.json`. Set
`cmake.release_target` for release checks or `cmake.coverage_targets` to select the binaries measured by LLVM.
The project's `scripts/release-verify.mjs` receives the directory containing the executable and checks its behavior.
Set `cmake.release_verifier` to use a different project verification script.
Projects using a different build system can configure their own check commands.

## Terminal presentation

Long help, including `--help-all`, uses a built-in pager when both input and output are interactive terminals. Space or
Page Down advances, Page Up or B goes back, arrow keys scroll, and Q or Escape exits. The terminal is restored on exit
or interruption. `--no-pager`, plain presentation, redirected output, and `TERM=dumb` print help directly.

Workbench supports a personal plain presentation preference for stable output and line-oriented interaction. Select it
for one command with `workbench --plain COMMAND` or `workbench COMMAND --plain`, for a shell session or Git hooks with
`WORKBENCH_PLAIN=1`, or persist it across projects with `workbench config set terminal.plain true`. This setting belongs
to the user, not tracked project configuration. Restore the saved default with `workbench config unset terminal.plain`.

The command flag overrides the environment, which overrides the saved preference. Use `--no-plain` to override an
enabled preference for one command. `WORKBENCH_PLAIN` accepts `1`/`true` and `0`/`false`; unset or empty uses the saved
preference. Plain presentation replaces screen redraws and spinners with stable messages, displays complete labels and
labeled table values, and uses numbered selections accepting ordinary lines of input. Enter continues; `cancel` cancels.
Deletion still requires explicit confirmation, and protected-record approval still requires a human in a terminal. Plain
review displays an uncolored diff without a pager.

Independently, a nonempty `NO_COLOR` suppresses Workbench's added color, including review diffs. The
[NO_COLOR convention](https://no-color.org/) documents this behavior. It does not change menus or progress presentation.
Plain presentation also suppresses color. Existing redirected-output and dumb-terminal fallbacks remain available;
`NO_COLOR` alone does not select them. Presentation preferences do not establish accessibility conformance; terminal and
assistive-technology behavior still needs assessment.

## Build and dependency storage

Workbench uses Git metadata for checkout locks and content-bound review receipts, user caches for reusable downloads,
and temporary directories for disposable staging. Verified collection originals live in the shared user cache under
`collections/`. Project cleanup preserves these objects for other checkouts. Local task queues and execution progress live in
restart-persistent state, separately from tracked task records and disposable caches.

The personal consuming-project index lives in `projects.json` below the platform state directory, independently of
disposable caches. `WORKBENCH_STATE_HOME` selects an explicit state directory. It records canonical checkout paths,
acceptance or decline, declared tool requirements, last successful selections, and explicit cache keeps.

`cache.auto_prune` is a personal boolean preference, enabled by default. Disable it with
`workbench config set cache.auto_prune false`. After successful native commit/CI checks, Workbench can retire obsolete
regenerable generations and installations superseded by a verified working patch release. Current registered pins,
compatibility profiles, last working selections, active work, retained results, and explicit keeps protect assets.
Missing or unreadable registered projects prevent uncertain shared-tool cleanup. Automatic cleanup preserves records,
experiment evidence, and retained logs; a maintenance failure reports separately from successful checks.
After a completed filesystem scan, successful gates reuse its retention decision until the earliest time an entry can
age out. If no entry can age out, reuse continues while the evidence stays the same. Pending operations, changed
evidence, and low free space trigger a fresh pass. Prepared images and managed stores also use their managers' live
state for cleanup.

Build fingerprints can also become obsolete without a toolchain update, for example after lockfile or build-option
changes. Automatic retention normally keeps two generations for each root, environment, CI target and tool selection:
the latest verified working generation and the most recent other attempt. It also ages off superseded generations unused
for seven days. Set `cache.max_generations` or `cache.max_age_days` globally to change these limits; zero disables the
corresponding limit. Both limits require a complete successful replacement gate. Current configured native variants,
active work, explicit keeps, the latest verified replacement and latest attempt remain protected. Retention uses owned
generation receipts and revalidates deletion under locks; it does not remove unmanaged Cargo targets or other legacy
directories. Host platforms retain independent generations. Older receipts without platform provenance remain available
for explicit reviewed pruning; new activity records that provenance for automatic retention.

Successful check results age out under `cache.max_age_days`, measured from the last fresh verification. This limit
is independent of check logs and human review receipts. Export reports to keep them beyond the cache lifetime.

Rust outputs can also accumulate inside a retained generation. Automatic pruning inspects verified, Workbench-owned
Cargo output and removes complete obsolete build units and completed incremental sessions. Both the unit-based layout
and the fingerprint-based layout produced by selected managed compilers are supported. The default limits are
`cache.rust_max_bytes=10000000000` per generation and `cache.rust_max_age_days=7`; zero disables the respective limit.
Usage metadata records observed changes and file access/modification times, so age ordering is approximate on
filesystems that do not record access times. The newest recent incremental session remains protected. Unrecognized
output, final unhashed executables and libraries, symlinks, and in-progress incremental sessions remain untouched; these
protections can leave output above the size limit.

Use `workbench cache prune --rust` for a fresh preview and `workbench cache prune --rust --apply` to apply the reviewed
selection. Manual cleanup is available when `cache.auto_prune=false`. Checks, development shells and cleanup share
ownership locks, including child-process cleanup after cancellation. This coordinates Workbench-managed execution; it
does not acquire Cargo's native locks or coordinate independently launched Cargo processes pointed manually at private
Workbench cache paths. User-selected `CARGO_TARGET_DIR`, project-local targets and legacy Rust caches are outside this
cleanup's ownership.

Successful container preparation and verification also retire superseded local prepared images. By default,
`cache.max_image_generations` retains one verified image per checkout, profile and platform; zero disables image
retention. Images required by accepted profiles, attached to containers, explicitly kept, or involved in active work
remain protected. Registry publications are retained. Development maintenance requests cleanup after applying updates;
changing pins or installing a replacement alone does not release the previous working toolchain before its checks pass.
Verified profiles also retain their required Workbench-owned builder generations. After all current profiles have
verified requirements, unused older builder volumes can be retired under ownership locks. Missing or stale profile
evidence, attached containers and explicit keeps prevent deletion. Cleanup rechecks references without walking Docker
payloads again; previewed sizes remain separate from deletion authority. Host package-manager stores are not claimed as
private Workbench builder caches. After successful assembly inside an owned Docker Nix/Guix builder, Workbench publishes
persistent GC roots for the builder runtime, selected profiles and prepared image archive, then invokes the manager's
garbage collector. Accepted profiles and explicitly kept images retain their roots. Unknown profile evidence preserves
older roots; only owned root generations can expire. Explicitly kept builder volumes and `cache.auto_prune=false`
disable this collection. Package payloads are removed by the manager according to reachability, and collection failure
preserves the prepared output. Collection can increase later downloads or rebuilding of unused build inputs. The
host-store preparation path does not run automatic GC on the user's shared host store.

Successful Docker builds also collect unused data through their dedicated BuildKit builder. `cache.max_age_days`
controls age-off, and `cache.buildkit_max_bytes` defaults to 10 GiB per builder; zero disables the corresponding rule.
Collection revalidates the daemon's ownership and preserves explicit builder keeps. These rules act on unused cache;
active and referenced resources remain protected by BuildKit. No global Docker prune is run. Managed image imports share
an engine lock and remove newly introduced transport tags after successful staging; preexisting source tags remain
available. Cleanup failure preserves the staged image and reports separately. Failed checks can also retire older unused
generations without recording replacement success; current and last-working generations remain protected. Cancellation
leaves this maintenance to the next operation.

Workbench only automatically removes verified archive installations and manager installations newly installed and
verified by Workbench. Existing Rustup/uv installations are available for explicit reviewed cleanup but are not claimed
for automatic deletion. Minor/major tool upgrades and package-manager download stores require manual cleanup.

Use `workbench cache --path ROOT` or `workbench cache prune --path ROOT` to select an existing build root shown in the
inventory. A shared workspace build root can serve multiple record subprojects and is cleared together. Project removal
also deletes eligible private caches through the reviewed workflow described in [adoption](adoption.md).

### Platform locations

Workbench follows [ADR-I](../workbench/decisions/ADR-0I.md). Linux uses the
[XDG Base Directory Specification](https://specifications.freedesktop.org/basedir/latest/) for configuration, data,
state/logs, cache, and runtime files, honoring defaults, absolute-path rules, lookup precedence, and runtime
protections. macOS uses `Library/Application Support`, `Library/Caches`, and `Library/Logs` under platform-resolved
locations; native preferences use the preferences API rather than arbitrary files in `Library/Preferences`. Platform
lookup must respect sandbox containers. See Apple's
[Library directory guidance](https://developer.apple.com/library/archive/documentation/FileManagement/Conceptual/FileSystemProgrammingGuide/MacOSXDirectories/MacOSXDirectories.html).
Windows uses [Known Folders](https://learn.microsoft.com/en-us/windows/win32/shell/knownfolderid), defaulting to
`LocalAppData` with a separate cache directory. `RoamingAppData` is reserved for deliberately roaming settings and data;
packaged applications use their application-storage APIs. Never derive locations from an assumed drive or profile path.

macOS and Windows use protected native temporary-directory and IPC facilities. Temporary storage cannot replace durable
state. XDG on these platforms is an explicit portable mode, not the default. Document service-specific locations and
explicit user roots separately; changing a preference does not migrate existing files.

### Diagnostics

Workbench diagnostic events have independent stderr and retained-file thresholds. `--log-level debug|info|warn|error`
selects stderr severity; `--log-file-level debug|info|warn|error` selects retained-file severity. Both default to
`info`. `--log-format text|json` selects stderr rendering, defaulting to `text`; retained events always use JSON. Flags
override `WORKBENCH_LOG_LEVEL`, `WORKBENCH_LOG_FILE_LEVEL`, and `WORKBENCH_LOG_FORMAT`, which override saved
preferences.

Set CLI preferences with `diagnostics.level` and `diagnostics.file_level`. The server uses `diagnostics.server_level`
and `diagnostics.server_file_level`, falling back to the corresponding CLI preferences when unset. `diagnostics.format`
applies to both. For example:

```sh
workbench config set diagnostics.server_level warn --scope global
workbench config set diagnostics.server_file_level info --scope global
workbench serve --log-level warn --log-file-level debug
```

A higher stderr threshold does not discard events selected for disk, including diagnostics relayed from workers. Human
explanations are separate from typed operation and outcome codes. JSON events have `version: 1`, `time`, `level`,
`operation`, `outcome`, `fields`, and optional `message`, `error`, and `omittedBytes`. Errors include names, messages,
available OS codes, and bounded causes; debug diagnostics can include stacks. Each event is bounded to 16 KiB, and
significant omissions are explicit. These records do not replace a command's structured stdout result or execution
report. Command progress, status summaries, and external-tool output retain their own presentation; `--log-format`
selects the Workbench event format rather than converting arbitrary child output to JSON.

Terminal events use one line per event and show their UTC timestamp, level, operation, and message. Request failures
include the recognized route, HTTP method, status, elapsed time, and request ID. Server startup and sign-in instructions
remain available as command output. Background servers inherit the same independent terminal and file thresholds.

CLI command failures wrap prose at 80 columns, or the terminal width when narrower. Longer errors separate the
command heading, a short explanation, affected items grouped by failure, and a recovery action with blank lines. Shared
rendering handles indentation and wrapping. Ordinary summaries omit opaque image tags and other lengthy diagnostic
details; inspect image references with `workbench development images --list` or use JSON diagnostics for complete
causes. Copyable values in detailed output, including paths, URLs, and quoted commands, remain intact. Source and caret
frames preserve their spacing and alignment. JSON events and retained structured records preserve their original fields
and messages.

Normal CLI commands and `workbench serve` retain structured diagnostics by default. Server startup reports its session
directory. It saves redacted copies of stdout and stderr emitted during the session alongside the structured events.
CLI saving is quiet, and failed commands identify the retained session. Help, completion, and internal workers do not
create separate sessions. Other CLI commands retain diagnostic events, and check output has separate logs.
Set `logs.cli_max_bytes=0` globally to disable new CLI histories. A zero `logs.cli_max_age_days` removes the age cutoff
while keeping the byte budget in force. Linux uses the Workbench XDG state directory's `logs/`. macOS uses
`~/Library/Logs/workbench/`; Windows
uses the Workbench local state directory's `logs/`. An explicit `WORKBENCH_STATE_HOME` selects `logs/` beneath that
directory. Saved sessions use `events.jsonl` with versioned JSON events, independently of the stderr rendering choice.
CLI executions live under `logs/cli/SESSION_ID/`, with one complete log per execution. Server starts live under
`logs/server/SESSION_ID/`, with ordered segments inside. Events and both output streams share the same rotation and
retention budgets. Server logs rotate at 100 MB of uncompressed output or after 24 hours, keeping events intact.
Rotation switches to the next segment before compressing the closed segment. Shutdown drains pending finalization.
Closed server segments can be pruned while the current segment remains active. Read all retained segments in order with:

```sh
workbench logs read /path/to/logs/server/SESSION_ID
workbench logs read /path/to/logs/server/SESSION_ID --stream stdout
workbench logs read /path/to/logs/server/SESSION_ID --stream stderr
```

`logs.compression` applies to diagnostic and check logs. Its default `auto` selects Node's native Zstd codec, or native
gzip when Zstd is unavailable. Explicit `zstd`, `gzip`, or `none` select that format. No external compressor is
required. Compression, verification, or publication failures preserve the plain source and report the failure; they do
not trigger another codec. Readers handle plain, `.zst`, and `.gz` histories regardless of the current preference.

Each log category has an independent retention budget. Defaults are:

| Setting                       |    Default | Meaning                                          |
| ----------------------------- | ---------: | ------------------------------------------------ |
| `logs.check_max_age_days`     |         30 | Completed check runs per checkout/root namespace |
| `logs.check_max_bytes`        | 1000000000 | Stored check log bytes per namespace             |
| `logs.cli_max_age_days`       |         30 | Completed CLI executions                         |
| `logs.cli_max_bytes`          |  250000000 | Stored CLI diagnostic bytes                      |
| `logs.server_max_age_days`    |         30 | Closed server segments                           |
| `logs.server_max_bytes`       | 1000000000 | Stored server diagnostic bytes                   |
| `logs.server_rotate_bytes`    |  100000000 | Uncompressed bytes per server segment            |
| `logs.server_rotate_hours`    |         24 | Time per server segment                          |
| `logs.prune_interval_seconds` |       3600 | Periodic diagnostic retention sweep              |

Except for `logs.cli_max_bytes`, where zero disables saving, zero disables the corresponding limit or timer. Budgets
count actual stored bytes, including compressed closed files and uncompressed active files. Retention removes the oldest
eligible complete units first; active, locked, explicitly kept, damaged, and uncertain evidence remains protected, as
does the newest complete unit. Budgets are soft when protected evidence exceeds them. Keeping a server session protects
all of its segments. Closed segments are independent retention units; CLI executions and check runs remain whole units.

Automatic diagnostic sweeps share the configured interval across sessions. Fresh sessions do not rescan the complete
history within that interval; changed retention settings trigger a fresh sweep. Manual cleanup always uses a fresh
inventory. Disabling new CLI histories does not itself delete existing logs.

Retention inventories every entry without directory-entry cutoffs. Larger inventories use disposable sorting files to
bound working memory and open files. Size-based decisions use the complete inventory, and deletion rechecks ownership,
protection, and measured contents. File reads protect owned completed logs from concurrent retention. A busy sweep
yields to the existing owner; damaged evidence is preserved and identified in diagnostics.

Logging policy is resolved at command or server startup; restart the server after changing its logging preferences.
Persistent write failures produce an immediate stderr warning, without stopping service operations. Buffer omissions and
additional issue counts remain explicit.

Retention runs at diagnostic startup and completion and when a server segment closes. While running, the server sweeps
CLI and server diagnostics hourly by default. Check runs apply their own retention after completion. Configure these
settings with `workbench config set NAME VALUE --scope global`; check age/size limits and compression can also have
checkout overrides. The former `logs.max_age_days`, `logs.max_bytes`, and `logs.compress` settings have been replaced;
update any saved preferences to the names above.

Help, configuration inspection, and shell completion do not create diagnostic sessions. Check-log cache pruning does not
remove persistent diagnostic sessions.

Interrupted sessions retain their active receipt and are exempt from automatic retention. Inspect one explicitly:

```sh
workbench logs inspect /path/to/session
workbench logs recover /path/to/session --digest REVIEWED_SHA256 --confirm-abandoned
```

Inspection is read-only and returns ownership, lock state, byte and file counts, and a digest of the observed evidence.
Recovery requires confirming that the producer has stopped and rechecks the exact evidence under a lock. It can retire
a verified abandoned lock. Live or uncertain locks prevent recovery. Older receipts or owners on another host remain explicitly unknown. The
confirmation requires checking that producer separately. Recovery retains the evidence, records that completeness is
unknown, compresses verified logs, and publishes completion without pruning other runs. It does not resume the original
command or repeat its effects. Inspect again after recovery before an explicit deletion:

```sh
workbench logs remove /path/to/session --digest NEW_REVIEWED_SHA256 --confirm-delete
```

Removal accepts only a reviewed completed run and refuses known live owners. No recovery or deletion happens while
inspecting logs. Existing logs are not rewritten merely because saved sessions now use JSON.

Logging excludes command arguments, environment dumps, form contents, browser session tokens, and document bodies.
Retained text redacts known credential values and common credential fields, and removes URL user information and
queries. Terminal diagnostics remove control sequences. Redaction cannot identify every secret an arbitrary tool might
print; avoid requesting credential dumps. Raw check output uses streaming backpressure. Diagnostic event sinks bound
buffering and report events omitted by backpressure or sink failures. Debug and persistent logging add collection and
I/O work; compare performance measurements under the same diagnostic settings.

### Test workers

The root Vitest suite uses all CPUs available to its job, with process isolation. Standalone Workbench runners and
direct test invocations default to the host's available CPU count. An explicit `execution.cpus_per_job` or
`WORKBENCH_CPUS` request takes precedence within an inherited `WORKBENCH_CPU_BUDGET`; multi-target local CI supplies
each worker's assigned limit. Ordinary checks do not inject a worker limit. No fixed worker cap applies. For example,
`WORKBENCH_CPUS=8 make test ROOT=.` allocates up to eight CPUs on a sufficiently large host. Test timing and coverage
requirements remain unchanged.

Check groups use `execution.max_jobs` for admission without reserving CPUs. With a limit of eight, up to eight ready
groups may run even while the root's coverage suite is active. Each tool retains its own parallelism unless an explicit
user or parent limit applies. This bounds active check groups, not the aggregate number of internal tool workers.

Long integration scenarios are grouped into independently scheduled test files for installation snapshots, cache inputs,
gate recovery, review policy, CI targets, and command entry points. Skill workflow, Git, planning, and rebase scenarios
share one suite. Shared fixture helpers create writable state separately for each test; process isolation also keeps
environment overrides and mocks local to each suite.

Keep protocol edge cases at their parser boundary and retain representative integration journeys for missing, partial,
and rejected results. Combine scenarios that repeat the same fixture and workflow while retaining their distinct
assertions. DOM fixtures close their windows after each test, including failed assertions. Do not enable in-file
concurrency for tests sharing process environment, mocks, listeners, or cleanup lists.

Subprocess coverage uses a dynamic work queue: available workers claim bounded report batches, then convert independent
scripts, with larger scripts admitted first. Processing capacity respects the CPU budget and available memory, allowing
approximately 2 GiB per worker. Every captured report is validated and merged; batching does not sample or omit reports.
`coverage/timings.json` records test, scan, conversion and cleanup durations separately.

Malformed subprocess reports fail collection. `coverage/collection-error.json` retains the failing report's size,
process and thread IDs, and available producer evidence: the owning test, constructor stack, and exit status. This
diagnostic excludes command arguments, environment values, and source contents. Producer metadata lives beside raw
reports in the disposable coverage workspace and is removed during cleanup; only the failing producer's evidence is
retained.

Release verification schedules independent installed-language starter journeys through a bounded work queue. Each
starter retains its command sequence and isolated project; failures stop new admission and drain active work before
removing temporary files. The suite also exercises packaged CI workflow setup and native preparation handoffs;
`node scripts/check-consumers.mts --hosting-only` selects these CI scenarios in a prepared checkout.

Execution settings are user preferences; Git-ignored `workbench/local.toml` can override them for one checkout.
`WORKBENCH_CPUS` and `WORKBENCH_MAX_JOBS` take precedence for an invocation. They are not tracked project options.

### Cleanup and external storage

`make clean` removes build outputs and test/tool caches from Workbench and all language references. `make distclean`
also removes dependency installations. Each reference supports the same targets from its own directory. Cleanup removes
this checkout/root's marked build directories across environments and toolchain revisions. Both preserve the checked-in
bundle, source files, lockfiles, dependency download caches, installed toolchains, unrelated Cargo targets, and Nix/Guix
stores. Gates sharing a checkout wait for the active gate, including configured cleanup runs. Cleanup still refuses to
remove a root's build state while another operation owns it.

Cleanup executes configured commands on the working checkout, without toolchain probes, dependency setup, or managed
containers. `make release ROOT=.` prepares `dist/workbench`, a runnable copy excluding local settings, dependencies, and
generated caches. The examples with a `release` role prepare release artifacts under the selected distribution directory,
defaulting to `dist/`. Rust selects executable artifacts from Cargo's build report.

Build outputs and dependency installations stay in gitignored project directories by default: Cargo `target/`,
TypeScript `build/`, C/C++ and Go `build/`, Node `node_modules`, and Python `.venv`. Package-manager download caches
retain their native locations in local storage mode. Release artifacts use `dist/` locally or `dist/` within the owning
external build-cache generation. CI reports remain in `coverage/` in either mode. Coverage intermediates use the
selected build storage. Workbench removes its raw V8 dumps and merge inputs after processing, including on failure;
`coverage/` retains the test results and final reports.

Prepared release artifacts are regenerable products, including after their publication elsewhere. External storage
selection applies to them alongside other build products; `workbench cache` includes their size under builds.
`make clean` and cache pruning remove them, while `make distclean` additionally removes project dependencies.
Preparation is explicit through `make release` or `workbench artifact build PROFILE --kind release`. Full CI runs configured release
preparation and verification without publishing. Ordinary commit gates do not prepare releases.

Cache inspection groups check logs and successful gate results with their owning checkout under `CHECKS`. Normal pruning
removes both along with build products; `--dependencies` additionally removes installed dependencies. Pruning refuses
active runs and preserves directories whose ownership cannot be established.

`workbench paths` reports the selected root's `WORKBENCH_DIST_DIR`; pass `--toolchain NAME` when inspecting a named
compiler/runtime profile. `workbench artifact build PROFILE --kind release --json` reports the retained artifact and
the generation that owns it. Recipes may use `WORKBENCH_RELEASE_OUTPUT` to select a specific
staging directory; otherwise adapters use `WORKBENCH_DIST_DIR`, then fall back to project-local `dist/` when running
independently. Changing storage preference leaves existing artifacts in their previous locations; regeneration and
cleanup are explicit.

For network checkouts or a separate build disk, opt in once in **global user configuration**:

```sh
workbench config
workbench config set storage.external true
workbench config get storage.external
# Optional: choose a different external storage root.
workbench config set storage.root /mnt/fast/workbench
workbench config unset storage.root
```

`workbench config` shows one `OPTION | VALUE | SCOPE` table combining global defaults/preferences, human-managed project
options, and ignored local overrides. Each row shows the overriding configuration scope, or `default` when no file
declares the value; the source file paths follow the table. Values, including arrays and tables, are shown completely
and wrap only when needed to fit the terminal width; `workbench config get OPTION` prints one raw value without table
layout. Files that do not yet exist are marked. Agent-managed `automation.toml` is separate. `<unset>` means that scope
makes no declaration. `get` prints the configured value, including an applicable local override; `--scope global`,
`--scope project`, or `--scope local` inspects that file alone. Outside a project, inspection shows global options
without initializing a project.

`set` infers global scope for storage settings and project scope for project options; use `--scope local` to override
storage preferences or `checks.environment` in ignored `workbench/local.toml`. Local storage settings override global
preferences; tracked project configuration cannot specify machine storage. `unset` removes an optional declaration;
required project fields must be set explicitly. Values are validated before saving. Arrays use TOML syntax, for example
`workbench config set ci.operating_systems '["linux", "macos"]'`. Inspection creates no files. Unknown options, invalid
values, and options in the wrong scope are errors. The first release uses personal configuration schema 1.
Its filename is `config.toml`. Releases that share a schema share preferences. A release introducing settings an older
reader cannot interpret uses a new schema file, such as `config-v2.toml`, in the same directory. Older pinned
projects continue to read and edit their own schema's file.

Schema 1 locations:

| Platform | Global configuration                                                                      |
| -------- | ----------------------------------------------------------------------------------------- |
| Linux    | `$XDG_CONFIG_HOME/workbench/config.toml`, defaulting to `~/.config/workbench/config.toml` |
| macOS    | `~/Library/Application Support/workbench/config.toml`                                     |
| Windows  | `%LOCALAPPDATA%/workbench/config.toml`                                                    |

`WORKBENCH_CONFIG_HOME` overrides the Workbench configuration directory and must be absolute. The opt-in file contains:

```toml
[storage]
external = true
# root = "/mnt/fast/workbench"
```

External storage defaults to `$XDG_CACHE_HOME/workbench` (or `~/.cache/workbench`) on Linux,
`~/Library/Caches/workbench` on macOS, and `%LOCALAPPDATA%/workbench/cache` on Windows. `storage.root` overrides that
location for builds, dependency installations, and the shared pnpm package store; tool installations and other download
caches are separate. The root must be outside the checkout. Ignored local storage overrides take precedence over global
settings. Separate namespaces identify canonical checkouts (including worktrees), language roots, environments,
toolchain/lock inputs, and build modes.

With external storage enabled, prepared Haskell, Nim, OCaml, and Racket dependencies belong to the checkout's build
generation. They appear under Dependencies in cache inspection. Shared downloads can be reused to prepare another checkout.

Local CI puts its source snapshot and job checkouts in `local-ci/` under the resolved external storage root.
When external storage is disabled, local CI uses the Workbench cache. The local CI plan prints the scratch
location. Container check jobs can use detached Git worktrees of the disposable snapshot. Prepared images use
this layout when the guest and host user and group IDs match. Jobs that require a private runtime, submodule
metadata, or a container-side copy use independent checkouts. Shared image preparation scratch follows
`WORKBENCH_CACHE_HOME`. Docker and system package-manager stores follow their own storage configuration.

Workbench's own Vitest configuration uses the selected build directory for its transform caches, including when
invoked directly outside a Workbench shell. Coverage keeps its modules in run-owned scratch. Source setup uses a
temporary installation of the locked package manager to prepare the regular dependency cache.

`workbench paths --path examples/languages/rust` prints the selected locations without creating them. `--shell` prepares
storage and prints shell exports; `--direnv` also prints watches for personal/project settings and the tool inputs used
in build identity. The two output modes are mutually exclusive. Both export paths only and do not select or install
tools. Language-specific exports apply only to languages registered at the selected root; nested examples do not add
their controls to the repository root. Languages sharing one root receive their combined controls. Checks and
`workbench shell` use the same storage controls.

[Opt-in direnv setup](adoption.md#optional-direnv-integration) generates hooks per build root so interactive commands
receive the matching paths without loading another root's environment. Common shell settings can be shared explicitly;
each root loads its own `.envrc.local`. Existing personal settings are preserved. Direnv watches changes to storage
preferences and tool inputs; an explicit Workbench shell retains its storage selection until reopened. Use the matching
Workbench shell for managed environments. Plain commands outside a configured environment retain their native defaults.

Activation uses the installed Workbench and its cached Node runtime. Run `workbench --version` to prepare the runtime
or install the project executable pin before running `direnv reload`. If the tool cache is busy, activation stops
after a short wait and can be retried once maintenance finishes.

The project-owned `.pnpmfile.cjs` starter uses pnpm's `updateConfig` hook to apply these storage settings before direct
`pnpm add`, `pnpm update`, and `pnpm install` commands write packages. Keep this file when copying a TypeScript,
JavaScript, or React example into an integrated project. It uses the pinned Workbench executable, preserves paths
exported by managed sessions, and fails if integration or storage configuration is invalid. Without Workbench
integration, it leaves pnpm's defaults intact. Local storage remains available through `storage.external = false`.

The hook prevents accidental checkout-local installations; explicitly ignoring or replacing it bypasses that protection.
Existing adopted projects copy the starter and compose its `updateConfig` hook with any existing pnpm hooks rather than
overwriting them. pnpm records the hook's checksum in its lockfile; after adding or changing the hook, run
`pnpm install --lockfile-only --no-frozen-lockfile` and review the lockfile change before resuming frozen installs. A
project without the hook must run dependency-changing commands inside its matching Workbench shell.
`workbench check --role setup --path ROOT` restores the configured layout from the existing lockfile and removes a
previous local virtual store only after successful installation.

| Language   | External storage control                                                                                                                                                        |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Rust       | `CARGO_TARGET_DIR`; ordinary `cargo clean` removes the selected target.                                                                                                         |
| C/C++      | CMake build directories for each mode, including vcpkg output.                                                                                                                  |
| Go         | Explicit `go build -o`; Go's shared compilation and module caches retain native defaults.                                                                                       |
| TypeScript | Staged compiler output preserves package metadata and Node resolution. pnpm's per-root virtual store is external; local `node_modules` contains links and small metadata files. |
| JavaScript | Source-preserving staging retains package boundaries and Node resolution; pnpm storage follows the TypeScript layout.                                                           |
| Ruby       | Bundler installs native gems under the selected runtime ABI in external dependencies; verified bootstrap gems and shared archive downloads use external caches.                 |
| PHP        | Composer keeps application and tool installations separate under external dependencies; archive downloads and ABI-specific Xdebug builds are cached externally.                 |
| Java       | Maven compiles and packages in an isolated build directory; its shared repository stays under `<storage.root>/downloads/maven` and verifies the committed SHA-256 index.        |
| Python     | `UV_PROJECT_ENVIRONMENT` selects an external environment; setup maintains a `.venv` link for editors. Bytecode, check caches, and package-build intermediates are external too. |

Vitest's transformed-module cache uses the selected build directory during Workbench checks and shells, separately from
Vite's cache. Run direct development commands inside a Workbench shell to retain the selected tools, storage, and build
ownership. Coverage runs keep their module caches with the disposable source snapshot and remove them after the run.
Without that environment, standalone test commands use their ordinary local cache defaults.

Native Rust commands preserve an explicitly supplied `CARGO_TARGET_DIR`; native checks receive it only when the project
includes it in `checks.pass_environment`. Otherwise external storage supplies Workbench's isolated default. Managed
Nix/Guix commands keep their environment-specific target directory. Workbench does not load `.envrc` implicitly:
activate the consuming project's environment explicitly, for example
`direnv exec /path/to/project cargo build --locked`. A caller-selected target remains caller-owned and is outside
Workbench's automatic build-cache pruning.

In external storage mode, pnpm's shared package store lives at `<storage.root>/downloads/pnpm`; with the default Linux
location, this is `~/.cache/workbench/downloads/pnpm`. `PNPM_CONFIG_STORE_DIR` selects it for Workbench commands and
shells. Nix, Guix, and Dev Container execution expose the same cache where external storage is enabled. Project virtual
stores remain separate under `<storage.root>/dependencies`. Keeping both on the same filesystem allows pnpm to share
package files using hard links instead of copying between filesystems. `clean` and `distclean` preserve the shared
store; use `pnpm store prune` from the configured shell for explicit cache maintenance. Existing stores remain untouched
when changing storage preferences, preserving caches used by other projects.

Setup installs from existing locks at the new locations before replacing the local Python environment or removing the
former local pnpm virtual store. Python environments are recreated at their final paths because scripts embed absolute
paths. Turning the setting off and rerunning setup restores local installations. External Node dependencies require
pnpm's isolated linker; Python uses uv. Editable Python metadata may remain beside source.

`make clean` removes owned build products and reports while preserving dependencies. `make distclean` also removes the
selected root's dependency installations across environments. Shared download caches and installed tools are preserved.
Native tools retain their own locking; avoid cleanup during direct tool commands. Previous custom storage roots remain
untouched until selected again for cleanup.

### Inspect and prune caches

```sh
workbench cache                         # This checkout and shared Tools
workbench cache --all                   # All checkouts and Tools
workbench cache --checkout /path/to/project  # One checkout, including a removed checkout
workbench cache --checkout tools        # Shared Tools only
workbench cache --checkout images       # Locally prepared Docker images
workbench cache --registry              # Published images through configured registry management
workbench cache --json                  # Ownership, paths, versions, and protection reasons
workbench cache --fresh                 # Remeasure selected filesystem caches
workbench cache --local                 # Coordinator only
workbench cache --all --local           # All coordinator checkouts
workbench cache --worker build-arm      # One authorized SSH alias
workbench cache prune --worker build-arm # Preview idle transfer blocks and other eligible caches
workbench cache prune                   # Select projects and confirm; preview outside a terminal
workbench cache prune --dependencies    # Also select installed project dependencies
workbench cache prune --checkout tools  # Select and confirm shared-tool cleanup
workbench cache prune --checkout images # Select local images; preserves GHCR copies
workbench cache prune --registry        # Explicitly select registry deletion; preserves local images
workbench cache prune --all --apply     # Delete all preview candidates, including unprotected shared tools
```

The ordinary cache commands include workers authorized for inspection in the current checkout.
`--all` selects all configured workers within their authorized scope. Each SSH account independently
authorizes inspection and cleanup. `--local` skips SSH. A named worker excludes coordinator storage.
Compare each host's measured and reclaimable bytes, protected items and unknown sizes. A shared block
store appears once. The grouped preview uses the same selection as the Caches page. Confirm once in
a terminal or use `--apply` to execute a fresh preview. If a worker disconnects, review a new preview
before retrying. Cleanup reports cache bytes separately from changes in free space. Dedicated checkout,
registry and cache-type commands target the coordinator.

Use `workbench cache prune --buildkit-cache` to preview unused data in running, owned BuildKit builders.
`--apply` frees that cache while keeping the daemon and its volume registration. Use
`workbench cache prune --abandoned-preparations` to inspect incomplete Nix and Guix generations. Add `--apply` to
release a verified partial generation. For a completed generation waiting for an image receipt, follow the
preparation command shown in the preview.

Cleanup previews separate the estimated bytes in selected filesystem caches from Docker image footprints. Two
checkouts can own the same tag. A checkout-specific preview identifies the other checkout and profile holding it.
Select the tag under Images to prune it across its owners. Other tags can retain the same image, and distinct images
can share layers, so Docker's logical size is not an estimate of freed space. Managed Nix and Guix previews identify
the profiles sharing a store. The package manager determines which paths removing a root actually frees.
Removing a tag releases its checkout claims while retaining verification and store-pin evidence. If another checkout
later prepares the same image, its new claim identifies the current owner.

For each checkout, `workbench cache --all` shows the recorded path, registration, last recorded use, estimated
selectable bytes and count of protected entries. The estimate includes installed dependencies when selectable.
An unregistered path may belong to a moved project or an offline disk. Check the location before selecting it.
Interactive pruning leaves those paths unselected. Use `--checkout PATH` to target one or `--all` to select every
checkout explicitly when applying a noninteractive cleanup. Shared tools, Docker images, manager stores and
external Cargo targets are accounted for separately.

The table treats shared installations as a virtual **Tools** project, with language groups as subprojects. C/C++ tools
share a group; Node covers JavaScript and TypeScript, and common helpers appear under `build-tools`. Totals use the same
layout as checkout caches. JSON includes individual versions, installation identities, paths, and protection reasons.
Tools always use their manager's installation location, independently of project build-storage preferences.

`workbench cache` reuses persisted filesystem measurements by default and prints their measurement time, or the oldest
and newest times when they differ. Missing sizes are unavailable; invalidated sizes retain their previous estimate and
are marked stale in JSON. Add `--fresh` to remeasure the selected filesystem caches and save the results. Locked caches
remain measurable; their locks continue to prevent deletion. Concurrent changes can invalidate a scan, preserving the
previous estimate until a later measurement succeeds. Size metadata publication and deletion are coordinated separately
from directory walking: a long scan does not hold up cleanup, and a scan finishing after deletion cannot recreate the
cache. While deletion owns a cache, measurement retains the previous estimate or leaves an unknown size unmeasured.
Proven abandoned local accounting locks are recovered; uncertain ownership remains an explicit error. Automatic
retention defers busy caches until a later maintenance run.

`workbench cache prune` always uses a fresh filesystem analysis before preview or confirmation. Measurement has no fixed
elapsed timeout and can be cancelled; active build caches are retained. Measurement does not authorize deletion, and
cleanup always rechecks current ownership and references. Multi-checkout cleanup processes independent owners
separately and reports any groups it could not finish. A joint deletion that would release tool references
checks the entire selection before removing any of those results. Disposable checks record their newly created
generations in build storage. After an interruption, automatic maintenance can reclaim them once their owner
has exited and no active or uncertain user remains.

Owned cache deletion first records an operation outside the payload and retires that payload on the same filesystem.
Interrupted removal retains its receipt until cleanup finishes. A replacement at the original path is preserved. Before
reusing a destination, Workbench finishes verified pending cleanup or discards identified incomplete staging files.
Ordinary installation failures remove their staging files; failures during that cleanup retain both causes and the
recovery evidence. Interrupted installers that may still have external writers require inspection and explicit
confirmation. Package-manager uninstalls and retained logs keep their own lifecycle and retention rules.

`workbench cache` and the browser's **Caches** page list incomplete operations and uncertain cache entries with paths,
reasons, and available size estimates. Unknown ownership does not hide an entry or authorize automatic deletion. Use
`workbench cache recover PATH` to inspect one entry, then `--apply` to finish verified cleanup. Uncertain files instead
require `--confirm-delete DIGEST` with the digest from that inspection. The browser offers the same operation through a
cleanup preview and confirmation. Both interfaces recheck the selection and refuse known active work. Automatic pruning
resumes verified pending cleanup when enabled; disabling automatic pruning does not disable recovery before an asset is
reused.

Operation receipts live in `.workbench-cache-operations/` beside the affected cache generations or installations.
Successful operations remove their receipts and empty grouping directories. Discovery reads receipts and saved sizes; it
does not walk payloads. Receipts are synchronized before destructive mutation; directories are synchronized where the
platform supports it. Windows provides process-interruption recovery without a directory-fsync power-loss guarantee.

Workbench-owned prepared images appear as a separate **Images** group, initially unchecked in general cleanup.
Assemblies whose verification failed are included for cleanup, and availability distinguishes them from verified images.
Images attached to any Docker container, or covered by an active preparation lock, are unavailable for removal.
Workbench rechecks ownership and container references before deleting a local image tag without force. This includes
stopped containers; no Workbench option overrides that protection. Inspect them with `docker ps -a`, remove the
containers you no longer need, and rerun cleanup. `docker container prune` removes all stopped containers, including
those unrelated to Workbench, so review them first. The ignored local catalog retains its history, including published
digests, after deletion. Filesystem estimates, owned builder-volume estimates, and logical image sizes are reported
separately. Image-tag deletion does not promise a byte saving: Docker may share layers across images and retain
build-cache references. Confirmation lists image tags separately from filesystem and builder-volume estimates. Workbench
deletes only its owned image tags and builder volumes; `docker system df` shows Docker's remaining usage. `--registry`
deletes selected published images through the configured management adapter and does not make local cleanup more
aggressive.

Prepared-image recipe builds and local CI image assembly use a dedicated BuildKit builder per checkout, Docker engine,
and pinned BuildKit version. Its persistent volume appears in **Container builders**, alongside managed Nix/Guix stores.
BuildKit state and images loaded into Docker can retain separate copies of layers. Workbench uses a private Buildx
configuration and leaves your selected builder unchanged. Docker Buildx with the `docker-container` driver is required;
the pinned BuildKit image is pulled on first use.

Deleting a BuildKit entry stops and removes only its owned daemon container and state volume, including its build cache
and cache mounts. Active Workbench builds, changed resource identities, and other containers using that volume prevent
deletion. Failed or interrupted setup retains an ownership receipt for recovery. Removing the builder does not remove
prepared images, and removing image tags does not remove builder cache. Labeling imported images and materializing Guix
account files use a temporary, never-started Docker container, avoiding any shared build cache. Editor-managed and
ordinary unprepared Dev Container workspace builds retain the upstream CLI's Docker behavior. Old shared/default Docker
build cache remains outside Workbench's ownership and is never pruned by Workbench.

`--registry` selects published images instead of local cleanup. GHCR uses the GitHub CLI's authentication: inventory
needs `read:packages`; deletion also needs `delete:packages` and package administrator access. Docker login continues to
control normal image pulls and pushes. Registry cleanup offers only Workbench's prepared-image tags and preserves
versions with unrelated tags. GitLab management removes only selected prepared-image tags. Both recheck selected
identities before deletion; neither infers supersession or expires published images automatically. Review the selection
for older checkouts still used by other developers. GHCR does not provide image sizes in this inventory. Registry
management is limited to the configured GHCR and GitLab adapters; other registries retain ordinary availability checks,
pulls, and pushes. See [registry capabilities](ci-hosting.md#registry-capabilities) for authentication, management
bindings, and GitLab tag deletion.

Outside a configured project, inspection and pruning default to all checkouts and Tools. In a terminal, the selector
separates **Projects** from **Shared tools**, with Select all/none and a deletion confirmation. Tools shows removable
size and count separately from pinned size; fully pinned Tools remains visible but disabled. Selecting or deselecting
project results immediately updates tool eligibility and the confirmation's deletion count. Busy project caches are
shown as unavailable. Tools starts unchecked unless explicitly selected with `--checkout tools`.

Use Tab on a project or Tools to open its subprojects or language groups. Up/Down moves and Space toggles a row. Enter
within a group returns to its parent; Enter at the top level shows confirmation below the selection. Parent checkboxes
show partial selection. Selecting a parent includes all its available children; individual children can be selected
without adding command options.

Selecting a project recursively includes every root, environment, and CI target; selecting Tools includes every eligible
shared installation. There is no recursive option. Escape, Ctrl-C, or declining confirmation removes nothing.
Noninteractive and `--json` invocations preview all candidates unless `--apply` is supplied; `--apply` bypasses the
selector. During deletion, terminals show a spinner, completed/total item counts, the current item, and elapsed time.
Redirected output prints start and completion summaries; `--json` remains structured output only. Ctrl-C stops further
removals after the current operation settles and releases its locks. An explicit checkout path excludes Tools; `tools`
is the virtual selector (use an absolute path or `./tools` for a real checkout with that name).

Project caches include build products, saved successful check results, and retained check logs. Installed project
dependencies require `--dependencies`. Inside a project, `--all` uses its storage preference; outside one, the user
preference applies. Project-local build directories remain the responsibility of `make clean` and `make distclean`.

Shared-tool pruning inspects Workbench's marked native installations, Rustup toolchains, and uv-managed Python. Active
Workbench commands and retained cached results protect their tools. Project pins and manager defaults do not create
permanent protection. Removing a cached result releases its tool references automatically; selecting both that result
and Tools removes them in one cleanup. Keeping a result preserves the tools it references, even if its original checkout
is gone or has changed configuration. Empty workspace preparation and logs alone do not pin SDKs.

The user-state `cache-tool-references.json` index records exact tool requirements with owned cached results. Pruning
refreshes it automatically from the results that still exist. There are no retain/forget commands or project lifecycle
registrations. Inspection does not write the index. Invalid ownership or unreadable reference metadata preserves tools
and reports the cause.

Pruning rechecks ownership, active commands, and retained-result references under locks before deletion. Workbench
shells and installers hold active leases for their selected tools; proven-dead local leases are reclaimed during
pruning. Rustup and uv remove their own installations. Nix/Guix stores, system packages, custom linked Rust toolchains,
unowned paths, and shared package downloads remain under their owning tools' control. Direct tool commands and external
shells do not hold Workbench leases; finish those before pruning. Installing a replacement alone does not authorize
automatic removal; its configured checks must establish a working replacement.

Directory names retain checkout/root hashes; the table groups full checkout paths, relative roots, and local CI targets.
Projects with the same base name remain distinct, and ownership receipts permit inspection after a checkout is removed.
`--checkout` cannot be combined with `--all`. Approximate sizes use decimal kB, MB, and GB; disappearing files are
silently skipped. Numbers align right and units align left, separated by one space. Multirow projects have a subtotal,
with a rule above it starting after the checkout column; a full rule separates projects. Unowned directories, redirected
paths, and mismatched receipts prevent deletion. After pruning dependencies or tools, run configured setup before direct
commands.

The supplied Dev Container descriptors forward the host checkout path even when opened directly in an editor. Older or
custom container runs without this setting may appear under their guest mount path, such as `/workbench`. Workbench does
not guess which host checkout owns those older caches; select their reported path explicitly when pruning them.

## Safe distribution output

Workbench distribution packaging builds in a private sibling directory and validates that tree before renaming it into
place. Outputs inside the source checkout must be beneath `dist/`; custom external output locations are also supported.
Only a previous output carrying the packager's ownership receipt can be replaced. An older unmarked directory must be
reviewed and moved or removed explicitly. Failed preparation preserves the prior output. This receipt identifies a
regenerable output; it is not a publisher signature.

Microsoft toolset pins name installed toolset directories; SDK pins name the selected SDK version. Servicing may update
files under those directories. Each native operation resolves one SDK descriptor and fingerprints the full selected
compiler binaries, headers, runtime libraries, SDK headers/libraries, and SDK tools. That identity separates build and
vcpkg cache reuse after servicing, including STL or Windows library changes. Discovery uses the operation's supplied
host environment and reports missing components without installing or updating Visual Studio globally.

### Review large native ZIP toolchains

When refreshing a large ZIP such as the Windows GHC distribution, first verify the publisher evidence and SHA-256.
Run `node scripts/inspect-tool-zip.mjs --sha256 DIGEST --strip COUNT ARCHIVE` on that download. Use the recipe's strip
count. Compare the retained bytes, largest entry, entry count and longest relative name with the extraction limits and
available installation prefix. The report measures directory metadata. Actual installation still bounds the streams.
Review any required limit change for the specific pinned asset before refreshing the catalog.

### Inspect a stalled installation

A lock timeout reports the directory and observed owner state. Use `workbench cache recover PATH` for inspection.
On Linux with procfs available, an owner receipt also distinguishes a live writer from an unrelated process that reused
the same PID. Inconsistent or inaccessible identity information cannot authorize automatic removal. Preserve ambiguous
locks until you have established that no installation or preparation owns them.

### Inspect idle service activity

Use isolated registrations for four disposable checkouts. Compare the idle hub, the projects listing and one or four
open project streams. Let initial indexing finish, hold the streams open and inspect file observations and child Git
processes alongside the service metrics. Count children that finish during the interval. A later process snapshot can
miss them. Read syscall counts describe logical activity. Use mount statistics when investigating remote storage.

Linux profiling reports the main process's logical bytes and calls in `processIO` when procfs is readable. For an
idle comparison, use the same registered checkouts and server build for each sample. On Linux, attach
`strace -f -c -e trace=%file,read,pread64,execve -p PID` to a disposable server after warm-up and stop the trace
after the same interval with each set of tabs. Trace output can itself affect timing.

For test runs, `WORKBENCH_PROFILE_COVERAGE=1` adds suite overlap and the longest suite spans to `timings.json`.
Index zero of `millisecondsByActiveSuites` measures time between the first and last reported suites when none was
active. Gaps can include worker startup, module loading and fixture setup. Compare them with collection and conversion
times before changing worker budgets.
