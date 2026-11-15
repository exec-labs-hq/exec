/** A value the view language can hold. Always JSON-shaped, so it can never carry a function or a prototype. */
export type UiValue = string | number | boolean | null | UiValue[] | { [key: string]: UiValue };

export type BinaryOp = '+' | '-' | '*' | '/' | '%' | '**' | '<' | '<=' | '>' | '>=' | '==' | '!=' | '&&' | '||' | '??';

export type Expr =
  | { k: 'lit'; v: UiValue }
  | { k: 'id'; name: string }
  | { k: 'arr'; items: Expr[] }
  | { k: 'obj'; props: Array<[string, Expr]> }
  | { k: 'member'; obj: Expr; prop: string }
  | { k: 'index'; obj: Expr; index: Expr }
  | { k: 'call'; name: string; args: Expr[] }
  | { k: 'un'; op: '!' | '-'; arg: Expr }
  | { k: 'bin'; op: BinaryOp; l: Expr; r: Expr }
  | { k: 'cond'; test: Expr; yes: Expr; no: Expr };

export type AttrValue = { kind: 'str'; value: string } | { kind: 'expr'; expr: Expr } | { kind: 'flag' };

export interface Attr {
  name: string;
  value: AttrValue;
}

export interface IfBranch {
  test: Expr;
  children: UiNode[];
}

export type UiNode =
  | { type: 'text'; value: string }
  | { type: 'expr'; expr: Expr }
  | { type: 'let'; name: string; expr: Expr }
  /** `closed` is false while the element's end has not been written yet, as in a view still streaming in. */
  | { type: 'element'; tag: string; attrs: Attr[]; children: UiNode[]; closed: boolean }
  | { type: 'if'; branches: IfBranch[] }
  | { type: 'each'; list: Expr; item: string; index: string | null; children: UiNode[] };

export interface StateDecl {
  name: string;
  init: Expr;
}

/** A thing the language dropped. Kept for tests and the "part of this view" notice, never shown raw. */
export interface Diagnostic {
  message: string;
}

export interface UiDocument {
  states: StateDecl[];
  nodes: UiNode[];
  diagnostics: Diagnostic[];
}
