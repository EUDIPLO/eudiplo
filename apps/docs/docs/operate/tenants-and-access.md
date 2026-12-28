---
title: Tenants and Access
---

# Tenants and Access

Create tenants, give applications least-privilege API clients, and let people
sign in. Every management endpoint (`/api/...`) needs an OAuth 2.0 bearer token;
the roles and tenant of its client or person decide what the caller may do. The
roles are listed in the [roles reference](../reference/roles.md).

## Tenants

A tenant is one issuer and/or verifier: its credential, issuance and presentation
configurations, keys, trust lists, sessions and clients belong to it. All
records carry the tenant ID, and every request is scoped to the tenant in the
access token. Tenants have no lifecycle states besides `active`; to take a
tenant offline, delete it (below). Deleting its clients only ends their API
access ([revoke access](#revoke-access)): people who sign in with Keycloak keep
theirs, and wallets can still finish the offers and requests already sent.

### Create a tenant

With a token that has `tenants:manage` (for example the root client below):

```bash
curl -X POST https://eudiplo.example.com/api/tenant \
  -H "Authorization: Bearer $ROOT_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{
    "id": "acme",
    "name": "Acme GmbH",
    "roles": ["issuance:manage", "presentation:manage", "tenant:admin"]
  }'
```

`POST /api/tenant` accepts only IDs that use lowercase letters, digits, `-` and
`_`, start with a letter or digit and have at most 63 characters, since the ID
is also the name of the tenant's folder in `CONFIG_FOLDER`; other IDs answer
`400`. The startup import does not check folder names against this rule, so
name tenant folders by it as well. An ID whose
[variable prefix](secret-references.md#a-tenants-variables) a stored tenant
has already, such as `acme_shop` next to `acme-shop`, answers `409`, and so does
an ID for which Keycloak still has [users or clients](keycloak.md#5-delete-a-tenant).

If you pass `roles`, EUDIPLO also creates the client `acme-admin` with
`clients:manage` plus these roles, and returns its secret once in the response.
Use that client to set up the tenant and to create narrower clients. It can
hand out only `clients:manage`, these roles and the roles they include, or
every role but `tenants:manage` and `tenant:admin` when they include
`tenant:admin` ([granting roles](../reference/roles.md#granting-roles)), so
choose them with that in mind. The root client has no tenant and cannot change
a tenant's clients, but sending `POST /api/tenant` again for the existing
tenant, with its name and all roles the admin client needs, gives that client
`clients:manage` and these roles and removes its other EUDIPLO roles (with
Keycloak only those mapped directly to it, see
[Keycloak SSO](keycloak.md#4-give-people-access)). It also returns a new
secret; the old one stops working. Tenants can
also be created from a config folder with an `info.json`
([configuration as code](configuration-as-code.md)).

### Delete a tenant

`DELETE /api/tenant/:id` removes the tenant with its data and files. With
Keycloak, it first deletes the tenant's clients and the people EUDIPLO created
there, and takes the tenant from its other people; if that fails, it answers
`502`, the tenant stays, and you send the request again, after the change in
Keycloak that the message may ask for
([details](keycloak.md#5-delete-a-tenant)). Another identity provider
(`OIDC_PROVIDER=generic`) manages people itself: remove their tenant claim
there.

With an identity provider, the tenant's people and clients get `401` while the
delete runs. On any failure, also of the file storage or the database, the
tenant stays, but accounts and files may already be gone: send the request
again. The remaining people and clients have access again, with Keycloak after
they get a new token.

Only one delete of a tenant runs at a time: another one gets `409`. After a
crash, or when the database was unavailable as the delete failed, you can send
the request again 10 minutes after the delete last made progress. With an identity provider, people and clients get the `401` "The
tenant is being deleted" until you do.

The [event register](../concepts/event-register.md#retention) and the
[audit log](logging.md#audit-log) stay in the database. A tenant created later with the same ID
continues the old event register and can read it, but does not see the audit log
entries of the deleted tenant. With an identity provider, it also refuses
access tokens issued before it was created with `401`. EUDIPLO
recognizes a used ID by its audit log entries, so not after
[`AUDIT_LOG_RETENTION_DAYS`](logging.md#audit-log) removed them all. Export the
[whole tenant](../reference/tenant-export.md) before you delete it, and do not
reuse the ID for another organization.

## API authentication

### Built-in OAuth2 server

Without `OIDC`, EUDIPLO issues tokens itself with the client credentials grant:

```bash
curl -X POST https://eudiplo.example.com/api/oauth2/token \
  -d grant_type=client_credentials \
  -d client_id=acme-admin \
  -d client_secret="$CLIENT_SECRET"
```

The client can also send its credentials with HTTP Basic authentication, its ID
and secret form-encoded first as RFC 6749, Section 2.3.1, requires. Tokens
are signed with `MASTER_SECRET` and expire after 24 hours. The response has no
refresh token; request a new token with the client credentials. Use tokens as
`Authorization: Bearer <token>`. The Swagger UI of the
management API is at `/api/docs` (its **Authorize** button uses the same
endpoint); the wallet-facing protocol API is documented at `/docs`.

On the first start, EUDIPLO creates the root client from `AUTH_CLIENT_ID` and
`AUTH_CLIENT_SECRET`. It has `tenants:manage` and belongs to no tenant, so it
can create and manage tenants (each new tenant gets a `<tenant>-admin` client)
and rotate client secrets (except those of
[file-managed](configuration-as-code.md#configuration-model) clients), but cannot call tenant-scoped endpoints such as
clients, issuance or presentation configs. It can also see the cached status lists
and clear the trust list, federation and status list caches of all tenants
([roles](../reference/roles.md)). Changing `AUTH_CLIENT_SECRET` later does not
change the stored client; rotate its secret with
`POST /api/client/<client-id>/rotate-secret` instead.

Changing `AUTH_CLIENT_ID` later adds a second root client with the new ID and
the current `AUTH_CLIENT_SECRET`. The earlier one keeps its secret and
`tenants:manage`, and the API cannot delete it. On every start, EUDIPLO logs a
warning that names each client without a tenant that has `tenants:manage`, other
than `AUTH_CLIENT_ID`. To disable one you do not need, get a token with the new
root client, rotate the secret of the old one and discard the answer:

```bash
curl -s -o /dev/null -w '%{http_code}\n' -X POST \
  https://eudiplo.example.com/api/client/<old-client-id>/rotate-secret \
  -H "Authorization: Bearer $ROOT_TOKEN"
```

After `201`, nobody knows its secret, and tokens it already has are refused. Do
this right after the change: until then, the old client can rotate the secret of
the new one too. The warning stays, as the client is still stored. The audit log
belongs to tenants, so the rotation of a root client is written to the
[application log](logging.md#audit-log) instead.

### API clients with least privilege

Create one client per application, with only the roles it needs. A token with
`clients:manage` creates clients in its own tenant, with the roles it can hand
out, for example the `acme-admin` client above:

```bash
curl -X POST https://eudiplo.example.com/api/client \
  -H "Authorization: Bearer $ADMIN_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{
    "clientId": "shop-backend",
    "description": "Issues membership cards and checks age",
    "roles": ["issuance:offer", "presentation:request"],
    "allowedIssuanceConfigs": ["membership"],
    "allowedPresentationConfigs": ["age-check"]
  }'
```

To set the secret yourself, add `"secret": "<value>"`; without it, EUDIPLO
generates a random one. The response contains the secret once and EUDIPLO
cannot show it again; the built-in server stores only a bcrypt hash, Keycloak
keeps the secret in the realm. When this request takes over an existing Keycloak
client ([Keycloak](keycloak.md)) without `secret`, the client keeps its
secret and the response contains none. Rotate it with `POST /api/client/:id/rotate-secret`;
with the built-in server, tokens issued with the old secret stop working at
once ([revoke access](#revoke-access)).
Client IDs may contain letters, digits, `.`, `_`, `:` and `-`, and are unique
across all tenants: an ID that is already taken answers `409`.

With the built-in server, the secret can instead be a
[secret of the tenant](secrets.md#use-a-secret-in-a-field), for example one
read from Vault: send `"secret": { "secretRef": "shop-backend-secret" }`.
The secret's `uses` must list `Client:secret` and it must allow any
destination, as the value is sent nowhere. The client then stores no secret
of its own: each login reads the secret's value and compares it, so a
replaced value takes effect at the next login. The response has no
`clientSecret`, and `GET /api/client/:id` shows the `secretRef`.
`POST /api/client/:id/rotate-secret` answers `409` for such a client: change
the secret's value instead. With Keycloak, which keeps its own copy of the
secret, a `secretRef` is refused with `400`.

`allowedIssuanceConfigs` limits the credential configuration IDs the client may
put in offers, `allowedPresentationConfigs` the presentation configurations it
may request. Other IDs are rejected with `403`. A missing or `null` list allows
all of them, including those created later; an empty list (`[]`) allows none,
so every offer or request of that kind answers `403`. In the web client, the
client form offers **All** or **Only selected** per kind and warns when the
selection is empty. Before 11.0 an empty list allowed all
([upgrade](../upgrade/10.x-to-11.0.md#integrators-and-operators-empty-client-allow-lists-allow-no-configuration)).
To lift a limit with `PATCH /api/client/:id`, send `null`; a field left out of
the request keeps its list.

The lists also limit the sessions the client gets from the session endpoints
(`/api/session`): it lists, counts, reads, follows, cancels and
deletes only presentation sessions of an allowed presentation configuration and
issuance sessions whose offered credential configurations are all allowed, and
reads the credential status only of those. Other sessions are left out of the
list and the counts, answer `404` and are not deleted, also when the client
holds `sessions:read`. So a client limited to a `pid` presentation
configuration does not see what wallets presented for an `mdl` configuration of
the same tenant. Issuance sessions without stored offered configurations are
outside every `allowedIssuanceConfigs` list: sessions a wallet started without
an offer, and sessions created before 9.0. Changing credential status
(`POST /api/session/revoke`) goes by the credentials instead of the session, so
it still works after the session was cleaned up: a request that covers a
credential of a configuration outside `allowedIssuanceConfigs` answers `409`
and changes nothing, as does `POST /api/session/revoke-by-reference`. A
[bulk revocation](../issuance/revocation.md#revoke-in-bulk) of such a client
revokes only credentials of its configurations and the client sees only the
jobs it created. Updating a credential configuration outside
`allowedIssuanceConfigs` with `revokeOnDisclosurePolicyChange=true` answers
`403` and changes nothing
([details](../issuance/credential-configuration.md#revoke-credentials-when-the-policy-changes)).
Completing, failing, approving or rejecting a deferred credential
(`POST /api/issuer/deferred/:transactionId/complete`, `/fail`, `/approve` and
`/reject`) or reading it (`GET /api/issuer/deferred/:transactionId`) for a
configuration outside `allowedIssuanceConfigs` answers `404` and leaves the
transaction pending; the list (`GET /api/issuer/deferred`) leaves such
transactions out. Completing the web step of an
[interactive authorization](../issuance/interactive-authorization.md) that
grants a configuration outside `allowedIssuanceConfigs`, or none, answers
`{"error": "not_found"}` with HTTP 200 and leaves the step open. The lists do not limit reading the configurations
themselves.

The lists limit what the client does with its own token, not what it can hand
out. A client that also holds `clients:manage` manages the clients of its
tenant, itself included, by their roles alone
([granting roles](../reference/roles.md#granting-roles)): it can create a
client without lists or remove its own, and rotate the secret of a client with
the same roles but wider lists. Give `clients:manage` only to an application
you trust with every configuration of the tenant, and keep it off clients you
limit with these lists.

The web client's client form changes a list only when it can load the
configurations to choose from: listing credential configurations needs
`issuance:manage`, listing presentation configurations `presentation:manage` or
`presentation:request`. Without that role, or when the list fails to load, the
field is locked: editing a client keeps its stored list, and a new client is
created without that limit. Set the list through the API in that case.

The session endpoints (`/api/session`) need `issuance:offer`,
`presentation:request` or `sessions:read`. Without `sessions:read`, a client
sees only the sessions of its side: issuance sessions with `issuance:offer` or
`issuance:manage`, presentation sessions with `presentation:request` or
`presentation:manage`. Other sessions are left out of the list, answer `404`
and are not deleted. `sessions:read` reads the sessions of both sides, with
their logs, events, counts and credential status, including issued claims and
presented credentials, but creates, cancels and deletes none; together with
`issuance:offer` or `presentation:request`, a client still cancels and deletes
only the sessions of that side (`issuance:manage` and `presentation:manage`
include `issuance:offer` and `presentation:request`). Of the session types a
client with `sessions:read` cannot cancel, it sees only the sessions a wallet can no longer use: redeemed, answered or in a
final status. The others are left out of the list and answer `404`,
because the session ID of an ISO 18013-7 request, or of an offer created
before 10.0, alone lets a wallet answer or redeem it; the counts include them.
The sessions it sees come without the values
a wallet redeems or answers them with, such as the offer and request URIs and
the transaction code. Changing credential status
(`POST /api/session/revoke`) needs `credentials:status` or `issuance:manage`.

In the web client, **Deferred Issuance** lists the deferred transactions, opening
on those that wait for approval, with `issuance:offer` or `issuance:approve`; approving and rejecting needs
`issuance:approve`.

In the web client, **New Issuance** needs `issuance:offer`, which also reads
the credential configurations, the issuer settings and the attribute providers
its form uses. **New Verification** needs `presentation:request`. The
Configuration filter of the session list offers credential configurations with
`issuance:read` and presentation configurations with `presentation:read`, which
`issuance:offer` and `presentation:request` include, and says which it leaves
out.

Typical role sets:

| Caller                                   | Roles                                                         |
| ---------------------------------------- | ------------------------------------------------------------- |
| Your application backend                 | `issuance:offer`, `presentation:request`; also `credentials:status` if it revokes or suspends credentials |
| Reviewer who approves deferred credentials | `issuance:approve`                                   |
| Support staff who look up sessions and revoke credentials | `sessions:read`, `credentials:status`        |
| Auditor                                  | `audit:read`, `sessions:read`, and `issuance:read` or `presentation:read` to see the configurations |
| Key custodian                            | `keys:manage`; `keys:export` to also export private keys (where `KEY_CHAIN_PRIVATE_KEY_EXPORT` allows it) |
| Person who sets the tenant's KMS providers | `kms:manage`, which includes `keys:manage`; `secrets:manage` as well to write a KMS credential that names a variable or Vault secret of the tenant ([KMS](kms.md#secret-references-in-a-tenant-kmsjson)) |
| Person who defines the tenant's secrets  | `secrets:manage` ([Secrets of a tenant](secrets.md)) |
| CI pipeline that imports configuration   | `tenant:admin`                                                |
| Person who configures a tenant           | `issuance:manage`, `presentation:manage`, `keys:manage`, `clients:manage`, `users:manage`, and the roles they hand out; or `tenant:admin`, which includes every role of the tenant |
| Platform operator                        | `tenants:manage`, on a client without a tenant                |

Roles include narrower ones: `issuance:manage` includes `issuance:offer`,
which includes `issuance:read`, and so on
([how roles include each other](../reference/roles.md#how-roles-include-each-other)).
`keys:manage` creates, imports, rotates and deletes key chains;
`issuance:manage` and `presentation:manage` only read and select them.
Exporting a key chain with its private key (`GET /api/key-chain/{id}/export`
or its configuration document) needs `keys:export`, and the tenant KMS
provider configuration (`/api/key-chain/providers/config`), which contains
provider credentials and decides where the tenant's keys are held, needs
`kms:manage`, which includes `keys:manage`. `tenant:admin` includes both, and
`keys:export` includes `kms:manage`. The private key of a `db` key
chain leaves the API only when the operator sets
`KEY_CHAIN_PRIVATE_KEY_EXPORT=true`
([key chain export](../trust/keys-and-certificates.md#export-a-key-chain)). Configuration bundles need
`tenant:admin`, and so does [shortening session retention](data-retention.md#change-the-settings).

A caller hands out only roles it has, including those its roles include, so
`tenant:admin` hands out every role except `tenants:manage` and
`tenant:admin`. It cannot change or take over a
client or user with more rights than its own
([granting roles](../reference/roles.md#granting-roles)).

### Resources both sides use

`issuance:manage` and `presentation:manage` both manage
[webhook endpoints](../reference/webhooks.md#who-may-change-an-endpoint),
[trust lists](../trust/trust-lists.md#publish-a-managed-trust-list) and
[federation trust anchors](../trust/federation.md#register-trust-anchors). Once
one of them is in use, changing it needs the role of every side that uses it:
`issuance:manage` when issuance does, `presentation:manage` when presentations
do, and both when both do. `tenant:admin` includes both roles. So a client of
one side cannot redirect the events of the other side or decide whom the other
side trusts. A resource that neither side uses is open to either role. A
webhook endpoint then stays with the one of the two roles that creates or
changes it alone: the endpoint
[records that side](../reference/webhooks.md#sides-recorded-on-the-endpoint),
which counts as use from then on.

| Resource | Used by issuance | Used by presentations |
| --- | --- | --- |
| Webhook endpoint | A credential configuration names it or an offer named it while it existed, a stored session or event of issuance does, or it is recorded for issuance ([details](../reference/webhooks.md#who-may-change-an-endpoint)) | A presentation configuration, an unfinished presentation session or a stored event of one names it, or it is recorded for presentations |
| Trust list | The issuance configuration names it in `walletProviderTrustLists`, shared or of an authorization server, or a credential configuration in `schemaMeta.trustedAuthorities` | A presentation configuration names it in an `etsi_tl` entry |
| Federation trust anchor | The issuance configuration names its entity ID in `federation.trustAnchors` | A presentation configuration names its entity ID in an `openid_federation` entry that decides trust |

Other requests answer `403` with `errorCode: "REFERENCED_BY_OTHER_SIDE"` and
name the missing role, but not what uses the resource. The rule also covers
creating a resource under an ID, or a trust anchor with an entity ID, that is
still named although it was deleted. A trust list or trust anchor in use cannot
be deleted by any role (`409`). Configuration bundles need `tenant:admin` and
therefore both roles.

A credential offer (`issuance:offer`) that names a webhook endpoint recorded
for the presentation side alone answers the same `403` unless its caller has
`presentation:manage`: the offer would make the endpoint one of issuance.

In the Web Client, the pages of a trust list and of a federation trust anchor
say it before you edit, when your roles let the page read the configurations
of the side you do not manage: the details page and the form name that side,
how many of its configurations use the resource and the missing role, and
**Save Changes** says so instead of sending. The details page also lists those
configurations. Without that read role, the details page says that a
configuration it cannot see may use the resource, and the form of a stored
resource keeps the refusal above its fields once a save was refused. A webhook
endpoint's pages show the sides the endpoint is
[recorded for](../reference/webhooks.md#sides-recorded-on-the-endpoint) and
lock the actions for a caller without the role of one. What else uses the
endpoint they cannot see: its details page keeps a refusal on screen, its form
and the list show it once.

### Revoke access

With the built-in server, EUDIPLO reads the client on every request: a token is
accepted only while its client exists in the token's tenant, and with the roles,
`allowedIssuanceConfigs` and `allowedPresentationConfigs` the client has now.
Deleting a client (`DELETE /api/client/:id`) ends its access at once; changing
its roles or limits applies to the tokens it already has. An open
[session event stream](../presentation/receive-results.md#server-sent-events),
which reports only the status of one session, ends within 30 seconds after the
token stops being accepted or no longer covers the session.

A token is accepted only for the client and secret it was issued for. A client
created again with the same ID, including `<tenant>-admin` when you create a
deleted tenant again, does not revive the old tokens. A new secret ends the
client's tokens at once, also a token requested while the secret changed:

- `POST /api/client/:id/rotate-secret`;
- `POST /api/tenant` with `roles` for an existing tenant, which gives
  `<tenant>-admin` a new secret;
- a configuration bundle import with another secret, or with `!generate` for
  an existing client, unless the same source already applied that document
  unchanged;
- a startup import with another secret. A client file without `secret` gets a
  new random secret on every start in `upsert` or `replace` mode, so set the
  secret in the file.

Importing the secret the client already has keeps its tokens, also when the
startup import in `upsert` or `replace` mode re-creates the client; so does
naming the same secret of the tenant again. A client whose secret names a
secret of the tenant loses its tokens when that secret is replaced through
`PUT /api/secrets/{id}` or a bundle. A value that changes in the secret's
`env` or `vault` source is used from the next login, but the tokens the
client has stay valid until they expire (24 hours); replace the secret in
EUDIPLO, or delete the client, to end them at once. To change a
secret without interrupting an integration, create a second client, switch the
integration to it, then delete the first one.

With Keycloak, EUDIPLO checks tokens without asking Keycloak. A person you delete
gets no new token for the tenant, but the access token they have works until it
expires. Deleting a client
also deletes it in Keycloak, which then issues no new tokens to it, unless the
client there [does not name the tenant](keycloak.md#4-give-people-access). Without
`OIDC_AUDIENCE`, the tokens it already has get `401` at once, as EUDIPLO
accepts only tokens of the clients it manages
([details](keycloak.md#2-configure-eudiplo)); creating a client with the same
ID again makes those that have not expired valid again. Deleting a tenant
deletes its clients in Keycloak too ([details](keycloak.md#5-delete-a-tenant)). With `OIDC_AUDIENCE` set, the tokens of a
deleted client stay valid until they expire (the realm's access token
lifespan, 5 minutes by default), without the client's config limits. After a new secret, the tokens
a client already has stay valid until they expire in both cases. Keep that
lifespan short. Changes to the limits apply at once, role changes in Keycloak
with the next token.

## External OIDC provider and human users

To let people sign in with their own accounts, set `OIDC` to a Keycloak realm.
With `OIDC_PROVIDER=keycloak`, the default, EUDIPLO manages clients and people
through Keycloak's admin API. Then:

- EUDIPLO accepts Keycloak access tokens instead of issuing its own; the
  built-in `POST /api/oauth2/token` is disabled.
- The web client signs people in with the authorization code flow and PKCE,
  from the URLs in `OIDC_UI_URL` or the redirect URIs set in Keycloak.
- Clients created through `/api/client` are Keycloak clients, and people are
  managed through `/api/user` (role `users:manage`) or in the web client. Without
  `OIDC`, `/api/user` answers `501` and the web client hides **Users**.
- Access tokens must carry the tenant ID in the claim named by `OIDC_SUB`
  (default `tenant_id`) and the roles in `roles` or `realm_access.roles`, or in
  the claim named by `OIDC_ROLES_CLAIM`.
- Without `OIDC_AUDIENCE`, only access tokens issued to the web client's
  client (`OIDC_UI_CLIENT_ID`), the `AUTH_CLIENT_ID` client (with
  `AUTH_CLIENT_SECRET` set) or a client EUDIPLO manages are accepted; tokens of other clients in the realm get
  `401` ([details](keycloak.md#2-configure-eudiplo)).

Another OpenID Connect provider, such as Authentik, Zitadel, Auth0 or Entra ID,
works with `OIDC_PROVIDER=generic` for signing in only. EUDIPLO then loads the
provider's discovery document at startup, checks the issuer, the signing keys
and the required `OIDC_AUDIENCE`, and accepts only JWT access tokens; ID
tokens with that audience are refused when they carry `at_hash`, `c_hash` or
`s_hash`, and tokens of another `typ` are refused too
([details](oidc-provider.md#1-plan-the-token-claims)). With Authentik, an ID
token still works as an access token
([details](oidc-provider.md#example-authentik)). The
provider manages clients and people: `/api/client`, `/api/user` and creating a
tenant with `roles` answer `501` (the web client creates tenants without an
admin client), and the web client hides **API Clients** and **Users**. Config
folders and bundles carry no clients either
([details](../reference/config-bundle-format.md#clients-with-another-identity-provider)).
The setup, including single sign-on in the web client and machine clients, is
described in [Other OIDC providers](oidc-provider.md).

Tokens get no client limits (`allowedIssuanceConfigs`,
`allowedPresentationConfigs`), except where a client record is left from an
earlier mode: Keycloak clients, the built-in `AUTH_CLIENT_ID` root client and
`<tenant>-admin` clients alike. A token whose `azp`, `client_id` or, without
those, `sub` names such a record gets the record's limits; if the record
belongs to another tenant than the token's, the token gets `401`.

The web client does not read roles or the tenant from the token itself. It asks
the backend (`GET /api/auth/me`), so its menus follow `OIDC_ROLES_CLAIM` and
`OIDC_SUB` and show what the API allows.

The variables and the setup are described in [Keycloak SSO](keycloak.md) or, for
another provider, in [Other OIDC providers](oidc-provider.md).
`MASTER_SECRET` is optional in OIDC mode, but the default encryption key is
derived from it; set it, or use another
[encryption key source](encryption-keys.md).
