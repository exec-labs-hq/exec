import type { MotionFinding } from '../motion/types.js';
import type {
  UiDemoStep,
  UiDemoStepsValidation,
  UiDemoTarget,
  ValidateUiDemoStepsOptions,
} from './types.js';

export const MAX_UI_DEMO_STEPS = 64;

const ALLOWED_KEYS_BY_ACTION: Readonly<Record<UiDemoStep['do'], ReadonlySet<string>>> = {
  move: new Set(['t', 'do', 'to', 'dur']),
  click: new Set(['t', 'do', 'on']),
  type: new Set(['t', 'do', 'into', 'text', 'cps']),
  scroll: new Set(['t', 'do', 'by', 'dur']),
  zoom: new Set(['t', 'do', 'to', 'scale', 'dur']),
  highlight: new Set(['t', 'do', 'on', 'label', 'dur']),
};

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function stepErr(message: string, fix: string): MotionFinding {
  return { level: 'error', code: 'exec_uidemo_steps_invalid', message, fix };
}

function validateOptionalDur(
  raw: unknown,
  idx: number,
  findings: MotionFinding[],
): number | undefined | null {
  if (raw === undefined) return undefined;
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw <= 0 || raw > 60) {
    findings.push(
      stepErr(
        `Step ${idx}: "dur" must be a finite number in (0, 60].`,
        'Set "dur" to a positive duration in seconds (for example 0.6).',
      ),
    );
    return null;
  }
  return raw;
}

function validateTarget(
  raw: unknown,
  idx: number,
  field: string,
  availableSet: ReadonlySet<string> | null,
  availableList: readonly string[],
  findings: MotionFinding[],
): UiDemoTarget | null {
  if (!isPlainObject(raw)) {
    findings.push(
      stepErr(
        `Step ${idx}: "${field}" must be a target object ({ name }, { selector }, or { x, y }).`,
        `Provide { "name": "LayerName" }, { "selector": ".btn" }, or { "x": 120, "y": 80 } for "${field}".`,
      ),
    );
    return null;
  }
  const keys = Object.keys(raw);
  if (keys.length === 1 && keys[0] === 'name') {
    const name = raw.name;
    if (typeof name !== 'string' || name.trim().length === 0 || name.length > 128) {
      findings.push(
        stepErr(
          `Step ${idx}: "${field}.name" must be a non-empty string up to 128 characters.`,
          'Use the exact non-empty canvas layer name.',
        ),
      );
      return null;
    }
    if (availableSet && !availableSet.has(name)) {
      const known = availableList.length > 0 ? availableList.join(', ') : '(none)';
      findings.push({
        level: 'error',
        code: 'exec_uidemo_target_not_found',
        message: `Step ${idx}: target layer "${name}" was not found. Available data-name layers: ${known}.`,
        fix: `Target one of the available layer names (${known}) or use { "x", "y" } coordinates.`,
      });
      return null;
    }
    return { name };
  }
  if (keys.length === 1 && keys[0] === 'selector') {
    const selector = raw.selector;
    if (typeof selector !== 'string' || selector.trim().length === 0 || selector.length > 256) {
      findings.push(
        stepErr(
          `Step ${idx}: "${field}.selector" must be a non-empty CSS selector up to 256 characters.`,
          'Pass a valid CSS selector string such as ".cta-button".',
        ),
      );
      return null;
    }
    return { selector };
  }
  if (keys.length === 2 && 'x' in raw && 'y' in raw) {
    if (typeof raw.x !== 'number' || !Number.isFinite(raw.x) || typeof raw.y !== 'number' || !Number.isFinite(raw.y)) {
      findings.push(
        stepErr(
          `Step ${idx}: "${field}" coordinates "x" and "y" must be finite numbers.`,
          'Pass finite numeric coordinates { "x": 200, "y": 120 }.',
        ),
      );
      return null;
    }
    return { x: raw.x, y: raw.y };
  }
  findings.push(
    stepErr(
      `Step ${idx}: "${field}" must specify exactly one target shape ({ name }, { selector }, or { x, y }).`,
      'Use { "name": "..." }, { "selector": "..." }, or { "x": 0, "y": 0 }.',
    ),
  );
  return null;
}

