import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { promisify } from 'node:util';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { LlmAgent, RemoteA2AAgent, Runner, ScriptedLlm, setLogger } from '../src/index.ts';
import type { AgentCard, BaseAgent, Content, Event, JSONRPCResponse, MessageSendParams, Task } from '../src/index.ts';
import { NotedSessionService, startShop, startTap } from '../examples/ep39_parts.ts';
import type { Note, Shop, Tap } from '../examples/ep39_parts.ts';

// 第 39 回「2 つのエージェントをつないで動かす」。このテストのプロセスが頼む側（A）、起こしたもう 1 つのプロセスが受ける側（B）。
// 本物のテスト adk-js/tests/integration/a2a/basic/a2a_agent_test.ts も、サーバーを別のプロセスで起こしてから、RemoteA2AAgent で話しかける。
// src/ に新しい部品は無い。第 35〜38 回の部品が、プロセスをまたいで、通しでつながることを確かめる。

const user = (text: string): Content => ({ role: 'user', parts: [{ text }] });
const textsOf = (events: Event[]) => events.flatMap(({ content }) => content?.parts?.flatMap(({ text }) => text ?? []) ?? []);
const isAlive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

let shops: Shop[];
let taps: Tap[];
let notes: Note[];
const open = async (args: string[] = []) => {
  const shop = await startShop(args, (note) => notes.push(note));
  shops.push(shop);
  return shop;
};
const tap = async () => {
  const opened = await startTap();
  taps.push(opened);
  return opened;
};
const start = async (agent: BaseAgent) => {
  const sessionService = new NotedSessionService(() => {});
  const runner = new Runner({ agent, appName: 'home', sessionService });
  const key = { appName: 'home', userId: 'u1', sessionId: 's1' };
  await sessionService.createSession(key);
  const ask = async (text: string) => {
    const events: Event[] = [];
    for await (const event of runner.runAsync({ userId: 'u1', sessionId: 's1', newMessage: user(text) })) events.push(event);
    return events;
  };
  return { ask, stored: async () => (await sessionService.getSession(key))!.events };
};
/** B が控えた言葉のうち、会話にしまったものだけ */
const storedInShop = () => notes.map(({ text }) => text).filter((text) => text.startsWith('しまう'));

beforeEach(() => {
  setLogger(null);
  shops = [];
  taps = [];
  notes = [];
});
afterEach(async () => {
  await Promise.all(shops.map((shop) => shop.stop()));
  await Promise.all(taps.map((opened) => opened.stop()));
});

