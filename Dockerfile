FROM node:22-alpine AS builder

WORKDIR /app

COPY package*.json ./
# npm ci installiert exakt die Versionen aus package-lock.json (reproduzierbar, keine ungeprüften Updates)
RUN npm ci --omit=dev

FROM node:22-alpine

WORKDIR /app

COPY --from=builder /app/node_modules ./node_modules

COPY . .

RUN rm -rf node_modules/.cache

EXPOSE 3000

CMD ["node", "server.js"]
