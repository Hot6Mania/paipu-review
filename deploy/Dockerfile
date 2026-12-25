# Multi-stage static image for paipu-review
# Note: Build public/prism/prism_wasm.wasm and public/mikiri/mikiri.wasm beforehand
#       (or use the prebuilt files in public/).

FROM node:22-alpine AS builder
WORKDIR /app
COPY package.json package-lock.json* ./
RUN npm ci
COPY . .
RUN npm run build

FROM caddy:2-alpine
COPY --from=builder /app/dist /srv/paipu-review/dist
COPY deploy/Caddyfile /etc/caddy/Caddyfile
EXPOSE 80 443
