---
title: Cookbooks
sidebar_label: Overview
---

Each cookbook ends in a working result and has a checkpoint after every step. Start with **Issue and verify**: the other recipes build on the instance, tenant and wallet credential it creates.

## Recipes

The recipes are grouped by goal, in the same order as in the sidebar.

### Get started

Start with **Issue and verify**: it sets up the instance, tenant and credential that the other recipes reuse. **Integrate into your backend** then moves the same flows into your own code.

| Recipe                                                       | Outcome                                                                                                | Prerequisites                                                                     | Starts from                        | Time       |
| ------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------- | ---------------------------------- | ---------- |
| **Issue and verify**: [1. Install and connect](foundation.md), [2. Issue](first-credential.md), [3. Verify](first-presentation.md) | A membership credential in your phone's wallet, and a verified presentation of its claims from an issuer on your trust list | Docker or Podman, a wallet app on a phone, an HTTPS tunnel                         | Nothing                            | 70 min     |
| [Integrate into your backend](integrate-backend.md)          | Your backend creates offers and requests through the API and receives the results by webhook           | `curl`, `jq`, Node.js 22+                                                         | Issue and verify                   | 45 min     |

### Issue credentials

Fill credentials from your own systems and keep control of them after issuance.

| Recipe                                                       | Outcome                                                                                                | Prerequisites                                                                     | Starts from                        | Time       |
| ------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------- | ---------------------------------- | ---------- |
| [Issue after login](issue-after-login.md)                    | The wallet user signs in at Keycloak; the credential carries claims from your attribute provider       | A Keycloak realm reachable over HTTPS, Node.js 22+                                | Issue and verify                   | 60 min     |
| [Issue after a review](issue-after-review.md)                | A reviewer approves or rejects each membership credential in the Web Client; the wallet receives it at its next poll | A wallet that supports deferred issuance                                          | Issue and verify, chapters 1 and 2 | 20 min     |
| [Issue after a PID presentation](issue-after-pid.md)        | The wallet presents a credential (the membership credential, or a PID); the new credential carries claims your attribute provider derives from it | A wallet with PAR, PKCE and DPoP support, Node.js 22+, `curl` and `jq` | Issue and verify | 40 min |
| [Revocable credentials](revocable-credentials.md)            | You revoke or suspend one issued credential and the next presentation fails                            | `curl` and `jq`                                                                   | Issue and verify                   | 30 min     |
| [Issue and verify an mDOC](mdoc-credentials.md)             | The membership credential issued as an ISO/IEC 18013-5 mDOC and verified with an `mso_mdoc` DCQL query | A wallet that supports mDOC                                                       | Issue and verify                   | 25 min     |

### Verify credentials

Use verified credentials in your applications and decide whose credentials you accept.

| Recipe                                                       | Outcome                                                                                                | Prerequisites                                                                     | Starts from                        | Time       |
| ------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------- | ---------------------------------- | ---------- |
| [Sign in with a wallet](sign-in-with-wallet.md)              | Members sign in to a Keycloak realm with the membership credential; Keycloak recognizes them on every sign-in. Variant: your own Node.js app | A Keycloak 26 realm you administer (or Node.js 22+), `curl`                                         | Issue and verify                   | 30 min     |
| [Accept only trusted issuers](trusted-issuers.md)            | A credential from an issuer outside your trust list is rejected, and verification works with a list published by someone else | `curl` and `jq`                                                                   | Issue and verify                   | 25 min     |

### Run in production

Prepare an instance for real wallets: hosting, certificates from a registrar, secrets, configuration kept in Git, and several organizations on one instance.

| Recipe                                                       | Outcome                                                                                                | Prerequisites                                                                     | Starts from                        | Time       |
| ------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------- | ---------------------------------- | ---------- |
| [Production on one VM](production-vm.md)                     | EUDIPLO on a Linux server behind a TLS reverse proxy, with backups and a strict health check           | A VM with a DNS name, ports 80 and 443 open                                        | Nothing                            | 60 min     |
| [Certificates from the EUDI Hub](eudi-hub-certificates.md)  | Requests to `membership-check` are signed with an access certificate from the EUDI Hub sandbox and carry its registration certificate; the issuer metadata publishes one for the issuer | An organization in the EUDI Hub portal, `curl` and `jq` | Issue and verify | 30 min |
| [Webhook API key from an environment variable](secret-references.md) | A webhook endpoint whose API key a secret of the tenant reads from the backend's environment; the API and exports never show the value | `curl`, `jq`, `openssl`, Node.js 22+ | Issue and verify, chapters 1 and 2 | 15 min |
| [Manage an instance with the CLI](manage-with-cli.md)        | A tenant kept as files in Git, validated in CI and applied on every start; edits in the Web Client are locked | Docker or Podman, `jq`, `openssl`, Git                                       | Install and connect, or nothing    | 30 min     |
| [Serve several organizations](multiple-organizations.md) | Two organizations on one instance, each with its own tenant, admin client, backend client and staff sign-in; neither can see the other's sessions or clients | Docker or Podman, `curl`, `jq` | Install and connect, or nothing | 25 min |

For a single task outside these recipes, go to the guides: [Issuance](../issuance/index.md), [Presentation](../presentation/index.md), [Trust](../trust/index.md) and [Operate](../operate/index.md). If a step fails, see [Troubleshooting](../troubleshooting.md).

## Shared values

All recipes use these values. Keep them unchanged so each recipe can reuse what the previous one created.

| Value                      | Used for                                                              |
| -------------------------- | --------------------------------------------------------------------- |
| `membership-demo`          | Tenant ID                                                             |
| `membership`               | Credential configuration ID                                           |
| `urn:example:membership:1` | SD-JWT credential type (VCT), used for both issuance and verification |
| `name`, `member_id`        | Claim paths                                                           |
| `Max`, `M-001`             | Synthetic claim values                                                |
| `membership-mdoc`          | Credential configuration ID of the mDOC (mDOC recipe)                 |
| `org.example.membership.1` | mDOC document type and namespace (mDOC recipe)                        |
| `membership-mdoc-check`    | Presentation configuration ID of the mDOC (mDOC recipe)               |
| `membership-issuers`       | Trust list ID of the issuers that `membership-check` and `membership-mdoc-check` accept          |
| `membership-check`         | Presentation configuration ID                                         |
| `membership`               | Credential query ID inside the presentation request                   |
| `cookbook`                 | CLI instance name of the local deployment                             |
| `membership-files`         | Tenant ID of the tenant kept as files (CLI recipe)                    |
| `club-north`, `club-south` | Tenant IDs of the two organizations (several organizations recipe)    |

The credential configuration ID names what EUDIPLO issues. The VCT is the credential type the wallet must match. The presentation configuration ID names the reusable verification request.

## Choosing a wallet

Use a wallet that supports SD-JWT VC, the pre-authorized code flow and OpenID4VP. The [wallet compatibility record](../reference/wallet-compatibility.md) lists tested wallets and their limitations. Whether a wallet accepts self-signed certificates depends on the wallet and its test environment; [Wallet and registrar requirements](../trust/wallet-registrars.md) helps you choose.

:::note[Learning setup]
The recipes use one tenant as both issuer and verifier, test certificates and synthetic data. Before you handle real credentials, follow [Production on one VM](production-vm.md) and the [Operate](../operate/index.md) guides.
:::
