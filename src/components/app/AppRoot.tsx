'use client';

import { useEffect } from 'react';
import { MotionConfig } from 'framer-motion';
import { useAppCtx } from '@/store/app-ctx';
import { AppShell } from './AppShell';
import { LoginScreen, SetupWizard } from '../auth/screens';

// SFG — client root. The server component (page.tsx) decides the mode;
// this component renders it and (in app mode) loads the shared context.

export function AppRoot({
  mode,
  session,
}: {
  mode: 'setup' | 'login' | 'app';
  session?: { name: string | null; email: string | null; role: string | null };
}) {
  const loadCtx = useAppCtx((s) => s.load);

  useEffect(() => {
    if (mode === 'app') void loadCtx();
  }, [mode, loadCtx]);

  return (
    <MotionConfig reducedMotion="user">
      {mode === 'setup' ? (
        <SetupWizard />
      ) : mode === 'login' ? (
        <LoginScreen />
      ) : (
        <AppShell
          session={{
            name: session?.name ?? 'SFG',
            email: session?.email ?? null,
            role: session?.role ?? null,
          }}
        />
      )}
    </MotionConfig>
  );
}
