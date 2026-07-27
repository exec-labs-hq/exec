/**
 * SkillRegistry — composable capability packages (impl guide §7; build order
 * step 8).
 *
 * A skill is a folder: SKILL.md (front-matter {name, description} + body) +
 * skill.json (manifest with dependencies, tools, hooks). Discovery is cheap —
 * only {name, description} of every skill is read at startup and placed in the
 * system prompt. The SKILL.md body and the skill's tools/hooks are loaded only
 * when the brain calls load_skill(name): progressive disclosure.
 *
 * Sources, later overriding earlier by name: bundled → ~/.exec → ./.exec.
 */

import { readFileSync, readdirSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type { ToolSpec } from '../../tools/Tool.js';
import type { Hook } from '../../hooks/Hook.js';
import type { ToolRegistry } from './ToolRegistry.js';
import type { HookRegistry } from './HookRegistry.js';

const HERE = fileURLToPath(import.meta.url);
const BUNDLED = resolve(HERE, '../../../skills'); // src/skills

export interface SkillManifest {
  name: string;
  description: string;
  dependencies?: string[];
  tools?: string[];
  hooks?: string[];
}

export interface SkillMeta {
  name: string;
  description: string;
}

interface SkillPackage {
  name: string;
  description: string;
  dir: string;
  manifest: SkillManifest;
  activated: boolean;
}

export class SkillRegistry {
  private byName = new Map<string, SkillPackage>();
  private tools: ToolRegistry | null = null;
  private hooks: HookRegistry | null = null;

  /** Give the registry the kernel registries skill activation registers into. */
  attach(tools: ToolRegistry, hooks: HookRegistry): void {
    this.tools = tools;
    this.hooks = hooks;
  }

  /** Discover skills from all sources (later sources override earlier). */
  discover(cwd: string): void {
    for (const src of this.sources(cwd)) this.discoverFrom(src);
  }

  private sources(cwd: string): string[] {
    return [BUNDLED, join(homedir(), '.exec', 'skills'), join(cwd, '.exec', 'skills')];
  }

  private discoverFrom(dir: string): void {
    let names: string[];
    try {
      names = readdirSync(dir);
    } catch {
      return; // source dir absent — fine
    }
    for (const name of names) {
      const skillDir = join(dir, name);
      try {
        if (!statSync(skillDir).isDirectory()) continue;
        const manifest = JSON.parse(
          readFileSync(join(skillDir, 'skill.json'), 'utf-8'),
        ) as SkillManifest;
        const description = manifest.description || frontMatter(skillDir).description || '';
        this.byName.set(manifest.name, {
          name: manifest.name,
          description,
          dir: skillDir,
          manifest,
          activated: false,
        });
      } catch {
        // not a valid skill package — skip
      }
    }
  }

  /** {name, description} of every skill — cheap to place in the system prompt. */
  catalog(): SkillMeta[] {
    return [...this.byName.values()].map((p) => ({ name: p.name, description: p.description }));
  }

  get(name: string): SkillMeta | undefined {
    const p = this.byName.get(name);
    return p && { name: p.name, description: p.description };
  }

  register(meta: SkillMeta): void {
    if (this.byName.has(meta.name)) return;
    this.byName.set(meta.name, {
      name: meta.name,
      description: meta.description,
      dir: '',
      manifest: { name: meta.name, description: meta.description },
      activated: false,
    });
  }

  /**
   * Activate a skill: resolve dependencies first, register its tools and hooks
   * into the kernel, and return the SKILL.md body for injection into context.
   */
  async activate(name: string): Promise<string> {
    const pkg = this.byName.get(name);
    if (!pkg) throw new Error(`unknown skill: ${name}`);
    const body = pkg.dir ? skillBody(pkg.dir) : '';
    if (pkg.activated) return body;

    for (const dep of pkg.manifest.dependencies ?? []) await this.activate(dep);

    for (const rel of pkg.manifest.tools ?? []) {
      for (const t of await loadModule<ToolSpec>(pkg.dir, rel)) this.tools?.register(t);
    }
    for (const rel of pkg.manifest.hooks ?? []) {
      for (const h of await loadModule<Hook>(pkg.dir, rel)) this.hooks?.register(h);
    }

    pkg.activated = true;
    return body;
  }
}

// --- file helpers ---------------------------------------------------------

function readSkillMd(dir: string): string {
  try {
    return readFileSync(join(dir, 'SKILL.md'), 'utf-8');
  } catch {
    return '';
  }
}

/** Parse the YAML-ish front-matter block of SKILL.md (no yaml dependency). */
function frontMatter(dir: string): Record<string, string> {
  const text = readSkillMd(dir);
  const m = text.match(/^---\n([\s\S]*?)\n---/);
  const out: Record<string, string> = {};
  if (!m) return out;
  for (const line of m[1].split('\n')) {
    const idx = line.indexOf(':');
    if (idx === -1) continue;
    out[line.slice(0, idx).trim()] = line.slice(idx + 1).trim();
  }
  return out;
}

/** SKILL.md instructions (everything after the front-matter block). */
function skillBody(dir: string): string {
  const text = readSkillMd(dir);
  const m = text.match(/^---\n[\s\S]*?\n---\n?([\s\S]*)$/);
  return (m ? m[1] : text).trim();
}

/** Import a skill module and normalize its export to an array of T. */
async function loadModule<T>(dir: string, rel: string): Promise<T[]> {
  const abs = join(dir, rel);
  const mod = await import(pathToFileURL(abs).href);
  const exp = mod.default ?? mod.tool ?? mod.hook ?? mod;
  return Array.isArray(exp) ? exp : [exp];
}
