# SFG Finance & Operations — production image
# Next.js (standalone) + Prisma + SQLite, all data under the mounted volume /app/db
#
# Build:  docker build -t sfg-finance .
# Run:    docker run -p 3000:3000 -v sfg-data:/app/db \
#           -e NEXTAUTH_SECRET=<random-32+-chars> \
#           -e NEXTAUTH_URL=https://your-domain \
#           -e GEMINI_API_KEY=<optional> \
#           sfg-finance

# ---------- build stage (bun for fast installs; debian glibc matches runtime) ----------
FROM oven/bun:1 AS build
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1

COPY package.json bun.lock ./
RUN bun install --frozen-lockfile

COPY prisma ./prisma
COPY public ./public
COPY src ./src
COPY next.config.ts tsconfig.json tailwind.config.ts postcss.config.mjs components.json eslint.config.mjs ./

# generate the Prisma client, then build against a throwaway DB so that
# build-time renders never touch real data
RUN bunx prisma generate
ENV DATABASE_URL=file:/tmp/build.db
RUN bun run build

# ---------- runtime stage ----------
FROM node:22-slim
WORKDIR /app
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    DATABASE_URL=file:/app/db/custom.db \
    PORT=3000

# openssl for the Prisma engine
RUN apt-get update \
 && apt-get install -y --no-install-recommends openssl \
 && rm -rf /var/lib/apt/lists/*

# standalone server + traced node_modules (+ static & public copied by the build script)
COPY --from=build /app/.next/standalone ./

# Prisma CLI + engines + schema so the container can create the DB schema
# inside the (initially empty) volume on first boot — no-op on later boots
COPY --from=build /app/node_modules/prisma ./node_modules/prisma
COPY --from=build /app/node_modules/@prisma/engines ./node_modules/@prisma/engines
COPY --from=build /app/node_modules/.bin ./node_modules/.bin
COPY prisma ./prisma

# /app/db is the persistent volume: SQLite database + uploaded documents
RUN mkdir -p /app/db
VOLUME /app/db

EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/api/auth/providers').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["sh", "-c", "./node_modules/.bin/prisma db push --skip-generate --accept-data-loss && node server.js"]
