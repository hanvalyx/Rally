# Rally — production image. Used by Render (render.yaml), Railway, Fly.io or plain `docker run`.
#   docker build -t rally .
#   docker run -p 3000:3000 -v rally-data:/data rally
# .dockerignore keeps node_modules, data/ (local DB + uploads), dist/ and .env out of the image.

# ---- build: install everything, build the client, then drop dev dependencies ----
FROM node:26-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY . .
RUN npm run build && npm prune --omit=dev --no-audit --no-fund

# ---- runtime ----
FROM node:26-slim
WORKDIR /app
ENV NODE_ENV=production \
    PORT=3000 \
    DATABASE_PATH=/data/rally.db \
    UPLOAD_DIR=/data/uploads
COPY --from=build /app /app
# /data holds the SQLite database and uploaded images. Mount a persistent disk/volume here,
# otherwise everything is lost whenever the container restarts.
RUN mkdir -p /data
EXPOSE 3000
# The server runs TypeScript directly via Node's built-in type stripping (no build step for it).
CMD ["node", "--disable-warning=ExperimentalWarning", "server/index.ts"]
