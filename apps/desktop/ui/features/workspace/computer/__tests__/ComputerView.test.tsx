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

test('control failures are visible without claiming the window was moved', () => {
  const markup = renderToStaticMarkup(<ComputerView tab={{ id: 'computer', kind: 'computer', title: 'Computer' } as ComputerWorkspaceTab} />);
  expect(markup).toContain('role="alert"');
  expect(markup).toContain('Could not move the app. Try again.');
  expect(markup).not.toContain('Calculator is on your screen');
});
