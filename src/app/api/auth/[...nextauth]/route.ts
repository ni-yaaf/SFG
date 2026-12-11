import NextAuth from 'next-auth';
import type { NextRequest } from 'next/server';
import { buildAuthOptions } from '@/server/auth';

async function handler(req: NextRequest, context: { params: Promise<{ nextauth: string[] }> }) {
  const forwardedProto = req.headers.get('x-forwarded-proto')?.split(',')[0]?.trim();
  const forwardedHost = req.headers.get('x-forwarded-host')?.split(',')[0]?.trim() || req.headers.get('host');
  const isHttps = forwardedProto === 'https' || req.nextUrl.protocol === 'https:' || (process.env.APP_URL?.startsWith('https://') ?? false);
  process.env.AUTH_TRUST_HOST = '1';
  if (!process.env.NEXTAUTH_URL || process.env.NEXTAUTH_URL.includes('your-app.up.railway.app')) {
    if (process.env.APP_URL) {
      process.env.NEXTAUTH_URL = process.env.APP_URL;
    } else if (forwardedHost) {
      process.env.NEXTAUTH_URL = `${isHttps ? 'https' : 'http'}://${forwardedHost}`;
    }
  }
  return NextAuth(req as never, context as never, buildAuthOptions(isHttps));
}

export { handler as GET, handler as POST };
