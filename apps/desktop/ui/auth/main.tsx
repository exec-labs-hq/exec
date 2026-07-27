import '../styles/index.css';
import '../onboarding/onboarding.css';
import { StrictMode, useCallback } from 'react';
import { createRoot } from 'react-dom/client';
import { AppTheme } from '../shared/AppTheme.js';
import { AuthHero } from '../onboarding/steps/AuthHero.js';
import { hideCurrentWindow, openExecConsole } from '../shared/ipc.js';

function AuthApp(): React.JSX.Element {
  const done = useCallback(() => {
    void (async () => {
      await openExecConsole('home');
      await hideCurrentWindow();
    })();
  }, []);

  return (
    <main className="flex h-full flex-col p-3">
      <AuthHero active complete={false} context="returning" onComplete={done} />
    </main>
  );
}

const root = document.getElementById('root');
if (!root) throw new Error('auth: missing #root');
createRoot(root).render(
  <StrictMode>
    <AppTheme mode="dark">
      <AuthApp />
    </AppTheme>
  </StrictMode>,
);
