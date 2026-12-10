---
title: "Cookbook: Webhook API Key from an Environment Variable"
sidebar_label: Secret references
---

You keep the API key of a webhook endpoint out of EUDIPLO's database: the backend reads it from its own environment when it sends a webhook, and the API and exports never show it. No secret store is needed.

## What you will build

An environment variable `EUDIPLO_MEMBERSHIP_DEMO__WEBHOOK_KEY` of the backend, which belongs to tenant `membership-demo` by its name, a [secret of the tenant](../operate/secrets.md) `membership-webhook-key` that reads it and may be sent only to the receiver, and a webhook endpoint `membership-secret` whose API key names that secret. A cancelled offer sends a webhook to a small receiver that checks the key. Step 2 uses the API; [the Web Client](#do-step-2-in-the-web-client) does the same, and [a tenant folder](#do-step-2-in-a-tenant-folder) does it for the file-managed tenant of [Manage an instance with the CLI](manage-with-cli.md).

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

## Step 2: Name the variable in a secret and the secret in the endpoint

A webhook's API key is sent to the address the endpoint names, so the endpoint cannot name the tenant's variable itself: any client that may write webhook endpoints could then send it to its own server. A secret of the tenant reads the variable and says where its value may go ([outbound fields](../operate/secret-references.md#outbound-fields)). The single quotes keep the shell from expanding `${…}`. Inside the container, `host.docker.internal` reaches your computer with Docker Desktop; use `host.containers.internal` with Podman, or your computer's LAN IP address with Docker Engine on Linux, in both requests.

```bash
curl -s -X POST "$EUDIPLO/api/secrets" \
  -H "Authorization: Bearer $ADMIN_TOKEN" -H "Content-Type: application/json" \
  -d '{
    "id": "membership-webhook-key",
    "description": "API key of the membership webhook receiver",
    "source": { "type": "env", "name": "EUDIPLO_MEMBERSHIP_DEMO__WEBHOOK_KEY" },
    "uses": ["WebhookEndpoint:auth.config.value"],
    "destinations": ["http://host.docker.internal:8788"]
  }' -o /dev/null -w '%{http_code}\n'

curl -s -X POST "$EUDIPLO/api/issuer/webhook-endpoints" \
  -H "Authorization: Bearer $ADMIN_TOKEN" -H "Content-Type: application/json" \
  -d '{
    "id": "membership-secret",
    "name": "Membership secret",
    "url": "http://host.docker.internal:8788/eudiplo",
    "auth": { "type": "apiKey", "config": { "headerName": "x-api-key", "value": { "secretRef": "membership-webhook-key" } } }
  }' -o /dev/null -w '%{http_code}\n'

curl -s "$EUDIPLO/api/issuer/webhook-endpoints/membership-secret" \
  -H "Authorization: Bearer $ADMIN_TOKEN" | jq -c .auth.config.value
```

**Checkpoint:** the first two calls print `201`, the third `{"secretRef":"membership-webhook-key"}`. A variable that is not the tenant's, such as `OTHER_KEY` or another tenant's `EUDIPLO_ACME__WEBHOOK_KEY`, is refused with `400` when the secret is created. Writing the reference `${env:EUDIPLO_MEMBERSHIP_DEMO__WEBHOOK_KEY}` directly as the endpoint's API key is refused with `400` too, and the message names the secret that reads the variable.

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

**Checkpoint:** the cancel call prints `204`, and the receiver prints `cancelled API key matches`. The value appears neither in the session nor in an export of the tenant. The first command prints `0`; the second prints the secret's source, `{"name":"EUDIPLO_MEMBERSHIP_DEMO__WEBHOOK_KEY","type":"env"}`:

```bash
curl -s "$EUDIPLO/api/session/$SESSION" -H "Authorization: Bearer $ADMIN_TOKEN" | grep -c "$WEBHOOK_KEY"

curl -s "$EUDIPLO/api/config-bundles/export" -H "Authorization: Bearer $ADMIN_TOKEN" \
  | jq -c '.documents[] | select(.kind == "Secret" and .spec.id == "membership-webhook-key") | .spec.source'
```

An export keeps the secret's source and the endpoint's `secretRef` as written, so set the variable on the target instance. A literal API key is exported as a new secret that reads one of the tenant's own variables ([exported secrets](../reference/config-bundle-format.md#exported-secrets)).

## Do step 2 in the Web Client

Instead of the two `POST` requests, you can create the secret and the endpoint in the Web Client. If you already ran step 2, delete the endpoint `membership-secret` and then the secret `membership-webhook-key` first, or pick other IDs here and in step 3.

1. Sign in to the Web Client (`eudiplo open --instance cookbook`) with **Client ID** `membership-demo-admin` and its secret.
2. Open **Administration → Secrets** and choose **Create secret**. Enter the **ID** `membership-webhook-key` and a **Description**. Under **Source**, choose **Environment variable** and enter `EUDIPLO_MEMBERSHIP_DEMO__WEBHOOK_KEY`. Under **Fields**, choose **Webhook endpoint: API key** in **Fields that may use it**. Under **Destinations**, keep **Only these origins**, choose **Add origin** and enter `http://host.docker.internal:8788` (or the host name for your container engine, as in step 2). Choose **Create**.
3. Open **Integrations → Webhook Endpoints** and choose **Create webhook endpoint**. Enter the **ID** `membership-secret`, the **Name** `Membership secret` and the **URL** `http://host.docker.internal:8788/eudiplo`. Under **Authentication**, choose **API key**, enter the **Header name** `x-api-key`, choose **Use a secret** and pick `membership-webhook-key` in **Secret**. Choose **Create**.

The **Secret** list offers only the secrets whose fields include the endpoint's API key; the hint below it names the origins the secret may be sent to. **Create a secret** opens the **Create Secret** form (item 2) in a new tab.

**Checkpoint:** the same as in step 2: the third `curl` request of step 2 prints `{"secretRef":"membership-webhook-key"}`. Continue with step 3.

## Do step 2 in a tenant folder

A tenant whose configuration lives in files, such as `membership-files` from [Manage an instance with the CLI](manage-with-cli.md), keeps the secret and the endpoint as two more files. The backend applies secrets before webhook endpoints, so one folder can define a secret and name it ([secrets in files and bundles](../operate/secrets.md#secrets-in-files-and-bundles)). The variable now belongs to `membership-files`, so its name starts with `EUDIPLO_MEMBERSHIP_FILES__`. Add it to `.eudiplo.env` as in step 1:

```bash
WEBHOOK_KEY=$(openssl rand -hex 16)
echo "EUDIPLO_MEMBERSHIP_FILES__WEBHOOK_KEY=$WEBHOOK_KEY" >> .eudiplo.env
```

`config/membership-files/secrets/membership-webhook-key.json`:

```json
{
  "$schema": "https://eudiplo.dev/schemas/v1/SecretConfigFile.schema.json",
  "metadata": { "generation": 1 },
  "spec": {
    "id": "membership-webhook-key",
    "description": "API key of the membership webhook receiver",
    "source": { "type": "env", "name": "EUDIPLO_MEMBERSHIP_FILES__WEBHOOK_KEY" },
    "uses": ["WebhookEndpoint:auth.config.value"],
    "destinations": ["http://host.docker.internal:8788"]
  }
}
```

`config/membership-files/webhook-endpoints/membership-secret.json`:

```json
{
  "$schema": "https://eudiplo.dev/schemas/v3/WebhookEndpointConfigFile.schema.json",
  "metadata": { "generation": 1 },
  "spec": {
    "id": "membership-secret",
    "name": "Membership secret",
    "url": "http://host.docker.internal:8788/eudiplo",
    "auth": { "type": "apiKey", "config": { "headerName": "x-api-key", "value": { "secretRef": "membership-webhook-key" } } }
  }
}
```

Check the folder and recreate the backend, because `.eudiplo.env` changed. Stop the receiver from step 1 (`Ctrl+C`) and start it again with the new variable: `WEBHOOK_API_KEY=$(grep '^EUDIPLO_MEMBERSHIP_FILES__WEBHOOK_KEY=' .eudiplo.env | cut -d= -f2) node secret-receiver.mjs`.

```bash
eudiplo config tenant validate membership-files --instance cookbook
eudiplo up --instance cookbook
```

**Checkpoint:** the validation prints `No errors found.`, and with a token of `membership-files-admin` (`$EUDIPLO_TOKEN` from that recipe), `GET /api/issuer/webhook-endpoints/membership-secret` returns `{"secretRef":"membership-webhook-key"}` in `.auth.config.value`. In the Web Client, the secret and the endpoint show **Managed by a configuration bundle**: change them in the files, not in the forms. Step 3 works the same with `$EUDIPLO_TOKEN` in place of `$ADMIN_TOKEN`; request a new token as in [that recipe's step 4](manage-with-cli.md#step-4-import-the-folder-on-every-start) when a call answers `401`. The export there prints `{"name":"EUDIPLO_MEMBERSHIP_FILES__WEBHOOK_KEY","type":"env"}`.

Do not write the variable into the endpoint file as `${env:EUDIPLO_MEMBERSHIP_FILES__WEBHOOK_KEY}`: the import refuses a field that names a secret's source directly and names the secret to use instead.

## Use Vault instead

With Vault, the secret's source becomes `{ "type": "vault", "mount": "kv", "path": "eudiplo/membership-demo/webhook", "key": "key" }`, and the backend gets the `SECRET_VAULT_*` variables with the server, its KV mounts and its credentials ([Vault](../operate/secret-references.md#vault)). Each tenant may name the secrets below `<mount>/eudiplo/<tenant>/`, so store this tenant's secrets under `kv/eudiplo/membership-demo/` and give EUDIPLO's Vault token read access to `eudiplo/` only. An environment variable changes only when the backend restarts with the new value, while a value in Vault is cached for 5 minutes, so a rotated secret is used at the latest 5 minutes later without a restart.

## Troubleshooting

| Symptom | Cause | Fix |
| --- | --- | --- |
| The backend does not start after step 1 | A `config/secret-policy.json` is invalid, for example one with `sources`, `vault` or `env` grants or `templates` from an earlier 11.0 preview | Read the reason with `eudiplo logs --instance cookbook --service eudiplo --tail 100`, take out the entries it names (or the whole file, if it holds nothing else) and run `eudiplo restart --instance cookbook --service eudiplo`. |
| Creating the secret in step 2 returns `400` | The variable does not start with the tenant's prefix `EUDIPLO_MEMBERSHIP_DEMO__`, the destination is no origin (no path), or the token belongs to another tenant | Rename the variable in `.eudiplo.env` and in the request, then run `eudiplo up --instance cookbook`; write the destination as scheme, host and port only. |
| Creating the endpoint returns `400` naming `auth.config.value` | The secret does not list `WebhookEndpoint:auth.config.value` in `uses`, or the endpoint's `url` has another origin than the secret's `destinations` | Change the secret with `PUT /api/secrets/membership-webhook-key`, or use the same host name in both requests. |
| Creating the endpoint fails for its `url` | The outbound URL policy refuses it, or the host does not resolve in the container | Check the two `OUTBOUND_URL_*` lines and the host name. |
| The receiver prints nothing, and the backend log shows "the API key of the webhook could not be read" | `EUDIPLO_MEMBERSHIP_DEMO__WEBHOOK_KEY` is empty or missing in the container | Check `.eudiplo.env` and run `eudiplo up --instance cookbook`. |
| The receiver prints nothing, and the backend log shows another error for the `webhookUrl` | The receiver is not running or not reachable from the container | Start the receiver and check the host name. |

General problems are covered in [Troubleshooting](../troubleshooting.md).

## Next steps

- [Secrets of a tenant](../operate/secrets.md): stored values, rotation and who may manage them.
- [Secret references](../operate/secret-references.md): Vault, `bound` operator secrets, attribute providers, chained authorization servers and KMS credentials.
- [Integrate into your backend](integrate-backend.md): use the endpoint for presentation results and issuance notifications.
- [Webhooks](../reference/webhooks.md): every payload and how delivery works.
