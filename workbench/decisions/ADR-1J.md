---
summary: Signed Zig distributions, offline package trees, and safety-checked installed commands.
---

# ADR-1J: Zig

Install the native compiler and its standard library together. Verify the archive digest and the publisher's Minisign
signature before unpacking it. A compiler found on the user's search path can have a different build API or standard
library. Use the selected environment's compiler for package preparation, formatting, tests, and installation.

Commit the package manifest with Zig content hashes. Fetch the entire graph, including lazy dependencies, without
running the project's build script. Verify the prepared tree before exposing it to checks. Build in system mode against
that tree so an incomplete graph fails even on a machine with a warm developer cache. A package hash identifies the
included files after unpacking. It cannot authenticate the original transport archive or identify known vulnerabilities.
The advisory check needs a feed that maps those identities to affected releases.

Run the project's own test step with safety checks enabled. Exercise the command as well as its library, and run the
relocated, safety-optimized command separately. Report test outcomes without a line percentage. Zig can omit an uncalled
function from the test executable entirely. A trace of executable addresses would then omit the function from the
denominator and overstate coverage.
