# Zig reference

## Starter checks

The counter treats runs of ASCII whitespace as separators. The command expects a single text argument and writes a
JSON object with the word count. It prints usage to standard error and exits with code 1 for any other argument count.

Use the compiler in `.tool-versions`. Run `zig build test` for the library and command tests, then `zig build` to install
the executable in `zig-out/bin`. Run `zig-out/bin/workbench-count "one two"` to print `{"words":2}`.

Workbench prepares the package graph from `build.zig.zon` before running the build. To add a remote package, commit
its Zig content hash and rerun preparation. Execution uses the verified package tree in system mode with private
compiler caches. Keep dependencies that use relative paths inside the project's declared check inputs.

Zig's `--system` mode also enables optional system integrations by default. When adopting a build that can choose
between a bundled dependency and a system library, set an explicit default in `b.systemIntegrationOption`. Declare
any required system libraries in the build environment.

Before distributing your own package, choose a unique package name in `build.zig.zon`. Remove the example fingerprint,
run `zig build`, and use the new fingerprint suggested by the compiler. Keep it stable for subsequent releases.

The release installs the command under `bin` with runtime safety enabled. Copy the unpacked directory to a compatible
machine to run it without the compiler.
