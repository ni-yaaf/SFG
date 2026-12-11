'use client';

import { useState } from 'react';
import { signIn } from 'next-auth/react';
import { toast } from 'sonner';
import { AnimatePresence, motion } from 'framer-motion';
import { api } from '@/lib/api-client';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { BrandMark, MoneyInput, centsOf } from '@/components/shared';
import authBackdrop from '@/assets/images/auth_maritime_harbor_1796998729905.jpg';
import { BookCheck, Eye, EyeOff, Landmark, Loader2, ShieldCheck, Ship } from 'lucide-react';

// SFG — first-run setup wizard + sign-in. No default credentials are ever
// shipped; the administrator account is created here.

function AuthBackdrop({ children }: { children: React.ReactNode }) {
  const [imgFailed, setImgFailed] = useState(false);

  return (
    <div className="grid min-h-screen bg-background lg:grid-cols-[1.08fr_1fr]">
      <div className="relative hidden flex-col justify-between overflow-hidden border-r border-sidebar-border bg-[#0A1324] p-10 text-sidebar-foreground lg:flex">
        {!imgFailed ? (
          <img
            src={authBackdrop.src}
            alt="Saimaa Family Group coastal maritime headquarters at twilight"
            referrerPolicy="no-referrer"
            onError={() => setImgFailed(true)}
            className="pointer-events-none absolute inset-0 h-full w-full object-cover opacity-55"
          />
        ) : null}
        <div
          className="pointer-events-none absolute inset-0"
          style={{
            background:
              'linear-gradient(180deg, rgba(10,19,36,0.78) 0%, rgba(10,19,36,0.52) 45%, rgba(10,19,36,0.92) 100%)',
          }}
        />

        <motion.div
          initial={{ opacity: 0, y: -6 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.35, ease: [0.16, 1, 0.3, 1] }}
          className="relative flex items-center gap-3.5"
        >
          <BrandMark size="lg" />
          <div>
            <p className="text-base font-semibold tracking-tight text-white">Saimaa Family Group</p>
            <p className="text-xs text-slate-300/80">Velidhoo, Noonu Atoll · Maldives</p>
          </div>
        </motion.div>

        <motion.div
          initial={{ opacity: 0, y: 10 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.4, delay: 0.06, ease: [0.16, 1, 0.3, 1] }}
          className="relative max-w-lg space-y-6"
        >
          <div className="space-y-3">
            <p className="text-xs font-semibold tracking-wide text-[color:var(--gold)]">Corporate Treasury &amp; Fishery Operations</p>
            <h2 className="text-3xl font-semibold leading-tight tracking-tight text-balance text-white">
              Every catch, shipment, and settlement reconciled to the double-entry ledger.
            </h2>
            <p className="text-sm leading-relaxed text-slate-200/85">
              Purpose-built for island fishery operations and wholesale trade—unifying plain-language daily entry with full MVR/USD financial statements, inventory costing, and consignment tracking.
            </p>
          </div>

          <div className="divide-y divide-white/10 rounded-xl border border-white/15 bg-[#0D182D]/80 backdrop-blur-md">
            <div className="flex items-start gap-3 p-4">
              <BookCheck className="mt-0.5 h-4 w-4 shrink-0 text-[color:var(--gold)]" />
              <div>
                <p className="text-xs font-semibold text-white">Verified double-entry books</p>
                <p className="mt-0.5 text-xs text-slate-300/80">Every operational form posts balanced debits and credits automatically.</p>
              </div>
            </div>
            <div className="flex items-start gap-3 p-4">
              <Ship className="mt-0.5 h-4 w-4 shrink-0 text-[color:var(--gold)]" />
              <div>
                <p className="text-xs font-semibold text-white">Catch-to-settlement traceability</p>
                <p className="mt-0.5 text-xs text-slate-300/80">Weighted-average fish inventory, Malé agent consignments, and receivables.</p>
              </div>
            </div>
            <div className="flex items-start gap-3 p-4">
              <Landmark className="mt-0.5 h-4 w-4 shrink-0 text-[color:var(--gold)]" />
              <div>
                <p className="text-xs font-semibold text-white">Multi-currency treasury &amp; loans</p>
                <p className="mt-0.5 text-xs text-slate-300/80">MVR and USD bank books, statement matching, and principal/interest schedules.</p>
              </div>
            </div>
          </div>
        </motion.div>

        <p className="relative text-xs text-slate-300/65">SFG Finance &amp; Operations · Private corporate ledger</p>
      </div>

      <div className="flex items-center justify-center p-4 sm:p-8">{children}</div>
    </div>
  );
}

const SETUP_STEPS = ['Administrator', 'Company', 'Accounts', 'Sample data'];

