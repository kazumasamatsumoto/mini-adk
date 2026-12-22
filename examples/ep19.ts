// 第 19 回の実行例: まとめ。src には何も足さず、ここまでの部品だけをつなぐ。
// 実行: npm run ep19 -- <場合>
//   trace … 1 回の質問が通る道。入った関数を、入った順に番号を付けて書く（モデルは台本）
//   claude … 同じ道を、モデルだけ手元の claude コマンドに替えて通す（claude を 1〜2 回起動する。道具を呼ぶかどうかは、モデルが決める）
//   all … 作った部品を全部つないで、1 回動かす（モデルは台本）
import { z } from 'zod';
import {
  AgentTool,
  ClaudeCliLlm,
  ExitLoopTool,
  FunctionTool,
  InMemoryRunner,
  LlmAgent,
  LoopAgent,
  ParallelAgent,
  ScriptedLlm,
  SequentialAgent,
  StreamingMode,
} from '../src/index.ts';
import type { BaseAgent, BaseLlm, BaseSessionService, BaseTool, Event, LlmAgentConfig, LlmResponse } from '../src/index.ts';

const mode = process.argv[2] ?? 'trace';
const KEY = { appName: 'haiku_app', userId: 'u1', sessionId: 's1' };
const say = (text: string, partial?: boolean): LlmResponse => ({ content: { role: 'model', parts: [{ text }] }, partial });
const call = (name: string, args: Record<string, unknown> = {}): LlmResponse => ({
  content: { role: 'model', parts: [{ functionCall: { name, args } }] },
});

/** 出来事の中身を 1 行に */
const describe = (event: Event): string =>
  event.errorCode
    ? `エラー ${event.errorCode}: ${event.errorMessage}`
    : (event.content?.parts ?? [])
        .map((part) => {
          if (part.functionCall) return `関数呼び出し ${part.functionCall.name}`;
          if (part.functionResponse) return `関数の結果 ${JSON.stringify(part.functionResponse.response)}`;
          return (part.text ?? '').replaceAll('\n', ' ');
        })
        .join('');

const getKigo = new FunctionTool({
  name: 'get_kigo',
  description: '季節の季語を 1 つ返す。',
  parameters: z.object({ season: z.string().describe('季節。例: 秋') }),
  execute: (_args, toolContext) => {
    toolContext!.state.set('kigo', '月見');
    return '月見';
  },
});

/* ---------- 入った関数を書く。もとの関数を包むだけで、動きは変えない ---------- */

let n = 0;
const step = (text: string) => console.log(`${String(++n).padStart(2)}. ${text}`);

function traceSession(service: BaseSessionService) {
  const { getSession, appendEvent } = service;
  service.getSession = (request) => {
    step(`sessionService.getSession（${request.sessionId}）`);
    return getSession.call(service, request);
  };
  service.appendEvent = (request) => {
    step(`sessionService.appendEvent（${request.event.author}: ${describe(request.event)}）`);
    return appendEvent.call(service, request);
  };
}
function traceAgent(agent: LlmAgent) {
  const { runAsync } = agent;
  agent.runAsync = (context) => {
    step(`agent.runAsync（${agent.name}）`);
    return runAsync.call(agent, context);
  };
}
function traceModel(model: BaseLlm) {
  const { generateContentAsync } = model;
  let calls = 0;
  model.generateContentAsync = (request, stream, abortSignal) => {
    step(`model.generateContentAsync（${++calls} 回目・contents ${request.contents.length} 個）`);
    return generateContentAsync.call(model, request, stream, abortSignal);
  };
}
function traceTool(tool: BaseTool) {
  const { runAsync } = tool;
  tool.runAsync = (request) => {
    step(`tool.runAsync（${tool.name} ${JSON.stringify(request.args)}）`);
    return runAsync.call(tool, request);
  };
}

/* ---------- trace・claude: 1 回の質問が通る道 ---------- */

if (mode === 'trace' || mode === 'claude') {
  const model: BaseLlm =
    mode === 'claude'
      ? new ClaudeCliLlm({ model: 'haiku' })
      : new ScriptedLlm({ responses: [call('get_kigo', { season: '秋' }), say('月見する縁側に猫まるくなる')] });
  const agent = new LlmAgent({
    name: 'poet',
    model,
    instruction: '俳句の係。必ず get_kigo で季語をもらってから、その季語で俳句を 1 つだけ答える。',
    tools: [getKigo],
  });
  const runner = new InMemoryRunner({ agent, appName: KEY.appName });
  await runner.sessionService.createSession(KEY);
  // ここから先に入った関数だけを書く
  traceSession(runner.sessionService);
  traceAgent(agent);
  traceModel(model);
  traceTool(getKigo);

  const newMessage = { role: 'user', parts: [{ text: '秋の季語で一句' }] };
  let received = 0;
  for await (const event of runner.runAsync({ userId: KEY.userId, sessionId: KEY.sessionId, newMessage })) {
    console.log(`      → 呼ぶ側が受け取った ${++received} 個目: ${describe(event)}`);
  }
  // ふつうの getSession に戻してから、残ったものを見る（道の番号を増やさない）
  const { getSession } = Object.getPrototypeOf(runner.sessionService) as BaseSessionService;
  const stored = (await getSession.call(runner.sessionService, KEY))!;
  console.log(`しまってある出来事: ${stored.events.length} 個（${stored.events.map((e) => e.author).join(' → ')}）`);
  process.exit(0);
}

