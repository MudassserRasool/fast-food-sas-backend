FROM node:24-alpine AS build
WORKDIR /app
RUN npm install --global pnpm@10.26.1
COPY prisma ./prisma
COPY package.json pnpm-lock.yaml ./
RUN pnpm install --frozen-lockfile
COPY . .
RUN pnpm build

FROM node:24-alpine AS production-dependencies
WORKDIR /app
RUN npm install --global pnpm@10.26.1
COPY prisma ./prisma
COPY package.json pnpm-lock.yaml ./
RUN pnpm install --prod --frozen-lockfile

FROM node:24-alpine AS runtime
ENV NODE_ENV=production PORT=3001 STORAGE_PATH=/data/storage
WORKDIR /app
COPY --from=production-dependencies --chown=node:node /app/node_modules ./node_modules
COPY --from=build --chown=node:node /app/dist ./dist
COPY --chown=node:node package.json ./package.json
RUN mkdir -p /app/logs /data/storage /home/node/.ssh \
  && chown -R node:node /app/logs /data /home/node/.ssh \
  && chmod 700 /home/node/.ssh
USER node
EXPOSE 3001
HEALTHCHECK --interval=30s --timeout=3s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:3001/api/v1/health/live').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"
CMD ["node", "dist/main"]
