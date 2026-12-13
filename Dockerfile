# Kameroun: one image with the web client, the signaling server and a TURN server (coturn).
# Build: docker build -t kameroun .
# Run:   see deploy/compose.yml and README.md.

FROM node:24-bookworm-slim AS web
WORKDIR /src/web
COPY web/package.json web/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY web/ ./
RUN npm run build

FROM mcr.microsoft.com/dotnet/sdk:10.0 AS server
WORKDIR /src
COPY src/Kameroun/Kameroun.csproj src/Kameroun/
RUN dotnet restore src/Kameroun/Kameroun.csproj
COPY src/Kameroun/ src/Kameroun/
COPY --from=web /src/src/Kameroun/wwwroot/ src/Kameroun/wwwroot/
RUN dotnet publish src/Kameroun/Kameroun.csproj -c Release -o /app --no-restore

FROM mcr.microsoft.com/dotnet/aspnet:10.0
RUN apt-get update \
 && apt-get install -y --no-install-recommends coturn tini \
 && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY --from=server /app/ ./
COPY docker/entrypoint.sh /usr/local/bin/kameroun-entrypoint
RUN chmod +x /usr/local/bin/kameroun-entrypoint && mkdir -p /data && chown "$APP_UID" /data
USER $APP_UID
ENV ASPNETCORE_URLS=http://0.0.0.0:8080 \
    DOTNET_CLI_TELEMETRY_OPTOUT=1
VOLUME /data
EXPOSE 8080/tcp 3478/tcp 3478/udp
ENTRYPOINT ["tini", "-g", "--", "kameroun-entrypoint"]
