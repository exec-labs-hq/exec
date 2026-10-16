import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test } from 'vitest';

import type { HarnessLedgerItem } from '../../../../../entities/harness/model/ledger.js';
import { useFlushPendingAtLatest } from '../useFlushPendingAtLatest.js';

let host: HTMLDivElement;
let root: Root;
let view: { items: string[]; pending: string[]; setAtLatest: (value: boolean) => void; arrive: (id: string, sequence: number) => void };

const entry = (id: string, sequence: number): HarnessLedgerItem => ({ id, sequence }) as HarnessLedgerItem;

function Probe(): React.JSX.Element {
  const [isAtLatest, setAtLatest] = useState(true);
  const [items, setItems] = useState<HarnessLedgerItem[]>([entry('a', 1)]);
  const [pendingItems, setPendingItems] = useState<HarnessLedgerItem[]>([]);
  useFlushPendingAtLatest({ isAtLatest, pendingItems, setItems, setPendingItems });
  view = {
    items: items.map((item) => item.id),
    pending: pendingItems.map((item) => item.id),
    setAtLatest,
    arrive: (id, sequence) => setPendingItems((current) => [...current, entry(id, sequence)]),
  };
  return <div />;
}

beforeEach(async () => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement('div');
  root = createRoot(host);
  await act(async () => root.render(<Probe />));
});

afterEach(async () => {
  await act(async () => root.unmount());
});

test('items that arrive while scrolled away stay pending until the reader is back at the latest', async () => {
  await act(async () => view.setAtLatest(false));
  await act(async () => view.arrive('b', 2));
  expect(view.pending).toEqual(['b']);
  expect(view.items).toEqual(['a']);

  await act(async () => view.setAtLatest(true));
  expect(view.pending).toEqual([]);
  expect(view.items).toEqual(['a', 'b']);
});

test('items that arrive while the reader is at the latest are folded in immediately', async () => {
  await act(async () => view.arrive('b', 2));
  expect(view.pending).toEqual([]);
  expect(view.items).toEqual(['a', 'b']);
});
