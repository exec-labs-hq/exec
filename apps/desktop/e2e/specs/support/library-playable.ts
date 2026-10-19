import type { Page } from '@playwright/test';
import type { PlaywrightTauriHost } from '../../host/tauri-host.js';
import { seedGenerations } from './library-generations.js';

const VIDEO = 'AAAAIGZ0eXBpc29tAAACAGlzb21pc28yYXZjMW1wNDEAAAPVbW9vdgAAAGxtdmhkAAAAAAAAAAAAAAAAAAAD6AAAAggAAQAAAQAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAgAAAwB0cmFrAAAAXHRraGQAAAADAAAAAAAAAAAAAAABAAAAAAAAAggAAAAAAAAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAABAAAAAAEAAAAAwAAAAAAAkZWR0cwAAABxlbHN0AAAAAAAAAAEAAAIIAAAEAAABAAAAAAJ4bWRpYQAAACBtZGhkAAAAAAAAAAAAAAAAAAAyAAAAGgBVxAAAAAAALWhkbHIAAAAAAAAAAHZpZGUAAAAAAAAAAAAAAABWaWRlb0hhbmRsZXIAAAACI21pbmYAAAAUdm1oZAAAAAEAAAAAAAAAAAAAACRkaW5mAAAAHGRyZWYAAAAAAAAAAQAAAAx1cmwgAAAAAQAAAeNzdGJsAAAAv3N0c2QAAAAAAAAAAQAAAK9hdmMxAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAAAAEAAMABIAAAASAAAAAAAAAABFUxhdmM2MS4xOS4xMDAgbGlieDI2NAAAAAAAAAAAAAAAGP//AAAANWF2Y0MBZAAK/+EAGGdkAAqs2UR7ARAAAAMAEAAAAwMg8SJZYAEABmjr48siwP34+AAAAAAQcGFzcAAAAAEAAAABAAAAFGJ0cnQAAAAAAAA1uQAANbkAAAAYc3R0cwAAAAAAAAABAAAADQAAAgAAAAAUc3RzcwAAAAAAAAABAAAAAQAAAHhjdHRzAAAAAAAAAA0AAAABAAAEAAAAAAEAAAoAAAAAAQAABAAAAAABAAAAAAAAAAEAAAIAAAAAAQAACgAAAAABAAAEAAAAAAEAAAAAAAAAAQAAAgAAAAABAAAKAAAAAAEAAAQAAAAAAQAAAAAAAAABAAACAAAAABxzdHNjAAAAAAAAAAEAAAABAAAADQAAAAEAAABIc3RzegAAAAAAAAAAAAAADQAAAtkAAAAOAAAADAAAAAwAAAAMAAAAFAAAAA4AAAAMAAAADAAAABMAAAAOAAAADAAAAAwAAAAUc3RjbwAAAAAAAAABAAAEBQAAAGF1ZHRhAAAAWW1ldGEAAAAAAAAAIWhkbHIAAAAAAAAAAG1kaXJhcHBsAAAAAAAAAAAAAAAALGlsc3QAAAAkqXRvbwAAABxkYXRhAAAAAQAAAABMYXZmNjEuNy4xMDAAAAAIZnJlZQAAA4ZtZGF0AAACrgYF//+q3EXpvebZSLeWLNgg2SPu73gyNjQgLSBjb3JlIDE2NCByMzEwOCAzMWUxOWY5IC0gSC4yNjQvTVBFRy00IEFWQyBjb2RlYyAtIENvcHlsZWZ0IDIwMDMtMjAyMyAtIGh0dHA6Ly93d3cudmlkZW9sYW4ub3JnL3gyNjQuaHRtbCAtIG9wdGlvbnM6IGNhYmFjPTEgcmVmPTMgZGVibG9jaz0xOjA6MCBhbmFseXNlPTB4MzoweDExMyBtZT1oZXggc3VibWU9NyBwc3k9MSBwc3lfcmQ9MS4wMDowLjAwIG1peGVkX3JlZj0xIG1lX3JhbmdlPTE2IGNocm9tYV9tZT0xIHRyZWxsaXM9MSA4eDhkY3Q9MSBjcW09MCBkZWFkem9uZT0yMSwxMSBmYXN0X3Bza2lwPTEgY2hyb21hX3FwX29mZnNldD0tMiB0aHJlYWRzPTEgbG9va2FoZWFkX3RocmVhZHM9MSBzbGljZWRfdGhyZWFkcz0wIG5yPTAgZGVjaW1hdGU9MSBpbnRlcmxhY2VkPTAgYmx1cmF5X2NvbXBhdD0wIGNvbnN0cmFpbmVkX2ludHJhPTAgYmZyYW1lcz0zIGJfcHlyYW1pZD0yIGJfYWRhcHQ9MSBiX2JpYXM9MCBkaXJlY3Q9MSB3ZWlnaHRiPTEgb3Blbl9nb3A9MCB3ZWlnaHRwPTIga2V5aW50PTI1MCBrZXlpbnRfbWluPTI1IHNjZW5lY3V0PTQwIGludHJhX3JlZnJlc2g9MCByY19sb29rYWhlYWQ9NDAgcmM9Y3JmIG1idHJlZT0xIGNyZj0yMy4wIHFjb21wPTAuNjAgcXBtaW49MCBxcG1heD02OSBxcHN0ZXA9NCBpcF9yYXRpbz0xLjQwIGFxPTE6MS4wMACAAAAAI2WIhAA7//7jq/gUm3Qc7gjkjgS0Y0/PFI9NhQ0tOdQEs7mBAAAACkGaJGxDf/6n7kAAAAAIQZ5CeIX/ETEAAAAIAZ5hdEK/FLAAAAAIAZ5jakK/FLEAAAAQQZpoSahBaJlMCGf//p78gQAAAApBnoZFESwv/xExAAAACAGepXRCvxSxAAAACAGep2pCvxSwAAAAD0GarEmoQWyZTAhX//46UgAAAApBnspFFSwv/xExAAAACAGe6XRCvxSwAAAACAGe62pCvxSw';
function wave(): Buffer {
  const bytes = Buffer.alloc(44 + 3200);
  bytes.write('RIFF'); bytes.writeUInt32LE(bytes.length - 8, 4); bytes.write('WAVEfmt ', 8);
  bytes.writeUInt32LE(16, 16); bytes.writeUInt16LE(1, 20); bytes.writeUInt16LE(1, 22);
  bytes.writeUInt32LE(8000, 24); bytes.writeUInt32LE(16000, 28); bytes.writeUInt16LE(2, 32); bytes.writeUInt16LE(16, 34);
  bytes.write('data', 36); bytes.writeUInt32LE(3200, 40);
  for (let index = 0; index < 1600; index++) bytes.writeInt16LE(Math.round(Math.sin(index * 440 * Math.PI * 2 / 8000) * 1000), 44 + index * 2);
  return bytes;
}

