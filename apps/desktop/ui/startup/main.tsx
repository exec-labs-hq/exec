import '../styles/index.css';
import { Button } from '@astryxdesign/core/Button';
import { Card } from '@astryxdesign/core/Card';
import { Icon } from '@astryxdesign/core/Icon';
import { HStack, VStack } from '@astryxdesign/core/Stack';
import { Heading, Text } from '@astryxdesign/core/Text';
import { StrictMode, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { AppTheme } from '../shared/AppTheme.js';
import type { StartupSnapshot } from '../shared/events.js';
import { getStartupState, quitStartup, retryStartup } from '../shared/ipc.js';
import { useCoreEvent } from '../shared/react/index.js';
import { startupDetail } from './startup-state.js';

function StartupApp(): React.JSX.Element {
  const [snapshot, setSnapshot] = useState<StartupSnapshot | null>(null);
  const [acting, setActing] = useState(false);

  useCoreEvent('startup:changed', setSnapshot);
  useEffect(() => {
    let mounted = true;
    void getStartupState().then((state) => {
      if (mounted) setSnapshot(state);
    });
    const timer = window.setInterval(() => {
      void getStartupState().then((state) => {
        if (mounted) setSnapshot(state);
      });
    }, 500);
    return () => {
      mounted = false;
      window.clearInterval(timer);
    };
  }, []);

  const retry = async (): Promise<void> => {
    if (acting) return;
    setActing(true);
    try {
      await retryStartup();
    } finally {
      setActing(false);
    }
  };

  const quit = async (): Promise<void> => {
    if (acting) return;
    setActing(true);
    await quitStartup();
  };

  const current = snapshot ?? {
    status: 'progress',
    phase: 'checking_space',
    title: 'Preparing your conversations',
    message: 'Checking available space',
    retryable: false,
    requiredAdditionalBytes: null,
  } satisfies StartupSnapshot;
  const blocked = current.status === 'blocked';
  const detail = startupDetail(current);

  return (
    <main className="grid h-full place-items-center bg-background px-8 pt-6">
      <Card maxWidth={440} padding={5}>
        <VStack gap={4}>
          <HStack gap={3} vAlign="start">
            <Icon icon={blocked ? 'error' : 'info'} color={blocked ? 'error' : 'primary'} size="md" />
            <VStack gap={1}>
              <Heading level={4}>{current.title}</Heading>
              <Text type="supporting" color="secondary" aria-live="polite">
                {detail}
              </Text>
            </VStack>
          </HStack>

          {!blocked && (
            <div
              className="h-[3px] overflow-hidden rounded-full bg-muted"
              role="progressbar"
              aria-label={current.message}
            >
              <div className="h-full w-2/5 animate-pulse rounded-full bg-primary" />
            </div>
          )}

          <HStack gap={2} hAlign="end">
            {blocked && current.retryable && (
              <Button
                label={acting ? 'Trying again...' : 'Try again'}
                variant="primary"
                isDisabled={acting}
                clickAction={retry}
              />
            )}
            <Button
              label={current.status === 'quitting' ? 'Closing...' : 'Quit Exec'}
              variant={blocked && !current.retryable ? 'primary' : 'secondary'}
              isDisabled={acting || current.status === 'quitting'}
              clickAction={quit}
            />
          </HStack>
        </VStack>
      </Card>
    </main>
  );
}

const root = document.getElementById('root');
if (!root) throw new Error('startup: missing #root');
createRoot(root).render(
  <StrictMode>
    <AppTheme mode="dark">
      <StartupApp />
    </AppTheme>
  </StrictMode>,
);
