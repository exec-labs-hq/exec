import { expect, type Page } from '@playwright/test';
import type { PlaywrightTauriHost } from '../../host/tauri-host.js';

export async function fileAction(page: Page, name: string, action: string): Promise<void> {
  await page.getByRole('button', { name, exact: true }).click({ button: 'right' });
  await page.getByRole('menuitem', { name: action, exact: true }).click();
}

export async function nameEntry(page: Page, title: 'New File' | 'New Folder' | 'Rename', name: string): Promise<void> {
  const dialog = page.getByRole('dialog', { name: title, exact: true });
  await expect(dialog).toBeVisible();
  await dialog.getByRole('textbox').fill(name);
  await dialog.getByRole('button', { name: title === 'Rename' ? 'Rename' : 'Create', exact: true }).click();
}

/** A tiny real PDF with a black rectangle: canvas pixels prove PDF.js actually decoded it. */
function rectanglePdf(): Buffer {
  const stream = '0 0 0 rg\n40 40 120 80 re f\n';
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 160] /Resources << >> /Contents 4 0 R >>',
    `<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}endstream`,
  ];
  // Standard binary header comment makes native inspection choose the document viewer rather than a text editor.
  let text = '%PDF-1.4\n%\xE2\xE3\xCF\xD3\n';
  const offsets = [0];
  for (const [index, object] of objects.entries()) {
    offsets.push(Buffer.byteLength(text, 'latin1'));
    text += `${index + 1} 0 obj\n${object}\nendobj\n`;
  }
  const xref = Buffer.byteLength(text, 'latin1');
  text += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  text += offsets.slice(1).map((offset) => `${String(offset).padStart(10, '0')} 00000 n \n`).join('');
  text += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(text, 'latin1');
}

export async function installPdfDocument(page: Page, host: PlaywrightTauriHost, path: string) {
  const bytes = rectanglePdf();
  const capabilityId = 'a'.repeat(48);
  host.overrideCommand('get_file_metadata', (args) => {
    if (args.path !== path) throw new Error('Unexpected file metadata request in the PDF fixture');
    return {
      path, name: 'architecture.pdf', size: bytes.length, modifiedAt: host.state.nowMs,
      language: 'plaintext', contentKind: 'binary', mode: 'binary',
    };
  });
  host.overrideCommand('open_document', (args) => {
    if (args.path !== path) throw { code: 'not_found', message: 'Document not found', retryable: false };
    return {
      capabilityId, name: 'architecture.pdf', size: bytes.length,
      format: { kind: 'pdf', extension: 'pdf' }, viewerKind: 'pdf', sizeLimit: 50 * 1024 * 1024,
    };
  });
  let active = true;
  host.overrideCommand('close_document', (args) => {
    if (args.capability_id === capabilityId) active = false;
  });
  // A normal browser cannot register exec-doc. Adapt only its URL scheme; PDF.js and Range remain real.
  await page.addInitScript(() => {
    const original = window.fetch.bind(window);
    window.fetch = (input, init) => {
      const raw = input instanceof Request ? input.url : String(input);
      const prefix = 'exec-doc://';
      if (!raw.startsWith(prefix)) return original(input, init);
      const target = new URL(`/__e2e_document__/${encodeURIComponent(raw.slice(prefix.length))}`, location.origin);
      return original(input instanceof Request ? new Request(target, input) : target, init);
    };
  });
  await page.route('**/__e2e_document__/**', async (route) => {
    const requestedId = new URL(route.request().url()).pathname.split('/').at(-1);
    if (requestedId !== capabilityId || !active) {
      await route.fulfill({ status: 403, body: '' }); return;
    }
    const range = route.request().headers()['range'];
    const match = /^bytes=(\d+)-(\d+)$/.exec(range ?? '');
    const start = match ? Number(match[1]) : 0;
    const end = match ? Math.min(Number(match[2]), bytes.length - 1) : bytes.length - 1;
    // The production viewer emits bounded closed ranges; refuse a fixture request outside that contract.
    if (range && (!match || start > end)) throw new Error(`Unexpected PDF viewer range: ${range}`);
    const body = bytes.subarray(start, end + 1);
    await route.fulfill({
      status: match ? 206 : 200, body,
      headers: {
        'Content-Type': 'application/octet-stream', 'Accept-Ranges': 'bytes',
        'Content-Length': String(body.length), 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
        ...(match ? { 'Content-Range': `bytes ${start}-${end}/${bytes.length}` } : {}),
      },
    });
  });
  return { bytes, capabilityId };
}
