#!/usr/bin/env bash
# Publishes the tarballs of scripts/pack-npm-packages.sh to npm with provenance.
# Runs in the job that can request an npm token, so it only uses Node.js and the
# npm that comes with it: no dependencies, no build, no package scripts.
#
# The tarballs come from a job that ran third-party build tools, so every check
# runs for both packages before anything is published. npm applies publishConfig
# of a package as its own configuration, including proxy and TLS settings for the
# token exchange, so only the expected one is allowed. Each tarball is extracted,
# checked and published from that directory: npm reads the very file that was
# checked, not its own reading of the archive.
#
# A version that is already on npm with the same content is skipped, so a failed
# job can be run again.
#
# Usage: [DRY_RUN=true] scripts/publish-npm-packages.sh <directory> <dist-tag> <version regex>
set -euo pipefail

USAGE="Usage: publish-npm-packages.sh <directory> <dist-tag> <version regex>"
DIRECTORY="$(cd "${1:?$USAGE}" && pwd)"
DIST_TAG="${2:?$USAGE}"
VERSION_PATTERN="${3:?$USAGE}"

WORK_DIRECTORY="$(mktemp -d)"
trap 'rm -rf "$WORK_DIRECTORY"' EXIT

fail() {
  echo "$1" >&2
  exit 1
}

# Prints the version of the package in directory $1 if it may be published as $2.
check_manifest() {
  node - "$1/package.json" "$2" "$VERSION_PATTERN" <<'NODE'
const [file, name, versionPattern] = process.argv.slice(2);
const manifest = JSON.parse(require("node:fs").readFileSync(file, "utf8"));
const problems = [];
if (manifest.name !== name) {
  problems.push(`contains the package ${manifest.name}`);
}
if (!new RegExp(`^(?:${versionPattern})$`).test(manifest.version)) {
  problems.push(`has version ${manifest.version}, expected ${versionPattern}`);
}
if (JSON.stringify(manifest.publishConfig) !== '{"access":"public"}') {
  problems.push(`has an unexpected publishConfig ${JSON.stringify(manifest.publishConfig)}`);
}
for (const [dependency, range] of Object.entries(manifest.dependencies ?? {})) {
  if (String(range).startsWith("workspace:")) {
    problems.push(`depends on the unpublished workspace package ${dependency}`);
  }
}
if (problems.length > 0) {
  for (const problem of problems) console.error(`${name} ${problem}`);
  process.exit(1);
}
console.log(manifest.version);
NODE
}

# Prints the integrity of version $1 on npm, or nothing if it is not published.
published_integrity() {
  local response
  if response="$(npm view "$1" dist.integrity --json 2>/dev/null)"; then
    jq -r 'strings' <<< "$response"
  elif [ "$(jq -r '.error.code' <<< "$response" 2>/dev/null)" != "E404" ]; then
    echo "Could not look up $1 on npm: $response" >&2
    return 1
  fi
}

TO_PUBLISH=()

shopt -s nullglob
for package in sdk-core cli; do
  name="@eudiplo/$package"
  tarballs=("$DIRECTORY/eudiplo-$package-"*.tgz)
  [ "${#tarballs[@]}" -eq 1 ] ||
    fail "Expected one tarball of $name in $DIRECTORY, found ${#tarballs[@]}"

  mkdir "$WORK_DIRECTORY/$package"
  tar -xzf "${tarballs[0]}" -C "$WORK_DIRECTORY/$package"
  content="$WORK_DIRECTORY/$package/package"

  version="$(check_manifest "$content" "$name")"
  integrity="$(npm pack "$content" --dry-run --ignore-scripts --json | jq -er '[.[]][0].integrity')"
  published="$(published_integrity "$name@$version")"

  if [ -z "$published" ]; then
    TO_PUBLISH+=("$content")
  elif [ "$published" = "$integrity" ]; then
    echo "$name@$version is already on npm, skipping"
  else
    fail "$name@$version is already on npm with different content"
  fi
done

for content in ${TO_PUBLISH[@]+"${TO_PUBLISH[@]}"}; do
  if [ "${DRY_RUN:-false}" = "true" ]; then
    echo "Dry run: would publish $(basename "$(dirname "$content")") with the dist-tag $DIST_TAG"
    continue
  fi
  npm publish "$content" --ignore-scripts --tag "$DIST_TAG" --access public --provenance
done
