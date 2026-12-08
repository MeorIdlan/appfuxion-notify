import { PrismaPg } from '@prisma/adapter-pg';

import { PrismaClient } from '../src/generated/prisma/client.js';
import { databaseUrl } from '../src/database/database-url.js';

const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: databaseUrl() }) });

const tenants = [
  {
    slug: 'acme-airlines',
    name: 'Acme Airlines',
    timezone: 'Asia/Kuala_Lumpur',
    monthlyMessageLimit: 5_000_000,
    remainingCredits: 480_000,
  },
  {
    slug: 'northwind-retail',
    name: 'Northwind Retail',
    timezone: 'Europe/London',
    monthlyMessageLimit: 1_000_000,
    remainingCredits: 90_000,
  },
];

for (const tenant of tenants) {
  await prisma.tenant.upsert({
    where: { slug: tenant.slug },
    create: tenant,
    update: {
      name: tenant.name,
      timezone: tenant.timezone,
      monthlyMessageLimit: tenant.monthlyMessageLimit,
      remainingCredits: tenant.remainingCredits,
    },
  });
  console.log(`seeded tenant ${tenant.slug}`);
}

await prisma.$disconnect();
