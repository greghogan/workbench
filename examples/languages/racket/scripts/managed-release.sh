#!/bin/sh
set -eu

output=$1
threading_archive=$2
compiler_archive=$3
scheme_archive=$4
zo_archive=$5
workspace=$(mktemp -d)
trap 'rm -rf "$workspace"' EXIT

export PLTADDONDIR="$workspace/scope"
unset PLTCOLLECTS PLTUSERHOME PLTCONFIGDIR PLTCOMPILEDROOTS

# Guix places its real VM outside the tethered distribution's bin directory.
# Point the build's private Racket configuration at the Guix VM input so that
# raco distribute can copy it. The store's installed configuration stays intact.
if [ "${WORKBENCH_GUIX_RACKET_BIN:-}" ]; then
    export WORKBENCH_GUIX_RACKET_CONFIG="$workspace/config"
    mkdir "$WORKBENCH_GUIX_RACKET_CONFIG"
    racket -e '
      (let ([config (call-with-input-file
                     (build-path (find-system-path (quote config-dir)) "config.rktd") read)])
        (call-with-output-file
         (build-path (getenv "WORKBENCH_GUIX_RACKET_CONFIG") "config.rktd")
         (lambda (port) (write (hash-set config (quote bin-dir)
                                         (getenv "WORKBENCH_GUIX_RACKET_BIN")) port))))'
fi

run_raco() {
    if [ "${WORKBENCH_GUIX_RACKET_BIN:-}" ]; then
        racket -G "$WORKBENCH_GUIX_RACKET_CONFIG" -N raco -l- raco/main.rkt "$@"
    else
        raco "$@"
    fi
}

# The package recipes verify these archives against racket.lock.json.
mkdir "$workspace/threading-lib"
tar -xzf "$threading_archive" -C "$workspace/threading-lib" --strip-components=2 \
    --wildcards '*/threading-lib/*'
ln -s "$compiler_archive" "$workspace/compiler-lib.zip"
ln -s "$scheme_archive" "$workspace/scheme-lib.zip"
ln -s "$zo_archive" "$workspace/zo-lib.zip"

run_raco pkg install --scope user --deps fail --batch --copy --no-setup \
    "$workspace/threading-lib" "$workspace/compiler-lib.zip" \
    "$workspace/scheme-lib.zip" "$workspace/zo-lib.zip"
run_raco setup --avoid-main --no-docs --fail-fast -j 1
run_raco exe -o "$workspace/workbench-count" bin/workbench-count.rkt
run_raco distribute "$output" "$workspace/workbench-count"
