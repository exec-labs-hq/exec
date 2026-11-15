import { describe, expect, test } from 'vitest';

import { parseMarkup } from '../model/markup-parse.js';
import type { UiNode } from '../model/types.js';

const elements = (nodes: readonly UiNode[]): Array<Extract<UiNode, { type: 'element' }>> => nodes.filter((node): node is Extract<UiNode, { type: 'element' }> => node.type === 'element');
const tags = (nodes: readonly UiNode[]): string[] => elements(nodes).map((node) => node.tag);

const PLAN = `{@state seats = 8}
{@let price = seats * 29}
<card title="Team plan">
  <slider label="Seats" min={1} max={50} bind="seats"/>
  <heading size="lg">\${price}/mo</heading>
</card>`;

describe('parseMarkup', () => {
  test('reads state, lets, nested elements and attributes', () => {
    const doc = parseMarkup(PLAN);
    expect(doc.diagnostics).toEqual([]);
    expect(doc.states.map((state) => state.name)).toEqual(['seats']);
    const [card] = elements(doc.nodes);
    expect(card?.attrs).toEqual([{ name: 'title', value: { kind: 'str', value: 'Team plan' } }]);
    expect(tags(card!.children)).toEqual(['slider', 'heading']);
    const slider = elements(card!.children)[0]!;
    expect(slider.attrs.map((attr) => attr.name)).toEqual(['label', 'min', 'max', 'bind']);
  });

  test('keeps a view usable at every prefix of a streamed response', () => {
    for (let end = 0; end <= PLAN.length; end += 1) {
      const doc = parseMarkup(PLAN.slice(0, end));
      // Only complete tags are ever kept, and what was kept always lists its attributes whole.
      for (const element of elements(doc.nodes)) {
        for (const attr of element.attrs) expect(attr.name).toMatch(/^[a-z]+$/);
      }
    }
    expect(tags(parseMarkup(PLAN.slice(0, PLAN.indexOf('<slider') + 20)).nodes)).toEqual(['card']);
    const cut = parseMarkup(PLAN.slice(0, PLAN.indexOf('<slider') + 20));
    expect(elements(cut.nodes)[0]!.children.filter((node) => node.type === 'element')).toEqual([]);
  });

  test('drops an unfinished brace construct but keeps the text before it', () => {
    const doc = parseMarkup('<text>Hello {na');
    expect(elements(doc.nodes)[0]!.children).toEqual([{ type: 'text', value: 'Hello ' }]);
  });

  test('auto-closes elements that are still open', () => {
    const doc = parseMarkup('<stack><row><badge>New');
    const row = elements(elements(doc.nodes)[0]!.children)[0]!;
    expect(row.tag).toBe('row');
    expect(elements(row.children)[0]!.children).toEqual([{ type: 'text', value: 'New' }]);
  });

  test('closes through unclosed children and ignores a stray closing tag', () => {
    const doc = parseMarkup('<stack><row><badge>a</stack><text>after</text></nothing>');
    expect(tags(doc.nodes)).toEqual(['stack', 'text']);
  });

  test('never lets a void tag swallow its siblings', () => {
    const doc = parseMarkup('<stack><slider bind="a" min=0 max=9><text>next</text></stack>');
    expect(tags(elements(doc.nodes)[0]!.children)).toEqual(['slider', 'text']);
  });

  test('reads if, else if, else and each blocks', () => {
    const doc = parseMarkup('{#if a}<text>1</text>{:else if b}<text>2</text>{:else}<text>3</text>{/if}{#each items as item, i}<badge>{item}</badge>{/each}');
    const [conditional, loop] = doc.nodes;
    expect(conditional).toMatchObject({ type: 'if' });
    expect((conditional as Extract<UiNode, { type: 'if' }>).branches).toHaveLength(3);
    expect(loop).toMatchObject({ type: 'each', item: 'item', index: 'i' });
  });

  test('treats a bare less-than sign as text', () => {
    const doc = parseMarkup('<text>a < b and 1<2</text>');
    expect(elements(doc.nodes)[0]!.children).toEqual([{ type: 'text', value: 'a < b and 1<2' }]);
    expect(doc.diagnostics).toEqual([]);
  });

  test('reports instead of throwing on bad expressions and misplaced state', () => {
    const doc = parseMarkup('{@state a = }{@state b = 1}<card>{@state c = 2}{oops +}</card>{@state b = 2}');
    expect(doc.states.map((state) => state.name)).toEqual(['b']);
    expect(doc.diagnostics.length).toBeGreaterThanOrEqual(4);
  });

  test('keeps braces and angle brackets inside quoted attribute and expression text', () => {
    const doc = parseMarkup('<text tone={"a}b" + \'<\'}>x {"}"}</text>');
    expect(elements(doc.nodes)).toHaveLength(1);
    expect(doc.diagnostics).toEqual([]);
  });

  test('stops at its size and depth limits', () => {
    const deep = parseMarkup('<stack>'.repeat(60));
    expect(deep.diagnostics.some((d) => /nested too deeply/.test(d.message))).toBe(true);
    const wide = parseMarkup('<badge>x</badge>'.repeat(3000));
    expect(wide.diagnostics.some((d) => /too large/.test(d.message))).toBe(true);
    expect(wide.nodes.length).toBeLessThanOrEqual(2000);
  });

  test('knows which elements have been closed, so a scene still streaming in is told from a finished one', () => {
    const doc = parseMarkup('<lesson><scene say="a"><text>x</text></scene><scene say="b"><text>y</text>');
    const [lesson] = elements(doc.nodes);
    const [first, second] = elements(lesson!.children);
    expect(lesson!.closed).toBe(false);
    expect(first!.closed).toBe(true);
    expect(second!.closed).toBe(false);
  });

  test('an element closed by an outer closing tag, a self-closing tag or a childless tag counts as closed', () => {
    const doc = parseMarkup('<lesson><scene say="a"><text>x</lesson><divider/><graph nodes={["a"]}><slider min={0} max={1} bind="v"/>');
    const [lesson, divider, graph] = elements(doc.nodes);
    const [scene] = elements(lesson!.children);
    expect([lesson!.closed, scene!.closed, divider!.closed, graph!.closed]).toEqual([true, true, true, true]);
    expect(elements(scene!.children)[0]!.closed).toBe(true);
  });
});
