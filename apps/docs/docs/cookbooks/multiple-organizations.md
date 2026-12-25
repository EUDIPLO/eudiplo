---
title: "Cookbook: Serve Several Organizations from One Instance"
sidebar_label: Several organizations
---

You run one EUDIPLO instance for two organizations, Club North and Club South. Each gets a tenant of its own, an admin client to set it up, a least-privilege client for its backend and sign-ins for its staff, and you prove that neither organization can see or change the other's data.

## What you will build

As platform operator you hold the root client, which creates tenants but cannot read their data. Each organization administers its tenant with its own admin client and hands out narrower clients from there. The steps use the built-in authorization server of the local deployment; the [Keycloak variant](#variant-staff-sign-in-with-keycloak) gives staff personal accounts instead.

```mermaid
flowchart TB
    R["Root client (platform operator)<br/>tenants:manage, no tenant"] -->|POST /api/tenant| N["Tenant club-north"]
    R -->|POST /api/tenant| S["Tenant club-south"]
    N --- NA["club-north-admin<br/>club-north-backend<br/>club-north-support"]
    S --- SA["club-south-admin<br/>club-south-backend<br/>club-south-support"]
```

## Before you start

- **Starts from:** [chapter 1, Install and connect](foundation.md). The CLI instance `cookbook` runs, you work in its project directory `eudiplo-cookbook`, and the tunnel runs: the Web Client requests its tokens at the public URL. Chapters 2 and 3 are not needed; this recipe creates its own tenants.
- **Without chapter 1** (no wallet or tunnel needed), [install the CLI](../operate/cli.md#install), start Docker or Podman, and create the instance on `http://localhost:3000`:

    ```bash
    eudiplo init eudiplo-cookbook --instance cookbook --preset minimal \
      --no-demo-tenant --client --yes --start
    cd eudiplo-cookbook
    ```

- `curl` and `jq`.

## Step 1: Get a root token

Read `AUTH_CLIENT_ID` and `AUTH_CLIENT_SECRET` with `grep AUTH_CLIENT .eudiplo.env`. The recipe keeps every client secret in a file `<client ID>.secret` in a temporary folder that only you can read, outside the project directory, so no secret ends up in Git or on a command line. Define a helper that fetches a token for a client from its file, and fetch one for root:

```bash
export EUDIPLO=http://localhost:3000
SECRETS=$(mktemp -d)
token() {
  curl -s -X POST "$EUDIPLO/api/oauth2/token" -d grant_type=client_credentials \
    -d client_id="$1" --data-urlencode "client_secret@$SECRETS/$1.secret" | jq -r .access_token
}
read -rs ROOT_SECRET && printf '%s' "$ROOT_SECRET" > "$SECRETS/root.secret"   # paste AUTH_CLIENT_SECRET
ROOT_TOKEN=$(token root)
```

Use your `AUTH_CLIENT_ID` instead of `root`, in the file name too, if you changed it. The root client has `tenants:manage` and no tenant: it creates and deletes tenants, but tenant-scoped endpoints such as `/api/client` answer `403` "This endpoint requires a tenant context".

**Checkpoint:** `curl -s "$EUDIPLO/api/auth/me" -H "Authorization: Bearer $ROOT_TOKEN"` prints `"tenantId": null` and roles that include `tenants:manage`.

## Step 2: Create one tenant per organization

```bash
tenant() {
  curl -s -X POST "$EUDIPLO/api/tenant" \
    -H "Authorization: Bearer $ROOT_TOKEN" -H "Content-Type: application/json" \
    -d "{\"id\": \"$1\", \"name\": \"$2\", \"roles\": [\"tenant:admin\"]}" \
    | jq -j .client.clientSecret > "$SECRETS/$1-admin.secret"
}
tenant club-north "Club North"
tenant club-south "Club South"
```

With `roles`, EUDIPLO also creates the client `club-north-admin` (and `club-south-admin`) with `clients:manage` plus `tenant:admin`, which includes every role of its tenant. The response contains its secret once; the function saves it in `$SECRETS`. Hand it to the organization's administrator over a secure channel. From here on, each organization works with its own admin client. The roles you give this client limit what the organization can hand out: `tenant:admin` grants every role except `tenants:manage` and `tenant:admin` ([granting roles](../reference/roles.md#granting-roles)). In the Web Client, the same is **Administration → Tenants → Create New Tenant** with `tenant:admin` under **Client Roles**.

**Checkpoint:** `curl -s "$EUDIPLO/api/tenant" -H "Authorization: Bearer $ROOT_TOKEN" | jq -r '.[].id'` lists `club-north` and `club-south`.

## Step 3: Give each backend a least-privilege client

Each organization's administrator creates a client for their backend with the organization's admin client. The function below does this for a tenant and saves the new client's secret, which the response contains once:

```bash
client() {  # client <tenant> <client ID> <description> <roles as a JSON array>
  ADMIN=$(token "$1-admin")
  curl -s -X POST "$EUDIPLO/api/client" \
    -H "Authorization: Bearer $ADMIN" -H "Content-Type: application/json" \
    -d "{\"clientId\": \"$2\", \"description\": \"$3\", \"roles\": $4}" \
    | jq -j .clientSecret > "$SECRETS/$2.secret"
}
BACKEND_ROLES='["issuance:offer", "presentation:request", "credentials:status"]'
client club-north club-north-backend "Club North backend" "$BACKEND_ROLES"
client club-south club-south-backend "Club South backend" "$BACKEND_ROLES"
```

The backends can create offers and presentation requests, read their sessions and revoke credentials, but cannot change configurations, keys or clients. Client IDs are unique across all tenants, so prefix them with the tenant ID. Once the configurations exist, limit each client further with `allowedIssuanceConfigs` and `allowedPresentationConfigs` ([least privilege](../operate/tenants-and-access.md#api-clients-with-least-privilege)).

**Checkpoint:** the backend's token names its tenant and only the roles above, with those they include (`issuance:read`, `presentation:read`):

```bash
NORTH_BACKEND=$(token club-north-backend)
curl -s "$EUDIPLO/api/auth/me" -H "Authorization: Bearer $NORTH_BACKEND" | jq '{tenantId, roles}'
```

## Step 4: Let each organization's staff sign in

Without an identity provider, everyone who signs in to the Web Client does so with a client ID and secret. Give each person or desk a client of their own, so you can revoke one without affecting the others. For Club North's support desk, which looks up sessions and revokes credentials:

```bash
client club-north club-north-support "Club North support desk" '["sessions:read", "credentials:status"]'
```

The organization's administrator can do the same in the Web Client under **Administration → API Clients**. Open the Web Client ([http://localhost:4200](http://localhost:4200)), choose the **Client ID and Secret** tab and sign in as `club-north-support` with the secret from `$SECRETS/club-north-support.secret`. For other staff, pick the roles from the [typical role sets](../operate/tenants-and-access.md#api-clients-with-least-privilege).

**Checkpoint:** the navigation shows **Sessions → All Sessions** but no **Administration** section, and `GET /api/client` with this client's token answers `403`. Signed in as `club-north-admin`, **Administration** shows **API Clients** but not **Tenants**.

## Step 5: Give Club South a session

So there is something to hide, Club South sets up issuance and creates an offer. The admin client creates a signing key chain, the issuer settings and a credential type:

```bash
SOUTH_ADMIN=$(token club-south-admin)
api() { curl -s -X "$1" "$EUDIPLO/api/$2" -H "Authorization: Bearer $3" -H "Content-Type: application/json" -d "$4"; }
KEY=$(api POST key-chain "$SOUTH_ADMIN" \
  '{"usageType": "attestation", "type": "internalChain", "description": "Club South signing"}' | jq -r .id)
api POST issuer/config "$SOUTH_ADMIN" '{"authorizationServers": [{"id": "issuer-built-in", "type": "built-in"}],
  "display": [{"locale": "en", "name": "Club South"}]}' > /dev/null
api POST issuer/credentials "$SOUTH_ADMIN" "{\"id\": \"membership\", \"vct\": \"urn:example:membership:1\",
  \"config\": {\"format\": \"dc+sd-jwt\", \"display\": [{\"name\": \"Membership\", \"locale\": \"en\"}]},
  \"keyBinding\": true, \"keyChainId\": \"$KEY\",
  \"fields\": [{\"path\": [\"name\"], \"type\": \"string\", \"mandatory\": true, \"disclosable\": true}]}" | jq .id
```

Then Club South's backend creates an offer:

```bash
SOUTH_BACKEND=$(token club-south-backend)
SOUTH_SESSION=$(api POST issuer/offer "$SOUTH_BACKEND" '{"response_type": "uri", "flow": "pre_authorized_code",
  "credentialConfigurationIds": ["membership"],
  "credentialClaims": {"membership": {"type": "inline", "claims": {"name": "Erika"}}}}' | jq -r .session)
echo "$SOUTH_SESSION"
```

The configuration steps are explained in [Issue a membership credential](first-credential.md); here they only produce a session.

**Checkpoint:** `curl -s -o /dev/null -w '%{http_code}\n' "$EUDIPLO/api/session/$SOUTH_SESSION" -H "Authorization: Bearer $SOUTH_BACKEND"` prints `200`.

## Step 6: Prove the isolation

Every call below uses a Club North token on Club South's resources:

```bash
NORTH_ADMIN=$(token club-north-admin)
code() { curl -s -o /dev/null -w "%{http_code}  $1 $2\n" -X "$1" "$EUDIPLO/api/$2" -H "Authorization: Bearer $3"; }
code GET "session/$SOUTH_SESSION" "$NORTH_BACKEND"         # 404
code GET "session/$SOUTH_SESSION" "$NORTH_ADMIN"           # 404, also with tenant:admin
code GET "issuer/credentials/membership" "$NORTH_BACKEND"  # 404
code GET "client/club-south-backend" "$NORTH_ADMIN"        # 404
code GET tenant "$NORTH_ADMIN"                             # 403, needs tenants:manage
curl -s "$EUDIPLO/api/session" -H "Authorization: Bearer $NORTH_ADMIN" | grep -c "$SOUTH_SESSION"   # 0
```

A Club North token never addresses another tenant: there is no tenant parameter, so another tenant's sessions, configurations and clients answer `404`, as unknown IDs do, and the session list leaves them out. Taking over Club South's client by its ID fails too: creating `club-south-backend` with `NORTH_ADMIN` answers `409` "Client ID 'club-south-backend' is already in use".

**Checkpoint:** the calls print the codes in the comments, and Club South's backend still reads its session with `200`.

Once the organizations have their secrets, delete the temporary folder with `rm -r "$SECRETS"`.

## Variant: staff sign-in with Keycloak

With Keycloak, staff sign in with personal accounts and single sign-on instead of client secrets. Set up the realm and EUDIPLO as in [Keycloak SSO](../operate/keycloak.md), steps 1 to 3, with `AUTH_CLIENT_ID` and `AUTH_CLIENT_SECRET` for the root client. Then:

1. Fetch tokens from the realm's token endpoint, for example `https://keycloak.example.com/realms/eudiplo/protocol/openid-connect/token`, with the same client credentials grant: change the URL in the `token` function. `POST /api/oauth2/token` is disabled.
2. Steps 2 and 3 work unchanged: EUDIPLO creates `club-north-admin` and `club-north-backend` as Keycloak clients that carry `tenant_id` and their roles in their tokens.
3. Instead of step 4, each organization's administrator creates people with `POST /api/user` (or **Administration → Users**), which `tenant:admin` allows:

    ```bash
    curl -s -X POST "$EUDIPLO/api/user" \
      -H "Authorization: Bearer $NORTH_ADMIN" -H "Content-Type: application/json" \
      -d '{"username": "north-support", "roles": ["sessions:read", "credentials:status"]}'
    ```

    EUDIPLO stores the user with the `tenant_id` attribute `club-north` and returns a temporary password once. Do not change that attribute in Keycloak: it decides the user's tenant. For the same reason, people must not be able to edit it themselves: declare `tenant_id` in the user profile with edit permission for admins only or, with unmanaged attributes, use the policy **Only administrators can write**.
4. Give the platform operator's own account the realm role `tenants:manage` and no `tenant_id`.

**Checkpoint:** `north-support` signs in with **Login with SSO**, and **Sessions → All Sessions** lists Club North's sessions but not Club South's session from step 5. With another provider, such as Entra ID or Authentik, EUDIPLO creates no clients or users: you put the tenant and roles into its tokens yourself ([Other OIDC providers](../operate/oidc-provider.md)).

## Troubleshooting

| Symptom | Cause | Fix |
| --- | --- | --- |
| `403` "This endpoint requires a tenant context" | A root token, or a Keycloak user without the `tenant_id` claim | Use the organization's admin client; with Keycloak, add the mapper of [Keycloak SSO, step 3](../operate/keycloak.md#3-put-the-tenant-into-user-tokens) |
| `400` or `409` on `POST /api/tenant` | The tenant ID breaks the ID rules, or Keycloak still has accounts for it | Choose an ID as described in [Create a tenant](../operate/tenants-and-access.md#create-a-tenant), or [remove the accounts](../operate/keycloak.md#5-delete-a-tenant) |
| `409` "Client ID … is already in use" | Client IDs are unique across all tenants | Prefix client IDs with the tenant ID |
| `403` "Cannot grant …" | The admin client may not hand out `tenants:manage` or `tenant:admin`, or a role it does not have | Choose roles from those the admin client holds |
| `404` "Issuance configuration for tenant … not found" on the offer | The issuer settings of step 5 are missing | Run the `issuer/config` call of step 5 |

General problems are covered in [Troubleshooting](../troubleshooting.md).

## Next steps

- [Tenants and access](../operate/tenants-and-access.md): role sets, client limits and how to revoke access.
- [Integrate into your backend](integrate-backend.md): create offers and receive results with a backend client.
- [Keep a tenant in Git](../operate/tenant-folders-in-git.md): define each organization's tenant as files.
- [Production on one VM](production-vm.md): run the instance with TLS and backups.
