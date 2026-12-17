#!/usr/bin/env bash
# Starts an EUDIPLO image and waits until its own HEALTHCHECK passes.
#
# Usage: scripts/smoke-test-image.sh <backend|client> <image reference>
#
# The backend also has to load every native module: the health check does not
# load pkcs11js, which is only required on first PKCS#11 use. better-sqlite3
# loads its binary only when a database is opened, so the check opens one in
# memory. The backend gets throwaway
# secrets and an SQLite database inside the container.
#
# Used by CI (ci-and-release.yml) for every new backend image and by Rebuild
# Release Images (image-rebuild.yml) before rebuilt images are tagged, so both
# start the images the same way.
set -euo pipefail

KIND="${1:?usage: smoke-test-image.sh <backend|client> <image reference>}"
IMAGE="${2:?usage: smoke-test-image.sh <backend|client> <image reference>}"
NAME="eudiplo-smoke-test-$$"
# 90 checks, 2 seconds apart: the backend runs its migrations first.
ATTEMPTS=90

ENV_ARGS=()
case "$KIND" in
  backend)
    docker run --rm -w /app --entrypoint node "$IMAGE" \
      -e "new (require('better-sqlite3'))(':memory:').close(); require('bcrypt'); require('pkcs11js')"
    ENV_ARGS=(
      -e MASTER_SECRET=ci-docker-test-secret-min-32-chars
      -e AUTH_CLIENT_ID=ci-docker-client
      -e AUTH_CLIENT_SECRET=ci-docker-secret
      -e ENCRYPTION_KEY=0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef
      # The shutdown check reads the "Application closed" line.
      -e LOG_LEVEL=info
    )
    ;;
  client) ;;
  *)
    echo "Unknown image kind '${KIND}', expected backend or client" >&2
    exit 2
    ;;
esac

cleanup() { docker rm -f "$NAME" >/dev/null 2>&1 || true; }
trap cleanup EXIT

report() {
  echo "=== Container status ==="
  docker ps -a -f "name=${NAME}" || true
  echo "=== Health check log ==="
  docker inspect -f '{{if .State.Health}}{{range .State.Health.Log}}{{.Output}}{{end}}{{end}}' "$NAME" || true
  echo "=== Container logs ==="
  docker logs "$NAME" 2>&1 || true
}

docker run -d --name "$NAME" --health-interval=2s ${ENV_ARGS[@]+"${ENV_ARGS[@]}"} "$IMAGE" >/dev/null

STATUS=none
for _ in $(seq 1 "$ATTEMPTS"); do
  if [[ "$(docker inspect -f '{{.State.Running}}' "$NAME")" != 'true' ]]; then
    echo "${IMAGE} stopped unexpectedly ❌"
    report
    exit 1
  fi
  STATUS=$(docker inspect -f '{{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}}' "$NAME")
  case "$STATUS" in
    healthy)
      echo "${IMAGE} is healthy ✅"
      if [[ "$KIND" == backend ]]; then
        # The backend runs as PID 1, where a signal without a handler is
        # ignored: it has to close on SIGTERM within Docker's default 10 s.
        docker stop -t 10 "$NAME" >/dev/null
        EXIT_CODE=$(docker inspect -f '{{.State.ExitCode}}' "$NAME")
        # Read the logs before searching them: piped into grep -q, docker logs
        # gets SIGPIPE when grep stops at the match while lines follow, and
        # pipefail turns that into a failed check.
        LOGS=$(docker logs "$NAME" 2>&1) || LOGS=""
        if [[ "$EXIT_CODE" != 0 ]] || ! grep -q "Application closed" <<<"$LOGS"; then
          echo "${IMAGE} did not shut down cleanly on SIGTERM (exit code ${EXIT_CODE}) ❌"
          report
          exit 1
        fi
        echo "${IMAGE} shut down cleanly on SIGTERM ✅"
      fi
      exit 0
      ;;
    unhealthy)
      echo "${IMAGE} reported unhealthy ❌"
      report
      exit 1
      ;;
    none)
      echo "${IMAGE} has no HEALTHCHECK ❌"
      report
      exit 1
      ;;
  esac
  sleep 2
done

echo "Timed out waiting for ${IMAGE} to become healthy (status: ${STATUS}) ❌"
report
exit 1
