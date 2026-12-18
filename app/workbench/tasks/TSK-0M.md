---
status: Approved
---

# TSK-M: Add Raku language support

## Review summary

Add Raku as a separate Workbench language. A project declares its language level and distribution metadata, pins its
tools, and checks and installs from verified inputs. Provide a starter and a reference application that uses JSON::Fast
and verifies the installed command from outside the source tree.

Target native Linux x64 and ARM64, macOS ARM64, and Windows x64, plus Nix and Guix on both Linux architectures. Record
each combination in the support matrix once the reference passes.

### Runtime and dependency choices

Use Raku 6.d and pin the native Rakudo release independently. Use the signed Rakudo distributions on Linux x64, macOS
ARM64, and Windows x64. Build MoarVM, NQP, and Rakudo, then install the bundled Zef from the signed Rakudo Star source
on Linux ARM64. Nix and Guix keep their existing environment pins. [Rakudo downloads](https://rakudo.org/downloads/) ·
[Rakudo Star source](https://rakudo.org/downloads/star/)

Keep Raku distribution metadata in `META6.json` and exact external archive identities in `raku.lock.json`. Zef installs
the checked local graph. The reference uses the PAUSE-signed checksum catalog for JSON::Fast.
[Zef](https://github.com/ugexe/zef) ·
[Distribution metadata](https://docs.raku.org/language/distributions/configuration-structure)

### Analysis tools

Run Rakudo's compiler checks and the built-in `Test` module. MoarVM logs exercised lines. An executable-line coverage
gate also needs an inventory of untouched modules and entry points. Bytecode annotations provide a candidate inventory,
and compile-time and generated annotations need qualification before they count toward a floor.
[MoarVM::Bytecode](https://github.com/lizmat/MoarVM-Bytecode)

The formatter candidates lack an established source-preserving round trip for this language level. OSV's published
coverage does not include the Raku ecosystem. Review the resulting format and advisory gaps before accepting delivery.
[RakuAST](https://docs.raku.org/type/RakuAST.html) · [OSV data sources](https://google.github.io/osv.dev/data/)

## Delivery checklist

- [x] Prepare pinned Raku toolchains and locked dependencies. Support verified offline installation into an owned
      repository and qualify the preparation paths on the intended targets.
- [x] Deliver the Raku language definition, starter, reference checks, installed-command verification, and
      supported-target matrix. Package the reference for Nix and Guix and verify the exported commands offline. Document
      the platform and check policy in a Raku ADR.

## Implementing-agent detail

- Verify each native artifact against an approved signer and pinned digest before extraction. Build the source release
  in owned directories, omit shipped precompilation artifacts, and verify the installed runtime and Zef after
  relocation.
- Lock runtime, build, and test dependencies, including the transitive graph. Record the name, version, authority, API,
  archive locator, SHA-256, and available publisher evidence. Check the extracted distribution metadata against the
  locked identity and use the same archive digests in the native, Nix, and Guix environments.
- Install with Zef's local path services and without an online resolver. Isolate user repositories and precompilation
  state. Bind prepared modules to Rakudo, MoarVM, the target and the lock. Disable precompilation during checks so
  Rakudo can read source from a read-only checkout. Use the prepared repository explicitly when running under Guix.

## Verification

- Verify cold preparation, warm reuse, offline checks on Linux, and execution after changing the checkout or cache path.
  Reject altered archives, missing or ambiguous transitive dependencies, and a mismatched runtime receipt.
- Run the reference checks with the supported Nix and Guix pins on both architectures and on native macOS and Windows.
  Run the installed command with the source directory outside the working-directory and module search paths.
- Verify the Nix closure and Guix relocatable archive on Linux x64 and ARM64. Run the installed command from each
  archive in a clean container with networking disabled.
- Check coverage candidates against a reference with an exercised line, a missed branch, and an untouched shipped file.
  Enable a coverage floor only after accounting for all three.

## Implementation account

Native Linux x64 and the pinned Nix and Guix x64 environments passed the reference gate, including execution through the
installed launcher. The Linux x64 source-build rehearsal installed Zef from Rakudo Star and ran both after relocating
the runtime. Cold native preparation reverified the PAUSE catalog from cached inputs with networking disabled and ran
the checks with a read-only checkout. The dependency fixture installed a transitive graph, reused it after a checkout
relocation, and rejected an altered archive.

The hosted native Linux ARM64, macOS ARM64, Windows x64, and Nix ARM64 reference gates passed, including the
installed-command check. The Rakudo Star installer selects the versioned compiler sources and bundled Zef. It validates
the archive layout and extracts only that selection, excluding unrelated distributions bundled with Rakudo Star.

Guix ARM64 passed three complete offline reference gates using the published image's Guix runtime after checking its
channel against the project pin. A fresh host run prepared the dependencies but encountered a Zef segmentation fault
during the installed-command check.

The packaged consumer walkthrough passed project creation, adoption, and the behavior-check failure case on native Linux
x64 and ARM64. The Nix closure and Guix relocatable archive passed verification in isolated containers without the
source checkout or host stores.

MoarVM bytecode annotations identified the missed branch and executable code in an untouched module and command.
`Code::Coverable` and `Code::Coverage` counted 12 candidate lines on both runs with those files named explicitly. The
report marked six lines hit on the cold run and five on the warm run. The difference was a `BEGIN` body that ran during
cold precompilation. The coverage tools also failed to load with precompilation disabled. A coverage floor needs an
explicit inventory of shipped code and consistent treatment of compile-time locations.
[Code::Coverable](https://github.com/lizmat/Code-Coverable) · [Code::Coverage](https://github.com/lizmat/Code-Coverage)

Raw RakuAST deparsing dropped comments. The `rakufmt` prototype edited the source in place, preserved fixture comments
and heredoc content, and passed a second format check. The formatted reference passed with identical test output. The
prototype compiles the source while parsing it. [rakufmt](https://github.com/ugexe/Raku-rakufmt)
