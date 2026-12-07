# Cloudflare WARP as a local proxy for the worker: YouTube refuses the VPS's own addresses, and traffic leaving
# through WARP is let through. Built from Cloudflare's own package repository; nothing else is installed.
FROM debian:bookworm-slim
RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates curl gnupg socat dbus \
 && curl -fsSL https://pkg.cloudflareclient.com/pubkey.gpg | gpg --dearmor -o /usr/share/keyrings/cloudflare-warp-archive-keyring.gpg \
 && echo "deb [signed-by=/usr/share/keyrings/cloudflare-warp-archive-keyring.gpg] https://pkg.cloudflareclient.com/ bookworm main" > /etc/apt/sources.list.d/cloudflare-client.list \
 && apt-get update \
 && apt-get install -y --no-install-recommends cloudflare-warp \
 && rm -rf /var/lib/apt/lists/*
COPY entrypoint.sh /usr/local/bin/warp-entrypoint
RUN chmod 755 /usr/local/bin/warp-entrypoint
EXPOSE 1080
HEALTHCHECK --interval=30s --timeout=10s --start-period=40s --retries=3 \
  CMD curl -fsS -m 8 -x http://127.0.0.1:40000 https://www.cloudflare.com/cdn-cgi/trace | grep -q '^warp=on'
ENTRYPOINT ["/usr/local/bin/warp-entrypoint"]
