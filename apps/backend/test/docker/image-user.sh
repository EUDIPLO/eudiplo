#!/usr/bin/env bash
# Checks which user the backend image runs as, its start command (heap
# snapshot on SIGUSR2) and how its entrypoint
# (apps/backend/docker-entrypoint.sh) reports data folders that user cannot
# write.
# Needs Docker. Usage: apps/backend/test/docker/image-user.sh <image>
# Most cases pass a command instead of starting the backend: the entrypoint
# runs any command after its checks, as the user the container started as.
set -euo pipefail

img="${1:?usage: $0 <image>}"
run_id="eudiplo-image-user-$$"
backend_env=(
    -e MASTER_SECRET=ci-docker-test-secret-min-32-chars
    -e AUTH_CLIENT_ID=ci-docker-client
    -e AUTH_CLIENT_SECRET=ci-docker-secret
    -e ENCRYPTION_KEY=0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef
)

# Containers and volumes are named after run_id, so cleanup finds them even
# when they were created in a command substitution.
cleanup() {
    docker ps -aq --filter "name=$run_id" | xargs docker rm -f >/dev/null 2>&1 || true
    docker volume ls -q --filter "name=$run_id" | xargs docker volume rm -f >/dev/null 2>&1 || true
}
trap cleanup EXIT

volume() {
    echo "$run_id-$1"
}

# Prepare a volume as root, without the entrypoint.
as_root() {
    local vol="$1" mount="$2"
    shift 2
    docker run --rm --user 0 -v "$vol:$mount" --entrypoint sh "$img" -c "$*"
}

check() {
    local name="$1" expected="$2" actual="$3"
    if [ "$actual" != "$expected" ]; then
        echo "FAIL $name: expected '$expected', got '$actual'" >&2
        exit 1
    fi
    echo "ok   $name"
}

# Start the backend and wait until /health answers; print the logs on failure.
start_backend() {
    local name="$run_id-$1"
    shift
    docker run -d --name "$name" "${backend_env[@]}" "$@" "$img" >/dev/null
    for _ in $(seq 1 45); do
        if docker exec "$name" curl -fs http://localhost:3000/health >/dev/null 2>&1; then
            echo "$name"
            return 0
        fi
        if [ "$(docker inspect -f '{{.State.Running}}' "$name")" != "true" ]; then
            break
        fi
        sleep 2
    done
    echo "FAIL backend $name did not become healthy" >&2
    docker logs "$name" >&2 || true
    exit 1
}

ids() { docker exec "$1" awk '/^Uid:/ { u = $2 } /^Gid:/ { g = $2 } END { print u ":" g }' /proc/1/status; }

# --- The image itself: USER node, data folders owned by node
check "image user is node, numeric" "1000:1000" "$(docker image inspect -f '{{.Config.User}}' "$img")"
check "image data folders belong to node" "node node node" "$(docker run --rm --entrypoint stat "$img" -c %U /app/config /app/uploads /app/logs | tr '\n' ' ' | sed 's/ $//')"

# --- Default start: node, no capabilities
c=$(start_backend default)
check "default start runs as 1000:1000" "1000:1000" "$(ids "$c")"
check "default start has no capabilities" "0000000000000000" "$(docker exec "$c" awk '/^CapEff:/ { print $2 }' /proc/1/status)"
check "docker exec runs as node" "1000" "$(docker exec "$c" id -u)"
check "no setuid or setgid programs" "" "$(docker run --rm --user 0 --entrypoint find "$img" / -xdev -perm /6000 -type f)"

# --- SIGUSR2 writes a heap snapshot to /tmp; the backend is PID 1 (so
# `kill -USR2 1` in the container reaches it) and keeps running
check "backend is PID 1 with the heap snapshot flags" "node --heapsnapshot-signal=SIGUSR2 --diagnostic-dir=/tmp dist/main.js" "$(docker exec "$c" sh -c 'tr "\\0" " " < /proc/1/cmdline' | sed 's/ $//')"
docker kill --signal=USR2 "$c" >/dev/null
snapshot=""
for _ in $(seq 1 30); do
    snapshot="$(docker exec "$c" sh -c 'ls /tmp/*.heapsnapshot 2>/dev/null' || true)"
    [ -n "$snapshot" ] && break
    sleep 1
done
check "SIGUSR2 writes one heap snapshot to /tmp" "1" "$(printf '%s\n' "$snapshot" | grep -c '^/tmp/Heap\..*\.heapsnapshot$')"
check "the heap snapshot is readable by node only" "600 node" "$(docker exec "$c" stat -c '%a %U' "$snapshot")"
healthy=""
for _ in $(seq 1 30); do
    docker exec "$c" curl -fs http://localhost:3000/health >/dev/null 2>&1 && { healthy=ok; break; }
    sleep 1