describe('もう 1 つのプロセスを起こす', () => {
  test('別のプロセスで、自分のマシンの中だけで待ち受ける', async () => {
    const shop = await open();
    expect(shop.pid).not.toBe(process.pid);
    expect(isAlive(shop.pid)).toBe(true);
    expect(shop.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
  });

  test('止めると、プロセスも、サーバーも、なくなる', async () => {
    const shop = await open();
    await shop.stop();
    expect(isAlive(shop.pid)).toBe(false);
    await expect(fetch(shop.url)).rejects.toThrow();
  });

  test('2 回止めても、かまわない', async () => {
    const shop = await open();
    await shop.stop();
    await shop.stop();
    expect(isAlive(shop.pid)).toBe(false);
  });

  test('住所を言う前に終わったら、待ち続けずに、投げる', async () => {
    await expect(startShop(['--no-such-option'], () => {})).rejects.toThrow(/exited/);
  });

  test('起こした側が急にいなくなっても、残らない（標準入力が閉じたら終わる）', async () => {
    const script = `
      import { startShop } from './examples/ep39_parts.ts';
      const shop = await startShop([], () => {});
      console.log(shop.pid);
      process.kill(process.pid, 'SIGKILL');`;
    const { stdout } = await promisify(execFile)(process.execPath, ['--input-type=module', '-e', script]).catch((e) => e as { stdout: string });
    const pid = Number(stdout);
    expect(pid).toBeGreaterThan(0);
    await expect.poll(() => isAlive(pid), { timeout: 3000 }).toBe(false);
  });
});

describe('1 往復', () => {
  test('A の Runner に、遠くの店員の答えが、出来事 1 つで返る', async () => {
    const shop = await open();
    const { ask } = await start(new RemoteA2AAgent({ name: 'shop', agentCard: shop.url }));
    const events = await ask('椅子はありますか?');
    expect(events).toHaveLength(1);
    expect(events[0]?.author).toBe('shop');
    expect(events[0]?.content?.parts?.map((part) => Object.keys(part)[0])).toEqual(['functionCall', 'functionResponse', 'text']);
    expect(textsOf(events)).toEqual(['椅子は 3 脚あります。']);
  });

  test('B の Runner に、質問として届く。会話の番号が、そのまま sessionId になる', async () => {
    const shop = await open();
    const { ask } = await start(new RemoteA2AAgent({ name: 'shop', agentCard: shop.url }));
    const [event] = await ask('椅子はありますか?');
    const contextId = event?.customMetadata?.['a2a:context_id'] as string;
    expect(notes.map(({ text }) => text)).toEqual([
      'GET /.well-known/agent-card.json が届く',
      'POST /jsonrpc が届く',
      `会話を作る  sessionId ${contextId.slice(0, 8)}  userId A2A_USER_${contextId.slice(0, 8)}`,
      'しまう  user: 椅子はありますか?',
      'しまう  shop: check_stock を呼ぶ',
      'しまう  shop: check_stock の結果 {"chairs":3}',
      'しまう  shop: 椅子は 3 脚あります。',
    ]);
    expect(new Set(notes.map(({ pid }) => pid))).toEqual(new Set([shop.pid]));
  });

  test('会話は、2 つのプロセスに 1 つずつ。A には 2 件、B には 4 件', async () => {
    const shop = await open();
    const { ask, stored } = await start(new RemoteA2AAgent({ name: 'shop', agentCard: shop.url }));
    await ask('椅子はありますか?');
    expect(await stored()).toHaveLength(2);
    expect(storedInShop()).toHaveLength(4);
  });

  test('続けて話すと、名刺はもう取りに行かず、B は同じ会話に足す', async () => {
    const shop = await open(['--say', '3 脚あります。', '--say', '2 脚、承りました。']);
    const { ask } = await start(new RemoteA2AAgent({ name: 'shop', agentCard: shop.url }));
    await ask('椅子はありますか?');
    expect(textsOf(await ask('では、2 脚ください。'))).toEqual(['2 脚、承りました。']);
    const texts = notes.map(({ text }) => text);
    expect(texts.filter((text) => text.startsWith('GET'))).toHaveLength(1);
    expect(texts.filter((text) => text.startsWith('会話を作る'))).toHaveLength(1);
    expect(storedInShop()).toHaveLength(4);
  });

  test('親を置いた A からも、渡せる。モデルは、プロセスごとに 1 つずつ', async () => {
    const shop = await open();
    const desk = new LlmAgent({
      name: 'desk',
      model: new ScriptedLlm({ responses: [{ content: { role: 'model', parts: [{ functionCall: { name: 'transfer_to_agent', args: { agent_name: 'shop' } } }] } }] }),
      subAgents: [new RemoteA2AAgent({ name: 'shop', description: '椅子の在庫を答える', agentCard: shop.url })],
    });
    const { ask } = await start(desk);
    const events = await ask('椅子はありますか?');
    expect(events.map(({ author }) => author)).toEqual(['desk', 'desk', 'shop']);
    expect(textsOf(events)).toEqual(['椅子は 3 脚あります。']);
  });
});

describe('線を流れた文字', () => {
  const roundTrip = async () => {
    const wiretap = await tap();
    const shop = await open(['--card-port', String(wiretap.port)]);
    wiretap.connectTo(shop.url);
    const { ask } = await start(new RemoteA2AAgent({ name: 'shop', agentCard: `http://127.0.0.1:${wiretap.port}` }));
    const events = await ask('椅子はありますか?');
    return { wire: wiretap.messages(), events };
  };

  test('HTTP は 2 往復。名刺を取る GET と、頼みを送る POST', async () => {
    const { wire } = await roundTrip();
    expect(wire.map(({ from, head }) => `${from} ${head[0]}`)).toEqual([
      'A GET /.well-known/agent-card.json HTTP/1.1',
      'B HTTP/1.1 200 OK',
      'A POST /jsonrpc HTTP/1.1',
      'B HTTP/1.1 200 OK',
    ]);
    expect(wire[0]?.body).toBe('');
  });

  test('頼みの本文の長さは、A が書いた長さ（content-length）と同じ', async () => {
    const { wire } = await roundTrip();
    const length = wire[2]!.head.find((line) => /^content-length:/i.test(line))?.split(':')[1];
    expect(Buffer.byteLength(wire[2]!.body)).toBe(Number(length));
  });

  test('返事の本文は、区切って届く。つなぐと、fetch で読んだ文字と同じ', async () => {
    const wiretap = await tap();
    const shop = await open(['--card-port', String(wiretap.port)]);
    wiretap.connectTo(shop.url);
    const response = await fetch(`http://127.0.0.1:${wiretap.port}/.well-known/agent-card.json`);
    const text = await response.text();
    const [, answer] = wiretap.messages();
    expect(answer?.head).toContain('Transfer-Encoding: chunked');
    expect(answer?.body).toBe(text);
  });

  test('返ってきた封筒の番号は、送った封筒と同じ。中身は、終わった仕事', async () => {
    const { wire, events } = await roundTrip();
    const request = JSON.parse(wire[2]!.body) as { id: string; method: string; params: MessageSendParams };
    const response = JSON.parse(wire[3]!.body) as JSONRPCResponse & { result: Task };
    expect(request.method).toBe('message/send');
    expect(request.params.message.parts).toEqual([{ kind: 'text', text: '椅子はありますか?' }]);
    expect(response.id).toBe(request.id);
    expect(response.result.status.state).toBe('completed');
    expect(response.result.artifacts?.flatMap(({ parts }) => parts.map(({ kind }) => kind))).toEqual(['data', 'data', 'text']);
    expect(events[0]?.customMetadata?.['a2a:response']).toEqual(response.result);
  });

  test('指示文は、どの文字にも出てこない', async () => {
    const { wire } = await roundTrip();
    const card = JSON.parse(wire[1]!.body) as AgentCard;
    expect(card.description).toBe('椅子の在庫を答え、注文を受ける');
    expect(wire.map(({ body }) => body).join('')).not.toContain('店員です');
  });

  test('A が名乗った名前（u1）は届くが、B は、それを使わない', async () => {
    const { wire } = await roundTrip();
    expect(JSON.parse(wire[2]!.body).params.message.metadata).toEqual({ adk_app_name: 'home', adk_user_id: 'u1', adk_session_id: 's1' });
    expect(notes.find(({ text }) => text.startsWith('会話を作る'))?.text).toMatch(/userId A2A_USER_/);
  });
});

describe('相手のプロセスが、いなくなったら', () => {
  test('A は投げず、失敗の出来事になる', async () => {
    const shop = await open();
    const { ask } = await start(new RemoteA2AAgent({ name: 'shop', agentCard: shop.url }));
    await ask('椅子はありますか?');
    await shop.stop();
    const [event] = await ask('では、2 脚ください。');
    expect(event?.author).toBe('shop');
    expect(event?.errorMessage).toMatch(/^A2A request failed: /);
  });

  test('同じ住所で起こし直すと、つながる。けれど、B は、前の話を覚えていない', async () => {
    const first = await open(['--say', '3 脚あります。']);
    const { ask } = await start(new RemoteA2AAgent({ name: 'shop', agentCard: first.url }));
    const [before] = await ask('椅子はありますか?');
    await first.stop();
    notes = [];
    const second = await open(['--port', new URL(first.url).port, '--say', '何を 2 脚ですか?']);
    expect(second.pid).not.toBe(first.pid);
    const [after] = await ask('では、2 脚ください。');
    expect(after?.customMetadata?.['a2a:context_id']).toBe(before?.customMetadata?.['a2a:context_id']);
    expect(storedInShop()).toEqual(['しまう  user: では、2 脚ください。', 'しまう  shop: 何を 2 脚ですか?']);
  });
});

describe('実行例', () => {
  test.each([
    ['ask', '椅子は 3 脚あります。'],
    ['trace', 'POST /jsonrpc が届く'],
    ['wire', '"method": "message/send"'],
    ['talk', '2 脚、承りました。'],
    ['restart', '何を 2 脚ですか?'],
    ['team', 'transfer_to_agent'],
  ])('%s は、最後まで動いて、終わる', async (mode, expected) => {
    const child = execFile(process.execPath, ['examples/ep39.ts', mode]);
    let output = '';
    child.stdout!.on('data', (chunk) => (output += chunk));
    const [code] = await once(child, 'close');
    expect(code).toBe(0);
    expect(output).toContain(expected);
  });
});
