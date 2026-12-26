// 第 22 回: 登録したプラグインを、順に呼ぶ係 PluginManager。Runner が 1 つ持ち、実行の箱（InvocationContext）に入れて配る。
// 本物では adk-js/core/src/plugins/plugin_manager.ts の class PluginManager（66〜586 行）と PluginCallbackName（29〜50 行）。
//
// 回し方は 2 つだけ。
//   1. runCallbacks … 前から順に呼び、undefined でない値が返ったら、そこで止めて、その値を返す（本物の 139〜160 行）
//   2. runNotificationCallbacks … 知らせるだけ。値が返っても、投げても、最後の 1 つまで呼ぶ（本物の 163〜177 行）
// 残りの run〜 は、どの口を、どの引数で、どちらの回し方で呼ぶかを書いたもの。
//
// 本物との違い: 本物の口は 21 個。mini-adk の BasePlugin にある 14 個だけを回す。
// 本物は、登録したとき・途中で止めたときに、logger で記録を残す。mini-adk は（第 23 回で logger を作った後も）、
// 知らせる先が投げたときだけ console.error に書く。
import type { BaseAgent } from '../agents/base_agent.ts';
import type { Context } from '../agents/context.ts';
import type { InvocationContext } from '../agents/invocation_context.ts';
import type { Event } from '../events/event.ts';
import type { Content } from '../genai_types.ts';
import type { LlmRequest } from '../models/llm_request.ts';
import type { LlmResponse } from '../models/llm_response.ts';
import type { BaseTool } from '../tools/base_tool.ts';
import type { BasePlugin } from './base_plugin.ts';

/** PluginManager が回す、BasePlugin の口の名前 */
export type PluginCallbackName =
  | 'onUserMessageCallback'
  | 'beforeRunCallback'
  | 'afterRunCallback'
  | 'onEventCallback'
  | 'beforeAgentCallback'
  | 'afterAgentCallback'
  | 'beforeToolCallback'
  | 'afterToolCallback'
  | 'beforeModelCallback'
  | 'afterModelCallback'
  | 'onToolErrorCallback'
  | 'onModelErrorCallback'
  | 'onAgentErrorCallback'
  | 'onRunErrorCallback';

export class PluginManager {
  /** 登録した順に並ぶ */
  private readonly plugins: Set<BasePlugin> = new Set();

  /** 1 つでも登録してあるか */
  get hasPlugins(): boolean {
    return this.plugins.size > 0;
  }

  constructor(plugins?: BasePlugin[]) {
    if (plugins) {
      for (const plugin of plugins) {
        this.registerPlugin(plugin);
      }
    }
  }

  /** 登録する。同じもの・同じ名前のものが、もうあれば投げる */
  registerPlugin(plugin: BasePlugin): void {
    if (this.plugins.has(plugin)) {
      throw new Error(`Plugin '${plugin.name}' already registered.`);
    }
    if (Array.from(this.plugins).some((p) => p.name === plugin.name)) {
      throw new Error(`Plugin with name '${plugin.name}' already registered.`);
    }

    this.plugins.add(plugin);
  }

  /** 名前で取り出す。無ければ undefined */
  getPlugin(pluginName: string): BasePlugin | undefined {
    return Array.from(this.plugins).find((p) => p.name === pluginName);
  }

  /** 登録した順の写し */
  getPlugins(): readonly BasePlugin[] {
    return Array.from(this.plugins);
  }

  // --- 回し方

  /** 前から順に呼ぶ。最初に値を返した所で止め、その値を返す。投げたら、名前を付けて投げ直す */
  private async runCallbacks<T>(
    plugins: Set<BasePlugin>,
    callback: (plugin: BasePlugin) => Promise<T>,
    callbackName: PluginCallbackName,
  ): Promise<T | undefined> {
    for (const plugin of plugins) {
      try {
        const result = await callback(plugin);
        if (result !== undefined) {
          return result;
        }
      } catch (e) {
        const errorMessage = `Error in plugin '${plugin.name}' during '${callbackName}' callback: ${e}`;
        throw new Error(errorMessage, { cause: e });
      }
    }
    return undefined;
  }

  /** 全員に知らせる。返した値は使わず、投げても次へ進む */
  private async runNotificationCallbacks(
    callback: (plugin: BasePlugin) => Promise<void>,
    callbackName: PluginCallbackName,
  ): Promise<void> {
    for (const plugin of this.plugins) {
      try {
        await callback(plugin);
      } catch (error) {
        console.error(`Error in plugin '${plugin.name}' during '${callbackName}' callback:`, error);
      }
    }
  }

