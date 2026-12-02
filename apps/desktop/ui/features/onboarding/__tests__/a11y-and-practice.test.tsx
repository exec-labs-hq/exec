import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import {
  BOT_SHAPE_IDS,
  composeAppearanceId,
  type PersonalAppearanceId,
} from '../../../entities/harness/model/personal-appearance.js';
import { BotLookPicker } from '../components/BotLookPicker.js';
import { KeyPracticeBody } from '../components/KeyPracticeBody.js';
import { StepPoints } from '../components/StepPoints.js';
import { STEP_COPY } from '../model/step-copy.js';

Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => { root.unmount(); });
  host.remove();
});

test('the welcome coding agents point uses the same decorative terminal icon as Agents settings', async () => {
  await act(async () => {
    root.render(<StepPoints step="welcome" points={STEP_COPY.welcome.points} />);
  });

  const agentsPoint = host.querySelectorAll('li')[1];
  expect(agentsPoint?.textContent).toBe(STEP_COPY.welcome.points[1]);
  expect(agentsPoint?.querySelector('svg.lucide-terminal[aria-hidden="true"]')).not.toBeNull();
});

test('BotLookPicker enforces roving tabIndex across shape and color radiogroups and selects the next shape on ArrowRight', async () => {
  const onChange = vi.fn<(preset: PersonalAppearanceId) => void>();
  await act(async () => {
    root.render(<BotLookPicker value="octagon-teal" onChange={onChange} />);
  });

  const shapeGroup = host.querySelector<HTMLElement>('[role="radiogroup"][aria-label="Bot shape"]');
  expect(shapeGroup).not.toBeNull();
  const shapeRadios = [...shapeGroup!.querySelectorAll<HTMLButtonElement>('[role="radio"]')];
  expect(shapeRadios).toHaveLength(18);
  const checkedShapes = shapeRadios.filter((radio) => radio.getAttribute('aria-checked') === 'true');
  const uncheckedShapes = shapeRadios.filter((radio) => radio.getAttribute('aria-checked') !== 'true');
  expect(checkedShapes).toHaveLength(1);
  expect(uncheckedShapes).toHaveLength(17);
  expect(checkedShapes[0]!.tabIndex).toBe(0);
  for (const radio of uncheckedShapes) {
    expect(radio.tabIndex).toBe(-1);
  }

  const colorGroup = host.querySelector<HTMLElement>('[role="radiogroup"][aria-label="Bot color"]');
  expect(colorGroup).not.toBeNull();
  const colorRadios = [...colorGroup!.querySelectorAll<HTMLButtonElement>('[role="radio"]')];
  expect(colorRadios).toHaveLength(12);
  const checkedColors = colorRadios.filter((radio) => radio.getAttribute('aria-checked') === 'true');
  const uncheckedColors = colorRadios.filter((radio) => radio.getAttribute('aria-checked') !== 'true');
  expect(checkedColors).toHaveLength(1);
  expect(uncheckedColors).toHaveLength(11);
  expect(checkedColors[0]!.tabIndex).toBe(0);
  for (const radio of uncheckedColors) {
    expect(radio.tabIndex).toBe(-1);
  }

  await act(async () => {
    checkedShapes[0]!.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }),
    );
  });
  expect(onChange).toHaveBeenCalledTimes(1);
  expect(onChange).toHaveBeenCalledWith(composeAppearanceId(BOT_SHAPE_IDS[1], 'teal'));
});

test('KeyPracticeBody does not render a green success check icon when dictation is turned off', async () => {
  await act(async () => {
    root.render(
      <KeyPracticeBody
        step="dictation"
        keys={[{ code: 'ControlLeft', symbol: '⌃', name: 'Left Control' }]}
        done={true}
        available={false}
      />,
    );
  });

  const status = host.querySelector<HTMLElement>('[role="status"]');
  expect(status).not.toBeNull();
  expect(status!.textContent).toBe('Dictation is off. Turn it on in Settings, under Voice.');

  const iconSpan = status!.querySelector('span');
  expect(iconSpan).not.toBeNull();
  expect(iconSpan!.classList.contains('text-success')).toBe(false);
});
