import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test, vi } from 'vitest';
import type { ComputerWorkspaceTab } from '../../../../entities/workspace-tab/model/types.js';
import { ComputerView } from '../ComputerView.js';

vi.mock('../runtime/useComputerSurface.js', () => ({
  useComputerSurface: () => ({
    containerRef: { current: null },
    containerSize: { width: 0, height: 0 },
    takenOver: true,
    controlError: 'Could not move the app. Try again.',
    targetApp: 'Calculator',
    takeOver: () => {},
    returnToSandbox: () => {},
  }),
}));
vi.mock('@astryxdesign/core/Icon', () => ({ Icon: () => null }));
vi.mock('../components/TakeOverHoverButton.js', () => ({ TakeOverHoverButton: () => null }));

test('control failures render no inline alert and keep status truthful without claiming the window was moved', () => {
  const markup = renderToStaticMarkup(<ComputerView tab={{ id: 'computer', kind: 'computer', title: 'Computer' } as ComputerWorkspaceTab} />);
  expect(markup).not.toContain('role="alert"');
  expect(markup).toContain('role="status"');
  expect(markup).toContain('Check app control');
  expect(markup).not.toContain('Calculator is on your screen');
});
