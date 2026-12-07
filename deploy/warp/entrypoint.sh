#!/bin/sh
# Starts the WARP daemon in proxy mode (no tunnel, no route changes) and makes its local proxy reachable on the
# compose network at port 1080. The registration is kept in /var/lib/cloudflare-warp, a volume.
set -eu
mkdir -p /run/dbus
# A pid file left by a previous run of this container stops dbus-daemon from starting.
find /run/dbus -maxdepth 1 -name pid -delete
dbus-daemon --config-file=/usr/share/dbus-1/system.conf
warp-svc >/var/log/warp-svc.log 2>&1 &
cli() { warp-cli --accept-tos "$@"; }
tries=0
until cli status >/dev/null 2>&1; do
  tries=$((tries + 1))
  if [ "$tries" -gt 30 ]; then echo 'warp-svc did not start' >&2; tail -20 /var/log/warp-svc.log >&2; exit 1; fi
  sleep 1
done
cli registration show >/dev/null 2>&1 || cli registration new
cli mode proxy
cli proxy port 40000
cli connect
echo 'WARP proxy is up on :1080'
# warp-svc only listens on 127.0.0.1; this relays the compose network to it.
exec socat TCP-LISTEN:1080,fork,reuseaddr TCP:127.0.0.1:40000
