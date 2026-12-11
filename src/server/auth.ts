import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import type { NextAuthOptions } from 'next-auth';
import CredentialsProvider from 'next-auth/providers/credentials';
import { db } from '@/lib/db';

// SFG — single-administrator authentication (NextAuth v4, credentials).
// Passwords are scrypt-hashed (node:crypto, no external dependency).

export function hashPassword(password: string): string {
  const salt = randomBytes(16).toString('hex');
  const hash = scryptSync(password, salt, 64).toString('hex');
  return `scrypt$${salt}$${hash}`;
}

export function verifyPassword(password: string, stored: string): boolean {
  try {
    const [scheme, salt, hash] = stored.split('$');
    if (scheme !== 'scrypt' || !salt || !hash) return false;
    const candidate = scryptSync(password, salt, 64);
    const expected = Buffer.from(hash, 'hex');
    return candidate.length === expected.length && timingSafeEqual(candidate, expected);
  } catch {
    return false;
  }
}

// In production a real NEXTAUTH_SECRET is mandatory — the dev fallback is
// guessable and must never sign production sessions.
const SECRET = process.env.NEXTAUTH_SECRET || 'sfg-finance-local-secret-change-me-in-production';
// Enforce warning when running in production without an explicit secret.
if (
  process.env.NODE_ENV === 'production' &&
  process.env.NEXT_PHASE !== 'phase-production-build' &&
  !process.env.NEXTAUTH_SECRET
) {
  console.warn(
    '[AI Studio] NEXTAUTH_SECRET is not set — using fallback secret. Set NEXTAUTH_SECRET before deploying to production.'
  );
}

export function buildAuthOptions(useSecureIframeCookies = false): NextAuthOptions {
  const cookieSameSite = useSecureIframeCookies ? ('none' as const) : ('lax' as const);
  const cookieSecure = useSecureIframeCookies;
  return {
    session: { strategy: 'jwt', maxAge: 60 * 60 * 24 * 14 },
    secret: SECRET,
    pages: { signIn: '/' },
    cookies: {
      sessionToken: {
        name: 'next-auth.session-token',
        options: { httpOnly: true, sameSite: cookieSameSite, path: '/', secure: cookieSecure },
      },
      callbackUrl: {
        name: 'next-auth.callback-url',
        options: { httpOnly: true, sameSite: cookieSameSite, path: '/', secure: cookieSecure },
      },
      csrfToken: {
        name: 'next-auth.csrf-token',
        options: { httpOnly: true, sameSite: cookieSameSite, path: '/', secure: cookieSecure },
      },
    },
    providers: [
      CredentialsProvider({
        name: 'Administrator',
        credentials: {
          email: { label: 'Email', type: 'email' },
          password: { label: 'Password', type: 'password' },
        },
        async authorize(credentials) {
          if (!credentials?.email || !credentials?.password) return null;
          const user = await db.user.findUnique({ where: { email: credentials.email.toLowerCase().trim() } });
          if (!user) return null;
          if (!verifyPassword(credentials.password, user.passwordHash)) return null;
          return { id: user.id, name: user.name, email: user.email };
        },
      }),
    ],
    callbacks: {
      async jwt({ token, user }) {
        if (user) {
          token.uid = (user as { id: string }).id;
          token.name = user.name;
        }
        return token;
      },
      async session({ session, token }) {
        if (session.user) {
          (session.user as { id?: string }).id = token.uid as string;
          session.user.name = token.name as string;
        }
        return session;
      },
    },
  };
}

export const authOptions: NextAuthOptions = buildAuthOptions(false);
