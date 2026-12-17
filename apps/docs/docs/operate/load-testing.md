---
title: Load Testing
---

# Load Testing

Measure how a deployment handles token requests, pre-authorized issuance,
complete OID4VP presentations and status-list reads, alone or as a mixed
workload, with the k6 suite in
[EUDIPLO/load-test](https://github.com/EUDIPLO/load-test). The suite plays the
wallet according to OID4VCI 1.0 and OID4VP 1.0 and has its own versions: its
[README](https://github.com/EUDIPLO/load-test#readme) names the EUDIPLO
versions each one supports and describes the profiles, scenarios, variables and
reports.

## Prepare the deployment

Use a dedicated test environment: the issuance and presentation scenarios create
persistent sessions and revoke credentials, and the `load`, `stress` and `spike`
profiles generate substantial traffic.

- A tenant with an issuance configuration and a presentation configuration that
  accepts its credentials. The presentation scenario issues its test credentials
  itself. The suite's
  [`stack/config`](https://github.com/EUDIPLO/load-test/tree/main/stack/config)
  holds a tenant that works; its keys are public, so import it only into a test
  environment.
- A client with [least-privilege roles](tenants-and-access.md#api-clients-with-least-privilege):
  `issuance:offer` and `presentation:request` for the flows, and
  `credentials:status` for revocations (or run with `REVOKE_RATIO=0`).
- The machine that runs k6 must reach the backend at its `PUBLIC_URL`: the
  wallet steps follow the URLs in offers, metadata and request objects.

## Run it

The image contains k6 and the suite. Start with `--once`, one pass of every
scenario, before applying sustained load:

```bash
mkdir -p results
docker run --rm \
  -e BASE_URL=https://eudiplo.example.com \
  -e TENANT_ID=load-test \
  -e CLIENT_ID=load-test-client \
  -e CLIENT_SECRET \
  -v "$PWD/results:/results" \
  ghcr.io/eudiplo/load-test:1 --once
```

`-e CLIENT_SECRET` passes the variable from your shell, so the secret does not
appear in the command. The container runs as user 1000 and writes its reports to
`/results`; the mounted folder must be writable for that user
(`chmod 777 results` when your own user is not 1000). Then choose a profile and, if you like, scenarios:

```bash
docker run --rm \
  -e BASE_URL=https://eudiplo.example.com \
  -e TENANT_ID=load-test \
  -e CLIENT_ID=load-test-client \
  -e CLIENT_SECRET \
  -e K6_PROFILE=load \
  -v "$PWD/results:/results" \
  ghcr.io/eudiplo/load-test:1 mixed
```

| Profile  | Workload                                                  |
| -------- | --------------------------------------------------------- |
| `once`   | One iteration with one virtual user                       |
| `smoke`  | 10 % of the scenario rate for 1 minute (default)          |
| `load`   | Ramp to the scenario rate in 1 minute, hold 5 minutes     |
| `stress` | Ramp to 2× and 4× the scenario rate                       |
| `spike`  | Jump to 10× the scenario rate for 1 minute, then recover  |

`mixed` is the scenario for a capacity figure: 10 issuances, 10 presentations,
100 status checks and 5 token requests per second under `load`, competing for
the same database, keys and CPUs as in production. Under `smoke` and `load` a
run fails when a latency threshold of the scenario is breached, more than 1 % of
the requests or checks fail, or k6 cannot start iterations at the stated rate.
The other profiles allow more; see
[Profiles](https://github.com/EUDIPLO/load-test#profiles).

The runner waits for `BASE_URL/health`. Set `HEALTH_URL` if health checks are
exposed elsewhere, or `SKIP_HEALTH_CHECK=true` if a gateway hides them. For
private certificate authorities, `K6_INSECURE_SKIP_TLS_VERIFY=true` disables
certificate checks; use it only in a controlled test environment.

To see the backend side of a run, start the [monitoring stack](monitoring.md)
and set `PROMETHEUS_RW_URL` to its remote-write endpoint. Inside the container
`localhost` is the container itself: on Linux add `--network host` and
`-e PROMETHEUS_RW_URL=http://localhost:9090/api/v1/write` to `docker run`.

## Without a deployment

With a checkout of the suite, `./run-all.sh` starts a local stack, a published
backend image and PostgreSQL with fixed CPU and memory limits, and runs against
it. `EUDIPLO_IMAGE` selects the backend version. See
[Run against the local stack](https://github.com/EUDIPLO/load-test#run-against-the-local-stack).

## In this repository

The `Load Tests` workflow builds the backend image from the commit and runs the
version of the suite pinned in `LOAD_TEST_REF`
(`.github/workflows/load-test.yml`) against it, on the suite's local stack:

- on pull requests that change the workflow, for example to pin a newer suite:
  all scenarios with `smoke`
- every Monday: all scenarios with `smoke`
- every Wednesday: `mixed` with `load` on 20 000 pre-seeded sessions
- manually, with a scenario, profile and number of seeded sessions of your choice,
  and optionally another branch, tag or commit of the suite (`suite_ref`)

The results are uploaded as the `k6-results-<run id>` artifact, together with
the logs of the stack in `compose.log`.

To run all scenarios with `smoke` locally against a backend you built, install
k6 and clone the suite next to this repository, at the tag named next to
`LOAD_TEST_REF`. Nothing may listen on port 3000: the runner uses a backend that
already answers there instead of starting yours. The reports are written to
`../load-test/results`.

```bash
git clone --branch <tag> https://github.com/EUDIPLO/load-test ../load-test
docker build --target eudiplo --tag eudiplo:local .
EUDIPLO_IMAGE=eudiplo:local ../load-test/run-all.sh
```

The workflow does not start `deployment/docker-compose`, and the suite's stack
stores files locally, not in S3.
