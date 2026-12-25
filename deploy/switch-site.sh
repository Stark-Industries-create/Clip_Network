# Sourced by deploy.sh and rollback.sh, not run by itself. Needs COMPOSE, ENV_FILE, REPO_DIR and step().
#
# Moves the site (api and web) to the images now tagged :latest without a gap: the new containers start beside the old
# ones, and nginx sends visitors to them only once both answer. Until then the old ones keep serving, so a version that
# never starts is never seen by anyone.
#
# While two versions run, nginx is pointed at one container by name. The service names "api" and "web" would reach both,
# and a page from one version must not load its scripts from the other.

# A new container gets this long to become healthy, and an old one this long to finish the requests it has.
SWITCH_WAIT_SEC="${SWITCH_WAIT_SEC:-300}"
SWITCH_DRAIN_SEC="${SWITCH_DRAIN_SEC:-60}"

site_running() {
  local service
  for service in api web nginx; do
    [[ -n "$("${COMPOSE[@]}" ps -q --status running "$service")" ]] || return 1
  done
}

container_name() { docker inspect --format '{{.Name}}' "$1" | tr -d '/\r'; }
image_of() { docker inspect --format '{{.Image}}' "$1" | tr -d '\r'; }
image_id() { docker image inspect --format '{{.Id}}' "$1" 2>/dev/null | tr -d '\r'; }

# The containers of a service, oldest first, without one-off ones such as the migration. More docker ps filters may follow.
site_containers() {
  local service="$1" project
  shift
  project="$(docker inspect --format '{{index .Config.Labels "com.docker.compose.project"}}' \
    "$("${COMPOSE[@]}" ps -aq nginx | head -n1)" | tr -d '\r')" || return 1
  docker ps -aq --no-trunc --filter "label=com.docker.compose.project=$project" \
    --filter "label=com.docker.compose.service=$service" --filter label=com.docker.compose.oneoff=False "$@" \
    | tr -d '\r' | tac
}

# The container visitors get for api or web. A deploy that was cut off leaves nginx on one container by name; otherwise
# it is the oldest healthy one, since anything newer never took over.
serving_container() {
  local service="$1" port="$2" host id
  host="$("${COMPOSE[@]}" exec -T nginx sed -n "s#.*http://\([^:]*\):$port;.*#\1#p" /etc/nginx/conf.d/default.conf </dev/null \
    | tr -d '\r' | head -n1)" || host=""
  if [[ -n "$host" && "$host" != "$service" ]]; then
    id="$(docker ps -q --no-trunc --filter "name=^/?$host\$" | tr -d '\r')"
    if [[ -n "$id" ]]; then echo "$id"; return 0; fi
  fi
  id="$(site_containers "$service" --filter health=healthy | head -n1)"
  [[ -n "$id" ]] || id="$(site_containers "$service" --filter status=running | head -n1)"
  echo "$id"
}

# Points nginx at the hosts given for api and web, using nginx/nginx.prod.conf as it is in the repository. A reload
# finishes open requests on the old settings. The container writes the plain file again whenever it starts.
point_nginx_at() {
  sed -e "s#http://api:4100#http://$1:4100#" -e "s#http://web:3100#http://$2:3100#" "$REPO_DIR/nginx/nginx.prod.conf" \
    | "${COMPOSE[@]}" exec -T nginx sh -ec '
        conf=/etc/nginx/conf.d/default.conf
        cp "$conf" /tmp/before.conf
        cat > "$conf"
        if ! nginx -t -q; then cp /tmp/before.conf "$conf"; exit 1; fi
        nginx -s reload'
}

# Whether visitors get the page and the API through nginx, several times in a row.
site_answers() {
  local _
  for _ in 1 2 3 4 5; do
    curl -fsS --max-time 10 http://127.0.0.1:8080/api/readyz >/dev/null || return 1
    curl -fsS --max-time 20 http://127.0.0.1:8080/ >/dev/null || return 1
    sleep 1
  done
}

