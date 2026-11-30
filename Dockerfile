# syntax=docker/dockerfile:1.7
FROM node:22-bookworm-slim AS build
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends openssl && rm -rf /var/lib/apt/lists/*
RUN corepack enable && corepack prepare pnpm@10.10.0 --activate
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml .npmrc ./
COPY front/package.json ./front/package.json
RUN --mount=type=secret,id=dtos_npm_token,required=true \
    --mount=type=secret,id=dtos_npm_email,required=true \
    set -eu; \
    export DTOS_NPM_TOKEN="$(cat /run/secrets/dtos_npm_token)"; \
    export DTOS_NPM_EMAIL="$(cat /run/secrets/dtos_npm_email)"; \
    pnpm install --frozen-lockfile
COPY prisma ./prisma
RUN pnpm exec prisma generate
COPY tsconfig.json tsconfig.build.json ./
COPY src ./src
COPY scripts ./scripts
COPY test ./test
RUN pnpm run build:be

FROM node:22-bookworm-slim
ENV NODE_ENV=production API_HOST=0.0.0.0
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends openssl && rm -rf /var/lib/apt/lists/*
RUN corepack enable && corepack prepare pnpm@10.10.0 --activate
COPY --from=build /app/package.json /app/pnpm-lock.yaml /app/pnpm-workspace.yaml /app/.npmrc ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY --from=build /app/prisma ./prisma
COPY --from=build /app/src ./src
RUN mkdir -p /app/.sitepilot-data/uploads && \
    chown -R node:node /app/.sitepilot-data
USER node
EXPOSE 3220
CMD ["node", "dist/src/main.js"]
