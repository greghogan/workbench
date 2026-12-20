---
summary: Lua runtime declarations, verified LuaRocks locks, and portable checks and packages.
---

# ADR-1C: Lua

Declare the Lua series in the rockspec. Pin the native Lua and LuaRocks versions independently. Build the native Lua
interpreter and development headers with the selected C compiler under workbench:ADR-12. Nix and Guix select the
interpreter and compiler through their pinned environments.

Use the rockspec for dependency requirements and `luarocks.lock` for exact versions by dependency group. Retain the
archive URL, SHA-256, and available publisher evidence for each source. Verify any separately published rockspec and
source archive before assembling a local source rock. Install the graph from a local repository, keeping test tooling
out of the runtime installation. Bind compiled modules to their interpreter ABI, compiler, and target.

Use StyLua, Luacheck, the Lua compiler's syntax check, and Busted. Include untouched application files in LuaCov line
coverage and exclude third-party rocks. Verify the installed command from outside the checkout. The support matrix
tracks the development and check targets.
[OSV's covered ecosystems](https://google.github.io/osv.dev/data/#covered-ecosystems) omit LuaRocks.
