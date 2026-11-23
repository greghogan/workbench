#!/bin/sh
set -eu
exec /bin/sh "${WORKBENCH_PREPARATION_DISTRIBUTION:-/workbench}/scripts/managed-builder-daemon.sh" "$1" image