done
check "backend answers after a heap snapshot" "ok" "$healthy"
check "the heap snapshot holds a snapshot" '{"snapshot":' "$(docker exec "$c" head -c 12 "$snapshot")"

# --- NODE_OPTIONS of an operator adds to the flags of the command: the
# backend starts (start_backend waits for /health) and still takes snapshots
c=$(start_backend nodeoptions -e NODE_OPTIONS=--max-old-space-size=300)
docker kill --signal=USR2 "$c" >/dev/null
snapshot=""
for _ in $(seq 1 30); do
    snapshot="$(docker exec "$c" sh -c 'ls /tmp/*.heapsnapshot 2>/dev/null' || true)"
    [ -n "$snapshot" ] && break
    sleep 1
done
check "with NODE_OPTIONS, SIGUSR2 still writes a heap snapshot" "1" "$(printf '%s\n' "$snapshot" | grep -c '^/tmp/Heap\..*\.heapsnapshot$')"

# --- A root-owned volume of an earlier release stops the start with the fix
v=$(volume legacy)
as_root "$v" /app/config 'mkdir -p /app/config/config && chown -R 0:0 /app/config && chmod 0755 /app/config'
out=$(docker run --rm "${backend_env[@]}" -v "$v:/app/config" "$img" 2>&1) && { echo "$out" >&2; echo "FAIL root-owned volume: backend started" >&2; exit 1; }
echo "$out" | grep 'runs as 1000:1000 and cannot write /app/config, which belongs to 0:0' >/dev/null || { echo "$out" >&2; echo "FAIL root-owned volume: no clear error" >&2; exit 1; }
echo "$out" | grep -- '--entrypoint chown <service> -R 1000:1000 /app/config' >/dev/null || { echo "$out" >&2; echo "FAIL root-owned volume: no fix" >&2; exit 1; }
echo "ok   root-owned volume: start refused, owner and fix named"
check "root-owned volume: owners unchanged" "0" "$(docker run --rm --user 0 -v "$v:/app/config" --entrypoint stat "$img" -c %u /app/config)"

# --- A root-owned database in a writable folder is named
v=$(volume legacy-db)
as_root "$v" /app/config 'touch /app/config/service.db && chown 0:0 /app/config/service.db && chmod 0644 /app/config/service.db && chown 1000:1000 /app/config'
c="$run_id-legacy-db"
docker run -d --name "$c" "${backend_env[@]}" -v "$v:/app/config" "$img" >/dev/null
for _ in $(seq 1 15); do
    out=$(docker logs "$c" 2>&1)
    echo "$out" | grep -q 'cannot write these files of root' && break
    sleep 1
done
echo "$out" | grep -A1 'cannot write these files of root in /app/config' | grep '/app/config/service.db' >/dev/null || { echo "$out" >&2; echo "FAIL root-owned database: not named" >&2; exit 1; }
echo "ok   root-owned database: named"

# --- Other commands are not checked, so a shell still opens on a broken volume
check "a shell runs on a root-owned volume" "1000" "$(docker run --rm -v "$(volume legacy):/app/config" "$img" id -u)"

# --- Ways to set the user
check "--user is kept" "1234" "$(docker run --rm --user 1234:1234 "$img" id -u)"
check "--user without passwd entry gets HOME=/tmp" "/tmp" "$(docker run --rm --user 1234:1234 "$img" sh -c 'echo "$HOME"')"
check "--user 0:0 runs as root" "0" "$(docker run --rm --user 0:0 "$img" id -u)"
v=$(volume other)
as_root "$v" /app/config 'touch /app/config/keep && chown -R 1234:1234 /app/config'
c=$(start_backend other --user 1234:1234 -v "$v:/app/config")
check "--user of the folder's owner starts the backend" "1234:1234" "$(ids "$c")"
check "another UID with GID 0 can write the image folders" "ok" "$(docker run --rm --user 4321:0 "$img" sh -c 'touch /app/config/x /app/uploads/x && echo ok')"
check "a flag runs with node" "$(docker run --rm --entrypoint node "$img" --version)" "$(docker run --rm "$img" --version)"

# --- EUDIPLO_RUN_AS_ROOT has no effect and says so
# The warning goes to stderr and the UID to stdout; read them apart, since
# the order of the two streams in a merged capture is not fixed.
err_file=$(mktemp)
out=$(docker run --rm -e EUDIPLO_RUN_AS_ROOT=true "$img" id -u 2>"$err_file")
err=$(cat "$err_file")
rm -f "$err_file"
check "EUDIPLO_RUN_AS_ROOT=true keeps node" "1000" "$out"
echo "$err" | grep 'EUDIPLO_RUN_AS_ROOT was removed in 11.0' >/dev/null || { echo "$err" >&2; echo "FAIL EUDIPLO_RUN_AS_ROOT: no warning" >&2; exit 1; }
echo "ok   EUDIPLO_RUN_AS_ROOT: warning logged"

