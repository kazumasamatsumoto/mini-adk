// 第 8 回: 1 回の実行（invocation）の id を作る関数だけ。
// 本物では adk-js/core/src/agents/invocation_context.ts の newInvocationContextId（785〜787 行）。
// 本物の InvocationContext（実行の間に持ち回るもの全部）は第 12 回で作る。
import { randomUUID } from 'node:crypto';

/** 1 回の実行の id。e- に UUID を続けたもの。本物は newId()、mini-adk は randomUUID() */
export function newInvocationContextId(): string {
  return `e-${randomUUID()}`;
}
