
#!/usr/bin/env bash

set -Eeuo pipefail

export DOCKER_HOST=unix:///var/run/docker.sock
export ICNAI_ENV_FILE=/opt/icnai/config/.env

APP_DIR=/opt/icnai/app

: "${DTOS_NPM_TOKEN:?Missing DTOS_NPM_TOKEN}"
: "${DTOS_NPM_EMAIL:?Missing DTOS_NPM_EMAIL}"

test -s "$ICNAI_ENV_FILE"

# Prevent concurrent deployments
exec 9>/opt/icnai/deploy.lock
flock -n 9 || {
  echo "Another deployment is running"
  exit 1
}

mkdir -p "$APP_DIR"

# Copy source code without local secrets
git archive HEAD | tar -x -C "$APP_DIR"

cd "$APP_DIR"

compose() {
  docker compose \
    --project-name icnai \
    --env-file "$ICNAI_ENV_FILE" \
    --profile local-llm "$@"
}

echo "=== Validate configuration ==="
compose config --quiet

echo "=== Build application ==="
compose build backend worker frontend

echo "=== Start infrastructure ==="
compose up -d --no-recreate --wait \
  db redis ollama

echo "=== Prepare Ollama models ==="

ensure_model() {
  if compose exec -T ollama ollama show "$1" >/dev/null 2>&1; then
    echo "Model already installed: $1"
  else
    compose exec -T ollama ollama pull "$1"
  fi
}

ensure_model nomic-embed-text:latest
ensure_model qwen3:4b-instruct-2507-q4_K_M
ensure_model qwen3.5:4b-q4_K_M

echo "=== Prisma migrations ==="
compose run --rm --no-deps backend \
  pnpm exec prisma migrate deploy

echo "=== TypeGraph deployment ==="
compose run --rm --no-deps backend \
  node dist/src/scripts/deploy-typegraph.js

echo "=== Deploy application ==="
compose up -d --no-build --wait \
  --wait-timeout 240 \
  backend worker frontend

echo "=== Health check ==="
compose ps

echo "=== Deployment completed ==="
