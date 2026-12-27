# =====================================================================
#  MC 파티 스테이지 — Docker 이미지 (Railway / Fly.io / 자체 서버용)
#  build:  docker build -t mc-party-qr-server .
#  run:    docker run -p 3000:3000 -e HOST_PIN=2580 mc-party-qr-server
# =====================================================================
FROM node:22-alpine

WORKDIR /app
ENV NODE_ENV=production

COPY package*.json ./
RUN npm ci --omit=dev && npm cache clean --force

COPY . .

ENV PORT=3000
EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD wget -qO- http://127.0.0.1:3000/api/health >/dev/null || exit 1

CMD ["node", "server.js"]
