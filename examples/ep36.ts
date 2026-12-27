// 第 36 回の実行例: 家具屋のエージェントを、HTTP で頼みを受けるサーバーにする。
// 実行: npm run ep36 -- <場合>
//   card … 名刺を取りに行く　once … 1 回頼む　trace … 1 回の頼みが通る道　talk … 会話の番号を付けて、続きを話す
//   broken … 失敗の返り方　closed … 認証なしだと書かなかったら　claude … 同じサーバーの後ろを、claude コマンドのモデルにする（claude を 3〜4 回起動する）
// サーバーは、自分のマシンの中（127.0.0.1）だけで待ち受け、ポートは OS に選ばせる。終わったら止める。
// 第 37 回から、道具の呼び出しと結果も、答えと一緒に返る（文章でないものは、(data) と書く）。
// 頼む側は、fetch で封筒を 1 つ送るだけ（頼む側を部品にするのは第 38 回）。家具屋は、説明のための例。
import type { AddressInfo } from 'node:net';
import {
  A2AAgentExecutor,
  AGENT_CARD_PATH,
  BasePlugin,
  ClaudeCliLlm,
  FunctionTool,
  InMemoryRunner,
  InMemorySessionService,
  LlmAgent,
  ScriptedLlm,
  setLogger,
  toA2a,
} from '../src/index.ts';
import type { BaseLlm, Content, Event, LlmResponse, Task, TaskEvent } from '../src/index.ts';

const [mode = 'once'] = process.argv.slice(2);
if (mode !== 'closed') setLogger(null);

const say = (text: string): LlmResponse => ({ content: { role: 'model', parts: [{ text }] } });
const call = (name: string): LlmResponse => ({ content: { role: 'model', parts: [{ functionCall: { name, args: {} } }] } });
const stock = new FunctionTool({ name: 'check_stock', description: '椅子の在庫の数を調べる', execute: () => ({ chairs: 3 }) });

const scripted = new ScriptedLlm({
  responses: mode === 'broken' ? [] : [call('check_stock'), say('椅子は 3 脚あります。'), say('2 脚、承りました。'), say('何を 2 脚ですか?')],
});
const model: BaseLlm = mode === 'claude' ? new ClaudeCliLlm() : scripted;

const shop = new LlmAgent({
  name: 'shop',
  description: '椅子の在庫を答え、注文を受ける',
  instruction: '家具屋の店員です。在庫は必ず道具で調べ、短い 1 文で答えてください。',
  model,
  tools: [stock],
});

/** 封筒を 1 つ、POST で送る */
async function post(body: string, headers = { 'Content-Type': 'application/json' }) {
  const response = await fetch(`${url}/jsonrpc`, { method: 'POST', headers, body });
  return { status: response.status, body: await response.json() };
}

/** 頼みを 1 つ送り、返ってきた仕事を受け取る */
async function send(text: string, contextId?: string): Promise<Task> {
  const message = { kind: 'message', role: 'user', messageId: crypto.randomUUID(), contextId, parts: [{ kind: 'text', text }] };
  const envelope = { jsonrpc: '2.0', id: 1, method: 'message/send', params: { message } };
  return (await post(JSON.stringify(envelope))).body.result;
}

const answer = ({ artifacts, status }: Task) => `[${status.state}] ${artifacts?.flatMap(({ parts }) => parts.map((part) => (part.kind === 'text' ? part.text : `(${part.kind})`))).join(' / ')}`;
const short = (id: string) => id.slice(0, 8);

if (mode === 'closed') {
  await toA2a(shop).catch((e: Error) => console.log(`${e.name}: ${e.message}`));
  process.exit();
}

