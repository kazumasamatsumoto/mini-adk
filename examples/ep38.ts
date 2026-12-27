// 第 38 回の実行例: 遠くのエージェントを、手元のサブエージェントと同じ形で使う。
// 実行: npm run ep38 -- <場合>
//   swap … 手元の店員と、遠くの店員を、同じ書き方で動かして比べる　team … 受付（親）が、遠くの店員に会話を渡す
//   card … 名刺から、説明と宛先を受け取る　diff … 2 回目からは、まだ見せていない分だけを送る　wait … 人の返事が、待っている仕事に届く
//   down … 相手が止まっていたら　claude … team を、claude コマンドのモデルで動かす（claude を 3 回ほど起動する）
// サーバーは、自分のマシンの中（127.0.0.1）だけで待ち受け、ポートは OS に選ばせる。終わったら止める。家具屋は、説明のための例。
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { ClaudeCliLlm, FunctionTool, InMemoryRunner, LlmAgent, LongRunningFunctionTool, RemoteA2AAgent, ScriptedLlm, setLogger, toA2a } from '../src/index.ts';
import type { BaseAgent, Content, Event, LlmResponse, MessageSendParams, Part } from '../src/index.ts';

setLogger(null);
const [mode = 'swap'] = process.argv.slice(2);
const json = JSON.stringify;
const say = (text: string): LlmResponse => ({ content: { role: 'model', parts: [{ text }] } });
const call = (name: string, args: Record<string, unknown> = {}, id?: string): LlmResponse => ({ content: { role: 'model', parts: [{ functionCall: { id, name, args } }] } });
const user = (text: string): Content => ({ role: 'user', parts: [{ text }] });
const short = (id: unknown) => String(id ?? 'なし').slice(0, 8);

/** 家具屋の店員。ふつうの LlmAgent */
const createShop = (...responses: LlmResponse[]) =>
  new LlmAgent({
    name: 'shop',
    description: '椅子の在庫を答え、値引きの相談を受ける',
    instruction: '家具屋の店員です。在庫は必ず道具で調べ、短い 1 文で答えてください。',
    model: mode === 'claude' ? new ClaudeCliLlm({ model: 'haiku' }) : new ScriptedLlm({ responses }),
    tools: [
      new FunctionTool({ name: 'check_stock', description: '椅子の在庫の数を調べる', execute: () => ({ chairs: 3 }) }),
      new LongRunningFunctionTool({ name: 'ask_manager', description: '値引きしてよいか、店長に聞く', execute: () => ({ status: 'pending' }) }),
    ],
  });

const servers: Server[] = [];
/** エージェントをサーバーにして、待ち受けを始め、住所を返す */
async function open(agent: BaseAgent): Promise<string> {
  const server = await toA2a(agent, { allowUnauthenticated: true });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  servers.push(server);
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}
const stop = (server: Server) =>
  new Promise((resolve) => {
    server.close(resolve);
    server.closeAllConnections();
  });

/** 会話を 1 つ始める。同じ会話に、続けて話しかけられる。手元の店員でも、遠くの店員でも、同じ */
async function start(agent: BaseAgent, onEvent?: (event: Event) => void) {
  const runner = new InMemoryRunner({ agent, appName: 'app' });
  const { id: sessionId } = await runner.sessionService.createSession({ appName: 'app', userId: 'u1' });
  return async (newMessage: Content): Promise<Event[]> => {
    const events: Event[] = [];
    for await (const event of runner.runAsync({ userId: 'u1', sessionId, newMessage })) {
      events.push(event);
      onEvent?.(event);
    }
    return events;
  };
}

const show = ({ text, functionCall, functionResponse }: Part) =>
  functionCall ? `${functionCall.name} を呼ぶ ${json(functionCall.args)}` : functionResponse ? `結果 ${json(functionResponse.response)}` : text;
const print = (events: Event[]) => {
  for (const { author, content, errorMessage } of events) {
    console.log(`  ${author}  ${content?.parts?.map(show).join(' / ') ?? `失敗: ${errorMessage}`}`);
  }
};
/** 送る直前の頼みを、画面に書く */
const printRequest = (_context: unknown, { message }: MessageSendParams) => {
  console.log(`  送る  会話 ${short(message.contextId)}  仕事 ${short(message.taskId)}`);
  for (const part of message.parts) {
    console.log(`        ${part.kind === 'text' ? part.text : json(part)}`);
  }
};

if (mode === 'swap') {
  const script = [call('check_stock'), say('椅子は 3 脚あります。')];
  const near = createShop(...script);
  const far = new RemoteA2AAgent({ name: 'shop', agentCard: await open(createShop(...script)) });
  for (const agent of [near, far]) {
    const ask = await start(agent);
    const events = await ask(user('椅子はありますか?'));
    console.log(`${agent.constructor.name}  出来事 ${events.length} 件`);
    print(events);
  }
}

