FROM node:22-slim AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev

FROM node:22-slim
WORKDIR /app
ENV NODE_ENV=production
COPY --from=deps --chown=node:node /app/node_modules ./node_modules
COPY --chown=node:node bot ./bot
COPY --chown=node:node admin/admin-control.js ./admin/admin-control.js
COPY --chown=node:node package.json ./
RUN mkdir -p /app/tmp/voice && chown node:node /app && chown -R node:node /app/tmp
USER node
CMD ["node", "bot/bot.js"]
