import { act } from 'react';
import { createRoot,type Root } from 'react-dom/client';
import { afterEach,beforeEach,expect,test,vi } from 'vitest';
import { DiscussionComment } from '../components/DiscussionComment.js';
import { ProviderLink } from '../components/PullRequestProvider.js';
import { openExternalUrl } from '../../../../platform/tauri/window.js';
vi.mock('../../../../platform/tauri/window.js',()=>({openExternalUrl:vi.fn()}));
let host:HTMLDivElement;
let root:Root;
beforeEach(()=>{
  Object.assign(globalThis,{IS_REACT_ACT_ENVIRONMENT:true});
  vi.resetAllMocks();host=document.createElement('div');document.body.append(host);root=createRoot(host);
});
afterEach(async()=>{await act(async()=>root.unmount());host.remove();});
test('provider links use the native external browser instead of navigating the workspace webview',async()=>{
  vi.mocked(openExternalUrl).mockResolvedValue(undefined);
  await act(async()=>root.render(<ProviderLink url="https://github.com/owner/repo/pull/1">Open review</ProviderLink>));
  const event=new MouseEvent('click',{bubbles:true,cancelable:true});
  await act(async()=>{host.querySelector('a')!.dispatchEvent(event);});
  expect(event.defaultPrevented).toBe(true);
  expect(openExternalUrl).toHaveBeenCalledWith('https://github.com/owner/repo/pull/1');
});
test('external HTTPS checks open through the browser while unsafe links remain plain text',async()=>{
  vi.mocked(openExternalUrl).mockResolvedValue(undefined);
  await act(async()=>root.render(<><ProviderLink check url="https://ci.example.test/runs/42">CI details</ProviderLink>
    <ProviderLink check url="javascript:alert(1)">Unsafe link</ProviderLink></>));
  expect(host.querySelectorAll('a')).toHaveLength(1);
  await act(async()=>host.querySelector('a')!.click());
  expect(openExternalUrl).toHaveBeenCalledWith('https://ci.example.test/runs/42');
});
test('external opener failures have scoped visible recovery',async()=>{
  vi.mocked(openExternalUrl).mockRejectedValue(new Error('unavailable'));
  await act(async()=>root.render(<ProviderLink url="https://github.com/owner/repo">Repository</ProviderLink>));
  await act(async()=>host.querySelector('a')!.click());
  expect(host.querySelector('[role="alert"]')).toBeNull();
  expect(document.body.querySelector('[role="alert"]')?.textContent).toContain("Couldn't open this link");
});

test('comment link errors project to toast without shrinking the timestamp or altering comment row layout', async () => {
  vi.mocked(openExternalUrl).mockRejectedValue(new Error('unavailable'));
  await act(async () => root.render(<DiscussionComment comment={{
    id: 'comment-1', databaseId: null, author: 'Harper Chen', body: 'Can you verify the fallback?',
    url: 'https://github.com/owner/repo/pull/1#issuecomment-1', createdAt: '2026-11-24T12:00:00Z',
    path: null, line: null, diffHunk: null,
  }} />));
  const link = host.querySelector('a')!;
  await act(async () => link.click());
  expect(link.classList.contains('shrink-0')).toBe(true);
  expect(host.querySelector('[role="alert"]')).toBeNull();
  expect(document.body.querySelector('[role="alert"]')?.textContent).toContain("Couldn't open this link.");
});
