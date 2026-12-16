# Grafana Custom Configuration

This document explains how the `custom.ini` file is integrated into the EUDIPLO
monitoring setup.

## Configuration File Location

- **Host Path**: `./grafana/custom.ini`
- **Container Path**: `/etc/grafana/grafana.ini`

## Docker Compose Integration

The `custom.ini` file is mounted as the main Grafana configuration file:

```yaml
services:
    grafana:
        # ...other config...
        volumes:
            - grafana_data:/var/lib/grafana
            - ./grafana/provisioning:/etc/grafana/provisioning:ro
            - ./grafana/dashboards:/var/lib/grafana/dashboards:ro
            - ./grafana/custom.ini:/etc/grafana/grafana.ini:ro # Custom config
```

## Features Enabled

The current `custom.ini` includes:

### Feature Toggles

- `provisioning = true` - Enables dashboard/datasource provisioning
- `kubernetesClientDashboardsFolders = true` - K8s dashboard folders
- `kubernetesDashboards = true` - K8s dashboards from browser
- `grafanaAPIServerEnsureKubectlAccess = true` - Easy kubectl access
- `prometheusConfigOverhaul = true` - Enhanced Prometheus support
- `alertingBigTransactions = true` - Better alerting performance

### Security & User Settings

- Sign-up disabled for security
- Admin credentials via environment variables
- Dark theme as default

### Dashboard Settings

- Auto-provisioning from `/var/lib/grafana/dashboards`
- Default dashboard set to EUDIPLO overview

## Accessing Grafana

1. **URL**: http://localhost:3001
2. **Username**: `GRAFANA_ADMIN_USER` from `monitor/.env` (default `admin`)
3. **Password**: `GRAFANA_ADMIN_PASSWORD` from `monitor/.env`

## Applying Configuration Changes

To apply changes to `custom.ini`:

```bash
# Stop services
docker compose down

# Make your changes to grafana/custom.ini
# ...

# Restart services
docker compose up -d

# Check logs
docker compose logs grafana
```

## Available Dashboards

After startup, you should see:

1. **EUDIPLO Overview** - HTTP traffic, sessions, session outcomes (success
   rate per config, failures by code, phase durations), the runtime of each
   backend process and, with cAdvisor (profile `containers`), the memory,
   CPU and restarts of each container. The metrics are described on the
   [Monitoring](https://docs.eudiplo.dev/operate/monitoring#metrics) page.

## Configuration Sections

### [feature_toggles]

Controls experimental and beta features in Grafana.

### [log]

Controls logging level and output formatting.

### [server]

HTTP server settings (port, protocol, domain).

### [security]

Authentication and authorization settings.

### [users]

User management and default settings.

### [dashboards]

Dashboard provisioning and default settings.

## Troubleshooting

### Configuration Not Loading

```bash
# Check if file is mounted correctly
docker exec grafana cat /etc/grafana/grafana.ini | head -10

# Check Grafana logs for config errors
docker compose logs grafana | grep -i error
```

### Dashboard Provisioning Issues

```bash
# Check provisioning logs
docker compose logs grafana | grep provisioning

# Verify dashboard files exist
ls -la grafana/dashboards/
```

### Feature Toggles Not Working

- Ensure Grafana version supports the feature toggle
- Check feature toggle spelling in configuration
- Review Grafana documentation for version-specific toggles

## Customization

To add more configuration options, edit `grafana/custom.ini`:

```ini
# Example: Enable additional features
[feature_toggles]
# Add new feature toggles here
newFeature = true

# Example: Custom SMTP settings
[smtp]
enabled = true
host = smtp.company.com:587
user = grafana@company.com
password = your_password

# Example: OAuth integration
[auth.google]
enabled = true
client_id = your_client_id
client_secret = your_client_secret
```

## Security Notes

- The admin password comes from `GRAFANA_ADMIN_PASSWORD` in `monitor/.env`; the
  stack does not start without it
- Grafana is published on `127.0.0.1:3001`; serve it through a reverse proxy
  with TLS on a server
- Consider using OAuth or LDAP integration

## References

- [Grafana Configuration Documentation](https://grafana.com/docs/grafana/latest/administration/configuration/)
- [Feature Toggles List](https://grafana.com/docs/grafana/latest/setup-grafana/configure-grafana/#feature_toggles)
- [Provisioning Documentation](https://grafana.com/docs/grafana/latest/administration/provisioning/)
