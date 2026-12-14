// 第 10 回の実行例: 呼ぶ側。Runner の runAsync を for await で回すだけ。
// 取り出す・質問を足す・回す・出来事を足す、は Runner の中でする。
// 実行: npm run ep10 -- <場合>
//   order … 偽物のモデルと道具で 1 回質問する。出来事を受け取った時点で、セッションに何個しまってあるかを見る
//   break … 1 つ目の出来事で break する。しまってあるもの・道具・モデルを呼んだ回数を見る
//   missing … 作っていないセッションで呼ぶ（SessionNotFoundError）。autoCreateSession: true なら作って回す
//   ephemeral … runEphemeral。使い捨てのセッションを作って回し、終わったら消す
//   claude … 手元の claude コマンドで、同じセッションに 2 回質問する（claude を 2 回起動する）
import { z } from 'zod';
import { ClaudeCliLlm, FunctionTool, InMemoryRunner, InMemorySessionService, LlmAgent, Runner, ScriptedLlm } from '../src/index.ts';
import type { Content, Event, LlmResponse, RunCommand } from '../src/index.ts';
import { execCommand } from '../src/models/claude_cli_llm.ts';

const mode = process.argv[2] ?? 'order';
const userId = 'u1';

let llmCalls = 0;
/** claude の場合: 子プロセスを起動する関数を包み、何回目の呼び出しかを出す */
const runCommand: RunCommand = async (command, args, options) => {
  llmCalls++;
  console.log(`  （claude を起動: ${llmCalls} 回目）`);
  return execCommand(command, args, options);
};

let toolRuns = 0;
const getWeather = new FunctionTool({
  name: 'get_weather',
  description: '都市の今の天気を返す。',
  parameters: z.object({ city: z.string().describe('都市の名前。例: 東京') }),
  execute: ({ city }) => {
    toolRuns++;
    console.log(`  （道具 get_weather が動いた: city = ${city}）`);
    return { city, weather: '雨', temperature: 12 };
  },
});

const user = (text: string): Content => ({ role: 'user', parts: [{ text }] });
const weatherScript = (): LlmResponse[] => [
  { content: { role: 'model', parts: [{ functionCall: { name: 'get_weather', args: { city: '東京' } } }] } },
  { content: { role: 'model', parts: [{ text: '東京は雨（12 度）です。' }] } },
];

/** 出来事の中身を 1 行に */
const describe = (event: Event): string => {
  const part = event.content?.parts?.[0];
  if (event.errorCode) return `エラー ${event.errorCode}: ${event.errorMessage}`;
  if (part?.functionCall) return `関数呼び出し ${part.functionCall.name}`;
  if (part?.functionResponse) return `関数の結果 ${part.functionResponse.name}`;
  return (event.content?.parts ?? []).map((p) => p.text ?? '').join('');
};

if (mode === 'order' || mode === 'break') {
  const model = new ScriptedLlm({ responses: weatherScript() });
  const agent = new LlmAgent({ name: 'weather_agent', model, tools: [getWeather] });
  const runner = new InMemoryRunner({ agent, appName: 'weather_app' });
  const key = { appName: 'weather_app', userId, sessionId: 's1' };
  await runner.sessionService.createSession(key);
  console.log(`InMemoryRunner: appName ${runner.appName}・しまう係 ${runner.sessionService.constructor.name}`);

  let n = 0;
  for await (const event of runner.runAsync({ userId, sessionId: 's1', newMessage: user('東京の天気は？') })) {
    n++;
    const stored = await runner.sessionService.getSession(key);
    const last = stored!.events.at(-1)!;
    console.log(`受け取った ${n} 個目: ${event.author}・${describe(event)}`);
    console.log(`  その時点でしまってある events: ${stored!.events.length} 個（最後の id が受け取った出来事と同じ: ${last.id === event.id ? 'はい' : 'いいえ'}）`);
    if (mode === 'break') {
      console.log('  break する');
      break;
    }
  }
  const stored = await runner.sessionService.getSession(key);
  console.log(`しまったセッション: events ${stored!.events.length} 個（${stored!.events.map((e) => e.author).join('・')}）`);
  console.log(`道具が動いた回数: ${toolRuns}・モデルを呼んだ回数: ${model.requests.length}`);
  process.exit(0);
}

