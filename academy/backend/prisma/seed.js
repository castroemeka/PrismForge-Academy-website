import 'dotenv/config';
import bcrypt from 'bcryptjs';
import { PrismaClient } from '@prisma/client';
const db = new PrismaClient();
// Prices are in kobo. These are placeholders: set your real fees.
for (const [slug, name] of [['frontend','Frontend Web Development'],['backend','Backend Web Development'],['data','Data Analysis'],['cyber','Cybersecurity'],['ai','AI Automation & Engineering'],['devops','DevOps Engineering']])
  await db.program.upsert({ where: { slug }, update: {}, create: { slug, name, fullPrice: 13500000, installment: 5000000 } });
await db.program.updateMany({ where: { slug: 'fullstack' }, data: { visible: false } });
await db.cohort.upsert({ where: { name: 'Cohort 1' }, update: {}, create: { name: 'Cohort 1', startDate: new Date('2027-02-01') } });
const email = process.env.ADMIN_EMAIL.toLowerCase();
await db.user.upsert({ where: { email }, update: {}, create: { email, name: 'Admin', role: 'ADMIN', password: await bcrypt.hash(process.env.ADMIN_PASSWORD, 12) } });
await db.$disconnect();
