#!/bin/sh
set -eu

output=$1
shell=$2
archive_root=$3
runtime=$(command -v java)
work=$(mktemp -d)
trap 'rm -r "$work"' EXIT
mkdir -p "$output/bin" "$output/share/kotlin"
export HOME="$work"

# Maven keeps lock files beside its inputs. Link the immutable store artifacts
# into a private writable repository without copying their contents.
mkdir "$work/maven"
cp -rs "$archive_root/maven/." "$work/maven"
find "$work/maven" -type d -exec chmod u+w '{}' +
mvn --batch-mode --offline \
    "-Dmaven.repo.local=$work/maven" \
    -DskipTests package \
    org.apache.maven.plugins:maven-dependency-plugin:3.11.0:copy-dependencies \
    -DincludeScope=runtime -Dmdep.useRepositoryLayout=true "-DoutputDirectory=$output/share/kotlin/lib"
install -m644 build/count.jar "$output/share/kotlin/count.jar"
cat > "$output/bin/workbench-count" <<WRAPPER
#!$shell
exec '$runtime' -jar '$output/share/kotlin/count.jar' "\$@"
WRAPPER
chmod +x "$output/bin/workbench-count"
test "$(cd "$work" && "$output/bin/workbench-count" 'one two' three)" = 3
install -Dm644 LICENSE "$output/share/licenses/workbench-kotlin/LICENSE"
