# EUDIPLO Monitoring Stack

This folder contains a complete observability setup for EUDIPLO using
OpenTelemetry, Prometheus, Tempo, Loki, and Grafana.

> **Note**: For comprehensive documentation, see the
> [Monitoring Guide](https://docs.eudiplo.com/operate/monitoring).

## Architecture

```mermaid
flowchart LR
    Backend["Backend<br/>(OTLP)"] --> Collector["OTel Collector"]
    Collector --> Prometheus["Prometheus<br/>(metrics)"]
    Collector --> Tempo["Tempo<br/>(traces)"]
    Collector --> Loki["Loki<br/>(logs)"]
    Prometheus --> Grafana
    Prometheus -- alerts --> Alertmanager
    Grafana -- alerts --> Alertmanager
    Tempo --> Grafana
    Loki --> Grafana
```

All telemetry signals (metrics, traces, logs) are exported from the backend via
OTLP to an **OpenTelemetry Collector**, which routes them to the appropriate
backends. Grafana provides unified visualization with cross-signal correlation
(e.g., jump from a trace to related logs, or from metrics to traces).

## Quick Start

From this `monitor` directory, set the Grafana admin password and start the
stack:

```bash
cp .env.example .env   # then set GRAFANA_ADMIN_PASSWORD in .env
docker compose up -d
```

All ports are published on `127.0.0.1` only and the image versions are pinned.
`.env.example` lists the variables that change the published interfaces. To run
the stack on a server, see
[Run the stack on a server](https://docs.eudiplo.com/operate/monitoring#run-the-stack-on-a-server).

This will start:

- **OpenTelemetry Collector** — receives OTLP on ports 4317 (gRPC) and 4318 (HTTP)
- **Prometheus** on http://localhost:9090 — metrics storage, scraped from the collector
- **Tempo** on http://localhost:3200 — distributed tracing backend
- **Loki** on http://localhost:3100 — log aggregation with OTLP ingestion
- **Alertmanager** on http://localhost:9093 — routes the alerts of Prometheus and Grafana
- **Grafana** on http://localhost:3001 — dashboards and exploration

With `docker compose --profile containers up -d`, or `COMPOSE_PROFILES=containers`
in `.env`, the stack also runs
**cAdvisor** for the memory, memory limit, CPU and restarts of every container
on the Docker host. It reads the Docker and containerd APIs through their
sockets, which give control of the host, so it is opt-in; see
[Container metrics](https://docs.eudiplo.com/operate/monitoring#container-metrics).

## Backend Configuration

The backend exports telemetry via OTLP. Set these environment variables:

```bash
# OTLP endpoint (default: http://localhost:4318)
# Use http://otel-collector:4318 when running inside Docker Compose
OTEL_EXPORTER_OTLP_ENDPOINT=http://localhost:4318

# Disable OTel SDK entirely (useful for local dev without a collector)
OTEL_SDK_DISABLED=true
```

### Running Locally

```bash
# Terminal 1: Start the monitoring stack
cd monitor
docker compose up -d

# Terminal 2: Start EUDIPLO backend (from project root)
pnpm --filter @eudiplo/backend dev
# The backend exports OTLP to localhost:4318 by default
```

### Running in Docker Compose

When the backend runs in a container, set the OTLP endpoint to the collector's
container name and put the backend and the collector on a shared network; the
[Monitoring Guide](https://docs.eudiplo.com/operate/monitoring) shows how for
Compose and for CLI-managed instances:

```bash
OTEL_EXPORTER_OTLP_ENDPOINT=http://otel-collector:4318
```

## Services

### OpenTelemetry Collector

- gRPC endpoint: `localhost:4317`
- HTTP endpoint: `localhost:4318`
- Prometheus metrics exporter: `localhost:8889/metrics`
- Config: `otel-collector/otel-collector-config.yml`

### Prometheus

- URL: http://localhost:9090
- Targets: http://localhost:9090/targets
- Scrapes the OTel Collector's Prometheus exporter on port 8889
- The backend has no `/metrics` endpoint: whether it runs locally or in a
  container, its metrics reach Prometheus only through the collector
- Config: `prometheus/prometheus.yml`
- Alert rules: `prometheus/rules/eudiplo.yml`

### Tempo

- URL: http://localhost:3200
- Receives traces from the collector via OTLP gRPC
- Config: `tempo/tempo.yml`

### Loki

- URL: http://localhost:3100
- Receives logs from the collector via OTLP HTTP
- Supports structured metadata from OpenTelemetry attributes
- Config: `loki/loki.yml`

### Alertmanager

- URL: http://localhost:9093
- Receives the alerts of Prometheus and of Grafana
- Config: `alertmanager/alertmanager.yml`. Its receiver has no integration:
  add one (email, Slack, webhook...), or set `ALERTMANAGER_CONFIG` in `.env` to
  your own file

### Grafana

- URL: http://localhost:3001
- Username: `GRAFANA_ADMIN_USER` (default `admin`) / Password: `GRAFANA_ADMIN_PASSWORD` from `.env`
- Pre-configured datasources: Prometheus, Tempo, Loki
- Cross-signal correlation enabled:
  - **Traces → Logs**: Jump from a span to its correlated log lines in Loki
  - **Traces → Metrics**: Link from traces to related Prometheus metrics
  - **Logs → Traces**: Link a log line to its trace in Tempo by the label `trace_id`

## Metrics and Alerts

The metrics the backend exports (HTTP, sessions, credentials, wallet attestations, webhooks, process, Node.js runtime and
host) and the alert rules in `prometheus/rules/eudiplo.yml` are listed on the
[Monitoring](https://docs.eudiplo.com/operate/monitoring#metrics) page of the
documentation.

## Configuration

### OTel Collector

The collector merges a second file over `otel-collector/otel-collector-config.yml`.
Point `OTEL_COLLECTOR_EXTRA_CONFIG` in `.env` at a file of your own to:

- Add new receivers or exporters (e.g., Jaeger, Zipkin, OTLP to a cloud vendor)
- Modify batching or sampling processors
- Add new pipelines

### Add Scrape Jobs

Put files with a `scrape_configs` list into a folder of your own and set
`PROMETHEUS_SCRAPE_CONFIG_DIR` in `.env`. Both settings are described under
[Add scrape jobs and collector pipelines](https://docs.eudiplo.com/operate/monitoring#add-scrape-jobs-and-collector-pipelines).

### Add Custom Alerts

1. Edit `prometheus/rules/eudiplo.yml`
2. Update and run the rule tests in `prometheus/tests/eudiplo.test.yml` (CI runs
   them too):
   `docker run --rm -v "$PWD/prometheus:/p" -w /p/tests --entrypoint promtool prom/prometheus:v3.16.0 test rules eudiplo.test.yml`
3. Restart Prometheus: `docker compose restart prometheus`

### Add Custom Dashboards

1. Create JSON files in `grafana/dashboards/`
2. Restart Grafana: `docker compose restart grafana`

## Management Commands

```bash
# Start monitoring stack
docker compose up -d

# View logs
docker compose logs -f

# Stop monitoring stack
docker compose down

# Stop and remove volumes (data loss!)
docker compose down -v

# Restart specific service
docker compose restart otel-collector
docker compose restart prometheus
docker compose restart grafana
```

## Data Persistence

- **Prometheus data**: `prometheus_data` Docker volume
- **Tempo data**: `tempo_data` Docker volume
- **Loki data**: `loki_data` Docker volume
- **Grafana data**: `grafana_data` Docker volume
- **Alertmanager data** (silences, notification log): `alertmanager_data` Docker volume

Prometheus keeps 200 hours or 10 GB, Loki 31 days and Tempo 14 days; each
container has a memory limit. `.env.example` lists the variables that change
them.

## Troubleshooting

### Check Service Health

```bash
# All services
docker compose ps

# OTel Collector metrics (should show received/exported telemetry)
curl http://localhost:8889/metrics

# Prometheus targets
curl http://localhost:9090/api/v1/targets

# Grafana health
curl http://localhost:3001/api/health
```

### Common Issues

1. **No traces/metrics appearing**
   - Verify the backend has `OTEL_EXPORTER_OTLP_ENDPOINT` set correctly
   - Check OTel Collector logs: `docker compose logs otel-collector`
   - Ensure `OTEL_SDK_DISABLED` is not set to `true`

2. **No logs in Loki**
   - Loki 3.x uses native OTLP ingestion — check collector config exports to `/otlp`
   - Check Loki logs: `docker compose logs loki`
   - The backend image exports only warnings and errors by default: set `LOG_OTEL_LEVEL=info` and `LOG_ENABLE_SESSION_LOGGER=true` for the backend to see the steps of a flow

3. **No data in Grafana**
   - Check Prometheus targets are UP at http://localhost:9090/targets
   - Verify datasource provisioning in `grafana/provisioning/datasources/`

4. **Trace-to-log correlation not working**
   - Ensure the backend uses `nestjs-pino` — trace context is auto-injected
   - Check the Loki datasource has `derivedFields` configured for the label `trace_id`

## Production Considerations

- Follow [Run the stack on a server](https://docs.eudiplo.com/operate/monitoring#run-the-stack-on-a-server):
  Grafana behind a TLS reverse proxy, the other services on loopback
- Add a receiver to `alertmanager/alertmanager.yml` (or `ALERTMANAGER_CONFIG`)
- Adjust retention and memory limits in `.env` to your volume
- Use production-grade storage backends for Tempo and Loki (e.g., S3, GCS)
- Set up external storage for long-term data
- Add SSL/TLS termination
- Configure backup strategies
- Consider sampling strategies for high-throughput traces
