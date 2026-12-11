'use client';

import { useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import { api, useApi } from '@/lib/api-client';
import { ConfirmButton, EmptyState, InlineSpinner, SectionCard } from '@/components/shared';
import { fmtDateTime } from '@/lib/dates';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { DOC_CATEGORIES } from '@/lib/types';
import { useAppCtx } from '@/store/app-ctx';
import { useNav } from '@/store/nav';
import { cn } from '@/lib/utils';

// SFG — documents: upload, search/filter, attach/detach transactions, replace
// (history kept), delete, served only through the authenticated API.

interface DocRow {
  id: string;
  filename: string;
  category: string;
  mimeType: string;
  sizeBytes: number;
  transactionId: string | null;
  txRef: string | null;
  txDescription: string | null;
  description: string;
  createdAt: string;
  replacedById: string | null;
}

export function DocumentsModule() {
  const fileRef = useRef<HTMLInputElement>(null);
  const replaceRef = useRef<HTMLInputElement>(null);
  const ctx = useAppCtx((s) => s.ctx);
  const loadCtx = useAppCtx((s) => s.load);
  const go = useNav((s) => s.go);

  const { data, loading, refresh } = useApi<{
    rows: DocRow[];
    storageBytes: number;
  }>('/api/documents');

  const [category, setCategory] = useState('RECEIPT');
  const [transactionId, setTransactionId] = useState('');
  const [description, setDescription] = useState('');
  const [dragOver, setDragOver] = useState(false);
  const [replaceId, setReplaceId] = useState<string | null>(null);
  const [filterQ, setFilterQ] = useState('');
  const [filterCat, setFilterCat] = useState('');

  const { data: txPicker } = useApi<{ rows: { id: string; ref: string; description: string; requiresDoc: boolean }[] }>(
    '/api/transactions?status=POSTED&pageSize=200'
  );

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
      void loadCtx();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Upload failed.');
    }
  };

  const replaceFile = async (docId: string, file: File) => {
    const form = new FormData();
    form.append('action', 'replace');
    form.append('file', file);
    try {
      const res = await fetch(`/api/documents/${docId}`, { method: 'PATCH', body: form });
      const body = await res.json().catch(() => null);
      if (!res.ok) throw new Error(body?.error ?? 'Replace failed.');
      toast.success(`Replaced with “${file.name}”.`);
      void refresh();
      void loadCtx();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Replace failed.');
    } finally {
      setReplaceId(null);
      if (replaceRef.current) replaceRef.current.value = '';
    }
  };

  const filteredRows = useMemo(() => {
    const q = filterQ.trim().toLowerCase();
    return (data?.rows ?? []).filter((d) => {
      if (filterCat && d.category !== filterCat) return false;
      if (!q) return true;
      return (
        d.filename.toLowerCase().includes(q) ||
        d.description.toLowerCase().includes(q) ||
        (d.txRef ?? '').toLowerCase().includes(q)
      );
    });
  }, [data?.rows, filterQ, filterCat]);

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
              {(txPicker?.rows ?? []).slice(0, 120).map((t) => (
                <option key={t.id} value={t.id}>
                  {t.ref} — {t.description.slice(0, 40)}{t.requiresDoc ? ' *' : ''}
                </option>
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
            <input
              ref={replaceRef}
              type="file"
              className="hidden"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f && replaceId) void replaceFile(replaceId, f);
              }}
              accept="image/*,application/pdf"
            />
            <Button size="sm" onClick={() => fileRef.current?.click()}>Choose file</Button>
          </div>
          <p className="text-[11px] text-muted-foreground">Images and PDF · max 8 MB</p>
        </div>

        {(data?.rows ?? []).length > 0 ? (
          <div className="mt-4 mb-2 grid gap-2 sm:grid-cols-2">
            <Input placeholder="Search filename, description, or TX ref…" value={filterQ} onChange={(e) => setFilterQ(e.target.value)} />
            <select className="h-9 rounded-md border bg-transparent px-2 text-sm" value={filterCat} onChange={(e) => setFilterCat(e.target.value)}>
              <option value="">All categories</option>
              {DOC_CATEGORIES.map((c) => (
                <option key={c} value={c}>{c.replace('_', ' ').toLowerCase()}</option>
              ))}
            </select>
          </div>
        ) : null}

        <div className="mt-2">
          {loading && !data ? (
            <InlineSpinner />
          ) : (data?.rows ?? []).length === 0 ? (
            <EmptyState title="No documents yet" hint="Attach receipts to expenses so the Control Centre stops warning about missing documents." />
          ) : filteredRows.length === 0 ? (
            <EmptyState title="No documents match" hint="Adjust the search or category filter." />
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
                    <th className="p-2 text-right font-medium">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredRows.map((d) => (
                    <tr key={d.id} className="border-b">
                      <td className="p-2">
                        <a className="underline" href={`/api/documents/${d.id}`} target="_blank" rel="noreferrer">{d.filename}</a>
                        <span className="block text-[10px] text-muted-foreground">
                          {(d.sizeBytes / 1024).toFixed(0)} KB{d.replacedById ? ' · replaced' : ''}
                        </span>
                      </td>
                      <td className="p-2">{d.category.replace('_', ' ').toLowerCase()}</td>
                      <td className="p-2">
                        <div className="flex items-center gap-1.5">
                          {d.transactionId && d.txRef ? (
                            <button
                              className="underline decoration-dotted tabular"
                              title={d.txDescription ?? ''}
                              onClick={() => go('transactions', { openId: d.transactionId })}
                            >
                              {d.txRef}
                            </button>
                          ) : null}
                          <select
                            className="h-7 max-w-36 rounded border bg-transparent px-1 text-[11px]"
                            value={d.transactionId ?? ''}
                            aria-label={`Link transaction for ${d.filename}`}
                            onChange={async (e) => {
                              const nextTx = e.target.value || null;
                              try {
                                await api.patch(`/api/documents/${d.id}`, { transactionId: nextTx });
                                toast.success(nextTx ? 'Attached to transaction.' : 'Detached from transaction.');
                                void refresh();
                              } catch (err) {
                                toast.error(err instanceof Error ? err.message : 'Update failed.');
                              }
                            }}
                          >
                            <option value="">{d.transactionId ? 'Detach' : 'Attach…'}</option>
                            {(txPicker?.rows ?? []).slice(0, 120).map((t) => (
                              <option key={t.id} value={t.id}>{t.ref} — {t.description.slice(0, 28)}</option>
                            ))}
                          </select>
                        </div>
                      </td>
                      <td className="p-2 max-w-48 truncate">{d.description || '—'}</td>
                      <td className="p-2 tabular whitespace-nowrap text-muted-foreground">{fmtDateTime(d.createdAt)}</td>
                      <td className="p-2 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1">
                          {!d.replacedById ? (
                            <Button
                              size="sm"
                              variant="outline"
                              onClick={() => {
                                setReplaceId(d.id);
                                replaceRef.current?.click();
                              }}
                            >
                              Replace
                            </Button>
                          ) : null}
                          <ConfirmButton
                            label="Delete"
                            title={`Delete "${d.filename}"?`}
                            description="Removes the file permanently from storage and detaches it from any transaction."
                            confirmLabel="Delete file"
                            onConfirm={async () => {
                              await api.del(`/api/documents/${d.id}`);
                              toast.info('Document deleted.');
                              void refresh();
                              void loadCtx();
                            }}
                          />
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </SectionCard>
    </div>
  );
}
