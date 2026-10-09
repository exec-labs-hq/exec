export interface ToolRowParts {
  /** The tool, as a short name. */
  label: string;
  /** What it acted on, one bounded line. */
  chip: string | null;
  /** The full, unshortened text, shown when the row expands. */
  input: string;
}

/** The label of every shell command, which a bare command line already says. */
export const SHELL_LABEL = 'Ran';

const LABEL_MAX = 48;
const CHIP_MAX = 64;

const firstLine = (text: string): string => text.split('\n', 1)[0] ?? '';
const clip = (text: string, max: number): string => {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max - 1).trimEnd()}…` : flat;
};

/** `/bin/zsh -lc '<script>'` is plumbing; the script is what the agent ran. */
function unwrapShell(body: string): string {
  const wrapped = /^(?:\S*\/)?(?:ba|z|da)?sh\s+-\w*c\s+(['"])([\s\S]*)$/.exec(body);
  if (!wrapped) return body;
  const rest = wrapped[2]!.trimEnd();
  return rest.endsWith(wrapped[1]!) ? rest.slice(0, -1) : rest;
}

/** Split a harness tool title into the same label and chip a chat row shows. */
export function toolRowParts(title: string, detail?: string): ToolRowParts {
  const ran = /^Ran\s+([\s\S]+)$/.exec(title);
  if (ran) {
    const script = unwrapShell(ran[1]!.trim()).trim();
    const chip = clip(firstLine(script), CHIP_MAX);
    return { label: SHELL_LABEL, chip, input: script };
  }
  const label = clip(firstLine(title), LABEL_MAX);
  const chip = detail?.trim() ? clip(firstLine(detail), CHIP_MAX) : null;
  return { label, chip, input: [title, detail].filter(Boolean).join('\n') };
}
