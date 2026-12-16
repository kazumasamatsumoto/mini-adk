// 第 12 回: 道具の側から見た名前 ToolContext。中身は agents/context.ts の Context と同じクラス（継いだものではなく、別名）。
// 本物では adk-js/core/src/tools/tool_context.ts の 21〜24 行。コールバックの側から見た名前 CallbackContext も、同じクラス。
export { Context as CallbackContext, Context as ToolContext } from '../agents/context.ts';
