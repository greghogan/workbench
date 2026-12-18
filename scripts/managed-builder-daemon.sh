#!/bin/sh
set -eu
builder=$1
operation=$2
shift 2
case "$builder" in
nix)
    case "$WORKBENCH_IMAGE_ARCHITECTURE" in
    x64) system=x86_64-linux ;;
    arm64) system=aarch64-linux ;;
    *)
        echo 'Invalid target architecture' >&2
        exit 2
        ;;
    esac
    nix-daemon --option sandbox true --option extra-platforms "$system" &
    ;;
guix)
    PATH="/opt/workbench-guix/bin:$PATH"
    export PATH
    guix-daemon --build-users-group=guixbuild &
    ;;
*)
    echo 'Expected nix or guix' >&2
    exit 2
    ;;
esac
daemon=$!
owner=$(stat -c '%u:%g' /output)
cleanup() {
    status=$?
    kill "$daemon" || true
    wait "$daemon" || true
    chown -R --no-dereference "$owner" /output
    exit "$status"
}
trap cleanup EXIT
# Only the store daemon retains privilege. Evaluate project definitions as an ordinary builder client.
mkdir -p /tmp/workbench-builder-home
uid=${owner%:*}
gid=${owner#*:}
case "$operation" in
image)
    cp -a /preparation /tmp/workbench-builder-source
    chown -R --no-dereference 1000:1000 /tmp/workbench-builder-source /output
    cd /tmp/workbench-builder-source
    uid=1000
    gid=1000
    set -- /bin/sh ".devcontainer/$builder/prepare.sh"
    ;;
release)
    if [ "$uid" = 0 ]; then
        uid=1000
        gid=1000
        if ! setpriv --reuid=1000 --regid=1000 --clear-groups --bounding-set=-all \
            /bin/sh -c 'test -r . && test -x . && test -r /workbench/scripts/managed-builder-daemon.sh'; then
            echo 'Run Workbench as the checkout owner or grant UID 1000 read access to the release inputs and runtime.' >&2
            exit 1
        fi
    fi
    if [ "$builder" = guix ]; then
        if ! getent group "$gid" >/dev/null; then
            groupadd -g "$gid" "workbench-client-$gid"
        fi
        if ! getent passwd "$uid" >/dev/null; then
            useradd -u "$uid" -g "$gid" -d /tmp/workbench-builder-home -s /usr/sbin/nologin "workbench-client-$uid"
        fi
        # The bootstrap already matches the release's selected channels.
        export WORKBENCH_RELEASE_GUIX=/opt/workbench-guix/bin/guix
    fi
    ;;
*)
    echo 'Expected image or release' >&2
    exit 2
    ;;
esac
chown "$uid:$gid" /tmp/workbench-builder-home /output
export HOME=/tmp/workbench-builder-home NIX_REMOTE=daemon
export XDG_CACHE_HOME="$HOME/.cache" XDG_CONFIG_HOME="$HOME/.config" XDG_STATE_HOME="$HOME/.local/state"
attempt=0
while :; do
    case "$builder" in
    nix) nix --extra-experimental-features 'nix-command flakes' store ping >/dev/null 2>&1 && break ;;
    guix) /opt/workbench-guix/bin/guix gc --list-roots >/dev/null 2>&1 && break ;;
    esac
    attempt=$((attempt + 1))
    if ! kill -0 "$daemon" 2>/dev/null || [ "$attempt" -ge 60 ]; then
        echo "$builder store daemon did not become ready" >&2
        exit 1
    fi
    sleep 1
done
setpriv --reuid="$uid" --regid="$gid" --clear-groups --bounding-set=-all --no-new-privs "$@"
if [ "$operation" = image ] && [ "${WORKBENCH_MANAGED_PROFILE_EXPORT:-}" != 1 ]; then
    node "${WORKBENCH_PREPARATION_DISTRIBUTION:-/workbench}/scripts/builder-store-gc.mjs" "$builder"
fi