  // --- 1 回の実行（呼ぶのは Runner）

  async runOnUserMessageCallback(params: {
    userMessage: Content;
    invocationContext: InvocationContext;
  }): Promise<Content | undefined> {
    return this.runCallbacks(
      this.plugins,
      (plugin) => plugin.onUserMessageCallback(params),
      'onUserMessageCallback',
    );
  }

  async runBeforeRunCallback(params: { invocationContext: InvocationContext }): Promise<Content | undefined> {
    return this.runCallbacks(
      this.plugins,
      (plugin) => plugin.beforeRunCallback(params),
      'beforeRunCallback',
    );
  }

  async runOnEventCallback(params: { invocationContext: InvocationContext; event: Event }): Promise<Event | undefined> {
    return this.runCallbacks(
      this.plugins,
      (plugin) => plugin.onEventCallback(params),
      'onEventCallback',
    );
  }

  async runAfterRunCallback(params: { invocationContext: InvocationContext }): Promise<void> {
    await this.runCallbacks(
      this.plugins,
      (plugin) => plugin.afterRunCallback(params),
      'afterRunCallback',
    );
  }

  async runOnRunErrorCallback(params: { invocationContext: InvocationContext; error: Error }): Promise<void> {
    await this.runNotificationCallbacks(
      (plugin) => plugin.onRunErrorCallback(params),
      'onRunErrorCallback',
    );
  }

  // --- エージェント（呼ぶのは BaseAgent）

  async runBeforeAgentCallback(params: { agent: BaseAgent; callbackContext: Context }): Promise<Content | undefined> {
    return this.runCallbacks(
      this.plugins,
      (plugin) => plugin.beforeAgentCallback(params),
      'beforeAgentCallback',
    );
  }

  async runAfterAgentCallback(params: { agent: BaseAgent; callbackContext: Context }): Promise<Content | undefined> {
    return this.runCallbacks(
      this.plugins,
      (plugin) => plugin.afterAgentCallback(params),
      'afterAgentCallback',
    );
  }

  async runOnAgentErrorCallback(params: { agent: BaseAgent; callbackContext: Context; error: Error }): Promise<void> {
    await this.runNotificationCallbacks(
      (plugin) => plugin.onAgentErrorCallback(params),
      'onAgentErrorCallback',
    );
  }

  // --- モデル（呼ぶのは LlmAgent）

  async runBeforeModelCallback(params: {
    callbackContext: Context;
    llmRequest: LlmRequest;
  }): Promise<LlmResponse | undefined> {
    return this.runCallbacks(
      this.plugins,
      (plugin) => plugin.beforeModelCallback(params),
      'beforeModelCallback',
    );
  }

  async runAfterModelCallback(params: {
    callbackContext: Context;
    llmResponse: LlmResponse;
  }): Promise<LlmResponse | undefined> {
    return this.runCallbacks(
      this.plugins,
      (plugin) => plugin.afterModelCallback(params),
      'afterModelCallback',
    );
  }

  async runOnModelErrorCallback(params: {
    callbackContext: Context;
    llmRequest: LlmRequest;
    error: Error;
  }): Promise<LlmResponse | undefined> {
    return this.runCallbacks(
      this.plugins,
      (plugin) => plugin.onModelErrorCallback(params),
      'onModelErrorCallback',
    );
  }

  // --- 道具（呼ぶのは agents/functions.ts の executeSingleFunctionCall）

  async runBeforeToolCallback(params: {
    tool: BaseTool;
    toolArgs: Record<string, unknown>;
    toolContext: Context;
  }): Promise<Record<string, unknown> | undefined> {
    return this.runCallbacks(
      this.plugins,
      (plugin) => plugin.beforeToolCallback(params),
      'beforeToolCallback',
    );
  }

  async runAfterToolCallback(params: {
    tool: BaseTool;
    toolArgs: Record<string, unknown>;
    toolContext: Context;
    result: Record<string, unknown>;
  }): Promise<Record<string, unknown> | undefined> {
    return this.runCallbacks(
      this.plugins,
      (plugin) => plugin.afterToolCallback(params),
      'afterToolCallback',
    );
  }

  async runOnToolErrorCallback(params: {
    tool: BaseTool;
    toolArgs: Record<string, unknown>;
    toolContext: Context;
    error: Error;
  }): Promise<Record<string, unknown> | undefined> {
    return this.runCallbacks(
      this.plugins,
      (plugin) => plugin.onToolErrorCallback(params),
      'onToolErrorCallback',
    );
  }
}
