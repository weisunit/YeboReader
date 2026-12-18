FROM node:26-bookworm-slim AS build
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1
RUN npm install --global pnpm@12.29.0
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm install --frozen-lockfile
COPY . .
RUN pnpm build
# Next.js traces the web server but not the separate migration script.
RUN mkdir -p /migration/node_modules && cp -RL node_modules/postgres node_modules/drizzle-orm /migration/node_modules/

FROM node:26-bookworm-slim AS runtime
WORKDIR /app
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 HOSTNAME=0.0.0.0 PORT=3000
COPY --from=build --chown=node:node /app/.next/standalone ./
COPY --from=build /app/.next/static ./.next/static
COPY --from=build /app/public ./public
COPY --from=build /migration /migration
COPY --from=build /app/scripts/db-migrate.mjs /migration/db-migrate.mjs
COPY --from=build /app/drizzle ./drizzle
USER node
EXPOSE 3000
CMD ["sh", "-c", "node /migration/db-migrate.mjs && exec node server.js"]
