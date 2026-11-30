# syntax=docker/dockerfile:1.7

FROM node:22-bookworm-slim AS build

WORKDIR /app

RUN corepack enable && \
    corepack prepare pnpm@10.10.0 --activate

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml .npmrc ./
COPY front/package.json ./front/package.json

RUN --mount=type=secret,id=dtos_npm_token,required=false \
    set -eu; \
    if [ -s /run/secrets/dtos_npm_token ]; then \
      export DTOS_NPM_TOKEN="$(cat /run/secrets/dtos_npm_token)"; \
    fi; \
    pnpm install --frozen-lockfile

COPY front ./front

RUN pnpm --dir front run build

FROM nginx:alpine

COPY front/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/front/dist /usr/share/nginx/html

EXPOSE 80

CMD ["nginx", "-g", "daemon off;"]
