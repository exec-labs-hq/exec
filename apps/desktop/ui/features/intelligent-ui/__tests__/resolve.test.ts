import { describe, expect, test } from 'vitest';

import { axisTicks, buildChart, initialState, mergeState, parseMarkup, resolveView, type ViewElement } from '@exec-core/exec-ui';

const view = (source: string, overrides: Record<string, string | number | boolean | string[]> = {}) => {
  const doc = parseMarkup(source);
  const start = initialState(doc);
  return resolveView(doc, mergeState(start.values, overrides));
};
const first = (elements: readonly ViewElement[]): ViewElement => elements[0]!;

describe('resolveView', () => {
  test('settles lets, state and interpolation into text', () => {
    const resolved = view('{@state seats = 8}{@let price = seats * 29}<heading>${price}/mo</heading>');
    expect(first(resolved.elements)).toMatchObject({ tag: 'heading', props: { content: '$232/mo' } });
    expect(view('{@state seats = 8}{@let price = seats * 29}<heading>${price}</heading>', { seats: 9 }).elements[0]!.props.content).toBe('$261');
  });

  test('wraps bare text in a paragraph and merges text runs split by interpolation', () => {
    const resolved = view('{@state n = 3}<card>You have {n} items. <badge>ok</badge> Done.</card>');
    const card = first(resolved.elements);
    expect(card.children.map((child) => [child.tag, child.props.content])).toEqual([
      ['text', 'You have 3 items.'], ['badge', 'ok'], ['text', 'Done.'],
    ]);
  });

  test('binds inputs to declared state only', () => {
    const ok = view('{@state a = 5}<slider bind="a" min={0} max={10}/>');
    expect(first(ok.elements).props).toMatchObject({ bind: 'a', value: 5, min: 0, max: 10 });
    const bare = view('{@state a = 5}<slider bind=a min={0} max={10}/>');
    expect(first(bare.elements).props.bind).toBe('a');
    const unknown = view('<slider bind="nope" min={0} max={10}/>');
    expect(unknown.elements).toEqual([]);
    expect(unknown.diagnostics.map((d) => d.message)).toContain('slider is bound to unknown state');
  });

  test('drops elements that are unknown, miss a required prop, or fail an expression', () => {
    const resolved = view('<script>x</script><stat label="A"/><stat label="B" value={1 + "a" - 1}/><stat label="C" value={3}/>');
    expect(resolved.elements.map((element) => element.props.label)).toEqual(['C']);
    expect(resolved.diagnostics.map((d) => d.message)).toEqual(expect.arrayContaining(['Unknown element script', 'stat needs value']));
  });

  test('validates prop kinds and ignores props the catalog does not list', () => {
    const resolved = view('<text tone="rainbow" onclick="x()" size="sm">hi</text><progress value="42" max="abc"/>');
    expect(first(resolved.elements).props).toEqual({ size: 'sm', content: 'hi' });
    expect(resolved.elements[1]!.props).toEqual({ value: 42 });
  });

  test('follows if and each, with stable keys', () => {
    const source = '{@state show = true}{@let rows = [{n: "a"}, {n: "b"}]}{#if show}{#each rows as r, i}<badge>{i}:{r.n}</badge>{/each}{:else}<text>hidden</text>{/if}';
    const shown = view(source);
    expect(shown.elements.map((element) => element.props.content)).toEqual(['0:a', '1:b']);
    expect(new Set(shown.elements.map((element) => element.key)).size).toBe(2);
    expect(view(source, { show: false }).elements.map((element) => element.props.content)).toEqual(['hidden']);
  });

  test('caps loops and the total number of elements', () => {
    expect(view('{#each range(1000) as i}<badge>{i}</badge>{/each}').elements).toHaveLength(200);
    const big = view('{#each range(200) as i}{#each range(200) as j}<badge>x</badge>{/each}{/each}');
    expect(big.elements.length).toBeLessThanOrEqual(1500);
    expect(big.diagnostics.some((d) => /too large/.test(d.message))).toBe(true);
  });

  test('caps string doubling, shared array display/join expansion, and zero-element loop steps with diagnostics', () => {
    const doubled = Array.from({ length: 10 }, (_, i) => `{@let s${i + 1} = s${i} + s${i} + s${i} + s${i}}`).join('');
    const textView = view(`{@let s0 = "aaaaaaaaaaaaaaaa"}${doubled}<text>{s10}</text><text>${'x'.repeat(2_500)}</text>`);
    expect(textView.diagnostics.some((d) => /too long/.test(d.message))).toBe(true);
    for (const el of textView.elements) expect(String(el.props.content ?? '').length).toBeLessThanOrEqual(2_000);

    const dag = Array.from({ length: 10 }, (_, i) => `{@let a${i + 1} = [a${i}, a${i}, a${i}, a${i}]}`).join('');
    const dagView = view(`{@let a0 = [1, 2, 3, 4]}${dag}<text>{a10}</text><stat label="J" value={join(a10, ",")}/>`);
    expect(dagView.elements.map((el) => [el.tag, el.props.content])).toEqual([['text', '']]);
    expect(dagView.diagnostics.filter((d) => /too long/.test(d.message)).length).toBeGreaterThanOrEqual(2);

    const emptyLoops = view('{#each range(120) as a}{#each range(120) as b}{#each range(120) as c}{@let x = a + b + c}{/each}{/each}{/each}');
    expect(emptyLoops.diagnostics.some((d) => /too large/.test(d.message))).toBe(true);
  });


  test('caps lessons at 40 scenes and scene speech at 600 characters on a word boundary while stripping tags and entities', () => {
    const sixtyScenes = Array.from({ length: 60 }, (_, i) => `<scene say="Scene ${i + 1}."><text>${i + 1}</text></scene>`).join('');
    const cappedLesson = view(`<lesson title="Many">${sixtyScenes}</lesson>`);
    expect(first(cappedLesson.elements).children).toHaveLength(40);
    expect(cappedLesson.diagnostics.map((d) => d.message)).toContain('Lesson shortened to 40 scenes');

    const words = Array.from({ length: 120 }, (_, i) => `word${i}`).join(' ');
    const longSay = view(`<lesson title="Long"><scene say="${words}"><text>Body</text></scene></lesson>`);
    const spoken = String(first(longSay.elements).children[0]!.props.say);
    expect(spoken.length).toBeLessThanOrEqual(600);
    expect(spoken.endsWith(' ')).toBe(false);
    expect(words.startsWith(`${spoken} `)).toBe(true);
    expect(longSay.diagnostics.some((d) => /shortened to 600/.test(d.message))).toBe(true);

    const markupSay = view('<lesson title="Clean"><scene say="Use &lt;b&gt;bold &amp; clear&lt;/b&gt; <em>words</em>."><text>Body</text></scene></lesson>');
    expect(first(markupSay.elements).children[0]!.props.say).toBe('Use bold & clear words.');
  });
  test('keeps the layout stable while a later part is still being written', () => {
    const source = '{@state a = 1}<stack><text>one</text><text>two</text></stack>';
    const early = view(source.slice(0, source.indexOf('<text>two')));
    const late = view(source);
    expect(first(early.elements).children[0]!.key).toBe(first(late.elements).children[0]!.key);
  });
});

