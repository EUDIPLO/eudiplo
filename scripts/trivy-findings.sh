#!/usr/bin/env bash
# Prints the findings of a Trivy JSON report as a sorted JSON array of
# "<vulnerability ID> <package>" strings, one per vulnerable package.
#
# Usage: scripts/trivy-findings.sh <trivy JSON report>
#
# Rebuild Release Images (image-rebuild.yml) compares these sets for the
# release image and the rebuilt one.
set -euo pipefail

jq -c '[.Results[]?.Vulnerabilities[]? | "\(.VulnerabilityID) \(.PkgName)"] | unique' "${1:?usage: trivy-findings.sh <trivy JSON report>}"
