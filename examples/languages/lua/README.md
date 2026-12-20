# Lua reference

The reference counts words with Lua 5.4. LuaRocks dependencies are pinned by their version and source archive checksum.

## Workbench workflow

```sh
workbench tools install
workbench prepare
workbench check
workbench check --role release
```

## Starter checks

`workbench check --role format-write` formats Lua source. `.luacheckrc` sets the lint policy for Lua and Busted.
Native Linux x64 can run the same Busted suite with `workbench check --role coverage`, which writes a compact
summary under `coverage/`. The release role reads `release-layout.json` and places the command, Lua runtime, and application modules under `dist/lua`.
