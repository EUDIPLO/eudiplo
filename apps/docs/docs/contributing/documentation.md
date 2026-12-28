---
title: Documentation
---

# Documentation

The documentation is a [Docusaurus](https://docusaurus.io/) site in `apps/docs`; pages live in `apps/docs/docs/`. This page covers where content goes, which parts are generated from code, the checks a change must pass and how the site is deployed.

## Run it locally

```bash
pnpm --filter @eudiplo/config-format build     # the generators import backend code
pnpm --filter @eudiplo/docs run prebuild       # generate docs/_generated/ (once, and after schema or ADOPTERS.md changes)
pnpm --filter @eudiplo/docs start              # live reload on http://127.0.0.1:3003
```

| Command | Purpose |
| --- | --- |
| `pnpm --filter @eudiplo/docs build` | Runs `prebuild`, then a production build, then adds the `llms.txt` pointer to the Markdown copies of the pages. Broken links and anchors fail the build. |
| `pnpm --filter @eudiplo/docs serve` | Serves the last build on port 3003 |
| `pnpm --filter @eudiplo/docs lint` | markdownlint (`apps/docs/.markdownlint.json`); `lint:fix` fixes what it can |
| `pnpm --filter @eudiplo/docs test` | Sidebar orphan check, the schema, roles and adopters generator tests, the docs page and anchor tests, the `llms.txt` pointer tests and the Wallet QA results model tests |
| `pnpm --filter @eudiplo/docs typecheck:scripts` | Type-checks the generator scripts |

The search widget reads `ALGOLIA_APP_ID`, `ALGOLIA_SEARCH_API_KEY`, `ALGOLIA_INDEX_NAME` and `DOCSEARCH_AGENT_ID`; local builds work without them.

The build also writes `llms.txt` (an index of all pages) and `llms-full.txt` (every page in one file) for coding assistants, following [llmstxt.org](https://llmstxt.org), and a Markdown copy of every page under `docs/` next to its HTML (`/issuance/credential-offers` → `/issuance/credential-offers.md`). Generated category pages such as `/reference` have no source file and therefore no copy; they are served as HTML only. `scripts/add-llms-pointer.ts` adds a pointer to `llms.txt` below each copy's title, and `nginx.conf` serves a copy at the page's own address to requests that send `Accept: text/markdown`. Agents that read the HTML find `llms.txt` through a link right after "Skip to main content" (`src/theme/SkipToContent`), which, like the skip link, is shown only while it has keyboard focus. The image smoke test checks these responses, see [Checks](#checks). `docusaurus-plugin-llms` reads the Markdown sources, so content rendered by components such as `SchemaReference` is not included; link to the published page for those tables.

## Where content goes

The sidebar order is Start, Cookbooks, Issuance, Presentation, Trust, Operate, Reference, Concepts, Contributing, Upgrade, then the project pages.

| Folder | Content | Page type |
| --- | --- | --- |
| `cookbooks/` | End-to-end recipes that end in a working result | Cookbook |
| `issuance/`, `presentation/`, `trust/` | One task per page for issuers, verifiers and trust setup | How-to |
| `operate/` | Deploying and running EUDIPLO: Compose, Kubernetes, TLS, database, KMS, monitoring | How-to |
| `reference/` | Exact facts: API, environment variables, CLI, payloads, field references | Reference |
| `concepts/` | How EUDIPLO works; no configuration steps | Concept |
| `contributing/` | Working on EUDIPLO itself | How-to |
| `upgrade/` | Upgrade procedure and one guide per major version | How-to |
| `troubleshooting.md` | Symptoms shared by several pages | Reference |
| `showcase.md`, `brand.md` | Project pages: who uses EUDIPLO, logo files and colors | Reference |

Page types:

- **Cookbook**: title "Cookbook: …"; sections *What you will build* (one paragraph, optional diagram), *Before you start* (prerequisites, the recipe it starts from), numbered steps that each end with a **Checkpoint**, *Troubleshooting* (symptom → cause → fix), *Next steps* (2–4 links). Reuse the values of the issue-and-verify recipe where possible (`membership-demo`, `membership`, `urn:example:membership:1`, `membership-check`). Chapters 2 and 3 of that recipe, steps 1 to 6 of *Issue after a review*, and with `E2E_USE_BUILD=true` also "Issue after a PID presentation", are walked by `apps/client/e2e/cookbook.spec.ts`; change it together with their steps.
- **How-to**: the goal in one sentence, prerequisites, steps, a minimal example, links to the reference.
- **Reference**: tables and generated components, no tutorials.
- **Concept**: explanation and diagrams, links to the how-tos.

Rules for every page:

- **One owner per topic.** Every fact lives on one page; other pages link to it in one sentence. Before you write a table or payload, check whether a page already owns it.
- **Code is the truth.** Check every field, endpoint, default and behavior against the code of the version you document.
- **Paths:** management endpoints with the `/api` prefix (`POST /api/issuer/offer`), wallet-facing endpoints without it (see `GLOBAL_PREFIX_EXCLUSIONS` in `apps/backend/src/main.helpers.ts`).
- **Short.** Lead with the task; at most three sentences of introduction; aim for under 250 lines and split a page that serves two tasks. No marketing, no textbook material, no "future work" or TODOs.
- Use mermaid only where a flow really needs it, and give every code block a language (markdownlint MD040).
- Every published page must be listed in `apps/docs/sidebars.ts`. Files and folders starting with `_` are not published; use them for partials and generated content.
- When you move or delete a page, add a client redirect in `docusaurus.config.ts` and point existing redirects at the final target (no chains). The Web Client links to pages and headings by their path (`DOCS_PAGES` in `apps/client/src/app/docs/docs-pages.ts` and a few links in its templates) and does not follow redirects: when you move a page or reword a heading it links to, update the client link too.

## Generated content

Prefer a reference generated from code over a hand-written table. `prebuild` writes the generated files to `docs/_generated/` (git-ignored, not published as pages).

| Content | Source of truth | Generator | Use on a page |
| --- | --- | --- | --- |
| Environment variables | Joi schemas combined in `apps/backend/src/platform/config/combined.schema.ts` | `scripts/generate-config-docs.ts` → `_generated/config-model.json` | `<ConfigTable group="…" />` (`src/components/ConfigTable`) |
| CLI command reference | The commander program of `apps/cli` | `scripts/generate-cli-reference.ts` → `_generated/cli-reference.md` | Imported as an MDX partial in `reference/cli.md` |
| Request bodies and configuration fields | Zod schemas registered in `scripts/schema-docs/registry.ts` | `scripts/generate-schema-docs.ts` → `_generated/schemas/` | `<SchemaReference name="…" mode="table" />` (field table) or `mode="body"` (annotated JSON sample) |
| Roles and the endpoints that accept them | `apps/backend/src/auth/roles/role.enum.ts` (member comments are the descriptions) and the `@Secured` decorators of the controllers | `scripts/generate-roles-docs.ts` → `_generated/roles.json` | `<RoleReference table="roles" />` or `table="endpoints"` (`src/components/RoleReference`) |
| Organizations that use EUDIPLO | The "Adopters" section of `ADOPTERS.md` in the repository root | `scripts/generate-adopters.ts` → `_generated/adopters.md` | Imported as an MDX partial in `showcase.md` |

To document a new Zod schema, add `{ name, schema }` to `registry.ts`, run `prebuild`, import `SchemaReference` from `@site/src/components/SchemaReference` and place the component. Field descriptions come from the schema's `.describe(…)` texts, so improve the description in the backend schema instead of the page. An unknown `name` fails the build. Descriptions that are part of a published configuration file format can't change without a new format version (`pnpm schemas:check-contract` fails); correct those with the entry's `descriptions` overrides in `registry.ts` until the next format version. Text in backticks renders as inline code in the generated tables.

`<WalletQaResults />` (`src/components/WalletQaResults`) is the one table not built at build time: it loads the published results of the hosted Wallet QA instance (`https://conformance.eudiplo.dev/v1/published`) in the reader's browser, so it is missing from the build output and `llms.txt`. The page that shows it links the results page and the feed for that reason. The rules that turn the feed into table cells are in `model.ts` next to the component, with tests in `model.test.ts`.

Generate other references that can be derived from code too, instead of writing a table by hand. The published JSON schemas for configuration files are a separate pipeline: [Configuration schemas](./configuration-schemas.md).

## Checks

CI runs on every pull request:

- `pnpm --filter @eudiplo/docs lint` (markdownlint) in the Lint job,
- `pnpm --filter @eudiplo/docs test`, `typecheck:scripts` and `build` in the Build Documentation job, which then builds the docs image and runs `deploy/smoke-test.sh` against it (content types, redirects, the Markdown copies and `Accept: text/markdown`),
- `pnpm --filter @eudiplo/client check:docs-links` in the Build Client job, which fails when a page or heading that the Web Client links to no longer exists.

The build is configured with `onBrokenLinks: 'throw'` and `onBrokenAnchors: 'throw'`, so a link to a missing page or heading fails it. The sidebar orphan check (`scripts/check-sidebar-orphans.ts`) fails when a page is missing from `sidebars.ts` or the sidebar references a page that does not exist.

## Deployment and versions

Both workflows build the documentation with `.github/workflows/deploy-site.yml` into a container image (`apps/docs/Dockerfile`: nginx serving the build, configured in `apps/docs/nginx.conf`), push it to `ghcr.io/eudiplo/docs`, and then ask [EUDIPLO/website](https://github.com/EUDIPLO/website) to deploy eudiplo.com to the same environment, built with the schemas of the same commit (production takes the CLI installer from the latest release). The dispatch uses a short-lived token of the org-owned GitHub App `eudiplo-website-deploy` (installed on EUDIPLO/website only, *Contents: write*), whose private key is the secret `WEBSITE_APP_PRIVATE_KEY` of the GitHub environment `website-deploy`; only `main` may deploy to that environment.

| Trigger | Built from | Deployed to |
| --- | --- | --- |
| Push to `main` (CI job *Deploy Preview Website & Documentation*) | `main` | Image tag `preview` (not served) |
| Release (*Versioned Release* workflow) | The release commit | Image tag `production`, served at [docs.eudiplo.com](https://docs.eudiplo.com/) |
| *Versioned Release* with `deploy_site_only` | `main`, only when no release is pending | Same as a release |

Every image also gets the tag `<environment>-<run id>`, and production also `latest`. The server runs `production` with the Podman Quadlet unit `apps/docs/deploy/docs.container` (rootless, behind Traefik), and `podman-auto-update.timer` pulls a new `production` image on its next run; a container that does not get healthy is rolled back. To go back to an older build, pin a `production-<run id>` tag in the unit. The unit serves docs.eudiplo.com, the canonical address, and the former docs.eudiplo.dev. Auto-update only replaces the image: after changing the unit, copy it to the server, then run `systemctl --user daemon-reload` and `systemctl --user restart docs.service`. No deployment secret is needed: the workflow's own token pushes the image.

So docs.eudiplo.com describes the latest release, and the preview image describes `main`. A `docs:` commit triggers no release, so documentation-only changes reach production by running *Versioned Release* with `deploy_site_only`. It refuses to deploy while a release is pending, because `main` could then document unreleased behavior; release first in that case.

The website publishes [eudiplo.com/.well-known/security.txt](https://eudiplo.com/.well-known/security.txt) (RFC 9116) from `security.txt` in EUDIPLO/website. Its build adds the `Expires` field, 360 days after the build date, and fails when a `Contact` value is missing from `SECURITY.md` in this repository. Production checks against `SECURITY.md` of the latest release, so a new contact can go into `security.txt` only once a release has shipped it. The website repository redeploys production once a month, so `Expires` does not lapse. `docs.eudiplo.com/.well-known/security.txt` redirects to that file (`apps/docs/nginx.conf`).

The former address, docs.eudiplo.dev, redirects to the same path on docs.eudiplo.com (`apps/docs/nginx.conf`). Released backends, CLIs and Web Clients link to it, so it has to keep working.

The site has no per-version copies (`versioned_docs/` does not exist). Documentation of an older release is the `apps/docs/docs` folder at its git tag, which is how the [upgrade overview](../upgrade/index.md) links to old upgrade guides.

Document the behavior of `main`. A change that breaks existing setups also needs an entry in the upgrade guide of the next major (see [Releases](./releases.md#commit-messages)).
