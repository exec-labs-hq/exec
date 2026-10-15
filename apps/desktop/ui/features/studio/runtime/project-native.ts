import * as Y from "yjs";
import type { ProjectDoc } from "@exec-studio/sync";
import type { StudioHistoryState } from "../model/project-view.js";
import { encode } from "./project-bytes.js";

interface NativeResult {
  update: string;
  history: StudioHistoryState;
}
interface Options {
  getEpoch: () => number;
  isLive: () => boolean;
  getCanEdit: () => boolean;
  settle: () => void;
  drain: () => Promise<void>;
  getProject: () => ProjectDoc | null;
  apply: (update: string) => void;
  history: (state: StudioHistoryState, epoch: number) => void;
  fail: (reason: unknown) => void;
  publish: () => void;
}

/** One retained finite command; retired completions cannot publish state. */
export function createProjectNative(options: Options) {
  let pending: Promise<unknown> | null = null;
  function mutate<T extends NativeResult>(
    invoke: (vector: string) => Promise<T>,
  ): Promise<T | undefined> {
    if (!options.isLive() || !options.getCanEdit() || pending)
      return Promise.resolve(undefined);
    const epoch = options.getEpoch();
    const current = () => options.isLive() && options.getEpoch() === epoch;
    const task = Promise.resolve().then(async () => {
      try {
        if (!current()) return undefined;
        options.settle();
        await options.drain();
        if (!current()) return undefined;
        const project = options.getProject();
        if (!project) return undefined;
        const vector = encode(Y.encodeStateVector(project.doc));
        const result = await invoke(vector);
        if (!current() || options.getProject() !== project) return undefined;
        options.apply(result.update);
        options.history(result.history, epoch);
        return result;
      } catch (reason) {
        if (!current()) return undefined;
        options.fail(reason);
        throw reason;
      }
    });
    pending = task;
    options.publish();
    const release = () => {
      if (pending !== task) return;
      pending = null;
      if (current()) options.publish();
    };
    void task.then(release, release);
    return task;
  }
  return {
    mutate,
    get pending() {
      return pending;
    },
  };
}
