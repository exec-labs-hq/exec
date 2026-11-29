import { registerUserMcpServerHandlers } from './user-mcp-server-handlers.js';
import { registerMcpClientHandlers } from './mcp-client-handlers.js';
import type { Page } from '@playwright/test';
import { checkHostContract, HostContractFault } from './contract-fault.js';
import { HostDisposedError, OwnedTasks } from './owned-tasks.js';
import { assertKnownCommand } from '../contracts/command-map.js';
import { validateCommandResponse } from '../contracts/dto-validators.js';
import { validateEventPayload } from '../contracts/event-map.js';
import { createSeedState, type E2eSeedOptions, type E2eSeedState } from '../fixtures/seed-state.js';
import { registerArtifactBrowserTerminalAndVoiceHandlers } from './artifact-browser-terminal-voice-handlers.js';
import { registerAuthHandlers } from './auth-handlers.js';
import { registerHarnessAndTaskHandlers } from './harness-task-handlers.js';
import { registerLoopsPlansAndReviewsHandlers } from './loops-plans-reviews-handlers.js';
import { registerMemoryAndNotificationsHandlers } from './memory-notifications-handlers.js';
import { registerOrchestrationAndSettingsHandlers } from './orchestration-settings-handlers.js';
import { registerOrchestrationSwarmHandlers } from './orchestration-swarm-handlers.js';
import { registerProjectAndGitHandlers } from './project-git-handlers.js';
import { registerLibraryHandlers } from './library-handlers.js';
import { registerPersonalResourceHandlers } from './personal-resource-handlers.js';
import { registerStudioCommandHandlers } from './studio-commands-handlers.js';
import { registerSshHostHandlers } from './ssh-host-handlers.js';
import { StudioHostAdapter } from './studio-host-adapter.js';

export type CommandHandler = (
  args: Record<string, unknown>,
  webviewLabel: string,
) => Promise<unknown> | unknown;

export interface RecordedInvocation {
  readonly webviewLabel: string;
  readonly command: string;
  readonly args: Record<string, unknown>;
  readonly timestamp: number;
}

export class PlaywrightTauriHost {
  readonly state: E2eSeedState;
  readonly studio: StudioHostAdapter;
  private readonly handlers = new Map<string, CommandHandler>();
  private readonly overrides = new Map<string, CommandHandler>();
  private readonly pages = new Map<string, Set<Page>>();
  private readonly pageLabels = new Map<Page, string>();
  private readonly closeListeners = new WeakSet<Page>();
  private readonly tasks = new OwnedTasks();
  private readonly invocations: RecordedInvocation[] = [];
  private readonly openedExternalUrls: string[] = [];
  private readonly pickedFolders: string[] = [];
  private consoleFocused = true;
  private readonly holds = new Map<string, {
    promise: Promise<void>;
    release: () => void;
    reject: (reason: unknown) => void;
    notifyCalled: (args: Record<string, unknown>) => void;
    settle: (result: { ok: true; value: unknown } | { ok: false; error: unknown }) => void;
  }>();
  private readonly failures = new Map<string, unknown>();

  constructor(options: E2eSeedOptions = {}) {
    this.state = createSeedState(options);
    this.studio = new StudioHostAdapter((event, payload) => this.emit(event, payload));
    registerAuthHandlers(this);
    registerMcpClientHandlers(this);
    registerUserMcpServerHandlers(this);
    registerStudioCommandHandlers(this);
    registerProjectAndGitHandlers(this);
    registerLibraryHandlers(this);
    registerPersonalResourceHandlers(this);
    registerHarnessAndTaskHandlers(this);
    registerLoopsPlansAndReviewsHandlers(this);
    registerMemoryAndNotificationsHandlers(this);
    registerOrchestrationAndSettingsHandlers(this);
    registerOrchestrationSwarmHandlers(this);
    registerArtifactBrowserTerminalAndVoiceHandlers(this);
    registerSshHostHandlers(this);
  }

  registerHandler(command: string, handler: CommandHandler): void {
    assertKnownCommand(command);
    if (this.handlers.has(command)) throw new Error(`Duplicate command handler registration for "${command}"`);
    this.handlers.set(command, handler);
  }

