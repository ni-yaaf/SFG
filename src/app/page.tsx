import { getServerSession } from 'next-auth';
import { db } from '@/lib/db';
import { authOptions } from '@/server/auth';
import { AppRoot } from '@/components/app/AppRoot';

// SFG — the single user-visible route. Server-side gate:
//  - no administrator yet → first-run setup wizard
//  - no session → sign-in
//  - session → the application shell

// This page depends on the DB and the active session — never prerender/cache it.
export const dynamic = 'force-dynamic';

export default async function Page() {
  const userCount = await db.user.count();
  if (userCount === 0) {
    return <AppRoot mode="setup" />;
  }
  const session = await getServerSession(authOptions);
  if (!session?.user) {
    return <AppRoot mode="login" />;
  }
  // The identity shown in the UI comes from the account record, not the JWT,
  // so a name/role update appears without waiting for a fresh sign-in.
  const account = session.user.email
    ? await db.user.findUnique({ where: { email: session.user.email }, select: { name: true, role: true } })
    : null;
  return (
    <AppRoot
      mode="app"
      session={{
        name: account?.name ?? session.user?.name ?? null,
        email: session.user?.email ?? null,
        role: account?.role ?? null,
      }}
    />
  );
}
