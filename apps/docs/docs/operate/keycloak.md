---
title: Keycloak SSO
---

# Keycloak SSO

Use Keycloak as the identity provider of the management API: people sign in to
the web client with their Keycloak account, and EUDIPLO creates tenant service
clients and users in Keycloak. What changes in this mode is summarized in
[Tenants and access](tenants-and-access.md#external-oidc-provider-and-human-users).
For another provider, such as Authentik, Zitadel, Auth0 or Entra ID, see
[Other OIDC providers](oidc-provider.md).

Keycloak as the login for *wallet users* during credential issuance (chained
authorization server) is a different setup, configured per tenant in the
[authorization servers](../issuance/authorization-servers.md) guide; the
[Issue after login](../cookbooks/issue-after-login.md) cookbook walks through it.

## Before you start

- Keycloak 22 or later, reachable from the EUDIPLO backend and from browsers
- EUDIPLO and the web client deployed at their final HTTPS URLs
- A realm for EUDIPLO, for example `eudiplo`. Do not share it between EUDIPLO
  instances: a tenant ID means the same tenant for all of them, and
  [deleting a tenant](#5-delete-a-tenant) deletes its clients and the people
  EUDIPLO created in the realm. The realm can hold people who also use other
  applications: accounts that EUDIPLO did not create stay

EUDIPLO uses two Keycloak clients:

| Client          | Type         | Purpose                                                                         | Setting                                   |
| --------------- | ------------ | ------------------------------------------------------------------------------- | ----------------------------------------- |
| `eudiplo-admin` | Confidential | Backend access to the Keycloak admin API: realm roles, users, tenant clients     | `OIDC_CLIENT_ID`, `OIDC_CLIENT_SECRET`    |
| `eudiplo-ui`    | Public       | Sign-in to the web client with authorization code and PKCE                      | `OIDC_UI_CLIENT_ID` (default `eudiplo-ui`) |

## 1. Create the admin client

1. In the realm, go to **Clients > Create client** and create the OpenID Connect
   client `eudiplo-admin`.
2. Enable **Client authentication** and **Service account roles**; disable
   **Standard flow** and **Direct access grants**.
3. Under **Service account roles**, assign the `realm-management` role
   `realm-admin`. EUDIPLO creates realm roles and manages users, clients, client
   secrets and service-account role mappings, declares two attributes in the
   realm's user profile and corrects who may edit one of them
   ([step 3](#3-put-the-tenant-into-user-tokens)), and on the first start of 11.0
   reads the users and their role mappings to
   [upgrade them](../upgrade/10.x-to-11.0.md#operators-role-model). To use a
   narrower role set, check that it covers all of these.
4. In the client's **Advanced** settings, enable
   **Use refresh tokens for client credentials grant**. Without it, startup can
   fail with `Cannot read properties of undefined (reading 'split')`.
5. Copy the secret from the **Credentials** tab.

## 2. Configure EUDIPLO

```env
OIDC=https://keycloak.example.com/realms/eudiplo
OIDC_CLIENT_ID=eudiplo-admin
OIDC_CLIENT_SECRET=<secret of eudiplo-admin>
PUBLIC_URL=https://eudiplo.example.com
MASTER_SECRET=<random, 32+ characters>   # derives the default encryption key
OIDC_UI_URL=https://console.example.com  # where the web client is served, comma-separated for several
# Optional, defaults shown
# OIDC_UI_CLIENT_ID=eudiplo-ui
# OIDC_SUB=tenant_id            # claim that carries the tenant
# OIDC_ALGORITHM=RS256          # RS256, PS256 or ES256
# OIDC_INTERNAL_ISSUER_URL=     # expected token issuer, defaults to OIDC
# OIDC_AUDIENCE=                # aud value tokens must carry, checked only when set (see below)
# OIDC_ROLES_CLAIM=             # claim with the roles; leave unset with Keycloak (see step 3)
# Optional: a Keycloak client with tenants:manage for automation
AUTH_CLIENT_ID=root
AUTH_CLIENT_SECRET=<secret>
```

EUDIPLO validates access tokens against the issuer `OIDC_INTERNAL_ISSUER_URL`
(default: `OIDC`) and loads the signing keys from
`<issuer>/protocol/openid-connect/certs`. Leave it unset unless the `iss` of
your tokens differs from `OIDC`. The keys are fetched and kept as for
[other OIDC providers](oidc-provider.md).

`OIDC_AUDIENCE` is off by default: Keycloak access tokens carry `aud: account`.
To require your own audience, create a client scope with an **Audience** mapper
that adds the value to the access token, and make it a **Default** client scope
of the realm (**Client scopes**, type **Default**), so that `eudiplo-ui`, the
clients EUDIPLO creates and the `AUTH_CLIENT_ID` client all get it. Then set
`OIDC_AUDIENCE` to that value.

Keycloak adds a realm default client scope only to clients created after it
became a default, and EUDIPLO assigns no scopes when it creates or updates a
client. On an existing installation, also add the scope to `eudiplo-ui`, the
`AUTH_CLIENT_ID` client and every tenant client created before: open the
client under **Clients**, then **Client scopes > Add client scope**, type
**Default**. Otherwise their tokens get `401` once `OIDC_AUDIENCE` is set.

Only bearer access tokens are accepted. The realm signs the ID tokens of all
its clients with the keys of its access tokens, so EUDIPLO answers `401` "Not
an access token" to a token whose `typ` claim is present and not `Bearer` (ID
tokens carry `ID`, DPoP-bound access tokens `DPoP`), to one that carries
`at_hash`, `c_hash` or `s_hash`, and to one whose JWS header names another
`typ` than `JWT` or `at+jwt`. A token without `exp` gets `401` "Access token
has no expiry". Send `access_token` from Keycloak's token
response, never `id_token`; the web client, the CLI and `@eudiplo/sdk-core`
already do.

Every client of the realm gets access tokens with `aud: account` and the
realm roles of the person or service account. Without `OIDC_AUDIENCE`,
EUDIPLO therefore accepts only access tokens issued to its own clients: the
token's `azp` (or, without it, `client_id`) must be `eudiplo-ui`
(`OIDC_UI_CLIENT_ID`), the `AUTH_CLIENT_ID` client (only when
`AUTH_CLIENT_SECRET` is set too, as EUDIPLO creates it only then), or a client
EUDIPLO manages, that is one that `GET /api/client` lists for a tenant: created
through EUDIPLO and not deleted since, also not with its tenant. Tokens of
other clients in the realm, such as another application, Keycloak's account
console or `eudiplo-admin`, get `401` "This token was issued to a client of
the realm that EUDIPLO does not manage". A client you created in Keycloak
yourself is refused too, even with EUDIPLO roles: create it through EUDIPLO
instead, or set `OIDC_AUDIENCE` and add the audience to its tokens.

With `OIDC_AUDIENCE` set, the audience alone decides: every client whose
tokens carry it is accepted. A realm default client scope gives it to every
client created later in the realm, other applications too, so use one only
in a realm of EUDIPLO's own, or remove the scope from the clients that must
not call EUDIPLO.

On every start, EUDIPLO:

- creates the missing realm roles (the [EUDIPLO roles](../reference/roles.md));
  while `keys:export` is missing, it first gives the users and service accounts
  with a narrowed role the role that now holds its right
  ([role model upgrade](../upgrade/10.x-to-11.0.md#operators-role-model)),
- creates or updates the public client `eudiplo-ui` (see below) and sets its
  valid post-logout redirect URIs to `+` (the redirect URIs), so logging out in
  the web client also ends the Keycloak session and returns to the web client
  (the web client sends the ID token in a form POST, not in the address),
- creates or updates the `AUTH_CLIENT_ID` client with `tenants:manage`, if both
  `AUTH_CLIENT_ID` and `AUTH_CLIENT_SECRET` are set. After you change
  `AUTH_CLIENT_ID`, delete the earlier client in Keycloak: it keeps its secret
  and `tenants:manage`,
- declares the user attribute `tenant_id` with edit permission for admins only,
  or changes the permission to that ([step 3](#3-put-the-tenant-into-user-tokens)),
- declares the user attribute `eudiplo_created`, which marks the accounts it
  creates, with edit permission for admins only
  ([step 4](#4-give-people-access)).

`eudiplo-ui` is a public client: whoever receives one of its authorization codes
can exchange it for the signed-in person's tokens. Keycloak must therefore send
codes only to the web client. With `OIDC_UI_URL` set, EUDIPLO sets the client's
redirect URIs to the pages under each URL (`https://console.example.com/*`) and
its web origins to their origins, on every start. A path, as in
`https://example.com/eudiplo-client/` for a web client behind
`CLIENT_BASE_HREF`, is kept.

Without `OIDC_UI_URL`, EUDIPLO keeps the redirect URIs and web origins set in
Keycloak, so you can manage them there, but removes the redirect URI `*`, which
EUDIPLO 9.x set and which lets any website receive codes. A web origin `*`
becomes `+` (the origins of the redirect URIs), as does an empty list of web
origins. If no redirect URI is left, the backend logs a warning and nobody can
sign in to the web client with SSO.

**Checkpoint:** the backend log shows `Mode: External OIDC (keycloak)` and no
warning about `eudiplo-ui`, and the web client's login page offers single
sign-on after you enter the backend URL.

## 3. Put the tenant into user tokens

EUDIPLO reads the tenant from the `tenant_id` claim (`OIDC_SUB`) and the roles
from `roles` or `realm_access.roles`. Service clients created through EUDIPLO
get both claims automatically, so leave `OIDC_ROLES_CLAIM` unset with Keycloak:
a claim these clients do not carry leaves them without roles. For people, add
the tenant claim once:

1. In Keycloak 24 or later, check the user attribute `tenant_id` in
   **Realm settings > User profile**. EUDIPLO declares it on its first start. If
   you declare it yourself, for example in a realm import, set **Who can edit?**
   to **Admin** only (`"permissions": { "edit": ["admin"] }`) and **Enabled when**
   to **Always** (no `selector`). The attribute alone decides the tenant of a
   person, so whoever can edit their own can move into any tenant
   ([details](#who-may-edit-tenant_id)).
2. Create a client scope, for example `eudiplo-tenant`, with a **User Attribute**
   mapper: user attribute `tenant_id`, token claim name `tenant_id`, added to the
   access token.
3. Add the scope as a **Default** client scope of `eudiplo-ui`.

Realm roles are in `realm_access.roles` by default.

### Who may edit `tenant_id`

When `tenant_id` is declared with another edit permission than admins only,
EUDIPLO changes that permission on its start, keeps the other settings of the
attribute and the user profile, and logs a warning that names the change. If
Keycloak refuses the change, EUDIPLO does not start and the error says what to
set. Only if nobody may edit the attribute does EUDIPLO start despite the
refusal, with a warning: Keycloak then does not keep the tenant of new users, and
`POST /api/user` answers `502` without creating the user.

Set the edit permission to admins only in your realm import or infrastructure as
code too. Otherwise its next run lets others edit the attribute again until
EUDIPLO restarts.

If users could edit the attribute before, check that each user still has the
right tenant. That includes a realm with the unmanaged attribute policy
**Enabled** in which `tenant_id` was not declared: EUDIPLO declares it and logs a
warning on that start, but keeps the values users have.

- **Who can view?** is up to you. It only decides whether people see their own
  tenant ID.
- **Unmanaged attributes** of the realm do not matter once `tenant_id` is
  declared: the policy covers undeclared attributes only. The exception is an
  attribute that is enabled only when certain scopes are requested. Without
  those scopes, Keycloak treats it as unmanaged, and with the policy **Enabled**
  people can edit it. EUDIPLO does not start with that combination: set
  **Enabled when** to **Always**, or the policy to another value.

## 4. Give people access

- **Platform administrators:** assign the realm role `tenants:manage`. They do
  not need a `tenant_id`.
- **Tenant users:** create them in the web client or with `POST /api/user`
  (role `users:manage`). EUDIPLO stores them in Keycloak with the `tenant_id`
  attribute of the caller's tenant, assigns the requested roles and returns a
  temporary password. Do not change `tenant_id` in Keycloak; EUDIPLO uses it
  to keep users in their tenant. A user of another tenant answers like an
  unknown one: `404` "User not found", and `204` for `DELETE`. Usernames are
  unique in the realm: one that a user of another tenant or application has
  answers `409`, so a caller with `users:manage` can find out that a username is
  taken. That is a limit of one realm for all tenants. EUDIPLO also marks the
  accounts it creates with the attribute `eudiplo_created` = `true`, which it
  declares in the realm's user profile at startup, editable only by
  administrators. If you declare it yourself, set **Who can edit?** to **Admin**
  only: EUDIPLO logs a warning about another permission but does not change it.
  `DELETE /api/user/{id}` deletes only an account with this mark, and keeps it if it also has `tenants:manage` or, through a group, a role
  of another Keycloak client. Users in `GET /api/user` show the mark as
  `createdByEudiplo`. `PATCH /api/user/{id}`
  with `password` (at least 8 characters) sets a permanent password for the
  user, which Keycloak does not ask them to change. It needs `users:manage` and a caller who may
  change that user
  ([changing, deleting and taking over](../reference/roles.md#changing-deleting-and-taking-over)).
  Setting `password` or changing `enabled` also needs the mark
  `eudiplo_created` on the account. Without it the request answers `409` and
  changes nothing: another application of the realm may use the account.
  `roles` can be changed without the mark.
- **People who already have an account in the realm:** set the attribute
  `tenant_id` of the account to the tenant ID and assign the realm roles in
  Keycloak. They then appear among the tenant's users. Deleting such a user in
  EUDIPLO removes `tenant_id` and keeps the account and its roles. It answers
  `409` when the person would still have a tenant: because a Keycloak group of the
  person, or a group above it, has a `tenant_id`, or because an LDAP mapper
  supplies the attribute. A group with another tenant counts too: the person
  would get into that tenant with the roles they have. Remove it there first. An identity provider
  mapper can set it again at the next sign-in, so remove that mapper too.
  Set `tenant_id` on the account, not only on a group: EUDIPLO does not list
  people who have it only from a group, and cannot remove them.

  Their password, and whether the account is enabled, can be changed only in
  Keycloak. EUDIPLO treats accounts that EUDIPLO 11.x or older created the same
  way, as they have no mark either. To manage such an account in EUDIPLO, set its
  attribute `eudiplo_created` to `true` in Keycloak. Do this only when no other
  application uses the account: with the mark, EUDIPLO also deletes the account
  with the user or the tenant.

  :::warning
  EUDIPLO cannot see whether a person it created later uses other applications
  of the realm. Whoever may manage the tenant's users can set the password of
  such a marked account, also when a group gives the person a role in another
  application, and could then sign in there as that person. Remove
  `eudiplo_created` from the account in Keycloak when it is used elsewhere.
  :::

- **People with roles of other Keycloak clients:** someone with a directly
  assigned role of another client, or with a `realm-management` role, also from a
  group, can be changed and removed only in Keycloak, whoever created the
  account: EUDIPLO answers `403`. It does so too for a person with
  `tenants:manage` when the caller lacks that role
  ([with Keycloak](../reference/roles.md#with-keycloak)).
- **Applications:** create service clients in the web client or with
  `POST /api/client`. EUDIPLO creates them in Keycloak with mappers for
  `tenant_id` and `roles`; they get tokens from Keycloak's token endpoint with
  the client credentials grant.

Choose the roles from the [roles reference](../reference/roles.md), for example
`issuance:manage`, `presentation:manage` and `keys:manage` for people who configure a tenant,
or `sessions:read` and `credentials:status` for support staff who look up
sessions and revoke credentials.
Tenant administrators need `clients:manage` and `users:manage` plus every role
they hand out ([granting roles](../reference/roles.md#granting-roles)), or
`tenant:admin`, which includes every role of the tenant, key export and KMS
settings among them. Roles you assign
in Keycloak, also through groups, count for that check. When an update of a
user or client (`PATCH /api/user/{id}`, `PATCH /api/client/{id}` or a
configuration bundle) sets `roles`, EUDIPLO replaces only the EUDIPLO realm
roles mapped directly to it; Keycloak's default roles, other realm roles and
roles from groups stay. An update without `roles` keeps all of them.

Creating a client whose ID already exists in Keycloak with the `tenant_id` of
the tenant takes over that Keycloak client and replaces its EUDIPLO realm roles
the same way. This happens when `POST /api/tenant` is sent again for the
tenant's `<tenant>-admin` client, which then also gets a new secret, and when `POST /api/client`, a configuration
bundle or a tenant folder creates a client that exists in Keycloak but not
among EUDIPLO's clients of the tenant. Through `POST /api/client` or a bundle
import, the caller must be allowed to manage that Keycloak client, as for an
update, and to grant each requested role. A
Keycloak client without that attribute, or with another tenant's, is never
taken over.

The same attribute decides whether EUDIPLO changes a client or rotates its
secret. Without it the request answers `409`, even if EUDIPLO lists the client
for the tenant, for example since it used the built-in server: a client of
another application can have the same ID. What to do depends on whose client it
is:

- **The tenant's:** set the `tenant_id` attribute of the client in Keycloak to
  the tenant ID. If the client has a mapper that puts another tenant into its
  tokens, set the mapper to the tenant ID too.
- **Another application's:** do not set the attribute, which would hand the
  client to the tenant. Remove the client from the tenant's configuration files
  and bundles first: the next import would otherwise try to create it again and
  fail, also if the client was detached. Then delete the client in EUDIPLO: this
  removes only EUDIPLO's record, and the client in Keycloak stays. Detach a
  `file-managed` client [before you delete
  it](configuration-as-code.md#configuration-model). With
  `CONFIG_IMPORT_MODE=replace`, the next startup import deletes a `file-managed`
  client that came from the tenant folder by itself.

Planning or importing a configuration bundle that contains such a client with
`roles` answers `409` too, even if the bundle would not change it.

Deleting a client is refused with this `409` only when the Keycloak client lacks
the attribute, or names another tenant in it, but has a mapper that puts the
tenant ID into its tokens. It could still get tokens for the tenant, so correct
the attribute or remove the mapper first; until then, a startup import in
`replace` mode that would delete the client stops too. EUDIPLO checks only the client's own
mapper with a fixed `tenant_id`. If a client that stays gets the tenant ID in
another way, such as from a client scope, and `OIDC_AUDIENCE` is set, its tokens
keep their access, without the client's config limits: disable it in Keycloak.
Deleting the whole tenant follows [its own rules](#5-delete-a-tenant).

**Checkpoint:** sign in to the web client as a tenant user. The dashboard loads
and shows only that tenant's data.

## 5. Delete a tenant

`DELETE /api/tenant/{id}`, or deleting the tenant in the web client, also
removes the tenant's clients and people in the realm, before the tenant itself.
It deletes only people whom EUDIPLO created:

| In Keycloak | What happens |
| --- | --- |
| Clients whose `tenant_id` attribute is the tenant ID, and clients EUDIPLO lists for the tenant that lack the attribute but put the ID into their tokens | Deleted |
| Users whose `tenant_id` attribute is the tenant ID and whose `eudiplo_created` attribute is `true` | Deleted |
| Users with that `tenant_id` but without the mark: added in Keycloak or created by EUDIPLO 11.x or older | Keep the account and roles and lose only `tenant_id` |
| A user EUDIPLO created who has `tenants:manage` or a role of another Keycloak client, such as `realm-management` or another application, also from a group or composite role | Keeps the account and roles and loses only `tenant_id` and `eudiplo_created` |
| Everything else, `eudiplo-ui`, `eudiplo-admin` and the `AUTH_CLIENT_ID` client included | Not touched |

EUDIPLO cannot see that a person it created uses another application of the
realm when that application needs no client role. To keep such an account,
remove its `eudiplo_created` attribute in Keycloak before you delete the tenant.
To have an account without the mark deleted, for example one created by EUDIPLO
11.x, set the attribute to `true` first, or delete the account in Keycloak.

If Keycloak fails on the way, the request answers `502` and the tenant stays,
but some of its people and clients may already be gone. Send the request again
until it answers `204`. If the message names a user, first change in Keycloak
what it says: until then, the request keeps failing.

`POST /api/tenant` answers `409` while Keycloak still has users or clients for
the ID, such as those of a tenant that an earlier version of EUDIPLO deleted:
they could use the new tenant. `DELETE /api/tenant/{id}` removes them, also
when no tenant has the ID. A client that you created in Keycloak yourself, with
a mapper that writes the ID into `tenant_id`, counts too but is not deleted:
remove it or its mapper in Keycloak. To keep the accounts, for example after a
database reset, let the startup import create the tenant. The startup import of
a config folder creates a tenant for people already in the realm and logs a
warning, unless the audit log shows that the ID had a tenant before; then it
skips the tenant with an error.

Without `OIDC_AUDIENCE`, a client that such a tenant kept in Keycloak gets `401`
until EUDIPLO [takes it over](#4-give-people-access).

EUDIPLO finds people by the attribute of their own account. If `tenant_id` comes
from a group, an LDAP mapper or an identity provider mapper, remove it there
before you delete the tenant. While an account that stays in Keycloak would keep
a tenant from a group or an LDAP mapper, the request answers `502`.

## Troubleshooting

| Symptom                                              | Cause                                                       | Fix                                                                                   |
| ---------------------------------------------------- | ----------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| Startup fails with `reading 'split'`                 | Refresh tokens for client credentials disabled on `eudiplo-admin` | Enable **Use refresh tokens for client credentials grant**                     |
| Keycloak shows "Invalid parameter: redirect_uri" after **Login with SSO** | The web client's URL is not a redirect URI of `eudiplo-ui` | Add it to `OIDC_UI_URL` and restart the backend, or add `<web client URL>/*` as redirect URI of `eudiplo-ui` in Keycloak when `OIDC_UI_URL` is unset |
| API calls return 401 after login                     | Token `iss` differs from `OIDC_INTERNAL_ISSUER_URL`/`OIDC`, wrong `OIDC_ALGORITHM`, or a realm key under 2048 bits | Compare the `iss` and `alg` of a token with the configuration, and check the size of the realm's RSA key |
| API calls return 401 since `OIDC_AUDIENCE` was set   | The token's `aud` lacks the value                           | Add the audience mapper to a realm default client scope, as in [step 2](#2-configure-eudiplo). Clients that existed before the scope became a default need it added in each client's **Client scopes** tab |
| API calls return 401 "This token was issued to a client of the realm that EUDIPLO does not manage" | Without `OIDC_AUDIENCE`, the token's `azp` is not `eudiplo-ui`, `AUTH_CLIENT_ID` (with `AUTH_CLIENT_SECRET` set) or a client EUDIPLO manages | Get the token with one of these clients, create the client through EUDIPLO, or set `OIDC_AUDIENCE` as in [step 2](#2-configure-eudiplo) |
| `This endpoint requires a tenant context`            | User token has no `tenant_id` claim, or it names a tenant that does not exist | Add the mapper from [step 3](#3-put-the-tenant-into-user-tokens) and check the user's attribute against the tenant ID |
| API calls return 401 "This token was issued before its tenant was created or its delete failed; get a new one" | The tenant ID belonged to a deleted tenant before, and the token is older than the new tenant or has no `iat`; or a delete of the tenant failed after the token was issued | Sign in again, or request a new token |
| API calls return 401 "The tenant is being deleted" | The tenant's delete runs, or was interrupted | If it stays, send `DELETE /api/tenant/{id}` again; it answers `409` until 10 minutes after the interruption |
| `POST /api/tenant` returns 409 "Keycloak still has accounts for the tenant ID …" | Users or clients of the realm carry the tenant ID, such as those of a deleted tenant | See [Delete a tenant](#5-delete-a-tenant) |
| Startup fails with "The Keycloak user attribute 'tenant_id' may be edited by: …" | Not only admins may edit the attribute, and Keycloak refused EUDIPLO's change | Set **Who can edit?** to **Admin** only ([step 3](#3-put-the-tenant-into-user-tokens)) |
| Startup fails with "Users can change their own tenant: …" | `tenant_id` is enabled only for some client scopes, and the realm lets users edit unmanaged attributes | Set **Enabled when** to **Always** ([Who may edit `tenant_id`](#who-may-edit-tenant_id)) |
| `POST /api/user` returns 502 "The user was not created: Keycloak did not keep its attribute 'tenant_id' …" | Nobody may edit the attribute in the realm's user profile, and Keycloak refused EUDIPLO's change at startup | Set **Who can edit?** to **Admin** only ([Who may edit `tenant_id`](#who-may-edit-tenant_id)) |
| `POST /api/user` returns 502 "The user was not created completely: …" | As above, and Keycloak also failed to delete the new account, which has no tenant | Delete the account named in the message in Keycloak, then fix the edit permission as above |
| Startup fails with "EUDIPLO could not declare the Keycloak user attribute 'tenant_id' …" | Keycloak refused the change of the user profile | Give the `OIDC_CLIENT_ID` client the role `realm-admin` ([step 1](#1-create-the-admin-client)), or declare the attribute yourself ([step 3](#3-put-the-tenant-into-user-tokens)) |
| `DELETE /api/tenant/{id}` returns 502 "Keycloak did not remove every …" | Keycloak failed on the way; the log has the cause | Send the request again until it answers `204`. If the message names a user, first remove the `tenant_id` where it says |
| `DELETE /api/user/{id}` returns 409 "User … cannot be taken out of tenant …" or "Keycloak did not remove tenant_id …" | A Keycloak group or an LDAP mapper gives the person the tenant | Remove the attribute there, or the person from the group, and delete the user again ([step 4](#4-give-people-access)) |
| The log shows "Could not declare the user attribute 'eudiplo_created' in Keycloak …" | Keycloak refused the change of the user profile, so new users are not marked: their password and `enabled` cannot be changed in EUDIPLO, and their accounts stay when they are deleted | Give the `OIDC_CLIENT_ID` client the role `realm-admin` ([step 1](#1-create-the-admin-client)) and restart the backend. Users EUDIPLO created before that stay unmarked: set `eudiplo_created` to `true` on those whose account no other application uses |
| `PATCH /api/user/{id}` returns 409 "The Keycloak account of user … is not marked as created by EUDIPLO …" | The request sets `password` or changes `enabled` of an account without `eudiplo_created` = `true`, for example one that was added in Keycloak, created by EUDIPLO 11.x or older, or created while EUDIPLO could not declare the attribute | Make the change in Keycloak, or mark the account if only EUDIPLO uses it ([step 4](#4-give-people-access)) |
| `409` "Client … has no 'tenant_id' attribute in Keycloak …" or "Client … is managed by another tenant …" | EUDIPLO lists the client for the tenant, but the Keycloak client with this ID does not name the tenant | Set the attribute if the client is the tenant's; otherwise remove the client from the tenant's configuration files, then delete it in EUDIPLO, which keeps the one in Keycloak. If deleting answers this too, remove the client's `tenant_id` mapper first ([step 4](#4-give-people-access)) |
| `403` on an endpoint                                 | Missing realm role                                          | Assign the role listed for the endpoint in the [roles reference](../reference/roles.md#endpoints) |
| `403` "Cannot grant …" or "Cannot manage …"          | The roles involved go beyond the caller's own               | Assign the realm role to the caller in Keycloak ([granting roles](../reference/roles.md#granting-roles)). A target with a `realm-management` role or another client role can only be managed in Keycloak |