  overrideCommand(command: string, handler: CommandHandler): void {
    assertKnownCommand(command);
    this.overrides.set(command, handler);
  }

  registeredCommands(): string[] {
    return [...this.handlers.keys()].sort();
  }

  attachPage(label: string, page: Page): void {
    if (page.isClosed()) return;
    const previous = this.pageLabels.get(page);
    if (previous !== undefined && previous !== label) this.removePage(previous, page);
    let pages = this.pages.get(label);
    if (!pages) {
      pages = new Set();
      this.pages.set(label, pages);
    }
    pages.add(page);
    this.pageLabels.set(page, label);
    if (!this.closeListeners.has(page)) {
      this.closeListeners.add(page);
      page.once('close', () => {
        const current = this.pageLabels.get(page);
        if (current !== undefined) this.removePage(current, page);
        this.pageLabels.delete(page);
      });
    }
  }

  private removePage(label: string, page: Page): void {
    const pages = this.pages.get(label);
    pages?.delete(page);
    if (pages?.size === 0) this.pages.delete(label);
  }

  private allPages(): Page[] {
    return [...new Set([...this.pages.values()].flatMap((pages) => [...pages]))];
  }

  holdCommand(command: string): {
    release: () => void;
    reject: (reason: unknown) => void;
    waitForCall: Promise<Record<string, unknown>>;
    waitForSettlement: Promise<{ ok: true; value: unknown } | { ok: false; error: unknown }>;
  } {
    assertKnownCommand(command);
    let release!: () => void;
    let reject!: (reason: unknown) => void;
    let notifyCalled!: (args: Record<string, unknown>) => void;
    let settle!: (result: { ok: true; value: unknown } | { ok: false; error: unknown }) => void;
    const waitForSettlement = new Promise<{ ok: true; value: unknown } | { ok: false; error: unknown }>((resolve) => {
      settle = resolve;
    });
    const waitForCall = new Promise<Record<string, unknown>>((res) => { notifyCalled = res; });
    const promise = new Promise<void>((res, rej) => {
      release = () => { this.holds.delete(command); res(); };
      reject = (reason: unknown) => { this.holds.delete(command); rej(reason); };
    });
    this.holds.set(command, { promise, release, reject, notifyCalled, settle });
    return { release, reject, waitForCall, waitForSettlement };
  }

  failNext(command: string, error: unknown): void {
    assertKnownCommand(command);
    this.failures.set(command, error);
  }

  getInvocations(command?: string): readonly RecordedInvocation[] {
    return command ? this.invocations.filter((i) => i.command === command) : this.invocations;
  }

  clearInvocations(): void {
    this.invocations.length = 0;
  }

  getOpenedExternalUrls(): readonly string[] {
    return this.openedExternalUrls;
  }

  grantPickedFolder(folder: string): void {
    const normalized = folder.replace(/\/+$/, '') || '/';
    const existing = this.pickedFolders.indexOf(normalized);
    if (existing !== -1) this.pickedFolders.splice(existing, 1);
    this.pickedFolders.push(normalized);
    if (this.pickedFolders.length > 64) this.pickedFolders.shift();
  }

  isPickedFolderGranted(folder: string): boolean {
    const normalized = folder.replace(/\/+$/, '') || '/';
    return this.pickedFolders.includes(normalized);
  }

  async emit(event: string, payload: unknown): Promise<void> {
    checkHostContract(event, () => validateEventPayload(event, payload));
    if (event === 'harness:event' && payload && typeof payload === 'object') {
      (this as any).recordHarnessEventInLedger?.(payload as Record<string, unknown>);
    }
    await this.deliverEvent(event, payload, null);
  }

  async emitTo(targetLabel: string, event: string, payload: unknown): Promise<void> {
    checkHostContract(event, () => validateEventPayload(event, payload));
    await this.deliverEvent(event, payload, targetLabel);
  }

