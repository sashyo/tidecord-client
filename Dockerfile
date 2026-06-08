# Tidecord — single image used for both the web tier and the bot worker.
FROM node:22-slim

WORKDIR /app

# Prisma needs openssl on the slim image.
RUN apt-get update \
  && apt-get install -y --no-install-recommends openssl ca-certificates \
  && rm -rf /var/lib/apt/lists/*

# Install deps. Copy prisma schema first so the `prisma generate` postinstall
# has it available.
COPY package*.json ./
COPY prisma ./prisma
RUN npm ci

# App source.
COPY . .

# NEXT_PUBLIC_* are inlined at build time — pass them as build args.
ARG NEXT_PUBLIC_DISCORD_CLIENT_ID
ARG NEXT_PUBLIC_APP_URL
ENV NEXT_PUBLIC_DISCORD_CLIENT_ID=$NEXT_PUBLIC_DISCORD_CLIENT_ID \
    NEXT_PUBLIC_APP_URL=$NEXT_PUBLIC_APP_URL \
    NODE_ENV=production

RUN npm run build

EXPOSE 3000
# Default = web tier. The bot service overrides this with `npm run bot`.
CMD ["npm", "run", "start"]
