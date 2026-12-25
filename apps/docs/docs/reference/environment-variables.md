---
title: Environment Variables
---

# Environment Variables

All environment variables of the EUDIPLO backend, generated from its validation
schema. The backend refuses to start when a value is invalid or a required
variable is missing. KMS providers are configured in JSON files instead
([KMS config](kms-config.md)); the variables of the `eudiplo` CLI are listed in the
[CLI guide](../operate/cli.md#environment-variables).

import ConfigTable from "@site/src/components/ConfigTable";

## Authentication

<ConfigTable group="auth" />

## Configuration

<ConfigTable group="config" />

## Cryptography

<ConfigTable group="crypto" />

## Database

<ConfigTable group="database" />

## Encryption

<ConfigTable group="encryption" />

## Event register

See [Event register: personal data](../concepts/event-register.md#personal-data) and [Event Register Checkpoints](../operate/event-checkpoints.md).

<ConfigTable group="event-register" />

## Federation

See [OpenID Federation](../trust/federation.md).

<ConfigTable group="federation" />

## General

<ConfigTable group="general" />

## Issuer

<ConfigTable group="issuer" />

## Logging

<ConfigTable group="log" />

## Observability

<ConfigTable group="observability" />

## Registrar

Connection to the German EUDI Hub ([EUDI Hub](../trust/eudi-hub.md)).

<ConfigTable group="registrar" />

## Secret references

See [Secret references](../operate/secret-references.md).

<ConfigTable group="secrets" />

## Session

<ConfigTable group="session" />

## Skip Flags

EUDIPLO 11.0 has no skip flags. The two `SKIP_*` environment variables of 10.x
turned a check off for every tenant and configuration of the instance; each is
replaced by an opt-in on the presentation configuration that needs it, for
development and interoperability tests only. The backend refuses to start while
one of them is set to `true` and names the field to set instead; `false` or an
unset variable is accepted.

| Removed variable        | Set instead, per presentation configuration                                                                                          |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| `SKIP_TRUST_AUTHORITY`  | `allowUntrustedIssuers`: accept credential queries without trusted authorities ([DCQL](../presentation/dcql.md#accept-only-trusted-issuers)). |
| `SKIP_OVERASKING_CHECK` | `allowOverasking`: attach a registration certificate that does not authorize every requested credential and claim ([Overasking check](../trust/registration-certificates.md#overasking-check)). |

## Status

<ConfigTable group="status" />

## Storage

<ConfigTable group="storage" />

## TLS

<ConfigTable group="tls" />

## Verifier

<ConfigTable group="verifier" />

## Webhook

<ConfigTable group="webhook" />

## Container image

The `ghcr.io/eudiplo/eudiplo` image runs as `node` (`1000:1000`). The user it
runs as is set by the container runtime (Compose `user:`, `docker run --user`,
Kubernetes `runAsUser`), not by a variable of the backend; the Compose files
read `EUDIPLO_USER` for it ([Compose variables](../operate/docker-compose.md#services)).
The entrypoint logs a warning when `EUDIPLO_RUN_AS_ROOT` is set, which has no
effect; start the container as root (`user: "0:0"`) to run the backend as root.
See [Non-root user](../operate/docker-compose.md#non-root-user).
