/** Runtime behavior for the plan rail's shared open slot. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { Window } from 'happy-dom';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';

const browser = new Window();
Object.assign(globalThis, {
  window: browser,
  document: browser.document,
  IS_REACT_ACT_ENVIRONMENT: true,
});

const { PlanRailAccordion, PlanRailGroup } = await import(
  '../ui/features/goals/inspector/PlanRailGroup.js'
);

const SECTIONS = [
  { storageKey: 'plan:one:comments', title: 'Comments' },
  { storageKey: 'plan:one:ai-reviews', title: 'AI Reviews' },
];

async function mount(): Promise<{
  headings: Record<string, HTMLButtonElement>;
  expanded: () => string[];
  unmount: () => Promise<void>;
}> {
  const host = browser.document.createElement('div');
  browser.document.body.append(host);
  const root = createRoot(host as unknown as HTMLElement);
  await act(async () => {
    root.render(createElement(
      PlanRailAccordion,
      {
        children: SECTIONS.map((section) => createElement(
          PlanRailGroup,
          {
            key: section.storageKey,
            storageKey: section.storageKey,
            title: section.title,
            children: createElement('p', null, `${section.title} body`),
          },
        )),
      },
    ));
  });
  const buttons = [...host.querySelectorAll('button')] as unknown as HTMLButtonElement[];
  assert.equal(buttons.length, SECTIONS.length);
  const headings: Record<string, HTMLButtonElement> = {};
  SECTIONS.forEach((section, index) => {
    headings[section.title] = buttons[index]!;
  });
  return {
    headings,
    expanded: () => SECTIONS
      .filter((section) => headings[section.title]!.getAttribute('aria-expanded') === 'true')
      .map((section) => section.title),
    unmount: async () => {
      await act(async () => root.unmount());
      host.remove();
    },
  };
}

test('the rail columns start collapsed and take turns', async () => {
  browser.localStorage.clear();
  const rail = await mount();
  assert.deepEqual(rail.expanded(), [], 'Comments and AI Reviews open only when asked');

  await act(async () => {
    rail.headings['Comments']!.click();
  });
  assert.deepEqual(rail.expanded(), ['Comments']);

  await act(async () => {
    rail.headings['AI Reviews']!.click();
  });
  assert.deepEqual(rail.expanded(), ['AI Reviews'], 'Comments must collapse when AI Reviews opens');

  await act(async () => {
    rail.headings['AI Reviews']!.click();
  });
  assert.deepEqual(rail.expanded(), [], 'clicking the open column collapses it');
  await rail.unmount();
});

test('an expanded column is not carried into the next visit', async () => {
  browser.localStorage.clear();
  const first = await mount();
  await act(async () => {
    first.headings['Comments']!.click();
  });
  assert.deepEqual(first.expanded(), ['Comments']);
  await first.unmount();

  const remounted = await mount();
  assert.deepEqual(remounted.expanded(), [], 'the rail reopens quiet');
  await remounted.unmount();
});
