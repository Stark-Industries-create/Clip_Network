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
up() {
  cli mode proxy && cli proxy port 40000 && cli connect
}
cli registration show >/dev/null 2>&1 || cli registration new
up
echo 'WARP proxy is up on :1080'

# Kept healthy without a restart, every 10 seconds:
# - a "rotate" file in the control directory (written by the worker when YouTube bot-checks a run through WARP)
#   replaces the registration, which usually leaves from another Cloudflare address; at most every 15 minutes, so a
#   burst of blocked runs gives one new address, not one per run;
# - a "reconnect" file (written when the proxy dropped a download's connection) reconnects it now, at most once a
#   minute;
# - three failed checks in a row (WARP not reaching Cloudflare) reconnect it.
# A reconnect registers again first when the registration is gone (a rotation whose new registration failed), so
# WARP never stays down until someone restarts the container.
CONTROL=/run/warp-control
mkdir -p "$CONTROL"
chmod 1777 "$CONTROL"
(
  set +e
  rotated=0
  reconnected=0
  failed=0
  reconnect() {
    cli disconnect >/dev/null 2>&1
    cli registration show >/dev/null 2>&1 || cli registration new >/dev/null 2>&1
    up >/dev/null 2>&1
  }
  while sleep 10; do
    now=$(date +%s)
    if [ -f "$CONTROL/rotate" ]; then
      find "$CONTROL" -maxdepth 1 -name rotate -delete
      if [ $((now - rotated)) -ge 900 ]; then
        echo 'YouTube bot-checked this WARP address: registering again for a new one'
        cli disconnect >/dev/null 2>&1
        cli registration delete >/dev/null 2>&1
        cli registration new >/dev/null 2>&1 && up >/dev/null 2>&1
        rotated=$now
        failed=0
        continue
      fi
    fi
    if [ -f "$CONTROL/reconnect" ]; then
      find "$CONTROL" -maxdepth 1 -name reconnect -delete
      if [ $((now - reconnected)) -ge 60 ]; then
        echo 'The proxy dropped a download: reconnecting'
        reconnect
        reconnected=$now
        failed=0
        continue
      fi
    fi
    if curl -fsS -m 8 -x http://127.0.0.1:40000 https://www.cloudflare.com/cdn-cgi/trace 2>/dev/null | grep -q '^warp=on'; then
      failed=0
    else
      failed=$((failed + 1))
      if [ "$failed" -ge 3 ]; then
        echo 'WARP is not reaching Cloudflare: reconnecting'
        reconnect
        reconnected=$now
        failed=0
      fi
    fi
  done
) &
# warp-svc only listens on 127.0.0.1; this relays the compose network to it.
exec socat TCP-LISTEN:1080,fork,reuseaddr TCP:127.0.0.1:40000
