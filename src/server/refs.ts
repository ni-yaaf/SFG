import type { Prisma } from '@prisma/client';

// SFG — atomic reference counters (JE-2026-00001, TX-2026-00002, ...)

type Client = Prisma.TransactionClient;

export async function nextRef(
  tx: Client,
  kind: string,
  date: Date,
  width = 5
): Promise<string> {
  const year = date.getFullYear();
  const key = `${kind}:${year}`;
  const row = await tx.counter.upsert({
    where: { key },
    create: { key, value: 1 },
    update: { value: { increment: 1 } },
  });
  return `${kind}-${year}-${String(row.value).padStart(width, '0')}`;
}
