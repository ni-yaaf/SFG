import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';

// SFG — encryption at rest for API keys stored in the database
// (currently: the Gemini key in Settings).
//
// AES-256-GCM, key = sha256(NEXTAUTH_SECRET) — the same secret NextAuth
// already requires in production. A dedicated APP_ENCRYPTION_KEY can override
// it. Stored format: enc:v1:<iv b64>:<authTag b64>:<ciphertext b64>.
//
// Note for restores: an encrypted key can only be decrypted on a deployment
// with the SAME secret. Restoring a backup to a fresh deployment with a new
// secret requires re-entering the key once (Settings → AI analyst).

const PREFIX = 'enc:v1:';

function encryptionKey(): Buffer {
  const base = process.env.APP_ENCRYPTION_KEY || process.env.NEXTAUTH_SECRET || 'sfg-finance-local-secret-change-me-in-production';
  return createHash('sha256').update(base).digest();
}

export function isEncryptedSecret(value: string): boolean {
  return value.startsWith(PREFIX);
}

export function encryptSecret(plain: string): string {
  if (!plain) return '';
  if (isEncryptedSecret(plain)) return plain; // already encrypted — keep as-is
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', encryptionKey(), iv);
  const ct = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${PREFIX}${iv.toString('base64')}:${tag.toString('base64')}:${ct.toString('base64')}`;
}

export function decryptSecret(stored: string): string {
  if (!stored) return '';
  if (!isEncryptedSecret(stored)) return stored; // legacy plaintext — caller re-encrypts
  try {
    const [ivB64, tagB64, ctB64] = stored.slice(PREFIX.length).split(':');
    const decipher = createDecipheriv('aes-256-gcm', encryptionKey(), Buffer.from(ivB64, 'base64'));
    decipher.setAuthTag(Buffer.from(tagB64, 'base64'));
    return Buffer.concat([decipher.update(Buffer.from(ctB64, 'base64')), decipher.final()]).toString('utf8');
  } catch {
    throw new Error(
      'The stored API key could not be decrypted (the deployment secret changed). Re-enter the key in Settings → AI analyst.'
    );
  }
}
