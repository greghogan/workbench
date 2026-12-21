---
status: Approved
---

# TSK-P: Add Elixir language support

## Review summary

Add Elixir as a bundled Workbench language. Developers can initialize a Mix starter or adopt an existing Mix project,
prepare locked Hex dependencies, and use Workbench for formatting, compilation, tests, coverage, and release
verification. The reference application is a small command-line program with a tested library and a locked runtime
dependency.

### Runtime and target coverage

Qualify all eight target combinations. Use Elixir 1.19 and Erlang/OTP 28 as the common reference baseline. Keep the
exact native pins in executable configuration. Select maintained compatible patches and verify the required assets
before choosing the native pin. The initial reference should also work with newer Elixir and OTP pairs that satisfy its
declared requirements.

| Target             | Proposed Erlang/OTP source                                                                                                                          | Elixir and Mix source                                       |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------- |
| Native Linux x64   | Verified upstream source. Use a Hex Bob binary only if its distribution and ABI match the target.                                                   | Verified upstream archive built for the selected OTP major. |
| Native Linux ARM64 | Same source policy, qualified on ARM64. Hex Bob offers ARM64 builds for selected Ubuntu releases.                                                   | Verified upstream archive built for the selected OTP major. |
| Native macOS ARM64 | Erlang Ecosystem Foundation ARM64 archive with a pinned digest. Use verified upstream source when the archive cannot meet the runtime requirements. | Verified upstream archive built for the selected OTP major. |
| Native Windows x64 | Official Erlang/OTP x64 ZIP staged in Workbench's tool cache.                                                                                       | Verified upstream archive built for the selected OTP major. |
| Nix Linux x64      | Erlang/OTP 28 from the pinned Nix package set.                                                                                                      | `beam.packages.erlang_28.elixir_1_19` at the current pin.   |
| Nix Linux ARM64    | Same pinned package set evaluated and built for ARM64.                                                                                              | The same Elixir attribute evaluated for ARM64.              |
| Guix Linux x64     | `erlang` 28.5.0.8 from the pinned channel.                                                                                                          | `elixir` 1.19.7 from the same channel.                      |
| Guix Linux ARM64   | Same pinned channel evaluated and built for ARM64.                                                                                                  | The same Elixir package evaluated for ARM64.                |

The current Nix pin provides Elixir 1.19.7 with OTP 28.5.0.9. The pinned Guix packages declare both Linux architectures
for Elixir, Erlang/OTP, and Rebar3. Confirm the actual build and execution on each target before marking it supported.
If qualification requires changing the existing pins or verification rules, bring that specific change back for review.

### Checks and release

Use `mix format --check-formatted`, strict compilation with warnings treated as errors, and ExUnit. Use Mix's OTP line
coverage to report executable-line counts for shipped application modules and enforce a project-owned floor. Measure
modules even when a test never loads them. Keep live Hex advisory checks separate from ordinary prepared execution. Run
offline Linux checks after preparation, with the normal Workbench execution policy on macOS and Windows.

Use a project-defined Mix release and exercise a documented reference command from the relocated package. Native
packages include the selected Erlang runtime and declare their OS, architecture, ABI, and any system-runtime
prerequisite. Use the corresponding closure or store-backed package for managed outputs. Verify each artifact with the
matching target runtime and without the original source checkout or dependency cache.

## Delivery checklist

- [x] Provide pinned Elixir and Erlang/OTP runtimes and verified Hex preparation for locked Mix projects.
- [ ] Ship the Elixir starter and reference checks, qualify the eight targets, and document the supported release
      profiles.

## Implementing-agent detail

Reuse Workbench's language registry, tool catalog and verification receipts, acquisition and check input groups, and
artifact profiles. Detect conventional `mix.exs` roots from files during adoption. Keep project setup and checks owned
by the consuming project. Bind prepared inputs to `mix.exs`, `mix.lock`, resolver settings, the selected OTP and Elixir
pair, the Mix environment, and the target. Put Hex, Mix, dependency, and build state in the configured Workbench
storage.

Use the locked Hex archive checksums and trusted registry metadata. Pin verified Hex and Rebar3 bootstrap inputs when
required by the dependency graph. Keep the lock unchanged during frozen preparation. Verify the inputs before they can
run project or dependency compilation, and require locally prepared inputs for ordinary execution. Test a Mix dependency
and a Rebar3-built dependency using the same locked preparation. Keep release staging and cache publication within
Workbench's existing validation and recovery paths.

Add an Elixir language ADR describing the runtime and dependency authorities and required checks. Document the runtime
compatibility of native release outputs alongside the existing language matrix. Use normal focused CI groups for hosted
native targets and the existing offline managed preparation paths for Nix and Guix.

## Verification

- Initialize and adopt a Mix project, including a non-root Mix project scope. Confirm the selected pinned versions are
  used in a fresh environment with another runtime on `PATH`.
- Verify cold and warm frozen preparation, rejection of a missing or altered locked input, and separate preparation
  after an OTP or target change. Verify that ordinary checks use those prepared inputs without changing the lock.
- Exercise formatting, compilation, ExUnit, documentation, and coverage. Confirm that a missed executable line and an
  untouched shipped module contribute to the coverage counts, and that a failing test makes the gate fail.
- Run the reference and live advisory paths on their configured targets. Build the release on each supported target and
  verify its relocated command, with no source checkout or development dependency store. Exercise Windows paths with
  spaces and verify Linux native and managed releases offline.
- Verify that the support matrix follows the configured target records and that every advertised cell has qualification
  evidence for that environment and architecture.

[Elixir installation and compatible OTP builds](https://elixir-lang.org/install/) ·
[Hex Bob binaries](https://github.com/hexpm/bob) · [macOS Erlang/OTP archives](https://github.com/erlef/otp_builds) ·
[Erlang/OTP archives](https://www.erlang.org/downloads.html) ·
[Pinned Nix BEAM package set](https://github.com/NixOS/nixpkgs/blob/c555305170f8bdcc9d420912c04cdf3d6d61d08c/pkgs/top-level/beam-packages.nix)
· [Mix release runtime requirements](https://hexdocs.pm/mix/Mix.Tasks.Release.html) ·
[ExUnit and line coverage](https://hexdocs.pm/mix/Mix.Tasks.Test.html#module-coverage) ·
[Hex advisories](https://hex.pm/docs/dependency-policies)

## Implementation account

Connected preparation uses Mix's frozen resolver and the signed Hex registry. Managed environments reuse the same locked
sources through their fixed-output inputs. Rebar3 writes to the build directory, which keeps the verified dependency
tree reusable. The reference includes both a Mix-built dependency and a Rebar3-built dependency.
