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
