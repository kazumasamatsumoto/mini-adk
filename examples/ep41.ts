// 第 41 回の実行例: 続編のまとめ。src には何も足さず、第 21〜39 回の部品を、1 つの実行に全部つなぐ。
// 実行: npm run ep41 -- <場合>
//   all … 質問 1 つと、人の返事 2 つで、最後まで動かす（モデルは台本）　no … 課長が断る
//   agents … ワークフローの代わりに、SequentialAgent を根にする。根は 1 つしか渡せないので、この形は分けて動かす
//   agents off … agents から、ResumabilityConfig を外す。返事を待たずに、2 人目の店まで進んでしまう
//   claude … all と同じことを、係も店も claude コマンドのモデルで動かす（claude を 8 回ほど起動する）
// 遠くの店は、もう 1 つのプロセス（ep39_shop.ts）。127.0.0.1 だけで待ち、終わるときに止める。
// 課長と経理の返事は、どれも、ここに書いてある台本。本当に人を待つことはしない。注文は、どこにも送っていない。
import { z } from 'zod';
import {
  AgentTool,
  BasePlugin,
  ClaudeCliLlm,
  DEFAULT_ROUTE,
  FunctionTool,
  GlobalInstructionPlugin,
  InMemoryRunner,
  JoinNode,
  LlmAgent,
  LoggingPlugin,
  LongRunningFunctionTool,
  ReflectAndRetryToolPlugin,
  RemoteA2AAgent,
  RequestInput,
  ScriptedLlm,
  SequentialAgent,
  Workflow,
  createEvent,
  createResumabilityConfig,
  getFunctionCalls,
  node,
  setLogger,
} from '../src/index.ts';
import type { BaseLlm, Content, Event, FunctionCall, LlmResponse, NodeContext, RunnableRoot } from '../src/index.ts';
import { createNote, startShop } from './ep39_parts.ts';
import type { Note } from './ep39_parts.ts';

const [mode = 'all', option] = process.argv.slice(2);
/** 係の列の、続きの控え。ワークフローは、出来事から組み立て直すので、これが無くても続きから動く */
const isResumable = option !== 'off';

/* ---------- 控え。A と B のものを、時刻の順に並べて、最後に書く ---------- */

const notes: Note[] = [];
const note = (text: string) => void notes.push(createNote(text));
const say = (text: string): LlmResponse => ({ content: { role: 'model', parts: [{ text }] } });
const call = (name: string, args: Record<string, unknown>): LlmResponse => ({
  content: { role: 'model', parts: [{ functionCall: { name, args } }] },
});
const model = (...responses: LlmResponse[]): BaseLlm =>
  mode === 'claude' ? new ClaudeCliLlm({ model: 'haiku' }) : new ScriptedLlm({ responses });

/** 通った所を書くプラグイン。Runner に 1 回渡すだけで、どの係の動きも見える */
class PathPlugin extends BasePlugin {
  modelCalls = 0;
  instructed = 0;
  letters = 0;
  override async beforeAgentCallback({ callbackContext }: Parameters<BasePlugin['beforeAgentCallback']>[0]) {
    note(`A  [${callbackContext.agentName}] 係が動く`);
    return undefined;
  }
  override async beforeModelCallback({ callbackContext, llmRequest }: Parameters<BasePlugin['beforeModelCallback']>[0]) {
    this.modelCalls++;
    if (llmRequest.config?.systemInstruction?.includes('佐藤')) this.instructed++;
    note(`A  [${callbackContext.agentName}] モデルを呼ぶ`);
    return undefined;
  }
  override async beforeToolCallback({ tool, toolArgs, toolContext }: Parameters<BasePlugin['beforeToolCallback']>[0]) {
    note(`A  [${toolContext.agentName}] 道具 ${tool.name} ${JSON.stringify(toolArgs)}`);
    return undefined;
  }
  override async afterToolCallback({ toolContext, result }: Parameters<BasePlugin['afterToolCallback']>[0]) {
    const isLetter = result['response_type'] === 'ERROR_HANDLED_BY_REFLECT_AND_RETRY_PLUGIN';
    if (isLetter) this.letters++;
    const text = isLetter ? `道具の失敗が、やり直しの手紙になった（${result['retry_count']} 回目）` : `結果 ${JSON.stringify(result)}`;
    note(`A  [${toolContext.agentName}] ${text}`);
    return undefined;
  }
}

/* ---------- 遠くの店（プロセス B）を起こす ---------- */

const shopArgs = mode === 'claude' ? ['--claude'] : mode === 'agents' ? ['--say', '椅子 2 脚、承りました。'] : [];
const shop = await startShop(shopArgs, (n) => notes.push({ ...n, text: `B  ${n.text}` }));
const farShop = new RemoteA2AAgent({ name: 'far_shop', description: '遠くの家具屋。椅子の在庫を答え、注文を受ける', agentCard: shop.url });

