import { useCallback, useLayoutEffect, useRef, useState } from 'react';

type PreviewSource = string | { readonly url: string; readonly expiresAt: number };

export interface AudioPreviewItem {
  readonly id: string;
  readonly label: string;
  readonly durationMs?: number | undefined;
  readonly source: () => PreviewSource | null | Promise<PreviewSource | null>;
}

type PreviewStatus = 'loading' | 'playing' | 'paused' | 'error';

interface PreviewState {
  readonly id: string;
  readonly status: PreviewStatus;
  readonly elapsed: number;
  readonly duration: number;
}

interface PreviewSession {
  readonly item: AudioPreviewItem;
  readonly audio: HTMLAudioElement;
  status: PreviewStatus;
  attempt: number;
  expiresAt: number;
  detachSeek?: (() => void) | undefined;
  detach: () => void;
}

export function useAudioPreview(projectId: string, enabled: boolean) {
  const current = useRef<PreviewSession | null>(null);
  const [state, setState] = useState<PreviewState | null>(null);

  const release = useCallback(() => {
    const session = current.current;
    current.current = null;
    if (!session) return;
    session.detach();
    session.audio.pause();
    session.audio.removeAttribute('src');
    session.audio.load();
  }, []);

  const stop = useCallback(() => {
    release();
    setState(null);
  }, [release]);

  useLayoutEffect(() => {
    stop();
    return release;
  }, [enabled, projectId, release, stop]);

  function update(session: PreviewSession, status: PreviewStatus) {
    if (current.current !== session) return;
    session.status = status;
    const { audio, item } = session;
    const duration = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : (item.durationMs ?? 0) / 1000;
    setState({ id: item.id, status, elapsed: audio.currentTime, duration });
  }

  function fail(session: PreviewSession) {
    if (current.current !== session) return;
    update(session, 'error');
    release();
  }

  async function play(session: PreviewSession, existingAttempt?: number) {
    const attempt = existingAttempt ?? ++session.attempt;
    try {
      await session.audio.play();
      if (session.attempt === attempt) update(session, 'playing');
    } catch {
      if (session.attempt === attempt) fail(session);
    }
  }

  async function loadSource(session: PreviewSession, resumeAt = 0) {
    const attempt = ++session.attempt;
    try {
      const request = session.item.source();
      // A library URL is synchronous, so WebKit receives play() in the click gesture.
      const source = typeof request === 'string' ? request : await request;
      if (current.current !== session || session.attempt !== attempt) return;
      if (!source) {
        fail(session);
        return;
      }
      session.detachSeek?.();
      session.detachSeek = undefined;
      session.expiresAt = typeof source === 'string' ? Infinity : source.expiresAt;
      session.audio.src = typeof source === 'string' ? source : source.url;
      if (resumeAt > 0) {
        if (session.audio.readyState >= 1) {
          session.audio.currentTime = resumeAt;
        } else {
          const onLoadedMetadata = () => {
            session.detachSeek = undefined;
            if (current.current === session && session.attempt === attempt) {
              session.audio.currentTime = resumeAt;
            }
          };
          session.audio.addEventListener('loadedmetadata', onLoadedMetadata, { once: true });
          session.detachSeek = () => session.audio.removeEventListener('loadedmetadata', onLoadedMetadata);
        }
      }
      await play(session, attempt);
    } catch {
      if (session.attempt === attempt) fail(session);
    }
  }

  async function toggle(item: AudioPreviewItem, document: Document) {
    if (!enabled) return;
    const previous = current.current;
    if (previous?.item.id === item.id) {
      if (previous.status === 'paused') {
        update(previous, 'loading');
        if (Date.now() >= previous.expiresAt) {
          await loadSource(previous, previous.audio.currentTime);
        } else {
          await play(previous);
        }
      } else if (previous.audio.hasAttribute('src')) {
        previous.attempt += 1;
        previous.audio.pause();
        update(previous, 'paused');
      } else {
        stop();
      }
      return;
    }

    release();
    const audio = document.createElement('audio');
    const session: PreviewSession = { item, audio, status: 'loading', attempt: 0, expiresAt: Infinity, detach: () => {} };
    current.current = session;
    const sync = () => update(session, session.status);
    const paused = () => { if (!audio.ended && session.status === 'playing') update(session, 'paused'); };
    const ended = () => { if (current.current === session) stop(); };
    const error = () => fail(session);
    audio.addEventListener('timeupdate', sync);
    audio.addEventListener('durationchange', sync);
    audio.addEventListener('pause', paused);
    audio.addEventListener('ended', ended);
    audio.addEventListener('error', error);
    session.detach = () => {
      session.detachSeek?.();
      session.detachSeek = undefined;
      audio.removeEventListener('timeupdate', sync);
      audio.removeEventListener('durationchange', sync);
      audio.removeEventListener('pause', paused);
      audio.removeEventListener('ended', ended);
      audio.removeEventListener('error', error);
    };
    update(session, 'loading');
    await loadSource(session);
  }

  return { state: enabled ? state : null, stop, toggle };
}

export type AudioPreview = ReturnType<typeof useAudioPreview>;
