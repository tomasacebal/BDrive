# syntax=docker/dockerfile:1
# BDrive production image. Stage 1 compiles the Blood server; stage 2 is a minimal runtime.

# Ubuntu 24.04 ships Clang 18 (Blood requires Clang 16+) and glibc 2.39.
FROM ubuntu:24.04 AS build

ARG BLOOD_VERSION=0.0.19
ARG BLOOD_SHA256=1ed9c1a22f26a5de04901a0cd2ac4e5dc86fc74dc1151231d30cc01f88a1b9c8

RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates curl git clang lld \
    && rm -rf /var/lib/apt/lists/*

RUN curl -fsSL -o /tmp/blood.tar.gz \
      "https://github.com/anomalyco/blood/releases/download/v${BLOOD_VERSION}/blood-${BLOOD_VERSION}-linux-x86_64.tar.gz" \
    && echo "${BLOOD_SHA256}  /tmp/blood.tar.gz" | sha256sum -c - \
    && mkdir -p /opt/blood \
    && tar -xzf /tmp/blood.tar.gz -C /opt/blood \
    && rm /tmp/blood.tar.gz \
    && test -x /opt/blood/blood \
    && test -s /opt/blood/std-store/sysroot.k2

ENV PATH="/opt/blood:${PATH}" \
    BLOOD_CC=clang

WORKDIR /src
COPY package.blood package.lock ./
COPY src ./src
COPY web ./web
RUN blood pkg fetch \
    && mkdir -p /out \
    && blood build bdrive.main --release -o /out/bdrive

FROM ubuntu:24.04 AS runtime

RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates curl libgcc-s1 libstdc++6 \
    && rm -rf /var/lib/apt/lists/* \
    && useradd --system --uid 10001 --home-dir /nonexistent --shell /usr/sbin/nologin bdrive \
    && mkdir -p /data /opt/bdrive \
    && chown -R bdrive:bdrive /data /opt/bdrive

COPY --from=build /out/bdrive /usr/local/bin/bdrive
COPY --from=build /src/web /opt/bdrive/web

ENV BDRIVE_DATA_DIR=/data \
    BDRIVE_WEB_DIR=/opt/bdrive/web \
    BDRIVE_HOST=0.0.0.0 \
    BDRIVE_PORT=8080

VOLUME ["/data"]
EXPOSE 8080
USER bdrive

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
    CMD curl -fsS http://127.0.0.1:8080/api/health || exit 1

ENTRYPOINT ["/usr/local/bin/bdrive"]
