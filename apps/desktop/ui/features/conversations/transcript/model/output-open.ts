import type { HarnessContentBlock } from '../../../../entities/harness/model/content.js';
import type { OutputContentPart } from '../../../../entities/workspace-tab/model/output-content.js';

export type OpenOutputBlock = (
  block: HarnessContentBlock,
  title: string,
  body?: string | null,
  parts?: readonly OutputContentPart[],
) => void;
