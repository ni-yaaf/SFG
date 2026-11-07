// Store the Gemini API key + current model in Settings — now ENCRYPTED at rest.
// The key is NEVER hardcoded here: pass it as argv[2] or the GEMINI_API_KEY env
// var (or just use Settings → AI analyst in the app, which does the same).
// Usage: GEMINI_API_KEY=... bun scripts/save-gemini-key.mjs
//        bun scripts/save-gemini-key.mjs <key>
import { PrismaClient } from '@prisma/client'
import { encryptSecret } from '../src/lib/secure-store.ts'

const KEY = (process.argv[2] ?? process.env.GEMINI_API_KEY ?? '').trim()
if (!KEY) {
  console.error('No key provided. Usage: GEMINI_API_KEY=... bun scripts/save-gemini-key.mjs (or set it in Settings → AI analyst in the app).')
  process.exit(1)
}

const db = new PrismaClient()
const stored = encryptSecret(KEY) // AES-256-GCM at rest, like the app itself
await db.settings.update({
  where: { id: 'main' },
  data: { geminiApiKey: stored, geminiModel: 'gemini-flash-latest' },
})
const s = await db.settings.findUnique({ where: { id: 'main' } })
console.log('provider:', s.aiProvider)
console.log('geminiModel:', s.geminiModel)
console.log('key stored: encrypted (enc:v1:…, len', s.geminiApiKey.length, ') — value never printed')
await db.$disconnect()
