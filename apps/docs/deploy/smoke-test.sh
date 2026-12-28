#!/usr/bin/env bash
# Smoke test of the docs image (Dockerfile + nginx.conf) against a running
# container. Usage: smoke-test.sh [base URL], default http://127.0.0.1:8080.
# Run by the docs job on pull requests and before the image is pushed.
set -uo pipefail

base="${1:-http://127.0.0.1:8080}"
html='200 text/html; charset=utf-8'
md='200 text/markdown; charset=utf-8'
failed=0

ok() { echo "ok   $1"; }
fail() { echo "FAIL $1"; failed=1; }

# expect <description> <expected> <curl -w format> <curl args...>
expect() {
  local what="$1" want="$2" format="$3"
  shift 3
  local got
  got="$(curl -s -o /dev/null -w "$format" "$@" || true)"
  if [ "$got" = "$want" ]; then ok "$what"; else fail "$what: expected '$want', got '$got'"; fi
}

# contains <description> <text> <curl args...>: the response body contains <text>.
contains() {
  local what="$1" text="$2"
  shift 2
  local body
  body="$(curl -s "$@" || true)"
  if [[ "$body" == *"$text"* ]]; then ok "$what"; else fail "$what"; fi
}

for _ in $(seq 20); do curl -fs -o /dev/null "$base/" && break; sleep 0.5; done

status_type='%{http_code} %{content_type}'
page="$base/issuance/credential-offers"

expect 'home page is HTML' "$html" "$status_type" "$base/"
expect 'page is HTML' "$html" "$status_type" "$page"
expect 'unknown page is 404' 404 '%{http_code}' "$base/does-not-exist"
expect 'trailing slash redirects' "$page" '%{redirect_url}' "$page/"
expect 'security.txt moved' https://eudiplo.com/.well-known/security.txt '%{redirect_url}' "$base/security.txt"
expect 'JavaScript keeps its type' '200 application/javascript; charset=utf-8' "$status_type" \
  "$base$(curl -s "$base/" | grep -o '/assets/js/main\.[0-9a-f]*\.js' | head -1)"

# docs.eudiplo.dev is the former domain. The second path has a location of its own in nginx.conf.
expect 'former domain redirects' '302 https://docs.eudiplo.com/issuance/credential-offers?a=1' \
  '%{http_code} %{redirect_url}' -H 'Host: docs.eudiplo.dev' "$page?a=1"
expect 'former domain redirects every path' '302 https://docs.eudiplo.com/security.txt' \
  '%{http_code} %{redirect_url}' -H 'Host: docs.eudiplo.dev' "$base/security.txt"
expect 'primary domain does not redirect' "$html" "$status_type" -H 'Host: docs.eudiplo.com' "$page"

# Markdown copies for AI agents: at page.md and by content negotiation.
expect 'home page .md' "$md" "$status_type" "$base/index.md"
expect 'page .md' "$md" "$status_type" "$page.md"
expect 'home page, Accept: text/markdown' "$md" "$status_type" -H 'Accept: text/markdown' "$base/"
expect 'page, Accept: text/markdown' "$md" "$status_type" -H 'Accept: text/markdown' "$page"
expect 'page, Accept of a coding agent' "$md" "$status_type" -H 'Accept: text/markdown, text/html, */*' "$page"
expect 'page, Accept: text/markdown;q=0.5' "$md" "$status_type" -H 'Accept: text/markdown;q=0.5' "$page"
expect 'page, Accept: text/markdown;q=0' "$html" "$status_type" -H 'Accept: text/markdown;q=0' "$page"
expect 'page, Accept: text/markdown ; q=0.000' "$html" "$status_type" -H 'Accept: text/markdown ; q=0.000' "$page"
expect 'page, Accept: text/markdown;q=0, text/html' "$html" "$status_type" -H 'Accept: text/markdown;q=0, text/html' "$page"
expect 'page, Accept of a browser' "$html" "$status_type" \
  -H 'Accept: text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8' "$page"
expect 'page without a copy, Accept: text/markdown' "$html" "$status_type" -H 'Accept: text/markdown' "$base/reference"
expect 'unknown page, Accept: text/markdown' 404 '%{http_code}' -H 'Accept: text/markdown' "$base/does-not-exist"

# Vary comes twice (Accept-Encoding from gzip, Accept), so look at every line.
headers="$(curl -sI "$page" || true)"
if grep -qi $'^vary: *accept\r\\?$' <<<"$headers"; then ok 'page varies by Accept'; else fail 'page varies by Accept'; fi

# Pointers to llms.txt: the link after "Skip to main content", llms.txt
# linking to the copies, and the line below each copy's title.
contains 'HTML links llms.txt for agents' '>Documentation index for AI agents (llms.txt)</a>' "$base/"
contains 'llms.txt links the Markdown copies' '/issuance/credential-offers.md)' "$base/llms.txt"
copy="$(curl -s "$base/index.md" || true)"
if sed -n 3p <<<"$copy" | grep -q '^> .*/llms\.txt$'; then
  ok 'copy points to llms.txt below its title'
else
  fail 'copy points to llms.txt below its title'
fi

exit "$failed"
