#!/bin/sh
set -eu

output=$1
shell=$2
archive_root=$3
repository="$output/share/workbench-raku"
work=$(mktemp -d)
trap 'rm -r "$work"' EXIT
dependency="$work/source"
export HOME="$work/home"
mkdir -p "$dependency" "$HOME" "$repository" "$output/bin"

# Both managed builders expose the exact reference lock archive as a fixed input.
set -- "$archive_root"/raku/*.tar.gz
if [ "$#" -ne 1 ] || [ ! -f "$1" ]; then
    printf '%s\n' 'The Raku release expects one locked distribution archive.' >&2
    exit 1
fi
tar --strip-components=1 -xf "$1" -C "$dependency"
runtime=$(command -v raku)
"$runtime" - "$repository" "$dependency" <<'RAKU'
my ($path, $dependency) = @*ARGS;
my $repo = CompUnit::Repository::Installation.new(:prefix($path));
for $dependency.IO, $*CWD -> $source {
    $repo.install(Distribution::Path.new($source), :!precompile);
}
RAKU

cat >"$output/bin/workbench-count" <<WRAPPER
#!$shell
export RAKULIB='inst#$repository'
export RAKUDO_NO_PRECOMPILATION=1
exec '$runtime' '$repository/bin/workbench-count.raku' "\$@"
WRAPPER
chmod +x "$output/bin/workbench-count"
test "$(cd "$dependency" && "$output/bin/workbench-count" '[1,2,3]')" = 3
install -Dm644 LICENSE "$output/share/licenses/workbench-raku/LICENSE"
