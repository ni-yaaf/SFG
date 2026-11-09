import path from 'node:path';

// Where uploaded documents (receipts, invoices, …) are stored.
//
// Production default: <cwd>/db/storage — deliberately outside the app tree,
// served only through the authenticated /api/documents/[id] endpoint.
//
// SFG_STORAGE_DIR exists for DISPOSABLE test environments: scripts/
// run-e2e-isolated.sh and scripts/run-clean-install-phases.sh point their
// throwaway servers at their own storage directories (e2e-test/storage,
// clean-test/storage), so test uploads can never mix with — and test
// tooling can never delete — the production document store.
// scripts/reset-test-database.mjs applies the same rule to its file
// cleanup: it removes document files only from a storage directory it can
// verify sits inside the SAME disposable test environment as the database
// being reset; anything else (including db/storage itself) is left
// untouched.
//
// Leave SFG_STORAGE_DIR unset (or empty) in production.
export function storageDir(): string {
  const override = (process.env.SFG_STORAGE_DIR ?? '').trim();
  if (override) return path.resolve(override);
  return path.join(process.cwd(), 'db', 'storage');
}
