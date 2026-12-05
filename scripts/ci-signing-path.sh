#!/usr/bin/env bash
# Git Bash can put its own gpg ahead of the verified native installation.
# Use this in the same shell that starts the candidate or the checks.
if [[ "$RUNNER_OS" == Windows && ( "$1" == required || -n "${WORKBENCH_CI_GNUPG_BIN:-}" ) ]]; then
  signing_bin=$(cygpath -u "${WORKBENCH_CI_GNUPG_BIN:?Native Windows signing tools were not prepared}") || exit 1
  export PATH="$signing_bin:$PATH"
fi
