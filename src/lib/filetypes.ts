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

// ---------- content validation (magic bytes) ----------
// The extension allowlist above is trivially bypassed by renaming a file, so
// uploads are additionally checked against the ACTUAL file signature. This is
// a first-line content check, not a full structural validator: a hand-crafted
// file that embeds a valid-looking header can still pass (stated honestly in
// the docs). Depths chosen to keep false negatives near zero:
//  - office (OOXML) subtype strings are looked for within the first 64 KiB;
//  - csv/txt must contain no NUL bytes in the first 8 KiB (we cannot prove
//    textuality, only reject obvious binaries).
export type MagicCheck = { ok: true } | { ok: false; error: string };

const eq = (buf: Buffer, offset: number, ascii: string) => buf.subarray(offset, offset + ascii.length).equals(Buffer.from(ascii, 'latin1'));

export function checkMagic(filename: string, buf: Buffer): MagicCheck {
  const ext = extOf(filename);
  const head = buf.subarray(0, 16);
  const ok = (): MagicCheck => ({ ok: true });
  const fail = (why: string): MagicCheck => ({
    ok: false,
    error: `“${filename}” does not look like a real .${ext} file (${why}). If the file is genuinely valid, re-save or export it once and retry.`,
  });
  switch (ext) {
    case 'pdf':
      return eq(head, 0, '%PDF-') ? ok() : fail('missing %PDF header');
    case 'png':
      return head[0] === 0x89 && eq(head, 1, 'PNG\r\n\x1a\n') ? ok() : fail('missing PNG signature');
    case 'jpg':
    case 'jpeg':
      return head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff ? ok() : fail('missing JPEG SOI marker');
    case 'gif':
      return eq(head, 0, 'GIF87a') || eq(head, 0, 'GIF89a') ? ok() : fail('missing GIF signature');
    case 'webp':
      return eq(head, 0, 'RIFF') && eq(head, 8, 'WEBP') ? ok() : fail('missing RIFF/WEBP signature');
    case 'heic': {
      if (eq(head, 4, 'ftyp')) {
        const brand = head.subarray(8, 12).toString('latin1');
        if (['heic', 'heix', 'heim', 'heis', 'hevc', 'mif1', 'msf1'].includes(brand)) return ok();
      }
      return fail('missing ISO BMFF ftyp/HEIC brand');
    }
    case 'doc':
    case 'xls':
      return head[0] === 0xd0 && head[1] === 0xcf && head[2] === 0x11 && head[3] === 0xe0 && head[4] === 0xa1 && head[5] === 0xb1 && head[6] === 0x1a && head[7] === 0xe1
        ? ok()
        : fail('missing OLE2 compound-file signature');
    case 'docx':
    case 'xlsx': {
      if (!(head[0] === 0x50 && head[1] === 0x4b && head[2] === 0x03 && head[3] === 0x04)) {
        return fail('missing ZIP local-file header');
      }
      const window = buf.subarray(0, 65536);
      const marker = ext === 'docx' ? 'word/' : 'xl/';
      if (!window.includes(Buffer.from(marker, 'latin1'))) {
        return fail(`ZIP file without the expected ${ext === 'docx' ? 'word/' : 'xl/'} structure`);
      }
      return ok();
    }
    case 'csv':
    case 'txt': {
      const window = buf.subarray(0, 8192);
      if (window.includes(0)) return fail('contains binary data');
      return ok();
    }
    default:
      // extensions outside TYPES were already rejected by isAllowedUpload
      return ok();
  }
}
