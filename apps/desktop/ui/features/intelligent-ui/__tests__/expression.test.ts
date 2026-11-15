import { describe, expect, test, vi } from 'vitest';

import { evaluate } from '../model/expression-eval.js';
import { MAX_EXPRESSION_LENGTH, parseExpression } from '../model/expression-parse.js';
import type { UiValue } from '../model/types.js';
import { MAX_TEXT_PROP, display } from '../model/values.js';

const run = (source: string, scope: Record<string, UiValue> = {}): UiValue => evaluate(parseExpression(source), scope);

describe('expressions', () => {
  test('follow arithmetic precedence and associativity', () => {
    expect(run('1 + 2 * 3')).toBe(7);
    expect(run('(1 + 2) * 3')).toBe(9);
    expect(run('10 - 4 - 3')).toBe(3);
    expect(run('2 * 3 % 4')).toBe(2);
    expect(run('-2 + 5')).toBe(3);
    expect(run('2 ** 3 ** 2')).toBe(512);
    expect(run('2 * 3 ** 2')).toBe(18);
    expect(run('-2 ** 2')).toBe(-4);
    expect(run('(-2) ** 2')).toBe(4);
    expect(run('-x ** 2', { x: 3 })).toBe(-9);
    expect(run('2 ** -3')).toBe(0.125);
    expect(run('--2')).toBe(2);
    expect(run('pow(2, 10) + sqrt(81)')).toBe(1033);
    // The loan formula an agent writes for a payment.
    expect(run('round(20000 * r / (1 - (1 + r) ** (0 - 60)), 2)', { r: 0.005 })).toBe(386.66);
  });

  test('read state, members and indexes', () => {
    const scope = { seats: 8, plan: { name: 'Pro', tags: ['a', 'b'] } };
    expect(run('seats * 29', scope)).toBe(232);
    expect(run('plan.name', scope)).toBe('Pro');
    expect(run('plan.tags[1]', scope)).toBe('b');
    expect(run('plan.tags.length', scope)).toBe(2);
    expect(run('plan.missing', scope)).toBeNull();
  });

  test('support comparison, logic and the conditional', () => {
    expect(run('3 > 2 && "a" == "a"')).toBe(true);
    expect(run('0 || "fallback"')).toBe('fallback');
    expect(run('null ?? 5')).toBe(5);
    expect(run('1 === 1')).toBe(true);
    expect(run('1 !== 1')).toBe(false);
    expect(run('seats > 5 ? "big" : "small"', { seats: 9 })).toBe('big');
    expect(run('true ? 1 : false ? 2 : 3')).toBe(1);
  });

  test('join text with numbers and read string escapes', () => {
    expect(run('"$" + 9 + "/mo"')).toBe('$9/mo');
    expect(run('"a\\nb"')).toBe('a\nb');
    expect(run("'it\\'s'")).toBe("it's");
  });

  test('build lists and objects', () => {
    expect(run('[1, 2, 1 + 2]')).toEqual([1, 2, 3]);
    expect(run('{ a: 1, "b-c": 2 }')).toEqual({ a: 1, 'b-c': 2 });
  });

  test('call only the built-in functions', () => {
    expect(run('round(2.456, 1)')).toBe(2.5);
    expect(run('sum([1, 2, 3])')).toBe(6);
    expect(run('max(1, 9, 4)')).toBe(9);
    expect(run('avg([2, 4])')).toBe(3);
    expect(run('sum(pluck(rows, "n"))', { rows: [{ n: 1 }, { n: 4 }] })).toBe(5);
    expect(run('join(["a", "b"], "-")')).toBe('a-b');
    expect(run('len(range(5))')).toBe(5);
    expect(run('sortBy(rows, "n", "desc")[0].n', { rows: [{ n: 1 }, { n: 4 }] })).toBe(4);
    expect(run('filterBy(rows, "ok", true)', { rows: [{ ok: true }, { ok: false }] })).toEqual([{ ok: true }]);
    expect(run('percent(0.256)')).toMatch(/26\s?%/);
    expect(run('money(1234.5, "USD")')).toMatch(/1,234\.50/);
    expect(run('money(232, "USD")')).toMatch(/^\$232$/);
  });

  test('rejects non-finite numbers and keeps empty min/max and large rounding finite', () => {
    expect(() => run('money(1 / 0, "USD")')).toThrow(/needs a number/);
    expect(() => run('percent(1 / 0)')).toThrow(/needs a number/);
    expect(() => run('range(-1 / 0, 0)')).toThrow(/needs a number/);
    expect(run('round(5.6, 0 / 0)')).toBe(6);
    expect(run('round(v, 2)', { v: 1e308 })).toBe(1e308);
    expect(run('min([])')).toBe(0);
    expect(run('max([])')).toBe(0);
    expect(run('money(min([]), "USD")')).toMatch(/^\$0$/);
  });

  test('cannot reach globals, prototypes or constructors', () => {
    expect(() => run('process')).toThrow(/Unknown name/);
    expect(() => run('constructor')).toThrow(/Unknown name/);
    expect(() => run('alert(1)')).toThrow(/Unknown function/);
    expect(() => run('toString()')).toThrow(/Unknown function/);
    expect(() => run('a.b()', { a: { b: 1 } })).toThrow();
    expect(run('a.constructor', { a: { b: 1 } })).toBeNull();
    expect(run('a.__proto__', { a: { b: 1 } })).toBeNull();
    expect(run('o.__proto__', { o: run('{ "__proto__": 3 }') })).toBe(3);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });

  test('refuse type errors instead of guessing', () => {
    expect(() => run('"a" - 1')).toThrow();
    expect(() => run('[] + 1')).toThrow();
    expect(() => run('1 < "a"')).toThrow();
    expect(() => run('sum("x")')).toThrow();
  });

  test('bound their own size', () => {
    expect(() => parseExpression('1+'.repeat(MAX_EXPRESSION_LENGTH))).toThrow(/too long/);
    expect(() => parseExpression(`${'('.repeat(100)}1${')'.repeat(100)}`)).toThrow(/too deeply/);
    expect(() => parseExpression(`${'['.repeat(100)}${']'.repeat(100)}`)).toThrow(/too deeply/);
    expect(run('len(range(999999))')).toBe(1000);
    expect(() => run('a + b', { a: 'x'.repeat(1_200), b: 'y'.repeat(900) })).toThrow(/too long/);
    expect(() => run('join(range(900), "...")')).toThrow(/too long/);
    let shared: UiValue = [1, 2, 3, 4];
    for (let i = 0; i < 10; i += 1) shared = [shared, shared, shared, shared];
    expect(display(shared).length).toBe(MAX_TEXT_PROP);
    expect(() => evaluate(parseExpression('1 + 2 + 3 + 4'), {}, { steps: 3 })).toThrow();
  });

  test('reject malformed input', () => {
    for (const bad of ['', '1 +', '(1', '"open', 'a b', '1 ? 2', '#', 'a.', '{ a }']) {
      expect(() => parseExpression(bad), bad).toThrow();
    }
  });

  test('tokenizes near-max expressions by cursor index without allocating O(M^2) string slices', () => {
    const expr = Array.from({ length: 499 }, (_, i) => (i % 2 === 0 ? 'x' : '12')).join('+');
    const sliceSpy = vi.spyOn(String.prototype, 'slice');
    try {
      const parsed = parseExpression(expr);
      expect(evaluate(parsed, { x: 1 })).toBe(250 + 249 * 12);
      expect(sliceSpy).not.toHaveBeenCalled();
    } finally {
      sliceSpy.mockRestore();
    }
  });
});
