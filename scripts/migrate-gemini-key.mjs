#!/usr/bin/env bun
// SFG ops — one-time migration: encrypt a legacy plaintext Gemini key at rest.
// Never prints the key value. Uses the app's own cipher (src/lib/secure-store.ts)
// so the stored format is byte-identical to what Settings → AI analyst saves.
import { PrismaClient } from '@prisma/client';
import { encryptSecret, isEncryptedSecret } from '../src/lib/secure-store.ts';

const db = new PrismaClient();
const s = await db.settings.findUnique({ where: { id: 'main' } });
const key = s?.geminiApiKey ?? '';
if (!key) {
  console.log('no key stored — nothing to do');
} else if (isEncryptedSecret(key)) {
  console.log(`already encrypted (stored len ${key.length}) — nothing to do`);
} else {
  const enc = encryptSecret(key);
  await db.settings.update({ where: { id: 'main' }, data: { geminiApiKey: enc } });
  console.log(`MIGRATED: plaintext key (len ${key.length}) -> AES-256-GCM at rest (stored len ${enc.length}). Value never printed.`);
}
await db.$disconnect();