/* ---------- all: 作った部品を全部つなぐ ---------- */

const passed = new Set<string>();
/** エージェントに入ったら、クラスの名前を残す */
function mark<T extends BaseAgent>(agent: T): T {
  const { runAsync } = agent;
  agent.runAsync = (context) => {
    passed.add(agent.constructor.name);
    return runAsync.call(agent, context);
  };
  return agent;
}
const scripted = (name: string, responses: (LlmResponse | LlmResponse[])[], config: Partial<LlmAgentConfig> = {}) =>
  mark(new LlmAgent({ name, model: new ScriptedLlm({ responses }), ...config }));

// 道具として呼ぶ係（AgentTool）
const dictionary = scripted('dictionary', [say('秋の夜に月を眺めること。')], { description: '季語の意味を答える' });
// 任せる係（transfer_to_agent）。順に: 書く → 2 人が同時に読む → 直しが無くなるまで繰り返す
const poet = scripted('poet', [[say('月見する', true), say('縁側に猫まるくなる', true), say('月見する縁側に猫まるくなる', false)]], {
  instruction: '季語「{kigo}」で一句。',
  outputKey: 'haiku',
});
const readers = mark(
  new ParallelAgent({
    name: 'readers',
    subAgents: [
      scripted('reader_a', [say('猫がかわいい。')], { instruction: '「{haiku}」の感想を言う。' }),
      scripted('reader_b', [say('季語が効いている。')], { instruction: '「{haiku}」の感想を言う。' }),
    ],
  }),
);
const polish = mark(
  new LoopAgent({
    name: 'polish',
    maxIterations: 3,
    subAgents: [scripted('editor', [say('もう一度読み返す。'), call('exit_loop')], { tools: [new ExitLoopTool()] })],
  }),
);
const studio = mark(new SequentialAgent({ name: 'studio', description: '俳句を仕上げる', subAgents: [poet, readers, polish] }));

// 根。季語をもらい、意味を聞き、仕上げを任せる
const host = scripted(
  'host',
  [call('get_kigo', { season: '秋' }), call('dictionary', { request: '月見とは？' }), call('transfer_to_agent', { agent_name: 'studio' })],
  {
    tools: [getKigo, new AgentTool({ agent: dictionary })],
    subAgents: [studio],
    beforeModelCallback: () => {
      passed.add('beforeModelCallback');
    },
    afterToolCallback: ({ tool }) => {
      passed.add('afterToolCallback');
      passed.add(tool.name === 'transfer_to_agent' ? tool.name : tool.constructor.name);
    },
  },
);

const runner = new InMemoryRunner({ agent: host, appName: KEY.appName });
passed.add(runner.constructor.name);
await runner.sessionService.createSession(KEY);
let flowed = 0;
let partials = 0;
for await (const event of runner.runAsync({
  userId: KEY.userId,
  sessionId: KEY.sessionId,
  newMessage: { role: 'user', parts: [{ text: '秋の季語で一句' }] },
  runConfig: { streamingMode: StreamingMode.SSE },
})) {
  flowed++;
  if (event.partial) {
    partials++;
    passed.add('partial');
  }
  if (event.actions.escalate) passed.add('ExitLoopTool');
  if (event.actions.stateDelta.kigo) passed.add('State');
  const notes = [event.partial ? '細切れ' : '', event.branch ?? ''].filter(Boolean);
  console.log(`${event.author}: ${describe(event)}${notes.length > 0 ? `　（${notes.join('・')}）` : ''}`);
}
const stored = (await runner.sessionService.getSession(KEY))!;
passed.add(runner.sessionService.constructor.name);
console.log(`流れた出来事: ${flowed} 個（うち細切れ ${partials} 個）`);
console.log(`しまってある出来事: ${stored.events.length} 個`);
console.log(`state: ${JSON.stringify(stored.state)}`);
console.log(`動いた部品: ${[...passed].join('・')}`);
