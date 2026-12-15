// 第 11 回の実行例: 状態（state）を書く・移す・読む。
// 書くのは道具（toolContext.state.set）と outputKey、移すのは Runner の appendEvent、読むのは指示文の {key}。
// 実行: npm run ep11 -- <場合>
//   ways … 3 通りの書き方（state.set・session.state だけ・actions.stateDelta だけ）で書き、3 か所で読む
//   prefix … 頭の言葉（なし・temp:・user:・app:）の違う 4 つを書き、別のセッション・別のユーザーから読む
//   template … 指示文の {key} の埋まり方。無い key のとき、どこで止まるか
//   output … outputKey。1 人目の答えを state に書き、2 人目の指示文に入れる
//   claude … 手元の claude コマンドで、覚える → 別のセッションで聞く（claude を 3 回くらい起動する）
import { z } from 'zod';
import { ClaudeCliLlm, FunctionTool, InMemoryRunner, InMemorySessionService, LlmAgent, ReadonlyContext, Runner, ScriptedLlm, createSession, injectSessionState } from '../src/index.ts';
import type { Content, Context, Event, LlmResponse, RunCommand } from '../src/index.ts';
import { execCommand } from '../src/models/claude_cli_llm.ts';

const mode = process.argv[2] ?? 'ways';
const user = (text: string): Content => ({ role: 'user', parts: [{ text }] });
const say = (text: string): LlmResponse => ({ content: { role: 'model', parts: [{ text }] } });
const call = (...names: string[]): LlmResponse => ({
  content: { role: 'model', parts: names.map((name) => ({ functionCall: { name, args: {} } })) },
});
const json = (value: unknown) => JSON.stringify(value);

/** 出来事の中身を 1 行に */
const describe = (event: Event): string => {
  if (event.errorCode) return `エラー ${event.errorCode}: ${event.errorMessage}`;
  return (event.content?.parts ?? [])
    .map((part) => {
      if (part.functionCall) return `［関数呼び出し ${part.functionCall.name}］`;
      if (part.functionResponse) return `［関数の結果 ${part.functionResponse.name}］`;
      return part.text ?? '';
    })
    .join('');
};

if (mode === 'ways') {
  const ways: Record<string, (toolContext: Context) => void> = {
    'state.set': (toolContext) => {
      toolContext.state.set('memo', '傘');
    },
    'session.state だけ': (toolContext) => {
      toolContext.invocationContext.session.state['memo'] = '傘';
    },
    'stateDelta だけ': (toolContext) => {
      toolContext.actions.stateDelta['memo'] = '傘';
    },
  };
  for (const [name, write] of Object.entries(ways)) {
    let sibling: unknown;
    const save = new FunctionTool({ name: 'save', description: '書く', execute: (_args, toolContext) => write(toolContext!) });
    const peek = new FunctionTool({ name: 'peek', description: '読む', execute: (_args, toolContext) => { sibling = toolContext!.state.get('memo', '（無い）'); } });
    const model = new ScriptedLlm({ responses: [call('save', 'peek'), say('はい'), say('はい')] });
    const agent = new LlmAgent({ name: 'memo_agent', model, instruction: 'メモ: {memo?}', tools: [save, peek] });
    const runner = new InMemoryRunner({ agent, appName: 'memo_app' });
    await runner.sessionService.createSession({ appName: 'memo_app', userId: 'u1', sessionId: 's1' });
    for (const text of ['1 回目の質問', '2 回目の質問']) {
      for await (const _event of runner.runAsync({ userId: 'u1', sessionId: 's1', newMessage: user(text) })) {
        // 出来事は流すだけ
      }
    }
    console.log(name);
    console.log(`  同時に動いた隣の道具: ${sibling}`);
    console.log(`  次の一歩の指示文: 「${model.requests[1]!.config!.systemInstruction}」`);
    console.log(`  2 回目の質問の指示文: 「${model.requests[2]!.config!.systemInstruction}」`);
  }
  process.exit(0);
}

if (mode === 'prefix') {
  const save = new FunctionTool({
    name: 'save',
    description: '4 つ書く',
    execute: (_args, toolContext) => {
      toolContext!.state.set('memo', '傘');
      toolContext!.state.set('temp:draft', '仮の文');
      toolContext!.state.set('user:name', 'タロウ');
      toolContext!.state.set('app:notice', '月曜は休み');
    },
  });
  const model = new ScriptedLlm({ responses: [call('save'), say('はい')] });
  const agent = new LlmAgent({ name: 'memo_agent', model, instruction: '下書き: {temp:draft?}', tools: [save] });
  const runner = new InMemoryRunner({ agent, appName: 'memo_app' });
  const service = runner.sessionService;
  await service.createSession({ appName: 'memo_app', userId: 'u1', sessionId: 's1' });
  for await (const event of runner.runAsync({ userId: 'u1', sessionId: 's1', newMessage: user('覚えて') })) {
    if (event.content?.role === 'user') console.log(`受け取った出来事の stateDelta: ${json(event.actions.stateDelta)}`);
  }
  console.log(`次の一歩の指示文: 「${model.requests[1]!.config!.systemInstruction}」`);
  const stateOf = async (userId: string, sessionId: string) =>
    json((await service.getOrCreateSession({ appName: 'memo_app', userId, sessionId })).state);
  console.log(`同じセッション（u1・s1）: ${await stateOf('u1', 's1')}`);
  console.log(`別のセッション（u1・s2）: ${await stateOf('u1', 's2')}`);
  console.log(`別のユーザー（u2・s3）: ${await stateOf('u2', 's3')}`);
  process.exit(0);
}