/* ---------- 係と、道具 ---------- */

/** 店に聞く係。遠くの店を、道具の形で持つ */
const stock = new LlmAgent({
  name: 'stock',
  instruction: '在庫の係です。自分では答えず、functionCalls で far_shop に 1 回だけ聞き、その答えを短い 1 文で伝えてください。',
  model: model(call('far_shop', { request: '椅子はありますか?' }), say('椅子は 3 脚あります。')),
  tools: [new AgentTool({ agent: farShop })],
});

const checkBudget = new FunctionTool({
  name: 'check_budget',
  description: '部署の予算の残りを調べる',
  parameters: z.object({ section: z.string().describe('部署の名前') }),
  execute: ({ section }) => {
    if (section !== '総務部') throw new Error(`「${section}」という部署は無い。「総務部」のように、部まで書く`);
    return { yen: 50000 };
  },
});
/** 予算を調べる係。道具は、部署の名前を間違えると投げる */
const budget = new LlmAgent({
  name: 'budget',
  instruction: '予算の係です。頼んだ人は総務の人です。道具で予算を調べ、短い 1 文で答えてください。',
  model: model(call('check_budget', { section: '総務' }), call('check_budget', { section: '総務部' }), say('50000 円あります。')),
  tools: [checkBudget],
});

/** 経理の机に積んだ申請。どこにも送らない */
const desk: string[] = [];
const requestPayment = new LongRunningFunctionTool({
  name: 'request_payment',
  description: '支払ってよいかを、経理に申請する',
  parameters: z.object({ item: z.string(), count: z.number() }),
  execute: ({ item, count }) => {
    desk.push(`${item} ${count} 脚`);
    return { status: '受付', ticket: `K-${desk.length}` };
  },
});
const payConfig = {
  instruction: '支払いの係です。道具で、経理に申請してください。',
  tools: [requestPayment],
};
/** 経理に申請する係。返事が来ても動き直さず、返事をそのまま次へ渡す（本物の LlmAgent は、省くと true） */
const pay = new LlmAgent({
  name: 'pay',
  ...payConfig,
  model: model(call('request_payment', { item: '椅子', count: 2 })),
  rerunOnResume: false,
});

/* ---------- 関数のノード ---------- */

const join = new JoinNode({ name: 'join' });

function ask(_ctx: NodeContext, found: { stock: string; budget: string }) {
  note(`A  [ask] 課長に聞く。在庫「${found.stock}」・予算「${found.budget}」`);
  return new RequestInput({ message: '椅子を 2 脚、買ってよいですか？', responseSchema: z.object({ approved: z.boolean() }) });
}
function decide(_ctx: NodeContext, reply: { approved: boolean }) {
  note(`A  [decide] 課長の返事 ${JSON.stringify(reply)}`);
  return createEvent({ output: { item: '椅子', count: 2 }, route: reply.approved ? 'yes' : 'no' });
}
let attempts = 0;
const order = node(
  (_ctx: NodeContext, reply: unknown) => {
    attempts++;
    if (attempts === 1) {
      note('A  [order] 1 回目 … 窓口が混んでいて失敗');
      throw new Error('窓口が混んでいる');
    }
    note(`A  [order] ${attempts} 回目 … 注文した（経理の返事 ${JSON.stringify(reply)}）`);
    return ['総務部', '経理部'];
  },
  { name: 'order', retryConfig: { maxAttempts: 3, initialDelay: 0.1, jitter: 0 } },
);
const notify = node(
  (_ctx: NodeContext, section: string) => {
    note(`A  [notify] ${section}に知らせる`);
    return `${section}に知らせた`;
  },
  { name: 'notify', parallelWorker: true },
);
const cancel = node(() => '見送った', { name: 'cancel' });

/* ---------- 全部を、1 つの Runner につなぐ ---------- */

const createPurchase = () =>
  new Workflow({
    name: 'purchase',
    edges: [
      ['START', [stock, budget], join, ask, decide],
      [decide, { yes: pay, [DEFAULT_ROUTE]: cancel }],
      [pay, order, notify],
    ],
  });
/** 同じ仕事を、係の列で。1 人目が経理の返事を待ち、2 人目は遠くの店 */
const createTeam = () =>
  new SequentialAgent({
    name: 'team',
    subAgents: [
      new LlmAgent({
        name: 'applicant',
        ...payConfig,
        model: new ScriptedLlm({ responses: [call('request_payment', { item: '椅子', count: 2 }), say('支払いの許可が出ました。2 脚ください。')] }),
      }),
      farShop,
    ],
  });
const root: RunnableRoot = mode === 'agents' ? createTeam() : createPurchase();

