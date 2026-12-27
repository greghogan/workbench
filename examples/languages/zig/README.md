# Zig reference

The counter treats runs of ASCII whitespace as separators. The command expects a single text argument and writes a
JSON object with the word count. It prints usage to standard error and exits with code 1 for any other argument count.

Use the compiler in `.tool-versions`. Run `zig build test` for the library and command tests, then `zig build` to install
the executable in `zig-out/bin`. Run `zig-out/bin/workbench-count "one two"` to print `{"words":2}`.

Workbench prepares the package graph from `build.zig.zon` before running the build. To add a remote package, commit
its Zig content hash and rerun preparation. Execution uses the verified package tree in system mode with private
compiler caches. Keep dependencies that use relative paths inside the project's declared check inputs.

The release installs the command under `bin` with runtime safety enabled. Copy the unpacked directory to a compatible
machine to run it without the compiler.
