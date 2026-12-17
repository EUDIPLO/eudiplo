# Scrape jobs of your own

Prometheus loads every `*.yml` file in this folder as additional scrape jobs
(`scrape_config_files` in `../prometheus.yml`). The folder has no scrape files in
the repository. To keep your files out of the checkout, put them in a folder of
your own and set `PROMETHEUS_SCRAPE_CONFIG_DIR` in `monitor/.env`; see
[Add scrape jobs and collector pipelines](https://docs.eudiplo.dev/operate/monitoring#add-scrape-jobs-and-collector-pipelines).