export async function installPlayableGenerations(page: Page, host: PlaywrightTauriHost): Promise<void> {
  const records = seedGenerations(host).slice(0, 2);
  const media = [Buffer.from(VIDEO, 'base64'), wave()];
  records.forEach((record, index) => {
    record.name = index === 0 ? 'ocean.mp4' : 'ocean.wav';
    record.path = `/workspace/media/${record.name}`;
    record.relativePath = `generations/${record.name}`;
  });
  host.overrideCommand('library_list_generations', args => ({
    generations: args.repository_id === 'repo-1' ? records : [], truncated: false, unavailable: false,
  }));
  host.overrideCommand('open_document', args => {
    const index = records.findIndex(record => record.path === args.path);
    if (index < 0) throw new Error('Unexpected media path');
    return { capabilityId: String(index + 1).repeat(48), name: records[index]!.name, size: media[index]!.length,
      format: { kind: 'unknown', extension: index === 0 ? 'mp4' : 'wav' }, viewerKind: 'unsupported', sizeLimit: 32 * 1024 * 1024 };
  });
  await page.addInitScript(() => {
    const original = window.fetch.bind(window);
    window.fetch = (input, init) => original(typeof input === 'string' && input.startsWith('exec-doc://')
      ? `/__e2e_playable__/${input.slice('exec-doc://'.length)}` : input, init);
  });
  await page.route('**/__e2e_playable__/**', async route => {
    const id = new URL(route.request().url()).pathname.split('/').at(-1)!;
    const bytes = media[Number(id[0]) - 1]!;
    const range = /^bytes=(\d+)-(\d+)$/.exec(route.request().headers().range ?? '');
    const start = Number(range?.[1] ?? 0), end = Math.min(Number(range?.[2] ?? bytes.length - 1), bytes.length - 1);
    await route.fulfill({ status: 206, contentType: 'application/octet-stream', body: bytes.subarray(start, end + 1),
      headers: { 'Content-Range': `bytes ${start}-${end}/${bytes.length}` } });
  });
}
