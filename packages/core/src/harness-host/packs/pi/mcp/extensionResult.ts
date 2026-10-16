import { isRecord } from './wire.js';
import type { PiToolContent, PiToolResult } from './extensionTypes.js';

/** Keep image bytes as Pi image content and expose structured data to the model. */
export function piMcpToolResult(value: unknown): PiToolResult {
  if (!isRecord(value) || !Array.isArray(value.content)) {
    throw new Error('Exec tool returned an invalid result.');
  }
  const content: PiToolContent[] = [];
  for (const item of value.content) {
    if (!isRecord(item)) throw new Error('Exec tool returned invalid content.');
    if (item.type === 'text' && typeof item.text === 'string') {
      content.push({ type: 'text', text: item.text });
    } else if (
      item.type === 'image' &&
      typeof item.data === 'string' &&
      (item.mimeType === 'image/png' || item.mimeType === 'image/jpeg')
    ) {
      content.push({ type: 'image', data: item.data, mimeType: item.mimeType });
    } else {
      throw new Error('Exec tool returned unsupported content.');
    }
  }
  if (value.structuredContent !== undefined) {
    if (!isRecord(value.structuredContent)) {
      throw new Error('Exec tool returned invalid structured content.');
    }
    const structured = JSON.stringify(value.structuredContent);
    if (Buffer.byteLength(structured) > 256 * 1024) {
      throw new Error('Exec tool structured content exceeds the size limit.');
    }
    // MCP servers may return structuredContent without its optional text copy.
    if (!content.some((item) => item.type === 'text' && item.text === structured)) {
      content.push({ type: 'text', text: structured });
    }
  }
  return {
    content,
    details: {
      execMcp: {
        isError: value.isError === true,
        ...(value.structuredContent === undefined
          ? {}
          : { structuredContent: value.structuredContent }),
      },
    },
  };
}
