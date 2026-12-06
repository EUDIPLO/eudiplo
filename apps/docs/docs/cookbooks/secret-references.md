---
title: "Cookbook: Webhook API Key as a Secret Reference"
sidebar_label: Secret references
---

You keep the API key of a webhook endpoint out of EUDIPLO's database: the backend reads it from its own environment when it sends a webhook, and the API and exports never show it. No secret store is needed.

## What you will build

An environment variable `EUDIPLO_MEMBERSHIP_DEMO__WEBHOOK_KEY` of the backend, which belongs to tenant `membership-demo` by its name, and a webhook endpoint `membership-secret` whose API key is the reference `${env:EUDIPLO_MEMBERSHIP_DEMO__WEBHOOK_KEY}`. A cancelled offer sends a webhook to a small receiver that checks the key.

## Before you start

- **Starts from:** [Issue and verify](index.md), chapters 1 and 2: the Compose project of the CLI instance `cookbook`, tenant `membership-demo` and the credential configuration `membership`. No wallet is needed.
- `curl`, `jq`, `openssl` and Node.js 22 or later. Run the commands in the Compose project directory, which holds `.eudiplo.env` and `config/`.
- A token of `membership-demo-admin`:

```bash
export EUDIPLO=http://localhost:3000
read -rs ADMIN_SECRET
ADMIN_TOKEN=$(curl -s -X POST "$EUDIPLO/api/oauth2/token" \
  -d grant_type=client_credentials -d client_id=membership-demo-admin \
  --data-urlencode client_secret="$ADMIN_SECRET" | jq -r .access_token)
```

## Step 1: Put the key in the backend's environment

