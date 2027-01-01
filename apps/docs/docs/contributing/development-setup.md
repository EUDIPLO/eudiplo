---
title: Development Setup
---

# Development setup

This page gets the repository running from source: backend, web client and documentation. To run a released version instead, follow the [Foundation cookbook](../cookbooks/foundation.md).

## Prerequisites

- **Node.js 22.22.3 or newer** (the backend's `engines` field; CI and the Docker images use Node 26).
- **pnpm** in the version pinned by `packageManager` in the root `package.json`. Enable it with `corepack enable`. Node 25 and newer no longer ship Corepack: run `npm install -g corepack` first.
- **Git**.
- **Docker** (optional): needed for the PostgreSQL, Vault and S3 E2E suites, the OIDF conformance tests and the Compose setup.

No local Node.js? Use the [dev container](#dev-container).

## 1. Install

```bash
git clone https://github.com/EUDIPLO/eudiplo.git
cd eudiplo
corepack enable
pnpm install
```

`pnpm install` also installs the Husky Git hooks described in [Code quality](./code-quality.md#git-hooks).

## 2. Build the shared packages

The backend and the CLI import `@eudiplo/config-format`, the client imports `@eudiplo/sdk-core`. Both are consumed from their `dist/` build.

The backend's `dev`, `start`, `start:debug`, `test`, `test:watch`, `test:debug`, `test:e2e:local`, `test:e2e:watch` and `test:oidf` scripts and the CLI's `dev` script build the workspace packages they depend on first (their `build:deps` script). The build is incremental, so it does almost nothing when the package is unchanged. The `build` scripts of the backend and the CLI do not: `pnpm build` at the root builds packages in dependency order, and for a single package run `pnpm --filter @eudiplo/config-format build` first. Build `@eudiplo/sdk-core` yourself:

```bash
pnpm --filter @eudiplo/sdk-core build
```

Rebuild `@eudiplo/sdk-core` after you change it. A change to `@eudiplo/config-format` reaches a running `pnpm dev:backend` only after you restart it or run `pnpm --filter @eudiplo/config-format build`: the backend uses an injected copy of the package (`injectWorkspacePackages` in `pnpm-workspace.yaml`), which pnpm refreshes after a `build` script, not after a plain `tsc --watch`.

## 3. Configure the backend

The backend reads `.env` from its working directory. For `pnpm dev:backend` that is `apps/backend/.env`:

```bash
cp .env.example apps/backend/.env
```

Set `MASTER_SECRET` (for example `openssl rand -base64 32`), `AUTH_CLIENT_ID` and `AUTH_CLIENT_SECRET`. The defaults use SQLite and local file storage. Every variable is listed in the [environment variable reference](../reference/environment-variables.md).

Settings you often need locally:

| Variable | Purpose |
| --- | --- |
| `PUBLIC_URL` | URL wallets use to reach the backend (`.env.example`: `http://localhost:3000`). A wallet on a phone needs a public HTTPS URL; the [Foundation cookbook](../cookbooks/foundation.md) shows how to get one with a tunnel. |
| `OUTBOUND_URL_ALLOW_HTTP=true`, `OUTBOUND_URL_ALLOW_PRIVATE_NETWORK=true` | Webhooks, attribute providers, the KMS providers of a tenant `kms.json`, metadata imports, schema metadata downloads, trust lists, status lists, federation entities, the EUDI Hub, and external or upstream authorization servers reject HTTP and private or loopback targets by default, and a federation `entityId` must be `https`. Enable both to call services on your machine. The dev container sets both. |
| `CONFIG_IMPORT_MODE=upsert` | Imports the tenant configuration in `CONFIG_FOLDER` (default: `assets/config`, the demo tenant) on every start. The default is `disabled`. |

## 4. Run the applications

| Command | Starts | URL |
| --- | --- | --- |
| `pnpm dev:backend` | Backend (builds `@eudiplo/config-format`, then `nest start --watch`) | `http://localhost:3000`, Swagger UI at `/api/docs` |
| `pnpm dev:client` | Web client (`ng serve`; runs `gen:api` first) | `http://localhost:4200` |
| `pnpm --filter @eudiplo/docs start` | Documentation with live reload ([run `prebuild` once first](./documentation.md#run-it-locally)) | `http://127.0.0.1:3003` |

`pnpm dev` starts every package that has a `dev` script in parallel (backend, client and the SDK in watch mode), except the CLI, whose `dev` script runs a single command. Other backend scripts: `start` (no watch), `start:debug` (watch with the Node inspector), `start:prod` (runs `dist/main.js`).

An example webhook receiver and attribute provider and a reference service for the `http` KMS provider live in [EUDIPLO/examples](https://github.com/EUDIPLO/examples). Run them there when you want a real receiver instead of `nock`.

To run the published images instead of your source, use the root `docker-compose.yml` (`docker compose up -d`); it reads the root `.env` and mounts `./assets` as configuration.

## 5. Regenerate generated code

| Command | Regenerates | When |
| --- | --- | --- |
| `pnpm gen:api` | JSON schemas from the backend Zod/DTO schemas: `schemas/*.schema.json`, the client's `utils/schemas.json`, the CLI validator registry and `.vscode/settings.json` | After changing a configuration or import schema. Runs automatically before the client's `dev`, `build` and `test`. Does not need a running backend. |
| `pnpm gen:sdk` | `packages/eudiplo-sdk-core/src/api` from `http://localhost:3000/api/docs-json`, then builds the SDK | After changing a management endpoint or DTO. **Needs a running backend.** |
| `pnpm gen:all` | Both, in that order | |

Commit the regenerated files with the change that caused them. CI fails when the SDK does not match the backend's OpenAPI document. `pnpm sdk:check` runs the same check locally: it builds the backend, starts it on a free port with a temporary data folder and compares the result with `packages/eudiplo-sdk-core/src/api` without changing tracked files. It rebuilds `apps/backend/dist`, so stop a `pnpm dev:backend` of the same checkout first. Format snapshots under `schemas/v*/` are not regenerated; see [Configuration schemas](./configuration-schemas.md).

## Database migrations

The backend applies pending migrations on startup (`DB_MIGRATIONS_RUN=true`, the default). To work with migrations manually, run from `apps/backend`:

```bash
pnpm migration:create src/database/migrations/AddMyColumn   # new, empty migration
pnpm migration:show                                         # applied and pending migrations
pnpm migration:run
pnpm migration:revert                                       # reverts the last migration
```

The TypeORM CLI reads `apps/backend/.env` and the root `.env` and uses the same database defaults as the backend (`src/database/data-source.ts`); with SQLite, that is `tmp/service.db` in the repository. Migrations are written by hand, because each one must work on SQLite and PostgreSQL; there is no generator. How to write one: [Backend architecture](./backend-architecture.md#a-database-migration).

## Iterate on tenant configuration

Against the backend from source:

1. Edit the files under `CONFIG_FOLDER/<tenant-id>/` (for example `assets/config/demo/`).
2. Validate them with the CLI from source:

    ```bash
    pnpm --filter @eudiplo/cli assets:sync   # once; the CLI bundles the schemas
    pnpm --filter @eudiplo/cli dev config validate tenant ../../assets/config/demo
    ```

3. Restart the backend so the startup import runs again (`CONFIG_IMPORT_MODE=upsert` applies changed files).

Against an instance managed by the CLI (`eudiplo init`), the loop is:

```bash
eudiplo config tenant validate acme   # files in config/acme/
eudiplo down && eudiplo up            # restart so the startup import runs again
eudiplo doctor                        # reachability and health
eudiplo logs --follow                 # backend and client logs
```

The CLI project keeps its runtime environment in `.eudiplo.env`, the Compose file in `eudiplo.compose.yaml` and the configuration in `config/` (`config/kms.json`, `config/<tenant-id>/…`). Restart after changing `.eudiplo.env`. Command details: [CLI](../operate/cli.md).

## Dev container

The repository ships a VS Code dev container (`.devcontainer/`) with Node.js, pnpm, Git and the recommended extensions. Open the folder in VS Code and run **Dev Containers: Reopen in Container**; `pnpm install` runs automatically. GitHub Codespaces uses the same configuration. The container sets `PUBLIC_URL`, `MASTER_SECRET`, `AUTH_CLIENT_SECRET` and both `OUTBOUND_URL_ALLOW_*` flags and forwards ports 3000 and 4200. Details: [`.devcontainer/README.md`](https://github.com/EUDIPLO/eudiplo/blob/main/.devcontainer/README.md).

## Repository layout

```text
.
├── apps/
│   ├── backend/        # @eudiplo/backend: NestJS API and protocol implementation
│   ├── client/         # @eudiplo/client: Angular web client
│   ├── cli/            # @eudiplo/cli: the eudiplo command-line tool and its installer (eudiplo.com/install.sh)
│   └── docs/           # @eudiplo/docs: this documentation site (Docusaurus)
├── packages/
│   ├── eudiplo-config-format/  # @eudiplo/config-format: config envelope, format versions, migrations
│   └── eudiplo-sdk-core/       # @eudiplo/sdk-core: generated API client and helpers (published to npm)
├── schemas/            # generated JSON schemas; schemas/v*/ holds the published, immutable snapshots
├── assets/config/demo/ # demo tenant configuration (startup import, `eudiplo demo` template)
├── deployment/         # Docker Compose and Kubernetes examples
├── monitor/            # OTel Collector, Prometheus, Alertmanager, Grafana, Loki, Tempo (optional cAdvisor)
└── scripts/            # schema generation, release and CI helpers
```

The landing page at eudiplo.com lives in its own repository, [EUDIPLO/website](https://github.com/EUDIPLO/website). It publishes `schemas/v*/` and `apps/cli/install.sh` from this repository, and holds the blog: posts are Markdown files in `src/content/blog/`, as its README describes under "Write a blog post".

Add a dependency to the package that uses it (`pnpm --filter @eudiplo/backend add <name>`). The root `package.json` only holds tooling shared by several packages.

`pnpm-workspace.yaml` protects every install, including `--frozen-lockfile`, against compromised npm releases:

- `minimumReleaseAge` rejects versions published less than 7 days ago. For an urgent security fix, add the exact version to `minimumReleaseAgeExclude` and remove the entry once the version is old enough. In a terminal, pnpm offers to add the entry for you; decline unless it is such a fix.
- `trustPolicy: no-downgrade` rejects a version with weaker publishing evidence than earlier releases of the package. Find out why before you add the exact version to `trustPolicyExclude`, and note the reason next to it.
- `allowBuilds` lists the packages whose install scripts may run. Set a new package to `false` if it works without its script.

Only minor and patch updates in Dependabot's `npm-dev` group (types, linters and test tools, listed in `.github/dependabot.yml`) merge without a review. Do not add a tool there that builds or publishes a release. For every other update, read the changes of security-relevant packages before you approve.

## Troubleshooting

| Symptom | Fix |
| --- | --- |
| Backend exits with a configuration validation error | A required variable is missing in `apps/backend/.env`; the message names it. |
| `Cannot find module '@eudiplo/config-format'` or `@eudiplo/sdk-core` | Build the shared packages ([step 2](#2-build-the-shared-packages)). |
| pnpm fails with `ERR_PNPM_MINIMUM_RELEASE_AGE_VIOLATION`, `ERR_PNPM_NO_MATURE_MATCHING_VERSION`, `ERR_PNPM_TRUST_DOWNGRADE` or `ERR_PNPM_LOCKFILE_RESOLUTION_VERIFICATION` | A version is too new or has weaker publishing evidence, see [`pnpm-workspace.yaml`](#repository-layout). |
| Webhook or attribute provider on `localhost` is rejected | Set both `OUTBOUND_URL_ALLOW_*` flags. |
| The **Build Backend** job or `pnpm sdk:check` reports a stale SDK | Start the backend of your branch, run `pnpm gen:sdk` and commit `packages/eudiplo-sdk-core/src/api`. |
| `pnpm gen:sdk` fails to fetch the spec | Start the backend first; the generator reads `http://localhost:3000/api/docs-json`. |
| Port 3000 is busy | Stop the other backend or Compose stack; E2E tests also need the port. |
