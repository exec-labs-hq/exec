import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import { IntelligentUiBlock } from '../components/IntelligentUiBlock.js';
import { clearViewStateForTests, readViewState, writeViewState } from '../model/state-store.js';
import { IntelligentUiHostContext, type IntelligentUiHost } from '../runtime/host.js';

const mocks = vi.hoisted(() => ({ openExternalUrl: vi.fn<(url: string) => Promise<void>>() }));
vi.mock('../../../platform/tauri/window.js', () => ({ openExternalUrl: mocks.openExternalUrl }));

const PLAN = `{@state seats = 8}
{@let price = seats * 29}
<card title="Team plan estimate">
  <slider label="Seats" min={1} max={50} bind="seats"/>
  <heading size="lg">\${price}/mo</heading>
  <button action="send" message={"Quote for " + seats + " seats"} variant="primary">Get a quote</button>
</card>`;

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  clearViewStateForTests();
  mocks.openExternalUrl.mockReset().mockResolvedValue(undefined);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

const mount = (source: string, options: { streaming?: boolean; stateKey?: string | null; hostPort?: IntelligentUiHost } = {}): Promise<void> => act(async () => {
  root.render(
    <IntelligentUiHostContext.Provider value={options.hostPort ?? {}}>
      <IntelligentUiBlock source={source} streaming={options.streaming ?? false} stateKey={options.stateKey ?? null} />
    </IntelligentUiHostContext.Provider>,
  );
});

const slider = (): HTMLInputElement => host.querySelector<HTMLInputElement>('input[type="range"]')!;
const buttonByText = (label: string): HTMLButtonElement => [...host.querySelectorAll('button')].find((el) => el.textContent?.includes(label))!;

async function drag(to: number): Promise<void> {
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    setter.call(slider(), String(to));
    slider().dispatchEvent(new Event('input', { bubbles: true }));
  });
}

