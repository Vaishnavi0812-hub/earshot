# Earshot: one container serving the API, the Twilio webhooks, the Conversation Relay
# WebSocket and the web app. Data lives in /data: mount a volume there to keep it
# (docker run -v earshot-data:/data ...), or use EARSHOT_SEED on hosts without disks.

FROM node:22-slim AS build
WORKDIR /app
COPY server/package.json server/package-lock.json server/
COPY web/package.json web/package-lock.json web/
RUN npm ci --prefix server && npm ci --prefix web
COPY server server
COPY web web
RUN npm run build --prefix web \
 && npm run build --prefix server \
 && npm prune --omit=dev --prefix server

FROM node:22-slim
ENV NODE_ENV=production \
    PORT=8080 \
    DATABASE_PATH=/data/earshot.db \
    WEB_DIST_DIR=/app/web/dist \
    NODE_NO_WARNINGS=1
WORKDIR /app/server
COPY --from=build /app/server/package.json ./package.json
COPY --from=build /app/server/node_modules ./node_modules
COPY --from=build /app/server/dist ./dist
COPY --from=build /app/web/dist /app/web/dist
RUN mkdir -p /data && chown node:node /data
USER node
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||8080)+'/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "dist/index.js"]
