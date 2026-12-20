// 第 11 回: 状態（state）に項目を 1 つ書く defineStateProperty だけ。
// 本物では adk-js/core/src/sessions/internal_state.ts の defineStateProperty（234〜245 行）。
// 第 16 回: ADK の中だけで使う鍵（__adk_internal_ で始まるもの）を見分ける isInternalStateKey と、それを外した写しを作る publicState を足した
// （本物の 21〜52・164〜166・253〜266 行）。AgentTool が、親の state を子に写すときと、子の stateDelta を親に戻すときに使う。
// mini-adk 自身は、その鍵を書かない。

/**
 * target に、key という「自分の項目」を作って value を入れる。
 * ふつうの代入（target[key] = value）だと、key が '__proto__' のとき、項目ができずに target の原型が変わってしまうため。
 */
export function defineStateProperty(target: Record<string, unknown>, key: string, value: unknown): void {
  Object.defineProperty(target, key, {
    value,
    writable: true,
    enumerable: true,
    configurable: true,
  });
}

/** ADK の中だけで使う state のキーの頭（本物の 21 行） */
export const INTERNAL_STATE_PREFIX = '__adk_internal_';

const SCOPE_PREFIXES = ['app:', 'user:', 'temp:'] as const;

/** 頭の app: / user: / temp: を 1 つだけ外す */
function stripScopePrefix(key: string): string {
  for (const prefix of SCOPE_PREFIXES) {
    if (key.startsWith(prefix)) {
      return key.slice(prefix.length);
    }
  }
  return key;
}

/** ADK の中だけで使うキーか（app: などの頭を 1 つ外してから見る） */
export function isInternalStateKey(key: string): boolean {
  return stripScopePrefix(key).startsWith(INTERNAL_STATE_PREFIX);
}

/** ADK の中だけで使うキーを外した、浅い写し */
export function publicState(state: Record<string, unknown> | undefined): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (typeof state !== 'object' || state === null || Array.isArray(state)) {
    return out;
  }
  for (const [key, value] of Object.entries(state)) {
    if (!isInternalStateKey(key)) {
      defineStateProperty(out, key, value);
    }
  }
  return out;
}
