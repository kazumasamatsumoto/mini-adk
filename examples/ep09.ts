// 第 9 回の実行例: 呼ぶ側。セッションを作り、取り出し、出来事を足しながらエージェントを回す。
// 本物では Runner がする仕事（第 10 回）を、ここでは手で書いている。
// 実行: npm run ep09 -- <場合>
//   copy … モデルを呼ばない。getSession が返すのは写しで、appendEvent は写しとしまったものの両方に足す
//   scripted … 台本どおりに答える偽物のモデルで 2 回質問する。2 回目の依頼に 1 回目のやり取りが入る
//   claude … 手元の claude コマンドで 2 回質問する（同じセッション。claude を 2 回起動する）
//   forget … 手元の claude コマンドで、2 回目だけ新しいセッションにする（claude を 2 回起動する）
import { ClaudeCliLlm, InMemorySessionService, LlmAgent, ScriptedLlm, createEvent } from '../src/index.ts';
import type { Event, RunCommand } from '../src/index.ts';
import { execCommand } from '../src/models/claude_cli_llm.ts';

const mode = process.argv[2] ?? 'copy';
const appName = 'memo_app';
const userId = 'u1';
const sessionService = new InMemorySessionService();

let llmCalls = 0;
/** claude の場合: 子プロセスを起動する関数を包み、何回目の呼び出しかを出す */
const runCommand: RunCommand = async (command, args, options) => {
  llmCalls++;
  console.log(`  （claude を起動: ${llmCalls} 回目）`);
  return execCommand(command, args, options);
};

const textOf = (event: Event): string =>
  event.errorCode
    ? `エラー ${event.errorCode}: ${event.errorMessage}`
    : (event.content?.parts ?? []).map((part) => part.text ?? '').join('');

if (mode === 'copy') {
  const created = await sessionService.createSession({ appName, userId, sessionId: 's1' });
  console.log(`createSession: id ${created.id}・events ${created.events.length} 個`);

  const copy = await sessionService.getSession({ appName, userId, sessionId: 's1' });
  copy!.events.push(createEvent({ author: 'user', content: { role: 'user', parts: [{ text: 'push しただけ' }] } }));
  console.log(`写しに push した: 写しの events ${copy!.events.length} 個`);
  const again = await sessionService.getSession({ appName, userId, sessionId: 's1' });
  console.log(`もう一度 getSession: events ${again!.events.length} 個（しまったものは変わらない）`);

  const session = await sessionService.getSession({ appName, userId, sessionId: 's1' });
  for (const text of ['1 つ目', '2 つ目', '3 つ目']) {
    await sessionService.appendEvent({
      session: session!,
      event: createEvent({ author: 'user', content: { role: 'user', parts: [{ text }] } }),
    });
  }
  console.log(`appendEvent を 3 回: 渡した写しの events ${session!.events.length} 個`);
  const stored = await sessionService.getSession({ appName, userId, sessionId: 's1' });
  console.log(`もう一度 getSession: events ${stored!.events.length} 個（しまったものにも入った）`);
  const recent = await sessionService.getSession({ appName, userId, sessionId: 's1', config: { numRecentEvents: 1 } });
  console.log(`numRecentEvents: 1 で getSession: events ${recent!.events.length} 個「${textOf(recent!.events[0]!)}」`);
  process.exit(0);
}

const model =
  mode === 'scripted'
    ? new ScriptedLlm({
        responses: [
          { content: { role: 'model', parts: [{ text: 'タロウさんですね。覚えました。' }] } },
          { content: { role: 'model', parts: [{ text: 'あなたの名前はタロウです。' }] } },
        ],
      })
    : new ClaudeCliLlm({ model: 'haiku', runCommand });

const agent = new LlmAgent({
  name: 'memo_agent',
  model,
  instruction: '日本語で、1 文で短く答える。',
});

/** 1 回の質問。本物の Runner.runAsync がする順に、手で書く */
async function turn(sessionId: string, text: string): Promise<void> {
  // 1. セッションを取り出す（写し）
  const session = await sessionService.getSession({ appName, userId, sessionId });
  if (!session) {
    throw new Error(`Session not found: ${sessionId}`);
  }
  console.log(`質問「${text}」（セッション ${sessionId}・取り出した events ${session.events.length} 個）`);
  // 2. 質問を、ユーザーの出来事にして足す
  await sessionService.appendEvent({
    session,
    event: createEvent({ author: 'user', content: { role: 'user', parts: [{ text }] } }),
  });
  // 3. エージェントを回し、出来事が来るたびに足す
  for await (const event of agent.runAsync({ session })) {
    await sessionService.appendEvent({ session, event });
    console.log(`  ${event.author}: ${textOf(event)}`);
  }
}

await sessionService.createSession({ appName, userId, sessionId: 's1' });
await turn('s1', '私の名前はタロウです。覚えておいてください。');
if (mode === 'forget') {
  await sessionService.createSession({ appName, userId, sessionId: 's2' });
}
await turn(mode === 'forget' ? 's2' : 's1', '私の名前は何ですか？');

if (model instanceof ScriptedLlm) {
  model.requests.forEach((request, i) => {
    console.log(`モデルへの依頼 ${i + 1}: contents ${request.contents.length} 個（${request.contents.map((c) => c.role).join('・')}）`);
  });
}
for (const id of mode === 'forget' ? ['s1', 's2'] : ['s1']) {
  const stored = await sessionService.getSession({ appName, userId, sessionId: id });
  console.log(`しまったセッション ${id}: events ${stored!.events.length} 個（${stored!.events.map((e) => e.author).join('・')}）`);
}
if (mode !== 'scripted') {
  console.log(`終わり（claude を起動したのは ${llmCalls} 回）`);
}