A tenant may name the variables whose names start with `EUDIPLO_`, its ID in upper case with `_` for `-`, and two underscores: `EUDIPLO_MEMBERSHIP_DEMO__` for `membership-demo`. They need no grant or policy file, and no other tenant can name them ([a tenant's variables](../operate/secret-references.md#a-tenants-variables)).

Generate a key, append it to `.eudiplo.env` and recreate the backend, so that it reads the new environment. The two `OUTBOUND_URL_*` lines let EUDIPLO call a receiver on your computer over HTTP; leave them out if [Integrate into your backend](integrate-backend.md#step-2-run-a-webhook-receiver) already added them, and never set them in production.

```bash
WEBHOOK_KEY=$(openssl rand -hex 16)
cat >> .eudiplo.env <<EOF
EUDIPLO_MEMBERSHIP_DEMO__WEBHOOK_KEY=$WEBHOOK_KEY
OUTBOUND_URL_ALLOW_HTTP=true
OUTBOUND_URL_ALLOW_PRIVATE_NETWORK=true
EOF
eudiplo up --instance cookbook
```

`eudiplo up` recreates the backend because `.eudiplo.env` changed; `eudiplo restart` would keep the old environment.

Save as `secret-receiver.mjs`:

```js
import { createServer } from 'node:http';

createServer((req, res) => {
  let body = '';
  req.on('data', (chunk) => (body += chunk));
  req.on('end', () => {
    const ok = req.headers['x-api-key'] === process.env.WEBHOOK_API_KEY;
    console.log(JSON.parse(body).status, ok ? 'API key matches' : 'wrong API key');
    res.writeHead(ok ? 200 : 401).end();
  });
}).listen(8788, '0.0.0.0');
```

Start it in a second terminal in the same directory:

```bash
WEBHOOK_API_KEY=$(grep '^EUDIPLO_MEMBERSHIP_DEMO__WEBHOOK_KEY=' .eudiplo.env | cut -d= -f2) node secret-receiver.mjs
```

**Checkpoint:** `curl $EUDIPLO/health` returns JSON with `"status":"ok"`, and a request with another key is refused. This prints `401`, and the receiver prints `test wrong API key`:

```bash
curl -s -o /dev/null -w '%{http_code}\n' -X POST http://localhost:8788/eudiplo \
  -H 'x-api-key: wrong' -d '{"status": "test"}'
```

## Step 2: Store the reference as the API key

The single quotes keep the shell from expanding `${env:…}`. Inside the container, `host.docker.internal` reaches your computer with Docker Desktop; use `host.containers.internal` with Podman, or your computer's LAN IP address with Docker Engine on Linux.

```bash
curl -s -X POST "$EUDIPLO/api/issuer/webhook-endpoints" \
  -H "Authorization: Bearer $ADMIN_TOKEN" -H "Content-Type: application/json" \
  -d '{
    "id": "membership-secret",
    "name": "Membership secret reference",
    "url": "http://host.docker.internal:8788/eudiplo",
    "auth": { "type": "apiKey", "config": { "headerName": "x-api-key", "value": "${env:EUDIPLO_MEMBERSHIP_DEMO__WEBHOOK_KEY}" } }
  }' -o /dev/null -w '%{http_code}\n'

curl -s "$EUDIPLO/api/issuer/webhook-endpoints/membership-secret" \
  -H "Authorization: Bearer $ADMIN_TOKEN" | jq -r .auth.config.value
```

**Checkpoint:** the first call prints `201`, the second `${env:EUDIPLO_MEMBERSHIP_DEMO__WEBHOOK_KEY}`. A variable that is not the tenant's, such as `${env:OTHER_KEY}` or another tenant's `${env:EUDIPLO_ACME__WEBHOOK_KEY}`, is refused with `400` and an error that names `auth.config.value`.

## Step 3: Send a webhook and check what is shown

Create an offer that uses the endpoint, then cancel it. The cancellation sends a [cancellation webhook](../reference/webhooks.md#cancellation-webhook) without a wallet:

```bash
SESSION=$(curl -s -X POST "$EUDIPLO/api/issuer/offer" \
  -H "Authorization: Bearer $ADMIN_TOKEN" -H "Content-Type: application/json" \
  -d '{
    "response_type": "uri",
    "flow": "pre_authorized_code",
    "credentialConfigurationIds": ["membership"],
    "credentialClaims": {
      "membership": { "type": "inline", "claims": { "name": "Max", "member_id": "M-001" } }
    },
    "webhookEndpointId": "membership-secret"
  }' | jq -r .session)

curl -s -X POST "$EUDIPLO/api/session/$SESSION/cancel" \
  -H "Authorization: Bearer $ADMIN_TOKEN" -H "Content-Type: application/json" \
  -d '{}' -w '%{http_code}\n'
```

**Checkpoint:** the cancel call prints `204`, and the receiver prints `cancelled API key matches`. The value appears neither in the session nor in an export of the tenant. The first command prints `0`; the second prints the reference, `"${env:EUDIPLO_MEMBERSHIP_DEMO__WEBHOOK_KEY}"`:

```bash
curl -s "$EUDIPLO/api/session/$SESSION" -H "Authorization: Bearer $ADMIN_TOKEN" | grep -c "$WEBHOOK_KEY"

curl -s "$EUDIPLO/api/config-bundles/export" -H "Authorization: Bearer $ADMIN_TOKEN" \
  | jq '.documents[] | select(.spec.id == "membership-secret") | .spec.auth.config.value'
```

An export keeps a stored reference as written and names a literal API key as a reference to one of the tenant's own variables, so set the variable on the target instance ([exported secrets](../reference/config-bundle-format.md#exported-secrets)).

## Use Vault instead

With Vault, the value becomes a reference such as `${vault:kv/eudiplo/membership-demo/webhook#key}`, and the backend gets the `SECRET_VAULT_*` variables with the server, its KV mounts and its credentials ([Vault](../operate/secret-references.md#vault)). Each tenant may name the secrets below `<mount>/eudiplo/<tenant>/`, so store this tenant's secrets under `kv/eudiplo/membership-demo/` and give EUDIPLO's Vault token read access to `eudiplo/` only. An environment variable changes only when the backend restarts with the new value, while a value in Vault is cached for 5 minutes, so a rotated secret is used at the latest 5 minutes later without a restart.

## Troubleshooting

| Symptom | Cause | Fix |
| --- | --- | --- |
| The backend does not start after step 1 | A `config/secret-policy.json` is invalid, for example one with `sources`, `vault` or `env` grants or `templates` from an earlier 11.0 preview | Read the reason with `eudiplo logs --instance cookbook --service eudiplo --tail 100`, take out the entries it names (or the whole file, if it holds nothing else) and run `eudiplo restart --instance cookbook --service eudiplo`. |
| Step 2 returns `400` naming `auth.config.value` | The variable does not start with the tenant's prefix `EUDIPLO_MEMBERSHIP_DEMO__`, or the token belongs to another tenant | Rename the variable in `.eudiplo.env` and in the request, then run `eudiplo up --instance cookbook`. |
| Creating the endpoint fails for its `url` | The outbound URL policy refuses it, or the host does not resolve in the container | Check the two `OUTBOUND_URL_*` lines and the host name. |
| The receiver prints nothing, and the backend log shows "the API key of the webhook could not be read" | `EUDIPLO_MEMBERSHIP_DEMO__WEBHOOK_KEY` is empty or missing in the container | Check `.eudiplo.env` and run `eudiplo up --instance cookbook`. |
| The receiver prints nothing, and the backend log shows another error for the `webhookUrl` | The receiver is not running or not reachable from the container | Start the receiver and check the host name. |

General problems are covered in [Troubleshooting](../troubleshooting.md).

## Next steps

- [Secret references](../operate/secret-references.md): Vault, `bound` operator secrets, attribute providers, chained authorization servers and KMS credentials.
- [Integrate into your backend](integrate-backend.md): use the endpoint for presentation results and issuance notifications.
- [Webhooks](../reference/webhooks.md): every payload and how delivery works.
