import type { PlanToolPolicy } from './protocol.js';
import { existsSync, realpathSync } from 'node:fs';
import { isAbsolute, relative, resolve, sep } from 'node:path';

export type PlanToolDecision =
  | { readonly outcome: 'allow' }
  | { readonly outcome: 'deny'; readonly reason: string };

export const DEFAULT_PLAN_TOOL_POLICY: PlanToolPolicy = {
  writeTools: ['edit', 'multiedit', 'write', 'notebookedit', 'applypatch', 'delete'],
  shellAllowlist: ['rg', 'grep', 'ls', 'find', 'cat', 'head', 'tail', 'wc', 'file', 'tree', 'git'],
  gitSubcommandAllowlist: ['log', 'show', 'diff', 'status', 'ls-files', 'rev-parse', 'cat-file', 'blame'],
};

const READ_TOOLS = new Set(['read', 'glob', 'grep']);
const SHELL_TOOLS = new Set(['bash', 'shell', 'exec', 'execute', 'command']);
const SHELL_METACHARACTERS = /[>|;&`$<\n\r]/u;
const SENSITIVE_PATH_COMPONENT = /(^|[/\\])(?:\.env(?:\.|$)|\.ssh(?:[/\\]|$)|\.aws(?:[/\\]|$)|\.gnupg(?:[/\\]|$)|\.git[/\\]config$|\.(?:npmrc|netrc|pypirc)$|id_(?:rsa|dsa|ecdsa|ed25519)(?:\.|$)|credentials(?:\.|$)|.*\.(?:pem|p12|pfx|key)$)/iu;

function normalizedToolName(toolName: string): string {
  return toolName.replace(/[^a-z]/giu, '').toLowerCase();
}

export function evaluateShellCommand(
  command: string,
  policy: PlanToolPolicy = DEFAULT_PLAN_TOOL_POLICY,
  repositoryRoot?: string,
): PlanToolDecision {
  const trimmed = command.trim();
  if (trimmed === '') {
    return { outcome: 'deny', reason: 'Planning cannot run an empty command.' };
  }
  if (SHELL_METACHARACTERS.test(trimmed)) {
    return { outcome: 'deny', reason: 'Planning cannot redirect or chain commands.' };
  }

  const argv = trimmed.split(/\s+/u);
  const program = argv[0] ?? '';
  if (!policy.shellAllowlist.includes(program)) {
    return { outcome: 'deny', reason: `Planning cannot run ${program}.` };
  }
  if (program === 'git' && !policy.gitSubcommandAllowlist.includes(argv[1] ?? '')) {
    return { outcome: 'deny', reason: 'Planning can only read from git.' };
  }
  if (
    program === 'find'
    && argv.some((argument) => ['-delete', '-exec', '-execdir', '-ok', '-okdir', '-fls', '-fprint', '-fprint0', '-fprintf'].includes(argument))
  ) {
    return { outcome: 'deny', reason: 'Planning can only read with find.' };
  }
  if (
    program === 'git'
    && argv.some((argument) => argument === '-c' || argument.startsWith('--output'))
  ) {
    return { outcome: 'deny', reason: 'Planning can only read from git.' };
  }
  if (
    argv.some((argument) => ['-f', '-F', '--follow', '--retry'].includes(argument))
    && program === 'tail'
  ) {
    return { outcome: 'deny', reason: 'Planning cannot follow an unbounded file stream.' };
  }
  if (program === 'grep' && argv.some((argument) => ['-r', '-R', '--recursive'].includes(argument))) {
    return { outcome: 'deny', reason: 'Planning cannot recursively include private files.' };
  }
  if (
    argv.includes('--follow')
    || (['rg', 'grep', 'find', 'tree'].includes(program) && argv.includes('-L'))
  ) {
    return { outcome: 'deny', reason: 'Planning cannot follow symbolic links.' };
  }
  if (argv.some((argument) => argument === '--hidden' || argument === '--no-ignore' || /^-u{1,3}$/u.test(argument))) {
    return { outcome: 'deny', reason: 'Planning cannot include ignored private files.' };
  }
  if (repositoryRoot) {
    for (const argument of argv.slice(1)) {
      if (argument.startsWith('-')) continue;
      const pathDecision = evaluateRepositoryPath(argument, repositoryRoot);
      if (pathDecision) return pathDecision;
    }
  }
  return { outcome: 'allow' };
}

export function evaluatePlanToolCall(
  toolName: string,
  toolInput: Readonly<Record<string, unknown>>,
  policy: PlanToolPolicy = DEFAULT_PLAN_TOOL_POLICY,
  repositoryRoot?: string,
): PlanToolDecision {
  const normalized = normalizedToolName(toolName);
  if (policy.writeTools.includes(normalized)) {
    return { outcome: 'deny', reason: 'Planning cannot change your project.' };
  }
  if (READ_TOOLS.has(normalized)) {
    const path = toolInput.path ?? toolInput.file_path ?? toolInput.filePath;
    if (typeof path === 'string' && repositoryRoot) {
      return evaluateRepositoryPath(path, repositoryRoot) ?? { outcome: 'allow' };
    }
    return { outcome: 'allow' };
  }
  if (SHELL_TOOLS.has(normalized)) {
    const command = toolInput.command ?? toolInput.cmd;
    return typeof command === 'string'
      ? evaluateShellCommand(command, policy, repositoryRoot)
      : { outcome: 'deny', reason: 'Planning cannot run an unreadable command.' };
  }
  return { outcome: 'deny', reason: `Planning cannot use ${toolName}.` };
}

function evaluateRepositoryPath(path: string, repositoryRoot: string): PlanToolDecision | undefined {
  const unquoted = path.replace(/^["']|["']$/gu, '');
  if (unquoted.startsWith('~') || SENSITIVE_PATH_COMPONENT.test(unquoted)) {
    return { outcome: 'deny', reason: 'Planning cannot read private credential files.' };
  }
  const root = resolve(repositoryRoot);
  const candidate = isAbsolute(unquoted) ? resolve(unquoted) : resolve(root, unquoted);
  const lexicalRelative = relative(root, candidate);
  if (lexicalRelative === '..' || lexicalRelative.startsWith(`..${sep}`) || isAbsolute(lexicalRelative)) {
    return { outcome: 'deny', reason: 'Planning can only read this project.' };
  }
  if (existsSync(root) && existsSync(candidate)) {
    const realRoot = realpathSync(root);
    const realCandidate = realpathSync(candidate);
    const physicalRelative = relative(realRoot, realCandidate);
    if (physicalRelative === '..' || physicalRelative.startsWith(`..${sep}`) || isAbsolute(physicalRelative)) {
      return { outcome: 'deny', reason: 'Planning can only read this project.' };
    }
  }
  return undefined;
}
