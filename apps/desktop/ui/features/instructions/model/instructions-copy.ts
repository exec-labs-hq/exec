/** Match the native limits, so the box can say "too long" before a save is refused. */
export const INSTRUCTIONS_MAX_BYTES = 64_000;
/** A canvas or video's style rides in every open result, so it is held to a shorter limit. */
export const STYLE_MAX_BYTES = 8_000;

const encoder = new TextEncoder();
export const instructionsBytes = (text: string): number => encoder.encode(text).byteLength;
export const instructionsTooLong = (text: string, limit: number = INSTRUCTIONS_MAX_BYTES): boolean => instructionsBytes(text) > limit;
export const instructionsTooLongCopy = (title: string): string =>
  title === 'Instructions' ? 'These instructions are too long to save.' : `This ${title.toLowerCase()} is too long to save.`;

export interface InstructionsCopy {
  title: string;
  help: string;
  placeholder: string;
  limit: number;
}

/** Words for one box: a project or bot's instructions, or the style of one canvas or video. */
export function instructionsCopy(styleOf: 'canvas' | 'editor' | null): InstructionsCopy {
  if (!styleOf) {
    return {
      title: 'Instructions',
      help: 'Saved as AGENTS.md, and CLAUDE.md is created or updated to import it. Coding agents read them when a session starts.',
      placeholder: 'Run npm test before every commit.\nNever edit generated files by hand.',
      limit: INSTRUCTIONS_MAX_BYTES,
    };
  }
  return {
    title: 'Style',
    help: `Saved with this ${styleOf === 'canvas' ? 'canvas' : 'video'}. The agent follows it whenever it works here.`,
    placeholder: 'Calm and spacious. Soft shadows, rounded corners.\nOne accent color, used sparingly.',
    limit: STYLE_MAX_BYTES,
  };
}

const BY_CODE: Record<string, string> = {
  conflict: 'This file changed on disk while this window was open. Click Try again to refresh, then save your draft.',
  read_only: 'This folder is read-only right now, so changes cannot be saved.',
  local_only: 'Instructions can only be edited for folders on this computer right now.',
  instructions_not_editable: 'AGENTS.md here is a link or not plain text, so it cannot be edited from this box.',
  exec_scaffold_conflict: 'AGENTS.md has broken Exec marker lines. Fix them in the file, then try again.',
  invalid_instructions: 'Remove the Exec marker lines from the text.',
  instructions_too_large: 'These instructions are too long to save.',
  file_too_large: 'AGENTS.md here is too large to edit from this box.',
  workspace_unavailable: 'This folder is not available right now.',
  not_found: 'This folder is not available right now.',
  style_unavailable: 'Save this first, then set its style.',
  signed_out: 'Sign in to edit instructions.',
};

/** Plain words for the person; never the raw native message. */
export function instructionsErrorCopy(error: unknown, action: 'load' | 'save'): string {
  const code = typeof error === 'object' && error !== null && 'code' in error ? error.code : undefined;
  if (typeof code === 'string' && BY_CODE[code]) return BY_CODE[code];
  return action === 'load' ? 'The instructions could not be loaded. Close this window and try again.' : 'The instructions could not be saved. Try again.';
}
