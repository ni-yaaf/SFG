// SFG — server-side file-type policy for document uploads.
// The file EXTENSION (not the client-declared MIME type, which is trivially
// spoofed) decides both the served Content-Type and whether the browser may
// display the file inline. HTML/SVG are deliberately excluded: serving them
// inline on the app origin would allow stored-script attacks.

export const MAX_UPLOAD_BYTES = 8 * 1024 * 1024; // 8 MB per file

const TYPES: Record<string, { mime: string; inline: boolean }> = {
  pdf: { mime: 'application/pdf', inline: true },
  png: { mime: 'image/png', inline: true },
  jpg: { mime: 'image/jpeg', inline: true },
  jpeg: { mime: 'image/jpeg', inline: true },
  webp: { mime: 'image/webp', inline: true },
  heic: { mime: 'image/heic', inline: true },
  gif: { mime: 'image/gif', inline: true },
  doc: { mime: 'application/msword', inline: false },
  docx: { mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', inline: false },
  xls: { mime: 'application/vnd.ms-excel', inline: false },
  xlsx: { mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', inline: false },
  csv: { mime: 'text/csv', inline: false },
  txt: { mime: 'text/plain', inline: false },
};

export const ALLOWED_EXTENSIONS = Object.keys(TYPES);

export function extOf(filename: string): string {
  const m = /\.([A-Za-z0-9]+)$/.exec(filename.trim());
  return m ? m[1].toLowerCase() : '';
}

export function isAllowedUpload(filename: string): boolean {
  return extOf(filename) in TYPES;
}

/** Server-derived MIME for serving — never trust the client-declared type. */
export function mimeFor(filename: string): string {
  return TYPES[extOf(filename)]?.mime ?? 'application/octet-stream';
}

/** Only these may be served inline; everything else forces a download. */
export function isSafeInline(filename: string): boolean {
  return TYPES[extOf(filename)]?.inline === true;
}
