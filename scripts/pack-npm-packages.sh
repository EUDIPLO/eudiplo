#!/usr/bin/env bash
# Builds @eudiplo/sdk-core and @eudiplo/cli with the given version and packs them
# as npm tarballs. Runs in a job without publishing rights; the tarballs are
# published by scripts/publish-npm-packages.sh in another job.
#
# Sets the version in both package.json files and does not restore it.
#
# Usage: scripts/pack-npm-packages.sh <version> <output directory>
set -euo pipefail

VERSION="${1:?Usage: pack-npm-packages.sh <version> <output directory>}"
OUTPUT_DIRECTORY="${2:?Usage: pack-npm-packages.sh <version> <output directory>}"

mkdir -p "$OUTPUT_DIRECTORY"
OUTPUT_DIRECTORY="$(cd "$OUTPUT_DIRECTORY" && pwd)"
cd "$(dirname "${BASH_SOURCE[0]}")/.."

node scripts/sync-sdk-version.js "$VERSION"
node apps/cli/scripts/sync-cli-version.cjs "$VERSION"

pnpm --filter @eudiplo/sdk-core build
(cd packages/eudiplo-sdk-core && npm pack --ignore-scripts --pack-destination "$OUTPUT_DIRECTORY")

pnpm --filter @eudiplo/config-format build
node apps/cli/scripts/pack-cli.cjs "$OUTPUT_DIRECTORY"
