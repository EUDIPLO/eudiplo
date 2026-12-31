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

Runs of the image, and runs with `--external`, are not compared with a latency
baseline by default. To compare a deployment with its own earlier runs, record a
baseline from one of them first, then set `BASELINE_COMPARE=true`; see
[Results](https://github.com/EUDIPLO/load-test#results).

To see the backend side of a run, start the [monitoring stack](monitoring.md)
and set `PROMETHEUS_RW_URL` to its remote-write endpoint. Inside the container
`localhost` is the container itself: on Linux add `--network host` and
`-e PROMETHEUS_RW_URL=http://localhost:9090/api/v1/write` to `docker run`.

## Without a deployment

With a checkout of the suite, `./run-all.sh` starts a local stack, a published
backend image and PostgreSQL with fixed CPU and memory limits, and runs against
it. `EUDIPLO_IMAGE` selects the backend version. See
[Run against the local stack](https://github.com/EUDIPLO/load-test#run-against-the-local-stack).

## Reference figures

These figures come from the scheduled `smoke`
[run of 21 December 2026](https://github.com/EUDIPLO/eudiplo/actions/runs/50711792171)
against a backend built from `main` between versions 11.2.0 and 11.3.0, with
version 1.0.1 of the load-test suite. It ran on a GitHub-hosted `ubuntu-latest`
runner, with the backend limited to 2 CPUs and 2 GiB of memory and PostgreSQL to
1 CPU and 1 GiB. k6 ran on the same machine.

| Scenario              | Stage               | Median (ms) | p95 (ms) |
| --------------------- | ------------------- | ----------: | -------: |
| `api-auth`            | `token`             |        63.3 |     66.7 |
| `pre-auth-issuance`   | `credential`        |        51.8 |    110.8 |
| `pre-auth-issuance`   | `nonce`             |         3.5 |      7.5 |
| `pre-auth-issuance`   | `offer`             |        16.4 |     21.7 |
| `pre-auth-issuance`   | `resolve_offer`     |         4.1 |      6.0 |
| `pre-auth-issuance`   | `revoke`            |        19.5 |     26.2 |
| `pre-auth-issuance`   | `token_exchange`    |        13.9 |     22.0 |
| `oid4vp-presentation` | `vp_offer`          |        17.9 |     22.4 |
| `oid4vp-presentation` | `vp_request_object` |         3.7 |      6.4 |
| `oid4vp-presentation` | `vp_response`       |        22.7 |     41.8 |
| `status-list`         | `aggregation`       |         2.9 |      4.4 |
| `status-list`         | `status_list`       |         2.1 |      3.5 |
| `mixed`               | `aggregation`       |         2.8 |      7.2 |
| `mixed`               | `credential`        |        52.8 |     62.7 |
| `mixed`               | `offer`             |        25.3 |     32.6 |
| `mixed`               | `revoke`            |        42.3 |     42.3 |
| `mixed`               | `status_list`       |         1.9 |      5.2 |
| `mixed`               | `token_exchange`    |        23.5 |     31.8 |
| `mixed`               | `token`             |        69.4 |     74.5 |
| `mixed`               | `vp_offer`          |        29.6 |     33.9 |
| `mixed`               | `vp_request_object` |         4.1 |      6.1 |
| `mixed`               | `vp_response`       |        32.6 |     44.5 |

They are a reference point, not a sizing guarantee: `smoke` sends 10 % of each
scenario's rate for one minute, and hosted runners differ from run to run. The
`mixed` run contained a single revocation, so its `revoke` figure is one request.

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
the logs of the stack in `compose.log`. For `smoke`, the job summary also
compares the p95 of every stage that has a recorded baseline with the suite's
[`baseline.json`](https://github.com/EUDIPLO/load-test/blob/main/baseline.json).
A regression listed there does not fail the workflow, and hosted runners differ
from run to run, so check whether it persists over several runs.

To run all scenarios with `smoke` locally against a backend you built, install
k6 and clone the suite next to this repository, at the tag named next to
`LOAD_TEST_REF`. Nothing may listen on port 3000: the runner uses a backend that
already answers there instead of starting yours. The reports are written to
`../load-test/results`. This run is compared with the baseline from a
GitHub-hosted runner, so a slower machine can show regressions.

```bash
git clone --branch <tag> https://github.com/EUDIPLO/load-test ../load-test
docker build --target eudiplo --tag eudiplo:local .
EUDIPLO_IMAGE=eudiplo:local ../load-test/run-all.sh
```

The workflow does not start `deployment/docker-compose`, and the suite's stack
stores files locally, not in S3.
