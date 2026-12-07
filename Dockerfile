FROM node:20-bookworm-slim

WORKDIR /app
ENV NODE_ENV=production

# build tools only in case better-sqlite3 has no prebuilt binary for this platform
RUN apt-get update && apt-get install -y --no-install-recommends python3 make g++ && rm -rf /var/lib/apt/lists/*

COPY package.json package-lock.json* ./
RUN npm install --omit=dev --no-audit --no-fund

COPY . .

ENV PORT=3000 DB_PATH=/app/data/calldesk.db
VOLUME ["/app/data"]
EXPOSE 3000
CMD ["node", "server.js"]
