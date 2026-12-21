// 第 17 回の実行例: ストリーミング（partial な Event・StreamingMode）。
// 実行: npm run ep17 -- <場合>
//   mode … createRunConfig の streamingMode の既定と、BIDI を断るところ
//   scripted … 台本のモデルで、SSE の出来事の流れを見る（partial と id とセッション）
//   tool … 細切れに関数呼び出しが入っても、道具を動かすのは最後の出来事の 1 回だけ
//   raw … claude の stream-json の行の種類を数える（--json-schema なし・ありで 1 回ずつ。claude を 2 回起動する）
//   claude … 手元の claude コマンドで、同じ質問を SSE と NONE で 1 回ずつ（claude を 2 回起動する）
import { z } from 'zod';
import {
  ClaudeCliLlm,
  FunctionTool,
  InMemoryRunner,
  LlmAgent,
  ScriptedLlm,
  StreamingMode,
  buildClaudeArgs,
  buildClaudeStreamArgs,
  createRunConfig,
  execCommand,
  parseClaudeStreamLine,
  streamCommand,
} from '../src/index.ts';
import type { BaseLlm, Content, Event, LlmResponse, RunCommand, StreamCommand } from '../src/index.ts';

const mode = process.argv[2] ?? 'scripted';
const user = (text: string): Content => ({ role: 'user', parts: [{ text }] });
const say = (text: string, partial?: boolean): LlmResponse => ({
  content: { role: 'model', parts: [{ text }] },
  ...(partial === undefined ? {} : { partial }),
});
const json = (value: unknown) => JSON.stringify(value);

/** 出来事の中身を 1 行に */
const body = (event: Event): string =>
  (event.content?.parts ?? [])
    .map((part) => {
      if (part.functionCall) return `［関数呼び出し ${part.functionCall.name} ${json(part.functionCall.args ?? {})}］`;
      if (part.functionResponse) return `［関数の結果 ${json(part.functionResponse.response)}］`;
      return json(part.text ?? '');
    })
    .join(' ');

/** エージェントを InMemoryRunner で 1 回回す。出来事を受け取るたびに onEvent を呼ぶ。最後にセッションを返す */
async function ask(agent: LlmAgent, question: string, streamingMode: StreamingMode, onEvent: (event: Event) => void) {
  const runner = new InMemoryRunner({ agent, appName: 'kigo_app' });
  await runner.sessionService.createSession({ appName: 'kigo_app', userId: 'u1', sessionId: 's1' });
  for await (const event of runner.runAsync({ userId: 'u1', sessionId: 's1', newMessage: user(question), runConfig: { streamingMode } })) {
    onEvent(event);
  }
  return (await runner.sessionService.getSession({ appName: 'kigo_app', userId: 'u1', sessionId: 's1' }))!;
}

if (mode === 'mode') {
  console.log(`createRunConfig() の streamingMode: ${json(createRunConfig().streamingMode)}`);
  console.log(`createRunConfig({ streamingMode: StreamingMode.SSE }) の streamingMode: ${json(createRunConfig({ streamingMode: StreamingMode.SSE }).streamingMode)}`);
  try {
    createRunConfig({ streamingMode: StreamingMode.BIDI });
  } catch (error) {
    console.log(`createRunConfig({ streamingMode: StreamingMode.BIDI }) → 投げた: ${(error as Error).message}`);
  }
  process.exit(0);
}

if (mode === 'scripted') {
  // 1 回の呼び出しで、細切れ 3 つと、束ねた 1 つを返す台本
  for (const streamingMode of [StreamingMode.SSE, StreamingMode.NONE]) {
    const model = new ScriptedLlm({ responses: [[say('月', true), say('見', true), say('です', true), say('月見です', false)]] });
    const agent = new LlmAgent({ name: 'poet', model });
    console.log(`--- streamingMode: ${streamingMode}`);
    const session = await ask(agent, '秋の季語は？', streamingMode, (event) => {
      console.log(`  ${event.author}: partial=${event.partial} id=${event.id} ${body(event)}`);
    });
    console.log(`  モデルが受け取った stream: ${model.streams[0]}`);
    console.log(`  セッションの出来事: ${session.events.map((e) => `${e.author} ${body(e)}`).join(' → ')}`);
  }
  console.log('（台本のモデルは stream を見ずに、同じ 4 つを返す。細切れにするかどうかは、モデルの側が stream を見て決める）');
  process.exit(0);
}

