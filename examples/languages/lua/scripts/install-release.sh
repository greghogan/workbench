#!/bin/sh
set -eu

output=$1
shell=$2
archive_root=$3
runtime=$(command -v lua)
work=$(mktemp -d)
trap 'rm -r "$work"' EXIT

# The managed builders fetch the same source rock authenticated by the lock.
set -- "$archive_root"/luarocks/argparse-*.src.rock
if [ "$#" -ne 1 ] || [ ! -f "$1" ]; then
    printf '%s\n' 'The Lua release expects one locked argparse source rock.' >&2
    exit 1
fi
unzip -p "$1" '*.zip' > "$work/argparse.zip"
mkdir -p "$output/bin" "$output/app" "$output/share/lua/5.4"
cp src/*.lua "$output/app/"
cp scripts/launch-release.lua "$output/launch.lua"
unzip -p "$work/argparse.zip" '*/src/argparse.lua' > "$output/share/lua/5.4/argparse.lua"
test -s "$output/share/lua/5.4/argparse.lua"
cat > "$output/bin/workbench-count" <<WRAPPER
#!$shell
exec '$runtime' -E '$output/launch.lua' main.lua 5.4 "\$@"
WRAPPER
chmod +x "$output/bin/workbench-count"
test "$(cd "$work" && "$output/bin/workbench-count" 'one two' three)" = 3
install -Dm644 LICENSE "$output/share/licenses/workbench-lua/LICENSE"