const path = new PathPlugin('path');
const runner = new InMemoryRunner({
  agent: root,
  appName: 'office',
  plugins: [
    new GlobalInstructionPlugin('頼んだ人は {customer} さん。'),
    new ReflectAndRetryToolPlugin({ maxRetries: 2 }),
    new LoggingPlugin(),
    path,
  ],
  resumabilityConfig: createResumabilityConfig({ isResumable }),
});

/** LoggingPlugin が書く行。画面には出さず、数だけ控える */
const logged: string[] = [];
const log = (message?: unknown) => void logged.push(String(message));
setLogger({ log: (_level, message) => log(message), debug: log, info: log, warn: log, error: log, setLogLevel: () => {} });

const key = { appName: 'office', userId: 'u1', sessionId: 's1' };
await runner.sessionService.createSession(key);
const turns: Event[][] = [];

/** 1 回動かす。答えを待っている呼び出しがあれば、それを返す */
async function send(newMessage: Content, stateDelta?: Record<string, unknown>): Promise<FunctionCall | undefined> {
  const events: Event[] = [];
  turns.push(events);
  for await (const event of runner.runAsync({ ...key, newMessage, stateDelta })) {
    events.push(event);
  }
  const waiting = events.flatMap((e) => getFunctionCalls(e).filter((c) => e.longRunningToolIds?.includes(c.id!))).at(-1);
  const output = events.findLast((e) => e.output !== undefined)?.output;
  note(waiting ? `■ 止まった。待っている頼み: ${waiting.name}` : `■ 終わった。出力 ${JSON.stringify(output) ?? 'なし'}`);
  return waiting;
}
function question(text: string): Content {
  note(`▶ 質問「${text}」を渡す`);
  return { role: 'user', parts: [{ text }] };
}
/** 台本の返事を、待っている呼び出しと同じ id の、関数の返事にする */
function answer(who: string, { id, name }: FunctionCall, response: Record<string, unknown>): Content {
  note(`▶ ${who}の返事 ${JSON.stringify(response)} を渡す`);
  return { role: 'user', parts: [{ functionResponse: { id, name, response } }] };
}

let waiting = await send(question('椅子を 2 脚買いたい'), { customer: '佐藤' });
if (waiting?.name === 'adk_request_input') {
  waiting = await send(answer('課長', waiting, { approved: mode !== 'no' }));
}
if (waiting?.name === 'request_payment') {
  await send(answer('経理', waiting, { result: '支払ってよい' }));
}
await shop.stop();

/* ---------- 書く ---------- */

notes.sort((a, b) => a.at - b.at);
for (const { text } of notes) console.log(text);

const { events } = (await runner.sessionService.getSession(key))!;
const inShop = notes.filter(({ text }) => text.startsWith('B  ')).map(({ text }) => text);
const headings = logged.filter((line) => /\p{Extended_Pictographic}/u.test(line)).length;
/** その番に、出来事を出したノード。控えで済ませたノードは、何も出さない */
const nodesOf = (turn: Event[]) => [...new Set(turn.flatMap((e) => e.nodeInfo?.path?.split('.')[1] ?? []))];

console.log('動いた記録から数えたもの');
console.log(`・実行 … runAsync ${turns.length} 回・実行の id ${new Set(events.map((e) => e.invocationId)).size} 種類`);
console.log(`・GlobalInstructionPlugin … A のモデルを呼んだ ${path.modelCalls} 回のうち、${path.instructed} 回に「佐藤」の指示が入っていた`);
console.log(`・ReflectAndRetryToolPlugin … やり直しの手紙 ${path.letters} 通`);
console.log(`・LoggingPlugin … 見出し ${headings} 個・行 ${logged.length} 本`);
if (mode === 'agents') {
  const states = events.flatMap((e) => (e.author === 'team' && e.actions.agentState ? [JSON.stringify(e.actions.agentState)] : []));
  console.log(`・ResumabilityConfig … isResumable: ${isResumable}。控えた番: ${states.join(' → ') || 'なし'}`);
} else {
  console.log(`・Workflow … 番ごとに動いたノード ${turns.map((turn) => nodesOf(turn).join('・')).join(' ／ ')}`);
  console.log(`・RetryConfig … 注文の挑戦 ${attempts} 回`);
}
console.log(`・LongRunningFunctionTool … 経理への申請 ${desk.length} 件`);
const count = (pattern: RegExp) => inShop.filter((text) => pattern.test(text)).length;
console.log(`・A2A … 店（プロセス B）に届いた頼み ${count(/POST/)} 件・名刺 ${count(/GET/)} 回。店の中にしまった出来事 ${count(/しまう/)} 件`);
console.log(`・Session … A にしまった出来事 ${events.length} 件`);
