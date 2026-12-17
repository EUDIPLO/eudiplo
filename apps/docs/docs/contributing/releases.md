---
title: Releases & Versioning
---

# Releases

This page is for maintainers. Releases are created by [semantic-release](https://github.com/semantic-release/semantic-release) from the commit history of `main`; operators find the compatibility policy and how to verify artifacts in [Upgrade](../upgrade/index.md).

## Commit messages

The version bump is derived from the commits since the last tag (`.releaserc.js`, Angular preset):

| Commit | Release |
| --- | --- |
| `fix:`, `perf:`, `refactor:`, `docs(README):` | patch |
| `feat:` | minor |
| a `BREAKING CHANGE:` footer | major |
| `docs:`, `test:`, `chore:`, `ci:`, `build:` | none |

For a breaking change write both: a `!` in the header (`fix(trust)!: …`) for readers, and a `BREAKING CHANGE:` footer that says what changed and what users must do. Only the footer triggers the major release: the Angular preset does not parse `!`, so a `!` header without the footer releases nothing. The footer text ends up in the release notes. A breaking change also needs an entry in `apps/docs/docs/upgrade/<previous>.x-to-<next>.0.md`, and the PR gets the `breaking-change` label.

Every commit must carry a DCO sign-off (`git commit -s`) and be cryptographically signed. The full process rules are in [`CONTRIBUTING.MD`](https://github.com/EUDIPLO/eudiplo/blob/main/CONTRIBUTING.MD#commits).

## Builds from `main`

Every push to `main` that passes CI publishes development artifacts. Their version is `<last release>-main.<short sha>` (`scripts/ci-version.sh`), for example `8.1.0-main.ed0bbe9`.

| Artifact | Published as |
| --- | --- |
| `ghcr.io/eudiplo/eudiplo`, `eudiplo-client` | `:main` and `:sha-<full commit sha>` |
| `@eudiplo/sdk-core`, `@eudiplo/cli` on npm | `<last release>-main.<short sha>` with the dist-tag `main` |

There is no alpha or beta channel. The `:main` images carry unreleased database migrations, which can still change before a release; use them only with throwaway databases.

## Cut a release

1. Check that the *CI / Docker* run for the `main` commit you want to release succeeded. The release workflow refuses commits without one.
2. In GitHub Actions, run **Versioned Release** (`.github/workflows/release.yml`) on `main`. Before it publishes, the run waits in the *Publish GitHub Release* job until a Maintainer approves the `release` environment; only Maintainers start releases (see [GOVERNANCE.md](https://github.com/EUDIPLO/eudiplo/blob/main/GOVERNANCE.md#reviews-and-merging)).
3. For a major version, enter `CONFIRM` in `confirm_major`. Without it the workflow stops after detecting the major bump. It also stops when there are no releasable commits. To deploy documentation-only changes without a release, check `deploy_site_only` instead (see [Documentation](./documentation.md#deployment-and-versions)).

The workflow then:

- determines the next version with a semantic-release dry run,
- builds the standalone CLI for `linux-x64`, `linux-arm64`, `macos-arm64` and `windows-x64`, writes `SHA256SUMS.txt` and a build provenance attestation (`provenance.sigstore.json`),
- runs semantic-release: sets the SDK and CLI versions, creates the tag `vX.Y.Z` and the GitHub release with the CLI archives, checksums and attestation, and publishes `@eudiplo/sdk-core` and `@eudiplo/cli` to npm with the dist-tag `latest`,
- promotes the CI images of the released commit (`:sha-<commit>`, by digest) for `eudiplo` and `eudiplo-client` to `:X.Y.Z`, `:X.Y`, `:X` and `:latest` (`scripts/release-docker.sh`, `Dockerfile.release`, `linux/amd64` and `linux/arm64`),
- builds and deploys the documentation and the website to production (see [Documentation](./documentation.md#deployment-and-versions)).

Images are never rebuilt from source for a release: the tested CI image is promoted. The one exception is a security rebuild of the latest release, below.

## Security rebuilds of the latest release

A released image does not change on its own, so Debian and Alpine fixes published after a release would only reach users with the next release. *Container image scan* (`.github/workflows/image-scan.yml`) scans `:latest` and `:main` every day and reports what it finds in [Code Scanning](https://github.com/EUDIPLO/eudiplo/security/code-scanning).

Every Monday, **Rebuild Release Images** (`.github/workflows/image-rebuild.yml`) checks the latest release:

1. It checks that the release tag still points to the commit both release images were built from (their `org.opencontainers.image.revision` label), and fails otherwise.
2. It scans the OS packages of both images with Trivy, once for `linux/amd64` and once for `linux/arm64`. A scan that fails fails the run.
3. For each image with a HIGH or CRITICAL vulnerability that has a fixed package on either platform, it builds the image again from the release commit for `linux/amd64` and `linux/arm64`, without the build cache, so `apt-get upgrade` and `apk upgrade` install the fixed packages. The code, the version and the revision stay those of the release.
4. It starts each platform's image with `scripts/smoke-test-image.sh`, the script CI uses for new images, and waits for its `HEALTHCHECK` to pass.
5. It scans both rebuilt platform images and compares each with the release image of the same platform. A vulnerability the release image did not have fails the run. If a platform whose release image had findings has no fewer after the rebuild, for example because Debian or Alpine has not shipped the fix yet, the run leaves a notice and moves no tag.
6. Otherwise it moves `:X.Y.Z`, `:X.Y`, `:X` and `:latest` to the rebuilt image, unless a newer release was published in the meantime.

Run the workflow by hand on `main` to rebuild at once. `force` rebuilds even when Trivy finds nothing and tags a rebuild that has no fewer findings; a new vulnerability still stops it. `dry_run` builds, tests and scans, lists the rebuilt digests in the run summary and moves no tag. The workflow shares its concurrency group with **Versioned Release**, so the two never move the tags at the same time.

The rebuild does not cover:

- older releases: only the latest release is supported ([`SECURITY.md`](https://github.com/EUDIPLO/eudiplo/blob/main/SECURITY.md)),
- Node.js, nginx and npm dependencies: the base images stay at the digests pinned in the release's `Dockerfile`, and the lockfile stays as it was. The workflow does not count findings in Node.js or npm packages; they need a release. nginx is an Alpine package, so its findings are counted, but a rebuild only fixes them once the fixed package is in the image's repositories.

## Before a major release

- Every `!` commit and `BREAKING CHANGE` footer since the last tag is covered in the upgrade guide (`git log --format='%h %s%n%b' vX.Y.Z..main`).
- The guide is listed in the Upgrade sidebar and on [the upgrade overview](../upgrade/index.md).
- `eudiplo upgrade` prints `https://docs.eudiplo.dev/upgrade/<from>.x-to-<to>.0` for every major it crosses, so name the guide `<from>.x-to-<to>.0.md`. CLIs of 8.x and older print `/migration/<from>.x-to-<to>.0`; add a redirect from that path to the new guide in `apps/docs/docusaurus.config.ts`.
- Configuration format changes are published: new `schemas/v*/` snapshots go live with the production website deploy that follows the release, or earlier (see [Publishing](./configuration-schemas.md#publishing)).
