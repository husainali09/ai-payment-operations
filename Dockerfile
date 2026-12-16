# One container: the Express backend serves the API and the built React app.
#   docker build -t payment-ops .
#   docker run -p 3000:3000 --env-file backend/.env -e NODE_ENV=production payment-ops

# ---- 1. Build the frontend (React + Vite) ----
FROM node:22-alpine AS frontend
WORKDIR /app/frontend
COPY frontend/package.json frontend/package-lock.json ./
RUN npm ci
COPY frontend/ ./
RUN npm run build

# ---- 2. Backend with production dependencies only ----
FROM node:22-alpine
ENV NODE_ENV=production
WORKDIR /app/backend
COPY backend/package.json backend/package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY backend/ ./
COPY --from=frontend /app/frontend/dist /app/frontend/dist

# Run as the unprivileged "node" user, not root.
USER node
EXPOSE 3000
# The platform's health check can call /api/health (alive) or /api/ready (database ok).
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s CMD wget -qO- http://localhost:${PORT:-3000}/api/health || exit 1
CMD ["node", "src/server.js"]
