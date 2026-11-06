'use client';

import { useRef, useState } from 'react';
import { toast } from 'sonner';
import { api, useApi } from '@/lib/api-client';
import { EmptyState, InlineSpinner, SectionCard } from '@/components/shared';
import { fmtDateTime } from '@/lib/dates';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { DOC_CATEGORIES } from '@/lib/types';
import { useAppCtx } from '@/store/app-ctx';
import { cn } from '@/lib/utils';

// SFG — documents: upload, attach to transactions, replace (history kept),
// served only through the authenticated API. Storage lives server-side.

export function DocumentsModule() {
  const fileRef = useRef<HTMLInputElement>(null);
  const ctx = useAppCtx((s) => s.ctx);
  const { data, loading, refresh } = useApi<{
    rows: { id: string; filename: string; category: string; mimeType: string; sizeBytes: number; transactionId: string | null; description: string; createdAt: string; replacedById: string | null }[];
    storageBytes: number;
  }>('/api/documents');
  const { data: missing } = useApi<{ controlCentre?: unknown }>('/api/dashboard?preset=this-year');

  const [category, setCategory] = useState('RECEIPT');
  const [transactionId, setTransactionId] = useState('');
  const [description, setDescription] = useState('');
  const [dragOver, setDragOver] = useState(false);

  // transactions needing docs (for the attach picker)
  const { data: needing } = useApi<{ rows: { id: string; ref: string; description: string; requiresDoc: boolean }[] }>('/api/transactions?status=POSTED&pageSize=200');

  const upload = async (file: File) => {
    const form = new FormData();
    form.append('file', file);
    form.append('category', category);
    if (transactionId) form.append('transactionId', transactionId);
    if (description) form.append('description', description);
    try {
      await api.postForm('/api/documents', form);
      toast.success(`“${file.name}” uploaded.`);
      setDescription('');
      if (fileRef.current) fileRef.current.value = '';
      void refresh();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Upload failed.');
    }
  };

  const capMb = ctx?.settings ? (ctx.settings as unknown as { storageCapMb?: number }).storageCapMb ?? 100 : 100;
  const usedMb = (data?.storageBytes ?? 0) / 1024 / 1024;
  const usagePct = Math.min(100, Math.round((usedMb / capMb) * 100));

  return (
    <div className="space-y-4">
      <SectionCard title="Document storage" description="Files live outside the app tree and are served only through the authenticated API.">
        <div className="flex items-center gap-3">
          <div className="h-2 flex-1 overflow-hidden rounded-full bg-muted">
            <div className={cn('h-full rounded-full', usagePct > 80 ? 'bg-destructive' : usagePct > 60 ? 'bg-[color:var(--gold)]' : 'bg-[color:var(--olive)]')} style={{ width: `${Math.max(usagePct, 2)}%` }} />
          </div>
          <p className="text-xs tabular text-muted-foreground">{usedMb.toFixed(2)} / {capMb} MB · {data?.rows.length ?? 0} files</p>
        </div>
        {usagePct > 80 ? <p className="mt-2 text-xs text-destructive">Approaching the storage soft cap — export a backup and clean up old files.</p> : null}
      </SectionCard>

      <SectionCard
        title="Receipts & supporting documents"
        description="Attach supplier invoices, loan agreements, shipment documents and bank statements to their transactions."
      >
        <div className="mb-3 grid gap-2 sm:grid-cols-3">
          <div>
            <Label className="text-xs">Category</Label>
            <select className="mt-1 h-9 w-full rounded-md border bg-transparent px-2 text-sm" value={category} onChange={(e) => setCategory(e.target.value)}>
              {DOC_CATEGORIES.map((c) => (
                <option key={c} value={c}>{c.replace('_', ' ').toLowerCase()}</option>
              ))}
            </select>
          </div>
          <div>
            <Label className="text-xs">Attach to transaction (optional)</Label>
            <select className="mt-1 h-9 w-full rounded-md border bg-transparent px-2 text-sm" value={transactionId} onChange={(e) => setTransactionId(e.target.value)}>
              <option value="">— unattached —</option>
              {(needing?.rows ?? []).filter((t) => t.requiresDoc).slice(0, 100).map((t) => (
                <option key={t.id} value={t.id}>{t.ref} — {t.description.slice(0, 40)}</option>
              ))}
            </select>
          </div>
          <div>
            <Label className="text-xs">Description</Label>
            <Input className="mt-1" value={description} onChange={(e) => setDescription(e.target.value)} placeholder="e.g. Fuel receipt, October" />
          </div>
        </div>

        <div
          className={cn(
            'flex min-h-28 flex-col items-center justify-center gap-2 rounded-lg border-2 border-dashed p-6 text-center transition',
            dragOver ? 'border-[color:var(--gold)] bg-[color:var(--gold-soft)]/40' : 'hover:border-[color:var(--gold)]/50'
          )}
          onDragOver={(e) => {
            e.preventDefault();
            setDragOver(true);
          }}
          onDragLeave={() => setDragOver(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDragOver(false);
            const f = e.dataTransfer.files?.[0];
            if (f) void upload(f);
          }}
        >
          <p className="text-sm">Drag a file here, or</p>
          <div>
            <input
              ref={fileRef}
              type="file"
              className="hidden"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) void upload(f);
              }}
              accept="image/*,application/pdf"
            />
            <Button size="sm" onClick={() => fileRef.current?.click()}>Choose file</Button>
          </div>
          <p className="text-[11px] text-muted-foreground">Images and PDF · max 8 MB</p>
        </div>

        <div className="mt-4">
          {loading && !data ? (
            <InlineSpinner />
          ) : (data?.rows ?? []).length === 0 ? (
            <EmptyState title="No documents yet" hint="Attach receipts to expenses so the Control Centre stops warning about missing documents." />
          ) : (
            <div className="max-h-96 overflow-y-auto sfg-scroll">
              <table className="w-full text-xs">
                <thead className="sticky top-0 bg-background">
                  <tr className="border-b text-left text-muted-foreground">
                    <th className="p-2 font-medium">File</th>
                    <th className="p-2 font-medium">Category</th>
                    <th className="p-2 font-medium">Transaction</th>
                    <th className="p-2 font-medium">Description</th>
                    <th className="p-2 font-medium">Uploaded</th>
                    <th className="p-2 font-medium" />
                  </tr>
                </thead>
                <tbody>
                  {(data?.rows ?? []).map((d) => (
                    <tr key={d.id} className="border-b">
                      <td className="p-2">
                        <a className="underline" href={`/api/documents/${d.id}`} target="_blank" rel="noreferrer">{d.filename}</a>
                        <span className="block text-[10px] text-muted-foreground">{(d.sizeBytes / 1024).toFixed(0)} KB</span>
                      </td>
                      <td className="p-2">{d.category.replace('_', ' ').toLowerCase()}</td>
                      <td className="p-2">
                        {d.transactionId ? (
                          <a className="underline" href={`/api/transactions/${d.transactionId}`} onClick={(e) => e.preventDefault()}>linked</a>
                        ) : (
                          <span className="text-muted-foreground">—</span>
                        )}
                      </td>
                      <td className="p-2 max-w-48 truncate">{d.description || '—'}</td>
                      <td className="p-2 tabular whitespace-nowrap text-muted-foreground">{fmtDateTime(d.createdAt)}</td>
                      <td className="p-2">
                        {d.replacedById ? <span className="text-[10px] text-muted-foreground">replaced</span> : null}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </SectionCard>
      <span className="hidden">{missing ? '' : ''}</span>
    </div>
  );
}
