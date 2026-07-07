/**
 * Built-in tool set. Registered into the ToolRegistry first; user/project and
 * skill-contributed tools layer over these by name.
 */

import type { ToolSpec } from './Tool.js';
import { fsTools } from './fs.js';
import { bashTools } from './bash.js';
import { searchTools } from './search.js';
import { gitTools } from './git.js';

export const builtinTools: ToolSpec[] = [...fsTools, ...bashTools, ...searchTools, ...gitTools];

export type { ToolSpec } from './Tool.js';
