// 第 39 回の実行例、プロセス A: 頼む側。店員のプロセス B（ep39_shop.ts）を起こして、A2A で 1 往復する。
// 実行: npm run ep39 -- <場合>
//   ask … 1 往復する　trace … 2 つのプロセスで起きたことを、時刻の順に並べる　wire … 線を流れた文字を、全部見せる
//   talk … 続けて話し、2 つの会話を比べる　restart … B を止めて、起こし直す　team … 受付（親）が、遠くの店員に渡す
//   claude … team を、両方とも claude コマンドのモデルで動かす（claude を 3 回ほど起動する）
// B は、自分のマシンの中（127.0.0.1）だけで待ち、A が終わるときに止める。家具屋は、説明のための例。
import { ClaudeCliLlm, LlmAgent, RemoteA2AAgent, Runner, ScriptedLlm, setLogger } from '../src/index.ts';
import type { BaseAgent, Event } from '../src/index.ts';
import { NotedSessionService, createNote, short, showEvent, startShop, startTap } from './ep39_parts.ts';
import type { Note } from './ep39_parts.ts';

setLogger(null);
const [mode = 'ask'] = process.argv.slice(2);
const notes: Note[] = [];
const note = (text: string) => void notes.push(createNote(text));
const onNote = (fromShop: Note) => void notes.push(fromShop);

/** A の中に、Runner と会話を 1 つ用意する */
async function start(agent: BaseAgent) {
  const sessionService = new NotedSessionService(note);
  const runner = new Runner({ agent, appName: 'home', sessionService });
  const { id: sessionId } = await sessionService.createSession({ appName: 'home', userId: 'u1' });
  return async (text: string): Promise<Event[]> => {
    const events: Event[] = [];
    for await (const event of runner.runAsync({ userId: 'u1', sessionId, newMessage: { role: 'user', parts: [{ text }] } })) {
      events.push(event);
    }
    return events;
  };
}
/** 遠くの店員。住所だけを渡す */
const createRemote = (agentCard: string) =>
  new RemoteA2AAgent({
    name: 'shop',
    description: '椅子の在庫を答え、注文を受ける',
    agentCard,
    beforeRequestCallbacks: [(_context, { message }) => note(`頼みを送る  会話 ${short(message.contextId)}`)],
    afterRequestCallbacks: [(_context, answer) => note(`返事を受け取る  ${answer.kind}  会話 ${short(answer.contextId)}`)],
  });

/** 短ければ 1 行に、長ければ改行して並べる。文字は、改行と字下げのほかは変えない */
function pretty(value: unknown, indent = ''): string {
  const flat = JSON.stringify(value);
  if (typeof value !== 'object' || value === null || flat.length + indent.length <= 100) return flat;
  const inner = `${indent} `;
  const rows = Array.isArray(value)
    ? value.map((item) => inner + pretty(item, inner))
    : Object.entries(value).map(([key, item]) => `${inner}${JSON.stringify(key)}: ${pretty(item, inner)}`);
  const [open, close] = Array.isArray(value) ? '[]' : '{}';
  return `${open}\n${rows.join(',\n')}\n${indent}${close}`;
}
const nameOf = (pid: number) => (pid === process.pid ? 'A' : 'B');

if (mode === 'ask') {
  const shop = await startShop([], onNote);
  console.log(`A  プロセス ${process.pid}\nB  プロセス ${shop.pid}  ${shop.url}`);
  const ask = await start(createRemote(shop.url));
  for (const event of await ask('椅子はありますか?')) console.log(showEvent(event));
  await shop.stop();
}

if (mode === 'trace') {
  const shop = await startShop([], onNote);
  const ask = await start(createRemote(shop.url));
  note('runner.runAsync を呼ぶ');
  await ask('椅子はありますか?');
  note('出来事が返ってきた');
  await shop.stop();
  notes.sort((a, b) => a.at - b.at); // 2 つのプロセスの控えを、時刻の順に混ぜる
  for (const { at, pid, text } of notes) {
    console.log(`${(at - notes[0]!.at).toFixed(1).padStart(6)} ms  ${pid === process.pid ? 'A' : '                 B'}  ${text}`);
  }
}

if (mode === 'wire') {
  const tap = await startTap();
  const shop = await startShop(['--card-port', String(tap.port)], onNote);
  tap.connectTo(shop.url);
  const ask = await start(createRemote(`http://127.0.0.1:${tap.port}`));
  await ask('椅子はありますか?');
  console.log('（本文は、見やすいように改行を入れた。区切って届いた本文は、つないだ。ほかは、流れたまま）');
  for (const { from, head, body } of tap.messages()) {
    console.log(`==== ${from} が書いた文字（本文 ${Buffer.byteLength(body)} バイト）\n${head.join('\n')}\n`);
    if (body) console.log(`${pretty(JSON.parse(body))}\n`);
  }
  await shop.stop();
  await tap.stop();
}

if (mode === 'talk' || mode === 'restart') {
  let shop = await startShop(mode === 'restart' ? ['--say', '椅子は 3 脚あります。'] : [], onNote);
  const { port } = new URL(shop.url);
  const ask = await start(createRemote(shop.url));
  await ask('椅子はありますか?');
  if (mode === 'restart') {
    await shop.stop();
    console.log(`B を止めた（プロセス ${shop.pid}）`);
    shop = await startShop(['--port', port, '--say', '何を 2 脚ですか?'], onNote);
    console.log(`B を、同じ住所で起こし直した（プロセス ${shop.pid}）`);
  }
  await ask('では、2 脚ください。');
  await shop.stop();
  for (const pid of new Set(notes.map((n) => n.pid))) {
    console.log(`${nameOf(pid)}（プロセス ${pid}）の会話`);
    for (const { text } of notes.filter((n) => n.pid === pid && /^(会話を作る|しまう)/.test(n.text))) console.log(`  ${text}`);
  }
}

if (mode === 'team' || mode === 'claude') {
  const claude = mode === 'claude';
  const shop = await startShop(claude ? ['--claude'] : [], onNote);
  const transfer = { functionCall: { name: 'transfer_to_agent', args: { agent_name: 'shop' } } };
  const desk = new LlmAgent({
    name: 'desk',
    instruction: '家具屋の受付です。在庫のことは、自分で答えず、店員に渡してください。',
    model: claude ? new ClaudeCliLlm({ model: 'haiku' }) : new ScriptedLlm({ responses: [{ content: { role: 'model', parts: [transfer] } }] }),
    subAgents: [createRemote(shop.url)],
  });
  const ask = await start(desk);
  await ask('椅子はありますか?');
  await shop.stop();
  notes.sort((a, b) => a.at - b.at);
  for (const { pid, text } of notes) console.log(`${nameOf(pid)} ${pid}  ${text}`);
}
