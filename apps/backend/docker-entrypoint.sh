#!/bin/sh
# Entrypoint of the backend image. The image runs as node (1000:1000); start it
# with --user, Compose `user:` or a Kubernetes runAsUser for another user. The
# entrypoint changes no file owners and keeps the user it was started as.
#
# Before the backend starts, it checks that the data folder FOLDER and the
# local storage folder are writable by that user, and stops with the commands
# that fix their owner otherwise: releases before 11.0 created them as root
# and changed their owner at startup, which this image can no longer do.
set -eu

log() {
    echo "eudiplo-entrypoint: $*" >&2
}

docs="https://docs.eudiplo.dev/operate/docker-compose#non-root-user"

# As the entrypoint of the node base image: a first argument that is a flag or
# no command runs with node, so `docker run <image> --version` keeps working.
if [ "$#" -gt 0 ] && { [ "${1#-}" != "$1" ] || [ -z "$(command -v "$1" || true)" ] || { [ -f "$1" ] && [ ! -x "$1" ]; }; }; then
    set -- node "$@"
fi

uid="$(id -u)"
gid="$(id -g)"

if [ "${EUDIPLO_RUN_AS_ROOT:-false}" = "true" ]; then
    log "EUDIPLO_RUN_AS_ROOT was removed in 11.0 and has no effect; the backend runs as $uid:$gid. To run it as root, start the container as root (Compose user: \"0:0\", docker run --user 0), see $docs"
fi

# Users without an entry in /etc/passwd get HOME=/, which they cannot write.
if [ -z "${HOME:-}" ] || [ "$HOME" = "/" ] || [ ! -w "$HOME" ]; then
    export HOME=/tmp
fi

# Only a start of the backend is checked, so a shell or another command for
# maintenance (docker compose run eudiplo sh) still runs on a broken volume.
starts_backend=false
for arg in "$@"; do
    case "$arg" in
        dist/main.js | */dist/main.js) starts_backend=true ;;
    esac
done
if [ "$starts_backend" != "true" ]; then
    exec "$@"
fi

if [ "$uid" = "0" ]; then
    log "running as root because the container was started as root; see $docs"
    exec "$@"
fi

folder="${FOLDER:-/app/config}"
storage_folder="$folder/uploads"
if [ "${STORAGE_DRIVER:-local}" = "local" ] && [ -n "${LOCAL_STORAGE_DIR:-}" ]; then
    storage_folder="$LOCAL_STORAGE_DIR"
fi

absolute() {
    case "$1" in
        /*) echo "$1" ;;
        *) echo "$(pwd)/$1" ;;
    esac
}

# The commands that give a folder to the user the backend runs as.
ownership_help() {
    dir="$1"
    owner="$2"
    cat >&2 <<EOF
eudiplo-entrypoint: fix the owner once, then start the container again:
  named volume:     docker compose run --rm --user 0 --entrypoint chown <service> -R $uid:$gid $dir
  bind mount:       sudo chown -R $uid:$gid <folder on the host>
                    or start the container as the folder's owner (Compose user: "$owner")
  rootless Podman:  UserNS=keep-id:uid=$uid,gid=$gid (Quadlet) or --userns=keep-id:uid=$uid,gid=$gid
  see $docs
EOF
}

# A data folder the backend cannot write stops the start: the database, the
# KMS file and uploads would fail later with less clear errors.
require_writable() {
    dir="$(absolute "$1")"
    if [ ! -e "$dir" ] || [ -w "$dir" ]; then
        return 0
    fi
    # A read-only mount is the operator's choice (PostgreSQL and S3 need no
    # writable FOLDER); the backend reports what it cannot write.
    if awk -v d="$(realpath "$dir")" '$5 == d { split($6, o, ","); if (o[1] == "ro") found = 1 } END { exit !found }' /proc/self/mountinfo; then
        log "$dir is mounted read-only; the backend cannot write it"
        return 0
    fi
    owner="$(stat -c '%u:%g' "$dir")"
    log "the backend runs as $uid:$gid and cannot write $dir, which belongs to $owner"
    ownership_help "$dir" "$owner"
    exit 1
}

# Files of root the backend cannot write, such as a service.db that an earlier
# release created, are named before the backend fails on them.
warn_root_files() {
    dir="$(absolute "$1")"
    depth="$2"
    if [ ! -d "$dir" ]; then
        return 0
    fi
    files="$(find "$dir" -xdev -maxdepth "$depth" -user 0 ! -writable -print 2>/dev/null | head -n 5)"
    if [ -n "$files" ]; then
        log "the backend runs as $uid:$gid and cannot write these files of root in $dir:"
        echo "$files" | sed 's/^/  /' >&2
        ownership_help "$dir" "0:0"
    fi
}

require_writable "$folder"
if [ "${STORAGE_DRIVER:-local}" = "local" ]; then
    require_writable "$storage_folder"
fi
# Only the top level of FOLDER, where the database lives: CONFIG_FOLDER below
# it may be a read-only mount of configuration files.
warn_root_files "$folder" 1
if [ "${STORAGE_DRIVER:-local}" = "local" ]; then
    warn_root_files "$storage_folder" 32
fi

exec "$@"
