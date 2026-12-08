// Prisma CLI and migration configuration (Prisma 7).
// The runtime client reads DATABASE_URL from the environment through Nest.
import 'dotenv/config';

import { defineConfig } from 'prisma/config';

const DEFAULT_DATABASE_URL = 'postgresql://notify:notify@localhost:55432/notify';

export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: {
    path: 'prisma/migrations',
    seed: 'tsx prisma/seed.ts',
  },
  datasource: {
    url: process.env.DATABASE_URL ?? DEFAULT_DATABASE_URL,
  },
});