function validateSingleStep(
  raw: unknown,
  idx: number,
  availableSet: ReadonlySet<string> | null,
  availableList: readonly string[],
  durationSec: number | undefined,
  findings: MotionFinding[],
): UiDemoStep | null {
  if (!isPlainObject(raw)) {
    findings.push(stepErr(`Step ${idx} must be an object.`, 'Format each step as { "t": 0.5, "do": "move", ... }.'));
    return null;
  }
  if (typeof raw.t !== 'number' || !Number.isFinite(raw.t) || raw.t < 0 || raw.t > 600) {
    findings.push(stepErr(`Step ${idx}: "t" must be a finite number in [0, 600].`, 'Set "t" to a non-negative timestamp in seconds.'));
    return null;
  }
  const action = raw.do;
  if (typeof action !== 'string' || !(action in ALLOWED_KEYS_BY_ACTION)) {
    findings.push(
      stepErr(
        `Step ${idx}: unsupported action "${String(action)}".`,
        'Use one of: move, click, type, scroll, zoom, highlight.',
      ),
    );
    return null;
  }
  const typedAction = action as UiDemoStep['do'];
  const allowedKeys = ALLOWED_KEYS_BY_ACTION[typedAction];
  for (const key of Object.keys(raw)) {
    if (!allowedKeys.has(key)) {
      findings.push(
        stepErr(
          `Step ${idx}: unexpected field "${key}" for action "${typedAction}".`,
          `Allowed fields for "${typedAction}": ${[...allowedKeys].join(', ')}.`,
        ),
      );
      return null;
    }
  }
  if (durationSec !== undefined && durationSec > 0 && raw.t > durationSec) {
    findings.push({
      level: 'warn',
      code: 'exec_duration_overrun',
      message: `Step ${idx} starts at ${raw.t.toFixed(2)}s, past clip duration ${durationSec.toFixed(2)}s.`,
      fix: 'Move the step earlier or extend the ui-demo clip duration.',
    });
  }

  if (typedAction === 'move') {
    const to = validateTarget(raw.to, idx, 'to', availableSet, availableList, findings);
    const dur = validateOptionalDur(raw.dur, idx, findings);
    if (!to || dur === null) return null;
    return dur !== undefined ? { t: raw.t, do: 'move', to, dur } : { t: raw.t, do: 'move', to };
  }
  if (typedAction === 'click') {
    const on = validateTarget(raw.on, idx, 'on', availableSet, availableList, findings);
    return on ? { t: raw.t, do: 'click', on } : null;
  }
  if (typedAction === 'type') {
    const into = validateTarget(raw.into, idx, 'into', availableSet, availableList, findings);
    if (typeof raw.text !== 'string' || raw.text.length < 1 || raw.text.length > 1000) {
      findings.push(stepErr(`Step ${idx}: "text" must be a non-empty string up to 1000 characters.`, 'Provide non-empty text to type.'));
      return null;
    }
    if (raw.cps !== undefined && (typeof raw.cps !== 'number' || !Number.isFinite(raw.cps) || raw.cps <= 0 || raw.cps > 120)) {
      findings.push(stepErr(`Step ${idx}: "cps" must be a finite number in (0, 120].`, 'Set "cps" around 12 to 20 characters per second.'));
      return null;
    }
    if (!into) return null;
    return raw.cps !== undefined ? { t: raw.t, do: 'type', into, text: raw.text, cps: raw.cps } : { t: raw.t, do: 'type', into, text: raw.text };
  }
  if (typedAction === 'scroll') {
    if (typeof raw.by !== 'number' || !Number.isFinite(raw.by)) {
      findings.push(stepErr(`Step ${idx}: "by" must be a finite pixel offset.`, 'Pass a numeric scroll offset such as 240 or -180.'));
      return null;
    }
    const dur = validateOptionalDur(raw.dur, idx, findings);
    if (dur === null) return null;
    return dur !== undefined ? { t: raw.t, do: 'scroll', by: raw.by, dur } : { t: raw.t, do: 'scroll', by: raw.by };
  }
  if (typedAction === 'zoom') {
    if (!('to' in raw)) {
      findings.push(stepErr(`Step ${idx}: "zoom" requires "to" (a target object or null to reset).`, 'Set "to": { "name": "..." } or "to": null.'));
      return null;
    }
    const to = raw.to === null ? null : validateTarget(raw.to, idx, 'to', availableSet, availableList, findings);
    if (raw.to !== null && !to) return null;
    if (typeof raw.scale !== 'number' || !Number.isFinite(raw.scale) || raw.scale <= 0 || raw.scale > 8) {
      findings.push(stepErr(`Step ${idx}: "scale" must be a finite number in (0, 8].`, 'Use a zoom scale such as 1.35 or 1 to reset.'));
      return null;
    }
    const dur = validateOptionalDur(raw.dur, idx, findings);
    if (dur === null) return null;
    return dur !== undefined ? { t: raw.t, do: 'zoom', to, scale: raw.scale, dur } : { t: raw.t, do: 'zoom', to, scale: raw.scale };
  }
  const on = validateTarget(raw.on, idx, 'on', availableSet, availableList, findings);
  const dur = validateOptionalDur(raw.dur, idx, findings);
  if (raw.label !== undefined && (typeof raw.label !== 'string' || raw.label.length > 160)) {
    findings.push(stepErr(`Step ${idx}: "label" must be a string up to 160 characters.`, 'Shorten the highlight callout label.'));
    return null;
  }
  if (!on || dur === null) return null;
  return {
    t: raw.t,
    do: 'highlight',
    on,
    ...(raw.label !== undefined ? { label: raw.label } : {}),
    ...(dur !== undefined ? { dur } : {}),
  };
}

