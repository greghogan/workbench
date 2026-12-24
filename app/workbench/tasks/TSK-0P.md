---
status: Accepted
---

# TSK-P: Add Elixir language support

## Review summary

Add Elixir as a bundled Workbench language. Developers can start a Mix project or adopt an existing Mix root, prepare
locked Hex dependencies, and use the same Workbench workflow for checks and packaging. The reference application counts
whitespace-delimited words and exercises both a Mix dependency and an Erlang dependency built by Rebar3.

### Runtime sources

Use Elixir 1.19 and Erlang/OTP 28 as the reference baseline. Pin the exact native versions in
[the reference configuration](../../../examples/languages/elixir/.tool-versions). Each native target uses the same
[upstream Elixir ZIP built for OTP 28](https://github.com/elixir-lang/elixir/releases/tag/v1.19.7). Nix and Guix select
both runtimes through their pinned environments.

| Environment                | Runtime source                                                                                                                                          |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Native Linux x64 and ARM64 | Build OTP from the [upstream source archive](https://www.erlang.org/downloads.html).                                                                    |
| Native macOS ARM64         | Use the [Erlang Ecosystem Foundation OTP archive](https://github.com/erlef/otp_builds).                                                                 |
| Native Windows x64         | Use the [upstream OTP ZIP](https://www.erlang.org/downloads.html).                                                                                      |
| Nix Linux x64 and ARM64    | Use the [pinned Nix BEAM package set](https://github.com/NixOS/nixpkgs/blob/c555305170f8bdcc9d420912c04cdf3d6d61d08c/pkgs/top-level/beam-packages.nix). |
| Guix Linux x64 and ARM64   | Use Elixir and Erlang from the [pinned Guix channels](../../../channels.scm).                                                                           |

### Checks and releases

Check formatting, compile with warnings treated as errors, and run ExUnit. Use
[ExUnit line coverage](https://hexdocs.pm/mix/Mix.Tasks.Test.html#module-coverage) to count executable lines in all
shipped application modules, including modules tests never load. Enforce the project's coverage floor in the native
coverage gate. Run [live Hex advisory checks](https://hex.pm/docs/dependency-policies) separately from prepared checks.

Verify a [Mix release](https://hexdocs.pm/mix/Mix.Tasks.Release.html) by running its command after relocation. Native
archives bundle OTP and require a compatible host and system libraries. Nix exports a closure and Guix packages a
relocatable profile. The [reference guide](../../../examples/languages/elixir/README.md) explains runtime requirements
and how to run the packaged command.

## Delivery checklist

- [x] Provide pinned Elixir and Erlang/OTP runtimes and verified Hex preparation for locked Mix projects.
- [x] Ship the Elixir starter and reference checks, qualify the eight targets, and document the supported release
      profiles.

## Implementing-agent detail

Register Mix roots through the bundled language registry so initialization and adoption use the same project model. Keep
the Mix project and its checks project-owned. Verify native runtime inputs through Workbench's tool catalog and record
the selected runtime and acquisition rules in workbench:ADR-1E.

Resolve dependencies from `mix.lock` without changing it. Use the locked checksums and signed Hex registry metadata
during connected preparation. Pin the Hex bootstrap and verify Rebar3 when the dependency graph needs it. Stage the same
locked sources through the fixed-output inputs for Nix and Guix.

Bind reusable preparation to the Mix project and lock, resolver configuration, runtime pair, Mix environment, and
target. Keep verified dependency sources in Workbench storage and direct compilation output, including Rebar3 output, to
the build directory. Run ordinary checks with Hex offline and apply Workbench's Linux network isolation. Use the
existing artifact profiles to stage and verify releases.

## Verification

- Exercise starter initialization and adoption of an existing Mix project below the repository root. Confirm that a
  different runtime on `PATH` does not override the selected pins.
- Exercise cold and warm preparation, rejection of missing or altered locked inputs, and separate preparation after a
  runtime or target change. Confirm that checks reuse prepared inputs and preserve the lock.
- Exercise formatting, strict compilation, and ExUnit, including doctests where present. Confirm that a failing test
  fails the gate and that missed lines and untouched application modules count toward coverage.
- Run the reference checks and the separate live advisory checks on their configured targets. Verify the relocated
  release command without the original checkout or development dependency cache. Exercise Windows paths with spaces and
  verify Linux native and managed releases offline.
- Check the support matrix against the configured target list and retain qualification evidence for each target.

## Implementation account

Native Linux builds OTP from the authenticated upstream source. The macOS archive has publisher attestation evidence.
The Windows OTP ZIP and the Elixir ZIP use the pinned release digests recorded in the native asset catalog.

Connected Mix preparation uses the frozen resolver and the signed Hex registry. Nix and Guix prepare the same locked
sources from their fixed-output inputs. Scoped checks read the reusable source tree through a read-only mount and
compile in separate output directories. Coverage counts executable lines in a shipped module that the tests never load.

The consumer checks exercised starter creation and adoption. The reference checks, live Hex advisory checks, and
relocated releases passed on all eight targets. The Windows release ran from a path with spaces.
