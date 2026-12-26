// 第 22 回の実行例: PluginManager は、登録した順にプラグインを呼び、最初に値を返した所で止める。
// 実行: npm run ep22 -- <場合>
//   order closed record … 休みのプラグインを先に、記録のプラグインを後に付ける。記録は残るか
//   order record closed … 逆の順に付ける
//   skip … 休みのプラグインの後ろに、全部の口を書くプラグインを付ける。止まるのは、値を返した口だけ
//   trace … 1 回の質問で、どの口が、どの順に呼ばれるか
//   fail … 回す前に投げると、失敗の知らせは、だれに届くか
//   same … 同じ名前のプラグインを 2 つ付ける
//   claude … trace と同じプラグインを、手元の claude コマンドのモデルで動かす（claude を 2 回くらい起動する）
// claude のほかのモデルは、台本どおりに答える偽物（ScriptedLlm）。
import { BasePlugin, ClaudeCliLlm, FunctionTool, InMemoryRunner, LlmAgent, ScriptedLlm } from '../src/index.ts';
import type { BaseLlm, Content, Event, InvocationContext, LlmResponse } from '../src/index.ts';

const mode = process.argv[2] ?? 'order';
const user = (text: string): Content => ({ role: 'user', parts: [{ text }] });
const model = (text: string): Content => ({ role: 'model', parts: [{ text }] });
const say = (text: string): LlmResponse => ({ content: model(text) });
const call = (name: string): LlmResponse => ({
  content: { role: 'model', parts: [{ functionCall: { id: 'call_1', name, args: {} } }] },
});

/** 休みの間は、エージェントを回さずに答える */
class ClosedPlugin extends BasePlugin {
  override async beforeRunCallback(): Promise<Content | undefined> {
    console.log(`  [${this.name}] 休みなので、代わりに答える`);
    return model('本日は休みです。');
  }
}

/** 質問を受けるたびに、1 件記録する。何も返さない */
class RecordPlugin extends BasePlugin {
  count = 0;

  override async beforeRunCallback({ invocationContext }: {
    invocationContext: InvocationContext;
  }): Promise<Content | undefined> {
    this.count++;
    console.log(`  [${this.name}] 記録: ${invocationContext.userContent?.parts?.[0]?.text}`);
    return undefined;
  }
}

/** 渡したプラグインを付けた Runner で、質問を 1 回する */
async function ask(plugins: BasePlugin[], llm: BaseLlm = new ScriptedLlm({ responses: [say('傘は 3 本あります。')] })) {
  const findStock = new FunctionTool({ name: 'find_stock', description: '傘の在庫を調べる', execute: () => ({ count: 3 }) });
  const shop = new LlmAgent({
    name: 'shop',
    model: llm,
    instruction: '店番。傘の在庫は find_stock で調べ、結果を 1 文で答える。',
    tools: [findStock],
  });
  const runner = new InMemoryRunner({ agent: shop, appName: 'shop_app', plugins });
  await runner.sessionService.createSession({ appName: 'shop_app', userId: 'u1', sessionId: 's1' });
  for await (const event of runner.runAsync({ userId: 'u1', sessionId: 's1', newMessage: user('傘はある？') })) {
    const text = event.content?.parts?.[0]?.text;
    if (text) console.log(`  答え（${event.author}）: ${text}`);
  }
}

/** 呼ばれた口の名前を、呼ばれた順に書くプラグイン。どの口も、何も返さない */
class TracePlugin extends BasePlugin {
  private step = 0;
  private write(hook: string, note = '') {
    console.log(`  ${String(++this.step).padStart(2)}  ${hook}${note && `　${note}`}`);
    return undefined;
  }

  override async onUserMessageCallback() { return this.write('onUserMessageCallback'); }
  override async beforeRunCallback() { return this.write('beforeRunCallback'); }
  override async onEventCallback({ event }: { invocationContext: InvocationContext; event: Event }) {
    const part = event.content?.parts?.[0];
    const kind = part?.functionCall ? '道具の頼み' : part?.functionResponse ? '道具の結果' : '文章';
    return this.write('onEventCallback', kind);
  }
  override async afterRunCallback() { this.write('afterRunCallback'); }
  override async beforeAgentCallback() { return this.write('beforeAgentCallback'); }
  override async afterAgentCallback() { return this.write('afterAgentCallback'); }
  override async beforeModelCallback() { return this.write('beforeModelCallback'); }
  override async afterModelCallback() { return this.write('afterModelCallback'); }
  override async beforeToolCallback() { return this.write('beforeToolCallback'); }
  override async afterToolCallback() { return this.write('afterToolCallback'); }
}

/** 回す前に投げる。失敗の知らせを受け取っても、また投げる */
class BrokenPlugin extends BasePlugin {
  override async beforeRunCallback(): Promise<Content | undefined> {
    throw new Error('設定が読めない');
  }
  override async onRunErrorCallback(): Promise<void> {
    console.log(`  [${this.name}] 知らせが来た。ここでも投げる`);
    throw new Error('書けない');
  }
}

/** 失敗の知らせを受け取って書く */
class AlarmPlugin extends BasePlugin {
  override async onRunErrorCallback({ error }: { invocationContext: InvocationContext; error: Error }): Promise<void> {
    console.log(`  [${this.name}] 失敗した: ${error.message}`);
  }
}

if (mode === 'order') {
  const record = new RecordPlugin('record');
  const byName: Record<string, BasePlugin> = { closed: new ClosedPlugin('closed'), record };
  await ask(process.argv.slice(3).map((name) => byName[name]!));
  console.log(`記録: ${record.count} 件`);
}

if (mode === 'skip') {
  await ask([new ClosedPlugin('closed'), new TracePlugin('trace')]);
}

if (mode === 'trace') {
  await ask([new TracePlugin('trace')], new ScriptedLlm({ responses: [call('find_stock'), say('傘は 3 本あります。')] }));
}

if (mode === 'fail') {
  // PluginManager が console.error に書く分も、同じ所に 1 行で書く
  console.error = (message: string, error: Error) => console.log(`  （console.error）${message} ${error.message}`);
  await ask([new BrokenPlugin('broken'), new AlarmPlugin('alarm')]).catch((error: Error) => {
    console.log(`Runner が投げた: ${error.message}`);
  });
}

if (mode === 'same') {
  await ask([new RecordPlugin('record'), new RecordPlugin('record')]).catch((error: Error) => {
    console.log(`投げた: ${error.message}`);
  });
}

if (mode === 'claude') {
  await ask([new TracePlugin('trace')], new ClaudeCliLlm({ model: 'haiku' }));
}