describe('IntelligentUiBlock', () => {
  test('recomputes derived values as an input moves, without any outside call', async () => {
    await mount(PLAN);
    expect(host.textContent).toContain('$232/mo');
    expect(slider().value).toBe('8');
    await drag(9);
    expect(host.textContent).toContain('$261/mo');
    expect(host.querySelector('[role="group"][aria-label="Interactive view"]')).not.toBeNull();
  });

  test('sends what the view wrote, built from current state, only when clicked', async () => {
    const send = vi.fn();
    await mount(PLAN, { hostPort: { send } });
    expect(send).not.toHaveBeenCalled();
    await drag(12);
    await act(async () => buttonByText('Get a quote').click());
    expect(send).toHaveBeenCalledExactlyOnceWith('Quote for 12 seats');
    // A second click inside the acknowledgement window cannot double-send.
    await act(async () => buttonByText('Get a quote').click());
    expect(send).toHaveBeenCalledTimes(1);
  });

  test('disables send where the surface cannot send', async () => {
    await mount(PLAN);
    expect(buttonByText('Get a quote').disabled).toBe(true);
  });

  test('opens only http and https addresses', async () => {
    const openUrl = vi.fn();
    await mount('<button action="open" url="https://example.com/docs">Docs</button><button action="open" url="javascript:alert(1)">Bad</button><button action="open" url="file:///etc/passwd">File</button>', { hostPort: { openUrl } });
    expect(buttonByText('Bad').disabled).toBe(true);
    expect(buttonByText('File').disabled).toBe(true);
    await act(async () => buttonByText('Docs').click());
    expect(openUrl).toHaveBeenCalledExactlyOnceWith('https://example.com/docs');
  });

  test('falls back to the system browser when the surface has no opener', async () => {
    await mount('<button action="open" url="https://example.com">Docs</button>');
    await act(async () => buttonByText('Docs').click());
    expect(mocks.openExternalUrl).toHaveBeenCalledExactlyOnceWith('https://example.com');
  });

  test('copies text', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } });
    await mount('<button action="copy" text="npm install">Copy command</button>');
    await act(async () => buttonByText('Copy command').click());
    expect(writeText).toHaveBeenCalledExactlyOnceWith('npm install');
    expect(buttonByText('Copied')).toBeDefined();
    vi.unstubAllGlobals();
  });

  test('renders choices, toggles and text fields that feed derived text', async () => {
    await mount(`{@state size = "M"}{@state extras = ["a"]}{@state gift = false}{@state note = "hi"}
<choice label="Size" options={["S", "M", "L"]} bind="size"/>
<choice label="Extras" options={["a", "b"]} multiple bind="extras"/>
<toggle label="Gift wrap" bind="gift"/>
<input label="Note" bind="note"/>
<text>Size {size}; extras {join(extras)}; gift {gift ? "yes" : "no"}; note {note}</text>`);
    expect(host.textContent).toContain('Size M; extras a; gift no; note hi');
    await act(async () => buttonByText('L').click());
    await act(async () => buttonByText('b').click());
    await act(async () => host.querySelector<HTMLButtonElement>('[role="switch"]')!.click());
    expect(host.textContent).toContain('Size L; extras a, b; gift yes; note hi');
    expect(host.querySelector('[role="radio"][aria-checked="true"]')?.textContent).toBe('L');
  });

  test('draws tables, stats, progress and charts from data', async () => {
    await mount(`{@let rows = [{name: "Starter", price: 9}, {name: "Pro", price: 29}]}
<stat label="Plans" value={len(rows)} hint="available"/>
<progress label="Usage" value={30} max={120}/>
<table columns={[{key: "name", label: "Plan"}, "price"]} rows={rows}/>
<chart type="bar" data={rows} x="name" y="price" prefix="$"/>
<chart type="line" data={rows} x="name" y="price"/>`);
    expect(host.querySelector('table')?.textContent).toContain('Pro');
    expect(host.querySelector('[role="progressbar"]')?.getAttribute('aria-valuenow')).toBe('30');
    expect(host.textContent).toContain('25%');
    expect(host.querySelectorAll('figure[role="img"]')).toHaveLength(2);
    expect(host.querySelector('[title="Pro: $29"]')).not.toBeNull();
  });

  test('aligns a column of numbers, header included, to the right', async () => {
    await mount('<table columns={["name", "price"]} rows={[["Pro", 29], ["Starter", 9]]}/>');
    const heads = [...host.querySelectorAll('th')].map((th) => th.className.includes('text-right'));
    expect(heads).toEqual([false, true]);
    expect([...host.querySelectorAll('tbody tr:first-child td')].map((td) => td.className.includes('text-right'))).toEqual([false, true]);
  });

  test('draws a chart without a second frame when a card already frames it', async () => {
    const chart = '<chart data={[{m: "a", v: 1}]} x="m" y="v"/>';
    await mount(chart);
    expect(host.querySelector('figure')?.className).toContain('border');
    await mount(`<card title="Sales">${chart}</card>`);
    expect(host.querySelector('figure')?.className).not.toContain('border');
  });

  test('centres each axis label on its gridline', async () => {
    await mount('<chart data={[{m: "a", v: 10}]} x="m" y="v"/>');
    const labels = [...host.querySelectorAll('figure span.absolute')];
    expect(labels.length).toBeGreaterThan(1);
    // Anchored at the line by its bottom edge, then moved down half its own height.
    for (const label of labels) expect(label.className).toContain('translate-y-1/2');
  });

  test('shows only what has arrived while a view is streaming, then the whole view', async () => {
    await mount('<card title="Plan"><text>One</text><text>Tw', { streaming: true });
    expect(host.textContent).toContain('One');
    expect(host.querySelector('section')).not.toBeNull();
    await mount('<card title="Plan"><text>One</text><text>Two</text></card>');
    expect(host.textContent).toContain('Two');
    expect(host.textContent).not.toContain('could not be shown');
  });

  test('says it is building when nothing is drawable yet, and falls back to the source when nothing ever is', async () => {
    await mount('<card ti', { streaming: true });
    expect(host.querySelector('[role="status"]')?.textContent).toBe('Building view');
    await mount('<unknown>nothing</unknown>');
    expect(host.querySelector('pre')?.textContent).toBe('<unknown>nothing</unknown>');
  });

  test('keeps drawing the good parts and says so when some parts were dropped', async () => {
    await mount('<text>Good</text><stat label="No value"/>');
    expect(host.textContent).toContain('Good');
    expect(host.textContent).toContain('Part of this view could not be shown.');
  });

  test('is inert: no raw markup, no scripts, no unknown props reach the page', async () => {
    await mount('<text onclick="alert(1)" style="color:red">{"<img src=x onerror=alert(1)>"}</text><script>alert(1)</script>');
    expect(host.querySelector('img')).toBeNull();
    expect(host.querySelector('script')).toBeNull();
    expect(host.querySelector('p')?.getAttribute('onclick')).toBeNull();
    expect(host.querySelector('p')?.getAttribute('style')).toBeNull();
    expect(host.querySelector('p')?.textContent).toBe('<img src=x onerror=alert(1)>');
  });

  test('shows an oversized view as source instead of interpreting it', async () => {
    await mount(`<text>${'x'.repeat(70_000)}</text>`);
    expect(host.querySelector('pre')).not.toBeNull();
    expect(host.querySelector('p')).toBeNull();
  });

  test('remembers changes under a state key across a remount', async () => {
    await mount(PLAN, { stateKey: 'turn:item#0' });
    await drag(20);
    await act(async () => root.unmount());
    root = createRoot(host);
    await mount(PLAN, { stateKey: 'turn:item#0' });
    expect(slider().value).toBe('20');
    expect(host.textContent).toContain('$580/mo');
  });

  test('keeps what was changed while the document grows around it', async () => {
    const head = '{@state seats = 8}<slider label="Seats" min={1} max={50} bind="seats"/>';
    await mount(head, { streaming: true });
    await drag(30);
    await mount(`${head}<heading>{seats} seats</heading>`);
    expect(slider().value).toBe('30');
    expect(host.textContent).toContain('30 seats');
  });

  test('keeps text and number fields in sync when another input updates the same bound state, and renders finite extreme charts', async () => {
    await mount(`{@state amount = 100}{@state note = "hi"}
<slider label="Amount" min={0} max={1000} bind="amount"/>
<input label="Exact" type="number" bind="amount"/>
<choice label="Preset" options={["hi", "bye"]} bind="note"/>
<input label="Note" bind="note"/>`);
    await drag(450);
    await act(async () => buttonByText('bye').click());
    expect(host.querySelector<HTMLInputElement>('input[type="number"]')!.value).toBe('450');
    expect(host.querySelector<HTMLInputElement>('input[type="text"]')!.value).toBe('bye');

    await mount('<chart type="line" data={[{m: "a", v: 0 - pow(10, 308)}, {m: "b", v: pow(10, 308)}]} x="m" y={["v", "v"]}/>');
    const points = host.querySelector('polyline')?.getAttribute('points') ?? '';
    expect(points).not.toBe('');
    expect(points).not.toContain('NaN');
    expect(points).not.toContain('Infinity');
    expect(host.querySelectorAll('polyline')).toHaveLength(1);
  });

  test('supports null-initialized choice, bounds stored strings, isolates switched stateKeys, updates LRU on read, and persists Lesson/Reveal', async () => {
    await mount('{@state pick = null}<choice label="Plan" options={["Starter", "Pro"]} bind="pick"/><text>Chosen: {pick ?? "none"}</text>');
    expect(host.textContent).toContain('Chosen: none');
    await act(async () => buttonByText('Pro').click());
    expect(host.textContent).toContain('Chosen: Pro');

    await mount('{@state note = ""}<input label="Note" bind="note"/>', { stateKey: 'turn:huge#0' });
    const field = host.querySelector<HTMLInputElement>('input[type="text"]')!;
    const huge = 'x'.repeat(200_000);
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, huge);
      field.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect((readViewState('turn:huge#0').note as string).length).toBeLessThanOrEqual(500);
    writeViewState('turn:direct#0', { raw: huge });
    expect((readViewState('turn:direct#0').raw as string).length).toBeLessThanOrEqual(2_000);

    await mount(PLAN, { stateKey: 'turn-2:item-2#0' });
    await drag(35);
    await mount(PLAN, { stateKey: 'turn-1:item-1#0' });
    expect(slider().value).toBe('8');
    expect(readViewState('turn-1:item-1#0')).toEqual({});
    await mount(PLAN, { stateKey: 'turn-2:item-2#0' });
    expect(slider().value).toBe('35');

    clearViewStateForTests();
    for (let i = 0; i < 100; i += 1) writeViewState(`lru:${i}`, { v: i });
    expect(readViewState('lru:0')).toEqual({ v: 0 });
    writeViewState('lru:100', { v: 100 });
    expect(readViewState('lru:0')).toEqual({ v: 0 });
    expect(readViewState('lru:1')).toEqual({});

    const lessonReveal = '<lesson title="T"><scene say="S1"><text>One</text><reveal prompt="Q?"><text>Secret answer</text></reveal></scene><scene say="S2"><text>Two</text></scene></lesson>';
    await mount(lessonReveal, { stateKey: 'turn:persist#0' });
    await act(async () => buttonByText('Show answer').click());
    expect(host.textContent).toContain('Secret answer');
    await act(async () => host.querySelector<HTMLButtonElement>('button[aria-label="Next scene"]')!.click());
    expect(host.textContent).toContain('Two');
    await act(async () => root.unmount());
    root = createRoot(host);
    await mount(lessonReveal, { stateKey: 'turn:persist#0' });
    expect(host.textContent).toContain('Two');
    await act(async () => host.querySelector<HTMLButtonElement>('button[aria-label="Previous scene"]')!.click());
    expect(host.textContent).toContain('Secret answer');
  });
});
