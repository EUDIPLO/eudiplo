---
title: Monitoring
---

# Monitoring

Collect EUDIPLO's metrics, traces and logs with OpenTelemetry and view them in
Grafana. The backend pushes all three signals over OTLP/HTTP to a collector; it
has no `/metrics` endpoint to scrape. The `monitor/` folder of the repository
contains a ready-made stack.

```mermaid
flowchart LR
    Backend["EUDIPLO backend"] -- "OTLP/HTTP :4318" --> Collector["OTel Collector"]
    Collector --> Prometheus["Prometheus (metrics)"]
    Collector --> Tempo["Tempo (traces)"]
    Collector --> Loki["Loki (logs)"]
    Prometheus --> Grafana
    Tempo --> Grafana
    Loki --> Grafana
    Prometheus -- alerts --> Alertmanager
    Grafana -- alerts --> Alertmanager
    cAdvisor["cAdvisor (optional)"] -. "profile containers" .-> Prometheus
```

## Configure the backend

```env
OTEL_EXPORTER_OTLP_ENDPOINT=http://otel-collector:4318   # default http://localhost:4318
OTEL_SERVICE_NAME=eudiplo-backend                        # default
```

The exporter speaks OTLP over HTTP (protobuf) only; point it at the collector's
port 4318, not the gRPC port 4317. Metrics are pushed every 30 seconds. Set
`OTEL_SDK_DISABLED=true` to turn off all export, for example when no collector
runs. While it runs, the backend does not log failed exports unless you set
`OTEL_LOG_LEVEL`, for example to `error`. It is a variable of the OpenTelemetry
SDK for the SDK's own messages, which go to the console and do not follow
`LOG_FORMAT`, and is unrelated to `LOG_OTEL_LEVEL` below.

