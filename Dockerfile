ARG POSTGRES_IMAGE=postgres:16-bookworm
FROM node:22-bookworm-slim AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev

# The PostgreSQL image brings pg_dump, which must not be older than the server. The default matches docker-compose.yml.
FROM ${POSTGRES_IMAGE}
COPY --from=deps /usr/local/bin/node /usr/local/bin/node
WORKDIR /app
COPY --from=deps /app/node_modules node_modules
COPY package.json ./
COPY backend backend
COPY database database
COPY public public
RUN mkdir -p /backups && chown postgres:postgres /backups
ENV NODE_ENV=production BACKUP_DIR=/backups
USER postgres
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/healthz').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
ENTRYPOINT []
CMD ["node", "backend/server.js"]
