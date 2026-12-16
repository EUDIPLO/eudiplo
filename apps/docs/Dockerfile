# docs.eudiplo.dev as a static site served by nginx (unprivileged, port 8080).
# Build the documentation first; the image only copies build/:
#   pnpm --filter @eudiplo/config-format build
#   pnpm --filter @eudiplo/docs run build
#   docker build -t eudiplo-docs apps/docs
#   docker run --rm -p 8080:8080 eudiplo-docs
# TLS is left to the reverse proxy on the server.
# Tag and digest: the digest pins the image, the tag lets Dependabot find
# newer versions.
FROM docker.io/nginxinc/nginx-unprivileged:1.30.4-alpine@sha256:adf5042a17f4ecdd200c595fa9ffd1be37efb18f89a830bd1a00e4ab4d59d42c

LABEL org.opencontainers.image.source="https://github.com/EUDIPLO/eudiplo" \
      org.opencontainers.image.description="docs.eudiplo.dev: the EUDIPLO documentation" \
      org.opencontainers.image.licenses="Apache-2.0"

COPY nginx.conf /etc/nginx/conf.d/default.conf
COPY build/ /usr/share/nginx/html/

# The base image already runs as nginx (uid 101); stated here so it is explicit.
USER 101

EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=3s --retries=3 \
  CMD wget -q -O /dev/null http://127.0.0.1:8080/ || exit 1