// HTTP を外して、動かす係だけを呼ぶ。届いた頼みが Runner に入り、出来事が知らせに変わる所を、順に書く
if (mode === 'trace') {
  class Watch extends BasePlugin {
    override async onUserMessageCallback({ userMessage }: { userMessage: Content }) {
      console.log(`Runner に届いた質問: ${JSON.stringify(userMessage)}`);
      return undefined;
    }
    override async onEventCallback({ event }: { event: Event }) {
      const part = event.content?.parts?.[0];
      console.log(`  出来事  ${part?.text ?? (part?.functionCall ? 'check_stock を呼ぶ' : '道具の結果')}`);
      return undefined;
    }
  }
  const publish = (event: TaskEvent) =>
    console.log(`      → 知らせ  ${event.kind}  ${'status' in event ? event.status.state : JSON.stringify(event.artifact.parts)}`);
  const executor = new A2AAgentExecutor({ runner: new InMemoryRunner({ agent: shop, plugins: [new Watch('watch')] }) });
  const userMessage = { role: 'user' as const, messageId: 'm1', parts: [{ kind: 'text' as const, text: '椅子はありますか?' }] };
  await executor.execute({ userMessage, taskId: 't1', contextId: 'c1' }, { publish });
  process.exit();
}

const sessionService = new InMemorySessionService();
const server = await toA2a(shop, { allowUnauthenticated: true, sessionService });
await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

if (mode === 'card') {
  const response = await fetch(`${url}/${AGENT_CARD_PATH}`);
  const card = await response.json();
  console.log(`GET ${url}/${AGENT_CARD_PATH}\n→ HTTP ${response.status}`);
  console.log(`name:         ${card.name}（${card.description}）`);
  console.log(`url:          ${card.url}`);
  console.log(`capabilities: ${JSON.stringify(card.capabilities)}`);
}

if (mode === 'once') {
  const message = { kind: 'message', role: 'user', messageId: 'm1', parts: [{ kind: 'text', text: '椅子はありますか?' }] };
  const envelope = { jsonrpc: '2.0', id: 1, method: 'message/send', params: { message } };
  console.log(`POST ${url}/jsonrpc\n${JSON.stringify(envelope, null, 1)}`);
  const { status, body } = await post(JSON.stringify(envelope));
  delete body.result.history; // 送った頼みの写し。長いので、画面では省く
  console.log(`→ HTTP ${status}（history は省いた）\n${JSON.stringify(body, null, 1)}`);
}

if (mode === 'talk' || mode === 'claude') {
  const first = await send('椅子はありますか?');
  console.log(`1 回目 会話 ${short(first.contextId)} 仕事 ${short(first.id)}  ${answer(first)}`);
  const second = await send('では、2 脚ください。', first.contextId);
  console.log(`2 回目 会話 ${short(second.contextId)} 仕事 ${short(second.id)}  ${answer(second)}`);
  if (mode === 'talk') {
    const third = await send('では、2 脚ください。'); // 会話の番号を付けない
    console.log(`3 回目 会話 ${short(third.contextId)} 仕事 ${short(third.id)}  ${answer(third)}`);
  }
  const key = { appName: 'shop', userId: `A2A_USER_${first.contextId}`, sessionId: first.contextId };
  const session = await sessionService.getSession(key);
  console.log(`\n会話 ${short(first.contextId)} に、しまわれている出来事`);
  for (const { author, content } of session?.events ?? []) {
    const part = content?.parts?.[0];
    console.log(`  ${author}: ${part?.text ?? (part?.functionCall ? `(${part.functionCall.name} を呼ぶ)` : '(道具の結果)')}`);
  }
}

if (mode === 'broken') {
  const envelope = (method: string) => JSON.stringify({ jsonrpc: '2.0', id: 1, method, params: {} });
  const show = ({ status, body }: { status: number; body: unknown }) => console.log(`  HTTP ${status}  ${JSON.stringify(body)}`);
  console.log('封筒が、JSON になっていない');
  show(await post('{'));
  console.log('知らない用件');
  show(await post(envelope('tasks/foo')));
  console.log('頼みの中身が無い');
  show(await post(envelope('message/send')));
  console.log('ページのフォームから送った');
  show(await post(envelope('message/send'), { 'Content-Type': 'application/x-www-form-urlencoded' }));
  console.log('エージェントの中で、モデルが失敗した');
  const { status } = await send('椅子はありますか?');
  console.log(`  仕事の様子 ${status.state}  理由 ${JSON.stringify(status.message?.parts)}`);
}

await new Promise((resolve) => {
  server.close(resolve);
  server.closeAllConnections();
});
