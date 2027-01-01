---
title: Technology Choices
description: Why EUDIPLO is written in TypeScript, what that costs and how the project deals with it.
---

# Technology choices

EUDIPLO's backend, web client and CLI are written in TypeScript; the backend and the CLI run on Node.js. This page explains why, which trade-offs come with it and what the project does about them.

The language matters mostly to people who change or audit EUDIPLO. Your own systems talk to it over HTTP, so they can use any language ([API reference](../reference/api.md)).

## Why TypeScript

- **The credential logic exists in TypeScript.** SD-JWT VC, mdoc, JOSE, COSE, token status lists and trust lists come from [identity-common-ts](https://github.com/openwallet-foundation-labs/identity-common-ts), an OpenWallet Foundation Labs project. Other wallets, issuers and verifiers can use the same libraries, so a fix there is not limited to EUDIPLO.
- **Many developers know it.** More people can read, review and change the code without learning a language first. That matters for an open-source project, and for organizations that want to check what they run.
- **One language for backend, web client and CLI.** A contributor can follow a change from the API to the user interface. All three share the package with the configuration formats, and the web client uses an SDK generated from the backend's API.

## Trade-offs

| Trade-off | What the project does | What you can do |
| --- | --- | --- |
| **One thread runs the JavaScript of a process.** A long calculation delays all other requests of that process. | Patterns that tenants configure for claims run on RE2, which has no catastrophic backtracking. The backend exports event loop metrics. | Alert on `EventLoopBlocked` ([monitoring](../operate/monitoring.md#alerts)) and run several replicas, with PostgreSQL ([database](../operate/database.md)) and shared [object storage](../operate/object-storage.md). |
| **Large status lists are expensive to sign.** The whole list is encoded and compressed in JavaScript each time. | The signed list is cached. The default capacity is 10,000 entries, where encoding takes about a millisecond. With 1,000,000 entries it can take more than 100 ms. | Before you raise `capacity` towards its maximum of 1,000,000, test it with your load, above all with `immediateUpdate` ([revocation](../issuance/revocation.md)). |
| **Types are not checked at runtime.** The compiler cannot vouch for data from outside. | Request bodies of the management API are validated against schemas. | Nothing to do. |
| **Many dependencies.** npm projects build on many small packages, and each one is a possible way in for an attack. | The lockfile pins every version, and only listed packages may run install scripts. Dependabot waits seven days before it proposes a new version, except for security fixes; its updates are merged once CI passes. CodeQL checks the code, and the images are scanned every day. | Run the latest release, the only one that gets security fixes ([security policy](https://github.com/EUDIPLO/eudiplo/blob/main/SECURITY.md)). |
| **Secrets cannot be wiped from memory reliably.** The garbage collector decides when memory is freed. | Signing can be left to a KMS or HSM, so that a signing key created there never reaches the process. Encryption keys always use the `db` provider. | For production, choose a provider other than `db` and create the keys there instead of importing them ([key management](../operate/kms.md#choose-a-provider)). |
| **Memory use.** Node.js needs a baseline of memory, and its heap has a limit. | The backend exports heap metrics and the heap limit. | Give the backend at least 512 MiB ([heap size](../operate/monitoring.md#heap-size-and-heap-snapshots)). |

## Performance

Most of the cryptography runs in the native code of Node.js or in your KMS. An exception is the check of mdoc signatures, which uses the JavaScript library [noble-curves](https://github.com/paulmillr/noble-curves). The [load testing](../operate/load-testing.md) page has reference figures and shows how to measure your own deployment, which says more than a comparison of languages.

Those figures are for a light load. At the full rate of the `load` profile, the weekly `mixed` run on the same small reference setup currently misses several of its latency targets, above all when issuing credentials. The cause is being tracked in [issue #2135](https://github.com/EUDIPLO/eudiplo/issues/2135).

Native code is an option for single functions where a measurement shows that JavaScript is the limit. The project already uses native modules, for example to hash client secrets and to talk to an HSM through PKCS#11.
