import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test } from 'vitest';
import { ConsoleWorkspaceCanvasRegion } from '../ConsoleWorkspaceCanvasRegion.js';

function split(isResizable: boolean) {
  const scene = ConsoleWorkspaceCanvasRegion({ ports: {
    conversation: {}, render: {},
    root: { routeState: { isLive: true }, taskRuntimeState: { activeTaskConversationId: null } },
    workspace: {
      hasWorkspaceSplit: true,
      workspaceSplit: { tabId: 'canvas', side: 'right' },
      primaryWorkspaceTab: { id: 'chat', kind: 'chat' },
      splitWorkspaceTab: { id: 'canvas', kind: 'canvas' },
      effectiveLeftWidth: 532,
      bounds: { min: 532, max: isResizable ? 1159 : 532 },
      isResizable,
    },
  } as never });
  return scene.props.split;
}

test('a split with no available resize range has a passive divider without a focus target', () => {
  const markup = renderToStaticMarkup(split(false).renderDivider());
  expect(markup).toContain('aria-hidden="true"');
  expect(markup).not.toContain('Resize workspace split');
  expect(markup).not.toContain('tabindex');
  expect(markup).not.toContain('role="separator"');
});

test('a resizable split retains its labelled divider control', () => {
  expect(renderToStaticMarkup(split(true).renderDivider())).toContain('Resize workspace split');
});

test('the right grid track can contract below the protected chat minimum', () => {
  expect(split(true).gridTemplateColumns).toBe('minmax(532px, 532px) 1px minmax(0, 1fr)');
});
