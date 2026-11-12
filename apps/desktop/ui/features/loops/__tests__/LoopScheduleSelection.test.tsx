import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { LoopSchedulePicker } from '../components/LoopSchedulePicker.js';
import type { LoopSchedule } from '../model/contracts.js';

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {Reflect.set(globalThis,'IS_REACT_ACT_ENVIRONMENT',true);host=document.createElement('div');document.body.append(host);root=createRoot(host);});
afterEach(async () => {await act(async () => root.unmount());host.remove();vi.restoreAllMocks();});

test('a valid saved timezone alias remains visible when the catalog uses its canonical alias', async () => {
  vi.spyOn(Intl,'supportedValuesOf').mockReturnValue(['UTC','Asia/Calcutta']);
  const onChange=vi.fn();
  await act(async () => root.render(<LoopSchedulePicker schedule={{times:['09:00'],weekdays:127,timezone:'Asia/Kolkata'}} onChange={onChange} />));
  const zone=host.querySelector('[role="combobox"]');
  expect(zone).not.toBeNull();
  expect(zone?.textContent).toContain('Asia/Kolkata');
  expect(onChange).not.toHaveBeenCalled();
});

test('frequency radios support ArrowRight selection in keyboard reading order', async () => {
  function Probe() {
    const [schedule,setSchedule]=useState<LoopSchedule>({times:['09:00'],weekdays:127,timezone:'UTC'});
    return <LoopSchedulePicker schedule={schedule} onChange={setSchedule} />;
  }
  await act(async () => root.render(<Probe />));
  const radios=host.querySelectorAll<HTMLButtonElement>('[role="radio"]');
  expect(radios[0]?.getAttribute('aria-checked')).toBe('true');
  radios[0]?.focus();
  await act(async () => radios[0]?.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowRight',bubbles:true})));
  expect(radios[1]?.getAttribute('aria-checked')).toBe('true');
  expect(radios[0]?.getAttribute('aria-checked')).toBe('false');
});

test('selecting hour then minute in LoopSchedulePicker keeps popover open and preserves colliding sibling slot', async () => {
  let latest: LoopSchedule = { times: ['09:00', '10:00'], weekdays: 127, timezone: 'UTC' };
  function Probe() {
    const [schedule, setSchedule] = useState<LoopSchedule>(latest);
    latest = schedule;
    return <LoopSchedulePicker schedule={schedule} onChange={setSchedule} />;
  }
  await act(async () => root.render(<Probe />));
  const firstTimeBtn = host.querySelector<HTMLButtonElement>('button[aria-label="Time, currently 09:00"]');
  expect(firstTimeBtn).not.toBeNull();
  await act(async () => firstTimeBtn?.click());

  const dialog = document.body.querySelector('[role="dialog"][aria-label="Choose a time"]');
  expect(dialog).not.toBeNull();
  const hourListbox = dialog?.querySelector('[role="listbox"][aria-label="Hour"]');
  const hour10 = [...(hourListbox?.querySelectorAll<HTMLButtonElement>('[role="option"]') ?? [])].find((b) => b.textContent === '10');
  expect(hour10).toBeDefined();
  await act(async () => hour10?.click());

  // Popover must stay open after picking the hour so the user can pick the minute!
  const dialogAfterHour = document.body.querySelector('[role="dialog"][aria-label="Choose a time"]');
  expect(dialogAfterHour).not.toBeNull();
  const minuteListbox = dialogAfterHour?.querySelector('[role="listbox"][aria-label="Minute"]');
  const min30 = [...(minuteListbox?.querySelectorAll<HTMLButtonElement>('[role="option"]') ?? [])].find((b) => b.textContent === '30');
  expect(min30).toBeDefined();
  await act(async () => min30?.click());

  const doneBtn = [...(dialogAfterHour?.querySelectorAll<HTMLButtonElement>('button') ?? [])].find((b) => b.textContent === 'Done');
  await act(async () => doneBtn?.click());
  expect(latest.times).toEqual(['10:00', '10:30']);
});
