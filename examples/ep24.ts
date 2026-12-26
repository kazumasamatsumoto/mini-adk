// 第 24 回の実行例: 失敗した道具を、理由と助言を付けてモデルにやり直させる ReflectAndRetryToolPlugin。
// 実行: npm run ep24 -- <場合>
//   plain … プラグインなし。道具の結果は { error } だけ
//   retry … プラグインを付ける。結果が、やり直しの手紙に替わる
//   letter … その手紙の全文
//   limit throw / limit soft … ずっと失敗し続けるとき。上限（2 回）を超えたら、投げる / 「もう使うな」と返す
//   reset … 失敗 → 成功 → 失敗。成功で数が 0 に戻る
//   forget … 自分の手紙を見分けないと、どうなるか。数が 1 から増えず、止まらない
//   parallel … 同じ返事の中で 2 つ失敗したとき
//   scope run / scope global … 質問を 2 回したとき。数を、実行ごとに分ける / またいで足す
//   quiet off / quiet on … 投げずに失敗を返す道具。extractErrorFromResult を書く前と後
//   hint … 助言を、自分の文に替える（reflectionGuidance）
//   claude off / claude on / claude hint … plain・retry・hint と同じ質問を、手元の claude コマンドのモデルで動かす（claude を 2〜4 回起動する）
// claude のほかのモデルは、台本どおりに答える偽物（ScriptedLlm）。
import { z } from 'zod';
import { ClaudeCliLlm, FunctionTool, InMemoryRunner, LlmAgent, REFLECT_AND_RETRY_RESPONSE_TYPE, ReflectAndRetryToolPlugin, ScriptedLlm, TrackingScope, getFunctionCalls, getFunctionResponses } from '../src/index.ts';
import type { BaseLlm, BasePlugin, BaseTool, Content, Context, LlmResponse } from '../src/index.ts';

const [mode = 'retry', option] = process.argv.slice(2);
const user = (text: string): Content => ({ role: 'user', parts: [{ text }] });
const say = (text: string): LlmResponse => ({ content: { role: 'model', parts: [{ text }] } });
/** 品物ごとに find_stock を頼む、モデルの返事 */
const find = (...items: string[]): LlmResponse => ({
  content: { role: 'model', parts: items.map((item) => ({ functionCall: { name: 'find_stock', args: { item } } })) },
});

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

/** 道具の結果を書く。やり直しの手紙なら、回数・助言の長さ・理由だけを抜き出す（全文は letter で見る） */
function showResponse(response: Record<string, unknown>) {
  if (response['response_type'] !== REFLECT_AND_RETRY_RESPONSE_TYPE) {
    console.log(`道具の結果 → ${JSON.stringify(response)}`);
    return;
  }
  const { retry_count, error_details, reflection_guidance } = response;
  console.log(`道具の結果 → 手紙 retry_count: ${retry_count}（助言 ${String(reflection_guidance).length} 文字）`);
  console.log(`    ${error_details}`);
}

/** プラグインを付けた店番に、質問を順にする。出来事が流れるたびに、1 行ずつ書く */
async function ask(plugins: BasePlugin[], llm: BaseLlm, { tool = findStock, questions = ['かさはある？'] } = {}) {
  const shop = new LlmAgent({ name: 'shop', model: llm, instruction: '店番。在庫は find_stock で調べ、結果を 1 文で答える。', tools: [tool] });
  const runner = new InMemoryRunner({ agent: shop, appName: 'shop_app', plugins });
  await runner.sessionService.createSession({ appName: 'shop_app', userId: 'u1', sessionId: 's1' });
  for (const question of questions) {
    console.log(`質問: ${question}`);
    for await (const event of runner.runAsync({ userId: 'u1', sessionId: 's1', newMessage: user(question), runConfig: { maxLlmCalls: 6 } })) {
      for (const { name, args } of getFunctionCalls(event)) console.log(`モデル → ${name}(${JSON.stringify(args)})`);
      for (const { response } of getFunctionResponses(event)) showResponse(response!);
      const text = event.content?.parts?.[0]?.text;
      if (text) console.log(`答え: ${text}`);
      if (event.errorCode) console.log(`エラーの出来事: ${event.errorCode} ${event.errorMessage}`);
    }
  }
}

