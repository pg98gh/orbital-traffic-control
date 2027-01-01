# syntax=docker/dockerfile:1.7
# Orbital Traffic Control – ein Image für Web-Server (apps/server) und Ingest-CronJob (apps/ingest).
# Basis-Images per Digest gepinnt, direkt in den FROM-Zeilen (Dependabot aktualisiert sie).
#
# Laufzeit-Image (ADR-011): kein vorgefertigtes Basisimage, sondern ein minimales Root-FS aus
# debian:trixie-slim mit den Sicherheitsupdates zum Build-Zeitpunkt. Enthalten sind nur die
# Bibliotheken, die `node` tatsächlich lädt (glibc, libstdc++, libgcc_s) – keine Shell, kein
# Paketmanager, keine System-OpenSSL, keine ca-certificates/tzdata (Node bringt beides mit).

# ---------- Build ----------
FROM node:26.15.1-trixie-slim@sha256:a74d637856659a6f5bb7e8e815a0c9c0be1901711ae0d0279c1e8a53e8d0c27e AS build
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

# ---------- Prüf-Target: docker build --target check . (lint, typecheck, test, size) ----------
FROM build AS check
RUN pnpm lint && pnpm typecheck && pnpm test && pnpm size

# ---------- Synthetische Fixtures für docker compose (kein Abruf bei Drittquellen) ----------
FROM build AS fixtures
RUN mkdir -p /fixtures && chown 65532:65532 /fixtures
USER 65532:65532
ENTRYPOINT ["node", "scripts/make-fixtures.mjs", "--out", "/fixtures", "--epoch", "now"]

# ---------- Minimales Root-FS mit aktuellen Sicherheitsupdates ----------
FROM debian:trixie-slim@sha256:faa19aad47c2bab02ff384beff2e98af8a452d6a089015a639b502e123d48979 AS rootfs
# APT_STRICT=true: Build schlägt fehl, wenn ein Paketindex (z. B. debian-security) nicht geladen
# werden kann – so landet nie unbemerkt ein ungepatchtes glibc im Image.
# APT_HTTPS=true: Spiegel per HTTPS (für Build-Umgebungen hinter Proxys, mit --secret id=extra_ca).
ARG APT_STRICT=true
ARG APT_HTTPS=false
SHELL ["/bin/bash", "-o", "pipefail", "-c"]
RUN --mount=type=secret,id=extra_ca,required=false \
    set -eu; \
    if [ "$APT_HTTPS" = true ]; then \
      sed -i 's#http://#https://#g' /etc/apt/sources.list.d/debian.sources; \
      if [ -f /run/secrets/extra_ca ]; then mkdir -p /etc/ssl/certs; cp /run/secrets/extra_ca /etc/ssl/certs/ca-certificates.crt; fi; \
    fi; \
    strict=(); if [ "$APT_STRICT" = true ]; then strict=(-o APT::Update::Error-Mode=any); fi; \
    apt-get update "${strict[@]}"; \
    DEBIAN_FRONTEND=noninteractive apt-get -y --no-install-recommends upgrade; \
    DEBIAN_FRONTEND=noninteractive apt-get -y --no-install-recommends install libc6 libstdc++6 libgcc-s1; \
    rm -rf /var/lib/apt/lists/* /etc/ssl/certs/ca-certificates.crt
COPY --from=build /usr/local/bin/node /usr/local/bin/node
RUN set -eu; \
    mkdir -p /rootfs/etc /rootfs/tmp /rootfs/home/nonroot /rootfs/var/lib/dpkg/status.d /rootfs/usr/lib; \
    # Genau die Bibliotheken, die node lädt (inkl. Dynamic Loader), architekturunabhängig aus ldd
    for lib in $(ldd /usr/local/bin/node | awk '/=>/ { print $3 } !/=>/ && $1 ~ /^\// { print $1 }'); do \
      cp -L --parents "$lib" /rootfs/; \
    done; \
    # Paket-Metadaten, damit Scanner (Trivy) die Versionen weiterhin erkennen
    for pkg in libc6 libstdc++6 libgcc-s1; do dpkg-query -s "$pkg" > "/rootfs/var/lib/dpkg/status.d/$pkg"; done; \
    cp /etc/os-release /rootfs/etc/os-release; cp /usr/lib/os-release /rootfs/usr/lib/os-release; \
    cp /etc/debian_version /rootfs/etc/debian_version; \
    printf 'root:x:0:0:root:/root:/sbin/nologin\nnonroot:x:65532:65532:nonroot:/home/nonroot:/sbin/nologin\n' > /rootfs/etc/passwd; \
    printf 'root:x:0:\nnonroot:x:65532:\n' > /rootfs/etc/group; \
    printf 'hosts: files dns\n' > /rootfs/etc/nsswitch.conf; \
    chmod 1777 /rootfs/tmp; chown 65532:65532 /rootfs/home/nonroot; \
    # Selbsttest: node startet im fertigen Root-FS ohne weitere Bibliotheken
    cp /usr/local/bin/node /rootfs/node-selftest; \
    chroot /rootfs /node-selftest -e "process.exit(require('node:crypto').getHashes().length > 0 ? 0 : 1)"; \
    rm /rootfs/node-selftest

# ---------- Laufzeit ----------
FROM scratch AS runtime
ARG APP_VERSION=dev
LABEL org.opencontainers.image.title="orbital-traffic-control" \
      org.opencontainers.image.description="Echtzeit-Globus aller Objekte im Erdorbit (Web-Server + Ingest)" \
      org.opencontainers.image.source="https://github.com/pg98gh/orbital-traffic-control" \
      org.opencontainers.image.licenses="MIT" \
      org.opencontainers.image.version="${APP_VERSION}"
COPY --from=rootfs /rootfs/ /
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
# Standard = Server: Node-Permission-Model (ADR-015), nur Lesen unter /app und /data; kein Schreiben,
# kein child_process, keine Worker-Threads, keine Addons, kein WASI; dazu kein eval/new Function.
# Der Ingest startet mit eigenem command ohne --permission (Node 24 sperrt darunter fsync, das die
# absturzsichere Ablage braucht), aber ebenfalls mit --disallow-code-generation-from-strings.
ENTRYPOINT ["/usr/local/bin/node", "--permission", "--allow-fs-read=/app", "--allow-fs-read=/data", \
            "--disallow-code-generation-from-strings"]
CMD ["/app/server/main.js"]