if (mode === 'missing') {
  const sessionService = new InMemorySessionService();
  const agent = new LlmAgent({
    name: 'memo_agent',
    model: new ScriptedLlm({ responses: [{ content: { role: 'model', parts: [{ text: 'こんにちは。' }] } }] }),
  });
  const runner = new Runner({ appName: 'memo_app', agent, sessionService });
  try {
    for await (const event of runner.runAsync({ userId, sessionId: 'nope', newMessage: user('こんにちは') })) {
      console.log(`  ${event.author}: ${describe(event)}`);
    }
  } catch (error) {
    console.log(`autoCreateSession: ${runner.autoCreateSession} → ${(error as Error).name}: ${(error as Error).message}`);
  }

  const autoRunner = new Runner({ appName: 'memo_app', agent, sessionService, autoCreateSession: true });
  for await (const event of autoRunner.runAsync({ userId, sessionId: 'nope', newMessage: user('こんにちは') })) {
    console.log(`autoCreateSession: ${autoRunner.autoCreateSession} → ${event.author}: ${describe(event)}`);
  }
  const stored = await sessionService.getSession({ appName: 'memo_app', userId, sessionId: 'nope' });
  console.log(`作られたセッション nope: events ${stored!.events.length} 個（${stored!.events.map((e) => e.author).join('・')}）`);
  process.exit(0);
}

if (mode === 'ephemeral') {
  const sessionService = new InMemorySessionService();
  const created: string[] = [];
  const createSession = sessionService.createSession.bind(sessionService);
  // 作られたセッションの id を覚えておくために包む
  sessionService.createSession = async (request) => {
    const session = await createSession(request);
    created.push(session.id);
    return session;
  };
  const agent = new LlmAgent({
    name: 'memo_agent',
    model: new ScriptedLlm({ responses: [{ content: { role: 'model', parts: [{ text: 'こんにちは。' }] } }] }),
  });
  const runner = new Runner({ appName: 'memo_app', agent, sessionService });
  for await (const event of runner.runEphemeral({ userId, newMessage: user('こんにちは') })) {
    const during = await sessionService.getSession({ appName: 'memo_app', userId, sessionId: created[0]! });
    console.log(`回している間: セッションは ${created.length} 個・events ${during!.events.length} 個・${event.author}: ${describe(event)}`);
  }
  const after = await sessionService.getSession({ appName: 'memo_app', userId, sessionId: created[0]! });
  console.log(`終わったあと getSession: ${after === undefined ? 'undefined（消えた）' : 'ある'}`);
  process.exit(0);
}

// claude: 同じセッションに 2 回質問する
const agent = new LlmAgent({
  name: 'memo_agent',
  model: new ClaudeCliLlm({ model: 'haiku', runCommand }),
  instruction: '日本語で、1 文で短く答える。',
});
const runner = new InMemoryRunner({ agent, appName: 'memo_app' });
await runner.sessionService.createSession({ appName: 'memo_app', userId, sessionId: 's1' });
for (const text of ['私の名前はタロウです。覚えておいてください。', '私の名前は何ですか？']) {
  console.log(`質問「${text}」`);
  for await (const event of runner.runAsync({ userId, sessionId: 's1', newMessage: user(text) })) {
    console.log(`  ${event.author}: ${describe(event)}`);
  }
}
const stored = await runner.sessionService.getSession({ appName: 'memo_app', userId, sessionId: 's1' });
console.log(`しまったセッション s1: events ${stored!.events.length} 個（${stored!.events.map((e) => e.author).join('・')}）`);
console.log(`終わり（claude を起動したのは ${llmCalls} 回）`);
