---
status: Approved
---

# TSK-Q: Add Racket language support

## Review summary

Add a headless Racket CS starter and allow Workbench to adopt a Racket package with `info.rkt`. The reference should
contain a small command, a tested library, and a locked external package. Developers can install the pinned runtime,
prepare the locked packages, run checks, and build an archive with a command that runs after relocation.

### Runtime and packages

Use [Minimal Racket CS archives](https://download.racket-lang.org/releases/9.3/) as the native starting point. Qualify
Linux x64 and ARM64, macOS ARM64, and Windows x64 with the official archives and a compatible host ABI. Use Racket 9.3
from Nix and Guix on both Linux architectures. Allow managed CI to narrow a single environment by architecture while
retaining native coverage. Verify the upstream archive digests and available publisher evidence before installation.

Use `info.rkt` for package requirements and a project-owned lock for exact external packages. Prepare an isolated Racket
package scope from a verified local catalog. Keep bundled runtime packages tied to their Racket release. See the
[Racket package commands](https://docs.racket-lang.org/pkg/cmdline.html).

### Checks and releases

Check formatting with [raco fmt](https://docs.racket-lang.org/fmt/), use package compilation and the applicable
[raco review](https://pkgs.racket-lang.org/package/review) rules, and run RackUnit through `raco test`. Use
[Cover](https://docs.racket-lang.org/cover/basics.html) to account for shipped source, including unexecuted modules and
code exercised by the command. Confirm which advisory feed can match the actual locked Racket packages before enabling
an advisory gate. Document any gap in the Racket ADR.

Use [raco exe and raco distribute](https://docs.racket-lang.org/raco/exe-dist.html) for native packages. Use the
existing Nix closure and Guix portable profile workflows for managed releases.

## Delivery checklist

- [x] Allow a language root to select architectures separately for each managed CI environment.
- [ ] Deliver the Racket starter, locked preparation, checks, and release profiles for the supported targets.

## Implementing-agent detail

Discover package roots from their files. Evaluate `info.rkt` during prepared package operations. Pin each external
package to its registry identity and resolved archive or source revision. Retain SHA-256 and available publisher
evidence, including for check tools. Preserve the package manager's catalog checksum and verify the exact archives it
consumes, including locally repacked archives. Give preparation only the verified local catalog and a Workbench-owned
package scope. Keep compiled packages separate by runtime and target and ignore user package and collection paths during
checks.

Use the existing language registry, prepared inputs, and artifact profiles. Add a Racket ADR for the runtime and package
authorities, applicable checks, and any limits established during qualification.

## Verification

- Initialize a starter and adopt a nested Racket package. Confirm the selected Racket and package scope take precedence
  over another installation and user packages.
- Verify cold acquisition, warm reuse, and Linux offline checks. Change or remove a locked package archive and verify
  rejection before package installation.
- Detect formatting drift, compilation errors, and a failing assertion. Confirm coverage accounts for a missed branch
  where applicable, an untouched shipped module, and the command exercised from a separate process.
- Verify the relocated command on every supported native and managed target without the original checkout or development
  package scope. Include a Windows path with spaces and offline Linux verification.
- Record target evidence before updating the language support matrix. Bring any unsupported target or required check
  back for review with the qualification result.

## Implementation account

CI selects Linux architectures separately for each language root and managed environment. This lets a project qualify a
target in Nix while the corresponding Guix package is unavailable, or vice versa, without reducing native coverage.
