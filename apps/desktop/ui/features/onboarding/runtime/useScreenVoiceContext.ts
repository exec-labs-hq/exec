import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';

import { onboardingVoiceGesture, type OnboardingRefusalReason } from '../../../platform/tauri/onboarding-voice.js';

export interface ScreenVoiceContext {
  image: string;
  sent: () => void;
}

/** Release reads the current selection synchronously. In hands-free, send after the host locks. */
export function useScreenVoiceContext(
  context: ScreenVoiceContext | undefined,
  handsFreeLocked: boolean,
  onRefusal: (reason: OnboardingRefusalReason) => void,
  readReleaseContext?: () => ScreenVoiceContext | undefined,
) {
  const contextRef = useRef(readReleaseContext);
  const pending = useRef<ScreenVoiceContext>(undefined);
  const [shared, setShared] = useState<ScreenVoiceContext>();
  const resetContext = useCallback(() => {
    pending.current = undefined;
    setShared(undefined);
  }, []);

  useLayoutEffect(() => {
    contextRef.current = readReleaseContext ?? (() => context);
    return () => { contextRef.current = undefined; };
  }, [context, readReleaseContext]);

  useEffect(() => {
    if (!handsFreeLocked || !context || pending.current === context) return;
    pending.current = context;
    let current = true;
    void onboardingVoiceGesture('screen_context', context.image).then((result) => {
      if (result.accepted) context.sent();
      if (!current || pending.current !== context) return;
      if (result.accepted) setShared(context);
      else onRefusal(result.reason ?? 'unavailable');
    }).catch(() => {
      if (current && pending.current === context) onRefusal('unavailable');
    });
    return () => { current = false; };
  }, [context, handsFreeLocked, onRefusal]);

  return { contextRef, resetContext, screenContextShared: shared !== undefined && shared === context };
}
