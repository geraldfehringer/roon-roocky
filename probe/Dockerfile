# roocky probe: serves the web app on :8686 and runs the tests a browser can't
# (Roon discovery over UDP, port map, ping, bridge-lab capture). Build from the repo root.
FROM node:22-alpine
RUN apk add --no-cache iputils alsa-utils tini
WORKDIR /app
COPY probe/src/ /app/probe/src/
COPY web/ /app/web/
ENV ROOCKY_PORT=8686 ROOCKY_WEB=/app/web NODE_ENV=production
EXPOSE 8686
USER root
ENTRYPOINT ["/sbin/tini","--"]
CMD ["node","/app/probe/src/server.mjs"]
