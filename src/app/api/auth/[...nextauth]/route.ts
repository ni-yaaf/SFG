import NextAuth from 'next-auth';
import type { NextRequest } from 'next/server';
import { buildAuthOptions } from '@/server/auth';

async function handler(req: NextRequest, context: { params: Promise<{ nextauth: string[] }> }) {
  const forwardedProto = req.headers.get('x-forwarded-proto');
  const isHttps = forwardedProto === 'https' || req.nextUrl.protocol === 'https:';
  return NextAuth(req as never, context as never, buildAuthOptions(isHttps));
}

export { handler as GET, handler as POST };
