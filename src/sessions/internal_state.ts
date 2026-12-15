// 第 11 回: 状態（state）に項目を 1 つ書く defineStateProperty だけ。
// 本物では adk-js/core/src/sessions/internal_state.ts の defineStateProperty（234〜245 行）。
// 本物の同じファイルには、ADK の中だけで使う鍵（__adk_internal_ で始まるもの）を分ける関数もある。mini-adk には、その鍵が無い。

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
