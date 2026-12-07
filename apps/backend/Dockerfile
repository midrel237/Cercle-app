FROM node:22-alpine
WORKDIR /app

ENV NODE_ENV=production

# Manifestes monorepo
COPY package.json package-lock.json ./
COPY packages/ packages/
COPY apps/backend/package.json apps/backend/
COPY apps/mobile/package.json apps/mobile/

# Toutes les dépendances (devDependencies nécessaires pour nest build)
RUN npm ci

# Sources backend
COPY apps/backend/ apps/backend/

# Générer le client Prisma et compiler NestJS
RUN npm --workspace apps/backend run prisma:generate
RUN npm --workspace apps/backend run build

# Vérification : s'assure que app.module.js est bien produit
RUN ls /app/apps/backend/dist/app.module.js

# Supprimer les devDependencies après le build
RUN npm prune --omit=dev

EXPOSE 3000

CMD ["npm", "--workspace", "apps/backend", "run", "start:release"]