describe('state', () => {
  test('evaluates starts in order and reports a failing one without losing the rest', () => {
    const start = initialState(parseMarkup('{@state a = 2}{@state b = a * 2}{@state c = nope}{@state d = [1]}'));
    expect(start.values).toEqual({ a: 2, b: 4, d: [1] });
    expect(start.diagnostics).toHaveLength(1);
  });

  test('keeps what the person changed only while it still fits the declaration', () => {
    expect(mergeState({ a: 1, b: 'x', c: [1], d: true }, { a: 5, b: 7, c: [2], d: false, gone: 1 }))
      .toEqual({ a: 5, b: 'x', c: [2], d: false });
  });

  test('allows updating a state declared as null, rejects null overriding an object, and isolates __proto__', () => {
    expect(mergeState({ pick: null, count: null }, { pick: 'Pro', count: 5 })).toEqual({ pick: 'Pro', count: 5 });
    expect(mergeState({ config: { ok: true } }, { config: null })).toEqual({ config: { ok: true } });
    const doc = parseMarkup('{@state __proto__ = { tag: "safe" }}{@state constructor = "plain"}<text>{__proto__.tag}:{constructor}</text>');
    const start = initialState(doc);
    expect(Object.getPrototypeOf(start.values)).toBeNull();
    expect(Object.hasOwn(start.values, '__proto__')).toBe(true);
    const resolved = resolveView(doc, mergeState(start.values, {}));
    expect(resolved.diagnostics).toEqual([]);
    expect(resolved.elements[0]?.props.content).toBe('safe:plain');
  });
});

