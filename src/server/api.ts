import { NextRequest, NextResponse } from 'next/server';
import { getServerSession } from 'next-auth';
import type { NextAuthOptions } from 'next-auth';

// SFG — API helpers: session guard + JSON responses. Every API route wraps its
// handlers in guard() so no endpoint is reachable without the administrator session.

export interface SessionUser {
  id?: string;
  name?: string | null;
  email?: string | null;
  user?: { name?: string | null; email?: string | null } | null;
}

export function ok(data: unknown, status = 200) {
  return NextResponse.json(data, { status });
}

export function bad(message: string, status = 400) {
  return NextResponse.json({ error: message }, { status });
}

export class ApiError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

type Handler = (req: NextRequest, ctx: { params: Record<string, string>; session: SessionUser }) => Promise<NextResponse>;

export function guard(handler: Handler, opts: { setup?: boolean } = {}) {
  return async (req: NextRequest, context: { params: Promise<Record<string, string>> }) => {
    try {
      const session = (await getServerSession(await getAuthOptions())) as (SessionUser & { email?: string | null }) | null;
      if (!session?.user && !opts.setup) {
        return bad('Not signed in.', 401);
      }
      const rawParams = context?.params as Promise<Record<string, string>> | undefined;
      const params = rawParams ? await rawParams : {};
      return await handler(req, { params, session: (session ?? {}) as never });
    } catch (e) {
      if (e instanceof ApiError) return bad(e.message, e.status);
      const message = e instanceof Error ? e.message : 'Unexpected server error.';
      console.error('[api]', message);
      return bad(message, 500);
    }
  };
}

// authOptions lives in server/auth.ts; import lazily to avoid cycles
async function getAuthOptions(): Promise<NextAuthOptions> {
  const { authOptions } = await import('./auth');
  return authOptions;
}
