/** Keep MCP image bytes in binary transcript storage, outside presentation JSON. */
import {
  prepareJsonBlock, storableToolOutputRelation, type PreparedContentBlock,
} from '../../../transcriptV2.js';
import { delegationRefsBlocks } from '../../../delegationRefs.js';
import { isRecord } from './wire.js';

export function preparePiToolOutput(
  value: unknown,
  toolName: string,
  revision: number,
  storeImages: boolean,
): PreparedContentBlock[] {
  if (!isRecord(value) || !isRecord(value.details) || !isRecord(value.details.execMcp) ||
      !Array.isArray(value.content)) {
    return [
      prepareJsonBlock('output', 'tool.output', value, revision, 1, 'Output', storableToolOutputRelation(toolName)),
      ...delegationRefsBlocks(toolName, value, revision),
    ];
  }
  const images: PreparedContentBlock[] = [];
  const content = value.content.map((item: unknown) => {
    if (!isRecord(item) || item.type !== 'image') return item;
    const mediaType = item.mimeType;
    const data = item.data;
    const decoded = typeof data === 'string' && data.length <= 640 * 1024 && data.length % 4 === 0
      ? Buffer.from(data, 'base64') : undefined;
    const bytes = decoded?.toString('base64') === data ? decoded : undefined;
    if (storeImages && bytes?.length && (mediaType === 'image/png' || mediaType === 'image/jpeg') && images.length < 16) {
      images.push({ artifact: {
        blockKey: `output.image.${images.length}`, ordinal: images.length + 2,
        revision, semanticType: 'tool.output.image', relation: 'tool_output',
        label: 'Image', mediaType, bytes,
      } });
    }
    return { type: 'image', mimeType: mediaType, bytes: bytes?.length ?? 0 };
  });
  return [prepareJsonBlock(
    'output', 'tool.output', { ...value, content }, revision, 1, 'Output', storableToolOutputRelation(toolName),
  ), ...images, ...delegationRefsBlocks(toolName, value, revision)];
}
