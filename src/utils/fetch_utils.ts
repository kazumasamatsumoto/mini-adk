// 第 38 回: 時間切れの付いた fetch。返事の頭（ヘッダー）が timeoutMs までに来なければ、やめて投げる。
// 本物では adk-js/core/src/utils/fetch_utils.ts の fetchWithTimeout（34〜56 行）。
// 本物との違い: 時間の上限（setTimeout が受け取れる大きさ）の切りつめと、呼ぶ側の中止の合図（init.signal）を合わせる所は無い
export type FetchFunction = typeof fetch;

export function fetchWithTimeout({ timeoutMs, fetchImpl = fetch }: { timeoutMs: number; fetchImpl?: FetchFunction }): FetchFunction {
  return async (input, init) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(new Error(`Request timed out after ${timeoutMs} ms.`)), timeoutMs);
    try {
      return await fetchImpl(input, { ...init, signal: controller.signal });
    } finally {
      clearTimeout(timer);
    }
  };
}
