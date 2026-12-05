#!/bin/sh
# Container start: apply migrations, seed missing data, start the server.
set -e

echo "[entrypoint] applying database migrations"
./node_modules/.bin/prisma migrate deploy

echo "[entrypoint] seeding (creates only what is missing)"
node dist/prisma/seed.js

echo "[entrypoint] starting server"
exec node dist/src/index.js
