# syntax=docker/dockerfile:1.7
# Orbital Traffic Control – ein Image für Web-Server (apps/server) und Ingest-CronJob (apps/ingest).
# Basis-Images per Digest gepinnt (Renovate/Dependabot aktualisiert sie).

ARG NODE_IMAGE=node:24.22.2-bookworm-slim@sha256:01d566e8d94d8c619591d78652babfccd3c6992a3dffa9ed5ab39e11cf6c70e9
ARG RUNTIME_IMAGE=gcr.io/distroless/cc-debian12:nonroot@sha256:9dac0a79194e45a7da0158a9c6da57b217585af0786db3845d1f0ec1a0dd182f

# ---------- Build ----------
FROM ${NODE_IMAGE} AS build
ENV PNPM_HOME=/pnpm CI=true COREPACK_ENABLE_DOWNLOAD_PROMPT=0
# Optionales Zusatz-CA-Zertifikat für Build-Umgebungen hinter TLS-Proxys:
#   docker build --secret id=extra_ca,src=/pfad/ca.crt …  (wird nicht ins Image übernommen)
RUN --mount=type=secret,id=extra_ca,required=false \
    NODE_EXTRA_CA_CERTS=/run/secrets/extra_ca corepack enable \
 && NODE_EXTRA_CA_CERTS=/run/secrets/extra_ca corepack prepare pnpm@10.28.0 --activate
WORKDIR /src

# Abhängigkeiten zuerst (Layer-Cache), Postinstall-Scripts global deaktiviert (.npmrc)
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml .npmrc ./
COPY patches ./patches
COPY apps/web/package.json apps/web/
COPY apps/ingest/package.json apps/ingest/
COPY apps/server/package.json apps/server/
COPY packages/schema/package.json packages/schema/
COPY packages/orbit-core/package.json packages/orbit-core/
RUN --mount=type=cache,id=pnpm,target=/pnpm/store --mount=type=secret,id=extra_ca,required=false \
    NODE_EXTRA_CA_CERTS=/run/secrets/extra_ca pnpm install --frozen-lockfile

COPY . .
ARG APP_VERSION=dev
ENV APP_VERSION=${APP_VERSION}
RUN pnpm build

# Optional: echter Fallback-Snapshot aus Production (Release-Pipeline legt ihn unter fallback/ ab)
RUN if [ -f fallback/snapshot.json.gz ]; then \
      mkdir -p apps/web/dist/fallback && cp fallback/snapshot.json.gz apps/web/dist/fallback/; \
    fi

# Laufzeit-Dateien zusammenstellen (gebündelt, keine node_modules nötig)
RUN mkdir -p /out/app/server /out/app/ingest /out/app/web /out/data \
 && cp apps/server/dist/main.js apps/server/dist/main.js.map /out/app/server/ \
 && cp apps/ingest/dist/cli.js apps/ingest/dist/cli.js.map apps/ingest/dist/rollback.js apps/ingest/dist/rollback.js.map /out/app/ingest/ \
 && cp -r apps/web/dist/. /out/app/web/ \
 && rm -rf /out/app/web/.vite \
 && find /out/app/web -name '*.map' -delete \
 && find /out/app/web -name '*.map.gz' -delete && find /out/app/web -name '*.map.br' -delete \
 && printf '{"type":"module"}\n' > /out/app/package.json

# ---------- Laufzeit ----------
FROM ${RUNTIME_IMAGE} AS runtime
ARG APP_VERSION=dev
LABEL org.opencontainers.image.title="orbital-traffic-control" \
      org.opencontainers.image.description="Echtzeit-Globus aller Objekte im Erdorbit (Web-Server + Ingest)" \
      org.opencontainers.image.source="https://github.com/pg98gh/orbital-traffic-control" \
      org.opencontainers.image.licenses="MIT" \
      org.opencontainers.image.version="${APP_VERSION}"
COPY --from=build /usr/local/bin/node /usr/local/bin/node
COPY --from=build --chown=65532:65532 /out/app /app
COPY --from=build --chown=65532:65532 /out/data /data
ENV NODE_ENV=production \
    APP_VERSION=${APP_VERSION} \
    WEB_ROOT=/app/web \
    DATA_DIR=/data \
    PORT=8080 \
    METRICS_PORT=9090 \
    NODE_OPTIONS=--enable-source-maps
USER 65532:65532
WORKDIR /app
EXPOSE 8080 9090
ENTRYPOINT ["/usr/local/bin/node"]
CMD ["/app/server/main.js"]
