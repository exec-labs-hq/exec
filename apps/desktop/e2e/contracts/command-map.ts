import rawInventory from '../../../../packages/core/src/exec-protocol/command-inventory.generated.json' with { type: 'json' };

export type CommandScope = 'core' | 'shell';
export type CommandLane = 'unary' | 'stream' | 'shell';

export interface CommandContractEntry {
  readonly name: string;
  readonly scope: CommandScope;
  readonly lane: CommandLane;
  readonly area: string;
}

export interface CommandInventoryDocument {
  readonly schema_version: number;
  readonly command_count: number;
  readonly core_command_count: number;
  readonly shell_command_count: number;
  readonly commands: readonly CommandContractEntry[];
}

export const COMMAND_INVENTORY = rawInventory as unknown as CommandInventoryDocument;

/**
 * Additional core daemon command served in `exec-daemon/src/dispatch/orchestration.rs`
 * and called by `ui/features/orchestration/api/roles.ts`.
 */
export const EXTRA_DAEMON_COMMANDS: readonly CommandContractEntry[] = [
  {
    name: 'orchestration_worker_models',
    scope: 'core',
    lane: 'unary',
    area: 'orchestration',
  },
];

/**
 * Tauri v2 internal plugin commands invoked by `@tauri-apps/api` and `@tauri-apps/plugin-*`.
 */
export const TAURI_PLUGIN_COMMANDS = new Set<string>([
  'plugin:event|listen',
  'plugin:event|unlisten',
  'plugin:event|emit',
  'plugin:event|emit_to',
  'plugin:opener|open_url',
  'plugin:window|is_fullscreen',
  'plugin:window|is_focused',
  'plugin:window|scale_factor',
  'plugin:window|toggle_maximize',
  'plugin:window|start_dragging',
  'plugin:window|internal_on_mousedown',
  'plugin:window|set_focus',
  'plugin:window|show',
  'plugin:window|hide',
  'plugin:window|close',
  'plugin:webview|get_all_webviews',
  'plugin:global-shortcut|register',
  'plugin:global-shortcut|unregister',
  'plugin:global-shortcut|is_registered',
]);

export const COMMAND_INVENTORY_MAP: ReadonlyMap<string, CommandContractEntry> = new Map(
  [...COMMAND_INVENTORY.commands, ...EXTRA_DAEMON_COMMANDS].map((entry) => [entry.name, entry]),
);

export const STUDIO_SHELL_COMMANDS: readonly string[] = COMMAND_INVENTORY.commands
  .filter((entry) => entry.area === 'studio')
  .map((entry) => entry.name);

export function isKnownApplicationCommand(command: string): boolean {
  return COMMAND_INVENTORY_MAP.has(command);
}

export function isKnownTauriPluginCommand(command: string): boolean {
  return TAURI_PLUGIN_COMMANDS.has(command);
}

export function assertKnownCommand(command: string): CommandContractEntry | null {
  if (TAURI_PLUGIN_COMMANDS.has(command)) {
    return null;
  }
  const entry = COMMAND_INVENTORY_MAP.get(command);
  if (!entry) {
    throw new Error(
      `Unknown IPC command "${command}" is not in command-inventory.generated.json or TAURI_PLUGIN_COMMANDS`,
    );
  }
  return entry;
}
