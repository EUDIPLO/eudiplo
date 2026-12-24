---
title: "Cookbook: Production on One VM"
sidebar_label: Production on one VM
---

You run EUDIPLO on a single Linux server with the CLI, behind a TLS reverse proxy, with restricted ports, backups and a strict health check. The result is a deployment that wallets and your applications reach at a stable HTTPS address.

## What you will build

The CLI's `standard` preset: the backend, the Web Client, PostgreSQL and RustFS object storage, all in one Compose project. Caddy terminates TLS with Let's Encrypt certificates for two host names. The backend and the Web Client listen on `127.0.0.1` only, so Caddy is the only way in.

```mermaid
flowchart LR
    W[Wallets and your apps] -->|"https://eudiplo.example.com"| C[Caddy]
    A[Administrators] -->|"https://console.example.com"| C
    C -->|"127.0.0.1:3000"| B[Backend]
    C -->|"127.0.0.1:4200"| UI[Web Client]
    B --> P[(PostgreSQL)]
    B --> S[(RustFS)]
```

## Before you start

- **Starts from:** nothing. If EUDIPLO is new to you, run the [Issue and verify](foundation.md) cookbook on your computer first.
- A Linux VM with a public IP address, and DNS records for `eudiplo.example.com` and `console.example.com` that point to it. Replace both names with your own throughout.
- A firewall in front of the VM (for example your cloud provider's security group) that allows inbound traffic only on ports 22, 80 and 443. Docker publishes container ports past host firewalls such as `ufw`, and projects created with an older CLI publish RustFS on ports 9000 and 9001 on all interfaces.
- Docker Engine with the Compose v2 plugin. For Podman with Podman Compose, run `export EUDIPLO_CONTAINER_RUNTIME=podman` before the CLI commands.
- [Caddy](https://caddyserver.com/docs/install) installed as a system service.

## Step 1: Install the CLI

```bash
curl -fsSL https://eudiplo.dev/install.sh | bash
eudiplo --version
```

If the shell does not find `eudiplo`, add `~/.local/bin` to your `PATH`, as the installer prints. If the installer reports that `libatomic.so.1` is missing, as on many minimal server images, run the command it prints, then `eudiplo --version` again. Other installer caveats are listed in [Install and connect](foundation.md#step-1-install-the-cli).

**Checkpoint:** `eudiplo --version` prints a version number.

## Step 2: Initialize the deployment

Pin the image version you want to run, the CLI's version (`eudiplo --version`) or newer, because the CLI writes configuration files in its own format versions (image tags have no `v` prefix, for example `10.0.0`). Without `--image-tag`, the deployment uses `latest`.

```bash
eudiplo init ~/eudiplo --instance production --preset standard \
  --public-url https://eudiplo.example.com \
  --client-url https://console.example.com --image-tag 10.0.0
```

`--client-url` tells `init` where administrators open the Web Client. It prefills `https://eudiplo.example.com` on the client's login page (`API_BASE_URL`) and lets browsers call the management API (`/api/*`) only from `https://console.example.com` (`CORS_ORIGINS`). Wallet-facing and public endpoints stay open to all origins. To serve the Web Client under a path of the backend's host instead, pass that URL, for example `https://eudiplo.example.com/console/`, and route the path as shown in [Serving the client from a subpath](../operate/tls.md#serving-the-client-from-a-subpath).

The wizard asks the remaining questions. Answer them like this:

| Prompt                                     | Answer                                        |
| ------------------------------------------ | --------------------------------------------- |
| Add the bundled demo tenant?               | `n`                                           |
| Auth client ID                             | keep `root`, or choose your own name          |
| Auth client secret (leave blank to generate) | leave blank                                 |
| Start the deployment now?                  | `n`, because step 3 changes the environment   |

The wizard keeps the generated secret out of your shell history. It writes `.eudiplo.env` with mode `0600`. This file contains `MASTER_SECRET`, which encrypts keys stored in the database, as well as the database, RustFS and root client secrets.

**Checkpoint:** `eudiplo instance list` shows `production`, and `~/eudiplo` contains `.eudiplo.env`, `eudiplo.compose.yaml` and `config/kms.json`. As the first instance on this server, `production` is the CLI default, so the commands below omit `--instance`.

## Step 3: Restrict ports

Append one line to `~/eudiplo/.eudiplo.env`:

```env
EUDIPLO_BIND_ADDRESS=127.0.0.1
```

`EUDIPLO_BIND_ADDRESS` publishes the backend (`3000`), the Web Client (`4200`) and RustFS (`9000`, `9001`) on the loopback interface only.

**Checkpoint:** `grep -E 'PUBLIC_URL|API_BASE_URL|CORS_ORIGINS|EUDIPLO_BIND_ADDRESS' ~/eudiplo/.eudiplo.env` prints all four settings.

## Step 4: Start EUDIPLO

```bash
eudiplo up
eudiplo ps
curl http://127.0.0.1:3000/health
```

**Checkpoint:** `eudiplo ps` shows `eudiplo`, `eudiplo-client`, `postgres` and `rustfs` as running, and the health call returns JSON with `"status":"ok"`. If not, read the backend log with `eudiplo logs --service eudiplo --tail 100`; add `--follow` to keep streaming.

## Step 5: Put Caddy in front

Replace `/etc/caddy/Caddyfile` with:

```text
eudiplo.example.com {
    reverse_proxy 127.0.0.1:3000
}

console.example.com {
    reverse_proxy 127.0.0.1:4200
}
```

Then run `sudo systemctl reload caddy`. Caddy requests Let's Encrypt certificates for both names on the first request. For nginx, Traefik or EUDIPLO's built-in TLS, see [TLS and reverse proxies](../operate/tls.md).

**Checkpoint:** `curl https://eudiplo.example.com/health` returns `"status":"ok"` from another machine, and `https://console.example.com` shows the Web Client login.

## Step 6: Sign in and run the strict check

Sign in at `https://console.example.com`. Check that **EUDIPLO Instance** shows `https://eudiplo.example.com`, then use the **Client ID and Secret** tab with `AUTH_CLIENT_ID` and `AUTH_CLIENT_SECRET` from `.eudiplo.env`.

Then let the CLI check the whole deployment:

```bash
export EUDIPLO_CLIENT_ID=root
read -rs EUDIPLO_CLIENT_SECRET && export EUDIPLO_CLIENT_SECRET
eudiplo doctor --strict
```

`read -rs` waits for you to paste the secret without showing it. `--strict` treats every warning as a failure, for example a public URL without HTTPS, a TLS certificate close to expiry or missing client credentials. Skipped checks do not fail. With the root client the KMS provider check is skipped, because provider health is read per tenant; once you have a tenant, a [tenant client](../operate/tenants-and-access.md#api-clients-with-least-privilege) with `issuance:manage` covers it too.

**Checkpoint:** `eudiplo doctor --strict` exits with status `0`. Run it after every change and from your monitoring.

## Step 7: Back up

Back up these items regularly and keep the copies off the VM:

| Item                         | Why                                                                         | How                                                                                             |
| ---------------------------- | --------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| `~/eudiplo/.eudiplo.env`     | Without `MASTER_SECRET`, the keys in the database cannot be decrypted       | Store it in your secret manager once, and again after each change                              |
| `~/eudiplo/config/`          | KMS configuration and file-managed tenant configuration                     | Copy the folder                                                                                 |
| PostgreSQL                   | Tenants, configurations, keys, sessions and status lists                    | `docker exec eudiplo-postgres-1 pg_dump -U eudiplo -Fc eudiplo > eudiplo-$(date +%F).dump`      |
| RustFS volume `eudiplo_rustfs-data` | Uploaded images such as logos                                        | Archive the volume, for example with a short-lived container that runs `tar`                    |

`eudiplo ps` shows the actual container name if it differs from `eudiplo-postgres-1`. Test a restore on a second VM before you rely on the backups.

**Checkpoint:** `docker exec -i eudiplo-postgres-1 pg_restore --list < eudiplo-$(date +%F).dump` lists the tables of the dump.

## Step 8: Upgrade

```bash
eudiplo upgrade --image-tag 10.0.1
```

The command shows the image changes, points to the upgrade guide when a major version changes, and asks for confirmation. It then writes the new tags to `.eudiplo.env`, pulls the images and recreates the containers. Database migrations run when the backend starts, and downgrades are not supported, so back up first. Read the [upgrade guide](../upgrade/index.md) before every major upgrade. An upgrade to 11.0 also sets the user the backend runs as and may stop before recreating the containers until files of root in `config/` are fixed ([Upgrade the application](../operate/cli.md#upgrade-the-application)).

**Checkpoint:** `eudiplo doctor --strict` passes again after the upgrade.

## Variant: keep signing keys in Vault

The `db` provider keeps private keys in PostgreSQL, encrypted with `MASTER_SECRET`. In this variant, new key chains are created in the Transit engine of your HashiCorp Vault, which signs for EUDIPLO and never hands out the private key. Secrets such as webhook API keys are read from Vault with separate settings ([Use Vault instead](secret-references.md#use-vault-instead)). The key that encrypts data at rest can come from Vault too ([Encryption keys](../operate/encryption-keys.md#vault)); it uses the same `VAULT_ADDR` and `VAULT_TOKEN`, so the token then also needs read access to its path.

**Starts from:** steps 1 to 6, plus a tenant `membership-demo` with issuer settings and the credential configuration `membership`, created on this instance as in steps 1 to 4 of [Issue a credential](first-credential.md). You also need:

- A production Vault server that the VM reaches over HTTPS with a certificate from a public CA ([private CAs](../operate/production-checklist.md#network-and-tls)). The Vault of the CLI's `full` preset runs in development mode and loses its keys on every restart.
- The Vault CLI, signed in with a token that may write policies and create tokens, and `jq` on the VM.

### Create a token for EUDIPLO

The backend creates its keys in the Transit engine mounted at `transit`. Before the first key after each start it asks Vault to mount the engine, so the token needs `sys/mounts/transit` even when the engine is already mounted ([Provider notes](../operate/kms.md#provider-notes)). The mount path cannot be changed and the policy covers every key under it, so use a Vault (or namespace) whose `transit` mount no other application uses:

```bash
vault policy write eudiplo-transit - <<'EOF'
path "sys/mounts/transit" { capabilities = ["create", "update"] }
path "transit/keys/*"     { capabilities = ["create", "read", "update", "delete"] }
path "transit/sign/*"     { capabilities = ["update"] }
EOF
vault token create -orphan -policy=eudiplo-transit -period=768h -display-name=eudiplo -field=token
```

EUDIPLO only takes a token (no AppRole login) and does not renew it. `-orphan` keeps the token valid when your own token expires; creating it needs `sudo` on `auth/token/create-orphan`. A periodic token stays valid as long as it is renewed within its period, so renew it regularly. Keep the token out of command lines and crontabs: put the line `X-Vault-Token: <token>` into a file only you can read (`chmod 600`), and run `curl -fsS -X POST -H @<file> https://vault.example.com:8200/v1/auth/token/renew-self`, for example from a weekly cron job.

**Checkpoint:** after `read -rs VAULT_TOKEN && export VAULT_TOKEN` with the new token, `vault token capabilities transit/sign/test` prints `update`.

### Make Vault the default provider

On the VM, add the server and the token to `.eudiplo.env`, add a `vault` provider to `config/kms.json` and make it the default, then recreate the backend:

```bash
cd ~/eudiplo
read -rs VAULT_TOKEN
printf 'VAULT_ADDR=https://vault.example.com:8200\nVAULT_TOKEN=%s\n' "$VAULT_TOKEN" >> .eudiplo.env
jq '.spec.defaultProvider = "vault" | .spec.providers += [{"id": "vault", "type": "vault", "description": "Production Vault", "vaultUrl": "${VAULT_ADDR}", "vaultToken": "${VAULT_TOKEN}"}]' \
  config/kms.json > kms.json.new && mv kms.json.new config/kms.json
eudiplo up
```

The single quotes keep `${…}` for the backend, which reads `vaultUrl` at startup and `vaultToken` on each use ([Configure `kms.json`](../operate/kms.md#configure-kmsjson)). New key chains of every tenant now go to Vault unless their creator picks another provider. Existing key chains stay with `db`: their keys cannot move from `db` to `vault`.

**Checkpoint:** with the tenant client, `eudiplo doctor --strict` reports the KMS providers `db` and `vault` as healthy:

```bash
export EUDIPLO_CLIENT_ID=membership-demo-admin
read -rs EUDIPLO_CLIENT_SECRET && export EUDIPLO_CLIENT_SECRET
eudiplo doctor --strict
```

The health check calls Vault's unauthenticated `sys/health`, so it shows that Vault is reachable, not that the token works. The next step shows that.

### Sign credentials with a key in Vault

Sign in to the Web Client as `membership-demo-admin` and create a key chain as in [step 2 of Issue a credential](first-credential.md#step-2-create-the-signing-and-access-keys): **Credential Signing (Attestation)**, **Key Chain with Root CA**, description `Membership credential signing (Vault)`. **KMS Provider** now shows `vault (vault)`. Open the credential configuration `membership`, choose **Edit**, select the new key chain in **Signing Key Chain** under **Settings** and choose **Save Configuration**. Then send an offer to your wallet as in [step 5](first-credential.md#step-5-send-an-offer-to-the-wallet), and copy the session ID from **Sessions → All Sessions**.

**Checkpoint:** `vault list transit/keys` lists `<key chain ID>-root` and `<key chain ID>-active`, with the ID shown on the key chain's page. The event register records which provider signed the credential; this prints `{"kmsProvider":"vault","keyChainId":"<key chain ID>"}`:

```bash
TOKEN=$(printf %s "$EUDIPLO_CLIENT_SECRET" | curl -s -X POST https://eudiplo.example.com/api/oauth2/token \
  -d grant_type=client_credentials -d client_id=membership-demo-admin \
  --data-urlencode client_secret@- | jq -r .access_token)
curl -s "https://eudiplo.example.com/api/events?type=credential.signed&sessionId=<session ID>" \
  -H "Authorization: Bearer $TOKEN" | jq -c '.[].details | {kmsProvider, keyChainId}'
```

Back up Vault from now on, as its documentation describes for your storage backend: the PostgreSQL dump of step 7 holds only references to these keys.

## Variant: monitor with Grafana

The backend pushes metrics, traces and logs over OTLP. In this variant, the bundled OpenTelemetry stack ([Monitoring](../operate/monitoring.md)) runs next to EUDIPLO on the same VM: the collector joins the instance's Docker network, and every port of the stack stays on `127.0.0.1`.

**Starts from:** steps 1 to 6. To see an issuance, also a tenant with a credential configuration, as for the Vault variant.

### Start the monitoring stack

Clone only the `monitor` folder at the tag of the release you run. Tags before `v11.0.0` have an older stack without a required Grafana password and loopback ports; with such a release, use `v11.0.0`.

```bash
git clone --filter=blob:none --sparse --branch v11.0.0 https://github.com/EUDIPLO/eudiplo.git ~/eudiplo-monitor
cd ~/eudiplo-monitor && git sparse-checkout set monitor && cd monitor
cp .env.example .env
docker network ls --filter name=eudiplo-network
```

In `.env`, set `GRAFANA_ADMIN_PASSWORD` to a long random password in single quotes. Save the following as `docker-compose.override.yml` in the same folder, with the network name the last command printed (`eudiplo_eudiplo-network` for a project in `~/eudiplo`):

```yaml title="~/eudiplo-monitor/monitor/docker-compose.override.yml"
services:
    otel-collector:
        networks:
            - monitoring
            - eudiplo

networks:
    eudiplo:
        name: eudiplo_eudiplo-network
        external: true
```

Then start the stack, point the backend at the collector and send it the steps of each flow, not only warnings and errors:

```bash
docker compose up -d
cat >> ~/eudiplo/.eudiplo.env <<'EOF'
OTEL_EXPORTER_OTLP_ENDPOINT=http://otel-collector:4318
LOG_OTEL_LEVEL=info
LOG_ENABLE_SESSION_LOGGER=true
EOF
cd ~/eudiplo && eudiplo up
```

**Checkpoint:** call `curl -s http://127.0.0.1:3000/health` and wait a minute: the backend pushes metrics every 30 seconds and Prometheus scrapes the collector every 30 seconds. Then this prints a number greater than `0`:

```bash
curl -s 'http://127.0.0.1:9090/api/v1/query?query=http_server_request_duration_seconds_count' | jq '.data.result | length'
```

### Reach Grafana

Grafana listens on `127.0.0.1:3001` only. Pick one way in:

- **SSH tunnel**, nothing published: run `ssh -L 3001:127.0.0.1:3001 <user>@<VM>` on your computer and open `http://localhost:3001`.
- **Caddy**, for a team: add a DNS record `grafana.example.com`, add `grafana.example.com { reverse_proxy 127.0.0.1:3001 }` to the Caddyfile and reload Caddy. In `.env`, set `GRAFANA_ROOT_URL=https://grafana.example.com` and `GRAFANA_COOKIE_SECURE=true`, then run `docker compose up -d` again. Grafana's own login protects it; the firewall stays at ports 22, 80 and 443.

To let the Web Client link sessions to their traces and logs, append `GRAFANA_URL=` with the address you open Grafana at (`http://localhost:3001` or `https://grafana.example.com`) to `~/eudiplo/.eudiplo.env` and run `eudiplo up`.

**Checkpoint:** you sign in to Grafana as `admin` with your password, and **Dashboards** lists **EUDIPLO Overview**.

### Follow an issuance

Create an offer in the tenant (**Credential Issuance → New Issuance**, as in [step 5 of Issue a credential](first-credential.md#step-5-send-an-offer-to-the-wallet)); a wallet is not needed. Within two minutes, the three signals arrive (the session count can lag up to 90 seconds):

- **Metrics:** **Explore > Prometheus** with `sessions{session_type="issuance"}` shows the offer as `active` for the tenant, and **EUDIPLO Overview** shows the request rate.
- **Traces:** **Traces** on the session's page in the Web Client opens Tempo with `{span.session.id="<session ID>"}`; without `GRAFANA_URL`, run that query in **Explore > Tempo**.
- **Logs:** **Explore > Loki** with `{service_name="eudiplo-backend"}` returns the backend's log lines.

**Checkpoint:** all three queries return data. Alert rules, the metrics and production hints are listed in [Monitoring](../operate/monitoring.md#alerts).

## Troubleshooting

| Symptom                                           | Cause                                                              | Fix                                                                                                         |
| ------------------------------------------------- | ------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------- |
| Caddy gets no certificate                         | DNS does not point to the VM, or port 80 or 443 is blocked         | Check the DNS records and the firewall; read `journalctl -u caddy`.                                         |
| Caddy returns `502`                               | The backend or Web Client is not running                           | Run `eudiplo ps` and `eudiplo logs --service eudiplo --tail 100`.                                           |
| Web Client login fails with a CORS error          | `CORS_ORIGINS` does not match the console origin exactly           | Correct the value in `.eudiplo.env`, then run `eudiplo up`. Compose recreates the backend.                  |
| `doctor --strict` fails on authentication         | `EUDIPLO_CLIENT_ID` or `EUDIPLO_CLIENT_SECRET` is not exported     | Export both in the shell that runs `doctor`.                                                                |
| RustFS answers on port 9000 from the Internet     | The VM firewall does not block it                                  | Allow only ports 22, 80 and 443 in the firewall in front of the VM.                                         |
| Vault: the backend does not start after `kms.json` changed | `VAULT_ADDR` is missing in `.eudiplo.env`, or the file is no longer valid JSON | Read the reason with `eudiplo logs --service eudiplo --tail 100`, correct the file, then run `eudiplo up`. |
| Vault: `doctor` reports `vault` unhealthy         | The VM does not reach Vault, or the backend does not trust its certificate | Run `curl https://vault.example.com:8200/v1/sys/health` on the VM; trust a private CA as the [production checklist](../operate/production-checklist.md#network-and-tls) describes. |
| Vault: creating the key chain fails, the backend log shows `403` | The token lacks a path of the policy, `sys/mounts/transit` included, has expired, or was revoked with its parent token (created without `-orphan`) | Check the token with `vault token lookup` and `vault token capabilities`, create a new one, replace `VAULT_TOKEN` in `.eudiplo.env` and run `eudiplo up`. |
| Vault: `kmsProvider` in the event is `db`         | The credential configuration still names the earlier key chain     | Select the Vault key chain in **Signing Key Chain** and send a new offer.                                   |
| Grafana: `docker compose up` stops with "Set GRAFANA_ADMIN_PASSWORD" | `.env` has no password                                  | Set `GRAFANA_ADMIN_PASSWORD` in `~/eudiplo-monitor/monitor/.env`.                                           |
| Grafana: `docker compose up` reports the network as not found | The network name in the override file is wrong, or EUDIPLO is not running | Start EUDIPLO first and copy the name from `docker network ls`.                                  |
| Grafana: Prometheus has no EUDIPLO metrics        | `OTEL_EXPORTER_OTLP_ENDPOINT` is not set in the backend, or the collector is not on its network | Check `.eudiplo.env` and add `OTEL_LOG_LEVEL=error`, without which the running backend does not log failed exports. Run `eudiplo up`, wait a minute and look for the error in `eudiplo logs --service eudiplo --tail 100`: `ECONNREFUSED` or `AggregateError` points to a missing endpoint, `ENOTFOUND` or `EAI_AGAIN` to a collector that is stopped or not on the network. |
| Grafana rejects the password from `.env`         | Grafana applies it only on its first start; it was changed afterwards | Run `docker compose exec grafana grafana cli admin reset-admin-password '<new>'` in the `monitor` folder.   |

More symptoms are listed in [Troubleshooting](../troubleshooting.md).

## Next steps

- Work through the [production checklist](../operate/production-checklist.md) before you issue real credentials.
- Create tenants and least-privilege API clients: [Tenants and access](../operate/tenants-and-access.md).
- Keep keys outside the database: [Key management](../operate/kms.md).
- Manage tenant configuration as files: [Configuration as code](../operate/configuration-as-code.md). To iterate on such files on your computer, see [Development setup](../contributing/development-setup.md).
