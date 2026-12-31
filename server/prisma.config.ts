import 'dotenv/config';
import { defineConfig } from 'prisma/config';

// Migrations use their own login, which may change the schema. The application login may not.
export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: { path: 'prisma/migrations' },
  datasource: { url: process.env.MIGRATION_DATABASE_URL ?? '', shadowDatabaseUrl: process.env.SHADOW_DATABASE_URL },
});
