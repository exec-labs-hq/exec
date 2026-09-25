import { describe, expect, it } from 'vitest';

import {
  buildInspectorScript,
  formatGrabbedElementContext,
} from '../inspector-script.js';
import type { GrabbedElementContext } from '../types.js';

describe('inspector-script', () => {
  it('formats grabbed element context with all 10 dimensions matching spec', () => {
    const ctx: GrabbedElementContext = {
      url: 'https://openai.com/',
      tag: 'textarea',
      role: 'textarea',
      selector: 'textarea.w-full.resize-none',
      dimensions: '700x72',
      nearbyContext: [
        'Quiz me on vocabulary Plan a surf trip to Costa Rica in August India stock market today Explica por qué el maíz palomitas explota Teach me Mahjong for beginners Find hiking boots for wide feet Explain (truncated)',
        'Message ChatGPT',
      ],
      computedStyles: {
        display: 'block',
        'font-size': '16px',
        color: 'rgb(255, 255, 255)',
      },
      html: '<textarea class="w-full resize-none bg-transparent text-p2 text-base! placeholder:text-primary-60 focus:outline-none" rows="3"></textarea>',
      ancestorPath: 'label > form > div > div > div > div > div > article > main > div',
      fullDomPath: 'body.text-p1.text-primary-100 > div.[--page-top-gap:0px].md:[--page-top-gap:calc(var(--spacing)*12)] > main#main > article.flex.min-w-0 > div.max-w-container.-mb-20 > div.relative.flex > div.flex.size-full > div.flex.flex-col > div.@container.relative > form.relative > label.relative.flex > textarea.w-full.resize-none',
    };

    const output = formatGrabbedElementContext(ctx);

    expect(output).toContain('Attached browser context from https://openai.com/');
    expect(output).toContain('Selected element:\ntextarea');
    expect(output).toContain('Role: textarea');
    expect(output).toContain('Selector: textarea.w-full.resize-none');
    expect(output).toContain('Dimensions: 700x72');
    expect(output).toContain('Nearby context:\n- Quiz me on vocabulary');
    expect(output).toContain('- Message ChatGPT');
    expect(output).toContain('Computed styles:\n  display: block\n  font-size: 16px\n  color: rgb(255, 255, 255)');
    expect(output).toContain('HTML:\n<textarea class="w-full resize-none');
    expect(output).toContain('Ancestor path: label > form > div >');
    expect(output).toContain('Full DOM path: body.text-p1.text-primary-100 >');
  });

  it('buildInspectorScript produces a valid script string with teardown and listeners', () => {
    const script = buildInspectorScript();
    expect(script).toContain('__exec_inspector_box');
    expect(script).toContain('__exec_inspector_badge');
    expect(script).toContain('__exec_inspector_teardown');
    expect(script).toContain('navigator.clipboard.writeText');
    expect(script).toContain('Copied!');
  });
});