const scripted = (...responses: LlmResponse[]) => new ScriptedLlm({ responses });

if (mode === 'plain') await ask([], scripted(find('かさ'), say('すみません、在庫が分かりませんでした。')));

if (mode === 'retry') {
  await ask([new ReflectAndRetryToolPlugin()], scripted(find('かさ'), find('傘'), say('傘は 3 本あります。')));
}

if (mode === 'letter') {
  const llm = scripted(find('かさ'), say('（ここまで）'));
  const log = console.log;
  console.log = () => {};
  await ask([new ReflectAndRetryToolPlugin()], llm);
  console.log = log;
  // 2 回目の依頼の、最後の発言。モデルが読むものを、そのまま出す
  const { response } = llm.requests[1]!.contents.at(-1)!.parts![0]!.functionResponse!;
  for (const [key, value] of Object.entries(response!)) console.log(`${key}: ${value}`);
}

if (mode === 'limit') {
  const plugin = new ReflectAndRetryToolPlugin({ maxRetries: 2, throwExceptionIfRetryExceeded: option !== 'soft' });
  await ask([plugin], scripted(find('かさ'), find('カサ'), find('雨がさ'), say('台帳では見つかりませんでした。')));
}

if (mode === 'reset') {
  await ask([new ReflectAndRetryToolPlugin()], scripted(find('かさ'), find('カサ'), find('傘'), find('ながぐつ'), say('傘は 3 本あります。')));
}

/** 自分の返した手紙を見分けずに、後の口に来たものを、全部成功と数える */
class ForgetfulPlugin extends ReflectAndRetryToolPlugin {
  override async afterToolCallback({ tool, toolContext }: {
    tool: BaseTool; toolArgs: Record<string, unknown>; toolContext: Context; result?: Record<string, unknown> | null;
  }) {
    await this.resetFailuresForTool(toolContext, tool.name);
    return undefined;
  }
}

if (mode === 'forget') {
  await ask([new ForgetfulPlugin({ maxRetries: 2 })], scripted(...Array.from({ length: 6 }, () => find('かさ'))));
}

if (mode === 'parallel') {
  await ask([new ReflectAndRetryToolPlugin()], scripted(find('かさ', 'ながぐつ'), find('傘', '長靴'), say('傘は 3 本、長靴は 5 足あります。')));
}

if (mode === 'scope') {
  const plugin = new ReflectAndRetryToolPlugin({ trackingScope: option === 'global' ? TrackingScope.GLOBAL : TrackingScope.INVOCATION });
  const giveUp = say('見つかりませんでした。');
  await ask([plugin], scripted(find('かさ'), giveUp, find('ながぐつ'), giveUp), { questions: ['かさはある？', 'ながぐつはある？'] });
}

/** 結果の status が ERROR なら、失敗と見なす */
class StatusPlugin extends ReflectAndRetryToolPlugin {
  override async extractErrorFromResult({ result }: {
    tool: BaseTool; toolArgs: Record<string, unknown>; toolContext: Context; result: unknown;
  }) {
    const { status, reason } = result as { status?: string; reason?: string };
    return status === 'ERROR' ? reason : undefined;
  }
}

if (mode === 'quiet') {
  const plugin = option === 'on' ? new StatusPlugin() : new ReflectAndRetryToolPlugin();
  await ask([plugin], scripted(find('かさ'), find('傘'), say('傘は 3 本あります。')), { tool: findStockQuiet });
}

/** 助言を、この店の事情に合わせた文に替えたプラグイン。もとの文は使わない */
const hintPlugin = () => new ReflectAndRetryToolPlugin({
  reflectionGuidance: ({ toolName, errorDetails, retryCount, maxRetries }) =>
    `${errorDetails}\n台帳の品物は、漢字で載っている。書き方を変えて、functionCalls で、もう一度 ${toolName} を頼むこと（${retryCount} / ${maxRetries} 回目）。`,
});

if (mode === 'hint') {
  await ask([hintPlugin()], scripted(find('かさ'), find('傘'), say('傘は 3 本あります。')));
}

if (mode === 'claude') {
  const plugins = option === 'off' ? [] : [option === 'hint' ? hintPlugin() : new ReflectAndRetryToolPlugin()];
  await ask(plugins, new ClaudeCliLlm({ model: 'haiku' }));
}
