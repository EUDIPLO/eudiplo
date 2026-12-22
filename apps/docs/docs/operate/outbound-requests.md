---
title: Outbound Requests
description: Let EUDIPLO reach attribute providers, webhooks and other services in your own network without allowing every private address.
---

# Outbound Requests

EUDIPLO calls the URLs that tenants configure, such as webhooks and attribute providers, only over HTTPS and only on public addresses. Which requests this covers and what is blocked is explained in the [security model](../concepts/security-model.md#https-and-tls); all settings are listed under [environment variables](../reference/environment-variables.md#webhook).

## Services in your network

To let EUDIPLO reach single services in your network, for example an attribute provider in the same cluster, list them in `OUTBOUND_URL_ALLOWED_PRIVATE_TARGETS`:

```bash
OUTBOUND_URL_ALLOWED_PRIVATE_TARGETS=attributes.default.svc.cluster.local,10.20.0.0/16
```

An entry is a host name, which includes its subdomains (`<namespace>.svc.cluster.local` covers a whole Kubernetes namespace), an IP address or a CIDR range. EUDIPLO does not start with an entry that is none of these, such as a URL or a host with a port.

| Entry | What it allows |
| --- | --- |
| Host name | The name and its subdomains, on private (`10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`, `fc00::/7`) and loopback addresses. Other non-public addresses need an entry of their own: link-local and carrier-grade NAT addresses, and the known addresses where clouds serve instance credentials, such as `169.254.169.254` and `fd00:ec2::254` |
| IP address or range | Every host name that resolves into it, and the address itself in a URL. `localhost` must be listed by name |

Public hosts stay reachable as before, and all other private addresses stay blocked, also after a redirect. The address actually connected to is checked too.

The list applies to all outbound requests under the policy and to all tenants. Keep it narrow:

- Whoever controls the DNS records of a listed name or its subdomains chooses the private address, so list only names you control.
- A tenant can point a domain of its own at any service in a listed range. Require authentication from the services there.

HTTPS is still required unless `OUTBOUND_URL_ALLOW_HTTP` is set, except for certificate revocation lists, which may use HTTP, also on listed targets. When `OUTBOUND_URL_ALLOWED_HOSTS` is set, a host must be in that list too.

`OUTBOUND_URL_ALLOW_PRIVATE_NETWORK=true` allows every private address and is meant for local development.
