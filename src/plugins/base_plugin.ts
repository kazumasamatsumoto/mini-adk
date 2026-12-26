// 第 21 回: プラグインの形 BasePlugin。Runner に 1 回付ければ、どのエージェントにも効く割り込みの、土台のクラス。
// 本物では adk-js/core/src/plugins/base_plugin.ts の abstract class BasePlugin（137〜547 行）と isBasePlugin（34〜50・552〜558 行）。
//
// 使う人は、これを継いで、割り込みたい所のメソッドだけを上書きする。上書きしなければ undefined を返す。
// undefined は「何もしない。そのまま進む」、値を返せば「それを使う」。第 13 回のコールバックと同じ決まり。
//
// 第 21 回は形だけ。登録したプラグインを呼ぶ係（plugin_manager.ts の PluginManager）と、
// Runner・エージェント・モデル・道具からのつなぎは、第 22 回で作った。
//
// 本物との違い: 本物の割り込み口は 21 個。そのうち、mini-adk に相手がまだ無い 7 個
// （ワークフローのノードの前後・履歴の圧縮の前後・道具を選ぶ前・内部用の resolveModelOverride と beforeModelCall）は作っていない。
import type { BaseAgent } from '../agents/base_agent.ts';
import type { Context } from '../agents/context.ts';
import type { InvocationContext } from '../agents/invocation_context.ts';
import type { Event } from '../events/event.ts';
import type { Content } from '../genai_types.ts';
import type { LlmRequest } from '../models/llm_request.ts';
import type { LlmResponse } from '../models/llm_response.ts';
import type { BaseTool } from '../tools/base_tool.ts';

/** プラグインの目印。どこから読み込んだ BasePlugin でも、同じ記号で見分けられる */
const BASE_PLUGIN_SIGNATURE_SYMBOL = Symbol.for('google.adk.basePlugin');

/** プラグインか */
export function isBasePlugin(obj: unknown): obj is BasePlugin {
  return (
    typeof obj === 'object' &&
    obj !== null &&
    BASE_PLUGIN_SIGNATURE_SYMBOL in obj &&
    obj[BASE_PLUGIN_SIGNATURE_SYMBOL] === true
  );
}

export abstract class BasePlugin {
  /** プラグインの名前 */
  readonly name: string;

  constructor(name: string) {
    this.name = name;
  }

  // --- 1 回の実行（Runner）

  /** 質問が届いたとき。返せば、質問が差し替わる */
  async onUserMessageCallback(_params: {
    invocationContext: InvocationContext;
    userMessage: Content;
  }): Promise<Content | undefined> {
    return;
  }

  /** エージェントを回す前。返せば、回さずに、それを答えにして終わる */
  async beforeRunCallback(_params: { invocationContext: InvocationContext }): Promise<Content | undefined> {
    return;
  }

  /** 出来事が 1 つ流れるたび。返せば、出来事が差し替わる */
  async onEventCallback(_params: { invocationContext: InvocationContext; event: Event }): Promise<Event | undefined> {
    return;
  }

  /** 回し終わった後。返すものは無い */
  async afterRunCallback(_params: { invocationContext: InvocationContext }): Promise<void> {
    return;
  }

  /** エージェントが投げたとき。知らせるだけで、返しても使われない */
  async onAgentErrorCallback(_params: { agent: BaseAgent; callbackContext: Context; error: Error }): Promise<void> {}

  /** 実行が投げたとき。知らせるだけで、返しても使われない */
  async onRunErrorCallback(_params: { invocationContext: InvocationContext; error: Error }): Promise<void> {}

  // --- エージェント

  /** エージェントが動く前。返せば、動かさずに、それを答えにする */
  async beforeAgentCallback(_params: { agent: BaseAgent; callbackContext: Context }): Promise<Content | undefined> {
    return;
  }

  /** エージェントが動いた後。返せば、出来事が 1 つ足される */
  async afterAgentCallback(_params: { agent: BaseAgent; callbackContext: Context }): Promise<Content | undefined> {
    return;
  }

  // --- モデル

  /** モデルを呼ぶ前。返せば、モデルを呼ばずに、それを返事にする */
  async beforeModelCallback(_params: {
    callbackContext: Context;
    llmRequest: LlmRequest;
  }): Promise<LlmResponse | undefined> {
    return;
  }

  /** モデルの返事が届いた後。返せば、返事が差し替わる */
  async afterModelCallback(_params: {
    callbackContext: Context;
    llmResponse: LlmResponse;
  }): Promise<LlmResponse | undefined> {
    return;
  }

  /** モデルが投げたとき。返せば、エラーの代わりに、それを返事にする */
  async onModelErrorCallback(_params: {
    callbackContext: Context;
    llmRequest: LlmRequest;
    error: Error;
  }): Promise<LlmResponse | undefined> {
    return;
  }

  // --- 道具

  /** 道具を動かす前。返せば、道具を動かさずに、それを結果にする */
  async beforeToolCallback(_params: {
    tool: BaseTool;
    toolArgs: Record<string, unknown>;
    toolContext: Context;
  }): Promise<Record<string, unknown> | undefined> {
    return;
  }

  /** 道具の結果が出た後。返せば、結果が差し替わる */
  async afterToolCallback(_params: {
    tool: BaseTool;
    toolArgs: Record<string, unknown>;
    toolContext: Context;
    result: Record<string, unknown>;
  }): Promise<Record<string, unknown> | undefined> {
    return;
  }

  /** 道具が投げたとき。返せば、{ error } の代わりに、それを結果にする */
  async onToolErrorCallback(_params: {
    tool: BaseTool;
    toolArgs: Record<string, unknown>;
    toolContext: Context;
    error: Error;
  }): Promise<Record<string, unknown> | undefined> {
    return;
  }
}

// 目印は、クラスの項目としてではなく、prototype に、一覧に出ない形で付ける（本物と同じ付け方）
Object.defineProperty(BasePlugin.prototype, BASE_PLUGIN_SIGNATURE_SYMBOL, {
  get(): true {
    return true;
  },
  enumerable: false,
  configurable: true,
});
