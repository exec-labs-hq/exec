/** Builds the dictation controller the first time a dictation command arrives.
 *
 * Why: most hosts never dictate, and a controller holds a socket slot and audio buffers, so none
 * of it exists until it is asked for. How it fits: `main.ts` owns one of these and passes
 * `get(active)` to the command dispatcher.
 */
import { wsSocketFactory } from '../voice/realtime/socket.js';
import { DictationClient, dictationUrl } from './dictationClient.js';
import { DictationController, type DictationControllerDeps } from './dictationController.js';
import type { Runtime } from './hostTypes.js';

export interface DictationHostDeps {
  /** A bearer token good for at least this many more seconds. */
  token(minValiditySeconds: number): Promise<string>;
  /** Open or close the microphone for dictation; true when the engine is running. */
  mic(active: Runtime, open: boolean): boolean;
  send: DictationControllerDeps['send'];
  log: DictationControllerDeps['log'];
}

export function createLazyDictation(deps: DictationHostDeps) {
  let controller: DictationController | null = null;
  return {
    get(active: Runtime): DictationController {
      controller ??= new DictationController({
        client: new DictationClient({
          url: (language) => dictationUrl(active.resolveApiBaseUrl ? active.resolveApiBaseUrl() : active.apiBaseUrl, language),
          authorization: () => deps.token(30),
          socketFactory: wsSocketFactory,
        }),
        frames: (callback) => active.engine.onFrame(callback),
        mic: (open) => deps.mic(active, open),
        send: deps.send,
        log: deps.log,
      });
      return controller;
    },
    cancel(): void { controller?.cancel(); },
    dispose(): void {
      const previous = controller;
      controller = null;
      previous?.dispose();
      if (previous !== null) deps.log('dictation controller retired');
    },
  };
}
