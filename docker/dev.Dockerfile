# syntax=docker/dockerfile:1.7
# One image for api and web: the repo is bind-mounted and node_modules live in named volumes this
# seeds on first start.
ARG NODE_IMAGE=node:22.22-alpine

FROM ${NODE_IMAGE}

ENV PNPM_HOME=/pnpm \
    PATH=/pnpm:$PATH

# Inotify does not reliably cross a bind mount; watchers poll instead.
ENV CHOKIDAR_USEPOLLING=true \
    WATCHPACK_POLLING=true

# The app-version test counts commits in the bind-mounted repo, which the host user owns.
RUN apk add --no-cache git && git config --system --add safe.directory /repo

RUN corepack enable

WORKDIR /repo

COPY pnpm-lock.yaml pnpm-workspace.yaml .npmrc package.json ./
COPY packages/shared/package.json packages/shared/
COPY packages/image/package.json packages/image/
COPY packages/ui/package.json packages/ui/
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/

RUN pnpm install --frozen-lockfile

COPY docker/dev-api.sh docker/dev-web.sh docker/api-healthcheck.js /usr/local/bin/
RUN chmod +x /usr/local/bin/dev-api.sh /usr/local/bin/dev-web.sh

EXPOSE 3000 5173

CMD ["dev-api.sh"]
