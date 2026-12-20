#!/bin/sh
set -eu

output=$1
lua=$2
shell=$3
inputs=$4
case $(uname -m) in
    x86_64) platform=linux-x64 ;;
    aarch64) platform=linux-arm64 ;;
    *) echo "Unsupported Lua build architecture" >&2; exit 2 ;;
esac

mkdir -p "$output/bin" "$output/share/luarocks"
tar -xzf "$inputs/lua-tools/luarocks.tar.gz" --strip-components=1 -C "$output/share/luarocks"
unzip -q "$inputs/lua-tools/stylua-$platform.zip" -d "$output/bin"
for command in luarocks luarocks-admin; do
    cat > "$output/bin/$command" <<WRAPPER
#!$shell
export LUA_PATH='$output/share/luarocks/src/?.lua;$output/share/luarocks/src/?/init.lua;;'
exec '$lua' '$output/share/luarocks/src/bin/$command' "\$@"
WRAPPER
    chmod +x "$output/bin/$command"
done