export function validateUiDemoSteps(
  raw: unknown,
  options: ValidateUiDemoStepsOptions = {},
): UiDemoStepsValidation {
  const findings: MotionFinding[] = [];
  let parsed: unknown = raw;
  if (typeof raw === 'string') {
    try {
      parsed = JSON.parse(raw);
    } catch {
      const f = stepErr('UI demo "steps" must be valid JSON.', 'Pass a JSON array of step objects.');
      return { ok: false, steps: [], problems: [f], findings: [f] };
    }
  }
  if (!Array.isArray(parsed)) {
    const f = stepErr('UI demo "steps" must be an array.', 'Wrap UI demo steps in a JSON array [ ... ].');
    return { ok: false, steps: [], problems: [f], findings: [f] };
  }
  if (parsed.length > MAX_UI_DEMO_STEPS) {
    const f = stepErr(
      `UI demo has ${parsed.length} steps, exceeding the maximum of ${MAX_UI_DEMO_STEPS}.`,
      `Keep UI demo sequences to at most ${MAX_UI_DEMO_STEPS} steps.`,
    );
    return { ok: false, steps: [], problems: [f], findings: [f] };
  }

  const availableList = options.availableNames ? [...options.availableNames] : [];
  const availableSet = options.availableNames ? new Set(options.availableNames) : null;
  const steps: UiDemoStep[] = [];
  for (let i = 0; i < parsed.length; i += 1) {
    const step = validateSingleStep(parsed[i], i, availableSet, availableList, options.durationSec, findings);
    if (step) steps.push(step);
  }
  const ok = !findings.some((f) => f.level === 'error');
  return { ok, steps: ok ? steps : [], problems: findings, findings };
}
