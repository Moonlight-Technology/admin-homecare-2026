#!/usr/bin/env bash
set -Eeuo pipefail
revision=${SSH_ORIGINAL_COMMAND:-}
if [[ ! "$revision" =~ ^[0-9a-f]{40}$ ]]; then
    echo 'Expected exactly one 40-character commit SHA.' >&2
    exit 2
fi
cd /opt/nakes-admin
export API_IMAGE="ghcr.io/moonlight-technology/nakes-admin-api:$revision"
export WEB_IMAGE="ghcr.io/moonlight-technology/nakes-admin-web:$revision"
compose() { docker compose --project-name nakes-admin -f compose.yml "$@"; }
compose pull api notification-worker web
compose up -d --wait postgres
compose run --rm --no-deps api pnpm --filter @nakes/api prisma:deploy
compose up -d --wait api notification-worker web
