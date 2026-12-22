ARG BUILDER_PLATFORM=linux/amd64

FROM --platform=${BUILDER_PLATFORM} node:26-alpine AS base
WORKDIR /app
RUN apk add --no-cache g++ make python3

# Keeps Bun's layer cached when package.json changes but its Bun version doesn't.
FROM base AS bun-version
COPY package.json ./
RUN node -p 'require("./package.json").packageManager' > /bun-version

FROM base AS deps
COPY --from=bun-version /bun-version /bun-version
RUN npm install --global "$(cat /bun-version)"

COPY package.json bun.lock ./
RUN bun install --frozen-lockfile

FROM deps AS builder
COPY . .
RUN bun run build

FROM alpine:3.25 AS runner
WORKDIR /app
ENV NODE_ENV=production

LABEL org.opencontainers.image.source="https://github.com/GabeDuarteM/blocky-ui"

RUN apk add --no-cache nodejs \
  && addgroup --system --gid 1001 nodejs \
  && adduser --system --uid 1001 nextjs

COPY --from=builder /app/public ./public
COPY --from=builder --chown=nextjs:nodejs /app/.next/standalone ./
COPY --from=builder --chown=nextjs:nodejs /app/.next/static ./.next/static

USER nextjs

EXPOSE 3000

ENV PORT=3000
ENV HOSTNAME="0.0.0.0"

CMD ["node", "server.js"]