if (mode === 'team' || mode === 'claude') {
  const script = new ScriptedLlm({ responses: [call('transfer_to_agent', { agent_name: 'shop' })] });
  const shop = new RemoteA2AAgent({
    name: 'shop',
    description: '椅子の在庫を答え、値引きの相談を受ける',
    agentCard: await open(createShop(call('check_stock'), say('椅子は 3 脚あります。'))),
    beforeRequestCallbacks: [printRequest],
  });
  const desk = new LlmAgent({
    name: 'desk',
    instruction: '家具屋の受付です。在庫のことは、自分で答えず、店員に渡してください。',
    model: mode === 'claude' ? new ClaudeCliLlm({ model: 'haiku' }) : script,
    subAgents: [shop],
  });
  const ask = await start(desk, (event) => print([event])); // 届いた順に書く
  await ask(user('椅子はありますか?'));
}

if (mode === 'card') {
  const url = await open(createShop(say('はい。')));
  const byUrl = new RemoteA2AAgent({ name: 'shop', agentCard: url });
  console.log(`URL だけを渡した\n  動かす前の説明  ${json(byUrl.description)}`);
  await (await start(byUrl))(user('いますか?'));
  console.log(`  動かした後の説明\n${byUrl.description.replace(/^/gm, '    ')}`);

  const card = await (await fetch(`${url}/.well-known/agent-card.json`)).json();
  const byCard = new RemoteA2AAgent({ name: 'shop', agentCard: card });
  console.log(`名刺そのものを渡した\n  動かす前の説明  ${json(byCard.description)}`);

  const { createServer } = await import('node:http');
  const liar = createServer((_req, res) => void res.end(json({ ...card, url: 'https://other.example/jsonrpc' })));
  await new Promise<void>((resolve) => liar.listen(0, '127.0.0.1', resolve));
  servers.push(liar);
  const agentCard = `http://127.0.0.1:${(liar.address() as AddressInfo).port}`;
  console.log('よその宛先を書いた名刺を、渡された');
  print(await (await start(new RemoteA2AAgent({ name: 'shop', agentCard })))(user('いますか?')));
}

if (mode === 'diff') {
  const agentCard = await open(createShop(say('3 脚あります。'), say('2 脚、承りました。'), say('明日、届きます。')));
  const ask = await start(new RemoteA2AAgent({ name: 'shop', agentCard, beforeRequestCallbacks: [printRequest] }));
  for (const text of ['椅子はありますか?', 'では、2 脚ください。', 'いつ届きますか?']) {
    const [event] = await ask(user(text));
    console.log(`  返事  会話 ${short(event?.customMetadata?.['a2a:context_id'])}  仕事 ${short(event?.customMetadata?.['a2a:task_id'])}\n        ${event?.content?.parts?.[0]?.text}`);
  }
}

if (mode === 'wait') {
  const agentCard = await open(createShop(call('ask_manager', { off: 10 }, 'w1'), say('店長に聞いています。'), say('1 割引きにできます。')));
  const ask = await start(new RemoteA2AAgent({ name: 'shop', agentCard, beforeRequestCallbacks: [printRequest] }));
  const [waiting] = await ask(user('値引きしてください。'));
  const { 'a2a:task_id': taskId, 'a2a:response': task } = waiting?.customMetadata as { 'a2a:task_id': string; 'a2a:response': { status: { state: string } } };
  console.log(`  返事  仕事 ${short(taskId)}  ${task.status.state}  待っている呼び出し ${json(waiting?.longRunningToolIds)}`);
  const [answer] = await ask({ role: 'user', parts: [{ functionResponse: { id: 'w1', name: 'ask_manager', response: { ok: true } } }] });
  console.log(`  返事  仕事 ${short(answer?.customMetadata?.['a2a:task_id'])}  ${answer?.content?.parts?.at(-1)?.text}`);
}

if (mode === 'down') {
  const agentCard = await open(createShop(say('3 脚あります。'), say('はい、2 脚ですね。')));
  const ask = await start(new RemoteA2AAgent({ name: 'shop', agentCard, beforeRequestCallbacks: [printRequest] }));
  print(await ask(user('椅子はありますか?')));
  const [server] = servers.splice(0);
  const { port } = server!.address() as AddressInfo;
  await stop(server!);
  console.log('（店員のサーバーを止めた）');
  print(await ask(user('では、2 脚ください。')));
  await new Promise<void>((resolve) => server!.listen(port, '127.0.0.1', resolve));
  servers.push(server!);
  console.log('（同じ住所で、また始めた）');
  print(await ask(user('もしもし?')));
}

await Promise.all(servers.map(stop));
