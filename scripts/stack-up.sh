#!/bin/sh
# Bring up the local dev stack, idempotently: services that are
# already up are left alone.
#
#   sh scripts/stack-up.sh                  # everything: postgres s3 mailpit
#   sh scripts/stack-up.sh postgres s3      # just the named services
#
# Postgres runs as a docker (colima) container — the only stack service the
# docker registry reachable from this machine actually hosts. The S3
# stand-in (SeaweedFS) and Mailpit run natively: seaweedfs as a nohup'd
# binary, mailpit as a brew service. Credentials come from the repo-root
# .env (sourced and exported below). Nothing in this file is production.
#
# ARCULA_STACK_EXTERNAL=1 says the services are already running somewhere
# this script does not own — CI starts all three from docker-compose.ci.yml.
# It then waits for the usual addresses and starts nothing.

set -eu

ROOT=$(cd "$(dirname "$0")/.." && pwd)
export ROOT
. "$ROOT/scripts/services.sh"

if [ "$ENV_FILE" != "$ROOT/.env" ]; then
  echo "env: borrowing $ENV_FILE (the stack belongs to the main checkout)"
fi

require_env_file

if [ $# -eq 0 ] || { [ $# -eq 1 ] && [ "$1" = all ]; }; then
  WANT="$STACK_SERVICES"
else
  validate_services "$STACK_SERVICES" "$@"
fi

set -a
. "$ENV_FILE"
set +a

# Readiness has two stages. The HTTP-root check is the fast pre-check: it
# proves the S3 gateway answers, not that it can store an object. The probe
# below is the readiness verdict — a put, read-back and delete through the
# API's own client (apps/api/src/storage.ts), so a gateway with no writable
# volume, a stale advertised address or a lost s3.leader lock fails here
# rather than as a wall of timeouts in the suites.
#
# Both stages ask the same endpoint: S3_ENDPOINT is the application's own
# value, and the default keeps the root check usable before the environment
# is read.
S3_ENDPOINT=${S3_ENDPOINT:-http://127.0.0.1:9000}
S3_PROBE="curl -s --noproxy \"*\" -o /dev/null --max-time 2 -w \"%{http_code}\" \"${S3_ENDPOINT%/}/\" | grep -q 200"
MAILPIT_PROBE="node \"$ROOT/scripts/port-open.js\" 1025"

# The same failure block the probe prints, for a check that fails before
# object I/O can be attempted. Keeping it in the probe script means the
# endpoint, bucket, log and restart recipe have one home.
fail_storage() {
  STACK_S3_LOG="$STACK_STATE/logs/seaweedfs.log" \
    bun "$ROOT/scripts/storage-probe.ts" --report "$1"
}

# Wait for the S3 gateway's HTTP root without claiming storage is ready: the
# object-I/O probe is the only thing that may print that word.
wait_s3_http() {
  if wait_until "$S3_PROBE" "$1"; then
    return 0
  fi
  fail_storage "no HTTP answer at ${S3_ENDPOINT%/}/ after ${1}s"
}

# The object-I/O verdict, and the only success line that says ready. Bun is
# already required by the repository; the API's storage module reads the same
# sourced environment this script exported above.
probe_storage() {
  STACK_S3_LOG="$STACK_STATE/logs/seaweedfs.log" \
    bun "$ROOT/scripts/storage-probe.ts"
}

# SeaweedFS starts with no buckets and the suites write objects, so the S3
# service is not usable until one exists. The name and endpoint are the
# application's own values from the sourced environment. A 409 is "already
# owned", which a re-run answers; anything else means the stack is not what
# this checkout expects.
ensure_bucket() {
  bucket=${S3_BUCKET:-arcula}
  endpoint=${S3_ENDPOINT:-http://127.0.0.1:9000}
  case "$(curl -s --noproxy "*" -o /dev/null --max-time 5 -w "%{http_code}" -X PUT "${endpoint%/}/$bucket")" in
    200) echo "s3: created bucket $bucket" ;;
    409) echo "s3: bucket $bucket already exists" ;;
    *)
      fail_storage "could not ensure bucket $bucket at $endpoint"
      return 1
      ;;
  esac
}

# The external mode's contract is the address, not how the process got there:
# the suites reach every service on the ports below, and a service missing
# from the runner fails the wait rather than being silently started as a
# second stack. Nothing is started (or later stopped) here.
if [ "${ARCULA_STACK_EXTERNAL:-}" = "1" ]; then
  for s in $WANT; do
    case "$s" in
      postgres) wait_ready "node \"$ROOT/scripts/port-open.js\" 5432" 60 postgres ;;
      s3) wait_s3_http 60; ensure_bucket; probe_storage ;;
      mailpit) wait_ready "$MAILPIT_PROBE" 60 mailpit ;;
    esac
  done
  echo "stack up (external): $WANT"
  exit 0
fi

ensure_postgres() {
  if docker-compose exec -T postgres pg_isready -U arcula -d arcula >/dev/null 2>&1; then
    echo "postgres: already up (5432)"
    return 0
  fi
  echo "postgres: starting (docker container)..."
  docker-compose up -d postgres
  wait_ready 'docker-compose exec -T postgres pg_isready -U arcula -d arcula' 60 postgres
}

ensure_s3() {
  # Unauthenticated SeaweedFS answers the S3 ListAllMyBuckets request at
  # the service root — 200 means the S3 API is up. It is only the pre-check;
  # `probe_storage` below asks whether an object can pass through.
  if sh -c "$S3_PROBE" 2>/dev/null; then
    echo "s3 (SeaweedFS): already up (9000)"
  else
    WEED_BIN=$(command -v weed) || {
      echo "seaweedfs: not installed — run: brew install seaweedfs" >&2
      return 1
    }
    echo "s3 (SeaweedFS): starting (native binary)..."
    mkdir -p "$STACK_STATE/seaweedfs" "$STACK_STATE/logs"
    # Everything is pinned to loopback: `-ip` is the address the master
    # advertises for the volume server, so a DHCP change cannot leave the S3
    # gateway dialling the machine's previous LAN address (the old failure:
    # GetObject answers 500 InternalError until the stack is restarted).
    # -volume.port: 8080 is often already taken on a dev machine, so the
    # volume server binds 8090 — only the S3 API on 9000 is used here.
    nohup "$WEED_BIN" server -dir="$STACK_STATE/seaweedfs" -s3 \
      -ip 127.0.0.1 -ip.bind 127.0.0.1 \
      -s3.ip.bind 127.0.0.1 -s3.port 9000 \
      -volume.port 8090 \
      >"$STACK_STATE/logs/seaweedfs.log" 2>&1 &
    echo $! >"$STACK_STATE/seaweedfs.pid"
    wait_s3_http 30
  fi
  ensure_bucket
  probe_storage
}

ensure_mailpit() {
  if sh -c "$MAILPIT_PROBE" 2>/dev/null; then
    echo "mailpit: already up (1025 SMTP / 8025 UI)"
    return 0
  fi
  command -v mailpit >/dev/null 2>&1 || {
    echo "mailpit: not installed — run: brew install mailpit" >&2
    return 1
  }
  echo "mailpit: starting (brew service)..."
  brew services start mailpit
  wait_ready "$MAILPIT_PROBE" 30 mailpit
}

for s in $WANT; do
  case "$s" in
    postgres) ensure_postgres ;;
    s3)       ensure_s3 ;;
    mailpit)  ensure_mailpit ;;
  esac
done
echo "stack up: $WANT"
