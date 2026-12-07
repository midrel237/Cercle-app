# ── Build stage ──────────────────────────────────────────────────────────────
FROM node:22-alpine AS builder
WORKDIR /app

# Copier les manifestes du monorepo
COPY package.json package-lock.json ./
COPY packages/ packages/
COPY apps/backend/package.json apps/backend/
COPY apps/mobile/package.json apps/mobile/

# Installer toutes les dépendances (workspaces)
RUN npm ci

# Copier les sources backend
COPY apps/backend/ apps/backend/

# Générer le client Prisma puis compiler
RUN npm --workspace apps/backend run prisma:generate
RUN npm --workspace apps/backend run build

# ── Runtime stage ─────────────────────────────────────────────────────────────
FROM node:22-alpine AS runner
WORKDIR /app

ENV NODE_ENV=production

# Dépendances de prod uniquement
COPY package.json package-lock.json ./
COPY packages/ packages/
COPY apps/backend/package.json apps/backend/
COPY apps/mobile/package.json apps/mobile/

RUN npm ci --omit=dev

# Binaires Prisma compilés pour linux/alpine
COPY --from=builder /app/apps/backend/node_modules/.prisma apps/backend/node_modules/.prisma
COPY --from=builder /app/node_modules/.prisma node_modules/.prisma

# Build NestJS
COPY --from=builder /app/apps/backend/dist apps/backend/dist

# Schéma et migrations Prisma (nécessaires pour prisma migrate deploy)
COPY apps/backend/prisma/ apps/backend/prisma/
COPY apps/backend/prisma.config.ts apps/backend/

# Schéma partagé
COPY packages/ packages/

EXPOSE 3000

# Applique les migrations puis démarre
CMD ["npm", "--workspace", "apps/backend", "run", "start:release"]