if (mode === 'template') {
  const session = createSession({ id: 's1', appName: 'memo_app', state: { city: '東京', tags: ['雨', '冬'], 'user:name': 'タロウ' } });
  const templates = ['{city}の天気', '{user:name}さん', '{tags}', '[{memo?}]', '${city}', '{"city": "京都"}'];
  for (const template of templates) {
    console.log(`${template} → ${await injectSessionState(template, new ReadonlyContext({ session }))}`);
  }
  const model = new ScriptedLlm({ responses: [say('はい')] });
  const runner = new InMemoryRunner({ agent: new LlmAgent({ name: 'memo_agent', model, instruction: 'メモ: {memo}' }), appName: 'memo_app' });
  await runner.sessionService.createSession({ appName: 'memo_app', userId: 'u1', sessionId: 's1' });
  try {
    for await (const event of runner.runAsync({ userId: 'u1', sessionId: 's1', newMessage: user('こんにちは') })) {
      console.log(describe(event));
    }
  } catch (error) {
    console.log(`「メモ: {memo}」のエージェント → ${(error as Error).name}: ${(error as Error).message}`);
    console.log(`  モデルを呼んだ回数: ${model.requests.length}`);
  }
  process.exit(0);
}

if (mode === 'output') {
  const sessionService = new InMemorySessionService();
  await sessionService.createSession({ appName: 'trip_app', userId: 'u1', sessionId: 's1' });
  const picker = new LlmAgent({ name: 'picker', model: new ScriptedLlm({ responses: [say('京都')] }), outputKey: 'city' });
  const guideModel = new ScriptedLlm({ responses: [say('まず清水寺へ。')] });
  const guide = new LlmAgent({ name: 'guide', model: guideModel, instruction: '{city}の見どころを答える。' });
  for (const agent of [picker, guide]) {
    const runner = new Runner({ appName: 'trip_app', agent, sessionService });
    for await (const event of runner.runAsync({ userId: 'u1', sessionId: 's1', newMessage: user('おすすめは？') })) {
      console.log(`${event.author}: ${describe(event)}  stateDelta: ${json(event.actions.stateDelta)}`);
    }
  }
  console.log(`guide の指示文: 「${guideModel.requests[0]!.config!.systemInstruction}」`);
  process.exit(0);
}

// claude: セッション s1 で名前を覚えさせ、出来事の無い新しいセッション s2 で聞く
let llmCalls = 0;
const runCommand: RunCommand = async (command, args, options) => {
  llmCalls++;
  const system = args[args.indexOf('--system-prompt') + 1]!;
  console.log(`  （claude を起動: ${llmCalls} 回目。指示文の 1 行目「${system.split('\n')[0]}」）`);
  return execCommand(command, args, options);
};
const saveName = new FunctionTool({
  name: 'save_name',
  description: 'ユーザーの名前を覚える。',
  parameters: z.object({ name: z.string().describe('ユーザーの名前。敬称は付けない') }),
  execute: ({ name }, toolContext) => {
    toolContext!.state.set('user:name', name);
    return { saved: name };
  },
});
const agent = new LlmAgent({
  name: 'memo_agent',
  model: new ClaudeCliLlm({ model: 'haiku', runCommand }),
  instruction: 'ユーザーの名前: {user:name?}\n名前を教わったら、save_name で覚えてから答える。日本語で、1 文で短く答える。',
  tools: [saveName],
});
const runner = new InMemoryRunner({ agent, appName: 'memo_app' });
for (const [sessionId, text] of [['s1', '私の名前はタロウです。'], ['s2', '私の名前は何ですか？']] as const) {
  const session = await runner.sessionService.createSession({ appName: 'memo_app', userId: 'u1', sessionId });
  console.log(`セッション ${sessionId}（はじめの events ${session.events.length} 個・state ${json(session.state)}）質問「${text}」`);
  for await (const event of runner.runAsync({ userId: 'u1', sessionId, newMessage: user(text) })) {
    console.log(`  ${event.author}: ${describe(event)}  stateDelta: ${json(event.actions.stateDelta)}`);
  }
}
console.log(`終わり（claude を起動したのは ${llmCalls} 回）`);
