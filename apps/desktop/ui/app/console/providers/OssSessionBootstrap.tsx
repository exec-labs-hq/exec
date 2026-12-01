import { useEffect, useRef, useState } from 'react';

import { OSS_LOCAL_USER_ID } from '../../../platform/auth/useAppUser.js';
import { createLogger } from '../../../platform/logging/index.js';
import { syncOssSession } from '../../../platform/oss/oss-providers.js';
import { OssStartupNotice, type OssStartupFailure } from './OssStartupNotice.js';

const log = createLogger('auth');
const RETRY_DELAYS_MS = [250, 500, 1_000, 2_000, 4_000] as const;

/** The native shell answers `forbidden` when it is not running in self-hosted mode: retrying cannot help. */
function isModeMismatch(reason: unknown): boolean {
  return typeof reason === 'object' && reason !== null && 'code' in reason && reason.code === 'forbidden';
}

/**
 * Publishes the local OSS principal (`user_osslocal`) and resolved provider keys
 * to native services on Console startup before `NativeSessionGate` opens.
 * If startup cannot complete, it says so on screen instead of leaving a blank window.
 */
export function OssSessionBootstrap({
  onPublished,
}: {
  onPublished: (userId: string) => void;
}): React.JSX.Element | null {
  const onPublishedRef = useRef(onPublished);
  onPublishedRef.current = onPublished;
  const [failure, setFailure] = useState<OssStartupFailure | null>(null);

  useEffect(() => {
    let active = true;
    let timer: number | undefined;

    const attempt = (attemptIndex: number): void => {
      void syncOssSession()
        .then((receipt) => {
          if (!active) return;
          log.info('OSS session synchronized', { authEpoch: receipt.authEpoch });
          onPublishedRef.current(OSS_LOCAL_USER_ID);
        })
        .catch((reason: unknown) => {
          if (!active) return;
          if (isModeMismatch(reason)) {
            log.error('OSS session refused: native shell is not in self-hosted mode', { attempts: attemptIndex + 1 });
            setFailure('mode_mismatch');
            return;
          }
          const delay = RETRY_DELAYS_MS[attemptIndex];
          if (delay !== undefined) {
            log.warn('OSS session synchronization retrying', {
              attempt: attemptIndex + 1,
              error: reason,
            });
            timer = window.setTimeout(() => attempt(attemptIndex + 1), delay);
            return;
          }
          log.error('OSS session synchronization failed', {
            attempts: attemptIndex + 1,
            error: reason,
          });
          setFailure('startup_unavailable');
        });
    };

    attempt(0);

    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, []);

  return failure === null ? null : <OssStartupNotice failure={failure} />;
}
