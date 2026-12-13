#!/bin/sh
# Starts the embedded TURN server (coturn) and the Kameroun server.
# See README.md for the environment variables.
set -eu

app_dir="${KAMEROUN_APP_DIR:-/app}"
data_dir="${KAMEROUN_DATA:-/data}"
mode="${KAMEROUN_TURN:-embedded}"   # embedded, external or off

if [ "$mode" = "embedded" ]; then
  # The shared secret of coturn and the server. Make one at the first start and keep it.
  if [ -z "${KAMEROUN_TURN_SECRET:-}" ]; then
    mkdir -p "$data_dir"
    if [ ! -s "$data_dir/turn-secret" ]; then
      head -c 32 /dev/urandom | base64 | tr -d '/+=\n' > "$data_dir/turn-secret"
    fi
    KAMEROUN_TURN_SECRET="$(cat "$data_dir/turn-secret")"
  fi
  export KAMEROUN_TURN_SECRET

  port="${KAMEROUN_TURN_PORT:-3478}"
  # "{host}" becomes the host name of each request (see IceOptions.cs).
  if [ -z "${KAMEROUN_TURN_URLS:-}" ]; then
    KAMEROUN_TURN_URLS="turn:{host}:${port}?transport=udp,turn:{host}:${port}?transport=tcp"
  fi
  if [ -z "${KAMEROUN_STUN_URLS:-}" ]; then
    KAMEROUN_STUN_URLS="stun:{host}:${port}"
  fi
  export KAMEROUN_TURN_URLS KAMEROUN_STUN_URLS

  set -- -n \
    --listening-port="$port" \
    --realm="${KAMEROUN_TURN_REALM:-kameroun}" \
    --use-auth-secret --static-auth-secret="$KAMEROUN_TURN_SECRET" \
    --fingerprint --no-cli --no-tls --no-dtls --no-tcp-relay \
    --min-port="${KAMEROUN_TURN_MIN_PORT:-49160}" --max-port="${KAMEROUN_TURN_MAX_PORT:-49200}" \
    --no-multicast-peers --no-rfc5780 \
    --user-quota=12 --total-quota=1200 \
    --log-file=stdout --simple-log
  if [ -n "${KAMEROUN_TURN_EXTERNAL_IP:-}" ]; then
    set -- "$@" --external-ip="$KAMEROUN_TURN_EXTERNAL_IP"
  fi
  # The TURN credentials are available to all visitors of the site. Thus, by default, the
  # relay must not send packets into private networks (the LAN of the server).
  if [ "${KAMEROUN_TURN_ALLOW_PRIVATE_PEERS:-false}" != "true" ]; then
    for range in 0.0.0.0-0.255.255.255 10.0.0.0-10.255.255.255 100.64.0.0-100.127.255.255 \
      169.254.0.0-169.254.255.255 172.16.0.0-172.31.255.255 192.168.0.0-192.168.255.255 \
      fc00::-fdff:ffff:ffff:ffff:ffff:ffff:ffff:ffff fe80::-febf:ffff:ffff:ffff:ffff:ffff:ffff:ffff; do
      set -- "$@" --denied-peer-ip="$range"
    done
  fi

  # Start coturn again if it stops.
  (
    while true; do
      turnserver "$@" || true
      echo "kameroun: turnserver stopped, start again in 2 s" >&2
      sleep 2
    done
  ) &
elif [ "$mode" = "off" ]; then
  unset KAMEROUN_TURN_URLS KAMEROUN_TURN_SECRET || true
fi

cd "$app_dir"
exec dotnet Kameroun.dll
