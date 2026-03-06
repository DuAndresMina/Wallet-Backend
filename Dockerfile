FROM node:20-alpine AS base
WORKDIR /app
RUN apk add --no-cache openssl libc6-compat

# Stage 1: Dependencies
FROM base AS deps
COPY package*.json ./
RUN npm install

# Stage 2: Development environment
FROM base AS development
COPY --from=deps /app/node_modules ./node_modules
COPY . .
# Generate Prisma client
ENV DATABASE_URL="postgresql://postgres:postgrespassword@db:5432/wallet_personal?schema=public"
RUN ./node_modules/.bin/prisma generate
EXPOSE 3001
CMD ["npm", "run", "dev"]

# Stage 3: Production environment
FROM base AS production
COPY --from=deps /app/node_modules ./node_modules
COPY . .
# Generate Prisma client for production build
ENV DATABASE_URL="postgresql://postgres:postgrespassword@db:5432/wallet_personal?schema=public"
RUN ./node_modules/.bin/prisma generate

# Run securely as non-root user
RUN addgroup -g 1001 -S nodejs && adduser -S backend -u 1001 && \
    chown -R backend:nodejs /app
USER backend

EXPOSE 3001
CMD ["npm", "start"]
