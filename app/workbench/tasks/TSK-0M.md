---
status: Approved
---

# TSK-M: Add Raku language support

## Review summary

Add Raku as a separate Workbench language. A project declares its Raku language edition, pins its tools, and checks and
installs from verified inputs. Provide a starter and a reference application that uses JSON::Fast and verifies the
installed command from outside the source tree.

Support native Linux x64 and ARM64, macOS ARM64, and Windows x64, plus Nix and Guix on both Linux architectures.

### Runtime and dependency choices

Use Raku 6.d, the language edition that determines which syntax and language features the project can use. Pin the
native Rakudo compiler release independently. Use the signed Rakudo distributions on Linux x64, macOS ARM64, and Windows
x64. On Linux ARM64, build MoarVM, NQP, and Rakudo, then install the bundled Zef from the signed Rakudo Star source. Nix
and Guix use their existing environment pins. [Rakudo downloads](https://rakudo.org/downloads/) ·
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

A formatting check requires a formatter that preserves source, including comments and heredocs. Raku dependency advisory
coverage is unavailable through OSV. [RakuAST](https://docs.raku.org/type/RakuAST.html) ·
[OSV data sources](https://google.github.io/osv.dev/data/)

## Delivery checklist

- [x] Prepare pinned Raku toolchains and locked dependencies. Support verified offline installation into an owned
      repository and qualify the preparation paths on the intended targets.
- [ ] Deliver the Raku language definition, starter, reference checks, installed-command verification, and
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
- Run the reference checks on all eight targets and update the support matrix from those results. Run the installed
  command with the source directory outside the working-directory and module search paths.
- Verify the Nix closure and Guix relocatable archive on Linux x64 and ARM64. Run the installed command from each
  archive in a clean container with networking disabled.
- Check coverage candidates against a reference with an exercised line, a missed branch, and an untouched shipped file.
  Enable a coverage floor only after accounting for all three.

## Implementation account

Native acquisition verifies signed Rakudo releases and builds the signed Rakudo Star sources on Linux ARM64. The
installer qualifies Rakudo and Zef after relocating the runtime. Perl and Raku share PAUSE catalog verification.

Raku prepares its exact locked dependency graph in a private repository. The cache identity includes the selected Rakudo
and Zef, target and lock inputs. Tests verify dependency identity, resolution order and archive validation.

Signed OCI transfers recognize image identities from both Docker image stores. Managed Guix release builds use the
output owner's numeric account so they can run under the runner's own UID.
