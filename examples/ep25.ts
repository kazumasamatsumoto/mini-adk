// 第 25 回の実行例: 全部のエージェントに、同じ指示を足す GlobalInstructionPlugin。
// 実行: npm run ep25 -- <場合>
//   plain … プラグインなし。モデルが受け取る指示文を、呼ばれるたびに書く
//   global … プラグインを付ける。1 か所に書いた決まりが、全部の指示文の頭に入る
//   func … 決まりを関数で渡す。エージェントの名前を見て、文を変える
//   missing … 決まりの {key} が state に無いとき
//   log first / log last … LoggingPlugin を、先に付ける / 後に付ける。ログに書かれる指示文が変わる
//   claude off / claude on … 同じ 2 人を、手元の claude コマンドのモデルで動かす（道具は使わない。claude を 2 回起動する）
// claude のほかのモデルは、台本どおりに答える偽物（ScriptedLlm）。
import { z } from 'zod';
import { ClaudeCliLlm, FunctionTool, GlobalInstructionPlugin, InMemoryRunner, LlmAgent, LoggingPlugin, ScriptedLlm, SequentialAgent, setLogger } from '../src/index.ts';
import type { BasePlugin, Content, LlmRequest, LlmResponse } from '../src/index.ts';

const [mode = 'global', option] = process.argv.slice(2);
const user = (text: string): Content => ({ role: 'user', parts: [{ text }] });
const say = (text: string): LlmResponse => ({ content: { role: 'model', parts: [{ text }] } });
const find = (item: string): LlmResponse => ({
  content: { role: 'model', parts: [{ functionCall: { name: 'find_stock', args: { item } } }] },
});

const findStock = new FunctionTool({
  name: 'find_stock',
  description: '品物の在庫を、台帳で調べる',
  parameters: z.object({ item: z.string().describe('品物の名前') }),
  execute: () => ({ count: 3 }),
});

/** 台本のモデル。呼ばれるたびに、誰が呼ばれ、どんな指示文を受け取ったかを書く */
class PeekLlm extends ScriptedLlm {
  readonly agentName: string;
  constructor(agentName: string, responses: LlmResponse[]) {
    super({ responses });
    this.agentName = agentName;
  }
  override async *generateContentAsync(llmRequest: LlmRequest, stream = false) {
    if (mode !== 'log') console.log(`${this.agentName} が受け取った指示文: ${JSON.stringify(llmRequest.config?.systemInstruction)}`);
    yield* super.generateContentAsync(llmRequest, stream);
  }
}

/** 店の 2 人。在庫係が調べ、返事係がお客さまへの文を書く。指示文は、自分の仕事だけ */
const shop = new SequentialAgent({
  name: 'shop',
  subAgents: [
    new LlmAgent({ name: 'stock', model: new PeekLlm('stock', [find('傘'), say('傘は 3 本')]), instruction: '在庫を調べる。', tools: [findStock] }),
    new LlmAgent({ name: 'reply', model: new PeekLlm('reply', [say('傘は 3 本ございます。')]), instruction: '返事を書く。' }),
  ],
});

/** 決まりは、この 1 か所だけに書く */
const rule = new GlobalInstructionPlugin('お客さまは {user_name} さん。値引きの約束はしない。');

async function ask(agent: SequentialAgent, plugins: BasePlugin[], question = '傘はある？') {
  const runner = new InMemoryRunner({ agent, appName: 'shop_app', plugins });
  await runner.sessionService.createSession({ appName: 'shop_app', userId: 'u1', sessionId: 's1', state: { user_name: '佐藤' } });
  if (mode !== 'log') console.log(`質問: ${question}`);
  for await (const event of runner.runAsync({ userId: 'u1', sessionId: 's1', newMessage: user(question) })) {
    const text = event.content?.parts?.[0]?.text;
    if (text && mode !== 'log') console.log(`${event.author} の答え: ${text}`);
    if (event.errorCode) console.log(`エラーの出来事: ${event.errorCode} ${event.errorMessage}`);
  }
}

if (mode === 'plain') await ask(shop, []);
if (mode === 'global') await ask(shop, [rule]);

if (mode === 'func') {
  await ask(shop, [
    new GlobalInstructionPlugin((context) => (context.agentName === 'reply' ? 'お客さまに見せる文。敬語で書く。' : '店の中の連絡。短く書く。')),
  ]);
}

if (mode === 'missing') await ask(shop, [new GlobalInstructionPlugin('ここは {shop_name}。')]);

if (mode === 'log') {
  // LoggingPlugin の書く先を替えて、指示文の行だけを出す
  const show = (...args: unknown[]) => {
    const line = args.join(' ').replace(/\x1b\[\d+m/g, '');
    if (line.includes('System Instruction')) console.log(line);
  };
  setLogger({ log: () => {}, debug: () => {}, info: show, warn: () => {}, error: () => {}, setLogLevel: () => {} });
  await ask(shop, option === 'first' ? [new LoggingPlugin(), rule] : [rule, new LoggingPlugin()]);
}

if (mode === 'claude') {
  const model = new ClaudeCliLlm({ model: 'haiku' });
  const pair = new SequentialAgent({
    name: 'shop',
    subAgents: [
      new LlmAgent({ name: 'draft', model, instruction: '店の返事の下書きを、1 文で書く。' }),
      new LlmAgent({ name: 'title', model, instruction: '下書きを読んで、メールの件名を 1 行で書く。' }),
    ],
  });
  const plugins = option === 'on' ? [new GlobalInstructionPlugin('{user_name} さんへの連絡。書いた文の終わりに、必ず「（青空商店）」と付ける。')] : [];
  await ask(pair, plugins, '傘は 3 本あります、と伝えて。');
}
