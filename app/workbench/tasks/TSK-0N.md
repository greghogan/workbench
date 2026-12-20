---
status: Accepted
---

# TSK-N: Add Lua language support

## Review summary

Add Lua as a Workbench language. A developer can run `workbench language init lua` to seed an application or use
`workbench init --adopt --language lua` with an existing rockspec. The starter declares its Lua series, freezes its
LuaRocks dependencies, and builds an installed command that runs without the source checkout or a user-wide LuaRocks
tree.

### Runtime and dependencies

Use PUC-Lua 5.4 and LuaRocks. Lua 5.4 provides a common starting point for the formatter and rock ecosystem. Prepare the
native interpreter and development headers from the verified Lua source distribution. Reuse Workbench's C compiler
selection and installations. For Nix and Guix, select the compiler through the pinned package environment. The reference
includes an external rock, and a separate fixture exercises a C extension.
[Lua source and checksums](https://www.lua.org/ftp/) ·
[Lua 5.4 build instructions](https://www.lua.org/manual/5.4/readme.html) ·
[LuaRocks rockspec format](https://github.com/luarocks/luarocks/blob/main/docs/rockspec_format.md)

### Platform and check coverage

Qualify native Linux x64, Linux ARM64, macOS ARM64, and Windows x64, plus Nix and Guix on both Linux architectures. Use
StyLua, Luacheck, the Lua compiler's syntax check, Busted, and LuaCov for line coverage. Count shipped files that the
tests never load before enforcing a coverage floor. OSV does not list a LuaRocks ecosystem.
[StyLua](https://github.com/JohnnyMorganz/StyLua) · [Luacheck](https://github.com/lunarmodules/luacheck) ·
[Busted](https://lunarmodules.github.io/busted/) · [LuaCov](https://github.com/lunarmodules/luacov) ·
[OSV ecosystems](https://google.github.io/osv.dev/data/)

## Delivery checklist

- [x] Prepare pinned Lua and LuaRocks and a verified, repeatable installation path for the locked rock graph on native
      and managed environments.
- [x] Deliver the Lua definition, starter, reference checks, and native and managed packages. Qualify the target matrix
      and document the Lua policy and supported checks.

## Implementing-agent detail

- Verify the Lua and LuaRocks sources before execution. Pass the selected C toolchain and the built Lua interpreter,
  headers, and library explicitly to LuaRocks. Use that toolchain for Lua and the reference C extension and verify that
  the installed module loads with the packaged interpreter. Keep dependency resolution independent of user-wide module
  trees and arbitrary executables on PATH. Compiler selection follows workbench:ADR-12.
- Treat the rockspec as the dependency declaration and `luarocks.lock` as the exact version graph. Retain each source
  archive's identity, URL, SHA-256 and available publisher evidence in the Workbench dependency inputs. Validate the
  graph against those inputs before using a local LuaRocks tree. Reuse Workbench's verified archive acquisition and keep
  source verification separate from per-target preparation. Bind cached installations to the runtime, compiler when
  needed, platform, and lock contents. Keep runtime dependencies separate from test and analysis tools.
  [LuaRocks installation options](https://github.com/luarocks/luarocks/blob/main/docs/luarocks.md)
- Discover Lua roots without executing rockspecs. Resolve ambiguous roots through explicit adoption. Use the selected
  repository and local tree in Linux checks with networking disabled. Derive Nix and Guix environments from their
  package recipes and use the same verified dependency input identities as the native profile.

## Verification

- Initialize and adopt a Lua project. Exercise pure Lua and a compiled rock. Check cold preparation, cache reuse, and a
  relocated checkout. Reject changed source archives, a missing graph member, and a module prepared for a different
  runtime or target.
- Run the negative formatting, lint, syntax, and test cases. Verify coverage includes exercised lines, missed lines, and
  an untouched shipped module without counting third-party rocks.
- Run reference checks on all eight targets and verify the installed command from a separate directory with global
  LuaRocks trees unavailable. Verify the Nix closure and Guix archive on both architectures in offline containers. Bring
  any unsupported target or gate to review with the qualification results.

## Implementation account

LuaRocks preparation preserves dependency groups, stages only reviewed archives, and binds each installed tree to the
selected interpreter ABI, compiler, and inputs. The Linux qualification uses a namespaced pure-Lua rock and a C
extension. It exercises dependency-group separation, cache reuse, missing input rejection, and distinct trees for two
Lua 5.4 ABIs. The alternate interpreter rejects a C module built for the other ABI.

The Lua starter uses the verified LuaRocks tree in the same check suite as the reference. LuaCov reports covered and
missed executable lines in the application modules and counts shipped modules that Busted never loads. Scoped checks
mount the verified prepared trees read-only. The native release includes its interpreter and runtime rocks. Its command
and entry point come from the project’s release layout. The launcher finds packaged Lua modules and native rocks after
relocation. Runtime and test trees share toolchain and lock inspection during preparation. The Nix closure and Guix
package use the same source locks and run the installed command with networking disabled.
