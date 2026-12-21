# roocky bridge lab: the official Roon Bridge, downloaded from Roon Labs at build time.
# One image, started once per simulated device by docker-compose.yml.
FROM debian:bookworm-slim
ARG TARGETARCH
RUN apt-get update -q \
 && apt-get install -y -q --no-install-recommends ca-certificates curl bzip2 alsa-utils libasound2 libicu72 \
 && rm -rf /var/lib/apt/lists/*
RUN set -eux; \
    case "${TARGETARCH:-amd64}" in \
      amd64) pkg=RoonBridge_linuxx64.tar.bz2 ;; \
      arm64) pkg=RoonBridge_linuxarmv8.tar.bz2 ;; \
      arm)   pkg=RoonBridge_linuxarmv7hf.tar.bz2 ;; \
      *) echo "unsupported arch ${TARGETARCH}"; exit 1 ;; \
    esac; \
    curl -fsSL "https://download.roonlabs.com/builds/${pkg}" | tar -xj -C /opt; \
    /opt/RoonBridge/check.sh
COPY bridge-lab/entrypoint.sh /entrypoint.sh
RUN chmod 0755 /entrypoint.sh
# Roon keeps the bridge identity here; a volume per bridge keeps it stable across restarts
ENV ROON_DATAROOT=/var/roon ROON_ID_DIR=/var/roon
VOLUME /var/roon
ENTRYPOINT ["/entrypoint.sh"]
