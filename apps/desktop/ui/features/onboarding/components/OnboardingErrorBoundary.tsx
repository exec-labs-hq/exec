import { Component, type ReactNode } from 'react';

import { createLogger } from '../../../platform/logging/index.js';

const log = createLogger('onboarding');

interface Props {
  children: ReactNode;
  /** Called once when onboarding cannot render, so the gate can step aside. */
  onError: () => void;
}

/**
 * Onboarding covers the whole window, so a crash in it must never leave a person locked out of Exec.
 * Nothing is saved on a crash, so onboarding tries again next launch.
 */
export class OnboardingErrorBoundary extends Component<Props, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true };
  }

  componentDidCatch(error: Error): void {
    log.error('onboarding crashed', { error });
    this.props.onError();
  }

  render(): ReactNode {
    return this.state.failed ? null : this.props.children;
  }
}
