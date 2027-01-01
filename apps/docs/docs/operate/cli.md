---
title: CLI
---

# EUDIPLO CLI

The `eudiplo` command creates and runs Compose deployments, registers existing
deployments, and checks any of them with `doctor`. This page shows how to install
it and use it; every command and option is listed in the
[CLI reference](../reference/cli.md). The
[Manage an instance with the CLI](../cookbooks/manage-with-cli.md) cookbook
walks through day-to-day work on a running instance.

## Install

**Linux (x64, arm64) and macOS (Apple silicon):**

```bash
curl -fsSL https://eudiplo.com/install.sh | bash
eudiplo --version
```

The installer downloads the standalone binary of the latest release, checks it
against the release's `SHA256SUMS.txt` and installs it to `~/.local/bin`
(override with `EUDIPLO_INSTALL_DIR`). If that directory is not on your `PATH`,
the installer prints the line to add to your shell profile:

```bash
export PATH="$HOME/.local/bin:$PATH"
```

On Linux, the binary needs the system library `libatomic.so.1`. Most desktop
distributions ship it, but minimal server and container images often do not.
The installer runs the binary once and, if the library is missing, stops with
the command that installs it (it has already printed the `PATH` line, if one is
needed), for example:

```bash
sudo apt-get install -y libatomic1   # Debian, Ubuntu
sudo dnf install -y libatomic        # Fedora, RHEL and its clones
```

**Intel Macs, other architectures and musl-based Linux such as Alpine:** no
standalone binary is published that runs there. The installer falls back to
`npm install -g @eudiplo/cli`, which needs Node.js 22.12 or newer and npm.

