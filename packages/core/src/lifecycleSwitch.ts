/**
 * Validated `EXEC_OPT_*` lifecycle switches, the TypeScript twin of
 * `exec-domain/src/lifecycle_switch.rs`. Both parse the same cases, listed in
 * `exec-protocol/lifecycle-switch.cases.json`.
 *
 * Unset or empty means the shipped default for that switch (`DEFAULT_ON`). `0` always restores the
 * previous lifecycle and `1` always enables the optimization. Any other value keeps the previous
 * lifecycle and reports one diagnostic, so a typo can never half-enable a behavior. A switch never
 * bypasses authorization, privacy or paid-work retention.
 */

export const LAZY_DICTATION = 'EXEC_OPT_LAZY_DICTATION';

/** Switches that ship on. Add a name only after its live qualification. */
export const DEFAULT_ON: readonly string[] = [];

export type SwitchValue = 'off' | 'on' | 'invalid';

export function parseSwitch(raw: string | undefined, defaultOn: boolean): SwitchValue {
  const value = raw?.trim();
  if (value === undefined || value === '') return defaultOn ? 'on' : 'off';
  if (value === '0') return 'off';
  return value === '1' ? 'on' : 'invalid';
}

const reported = new Set<string>();

/** An invalid value is reported once per name and counts as disabled. */
export function lifecycleSwitchEnabled(
  name: string,
  env: Readonly<Record<string, string | undefined>> = process.env,
  report: (message: string) => void = (message) => process.stderr.write(`${message}\n`),
  defaultOn: readonly string[] = DEFAULT_ON,
): boolean {
  const value = parseSwitch(env[name], defaultOn.includes(name));
  if (value === 'invalid' && !reported.has(name)) {
    reported.add(name);
    report(`[lifecycle] ${name} must be 0 or 1; keeping the previous lifecycle`);
  }
  return value === 'on';
}
