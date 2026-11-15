import { BUILTINS } from './builtins.js';
import type { BinaryOp, Expr, UiValue } from './types.js';
import { MAX_TEXT_PROP, UiExprError, UiStepLimitError, checkedDisplay, plainObject, readProperty, truthy } from './values.js';

/** Names visible to an expression: declared state, `@let` results, and `{#each}` variables. */
export type Scope = Readonly<Record<string, UiValue>>;

export interface EvalBudget {
  steps: number;
}

export const extendScope = (scope: Scope, name: string, value: UiValue): Scope => ({ ...scope, [name]: value });

function numbersOf(op: string, l: UiValue, r: UiValue): [number, number] {
  if (typeof l !== 'number' || typeof r !== 'number') throw new UiExprError(`${op} needs numbers`);
  return [l, r];
}

function binary(op: Exclude<BinaryOp, '&&' | '||' | '??'>, l: UiValue, r: UiValue): UiValue {
  switch (op) {
    case '+':
      if (typeof l === 'number' && typeof r === 'number') return l + r;
      if (typeof l === 'string' || typeof r === 'string') {
        const left = checkedDisplay(l);
        const right = checkedDisplay(r);
        if (left.length + right.length > MAX_TEXT_PROP) throw new UiExprError('Text is too long');
        return left + right;
      }
      throw new UiExprError('+ needs numbers or text');
    case '==': return l === r;
    case '!=': return l !== r;
    case '<': case '<=': case '>': case '>=': {
      const bothText = typeof l === 'string' && typeof r === 'string';
      const [a, b] = bothText ? [0, l.localeCompare(r)] : numbersOf(op, l, r);
      return op === '<' ? a < b : op === '<=' ? a <= b : op === '>' ? a > b : a >= b;
    }
    default: {
      const [a, b] = numbersOf(op, l, r);
      return op === '-' ? a - b : op === '*' ? a * b : op === '/' ? a / b : op === '**' ? a ** b : a % b;
    }
  }
}

/**
 * Evaluates an expression against a scope. The language has no loops, no user functions, and no way
 * to reach globals, so the work is linear in the size of the expression. Throws {@link UiExprError}.
 */
export function evaluate(expr: Expr, scope: Scope, budget?: EvalBudget): UiValue {
  if (budget) {
    if (budget.steps <= 0) throw new UiStepLimitError();
    budget.steps -= 1;
  }
  switch (expr.k) {
    case 'lit': return expr.v;
    case 'id':
      if (!Object.hasOwn(scope, expr.name)) throw new UiExprError(`Unknown name ${expr.name}`);
      return scope[expr.name] ?? null;
    case 'arr': return expr.items.map((item) => evaluate(item, scope, budget));
    case 'obj': {
      const out = plainObject();
      for (const [key, value] of expr.props) out[key] = evaluate(value, scope, budget);
      return out;
    }
    case 'member': return readProperty(evaluate(expr.obj, scope, budget), expr.prop);
    case 'index': return readProperty(evaluate(expr.obj, scope, budget), evaluate(expr.index, scope, budget));
    case 'call': {
      const fn = BUILTINS[expr.name];
      if (!fn) throw new UiExprError(`Unknown function ${expr.name}`);
      return fn(...expr.args.map((arg) => evaluate(arg, scope, budget)));
    }
    case 'un': {
      const value = evaluate(expr.arg, scope, budget);
      if (expr.op === '!') return !truthy(value);
      if (typeof value !== 'number') throw new UiExprError('- needs a number');
      return -value;
    }
    case 'cond': return truthy(evaluate(expr.test, scope, budget)) ? evaluate(expr.yes, scope, budget) : evaluate(expr.no, scope, budget);
    case 'bin': {
      const l = evaluate(expr.l, scope, budget);
      if (expr.op === '&&') return truthy(l) ? evaluate(expr.r, scope, budget) : l;
      if (expr.op === '||') return truthy(l) ? l : evaluate(expr.r, scope, budget);
      if (expr.op === '??') return l ?? evaluate(expr.r, scope, budget);
      return binary(expr.op, l, evaluate(expr.r, scope, budget));
    }
  }
}
