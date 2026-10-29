import type { HarnessFilePolicy } from '../../../protocol.js';

const MUTATING_NATIVE_TOOLS = new Set(['bash', 'edit', 'write']);

/** Pi's allowlist covers native and extension tools, including Exec's catalog. */
export function piToolPolicyArgs(
  policy: HarnessFilePolicy | undefined,
  tools: readonly { name: string }[] = [],
): string[] {
  if (policy !== 'read_only') return [];
  const custom = tools.map((tool) => tool.name).filter((name) => !MUTATING_NATIVE_TOOLS.has(name));
  const names = ['read', 'grep', 'find', 'ls', ...custom];
  return ['--tools', names.join(',')];
}
