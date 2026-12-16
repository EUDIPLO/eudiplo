---
title: Compose without the CLI
---

# Compose without the CLI

Run EUDIPLO with the Compose file in `deployment/docker-compose` and manage it
with `docker compose` yourself. If you prefer generated files and
`eudiplo up`/`upgrade`/`doctor`, follow the
[production VM cookbook](../cookbooks/production-vm.md) instead; the CLI uses
the same Compose file.

## Before you start

- Docker with Compose v2, or Podman with `podman compose`
- A checkout of the repository, or a copy of `deployment/docker-compose/`
- A choice of [preset](index.md#presets-and-profiles): `minimal`, `standard` or `full`

## 1. Create the environment file

```bash
cd deployment/docker-compose
cp .env.standard.example .env    # or .env.minimal.example, .env.full.example
```

Replace every placeholder secret before the first start:

```bash
openssl rand -base64 32   # MASTER_SECRET
openssl rand -base64 24   # AUTH_CLIENT_SECRET, DB_PASSWORD, RUSTFS_SECRET_KEY
```

`MASTER_SECRET`, `AUTH_CLIENT_ID` and `AUTH_CLIENT_SECRET` have no defaults; the
backend does not start without them. In `standard` and `full`, set
`S3_ACCESS_KEY_ID` and `S3_SECRET_ACCESS_KEY` to the same values as
`RUSTFS_ACCESS_KEY` and `RUSTFS_SECRET_KEY`. Set `PUBLIC_URL`
to the URL wallets use to reach the backend.

## 2. Start a profile

```bash
docker compose up -d                       # minimal: backend and web client
docker compose --profile standard up -d    # + PostgreSQL and RustFS
docker compose --profile full up -d        # + Vault; create the key first, see below
```

Combine single components with `--profile postgres`, `--profile s3` and
`--profile vault`. Use the same profile flags for every later `docker compose`
command, otherwise Compose ignores the profile's services.

### Create the encryption key for `full`

`.env.full.example` sets `ENCRYPTION_KEY_SOURCE=vault`, and nothing creates the
key, so the backend does not start until it exists in Vault. Before the first
start, start Vault, create the key and keep a copy:

```bash
docker compose --profile full up -d vault
KEY="$(openssl rand -base64 32)"
echo "Store this key in your password manager: $KEY"
docker compose --profile full exec \
  -e VAULT_ADDR=http://127.0.0.1:8200 -e VAULT_TOKEN=root \
  vault vault kv put secret/eudiplo/encryption-key key="$KEY"
docker compose --profile full up -d
```

Use your `VAULT_TOKEN` instead of `root`. If `exec` fails right after the start,
Vault is not listening yet; run it again.

The bundled Vault runs in development mode and keeps everything in memory.
Every restart of the `vault` container, for example after `down`, a host
reboot or a Docker update, deletes the key. The running backend keeps working,
but it does not start again until the key is back: write the stored key with
the same `vault kv put` command. Never create a new key, because the data
encrypted so far could no longer be decrypted. Use `full` only to evaluate
Vault. In production, use a Vault with persistent storage or another
[key source](encryption-keys.md#choose-a-key-source), and back up the key.

**Checkpoint:** `curl http://localhost:3000/health` returns
`{"status":"ok",...}` and the web client opens at `http://localhost:4200`.

## Services

| Service          | Profiles                    | Ports                  | Purpose                                              |
| ---------------- | --------------------------- | ---------------------- | ---------------------------------------------------- |
| `eudiplo`        | always                      | 3000                   | Backend                                              |
| `eudiplo-client` | always                      | 4200 → 8080            | Web client. The browser calls the backend directly ([which addresses](#web-client-addresses)); `API_BASE_URL` prefills the login page |
| `postgres`       | `postgres`, `standard`, `full` | -                   | PostgreSQL 16; set `DB_HOST=postgres` in `.env`      |
| `rustfs`         | `s3`, `standard`, `full`    | 9000 (S3), 9001 (console) | S3-compatible object storage                      |
| `eudiplo-uploads-owner` | always               | -                      | Gives the uploads volume to `EUDIPLO_USER` before the backend starts, then exits ([Non-root user](#non-root-user)) |
| `rustfs-init`    | `s3`, `standard`, `full`    | -                      | Creates `S3_BUCKET` once and exits                   |
| `vault`          | `vault`, `full`             | 8200                   | HashiCorp Vault in development mode, data in memory only ([see above](#create-the-encryption-key-for-full)), token from `VAULT_TOKEN` (default `root`) |

All published ports bind to `EUDIPLO_BIND_ADDRESS`. The backend reaches
PostgreSQL, RustFS and Vault over the Compose network, and files are downloaded
through the backend, so no other host needs ports 9000, 9001 or 8200. With the
default `0.0.0.0` they are open on every interface: set
`EUDIPLO_BIND_ADDRESS=127.0.0.1` behind a reverse proxy on the same host, or
block the ports in a firewall in front of the host (Docker bypasses host
firewalls such as `ufw`).

The Compose file also reads these variables from `.env`:

| Variable                | Default                                              | Use                                                         |
| ----------------------- | ---------------------------------------------------- | ----------------------------------------------------------- |
| `EUDIPLO_IMAGE`         | `ghcr.io/eudiplo/eudiplo:latest`        | Backend image; pin a release tag in production              |
| `EUDIPLO_CLIENT_IMAGE`  | `ghcr.io/eudiplo/eudiplo-client:latest` | Web client image; keep it on the same tag as the backend    |
| `EUDIPLO_BIND_ADDRESS`  | `0.0.0.0`                                            | Host address of all published ports (3000, 4200, 9000, 9001, 8200); `127.0.0.1` behind a local reverse proxy |
| `EUDIPLO_CONFIG_MOUNT`  | named volume `eudiplo-config:/app/config`            | Volume entry `<source>:<target>[:ro]` of the backend; the default mounts the data folder at `/app/config` |
| `EUDIPLO_USER`          | `1000:1000`                                          | `<uid>:<gid>` the backend runs as (`user:`); the owner of a bind-mounted data folder ([Non-root user](#non-root-user)) |
| `EUDIPLO_ENV_FILE`      | `.env`                                               | Environment file passed to the backend                     |
| `API_BASE_URL`          | `http://localhost:3000`                              | Backend URL prefilled on the web client's login page; set it to the URL your browser uses for the backend. The login page asks before signing in at another instance that a link (`?apiUrl=`) chose. `eudiplo init --client-url` sets it to the public URL for a client that is not on `localhost` or a loopback address |
| `CLIENT_BASE_HREF`      | `/`                                                  | Path of the web client behind a reverse proxy ([TLS and reverse proxy](tls.md#serving-the-client-from-a-subpath)); `eudiplo init --client-url` sets it from the URL's path |

### Memory limit

The Compose file sets no memory limit, so the backend may use all memory of
the host and sizes its JavaScript heap from it. Give it a limit of at least
512 MiB with an override file next to the Compose file; the limit also sizes
the heap ([Heap size and heap snapshots](monitoring.md#heap-size-and-heap-snapshots)):

```yaml title="docker-compose.override.yml"
services:
    eudiplo:
        mem_limit: 1g
```

Compose reads this file only when you run `docker compose` without `-f`. An
instance of the [CLI](cli.md) passes its Compose files with `-f` and ignores
it: add `mem_limit` to the `eudiplo` service in `eudiplo.compose.yaml` instead,
and again after `eudiplo init --force`, which rewrites that file. The
[Kubernetes manifests](kubernetes.md) set a limit of 512 MiB.

### Web client addresses

The web client runs in the browser, so the browser sends its requests, to two
addresses. It reads the discovery document and sends every API call to the
**EUDIPLO Instance** entered on the login page. For the client-credentials
login and every token refresh, it uses the token endpoint that discovery names:
`PUBLIC_URL/api/oauth2/token`, or the provider's token endpoint when `OIDC` is
set. Both addresses must be reachable from the browser, accept the web client's
origin (`CORS_ORIGINS` on the backend, the allowed web origins at the
provider), and pass any proxy or WAF in front of them. They differ when, for
example, the login page uses `http://localhost:3000` while `PUBLIC_URL` is a
tunnel or the public host name.

### Links to the login page

A link to `<web client>/login?apiUrl=<backend URL>` opens the login page with
that **EUDIPLO Instance** filled in; with `clientId` and `clientSecret` as well,
it signs in with these credentials at once. The instance receives the access
token after a single sign-on, or the client secret, so the login page asks
before it signs in at an instance that a link chose, unless `API_BASE_URL`
names it or the browser last signed in there with single sign-on or a client
secret the user entered. The web client sends the access token only to the
instance it is signed in to.

## Data and configuration folders

The image sets `FOLDER=/app/config` and `CONFIG_FOLDER=/app/config/config`:

- `FOLDER` holds the SQLite database (`service.db`) and, unless
  `LOCAL_STORAGE_DIR` is set, the uploaded files. The example `.env` files set
  `LOCAL_STORAGE_DIR=/app/uploads`, which is the `eudiplo-uploads` volume.
- `CONFIG_FOLDER` holds the global `kms.json` and one folder per tenant for
  [configuration import](configuration-as-code.md). Every directory in it is
  treated as a tenant folder.

To provision tenants from files, mount your config root and enable the import:

```env
EUDIPLO_CONFIG_MOUNT=./config:/app/config
CONFIG_FOLDER=/app/config
CONFIG_IMPORT_MODE=create
```

With this mount the SQLite database is written to `./config/service.db`, which
is how CLI-managed projects are laid out. Mounting the config folder at
`/app/config` without setting `CONFIG_FOLDER=/app/config` makes the backend look
for tenants in `./config/config/`.

### Non-root user

The image runs as `node` (UID and GID `1000`, set numerically so Kubernetes
`runAsNonRoot` accepts it) and needs root at no point. It
has no setuid or setgid programs, and the Compose files set
`no-new-privileges`. It
changes no file owners: the user you start the container as must be able to
write the data folders and read the files the backend only reads.

| Setup | The backend runs as |
| --- | --- |
| Default start | UID and GID `1000` (`node`) |
| Compose `user:`, `docker run --user`, Kubernetes `runAsUser` | that user |
| `user: "0:0"` or `--user 0` | root; not recommended, the entrypoint logs it |

The Compose file of this folder and of the CLI starts the backend as
`EUDIPLO_USER`, `1000:1000` when it is not set:

```yaml
user: '${EUDIPLO_USER:-1000:1000}'
```

Set `EUDIPLO_USER` to the owner of a bind-mounted data folder, for example
`EUDIPLO_USER=1001:1001` when `./config` belongs to your user and your UID is
not `1000` (`id -u`, `id -g`). [CLI projects](cli.md) set it at `eudiplo init`
and `eudiplo upgrade`.

**Folders the backend writes.** `FOLDER`, `LOCAL_STORAGE_DIR` and, with
`LOG_TO_FILE=true`, the folder of `LOG_FILE_PATH` must be writable by the
backend's user. `CONFIG_FOLDER` is only read and can be mounted read-only
(`:ro`). A new named volume starts out owned by `node`. The
`eudiplo-uploads-owner` service of the Compose file gives the uploads volume to
`EUDIPLO_USER` before the backend starts: it runs `chown` as root with only the
capabilities `CHOWN` and `DAC_READ_SEARCH`, without network, and sees only that
volume. Both services mount it with `nocopy`, because Docker would otherwise
copy the image's `/app/uploads` into the still empty volume at every start and
give it back to `node`. The config volume is not handed over: with the named
volume `eudiplo-config`, keep `EUDIPLO_USER` at `1000:1000`.

When the backend's user cannot write `FOLDER` or the local storage folder, and
it is not a read-only mount, the container stops at startup with
`eudiplo-entrypoint: the backend runs as <uid>:<gid> and cannot write <folder>, which belongs to <owner>`
and the commands below. Files of root in `FOLDER`, such as a `service.db` that
an earlier release created, are named in the log before the backend fails on
them. Change the owner once:

```bash
# named volume
docker compose run --rm --user 0 --entrypoint chown eudiplo -R 1000:1000 /app/config /app/uploads
# bind mount, on the host
sudo chown -R 1000:1000 ./config
```

Replace `1000:1000` by `EUDIPLO_USER`, or set `EUDIPLO_USER` to the folder's
owner instead.

**Rootless Podman.** Root in the container is your user on the host, and UID
`1000` in the container is one of your subordinate UIDs, which cannot write
your bind-mounted folders. Map UID `1000` to your user with
`UserNS=keep-id:uid=1000,gid=1000` in a Quadlet
(`--userns=keep-id:uid=1000,gid=1000` for `podman run`,
`userns_mode: "keep-id:uid=1000,gid=1000"` on both the `eudiplo` and the
`eudiplo-uploads-owner` service of a Compose file, with
`EUDIPLO_USER=1000:1000`), or give the folder to
UID `1000` once with `podman unshare chown -R 1000:1000 <folder>`. Docker with
`userns-remap` needs the same for bind mounts: they must belong to the host UID
that `1000` maps to.

**Files the backend only reads** outside these folders must be readable by its
user. A file of mode `0600` that root owns on the host is not. This applies to
the TLS key and certificate (`TLS_*_PATH`), the files of the database
connection (`DB_SSL_*_PATH`), the mTLS certificates and keys of a KMS provider,
a PKCS#11 library and the token folder of a software HSM such as SoftHSM
(which the backend also writes), and Compose secrets. Find them with
`docker compose exec eudiplo sh -c 'ls -ln /certs /run/secrets'` (replace the
folders by your mounts), then give them to the backend's user or make them
readable by its group:

```bash
sudo chown 1000:1000 ./certs/privkey.pem
```

When the backend cannot read such a file, its error names the file and the UID
and GID it runs as.

**Home folder.** `HOME` is `/home/node`, or `/tmp` for a user without an entry
in the image's `/etc/passwd`. AWS or Azure credentials mounted under `/root`
(`/root/.aws`, `/root/.azure`) are not found; mount them readable by the
backend's user and set `AWS_SHARED_CREDENTIALS_FILE` and `AWS_CONFIG_FILE`, or
use environment variables or an IAM role.

**`docker exec` and derived images.** `docker exec` runs as the container's
user: `EUDIPLO_USER` with these Compose files, `node` otherwise. Pass `-u 0`
for maintenance that needs root. Only a start of the backend (`dist/main.js`)
checks the data folders, so `docker compose run --rm eudiplo sh` still opens a
shell on a folder the backend cannot write. An image built on
`ghcr.io/eudiplo/eudiplo` that installs packages needs `USER root` before its
`RUN apt-get …` and `USER node` after it. Its own `CMD` runs through the
entrypoint; as with the node base image, a command that starts with `-` or is
no program runs with `node`.

## Day-to-day commands

```bash
docker compose --profile standard ps
docker compose --profile standard logs -f eudiplo
docker compose --profile standard restart eudiplo
docker compose --profile standard down
```

`docker compose down -v` also deletes the volumes, including the database,
uploads and RustFS data.

To upgrade, [back up](production-checklist.md#backups) the database and object
storage, set the new tag in `EUDIPLO_IMAGE` and `EUDIPLO_CLIENT_IMAGE`, then run
`docker compose --profile standard pull` and `up -d`. Database migrations run on
the first start of the new backend; read the [upgrade guide](../upgrade/index.md)
for every major version you cross.

## Migrating existing MinIO storage

Since 9.0 the bundled object storage is RustFS instead of MinIO, with new
service names, credentials and volumes; follow the
[upgrade guide](../upgrade/8.x-to-9.0.md#bundled-object-storage-minio-replaced-by-rustfs)
to move existing objects.