  private async deliverEvent(event: string, payload: unknown, target: string | null): Promise<void> {
    if (event === 'dock:changed' && payload && typeof payload === 'object' && 'docked' in payload) {
      this.consoleFocused = Boolean(payload.docked);
    }
    await Promise.all(this.allPages().filter((page) => !page.isClosed()).map(async (page) => {
      try {
        await page.evaluate(({ event, payload, target }) => {
          (window as any).__exec_e2e_deliver_event?.(event, payload, target);
        }, { event, payload, target });
      } catch (error) {
        // Navigation can destroy the document receiving an event; live-page errors must surface.
        if (!page.isClosed() && !String(error).includes('Execution context was destroyed')) throw error;
      }
    }));
  }

  async sendChannelMessage(webviewLabel: string, channelRef: string, index: number, message: unknown): Promise<void> {
    const callbackId = Number(channelRef.replace(/^__CHANNEL__:/, ''));
    const pageSet = this.pages.get(webviewLabel);
    if (!pageSet) return;
    for (const page of pageSet) {
      if (page.isClosed()) continue;
      await page.evaluate(({ cbId, raw }) => { (window as any).__exec_e2e_deliver_channel?.(cbId, raw); }, { cbId: callbackId, raw: { index, message } }).catch(() => undefined);
    }
  }

  async invoke(webviewLabel: string, command: string, args: Record<string, unknown> = {}): Promise<unknown> {
    checkHostContract(command, () => assertKnownCommand(command));
    this.invocations.push({ webviewLabel, command, args, timestamp: Date.now() });

    if (command === 'plugin:event|listen' || command === 'plugin:event|unlisten') return null;
    if (command === 'plugin:event|emit') { await this.emit(String(args.event ?? ''), args.payload ?? {}); return null; }
    if (command === 'plugin:event|emit_to') {
      const target = args.target as { label?: string } | string | undefined;
      const label = typeof target === 'string' ? target : target?.label;
      if (label) await this.emitTo(label, String(args.event ?? ''), args.payload ?? {});
      else if ((target as { kind?: string } | undefined)?.kind === 'Any') {
        await this.emit(String(args.event ?? ''), args.payload ?? {});
      }
      return null;
    }
    if (command === 'plugin:opener|open_url') { this.openedExternalUrls.push(String(args.url ?? '')); return null; }
    if (command === 'plugin:window|is_fullscreen') return false;
    if (command === 'plugin:window|scale_factor') return 1;
    // The Console under test is the window a person is working in, so it has native focus.
    if (command === 'plugin:window|is_focused') return this.consoleFocused;
    if (command === 'plugin:webview|get_all_webviews') {
      return [{ windowLabel: 'console', label: 'console' }, { windowLabel: 'auth', label: 'auth' }];
    }
    if (command.startsWith('plugin:')) return null;

    const hold = this.holds.get(command);
    try {
      if (hold) { hold.notifyCalled(args); await hold.promise; }
      if (this.disposed) throw new HostDisposedError();
      if (this.failures.has(command)) {
        const error = this.failures.get(command);
        this.failures.delete(command);
        throw error;
      }
      const handler = this.overrides.get(command) ?? this.handlers.get(command);
      if (!handler) throw new HostContractFault(command, new Error('No handler registered'));
      const result = await handler(args, webviewLabel);
      checkHostContract(command, () => validateCommandResponse(command, result));
      if (command === 'pick_folder' && typeof result === 'string' && result.length > 0) {
        this.grantPickedFolder(result);
      }
      hold?.settle({ ok: true, value: result });
      return result;
    } catch (error) {
      hold?.settle({ ok: false, error });
      throw error;
    }
  }

  get disposed(): boolean { return this.tasks.disposed; }

  scheduleTask(delayMs: number, task: () => Promise<unknown>): void {
    this.tasks.schedule(delayMs, task);
  }

  async dispose(): Promise<void> {
    this.tasks.disposed = true;
    for (const hold of this.holds.values()) hold.release();
    this.holds.clear();
    const errors: unknown[] = [];
    try { await this.tasks.dispose(); } catch (error) { errors.push(error); }
    try { await this.studio.dispose(); } catch (error) { errors.push(error); }
    this.pages.clear();
    this.pageLabels.clear();
    if (errors.length) throw new AggregateError(errors, 'Test-host disposal failed');
  }
}