export function SetupWizard() {
  const [step, setStep] = useState(0);
  const [busy, setBusy] = useState(false);
  const [admin, setAdmin] = useState({ name: '', email: '', password: '', confirm: '' });
  const [company, setCompany] = useState({ name: 'Saimaa Family Group', address: 'Velidhoo, Noonu Atoll, Maldives', phone: '', email: '' });
  const [accounts, setAccounts] = useState<
    { name: string; type: 'CASH' | 'BANK'; bankName: string; accountNo: string; opening: string; currency: 'MVR' | 'USD'; openingRate: string }[]
  >([
    { name: 'Cash on Hand', type: 'CASH', bankName: '', accountNo: '', opening: '', currency: 'MVR', openingRate: '' },
    { name: 'BML — Main Account', type: 'BANK', bankName: 'Bank of Maldives', accountNo: '', opening: '', currency: 'MVR', openingRate: '' },
  ]);
  const [loadDemo, setLoadDemo] = useState(false);

  const valid0 = admin.name.trim().length >= 2 && /.+@.+\..+/.test(admin.email) && admin.password.length >= 8 && admin.password === admin.confirm;

  const rateBpOf = (v: string): number | null => {
    const p = parseFloat(String(v).replace(/[,\s]/g, ''));
    if (!isFinite(p) || p <= 0) return null;
    return Math.round(p * 10000);
  };
  const invalidUsdOpening = accounts.find(
    (a) => a.currency === 'USD' && (centsOf(a.opening) ?? 0) > 0 && (() => { const r = rateBpOf(a.openingRate); return r == null || r < 10000 || r > 1000000; })()
  );

  const submit = async () => {
    if (invalidUsdOpening) {
      toast.error(`“${invalidUsdOpening.name}”: enter the exchange rate used for the USD opening balance (MVR per 1 USD, e.g. 15.42).`);
      return;
    }
    setBusy(true);
    try {
      const payload = {
        admin: { name: admin.name.trim(), email: admin.email.trim(), password: admin.password },
        company,
        accounts: accounts
          .filter((a) => a.name.trim())
          .map((a) => ({
            name: a.name.trim(),
            type: a.type,
            bankName: a.bankName.trim(),
            accountNo: a.accountNo.trim(),
            openingCents: centsOf(a.opening) ?? 0,
            currency: a.currency,
            openingRateBp: a.currency === 'USD' ? rateBpOf(a.openingRate) : null,
          })),
        loadDemo,
      };
      const res = await api.post<{ ok: boolean; demoError: string | null }>('/api/setup', payload);
      if (res.demoError) toast.warning('Setup complete, but the demo dataset stopped partway: ' + res.demoError);
      else toast.success('Setup complete. Signing you in…');
      const login = await signIn('credentials', { email: admin.email.trim(), password: admin.password, redirect: false });
      if (login?.error) {
        toast.error('Account created, but sign-in failed. Reload and sign in.');
      } else {
        window.location.reload();
      }
      void res;
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Setup failed.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <AuthBackdrop>
      <motion.div
        initial={{ opacity: 0, y: 8 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.25, ease: [0.16, 1, 0.3, 1] }}
        className="w-full max-w-xl rounded-xl border border-border/80 bg-card p-6 shadow-sm sm:p-7"
      >
        <div className="mb-5 flex items-center gap-3">
          <BrandMark size="md" className="lg:hidden" />
          <div>
            <h1 className="text-lg font-semibold tracking-tight">Initial workspace setup</h1>
            <p className="text-xs text-muted-foreground">Configure your administrator account, company profile, and opening cash books.</p>
          </div>
        </div>

        <div className="mb-6 grid grid-cols-4 gap-2">
          {SETUP_STEPS.map((label, i) => (
            <div key={label} className="space-y-1.5">
              <span className={`block h-1.5 rounded-full transition-colors duration-200 ${i <= step ? 'bg-[color:var(--gold)]' : 'bg-muted'}`} />
              <p className={`text-[11px] font-medium ${i === step ? 'text-foreground' : 'text-muted-foreground'}`}>
                {i + 1}. {label}
              </p>
            </div>
          ))}
        </div>

        <AnimatePresence mode="wait">
          <motion.div
            key={step}
            initial={{ opacity: 0, y: 6 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -4 }}
            transition={{ duration: 0.16, ease: [0.16, 1, 0.3, 1] }}
          >
            {step === 0 ? (
              <div className="space-y-3.5">
                <p className="text-sm font-semibold">Administrator account</p>
                <div>
                  <Label className="mb-1.5 block text-xs font-medium">Your name</Label>
                  <Input value={admin.name} onChange={(e) => setAdmin({ ...admin, name: e.target.value })} placeholder="e.g. Ahmed Saimaa" />
                </div>
                <div>
                  <Label className="mb-1.5 block text-xs font-medium">Email (used to sign in)</Label>
                  <Input type="email" value={admin.email} onChange={(e) => setAdmin({ ...admin, email: e.target.value })} placeholder="you@sfg.mv" />
                </div>
                <div className="grid gap-3 sm:grid-cols-2">
                  <div>
                    <Label className="mb-1.5 block text-xs font-medium">Password (min 8 characters)</Label>
                    <Input type="password" value={admin.password} onChange={(e) => setAdmin({ ...admin, password: e.target.value })} />
                  </div>
                  <div>
                    <Label className="mb-1.5 block text-xs font-medium">Confirm password</Label>
                    <Input type="password" value={admin.confirm} onChange={(e) => setAdmin({ ...admin, confirm: e.target.value })} />
                  </div>
                </div>
                {admin.password && admin.confirm && admin.password !== admin.confirm ? (
                  <p className="text-xs text-destructive">Passwords do not match.</p>
                ) : null}
                {!valid0 && (admin.name || admin.email || admin.password || admin.confirm) ? (
                  <p className="text-xs text-muted-foreground">
                    Enter a name (2+ chars), valid email, and matching 8+ character password to continue.
                  </p>
                ) : null}
              </div>
            ) : null}

            {step === 1 ? (
              <div className="space-y-3.5">
                <p className="text-sm font-semibold">Company details</p>
                <div>
                  <Label className="mb-1.5 block text-xs font-medium">Registered name</Label>
                  <Input value={company.name} onChange={(e) => setCompany({ ...company, name: e.target.value })} />
                </div>
                <div>
                  <Label className="mb-1.5 block text-xs font-medium">Address</Label>
                  <Input value={company.address} onChange={(e) => setCompany({ ...company, address: e.target.value })} />
                </div>
                <div className="grid gap-3 sm:grid-cols-2">
                  <div>
                    <Label className="mb-1.5 block text-xs font-medium">Phone</Label>
                    <Input value={company.phone} onChange={(e) => setCompany({ ...company, phone: e.target.value })} />
                  </div>
                  <div>
                    <Label className="mb-1.5 block text-xs font-medium">Email</Label>
                    <Input value={company.email} onChange={(e) => setCompany({ ...company, email: e.target.value })} />
                  </div>
                </div>
              </div>
            ) : null}

            {step === 2 ? (
              <div className="space-y-3.5">
                <div>
                  <p className="text-sm font-semibold">Cash &amp; bank accounts</p>
                  <p className="mt-0.5 text-xs text-muted-foreground">
                    Opening balances post to Opening Balance Equity (3900). You can add more accounts later under Bank Accounts.
                  </p>
                </div>
                <div className="max-h-72 space-y-2.5 overflow-y-auto sfg-scroll pr-1">
                  {accounts.map((a, i) => (
                    <div key={i} className="grid gap-2 rounded-lg border border-border/80 bg-muted/20 p-3 sm:grid-cols-[1fr_92px_84px_1fr_auto]">
                      <div>
                        <Label className="mb-1 block text-xs">Account name</Label>
                        <Input value={a.name} onChange={(e) => setAccounts(accounts.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)))} />
                      </div>
                      <div>
                        <Label className="mb-1 block text-xs">Type</Label>
                        <select
                          className="h-9 w-full rounded-md border px-2 text-sm"
                          value={a.type}
                          onChange={(e) => setAccounts(accounts.map((x, j) => (j === i ? { ...x, type: e.target.value as 'CASH' | 'BANK' } : x)))}
                        >
                          <option value="CASH">Cash</option>
                          <option value="BANK">Bank</option>
                        </select>
                      </div>
                      <div>
                        <Label className="mb-1 block text-xs">Currency</Label>
                        <select
                          className="h-9 w-full rounded-md border px-2 text-sm"
                          value={a.currency}
                          onChange={(e) => setAccounts(accounts.map((x, j) => (j === i ? { ...x, currency: e.target.value as 'MVR' | 'USD', openingRate: e.target.value === 'USD' ? x.openingRate : '' } : x)))}
                        >
                          <option value="MVR">MVR</option>
                          <option value="USD">USD</option>
                        </select>
                      </div>
                      <div>
                        <Label className="mb-1 block text-xs">Opening{a.currency === 'USD' ? ' (USD)' : ''}</Label>
                        <MoneyInput value={a.opening} onChange={(v) => setAccounts(accounts.map((x, j) => (j === i ? { ...x, opening: v } : x)))} />
                        {a.currency === 'USD' && (centsOf(a.opening) ?? 0) > 0 ? (
                          <div className="mt-1.5">
                            <Label className="mb-1 block text-xs">Rate (MVR per 1 USD)</Label>
                            <Input
                              value={a.openingRate}
                              onChange={(e) => setAccounts(accounts.map((x, j) => (j === i ? { ...x, openingRate: e.target.value } : x)))}
                              inputMode="decimal"
                              placeholder="15.42"
                            />
                          </div>
                        ) : null}
                      </div>
                      <div className="flex items-end">
                        <Button variant="ghost" size="sm" onClick={() => setAccounts(accounts.filter((_, j) => j !== i))}>
                          Remove
                        </Button>
                      </div>
                    </div>
                  ))}
                </div>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => setAccounts([...accounts, { name: '', type: 'BANK', bankName: '', accountNo: '', opening: '', currency: 'MVR', openingRate: '' }])}
                >
                  + Add account
                </Button>
              </div>
            ) : null}

            {step === 3 ? (
              <div className="space-y-3.5">
                <p className="text-sm font-semibold">Sample data (optional)</p>
                <div className="flex items-start gap-3 rounded-lg border border-border/80 bg-muted/20 p-3.5">
                  <input
                    type="checkbox"
                    id="loadDemo"
                    checked={loadDemo}
                    onChange={(e) => setLoadDemo(e.target.checked)}
                    className="mt-0.5 h-4 w-4 accent-[color:var(--gold)]"
                  />
                  <label htmlFor="loadDemo" className="cursor-pointer text-xs">
                    <span className="font-semibold">Load the labelled demo dataset</span>
                    <span className="mt-0.5 block leading-relaxed text-muted-foreground">
                      Three months of sample trips, sales, shipments, loans and statements — created through the same posting engine. Clearly flagged,
                      one-click purge in Settings, never mixed with real records.
                    </span>
                  </label>
                </div>
                <p className="flex items-center gap-2.5 rounded-lg border border-border/80 bg-[color:var(--olive-soft)]/35 p-3 text-xs text-muted-foreground">
                  <ShieldCheck className="h-4 w-4 shrink-0 text-[color:var(--olive)]" />
                  The chart of accounts, “Fishing &amp; Fish Sales” division, and common fish species are created automatically.
                </p>
              </div>
            ) : null}
          </motion.div>
        </AnimatePresence>

        <div className="mt-6 flex items-center justify-between border-t border-border/60 pt-4">
          <Button variant="outline" size="sm" disabled={step === 0 || busy} onClick={() => setStep(step - 1)}>
            Back
          </Button>
          {step < 3 ? (
            <Button size="sm" disabled={step === 0 && !valid0} onClick={() => setStep(step + 1)}>
              Continue
            </Button>
          ) : (
            <Button size="sm" onClick={submit} disabled={busy}>
              {busy ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> : null} Finish setup
            </Button>
          )}
        </div>
      </motion.div>
    </AuthBackdrop>
  );
}

