// 第 39 回の実行例、プロセス B: 家具屋の店員。1 つのエージェントを、A2A のサーバーにして待つだけ。
// ふつうは examples/ep39.ts（プロセス A）が起こす。待つのは、自分のマシンの中（127.0.0.1）だけ。標準入力が閉じたら、終わる。
import type { AddressInfo } from 'node:net';
import { parseArgs } from 'node:util';
import { ClaudeCliLlm, FunctionTool, LlmAgent, ScriptedLlm, setLogger, toA2a } from '../src/index.ts';
import type { LlmResponse } from '../src/index.ts';
import { NotedSessionService, createNote } from './ep39_parts.ts';

setLogger(null);
const { values } = parseArgs({
  options: {
    port: { type: 'string', default: '0' }, // 0 なら、OS が選ぶ
    'card-port': { type: 'string' }, // 名刺に書くポート。中継を通すときだけ
    say: { type: 'string', multiple: true }, // 台本を替える
    claude: { type: 'boolean', default: false },
  },
});
/** 控えは、1 行の JSON にして、標準出力へ。A が受け取って、並べる */
const note = (text: string) => console.log(JSON.stringify(createNote(text)));

const say = (text: string): LlmResponse => ({ content: { role: 'model', parts: [{ text }] } });
const callStock: LlmResponse = { content: { role: 'model', parts: [{ functionCall: { name: 'check_stock', args: {} } }] } };
const script = values.say?.map(say) ?? [callStock, say('椅子は 3 脚あります。'), say('2 脚、承りました。')];

const shop = new LlmAgent({
  name: 'shop',
  description: '椅子の在庫を答え、注文を受ける',
  instruction: '家具屋の店員です。在庫は道具で 1 回だけ調べ、その結果を、短い 1 文で答えてください。',
  model: values.claude ? new ClaudeCliLlm({ model: 'haiku' }) : new ScriptedLlm({ responses: script }),
  tools: [new FunctionTool({ name: 'check_stock', description: '椅子の在庫の数を調べる', execute: () => ({ chairs: 3 }) })],
});

const server = await toA2a(shop, {
  allowUnauthenticated: true,
  port: values['card-port'] ? Number(values['card-port']) : undefined,
  sessionService: new NotedSessionService(note),
});
server.prependListener('request', ({ method, url }) => note(`${method} ${url} が届く`));
server.listen(Number(values.port), '127.0.0.1', () => {
  console.log(`店を開けた http://127.0.0.1:${(server.address() as AddressInfo).port}`);
});

process.stdin.resume().on('end', () => {
  server.close();
  server.closeAllConnections();
});