describe('chart model', () => {
  const data = [{ m: 'Jan', a: 10, b: 4 }, { m: 'Feb', a: 25, b: -3 }];
  test('reads one or several series with ticks that include zero', () => {
    const chart = buildChart(data, 'm', ['a', 'b'])!;
    expect(chart.categories).toEqual(['Jan', 'Feb']);
    expect(chart.series.map((series) => series.values)).toEqual([[10, 25], [4, -3]]);
    expect(chart.ticks).toContain(0);
    expect(chart.lo).toBeLessThanOrEqual(-3);
    expect(chart.hi).toBeGreaterThanOrEqual(25);
  });

  test('draws nothing without usable data', () => {
    expect(buildChart([], 'm', 'a')).toBeNull();
    expect(buildChart(data, 'm', 3)).toBeNull();
    expect(buildChart([1, 2], 'm', 'a')).toBeNull();
    expect(buildChart([{ m: 'x', a: 0 }], 'm', 'a')?.ticks).toEqual([0, 1]);
  });

  test('keeps ticks finite for subnormal and near-max domains and deduplicates series names', () => {
    const tiny = axisTicks(0, Number.MIN_VALUE);
    expect(tiny.ticks.length).toBeGreaterThanOrEqual(2);
    expect(Number.isFinite(tiny.lo) && Number.isFinite(tiny.hi) && tiny.hi > tiny.lo).toBe(true);

    const huge = axisTicks(-1e308, 1e308);
    expect(Number.isFinite(huge.lo) && Number.isFinite(huge.hi) && huge.hi > huge.lo).toBe(true);
    expect(huge.ticks.every(Number.isFinite)).toBe(true);

    expect(buildChart(data, 'm', ['a', 'a'])?.series.map((s) => s.name)).toEqual(['a']);
  });

  test('reports silent-drop authoring mistakes across lesson, scene, chart, and graph', () => {
    const strayInLesson = view('<lesson title="T"><text>Stray</text><scene say="One."><text>Ok</text></scene></lesson>');
    expect(strayInLesson.diagnostics.map((d) => d.message)).toContain('lesson holds only scene elements');
    expect(first(strayInLesson.elements).children).toHaveLength(1);

    const emptyClosedLesson = view('<lesson title="Empty"></lesson>');
    expect(emptyClosedLesson.diagnostics.map((d) => d.message)).toContain('lesson needs at least one scene');
    expect(emptyClosedLesson.elements).toHaveLength(0);

    const streamingOpenLesson = view('<lesson title="Streaming">');
    expect(streamingOpenLesson.diagnostics).toEqual([]);

    const orphanScene = view('<scene say="Orphan."><text>Body</text></scene>');
    expect(orphanScene.diagnostics.map((d) => d.message)).toContain('scene must be inside lesson');
    expect(orphanScene.elements).toHaveLength(0);

    const deadChart = view('<chart data={[]} x="m" y="a"/>');
    expect(deadChart.diagnostics.map((d) => d.message)).toContain('chart needs non-empty object data and y series');
    expect(deadChart.elements).toHaveLength(0);

    const badGraph = view('<graph nodes={["a", "b"]} edges={[{from: "a", to: "missing"}, {from: "a", to: "a"}]}/>');
    expect(badGraph.diagnostics.map((d) => d.message)).toEqual([
      'graph edge references unknown node missing',
      'graph edge on a cannot loop to itself',
    ]);
    expect(badGraph.elements).toHaveLength(1);
  });
});
