#!/usr/bin/env bash
# Adds the @video_page rule from Caddyfile.template to a Caddyfile that setup-vps.sh installed before the rule
# existed. Run once, as root. Safe to run again: it stops when the rule is already there. The old file is kept as
# Caddyfile.before-video-page, and nothing is reloaded unless Caddy accepts the new one.
set -euo pipefail
TEMPLATE="$(cd "$(dirname "$0")" && pwd)/Caddyfile.template"
CADDYFILE="${1:-/etc/caddy/Caddyfile}"

if grep -q '@video_page' "$CADDYFILE"; then echo "The rule is already in $CADDYFILE."; exit 0; fi
RULE="$(mktemp)"; NEW="$(mktemp)"
trap 'rm -f "$RULE" "$NEW"' EXIT
# From the rule's comment to its respond line.
sed -n '/# A video plays inside our pages/,/respond @video_page/p' "$TEMPLATE" > "$RULE"
[[ -s "$RULE" ]] || { echo "No rule found in $TEMPLATE." >&2; exit 1; }
# Placed first inside the media block, the only "handle /<bucket>/* {" in the file.
[[ "$(grep -cE '^[[:space:]]*handle /[^ ]+/\* \{' "$CADDYFILE")" == 1 ]] || { echo "Could not find the one media block in $CADDYFILE. Nothing changed." >&2; exit 1; }
sed -E "/^[[:space:]]*handle \/[^ ]+\/\* \{/r $RULE" "$CADDYFILE" > "$NEW"
caddy validate --config "$NEW" --adapter caddyfile >/dev/null
cp -p "$CADDYFILE" "$CADDYFILE.before-video-page"
cat "$NEW" > "$CADDYFILE"
systemctl reload caddy
echo "Done. Videos no longer open as a page of their own."