wait_healthy() {
  local id="$1" deadline=$((SECONDS + SWITCH_WAIT_SEC)) state
  while (( SECONDS < deadline )); do
    state="$(docker inspect --format '{{.State.Status}} {{.State.Health.Status}} {{.RestartCount}}' "$id" 2>/dev/null)" || return 1
    case "$state" in
      'running healthy '*) return 0 ;;
      # Crashed on start. "unhealthy" alone is only slow: a busy server can need longer than its first checks.
      exited*|dead*|restarting*|*' '[1-9]*) return 1 ;;
    esac
    sleep 3
  done
  return 1
}

remove_containers() {
  [[ $# -gt 0 ]] || return 0
  docker stop --time "$SWITCH_DRAIN_SEC" "$@" >/dev/null || true
  docker rm --force "$@" >/dev/null || true
}

# Returns 1 with the old containers still serving when the new ones cannot take over.
switch_site() {
  local service id serving new_api="" new_web="" old_api old_web
  local -a before=() added=() leftover=()
  local -A had=()

  old_api="$(serving_container api 4100)"
  old_web="$(serving_container web 3100)"
  if [[ -z "$old_api" || -z "$old_web" ]] || ! point_nginx_at "$(container_name "$old_api")" "$(container_name "$old_web")"; then
    echo "The site could not be switched; nothing was changed." >&2
    return 1
  fi
  # What a deploy that was cut off left behind: another version, or one that never became healthy.
  for service in api web; do
    serving="$old_api"; [[ "$service" == api ]] || serving="$old_web"
    while read -r id; do
      [[ -n "$id" && "$id" != "$serving" ]] || continue
      if [[ "$(image_of "$id")" == "$(image_of "$serving")" \
        && "$(docker inspect --format '{{.State.Health.Status}}' "$id" | tr -d '\r')" == healthy ]]; then continue; fi
      leftover+=("$id")
    done < <(site_containers "$service")
  done
  if [[ ${#leftover[@]} -gt 0 ]]; then
    step "Removing containers an unfinished deploy left behind"
    remove_containers "${leftover[@]}"
  fi
  mapfile -t before < <(site_containers api; site_containers web)
  for id in "${before[@]}"; do had["$id"]=1; done

  step "Starting the new version beside the old one (the site stays up)"
  local count wanted started=1
  for service in api web; do
    count="$(site_containers "$service" | wc -l)"
    wanted=1
    if [[ "$service" == api ]]; then
      wanted="$(sed -nE "s/^API_REPLICAS=[\"']?([1-9][0-9]*).*/\\1/p" "$ENV_FILE" | tail -n1)"
    fi
    wanted="${wanted:-1}"
    "${COMPOSE[@]}" up -d --no-build --no-deps --no-recreate --scale "$service=$((count + wanted))" "$service" || started=0
  done
  while read -r id; do
    [[ -n "$id" && -z "${had[$id]:-}" ]] || continue
    added+=("$id")
  done < <(site_containers api; site_containers web)
  for id in "${added[@]}"; do
    case "$(docker inspect --format '{{index .Config.Labels "com.docker.compose.service"}}' "$id" | tr -d '\r')" in
      api) new_api="$id" ;;
      web) new_web="$id" ;;
    esac
    wait_healthy "$id" || started=0
  done
  [[ -n "$new_api" && -n "$new_web" ]] || started=0

  if [[ $started -eq 1 ]]; then
    step "Sending visitors to the new version"
    point_nginx_at "$(container_name "$new_api")" "$(container_name "$new_web")" && site_answers || started=0
  fi
  if [[ $started -eq 0 ]]; then
    echo "The new version did not start; the old one keeps serving. Its logs:" >&2
    [[ -z "$new_api" ]] || docker logs --tail 80 "$new_api" >&2 || true
    [[ -z "$new_web" ]] || docker logs --tail 40 "$new_web" >&2 || true
    point_nginx_at "$(container_name "$old_api")" "$(container_name "$old_web")" || true
    remove_containers "${added[@]}"
    point_nginx_at api web || true
    return 1
  fi

  step "Stopping the old version once its open requests are done"
  # nginx's previous workers may still be handing over their last requests.
  sleep 5
  remove_containers "${before[@]}"
  # Only the new version is left, so the plain service names are right again, also after a restart by hand.
  # If this fails, nginx still names the new containers, which works until the next deploy.
  point_nginx_at api web || echo "nginx keeps the new containers' own names; the site is up." >&2
}