**Windows, or with Node.js:** use the npm package, or the Windows x64 archive
from the [GitHub releases](https://github.com/EUDIPLO/eudiplo/releases).

```bash
npm install -g @eudiplo/cli   # installs the `eudiplo` command
npx @eudiplo/cli --version    # one-off run without installing
```

`eudiplo --version` and `eudiplo -v` print the installed CLI version offline.
`eudiplo version [--format text|json]` also checks for a newer CLI. The
default text output (`--format text`) shows how to update for the way the
CLI was installed. If the lookup fails or the release version is unrecognized,
the text output prints `latest unavailable: …`. The command still exits
successfully.

| Installation                     | Latest version from | Update hint                                                                            |
| -------------------------------- | ------------------- | -------------------------------------------------------------------------------------- |
| npm (`npm install -g`)           | npm registry        | `npm install -g @eudiplo/cli@latest`                                                   |
| `npx @eudiplo/cli`               | npm registry        | `npx @eudiplo/cli@latest`                                                              |
| Standalone binary (`install.sh`) | GitHub releases     | `curl -fsSL https://eudiplo.com/install.sh \| bash`                                    |
| Windows x64 archive              | GitHub releases     | download the Windows archive from `https://github.com/EUDIPLO/eudiplo/releases/latest` |

For scripts, `eudiplo version --format json` writes one object to stdout.
`name` and `currentVersion` identify the installed package.

```json
{
  "name": "@eudiplo/cli",
  "currentVersion": "10.1.0",
  "latestVersion": "10.2.0",
  "status": "update-available"
}
```

| `status` | Meaning |
| --- | --- |
| `update-available` | The published release is newer than the installed CLI. |
| `up-to-date` | The two versions have the same major, minor and patch numbers. |
| `ahead` | The installed CLI is newer than the published release. |
| `unavailable` | The lookup failed, the installation method is unknown, or the installed or release version was unrecognized. `latestVersion` is `null`. |

When available, `latestVersion` is a `major.minor.patch` string. Each part
must be a nonnegative JavaScript safe integer without leading zeros. GitHub
tags may start with `v`. Both formats ignore a pre-release suffix such as
`-rc.1` when comparing versions. Text displays the suffix, while JSON reports
`10.2.0` for `v10.2.0-rc.1`. Both formats treat any other version, for example
`10.2` or one with `+build` metadata, as unavailable.

Both formats exit 0 even if the lookup fails. Check `status` in scripts.
An unsupported format exits 1 before any lookup. Version checks do not read
or change the instance file.

To uninstall, delete the
binary (`rm ~/.local/bin/eudiplo`) or run `npm uninstall -g @eudiplo/cli`;
`~/.eudiplo` holds your instance registrations.

Running Compose deployments additionally needs Docker with Compose v2 or Podman
with `podman compose`. Docker is preferred; set
`EUDIPLO_CONTAINER_RUNTIME=podman` (or `docker`) to choose explicitly.

## Instances

Every command acts on an *instance*: a registered deployment with a name, a
target and its public API URL. Instances are stored in `~/.eudiplo/config.json`
(change the directory with `EUDIPLO_CLI_HOME`, or the file with
`EUDIPLO_CLI_CONFIG`). The CLI adds no secrets of its own to it.

| Target       | Created by                                   | Lifecycle commands                                  |
| ------------ | -------------------------------------------- | --------------------------------------------------- |
| `compose`    | `eudiplo demo`, `eudiplo init`               | `up`, `down`, `ps`, `logs`, `restart`, `pull`, `upgrade` |
| `kubernetes` | `eudiplo instance add --target kubernetes`   | `ps`, `logs`, `restart`                             |
| `external`   | `eudiplo instance add` (default target)      | none                                                |

`doctor`, `status`, `open` and the `config` commands work for every target.

For commands selecting a single instance, omit `--instance` to use the default
or pass a non-empty name. An explicitly empty value is an error, not a request
to use the default. `init` and the `config tenant` commands reject an empty
value too. Without `--instance`, `init` uses the name `local`.

```bash
eudiplo instance ls                  # list, the default is marked
eudiplo instance show staging        # details; the default without a name
eudiplo instance use production      # make it the default
eudiplo doctor --instance staging    # or pick one per command
eudiplo instance update staging --url https://staging.example.com
eudiplo instance update staging --no-client-url   # drop the client URL
eudiplo instance rename prod production           # the default follows the rename
eudiplo instance remove old-staging  # unregister (does not touch the deployment)
eudiplo instance remove production --default staging  # remove the default, pick the next
```

Use these commands instead of editing the file: each change is checked before
it is written, a new file is owner-only (`0600`) and a symlinked file keeps its
link. Removing the default needs `--default <name>` unless it is the last
instance. Keep credentials out of instance URLs: `add` and `update` warn that
they are stored in plain text, the CLI cannot use them for its requests, and
its output masks them as `https://***@host/` (`open` leaves them out of the
browser launch; `open --print`, and `open` outside a terminal, print the URL
as configured).

`eudiplo instance list` (alias `ls`) uses text by default. With
`--format json`, stdout contains `defaultInstance` (`null` if unset) and
`instances`, an array containing `name`, `target` and masked `url` for each
instance, sorted by name as in the text output. An empty registry returns an
empty array and exit code 0. If the configuration cannot be loaded, the reason
goes to stderr, stdout stays empty and the exit code is 1.

`eudiplo config validate` checks the instance file. For scripts, add
`--format json`: it prints `valid`, `configPath`, `defaultInstance` (`null` if
unset) and `instances` with the `name`, `target` and masked `url` of each. An
invalid file prints no report: the reason goes to stderr and the exit code is 1.
A missing file counts as valid, with no instances.

`eudiplo status` prints the default instance and its health check as text.
Use `--instance` to select another instance. For scripts, `--format json`
writes one object to stdout.

```bash
eudiplo status --instance staging --format json
```

```json
{
  "name": "staging",
  "target": "external",
  "url": "https://staging.example.com",
  "health": {
    "status": "pass",
    "message": "https://staging.example.com/health returned HTTP 200"
  }
}
```

`health.status` is `"pass"` or `"fail"`. It is `"fail"`, and the command exits
with code 1, if the health endpoint returns an error or cannot be reached. An
invalid configuration or unknown instance produces no report. The error goes to
stderr and the exit code is 1.

Commands that call the management API read credentials from the environment,
never from the instance file (see [Environment variables](#environment-variables)).

## Demo or init

| Command          | Purpose                                         | Compose project | Credentials                | Binds to       |
| ---------------- | ----------------------------------------------- | --------------- | -------------------------- | -------------- |
| `eudiplo demo`   | Throwaway local demo with the demo tenant       | `eudiplo-demo`  | `root` / `root`            | `127.0.0.1`    |
| `eudiplo init`   | A deployment you keep and configure             | `eudiplo`       | generated client secret    | `0.0.0.0`      |

Both register the instance `local` and use ports 3000 and 4200. Stop the demo
with `eudiplo down` before you run `init`, or the new stack fails on the ports
and `init` replaces the `local` registration. Use `init --instance <name>` to
keep both registrations.

Both use the image tag `latest` unless you pass `--image-tag` or set
`EUDIPLO_IMAGE_TAG` (a release such as `10.0.0`, `main`, or `sha-<commit>`).
Pick a release of the CLI's version or newer (`eudiplo --version`): the CLI
writes `config/kms.json` and tenant files in its own configuration format
versions, and format versions also rise in minor releases, so older images may
refuse them.

`init` asks for the directory, [preset](index.md#presets-and-profiles), public
URL, auth client and web client URL; in scripts pass them as flags with
`--no-interactive`. It writes `.eudiplo.env` (owner-only permissions),
`eudiplo.compose.yaml` and a `config/` folder that is mounted at `/app/config`
and imported on start (`CONFIG_IMPORT_MODE=create`). The
[production VM cookbook](../cookbooks/production-vm.md) walks through it.

The web client URL (`--client-url`, default `http://localhost:4200`) says where
your users open the web client: on its own host, such as
`https://console.example.com`, or under a path of the backend's host, such as
`https://eudiplo.example.com/console/`. `init` registers it as the instance's
client URL and writes the matching settings to `.eudiplo.env`:

| Setting            | Written when                       | Value                                   |
| ------------------ | ---------------------------------- | --------------------------------------- |
| `API_BASE_URL`     | the client is not on `localhost` or a loopback address | the public URL, prefilled on the login page |
| `CORS_ORIGINS`     | the client is not on `localhost` or a loopback address | the client's origin, the only browser origin the management API accepts |
| `CLIENT_BASE_HREF` | the URL has a path                 | the path, for example `/console/`       |

The reverse proxy in front still has to route the client's host or path to
port 4200 ([TLS and reverse proxies](tls.md)). A client URL you give cannot be
the backend's address without a path, and `--client-url` is not available with
`--demo`.

Like every other value in it, these settings are written only when `init`
creates `.eudiplo.env`, or replaces it with `--force`. Running `init` again with
another client URL in an existing project updates the registered client URL
only; change the three variables in `.eudiplo.env` by hand and run
`eudiplo up`.

## Compose instances

```bash
eudiplo up                                  # docker compose up -d
eudiplo ps
eudiplo logs                                # recent logs of all services, then exit
eudiplo logs --service eudiplo --follow --tail 100 --since 10m
eudiplo restart --service eudiplo-client
eudiplo down                                # add --volumes to delete the data
```

`logs` prints and exits unless you pass `--follow`. `--service` must name a
service of the project. Options that `up`, `down`, `ps`, `logs`, `restart` and
`pull` do not define, and everything after `--`, are passed to
`docker compose`, for example `eudiplo down --volumes --remove-orphans`. Write
`--volumes` in full: `-v` prints the CLI version.

The backend runs as the owner of the project's `config/` folder, not as root:
`eudiplo init` writes that owner to `EUDIPLO_USER` in the env file, and the
Compose file starts the backend as `EUDIPLO_USER`. On Windows, and when root
owns `config/`, nothing is written and the backend runs as `1000:1000`. Files it only reads,
such as a PKCS#11 library or mTLS keys, must be readable by that user, and
`eudiplo doctor` reports files of root in `config/`
([Non-root user](docker-compose.md#non-root-user)). With an image of 11.0 or
later that does not run as root, `eudiplo up`, `demo` and `init --start` print
the `chown` command when `config/` is mounted writable, as `init` sets it up,
and holds files of root. They then start the containers. With rootless Podman, see
[Rootless Podman](docker-compose.md#non-root-user) there.

### Upgrade the application

`eudiplo upgrade` changes the backend and client images of a Compose instance,
not the CLI:

```bash
eudiplo upgrade --image-tag 10.0.1
```

It changes the `EUDIPLO_IMAGE` and `EUDIPLO_CLIENT_IMAGE` lines of the env
file, and for 11.0 the user setup below. Before asking for confirmation it shows the old and new tags, links
the upgrade guide for every major version you cross, and warns about downgrades
and tags it cannot compare, such as `latest`. It then pulls the images and
recreates the services; if the pull fails, the old tags are restored.
Non-interactive runs need `--yes`. Lines that still point at
`ghcr.io/openwallet-foundation/` (releases up to 8.1.0) are moved to
`ghcr.io/eudiplo/`. If a line points at another image (another registry, a
digest or no tag), `upgrade` stops without changing anything; update that line
yourself.

An upgrade to a tag of 11 or later, or to a tag without a version such as
`latest`, also prepares the project for the
[non-root image](docker-compose.md#non-root-user):

- It adds `EUDIPLO_USER=<uid>:<gid>`, the owner of `config/`, to the env file
  when the file does not set it.
- A Compose file that does not use `EUDIPLO_USER` and is unchanged since
  `eudiplo init` is replaced with the current template; the previous one is
  kept next to it with the suffix `.bak`. A Compose file you changed is kept,
  and the template is written next to it with the suffix `.new`: copy its
  `user:` line, the `nocopy` uploads mount, the `eudiplo-uploads-owner`
  service and the `depends_on` entry for it into your file.
- Files of root in `config/`, which releases up to 10.1 wrote when they ran the
  backend as root, are listed with the `sudo chown` command that fixes them.

When root owns `config/` itself, `upgrade` changes nothing and names the
`sudo chown` command to run first. The preview lists these changes, and a
failed pull restores the files. With a
changed Compose file or files of root, `upgrade` pulls the images but does not
recreate the services; run `eudiplo up` after fixing them.

Migrations run when the new backend starts and cannot be undone by going back
to the old tag, so [back up](production-checklist.md#backups) first.
`eudiplo pull` downloads the configured images without changing anything.
Neither command removes volumes.

## Kubernetes instances

The CLI never applies manifests. It inspects and restarts the workloads you
deployed (see [Kubernetes](kubernetes.md)):

```bash
eudiplo instance add production \
  --target kubernetes \
  --url https://eudiplo.example.com \
  --context production \
  --namespace eudiplo

eudiplo ps --instance production
eudiplo logs --instance production --service backend --follow --tail 100
eudiplo restart --instance production --service backend
```

- `--context` and `--namespace` are passed explicitly to every `kubectl` call,
  so a command never acts on your current kubeconfig context.
- The workloads default to `backend=deployment/eudiplo` and
  `client=deployment/eudiplo-client`. Override them with
  `--workload backend=deployment/eudiplo-api,client=deployment/eudiplo-web`.
  `logs` and `restart` need `--service` when more than one workload is
  configured.
- `restart` prints workload, namespace and context, runs
  `kubectl rollout restart` and waits for the rollout (`--no-wait` returns
  immediately).
- `--read-only` registers an instance on which `restart` is refused.
- Options that `ps`, `logs` and `restart` do not define are passed to
  `kubectl`, for example `--timestamps` for `logs`.
- Set `EUDIPLO_KUBECTL` to use a `kubectl` binary that is not on the `PATH`.

`eudiplo doctor` reads the namespace and checks the permissions with
`kubectl auth can-i`. `restart` waits with `kubectl rollout status`, which
watches the deployment (not with `--no-wait`). A Role for the CLI:

```yaml
apiVersion: rbac.authorization.k8s.io/v1
kind: Role
metadata:
  name: eudiplo-cli
  namespace: eudiplo
rules:
  - apiGroups: [""]
    resources: ["namespaces"]   # in a Role: only the Role's own namespace
    verbs: ["get"]
  - apiGroups: [""]
    resources: ["pods", "pods/log"]
    verbs: ["get", "list"]
  - apiGroups: ["discovery.k8s.io"]
    resources: ["endpointslices"]
    verbs: ["get", "list"]
  - apiGroups: ["apps"]
    resources: ["deployments"]
    verbs: ["get", "list", "watch", "patch"]   # drop watch and patch for --read-only instances
```

## Check an instance with doctor

```bash
export EUDIPLO_CLIENT_ID=root EUDIPLO_CLIENT_SECRET='<secret>'
eudiplo doctor --instance production --strict
```

`doctor` checks the public URL (HTTPS), API reachability, `/health`, TLS
certificate expiry (warning within 30 days), authentication, CLI/backend
version compatibility, KMS provider health and web client reachability, plus
the driver: the container runtime, Compose files, container health and files
of root in `config/` (which the backend cannot write) for Compose; `kubectl`, namespace, permissions, workloads and service endpoints for
Kubernetes. The version check fails on a different major version and warns on
a different minor version. Within one minor version, it also warns for a
backend of 10.1.0 or older with a later CLI, which read the escaped form `$${`
of configuration files differently.

Text is the default (`--format text`). Each check reports `PASS`, `WARN`, `FAIL`
or `SKIP`. Without `--instance`, `doctor` checks the default instance.
`--all` takes precedence over `--instance` and checks every registered
instance in JavaScript `Object.keys` order. Names that are array indices come
first in ascending numeric order. Other names keep their order in the file.
For example, `z`, `10`, `02`, `2`, `a` are checked as `2`, `10`, `z`, `02`, `a`.

The CLI gets its token from the built-in `POST /api/oauth2/token`. Without
`EUDIPLO_CLIENT_ID` and `EUDIPLO_CLIENT_SECRET`, the authentication check warns
(which fails `--strict`) and the version and KMS checks are skipped. With an
external OIDC provider that endpoint is disabled, so the authenticated checks
fail when the variables are set.

KMS provider health is read per tenant, so with the root client the KMS check
is skipped; a
[tenant client](tenants-and-access.md#api-clients-with-least-privilege) with
`issuance:read`, `presentation:read` or `keys:manage`, or a role that includes
one of them, covers it too.

### Use doctor in scripts

```bash
eudiplo doctor --instance staging --strict --format json
eudiplo doctor --all --format json
```

JSON mode writes one object to stdout. The `instances` array contains a
`name`, deployment `target`, ordered `checks` and a `summary` for each selected
instance. Here the staging instance uses HTTP and has no client credentials.
The first command exits with code 1 because `--strict` counts warnings.

```json
{
  "instances": [
    {
      "name": "staging",
      "target": "external",
      "checks": [
        { "name": "public URL", "status": "warn", "message": "http://staging.example.com/ does not use HTTPS" },
        { "name": "API reachability", "status": "pass", "message": "http://staging.example.com/api/docs returned HTTP 200" },
        { "name": "health endpoint", "status": "pass", "message": "http://staging.example.com/health returned HTTP 200" },
        { "name": "TLS certificate", "status": "skip", "message": "http://staging.example.com does not use HTTPS, so there is no certificate to check." },
        { "name": "authentication configuration", "status": "warn", "message": "Set EUDIPLO_CLIENT_ID and EUDIPLO_CLIENT_SECRET when commands need authenticated API access." },
        { "name": "version compatibility", "status": "skip", "message": "Needs authentication: EUDIPLO_CLIENT_ID and EUDIPLO_CLIENT_SECRET are not set." },
        { "name": "KMS providers", "status": "skip", "message": "Needs authentication: EUDIPLO_CLIENT_ID and EUDIPLO_CLIENT_SECRET are not set." },
        { "name": "client connectivity", "status": "skip", "message": "No client URL configured for this instance." }
      ],
      "summary": { "pass": 2, "warn": 2, "fail": 0, "skip": 4 }
    }
  ],
  "failed": true
}
```

Use `status` and the counts in `summary` for decisions. Select a check by its
`name`, which stays the same within a major version. The `message` is for people
and can change in any release. A minor release can add checks and fields, so
ignore those you do not know.

Every instance reports the eight checks of the example. The driver adds its own:

| Target | Driver checks |
| --- | --- |
| Compose | `container runtime`, `compose provider`, `service containers`, `config folder owner`, `compose file` |
| Kubernetes | `kubectl`, `cluster scope`, `namespace`, `permissions`, `workload`, `pods`, `service endpoints` |

A name can occur more than once: `compose file` for each file, `permissions` for
each permission and `workload` for each workload. Look at all entries with that
name instead of indexing by it.

A driver check can also be missing. Without a container runtime, Compose leaves
out `compose provider` and `service containers`; the missing runtime is only a
`warn`. An instance without registered Compose files, for example one added with
`instance add --target compose`, has no `compose file` check. Kubernetes stops at
the first failure of `kubectl`, `cluster scope` or `namespace`. Do not read a
missing check as passed.

JSON messages leave out details of the deployment:

- URLs show the origin and a fixed endpoint label. Requests still use the
  configured paths, but JSON omits those paths, user info, queries and fragments.
- The KMS check counts the providers, for example `1/2 provider(s) unhealthy`,
  without their IDs, types and latencies.
- The TLS check omits the certificate issuer.
- The version check shows the backend version as `major.minor.patch`, or
  `(unknown)`.
- Kubernetes permission checks identify the verb and resource (for example,
  `get pods/log`) without the namespace.
- Raw exceptions, local paths and tool output are omitted. Most Compose and
  Kubernetes checks read `Driver details omitted.`, because their messages can
  contain such details or names from the deployment.

Use text locally to see these details, for example which KMS provider or
workload failed. Text masks URL user info too.

Both formats exit with code 1 for any `fail`, or any `warn` with `--strict`.
Otherwise the exit code is 0. A `skip` never fails. The JSON field `failed`
is true when any selected instance makes the run fail. Check failures still
produce a complete report. If configuration loading, instance selection or
diagnostics abort the command, JSON mode writes an error to stderr, leaves
stdout empty and exits with code 1. Configuration validation errors omit
rejected values.

## Troubleshoot sessions

```bash
export EUDIPLO_TOKEN='<access token>'
eudiplo session list --type presentation --status failed,expired
eudiplo session show <id>
eudiplo session logs <id>
eudiplo session watch <id>
```

The `session` commands call the
[session endpoints](../concepts/sessions.md#finding-sessions) with the token
from `--token` or `EUDIPLO_TOKEN`, which decides the tenant and the sessions
they see ([roles](tenants-and-access.md#api-clients-with-least-privilege)).
With only `sessions:read`, sessions a wallet can still use answer as not
found; watching an open offer or request needs `issuance:offer` or
`presentation:request`.

- `list` shows one page (`--page`, `--page-size` up to 100) or all with
  `--all`, filtered by `--type`, `--status` (comma-separated), `--search`,
  `--credential-config`, `--presentation-config`, `--failure-code`,
  `--created-from` and `--created-to`.
- `show` prints type, status, times, configurations, failure, outcome and the last refused credential request;
  `logs` prints the log entries with time, level and stage.
- `watch` prints each status change from the
  [event stream](../presentation/receive-results.md#server-sent-events) until
  a final status. If the stream fails, is not an event stream or ends early,
  it says so and polls every 3 seconds (`--interval`); a rejected token
  (401 or 403) stops it with an error. Behind a proxy that
  buffers the stream, pass `--poll`. Exit code 0 for `completed`, 1 for the
  other final statuses, 130 for Ctrl+C.

The output leaves out claims, presented credentials, caller references, the
values a wallet redeems a session with and log details; `show` names the
fields it left out. `--json` is redacted the same way, `--raw` prints the API
response as it is.

`cancel`, `revoke` and `delete` ask for confirmation, or need `--yes` without
a terminal:

- `cancel <id>` [cancels an offer](../concepts/sessions.md#cancelling-an-offer)
  a wallet has not used yet (`--reason`; role `issuance:offer` or
  `presentation:request`).
- `revoke <id>` [revokes](../issuance/revocation.md) the session's credentials
  (role `credentials:status`), optionally only those of `--credential-config`,
  with a [reason code](../issuance/revocation.md#reasons-and-requester) and
  `--comment`. It prints their status afterwards and exits with 1 if one is
  not revoked.
- `delete <id>` deletes the session and its logs (role `issuance:offer` or
  `presentation:request`) without revoking its credentials; it refuses a
  session [kept by retention or a legal hold](data-retention.md).

## Reconcile status lists after a restore

```bash
eudiplo status-lists reconcile --dry-run --register-export before-restore.jsonl
```

Re-applies revocations and suspensions from the event register that a database
restore undid, and signs the changed lists again (role `credentials:status`,
token via `--token` or `EUDIPLO_TOKEN`). `--dry-run` only reports.
`--register-export` checks an export taken before the restore offline and
reports when the register no longer holds its head; `--apply-export` then also
re-applies the export's status changes and reserves the indexes of the
credentials it records as issued. Both need `tenant:admin`. The exit code is 1 when the register is
behind and `--apply-export` was not given. See
[Database](database.md#back-up-and-restore).

## Verify the event register

```bash
eudiplo events export --output acme.jsonl
eudiplo events verify acme.jsonl --checkpoints checkpoints/ --checkpoint-key <thumbprint>
```

`events export` downloads the tenant's [event register](../concepts/event-register.md)
(role `audit:read`) and checks it. `events verify` checks an export offline;
`--prev-hash` names the hash its first event must link to. `--checkpoints`
also compares it with the [signed checkpoints](event-checkpoints.md) in a file
or in the `.jwt` files of a folder, all of the export's tenant, and needs the
thumbprint of each trusted key as `--checkpoint-key` (repeatable). The exit
code is 1 when a check fails.

## Environment variables

| Variable                                     | Effect                                                                        |
| -------------------------------------------- | ----------------------------------------------------------------------------- |
| `EUDIPLO_CLI_HOME`                           | Directory of `config.json` (default `~/.eudiplo`)                              |
| `EUDIPLO_CLI_CONFIG`                         | Path of the CLI config file; overrides `EUDIPLO_CLI_HOME`                     |
| `EUDIPLO_CLIENT_ID`, `EUDIPLO_CLIENT_SECRET` | Client credentials for the authenticated `doctor` checks                      |
| `EUDIPLO_TOKEN`                              | Access token for `config export`, `pull`, `plan`, `import`, `operations`, `recover`, `events export`, `export --all`, `session` and `status-lists reconcile` (or `--token`) |
| `EUDIPLO_IMAGE_TAG`                          | Image tag for `demo` and `init` (default `latest`)                            |
| `EUDIPLO_CONTAINER_RUNTIME`                  | `docker` or `podman` for Compose instances                                    |
| `EUDIPLO_KUBECTL`                            | Path of the `kubectl` binary for Kubernetes instances                         |
| `EUDIPLO_INSTALL_DIR`                        | Install directory used by `install.sh` (default `~/.local/bin`)               |

## Shell completion

```bash
source <(eudiplo completion bash)     # zsh: eudiplo completion zsh
eudiplo completion fish | source
```

Save the output in your shell's completion directory to load it permanently.
