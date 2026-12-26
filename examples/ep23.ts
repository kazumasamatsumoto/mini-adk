// 第 23 回の実行例: LoggingPlugin を Runner に付けると、エージェントの中で起きたことが、口ごとに 1 かたまりずつ書かれる。
// 実行: npm run ep23 -- <場合>
//   plain … プラグインなし。道具が失敗しても、画面に出るのは答えだけ
//   log … 同じ質問に、LoggingPlugin を付ける
//   naive … 印を付けないログのプラグイン。1 回の失敗が、ERROR と COMPLETED の 2 回書かれる
//   classify off / classify on … 投げずに失敗を返す道具。toolResultClassifier を付ける前と後
//   crash … 指示文の {shop_name} に値が無く、実行が投げる。COMPLETED が書かれない
//   claude … log と同じことを、手元の claude コマンドのモデルで動かす（claude を 2〜3 回起動する）
// claude のほかのモデルは、台本どおりに答える偽物（ScriptedLlm）。
import { z } from 'zod';
import { BasePlugin, ClaudeCliLlm, FunctionTool, InMemoryRunner, LlmAgent, LoggingPlugin, ScriptedLlm, setLogger, toolResultClassification } from '../src/index.ts';
import type { BaseLlm, BaseTool, Content, Context, LlmResponse } from '../src/index.ts';

const mode = process.argv[2] ?? 'log';
const user = (text: string): Content => ({ role: 'user', parts: [{ text }] });
const say = (text: string): LlmResponse => ({ content: { role: 'model', parts: [{ text }] } });
const call = (name: string, args: Record<string, unknown>): LlmResponse => ({
  content: { role: 'model', parts: [{ functionCall: { id: 'call_1', name, args } }] },
});

// 書く先を差し替える。色の印を外し、レベルと時刻を付けずに、画面に書く
const write = (...args: unknown[]) => console.log(args.join(' ').replace(/\u001b\[\d+m/g, ''));
setLogger({ log: (_level, ...args) => write(...args), debug: write, info: write, warn: write, error: write, setLogLevel() {} });

/** 店の台帳。傘は、漢字で載っている */
const ledger: Record<string, number> = { 傘: 3, 長靴: 5 };
const parameters = z.object({ item: z.string().describe('品物の名前') });

/** 在庫を調べる道具。台帳に無い名前なら投げる */
const findStock = new FunctionTool({
  name: 'find_stock',
  description: '品物の在庫を、台帳で調べる',
  parameters,
  execute: ({ item }) => {
    if (!(item in ledger)) throw new Error(`「${item}」は台帳に無い`);
    return { count: ledger[item] };
  },
});

/** 同じ道具。投げずに、失敗を結果として返す */
const findStockQuiet = new FunctionTool({
  name: 'find_stock',
  description: '品物の在庫を、台帳で調べる',
  parameters,
  execute: ({ item }) => (item in ledger ? { count: ledger[item] } : { status: 'ERROR', reason: `「${item}」は台帳に無い` }),
});

/** 渡したプラグインを付けた Runner で、質問を 1 回する。画面に出すのは、文章の答えだけ */
async function ask(
  plugins: BasePlugin[],
  {
    llm = new ScriptedLlm({ responses: [call('find_stock', { item: 'かさ' }), say('すみません、在庫が分かりませんでした。')] }) as BaseLlm,
    tool = findStock,
    instruction = '店番。在庫は find_stock で調べ、結果を 1 文で答える。',
  } = {},
) {
  const shop = new LlmAgent({ name: 'shop', model: llm, instruction, tools: [tool] });
  const runner = new InMemoryRunner({ agent: shop, appName: 'shop_app', plugins });
  await runner.sessionService.createSession({ appName: 'shop_app', userId: 'u1', sessionId: 's1' });
  for await (const event of runner.runAsync({ userId: 'u1', sessionId: 's1', newMessage: user('かさはある？') })) {
    const text = event.content?.parts?.[0]?.text;
    if (text) console.log(`答え: ${text}`);
  }
}

/** 思いつくままに書いた、道具のログ。失敗の口と、後の口の、両方で書く */
class NaivePlugin extends BasePlugin {
  override async onToolErrorCallback({ tool, error }: {
    tool: BaseTool; toolArgs: Record<string, unknown>; toolContext: Context; error: Error;
  }) {
    console.log(`[naive] TOOL ERROR ${tool.name}: ${error.message}`);
    return undefined;
  }
  override async afterToolCallback({ tool, result }: {
    tool: BaseTool; toolArgs: Record<string, unknown>; toolContext: Context; result: Record<string, unknown>;
  }) {
    console.log(`[naive] TOOL COMPLETED ${tool.name}: ${JSON.stringify(result)}`);
    return undefined;
  }
}

if (mode === 'plain') await ask([]);

if (mode === 'log') await ask([new LoggingPlugin()]);

if (mode === 'naive') await ask([new NaivePlugin('naive')]);

if (mode === 'classify') {
  const withClassifier = new LoggingPlugin({
    toolResultClassifier: ({ result }) => {
      const { status, reason } = result as { status?: string; reason?: string };
      return status === 'ERROR' ? toolResultClassification({ status: 'ERROR', errorMessage: reason }) : null;
    },
  });
  await ask([process.argv[3] === 'on' ? withClassifier : new LoggingPlugin()], { tool: findStockQuiet });
}

if (mode === 'crash') {
  await ask([new LoggingPlugin()], { instruction: '{shop_name} の店番。' }).catch((error: Error) => {
    console.log(`Runner が投げた: ${error.message}`);
  });
}

if (mode === 'claude') await ask([new LoggingPlugin()], { llm: new ClaudeCliLlm({ model: 'haiku' }) });
