// 第 21 回の実行例: コールバックは、付けたエージェントにだけ効く。プラグインの形 BasePlugin。
// 実行: npm run ep21 -- <場合>
//   one … コールバックを、店番（shop）にだけ付ける。在庫の係（stock）のモデルの呼び出しは、記録に残るか
//   both … 同じコールバックを、2 人に付ける
//   shape … プラグインを 1 つ作り、割り込み口を 1 つずつ、手で呼んでみる
//   hand … そのプラグインを、2 人のコールバックに、手で渡す（Runner には、まだ付けられない。第 22 回）
// モデルは、台本どおりに答える偽物（ScriptedLlm）。claude は呼ばない。
import { BasePlugin, Context, FunctionTool, InMemoryRunner, LlmAgent, ScriptedLlm, isBasePlugin } from '../src/index.ts';
import type {
  BaseTool,
  Content,
  LlmAgentConfig,
  LlmRequest,
  LlmResponse,
  SingleBeforeModelCallback,
  SingleBeforeToolCallback,
} from '../src/index.ts';

const mode = process.argv[2] ?? 'one';
const user = (text: string): Content => ({ role: 'user', parts: [{ text }] });
const say = (text: string): LlmResponse => ({ content: { role: 'model', parts: [{ text }] } });
const call = (name: string, args: Record<string, unknown> = {}): LlmResponse => ({
  content: { role: 'model', parts: [{ functionCall: { id: 'call_1', name, args } }] },
});
const findStock = new FunctionTool({ name: 'find_stock', description: '在庫を調べる', execute: () => ({ count: 3 }) });

type Callbacks = Pick<LlmAgentConfig, 'beforeModelCallback' | 'beforeToolCallback'>;

/** 店番が、在庫の係に移す。在庫の係は、道具を 1 回使って答える */
async function ask(shopCallbacks: Callbacks, stockCallbacks: Callbacks) {
  const shopModel = new ScriptedLlm({ responses: [call('transfer_to_agent', { agent_name: 'stock' })] });
  const stockModel = new ScriptedLlm({ responses: [call('find_stock'), say('傘は 3 本あります。')] });
  const stock = new LlmAgent({
    name: 'stock',
    description: '在庫の係',
    model: stockModel,
    tools: [findStock],
    ...stockCallbacks,
  });
  const shop = new LlmAgent({
    name: 'shop',
    model: shopModel,
    subAgents: [stock],
    ...shopCallbacks,
  });
  const runner = new InMemoryRunner({ agent: shop, appName: 'shop_app' });
  await runner.sessionService.createSession({ appName: 'shop_app', userId: 'u1', sessionId: 's1' });
  for await (const event of runner.runAsync({ userId: 'u1', sessionId: 's1', newMessage: user('傘はある？') })) {
    const text = event.content?.parts?.[0]?.text;
    if (text) console.log(`  答え（${event.author}）: ${text}`);
  }
  console.log(`モデルが呼ばれた回数: shop ${shopModel.requests.length} 回・stock ${stockModel.requests.length} 回`);
}

let count = 0;
/** モデルの前に割り込んで、誰が呼ぶのかを書く。何も返さない */
const logModel: SingleBeforeModelCallback = ({ context }) => {
  count++;
  console.log(`  記録: ${context.agentName} がモデルを呼ぶ`);
};

/** モデルと道具の前に割り込んで、数えるプラグイン。どちらも何も返さないので、流れは変わらない */
class CountPlugin extends BasePlugin {
  private models = 0;
  private tools = 0;

  constructor() {
    super('count_plugin');
  }

  override async beforeModelCallback({ callbackContext }: { callbackContext: Context; llmRequest: LlmRequest }) {
    this.models++;
    console.log(`  [${this.name}] モデル ${this.models} 回目（${callbackContext.agentName}）`);
    return undefined;
  }

  override async beforeToolCallback({ tool, toolContext }: {
    tool: BaseTool;
    toolArgs: Record<string, unknown>;
    toolContext: Context;
  }) {
    this.tools++;
    console.log(`  [${this.name}] 道具 ${this.tools} 回目（${toolContext.agentName} の ${tool.name}）`);
    return undefined;
  }

  report() {
    return `モデル ${this.models} 回・道具 ${this.tools} 回`;
  }
}

if (mode === 'one') {
  await ask({ beforeModelCallback: logModel }, {});
  console.log(`記録に残った回数: ${count} 回`);
}

if (mode === 'both') {
  await ask({ beforeModelCallback: logModel }, { beforeModelCallback: logModel });
  console.log(`記録に残った回数: ${count} 回`);
}

if (mode === 'shape') {
  const plugin = new CountPlugin();
  const callbackContext = new Context();
  console.log(`name: ${plugin.name}　isBasePlugin: ${isBasePlugin(plugin)}`);
  const llmResponse = say('こんにちは');
  console.log('上書きしていない afterModelCallback →', await plugin.afterModelCallback({ callbackContext, llmResponse }));
  const invocationContext = callbackContext.invocationContext;
  console.log('上書きしていない beforeRunCallback →', await plugin.beforeRunCallback({ invocationContext }));
  const names = Object.getOwnPropertyNames(BasePlugin.prototype).filter((name) => name !== 'constructor');
  console.log(`BasePlugin の割り込み口: ${names.length} 個`);
  for (const name of names) console.log(`  ${name}${Object.hasOwn(CountPlugin.prototype, name) ? '　← 上書きした' : ''}`);
}

if (mode === 'hand') {
  const plugin = new CountPlugin();
  // コールバックとプラグインでは、引数の名前が違うので、詰め替える
  const beforeModelCallback: SingleBeforeModelCallback = ({ context, request }) =>
    plugin.beforeModelCallback({ callbackContext: context, llmRequest: request });
  const beforeToolCallback: SingleBeforeToolCallback = ({ tool, args, context }) =>
    plugin.beforeToolCallback({ tool, toolArgs: args, toolContext: context });
  const byHand = { beforeModelCallback, beforeToolCallback };

  await ask(byHand, byHand);
  console.log(`プラグインが数えた回数: ${plugin.report()}`);
}
