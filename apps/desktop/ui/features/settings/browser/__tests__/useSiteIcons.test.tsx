import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ icons: vi.fn() }));
vi.mock('../../../../platform/tauri/browser-data.js', () => ({ browserHistoryIcons: mocks.icons }));

import { useSiteIcons } from '../useSiteIcons.js';

let icons: Readonly<Record<string, string>> = {};
function Probe({ sites }: { sites: string[] }): null {
  icons = useSiteIcons(sites);
  return null;
}

let root: Root;
beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  mocks.icons.mockReset();
  root = createRoot(document.createElement('div'));
});
afterEach(async () => {
  await act(async () => root.unmount());
});

test('each site is asked once, and an answer still lands after more rows load', async () => {
  let answerFirst: (icons: Record<string, string>) => void = () => {};
  mocks.icons
    .mockReturnValueOnce(new Promise((resolve) => { answerFirst = resolve; }))
    .mockResolvedValueOnce({ 'b.com': 'data:image/png;base64,Qg==' });

  await act(async () => root.render(<Probe sites={['a.com', 'a.com', '']} />));
  await act(async () => root.render(<Probe sites={['a.com', 'b.com']} />));
  await act(async () => answerFirst({ 'a.com': 'data:image/png;base64,QQ==' }));

  expect(mocks.icons.mock.calls).toEqual([[['a.com']], [['b.com']]]);
  expect(icons).toEqual({
    'a.com': 'data:image/png;base64,QQ==',
    'b.com': 'data:image/png;base64,Qg==',
  });
});
