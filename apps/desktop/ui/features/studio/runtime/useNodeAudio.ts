import { useCallback, useEffect, useState } from 'react';
import {
  studioMediaLease,
  studioMediaLeasedSource,
} from '../../../platform/tauri/studio/media-lease.js';

const HASH_PATTERN = /^[a-f0-9]{40}$/;
const AUDIO_EXTS = new Set(['m4a', 'mp3', 'wav', 'aac', 'aiff']);

export interface PlayableAudioClip {
  nodeId: string;
  hash: string;
  ext: string;
  durationMs?: number;
  trimOutMs?: number;
  fadeOutMs?: number;
}

export interface NodeAudioController {
  playingNodeId: string | null;
  progressRatio: number;
  toggle: (clip: PlayableAudioClip) => Promise<void>;
  stop: () => void;
}

interface SharedAudioState {
  element: HTMLAudioElement | null;
  ownerId: symbol | null;
  projectId: string | null;
  activeClip: PlayableAudioClip | null;
  progressRatio: number;
  playEpoch: number;
  subscribers: Set<() => void>;
}

const shared: SharedAudioState = {
  element: null,
  ownerId: null,
  projectId: null,
  activeClip: null,
  progressRatio: 0,
  playEpoch: 0,
  subscribers: new Set(),
};

function notify(): void {
  for (const listener of shared.subscribers) listener();
}

function getOrCreateElement(): HTMLAudioElement {
  if (shared.element) return shared.element;
  const el = new Audio();
  el.preload = 'metadata';

  const onTimeUpdate = () => {
    const clip = shared.activeClip;
    if (!clip) return;
    const effectiveEndMs =
      clip.trimOutMs ?? clip.durationMs ?? (Number.isFinite(el.duration) ? el.duration * 1000 : 0);
    const currentMs = el.currentTime * 1000;
    if (clip.trimOutMs !== undefined && currentMs >= clip.trimOutMs) {
      releaseSharedAudio();
      return;
    }
    if (clip.trimOutMs !== undefined && clip.fadeOutMs && clip.fadeOutMs > 0) {
      const fadeStartMs = Math.max(0, clip.trimOutMs - clip.fadeOutMs);
      if (currentMs >= fadeStartMs) {
        const remaining = Math.max(0, clip.trimOutMs - currentMs);
        el.volume = Math.max(0, Math.min(1, remaining / clip.fadeOutMs));
      } else {
        el.volume = 1;
      }
    } else {
      el.volume = 1;
    }
    shared.progressRatio =
      effectiveEndMs > 0 ? Math.max(0, Math.min(1, currentMs / effectiveEndMs)) : 0;
    notify();
  };

  const onEnded = () => {
    releaseSharedAudio();
  };

  el.addEventListener('timeupdate', onTimeUpdate);
  el.addEventListener('ended', onEnded);
  el.addEventListener('error', onEnded);
  shared.element = el;
  return el;
}

export function releaseSharedAudio(): void {
  shared.playEpoch += 1;
  const el = shared.element;
  shared.activeClip = null;
  shared.ownerId = null;
  shared.progressRatio = 0;
  if (el) {
    try {
      el.pause();
      el.currentTime = 0;
      el.volume = 1;
      el.removeAttribute('src');
      el.load();
    } catch {
      // Ignore detached DOM errors during teardown.
    }
  }
  notify();
}

export function resetSharedNodeAudioForTests(): void {
  releaseSharedAudio();
  shared.element = null;
  shared.projectId = null;
  shared.playEpoch = 0;
  shared.subscribers.clear();
}

/** Releases active node audio whenever the owning Canvas tab hides or unmounts. */
export function useNodeAudioVisibility(projectId: string | null, isVisible: boolean): void {
  useEffect(() => {
    if (!isVisible && shared.projectId === projectId) {
      releaseSharedAudio();
    }
  }, [isVisible, projectId]);

  useEffect(() => {
    return () => {
      if (shared.projectId === projectId) {
        releaseSharedAudio();
      }
    };
  }, [projectId]);
}

/**
 * Shared single-<audio> preview controller for Canvas audio nodes.
 * Mints a short-lived SL04 media lease, guards async resolution with a call epoch,
 * allocates at most ONE HTMLAudioElement, releases via `removeAttribute('src'); load()`,
 * and never invokes Web Audio `decodeAudioData`.
 */
export function useNodeAudio(projectId: string | null): NodeAudioController {
  const [, setTick] = useState(0);
  const [ownerId] = useState(() => Symbol('node-audio-owner'));

  useEffect(() => {
    const rerender = () => setTick((n) => n + 1);
    shared.subscribers.add(rerender);
    return () => {
      shared.subscribers.delete(rerender);
      if (shared.ownerId === ownerId || shared.subscribers.size === 0) {
        releaseSharedAudio();
      }
    };
  }, [ownerId]);

  useEffect(() => {
    if (shared.projectId && shared.projectId !== projectId && shared.ownerId === ownerId) {
      releaseSharedAudio();
    }
  }, [ownerId, projectId]);

  const stop = useCallback(() => {
    releaseSharedAudio();
  }, []);

  const toggle = useCallback(
    async (clip: PlayableAudioClip): Promise<void> => {
      const ext = clip.ext.toLowerCase();
      if (!projectId || !HASH_PATTERN.test(clip.hash) || !AUDIO_EXTS.has(ext)) return;
      if (shared.activeClip?.nodeId === clip.nodeId && shared.projectId === projectId) {
        releaseSharedAudio();
        return;
      }
      if (shared.activeClip) {
        releaseSharedAudio();
      }
      const myEpoch = ++shared.playEpoch;
      let token: string;
      try {
        const lease = await studioMediaLease({ project_id: projectId, hash: clip.hash });
        token = lease.token;
      } catch {
        return;
      }
      if (shared.playEpoch !== myEpoch) return;

      const url = studioMediaLeasedSource(
        projectId,
        clip.hash,
        { kind: 'original', ext },
        token,
      );
      if (!url) return;

      const el = getOrCreateElement();
      shared.ownerId = ownerId;
      shared.projectId = projectId;
      shared.activeClip = clip;
      shared.progressRatio = 0;
      el.volume = 1;
      el.setAttribute('src', url);
      el.currentTime = 0;
      notify();
      try {
        await el.play();
      } catch {
        if (shared.playEpoch === myEpoch) {
          releaseSharedAudio();
        }
      }
    },
    [ownerId, projectId],
  );

  return {
    playingNodeId:
      shared.projectId === projectId ? (shared.activeClip?.nodeId ?? null) : null,
    progressRatio: shared.projectId === projectId ? shared.progressRatio : 0,
    toggle,
    stop,
  };
}
