import fs from 'node:fs';
import path from 'node:path';
import '@/lib/bigmoney';
import { PrismaClient } from '@prisma/client';

if (!process.env.DATABASE_URL || process.env.DATABASE_URL === 'file:/app/db/custom.db') {
  const dbDir = path.join(process.cwd(), 'db');
  try {
    fs.mkdirSync(dbDir, { recursive: true });
  } catch {
    // ignore in read-only environments
  }
  process.env.DATABASE_URL = `file:${path.join(dbDir, 'custom.db')}`;
}

const globalForPrisma = globalThis as unknown as {
  prisma: PrismaClient | undefined;
};

function createPrismaClient(): PrismaClient {
  try {
    return new PrismaClient({
      log: process.env.NODE_ENV === 'development' ? ['error', 'warn'] : ['error'],
    });
  } catch {
    console.warn('[AI Studio] Database not connected — using mock');
    const noOp = {
      findMany: async () => [],
      findFirst: async () => null,
      findUnique: async () => null,
      count: async () => 0,
      aggregate: async () => ({ _sum: {} }),
      create: async (d: { data?: Record<string, unknown> }) => d?.data ?? {},
      update: async (d: { data?: Record<string, unknown> }) => d?.data ?? {},
      upsert: async (d: { create?: Record<string, unknown> }) => d?.create ?? {},
      delete: async () => ({}),
      deleteMany: async () => ({ count: 0 }),
    };
    return new Proxy({} as PrismaClient, {
      get: (_, prop) => {
        if (prop === '$transaction') {
          return async (fn: (tx: unknown) => Promise<unknown>) =>
            typeof fn === 'function' ? fn(createPrismaClient()) : [];
        }
        return noOp;
      },
    });
  }
}

export const db = globalForPrisma.prisma ?? createPrismaClient();

if (process.env.NODE_ENV !== 'production') globalForPrisma.prisma = db;