# --- No owner changes, not even as root
v=$(volume rootstart)
as_root "$v" /app/config 'touch /app/config/legacy && chown -R 0:0 /app/config'
c=$(start_backend rootstart --user 0 -v "$v:/app/config")
check "root start changes no owners" "0" "$(docker exec "$c" stat -c %u /app/config/legacy)"

# --- A read-only mount is not refused
v=$(volume ro)
as_root "$v" /app/config 'touch /app/config/keep && chown -R 0:0 /app/config && chmod 0755 /app/config'
out=$(docker run --rm -v "$v:/app/config:ro" --entrypoint sh "$img" -c '/usr/local/bin/eudiplo-entrypoint.sh true dist/main.js' 2>&1) || { echo "$out" >&2; echo "FAIL read-only FOLDER: start refused" >&2; exit 1; }
echo "$out" | grep 'is mounted read-only' >/dev/null || { echo "$out" >&2; echo "FAIL read-only FOLDER: not logged" >&2; exit 1; }
echo "ok   read-only FOLDER: logged, not refused"
check "EUDIPLO_RUN_AS_ROOT=false is silent" "" "$(docker run --rm -e EUDIPLO_RUN_AS_ROOT=false "$img" true 2>&1)"

# --- The local storage folder is checked; with S3 it is not
v=$(volume storage)
as_root "$v" /data 'chown 0:0 /data && chmod 0755 /data'
out=$(docker run --rm "${backend_env[@]}" -v "$v:/data" -e LOCAL_STORAGE_DIR=/data "$img" 2>&1) && { echo "$out" >&2; echo "FAIL root-owned LOCAL_STORAGE_DIR: backend started" >&2; exit 1; }
echo "$out" | grep 'cannot write /data, which belongs to 0:0' >/dev/null || { echo "$out" >&2; echo "FAIL root-owned LOCAL_STORAGE_DIR: no clear error" >&2; exit 1; }
echo "ok   root-owned LOCAL_STORAGE_DIR: start refused"
out=$(docker run --rm -v "$v:/data" -e LOCAL_STORAGE_DIR=/data -e STORAGE_DRIVER=s3 --entrypoint sh "$img" -c '/usr/local/bin/eudiplo-entrypoint.sh true dist/main.js' 2>&1)
if echo "$out" | grep -q 'cannot write /data'; then echo "$out" >&2; echo "FAIL S3 storage: local folder checked" >&2; exit 1; fi
echo "ok   S3 storage: local folder not checked"

# --- The capabilities of the Compose service eudiplo-uploads-owner suffice
v=$(volume uploads-owner)
as_root "$v" /app/uploads 'mkdir -p /app/uploads/a/b && touch /app/uploads/a/b/f && chmod 0700 /app/uploads/a && chown -R 0:0 /app/uploads'
docker run --rm --user 0 --cap-drop ALL --cap-add CHOWN --cap-add DAC_READ_SEARCH --network none \
    -v "$v:/app/uploads" --entrypoint chown "$img" -R 1001:1001 /app/uploads
check "uploads owner service gives every entry to EUDIPLO_USER" "" "$(docker run --rm --user 0 -v "$v:/app/uploads" --entrypoint find "$img" /app/uploads ! -user 1001)"

# --- A root-only file the backend reads fails loudly and names the fixes
v=$(volume tls)
as_root "$v" /certs 'echo key > /certs/key.pem && echo cert > /certs/cert.pem && chmod 600 /certs/*.pem && chown -R 0:0 /certs'
out=$(docker run --rm "${backend_env[@]}" -v "$v:/certs:ro" -e TLS_ENABLED=true -e TLS_CERT_PATH=/certs/cert.pem -e TLS_KEY_PATH=/certs/key.pem "$img" 2>&1 || true)
echo "$out" | grep 'TLS_CERT_PATH (/certs/cert.pem) cannot be read: EACCES' >/dev/null || { echo "$out" >&2; echo "FAIL root-only TLS file: no EACCES" >&2; exit 1; }
echo "$out" | grep 'user: "0:0"' >/dev/null || { echo "$out" >&2; echo "FAIL root-only TLS file: no hint" >&2; exit 1; }
echo "ok   root-only TLS file: error names the file and the fixes"

echo "all image user checks passed"