The container image logs only warnings and errors by default. To find the steps
of a flow in Loki as well, set `LOG_OTEL_LEVEL=info` and
`LOG_ENABLE_SESSION_LOGGER=true`; the console keeps the level of `LOG_LEVEL`
([Logging](logging.md#log-level-and-destinations)).

import ConfigTable from "@site/src/components/ConfigTable";

<ConfigTable group="observability" />

With `GRAFANA_URL`, the web client links sessions to their traces and logs in
Grafana; the datasource UIDs must match your Grafana setup.

## Run the bundled stack

Grafana needs an admin password before the stack starts; Compose reads it from
`monitor/.env`:

```bash
cd monitor
cp .env.example .env   # then set GRAFANA_ADMIN_PASSWORD in .env
docker compose up -d
```

| Service          | Image                                   | Port                                     |
| ---------------- | --------------------------------------- | ---------------------------------------- |
| `otel-collector` | `otel/opentelemetry-collector-contrib`  | 4318 (OTLP/HTTP), 4317 (gRPC), 8889 (Prometheus exporter) |
| `prometheus`     | `prom/prometheus`                       | 9090                                     |
| `tempo`          | `grafana/tempo`                         | 3200                                     |
| `loki`           | `grafana/loki`                          | 3100                                     |
| `alertmanager`   | `prom/alertmanager`                     | 9093                                     |
| `grafana`        | `grafana/grafana`                       | 3001 (user `GRAFANA_ADMIN_USER`, default `admin`, password `GRAFANA_ADMIN_PASSWORD`) |
| `cadvisor`       | `ghcr.io/google/cadvisor`               | none; only with the profile `containers` ([Container metrics](#container-metrics)) |

All ports are published on `127.0.0.1` only, so they are reachable from the
machine the stack runs on. `.env.example` lists the variables that change this
and the image versions are pinned in `docker-compose.yml`. Grafana applies the
admin password only when it creates its database, on the first start with an
empty `grafana_data` volume; change it later with
`docker compose exec grafana grafana cli admin reset-admin-password '<new>'`.

Every container has a memory limit, so a service of the stack cannot take the
memory of the host and of a backend on it. Prometheus keeps 200 hours of data
or 10 GB, whichever is reached first, Loki keeps logs for 31 days and Tempo
keeps traces for 14 days. The variables in `.env.example` change these values.

### Container metrics

The backend reports its own process, but not the container around it: how
close the container is to its memory limit, and whether the kernel killed and
restarted it. With the profile `containers`, the stack also runs
[cAdvisor](https://github.com/google/cadvisor), which reads memory, memory
limit, CPU and start time of every container on the Docker host:

```bash
docker compose --profile containers up -d
```

Compose creates, updates and pulls a service of a profile only when the
profile is active, also on `docker compose up -d` after an upgrade. To keep it
active, set `COMPOSE_PROFILES=containers` in `monitor/.env` instead of passing
`--profile`.

**Checkpoint:** `http://localhost:9090/targets` shows the `cadvisor` target as
up.

The **Containers** row of the **EUDIPLO Overview** dashboard and the alerts
`ContainerMemoryNearLimit` and `ContainerRestarting` use these metrics; without
the profile they stay empty and never fire.

- cAdvisor reads the Docker and containerd APIs through
  `/var/run/docker.sock` and `/run/containerd/containerd.sock`, which give
  control of the whole Docker host: mounting a socket read-only does not
  restrict its API. Start the profile only where you accept that, on the host
  that runs EUDIPLO.
- cAdvisor's own API has no authentication and lists all containers with
  their labels, so it runs on a separate internal network (`cadvisor`) that
  only Prometheus joins, not on `monitoring`. Prometheus keeps the name and
  the Compose project and service of each container on the host, and anything
  that reaches Prometheus can read them.
- It reports the containers of the Docker host the stack runs on. Run the
  stack, or a second cAdvisor, on that host. It needs Docker Engine with
  containerd at `/run/containerd/containerd.sock` (Docker Desktop, and Docker
  Engine on Linux by default); it was not tested with Podman.
- In Kubernetes, do not run it: the kubelet exports container metrics of the
  same names (`container_memory_working_set_bytes`,
  `container_spec_memory_limit_bytes`) on its own endpoint. They carry the
  labels `container`, `pod` and `namespace` instead of the Docker `name` that
  the bundled alerts and the **Containers** row select by, so these do not
  apply as shipped: scrape the kubelet and adapt the label filter.
- A container killed for memory shows as a restart. cAdvisor cannot count the
  kill itself; `docker inspect -f '{{.State.OOMKilled}}' <container>` shows
  whether the last stop was one.

The services except cAdvisor share the Compose network `monitoring`, which Docker names
`monitor_monitoring` when started from the `monitor` folder. Inside a container,
`localhost` is the container itself, so a containerized backend must share a
network with the collector.

**Compose without the CLI:** attach the backend to the monitoring network with an
override file. Compose reads `docker-compose.override.yml` automatically when you
run `docker compose` without `-f`:

```yaml title="docker-compose.override.yml (next to your EUDIPLO Compose file)"
services:
    eudiplo:
        environment:
            OTEL_EXPORTER_OTLP_ENDPOINT: http://otel-collector:4318
        networks:
            - default
            - monitoring

networks:
    monitoring:
        name: monitor_monitoring
        external: true
```

**CLI-managed instances:** the CLI passes its Compose files with `-f`, so
Compose ignores an override file in the project directory, and
`eudiplo init --force` rewrites `eudiplo.compose.yaml`. Attach the collector to
the instance's network instead, with an override file in the `monitor` folder:

```yaml title="monitor/docker-compose.override.yml"
services:
    otel-collector:
        networks:
            - monitoring
            - eudiplo

networks:
    eudiplo:
        name: eudiplo_eudiplo-network # <project>_eudiplo-network, see docker network ls
        external: true
```

Then, in the instance's project directory, set the endpoint and apply it:

```bash
echo 'OTEL_EXPORTER_OTLP_ENDPOINT=http://otel-collector:4318' >> .eudiplo.env
eudiplo up   # recreates the backend with the new variable
```

Start the instance before the monitoring stack, because the network must
exist. While the collector is attached, `eudiplo down` keeps the network and
reports it as still in use. A collector elsewhere works the same way: set
`OTEL_EXPORTER_OTLP_ENDPOINT` in `.eudiplo.env` to an address the container can
reach.

A backend running directly on the host reaches the collector at the default
`http://localhost:4318`. Running the backend from source with `pnpm dev` is
described in [Development setup](../contributing/development-setup.md).

Grafana is provisioned from `monitor/grafana/provisioning/`: the datasources
Prometheus (`prometheus`), Tempo (`tempo`) and Loki (`loki`) with trace-to-log
and log-to-trace links, Alertmanager (`alertmanager`), the alert rule below and
a contact point that forwards Grafana's alerts to Alertmanager, and the
**EUDIPLO Overview** dashboard from `monitor/grafana/dashboards/`.

**Checkpoint:** `http://localhost:9090/targets` shows the `otel-collector`
target as up, and with `LOG_OTEL_LEVEL=info` Grafana's **Explore > Loki** returns
the logs of the backend's start for `{service_name="eudiplo-backend"}`.

## Run the stack on a server

The stack has no repository of its own: its dashboards and alert rules query
the metric names of the backend, so they are versioned with it. Clone only the
`monitor` folder, at the tag of the EUDIPLO release you run (replace `vX.Y.Z`).
Tags up to `v10.1.0` have the earlier stack without `.env.example`; with such a
release, take the `monitor` folder of a later tag, since the stack reads only
the backend's metric names:

```bash
git clone --filter=blob:none --sparse --branch vX.Y.Z https://github.com/EUDIPLO/eudiplo.git eudiplo-monitor
cd eudiplo-monitor
git sparse-checkout set monitor
cd monitor
cp .env.example .env   # set GRAFANA_ADMIN_PASSWORD and GRAFANA_ROOT_URL
docker compose up -d
```

To upgrade, `git fetch --tags` and `git checkout` the new release's tag, then
`docker compose up -d`. Keep settings of the server in `.env` and
`docker-compose.override.yml` in the `monitor` folder: git ignores `.env`, and
neither file is part of the repository, so a checkout does not touch them.
Scrape jobs and collector pipelines of your own go into files of their own as
well, see [Add scrape jobs and collector pipelines](#add-scrape-jobs-and-collector-pipelines).

The defaults keep every port on the loopback interface. Reach them as follows:

- **Grafana:** put a reverse proxy with TLS on the same host in front of
  `127.0.0.1:3001`, set `GRAFANA_ROOT_URL` to its public URL and
  `GRAFANA_COOKIE_SECURE=true`, or use an SSH
  tunnel (`ssh -L 3001:127.0.0.1:3001 <server>`). Setting
  `GRAFANA_BIND_ADDRESS=0.0.0.0` publishes Grafana without TLS.
- **OTLP from the backend:** a backend on the same host reaches the collector
  over a shared Docker network, as described above, or at
  `http://localhost:4318` when it runs directly on the host. The OTLP receiver
  has no authentication: anyone who reaches it can write metrics, traces and
  logs. Open it to backends on other hosts with `OTLP_BIND_ADDRESS` only on a
  private network, or put a proxy with authentication in front of it.
- **Alertmanager notifications:** set `ALERTMANAGER_EXTERNAL_URL` to the URL
  under which you reach Alertmanager, for example through the SSH tunnel or a
  reverse proxy; the links in notifications point there (default
  `http://localhost:9093`).
- **Prometheus, Alertmanager, Tempo, Loki and the collector's Prometheus
  exporter (8889):**
  they have no authentication and Grafana reaches them over the Compose
  network. Leave `MONITOR_BIND_ADDRESS` at
  `127.0.0.1`.

Docker's published ports bypass host firewalls such as `ufw`, so a binding to
`0.0.0.0` is reachable from the internet even when the firewall blocks the port.
On Linux, Docker Engine before 28.0 also forwards packets that hosts on the same
network send to a container's address, past a `127.0.0.1` binding; use Docker
Engine 28.0 or later on a server.

### Add scrape jobs and collector pipelines

To monitor more than the EUDIPLO backend, for example the host with
node-exporter or a second application that sends OTLP, add files of your own
instead of editing `prometheus/prometheus.yml` or
`otel-collector/otel-collector-config.yml`. A checkout of a new release
replaces those two files, and your additions stay as they are. Tags up to
`v11.2.0` do not read the two settings below; with such a release, take the
`monitor` folder of a later tag.

Keep both in a folder outside the checkout, as the examples do, above all when
they hold credentials such as a scrape password or a vendor token: the default
`monitor/otel-collector/extra-config.yml` is a file of the repository.

**Prometheus scrape jobs.** Prometheus loads every `*.yml` file of one folder as
additional scrape jobs. Set the folder in `monitor/.env`:

```env title="monitor/.env"
PROMETHEUS_SCRAPE_CONFIG_DIR=/etc/eudiplo-monitor/scrape.d
```

Use an absolute path, here and for the collector file below: Compose reads a
value without a leading `/` or `./` as the name of a volume. Each file has a
top-level `scrape_configs` list, as in `prometheus.yml`:

```yaml title="/etc/eudiplo-monitor/scrape.d/node.yml"
scrape_configs:
    - job_name: 'node'
      static_configs:
          - targets: ['node-exporter:9100']
```

Prometheus must reach the target over a Docker network that both are on. The
example expects a container named `node-exporter`, which is not part of the
stack. The stack's network `monitoring` is called `monitor_monitoring` for
containers outside its Compose project. Every container on it, a backend that
joined it included, can read an exporter on it and query all series in Prometheus
without authentication. For an exporter that shows more than the backend
should see, such as host metrics, add a network that only Prometheus and the
exporter join, as the stack does for cAdvisor:

```yaml title="monitor/docker-compose.override.yml"
services:
    prometheus:
        networks:
            - exporters

networks:
    exporters:
        internal: true
```

The exporter's container then joins the network `monitor_exporters`. Job names
must differ from the bundled ones
(`otel-collector`, `cadvisor`) and from each other. Prometheus does not start
with a duplicate job name or an invalid file, so check the result first. Then
recreate the container, which applies a changed `.env` and changed files
(neither service reloads its files on its own):

```bash
docker compose run --rm --no-deps --entrypoint promtool prometheus check config /etc/prometheus/prometheus.yml
docker compose up -d --force-recreate prometheus
```

`http://localhost:9090/targets` then lists the new job. A folder path that does
not exist, or a file that does not end in `.yml`, loads nothing and reports no
error: Compose creates the missing folder empty.

Without `PROMETHEUS_SCRAPE_CONFIG_DIR`, the folder is
`monitor/prometheus/scrape.d`, which has no scrape files in the repository.

**Collector receivers, exporters and pipelines.** The collector reads a second
configuration file and merges it over the bundled one. Set the file in
`monitor/.env`:

```env title="monitor/.env"
OTEL_COLLECTOR_EXTRA_CONFIG=/etc/eudiplo-monitor/otel-collector-extra.yml
```

This example adds a second OTLP receiver on its own port, with a pipeline that
sends its traces to Tempo:

```yaml title="/etc/eudiplo-monitor/otel-collector-extra.yml"
receivers:
    otlp/extra:
        protocols:
            http:
                endpoint: 0.0.0.0:4319

service:
    pipelines:
        traces/extra:
            receivers: [otlp/extra]
            processors: [memory_limiter, batch]
            exporters: [otlp_grpc/tempo]
```

The merge works by key: a component or pipeline with a new name is added, one
with a bundled name is changed. A list is replaced as a whole, not extended.
`receivers: [otlp/extra]` in the bundled pipeline `traces` would therefore
remove `otlp` from it and cut off the backend, so add a pipeline with a name of
its own (`traces/extra`), which can reuse the bundled processors and exporters.
Keep `memory_limiter` as the first processor of every pipeline.

A receiver on a new port is reachable from other containers on the `monitoring`
network. To reach it from outside, publish the port with an explicit address,
on the loopback interface for a reverse proxy on the same host:

```yaml title="monitor/docker-compose.override.yml"
services:
    otel-collector:
        ports:
            - '127.0.0.1:4319:4319'
```

Like the bundled OTLP receiver, the new one has no authentication unless you
configure one: anyone who reaches it can write traces, logs and metrics.
A port published without an address is open on every interface, past host
firewalls such as `ufw`. Open it only on a private network, or put a proxy
with authentication in front of it.

Check the merged configuration before you recreate the collector. Compose
creates an empty folder for a path in `OTEL_COLLECTOR_EXTRA_CONFIG` that does
not exist, and the collector then does not start:

```bash
docker compose run --rm --no-deps otel-collector validate --config=/etc/otelcol-contrib/config.yaml --config=/etc/otelcol-contrib/extra-config.yaml
docker compose up -d --force-recreate otel-collector
```

Without `OTEL_COLLECTOR_EXTRA_CONFIG`, the file is
`monitor/otel-collector/extra-config.yml`, which is empty in the repository.

## Metrics

| Metric                                         | Type      | Labels                                                    | Meaning                                                    |
| ---------------------------------------------- | --------- | --------------------------------------------------------- | ---------------------------------------------------------- |
| `http_server_request_duration_seconds`         | histogram | `http_route`, `http_request_method`, `http_response_status_code` | Duration of handled HTTP requests                   |
| `sessions`                                     | gauge     | `tenant_id`, `session_type` (`issuance`, `verification`), `status` (`active`, `fetched`, `completed`, `expired`, `failed`, `cancelled`) | Current number of sessions in the database |
| `tenant_total`                                 | gauge     | -                                                         | Number of tenants                                          |
| `eudiplo_sessions_created_total`               | counter   | `tenant_id`, `session_type`, `config_id`                  | Sessions created (credential offers and presentation requests) |
| `eudiplo_sessions_finished_total`              | counter   | `tenant_id`, `session_type`, `config_id`, `status` (`completed`, `failed`, `expired`, `cancelled`), `failure_code` | Sessions that reached a final status |
| `eudiplo_session_phase_duration_seconds`       | histogram | `tenant_id`, `session_type`, `config_id`, `phase` (`created_to_fetched`, `created_to_finished`), `status` | Time from creating a session until the wallet fetched it, and until its final status |
| `eudiplo_credentials_issued_total`             | counter   | `tenant_id`, `credential_configuration_id`, `format`      | Credentials signed for a wallet, one per credential of a batch, also for deferred issuance. Counted when the `credential.signed` event is stored in the [event register](../reference/event-register.md) |
| `eudiplo_wallet_attestation_checks_total`      | counter   | `tenant_id`, `result` (`accepted`, `refused`), `failed_check` (`missing`, `signature`, `provider`, `status`; empty when accepted) | Wallet attestation checks at the PAR and token endpoints |
| `eudiplo_tx_code_lockouts_total`               | counter   | `tenant_id`                                               | Wrong transaction codes that used the last attempt of a credential offer and locked it; approximate when requests for one offer run in parallel |
| `eudiplo_webhook_deliveries_total`             | counter   | `tenant_id`, `event_type`, `result` (`delivered`, `retrying`, `failed`) | Deliveries of [webhook events](#webhook-deliveries) |
| `federation_trust_cache_hits_total`, `_misses_total`, `_stale_total` | counter | `entity`                          | OpenID Federation trust cache                              |
| `federation_trust_fetches_total`               | counter   | `entity`                                                  | OpenID Federation trust chain resolutions                  |
| `oid4vci_as_metadata_cache_hits_total`, `_misses_total`, `_stale_total` | counter | -                              | Cache of external authorization server metadata            |
| `oid4vci_as_metadata_fetches_total`            | counter   | -                                                         | Outbound authorization server metadata fetches             |
| `chained_as_discovery_cache_hits_total`, `_misses_total`, `_stale_total` | counter | -                             | Cache of the chained authorization server's upstream discovery |
| `chained_as_discovery_fetches_total`           | counter   | -                                                         | Outbound upstream discovery fetches                        |

The backend also exports host metrics, metrics of its own process and of the
Node.js runtime, and the automatic Node.js instrumentation traces. Each backend
process reports its own series, labelled with `host_name` and `process_pid`.
The bundled collector turns only the resource attributes `service.name`,
`service.version`, `host.name` and `process.pid` into labels of every series;
all resource attributes are on the `target_info` series:

| Metric                                  | Type      | Meaning                                                              |
| --------------------------------------- | --------- | -------------------------------------------------------------------- |
| `process_cpu_time_seconds_total`        | counter   | CPU time of the process, per `process_cpu_state`; its rate is the number of cores in use |
| `process_memory_usage`                  | gauge     | Resident memory of the process in bytes                              |
| `v8js_memory_heap_used_bytes`           | gauge     | JavaScript heap in use, per `v8js_heap_space_name`                   |
| `eudiplo_heap_size_limit_bytes`         | gauge     | Most the JavaScript heap may grow to (`--max-old-space-size`, or the default V8 derives from the available memory) |
| `v8js_gc_duration_seconds`              | histogram | Garbage collection pauses, per `v8js_gc_type`                        |
| `nodejs_eventloop_utilization_ratio`    | gauge     | Share of time the event loop was busy                                |
| `nodejs_eventloop_delay_p99_seconds`    | gauge     | 99th percentile event loop delay                                     |
| `system_memory_utilization`, `system_cpu_utilization` | gauge | Memory and CPU use of the host (in a container: the Docker host or Kubernetes node) |

The **Runtime** row of the **EUDIPLO Overview** dashboard shows CPU, resident
memory, heap, event loop and garbage collection per process. To spot a memory
leak, watch the heap's 30-minute minimum: the heap rises and falls with every
garbage collection, but its minimum keeps rising only when objects are retained.
A process whose heap reaches `eudiplo_heap_size_limit_bytes` crashes with
"JavaScript heap out of memory".

`config_id` is the presentation config of a verification session, the credential
configuration of an offer, or `multiple` for an offer of several. `failure_code`
is the session's machine-readable failure code. A wallet error code that OAuth
2.0 and OpenID4VP do not define counts as `wallet_other`; codes that are not a
short token, and codes beyond the first 50 distinct ones per process, count as
`other`. Each replica counts the sessions it handled, so sum these counters.
The **Session outcomes** row of the **EUDIPLO Overview** dashboard shows the
success rate per configuration, failures by code, created and finished sessions
and the phase durations.

Presentations have no counter of their own: every presentation is a session of
type `verification`, so `eudiplo_sessions_finished_total` counts them by
presentation config, status and failure code:

```text
sum by (config_id, status, failure_code) (increase(eudiplo_sessions_finished_total{session_type="verification"}[1d]))
```

`failed_check` of `eudiplo_wallet_attestation_checks_total` is the check that
refused the wallet:

- `missing`: an attestation is required, but none was sent.
- `signature`: the attestation or its proof of possession is not valid.
- `provider`: its certificate chain does not lead to a provider in the trust
  lists, or no list is configured or could be loaded.
- `status`: the [status check](../trust/attestation.md#2-require-wallet-attestation)
  refused it in the configured mode. In `best_effort`, the default, a status
  list that cannot be fetched is tolerated and counts as `accepted`.

A replayed proof of possession is refused after these checks and counts as
`accepted`.

### Webhook deliveries

`result` of `eudiplo_webhook_deliveries_total` is `delivered` (the receiver
answered with 2xx), `retrying` (the attempt failed and EUDIPLO sends the event
again) or `failed` (EUDIPLO gave up the event, after `WEBHOOK_RETRY_WINDOW` or
because its webhook endpoint was deleted). After the retry window, a stored
webhook endpoint is paused until you resume it; the webhook of a single
presentation request is not ([Delivery](../reference/webhooks.md#delivery)).
The **Credentials and webhooks** row of the **EUDIPLO Overview** dashboard
shows these counters.

### Session counts

Since 9.0, `sessions` is read from the database (at most every 30 seconds), so
every replica reports the same values. Deduplicate with `max` before summing:

```text
sum by (tenant_id) (max by (tenant_id, session_type, status) (sessions{status="active"}))
```

## Heap size and heap snapshots

Node.js sizes the JavaScript heap from the container's memory limit: about
half of it, and not less than about 260 MiB. A limit of 512 MiB gives a heap of
about 268 MiB, 1 GiB about 536 MiB; the rest is for memory outside the heap
(buffers, native modules, compiled code). Without a memory limit, Node.js sizes
the heap from the memory of the host. Below 512 MiB the heap may grow past the
container's limit, and the kernel kills the backend before Node.js can report
"JavaScript heap out of memory", so give the backend container at least
512 MiB. To change the share, set `NODE_OPTIONS=--max-old-space-size-percentage=<percent>`
(or `--max-old-space-size=<MiB>`) and leave room for the memory outside the
heap.

The image starts the backend with `--heapsnapshot-signal=SIGUSR2
--diagnostic-dir=/tmp`: on the signal `SIGUSR2`, the backend writes a snapshot
of its heap to `/tmp` in the container. Open it in the **Memory** tab of the
Chrome DevTools to see which objects keep memory; compare two snapshots taken
some time apart while the heap grows. With Compose or Docker:

```bash
docker kill --signal=USR2 <container>
docker exec <container> ls /tmp                  # Heap.<date>.<time>.1.0.001.heapsnapshot
docker cp <container>:/tmp/<file>.heapsnapshot .
docker exec <container> rm /tmp/<file>.heapsnapshot
```

In Kubernetes, send the signal with `kubectl exec <pod> -- sh -c 'kill -USR2 1'`
and copy the file with `kubectl cp`; it counts against the pod's
`ephemeral-storage`. With a read-only root file system, mount a writable
volume (an `emptyDir`) at `/tmp`. Setting `NODE_OPTIONS` adds to these flags; a command that
starts `node dist/main.js` without them, instead of the image's command, drops
them.

- Writing a snapshot stops the backend for a few seconds and takes about as
  much memory again as the heap: close to the limit, it can get the container
  killed. While it writes, the backend answers no health checks; with a large
  heap, Kubernetes may restart the pod when its liveness probe fails.
- A snapshot holds everything in the backend's memory, including keys,
  secrets and tokens. Treat it as a secret, delete it from the container and
  your machine when you are done, and never attach it to an issue.

## Traces

Every session status change adds a span event (`session.created`,
`session.fetched`, `session.completed`, `session.failed`, `session.expired`,
`session.cancelled`) with these attributes to the span that made the change and
to its HTTP request span. The span that made the change also gets them as
attributes, unless it is the request span itself: a request keeps the
`session.id` of the first session it handled. Expiry by the cleanup job runs
outside a request and only counts in the metrics.

| Attribute                | Value                                              |
| ------------------------ | -------------------------------------------------- |
| `session.id`             | Session id                                         |
| `session.tenantId`       | Tenant id                                          |
| `eudiplo.session.type`   | `issuance` or `verification`                       |
| `eudiplo.config.id`      | Same as the metric label `config_id`               |
| `eudiplo.session.status` | Status after the change                            |
| `eudiplo.failure.code`   | Failure code of a failed session                   |

Besides the automatic HTTP and database spans, the backend adds spans for the
steps of a flow, for example `oid4vci.createOffer`,
`oid4vci.exchangeAccessToken` (the token endpoint of the built-in authorization
server), `oid4vci.getCredential`, `oid4vp.getAuthorizationRequest`,
`oid4vp.getResponse`, `iso18013.createOffer`, `iso18013.processResponse` and
`walletAttestation.verify`. A step that ends with an error marks its span as an
error with the message.

A failed session marks the span that handled the failure as an error, also when
the wallet sent the error; the HTTP request span keeps the status of its
response code. Find the traces of a session in Tempo with
`{ span.session.id = "<id>" }`, and failures of one code with
`{ event.eudiplo.failure.code = "<code>" }`: the event carries the code in every
flow, also where no span below the request span made the change
(cancellation). Telemetry never carries claims, credentials, nonces, codes or
tokens.

## Alerts

`monitor/prometheus/rules/eudiplo.yml`:

| Alert              | Fires when                                                         | Severity |
| ------------------ | ------------------------------------------------------------------ | -------- |
| `HighErrorRate`    | More than 0.1 responses per second with status 5xx, for 2 minutes  | warning  |
| `ServiceDown`      | The collector's scrape target is down for 1 minute                 | critical |
| `HighResponseTime` | 95th percentile of request duration above 2 s, for 5 minutes       | warning  |
| `HighMemoryUsage`  | Memory use of the host the backend runs on (a container's Docker host or Kubernetes node) above 80 % for 5 minutes, from the backend's host metric `system_memory_utilization` | warning |
| `HighProcessCpu`   | A backend process uses more than 0.9 CPU cores, for 10 minutes. JavaScript runs on one thread, so the process is CPU-bound | warning |
| `HeapGrowing`      | The 30-minute minimum of a process's heap grows by more than 10 MiB per hour over 6 hours, for 1 hour (possible memory leak) | warning |
| `ProcessMemoryGrowing` | Resident memory of a process grows by more than 20 MiB per hour over 6 hours, for 1 hour (possible leak, also outside the JavaScript heap) | warning |
| `HeapNearLimit`    | A process's heap uses more than 85 % of `eudiplo_heap_size_limit_bytes`, for 10 minutes (about to run out of memory). Needs a backend that exports this metric; with an earlier release it never fires | warning |
| `BackendRestarting` | A backend with the same `host_name` started more than twice in the last hour, for example after out-of-memory kills. In a container, `host_name` is the container or pod hostname: restarts of the same container count, a deploy that creates new containers does not. Restarts also reset the trends of `HeapGrowing` and `ProcessMemoryGrowing` | warning |
| `BackendDown`      | No backend has sent runtime metrics to the collector for about 4 minutes. With several replicas, only when all are gone | critical |
| `EventLoopBlocked` | 99th percentile event loop delay above 0.5 s, for 5 minutes        | warning  |
| `WebhookDeliveryFailing` | More than half of a tenant's webhook delivery attempts in the last hour failed, and more than 3 of them, for 5 minutes. A single waiting event is retried ever more rarely, so its alert can resolve while the receiver is still down | warning |
| `WebhookEventGivenUp` | EUDIPLO gave up a webhook event in the last hour. If the retry window of a stored webhook endpoint's event ended, the endpoint is paused; the webhook of a single presentation request is not ([Webhook deliveries](#webhook-deliveries)) | warning |
| `ContainerMemoryNearLimit` | A container uses more than 90 % of its memory limit, for 10 minutes; the kernel kills it at the limit. Containers without a limit are skipped. Needs cAdvisor ([Container metrics](#container-metrics)) | warning |
| `ContainerRestarting` | A container restarted more than twice in the last hour, for example after being killed for memory. Recreating a container (a deploy) does not count. Needs cAdvisor | warning |

The file also defines the recording rule `tenant:active_sessions`.

Grafana evaluates **High Session Error Rate**
(`monitor/grafana/provisioning/alerting/session-alerts.yml`) every 5 minutes: it
fires when more than 10 % of the sessions a tenant completed or failed in the
last hour failed, for 2 minutes. Without finished sessions, for example after a
restart, it reports OK.

Prometheus and Grafana both send their alerts to the stack's Alertmanager,
which shows them at `http://localhost:9093` and under **Alerting** in Grafana.
While a critical alert fires, Alertmanager holds back the warnings of the same
service. The bundled `monitor/alertmanager/alertmanager.yml` has a receiver
without integration, so **alerts reach nobody until you add one**: email,
Slack, a webhook or any other
[Alertmanager receiver](https://prometheus.io/docs/alerting/latest/configuration/#receiver).
Keep your configuration outside the repository and point `ALERTMANAGER_CONFIG`
in `monitor/.env` at it, so that checking out a new release does not overwrite
it. Keep secrets such as an SMTP password or a Slack webhook URL in files that
the receiver reads (`auth_password_file`, `api_url_file`), and mount them:

```yaml title="monitor/docker-compose.override.yml"
services:
    alertmanager:
        volumes:
            - /etc/eudiplo-monitor/smtp_password:/etc/alertmanager/smtp_password:ro
```

## Before production

- Serve Grafana through a reverse proxy with TLS and keep the other services on
  the loopback interface ([Run the stack on a server](#run-the-stack-on-a-server)).
- Add a receiver to Alertmanager, see [Alerts](#alerts).
- The stack stores data in local volumes. Set the retention and memory limits
  in `monitor/.env` to fit your volume, and consider object storage for Tempo
  and Loki.