export function LoginScreen() {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPw, setShowPw] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    const res = await signIn('credentials', { email, password, redirect: false });
    setBusy(false);
    if (res?.error) {
      setError('Sign-in failed. Check your email and password.');
    } else {
      window.location.reload();
    }
  };

  return (
    <AuthBackdrop>
      <motion.div
        initial={{ opacity: 0, y: 8 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.25, ease: [0.16, 1, 0.3, 1] }}
        className="w-full max-w-sm rounded-xl border border-border/80 bg-card p-6 shadow-sm sm:p-7"
      >
        <div className="mb-6 flex items-center gap-3">
          <BrandMark size="md" className="lg:hidden" />
          <div>
            <h1 className="text-lg font-semibold tracking-tight">Sign in to SFG</h1>
            <p className="text-xs text-muted-foreground">Saimaa Family Group · Administrator access</p>
          </div>
        </div>
        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <Label className="mb-1.5 block text-xs font-medium">Email</Label>
            <Input
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              autoComplete="username"
              placeholder="admin@sfg.mv"
              required
            />
          </div>
          <div>
            <Label className="mb-1.5 block text-xs font-medium">Password</Label>
            <div className="relative">
              <Input
                type={showPw ? 'text' : 'password'}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                autoComplete="current-password"
                className="pr-9"
                required
              />
              <button
                type="button"
                onClick={() => setShowPw((v) => !v)}
                aria-label={showPw ? 'Hide password' : 'Show password'}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-muted-foreground transition hover:text-foreground"
              >
                {showPw ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
              </button>
            </div>
          </div>
          {error ? (
            <p className="rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive">{error}</p>
          ) : null}
          <Button type="submit" className="w-full" disabled={busy || !email || !password}>
            {busy ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> : null} Sign in
          </Button>
        </form>
      </motion.div>
    </AuthBackdrop>
  );
}
