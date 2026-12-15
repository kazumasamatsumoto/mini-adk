// 第 11 回: 指示文の {key} を、セッションの状態（session.state）の値で埋める injectSessionState。
// 本物では adk-js/core/src/agents/instructions.ts の injectSessionState（167〜273 行）・resolveKey（48〜108 行）・
// formatValue（114〜140 行）・isValidStateName（303〜318 行）。
//
// 本物との違い: 本物は、ファイルの {artifact.名前} と、ワークフローの {Class.field} も埋める。ファイルを読むのを待つので、
// 同じ key を 1 回だけ引き、Promise.all で同時に待つ。mini-adk は state だけなので、前から順に埋める。
import { State } from '../sessions/state.ts';
import type { ReadonlyContext } from './readonly_context.ts';

/** key 1 つを、state の値の文字に直す。無ければ、{key?} なら空の文字、{key} なら投げる */
function resolveKey(key: string, isOptional: boolean, readonlyContext: ReadonlyContext): string {
  const invocationContext = readonlyContext.invocationContext;
  if (Object.hasOwn(invocationContext.session.state, key)) {
    const value = invocationContext.session.state[key];
    if (value == null) {
      return '';
    }
    return formatValue(value);
  }
  if (isOptional) {
    return '';
  }
  throw new Error(`Context variable not found: \`${key}\`.`);
}

/** 文字はそのまま、オブジェクトと配列は JSON、ほかは String で文字に */
function formatValue(value: unknown): string {
  if (typeof value === 'string') {
    return value;
  }
  if (typeof value === 'object' && value !== null) {
    return JSON.stringify(value);
  }
  return String(value);
}

/** 指示文のひな形 template の {key} を、state の値で埋めた文章を返す */
export async function injectSessionState(template: string, readonlyContext: ReadonlyContext): Promise<string> {
  const pattern = /\{+[^{}]*}+/g;
  const result: string[] = [];
  let lastEnd = 0;
  for (const match of template.matchAll(pattern)) {
    const raw = match[0];
    // $ と \ のすぐ後の波かっこは、${expr} のような、ただの文字
    const previous = template[match.index - 1];
    if (previous === '$' || previous === '\\') {
      continue;
    }
    let key = raw.replace(/^\{+/, '').replace(/\}+$/, '').trim();
    const isOptional = key.endsWith('?');
    if (isOptional) {
      key = key.slice(0, -1);
    }
    // state のキーとして読めない波かっこ（JSON の例など）は、そのまま残す
    if (!isValidStateName(key)) {
      continue;
    }
    result.push(template.slice(lastEnd, match.index));
    result.push(resolveKey(key, isOptional, readonlyContext));
    lastEnd = match.index + raw.length;
  }
  result.push(template.slice(lastEnd));
  return result.join('');
}

const IDENTIFIER_PATTERN = /^[a-zA-Z_][a-zA-Z0-9_]*$/;
const VALID_PREFIXES = [State.APP_PREFIX, State.USER_PREFIX, State.TEMP_PREFIX];

/** name か、app:name・user:name・temp:name の形か */
function isValidStateName(variableName: string): boolean {
  const parts = variableName.split(':');
  if (parts.length === 1) {
    return IDENTIFIER_PATTERN.test(variableName);
  }
  if (parts.length === 2 && VALID_PREFIXES.includes(`${parts[0]}:`)) {
    return IDENTIFIER_PATTERN.test(parts[1]!);
  }
  return false;
}
