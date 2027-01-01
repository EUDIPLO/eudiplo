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

Every push to `main` that passes CI publishes development artifacts: *CI / Docker* (`.github/workflows/ci-and-release.yml`) pushes the images, **npm Pre-release** (`.github/workflows/npm-prerelease.yml`) waits for that run and publishes the npm packages. When several pushes arrive while a pre-release runs, only the newest of them is published to npm. Their version is `<last release>-main.<short sha>` (`scripts/ci-version.sh`), for example `8.1.0-main.ed0bbe9`.

| Artifact | Published as |
| --- | --- |
| `ghcr.io/eudiplo/eudiplo`, `eudiplo-client` | `:main` and `:sha-<full commit sha>` |
| `@eudiplo/sdk-core`, `@eudiplo/cli` on npm | `<last release>-main.<short sha>` with the dist-tag `main` |

There is no alpha or beta channel. The `:main` images carry unreleased database migrations, which can still change before a release; use them only with throwaway databases.

## Cut a release

1. Check that the *CI / Docker* run for the `main` commit you want to release succeeded. The release workflow refuses commits without one.
2. In GitHub Actions, run **Versioned Release** (`.github/workflows/release.yml`) on `main`. Before it publishes, the run waits in the jobs *Publish GitHub Release* and *Publish npm Packages* until a Maintainer approves the `release` environment. One approval covers both, because they start together; only Maintainers start releases (see [GOVERNANCE.md](https://github.com/EUDIPLO/eudiplo/blob/main/GOVERNANCE.md#reviews-and-merging)). npm only accepts the release from that environment (see [Release credentials](#release-credentials)).
3. For a major version, enter `CONFIRM` in `confirm_major`. Without it the workflow stops after detecting the major bump. It also stops when there are no releasable commits. To deploy documentation-only changes without a release, check `deploy_site_only` instead (see [Documentation](./documentation.md#deployment-and-versions)).

The workflow then:

- determines the next version with a semantic-release dry run,
- builds and packs `@eudiplo/sdk-core` and `@eudiplo/cli` (`scripts/pack-npm-packages.sh`),
- builds the standalone CLI for `linux-x64`, `linux-arm64`, `macos-arm64` and `windows-x64`, writes `SHA256SUMS.txt` and a build provenance attestation (`provenance.sigstore.json`),
- runs semantic-release, which creates the tag `vX.Y.Z` and the GitHub release with the CLI archives, checksums and attestation, and promotes the CI images of the released commit (`:sha-<commit>`, by digest) for `eudiplo` and `eudiplo-client` to `:X.Y.Z`, `:X.Y`, `:X` and `:latest` (`scripts/release-docker.sh`, `Dockerfile.release`, `linux/amd64` and `linux/arm64`),
- publishes the packed `@eudiplo/sdk-core` and `@eudiplo/cli` to npm with the dist-tag `latest`, once the GitHub release exists. Until then, `install.sh` cannot install the new version on platforms without a standalone build, which it serves from npm,
- builds and deploys the documentation and the website to production (see [Documentation](./documentation.md#deployment-and-versions)).

If *Publish npm Packages* fails after the GitHub release was created, fix the cause and use *Re-run failed jobs* within 30 days, while the packed packages are still stored. The job skips a package that is already on npm with the same content, and the website deploy follows it. The new attempt needs another approval. It uses the workflow and scripts of the released commit, so it only helps when the cause is outside the repository, such as the trusted publisher settings or an npm outage.

Images are never rebuilt from source for a release: the tested CI image is promoted. The one exception is a security rebuild of the latest release, below.

## Release credentials

The `release` environment is what makes a release a Maintainer decision. A run of `release.yml` from another branch, or a copy of it with the approval removed, must not be able to publish. Each publishing credential therefore has to be bound to the environment, not only to the workflow:

| Publishes | Credential | Bound to `release`? |
| --- | --- | --- |
| `@eudiplo/sdk-core`, `@eudiplo/cli` (`latest`) | npm trusted publisher for `release.yml`, environment `release` | yes |
| `@eudiplo/sdk-core`, `@eudiplo/cli` (`main`) | npm trusted publisher for `npm-prerelease.yml`, environment `npm-prerelease` | no, but only `main` may use that environment |
| tag `vX.Y.Z`, GitHub release | `GITHUB_TOKEN` | no |
| `ghcr.io/eudiplo/*:X.Y.Z`, `:latest` | `GITHUB_TOKEN` | no |

npm accepts up to ten trusted publishers per package and checks the workflow file and the environment of the run, not its branch. That is why the pre-releases have their own workflow file: npm can then require the `release` environment for `release.yml` without breaking them. The `npm-prerelease` environment adds the branch check npm lacks. The version check of `release.yml` (*Prepare versioned release*) must not publish anything, so it runs semantic-release with `EUDIPLO_RELEASE_VERSION_ONLY=true`, which keeps only the plugins that determine the version and its notes (`.releaserc.js`).

### Building and publishing are separate jobs

A job with `id-token: write` can request an npm token, and so can every build tool and install script that runs in it. Both workflows therefore build and publish the npm packages in different jobs:

| Job | `id-token: write` | Runs |
| --- | --- | --- |
| *Build npm Packages* (both workflows) | no | `pnpm install` for the two packages, the build and `npm pack` (`scripts/pack-npm-packages.sh`) |
| *Publish npm Pre-release*, *Publish npm Packages* | yes | `npm publish` of the packed tarballs, with the npm that comes with Node.js (`scripts/publish-npm-packages.sh`) |
| *Attest CLI Binaries* (`release.yml`) | yes, but outside the `release` environment, so npm issues no token | checksums and the attestation of the CLI archives |
| *Prepare versioned release* (`release.yml`) | no, but `contents: write` before the approval, because semantic-release tests push access even in a dry run | the semantic-release dry run, installed without install scripts |
| *Publish GitHub Release* (`release.yml`) | no | semantic-release, installed without install scripts |

Do not add a dependency install, a build or a cache to a job with `id-token: write`. The two semantic-release jobs can write to the repository, so they install only the root tools, without install scripts and without a cache. The publish jobs download the tarballs by artifact ID and refuse a `publishConfig` other than `{"access": "public"}`, because npm applies it as its own configuration, and a package name or version the run may not publish: the released version for `latest`, `X.Y.Z-main.<short sha>` with the SHA of the commit for `main`.

To check what would be published, pack locally and run the checks of the publish job without publishing. CI does the same for every pull request. The script changes the version in both `package.json` files, so restore them afterwards:

```bash
scripts/pack-npm-packages.sh 0.0.0-local /tmp/npm-packages
DRY_RUN=true scripts/publish-npm-packages.sh /tmp/npm-packages main '0[.]0[.]0-local'
```

### Settings a Maintainer changes by hand

These settings are not in the repository. Check them after any change to the release workflows.

GitHub, repository settings, *Environments*:

- [ ] `release`: required reviewers are the `eudiplo-maintainers` team, *Allow administrators to bypass configured protection rules* is off, and *Deployment branches and tags* allows only the branch `main`.
- [ ] `npm-prerelease`: *Deployment branches and tags* allows only the branch `main`. No reviewers, so pre-releases stay automatic.

npm, for `@eudiplo/sdk-core` and for `@eudiplo/cli`, *Settings* → *Trusted publishing*:

- [ ] Add a GitHub Actions publisher: organization `EUDIPLO`, repository `eudiplo`, workflow `npm-prerelease.yml`, environment `npm-prerelease`, publishing allowed. Do this before the workflow reaches `main`, or the first pre-release fails.
- [ ] Replace the publisher for `release.yml` (npm cannot edit one; delete and add it again) with environment `release`. Do this right before the next release: a new publisher expires if it has not published within two days.
- [ ] No publisher without an environment is left.
- [ ] *Publishing access*: *Require two-factor authentication and disallow tokens*, and no `NPM_TOKEN` secret in the repository or organization.

GitHub, repository settings:

- [ ] *General* → *Releases* → *Enable release immutability*, so a published release and its tag cannot be changed afterwards.
- [ ] *Rules* for `main`: pull requests need an approving review from a code owner, without bypass. `CODEOWNERS` makes the workflows and release scripts Maintainer-owned, and `npm-prerelease.yml` publishes from `main` without approval.

`GITHUB_TOKEN` cannot be bound to an environment. Any workflow of this repository with `contents: write` or `packages: write`, including a branch copy of `release.yml`, can still push a `v*` tag or a GHCR release tag such as `:latest`.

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
- `eudiplo upgrade` prints `https://docs.eudiplo.com/upgrade/<from>.x-to-<to>.0` for every major it crosses (the CLI up to 11.3 prints the same path on docs.eudiplo.dev), so name the guide `<from>.x-to-<to>.0.md`. CLIs of 8.x and older print `/migration/<from>.x-to-<to>.0`; add a redirect from that path to the new guide in `apps/docs/docusaurus.config.ts`.
- Configuration format changes are published: new `schemas/v*/` snapshots go live with the production website deploy that follows the release, or earlier (see [Publishing](./configuration-schemas.md#publishing)).
