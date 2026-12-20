# Lua reference

The reference counts words with Lua 5.4. LuaRocks dependencies are pinned by their version and source archive checksum.

## Native build and run

```sh
workbench tools install
workbench prepare
workbench check
workbench check --role release
```

The release places the command, Lua runtime, and application modules under `dist/lua`.