if (mode === 'tool') {
  const executed: string[] = [];
  const track = new FunctionTool({
    name: 'track',
    description: '呼ばれた callId を記録する',
    parameters: z.object({ callId: z.string() }),
    execute: ({ callId }) => {
      executed.push(callId);
      return { ok: true };
    },
  });
  const callTurn = (callId: string, partial: boolean): LlmResponse => ({
    content: { role: 'model', parts: [{ functionCall: { name: 'track', args: { callId } } }] },
    partial,
  });
  const model = new ScriptedLlm({ responses: [[callTurn('partial_1', true), callTurn('partial_2', true), callTurn('final', false)], say('記録しました')] });
  const session = await ask(new LlmAgent({ name: 'clerk', model, tools: [track] }), '記録して', StreamingMode.SSE, (event) => {
    console.log(`  ${event.author}: partial=${event.partial} ${body(event)}`);
  });
  console.log(`道具が動いた callId: ${json(executed)}`);
  console.log(`モデルを呼んだ回数: ${model.requests.length}`);
  console.log(`セッションの出来事: ${session.events.map((e) => `${e.author} ${body(e)}`).join(' → ')}`);
  process.exit(0);
}

const question = '秋の季語を 3 つ、1 文ずつで紹介して';
const systemPrompt = 'あなたは、質問に答えるアシスタントです。';
const t0 = performance.now();
const sec = () => `${((performance.now() - t0) / 1000).toFixed(2)} 秒`;

if (mode === 'raw') {
  // claude の stream-json の行の種類を数える。文章の細切れが、どの形で流れてくるかを見る
  const count = async (label: string, args: string[]) => {
    const kinds = new Map<string, number>();
    const firsts: string[] = [];
    for await (const line of streamCommand('claude', args)) {
      const message = parseClaudeStreamLine(line);
      const delta = message.event?.delta;
      const kind = message.type === 'stream_event' ? `stream_event/${message.event?.type}${delta ? `/${delta.type}` : ''}` : `${message.type}`;
      kinds.set(kind, (kinds.get(kind) ?? 0) + 1);
      if (delta && (delta.type === 'text_delta' || delta.type === 'input_json_delta') && firsts.length < 3) {
        firsts.push(json(delta.text ?? delta.partial_json));
      }
    }
    console.log(`--- ${label}`);
    for (const [kind, n] of kinds) console.log(`  ${kind}: ${n}`);
    console.log(`  はじめの細切れ 3 つ: ${firsts.join(' / ')}`);
  };
  await count('--json-schema なし（buildClaudeStreamArgs）', buildClaudeStreamArgs({ prompt: question, model: 'haiku', systemPrompt }));
  // 比べるために、--json-schema を付けた stream-json の引数を作る（buildClaudeArgs の引数の --output-format だけを差し替える）
  const withSchema = buildClaudeArgs({ prompt: question, model: 'haiku', systemPrompt });
  withSchema.splice(withSchema.indexOf('json'), 1, 'stream-json', '--verbose', '--include-partial-messages');
  await count('--json-schema あり', withSchema);
  process.exit(0);
}

// claude: 同じ質問を、SSE と NONE で 1 回ずつ
let launches = 0;
const logged: StreamCommand = async function* (command, args, options) {
  launches++;
  console.log(`  （claude を起動: ${sec()}）`);
  try {
    yield* streamCommand(command, args, options);
  } finally {
    console.log(`  （claude が終わった: ${sec()}）`);
  }
};
const loggedRun: RunCommand = async (command, args, options) => {
  launches++;
  console.log(`  （claude を起動: ${sec()}）`);
  try {
    return await execCommand(command, args, options);
  } finally {
    console.log(`  （claude が終わった: ${sec()}）`);
  }
};
const model = (): BaseLlm => new ClaudeCliLlm({ model: 'haiku', streamCommand: logged, runCommand: loggedRun });

for (const streamingMode of [StreamingMode.SSE, StreamingMode.NONE]) {
  console.log(`--- streamingMode: ${streamingMode}　質問: ${question}`);
  const agent = new LlmAgent({ name: 'poet', model: model(), instruction: '短く答える。' });
  const partials: string[] = [];
  let firstPartialAt = '';
  const session = await ask(agent, question, streamingMode, (event) => {
    if (event.partial) {
      if (partials.length === 0) firstPartialAt = sec();
      partials.push(event.content?.parts?.[0]?.text ?? '');
      if (partials.length <= 5) console.log(`  partial ${partials.length}（${sec()}）: ${json(partials.at(-1))}`);
      return;
    }
    if (partials.length > 5) console.log(`  …（partial は全部で ${partials.length} 個。6 個目から先は省いた）`);
    console.log(`  partial でない出来事（${sec()}）: ${event.content?.parts?.[0]?.text}`);
    console.log(`  使用量: ${json(event.usageMetadata)}`);
  });
  if (partials.length > 0) {
    console.log(`  partial の文章をつなぐと、最後の文章と同じか: ${partials.join('') === session.events.at(-1)?.content?.parts?.[0]?.text}`);
    console.log(`  はじめの partial が届いた時刻: ${firstPartialAt}`);
  }
  console.log(`  セッションの出来事: ${session.events.map((e) => e.author).join(' → ')}（${session.events.length} 個）`);
}
console.log(`終わり（claude を起動したのは ${launches} 回。NONE のときは stream-json を使わず、これまでの json の呼び方で起動する）`);
