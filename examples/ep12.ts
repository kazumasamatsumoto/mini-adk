// 第 12 回の実行例: 1 回の実行の箱 InvocationContext と、道具の呼び出しごとに作る Context（ToolContext）。
// 実行: npm run ep12 -- <場合>
//   boxes … 同時に動いた 2 つの道具の toolContext を比べる（何が別々で、何が同じか）
//   reuse … もし Context を 1 つだけ作って、2 つの道具で使い回したら（比べるために、手で作る）
//   stop … 道具が invocationContext.endInvocation を true にすると、どこで止まるか
//   copy … 1 つの箱で 2 人のエージェントを続けて回す。写しになるもの・分け合うもの
//   claude … 手元の claude コマンドで。道具が、モデルに教えていない質問の原文とユーザーの id を、文脈から読む（claude を 2 回くらい起動する）
import { z } from 'zod';
import { ClaudeCliLlm, Context, FunctionTool, InMemoryRunner, InvocationContext, LlmAgent, ScriptedLlm, createRunConfig, createSession } from '../src/index.ts';
import type { Content, Event, LlmResponse, RunCommand, ToolContext } from '../src/index.ts';
import { execCommand } from '../src/models/claude_cli_llm.ts';

const mode = process.argv[2] ?? 'boxes';
const user = (text: string): Content => ({ role: 'user', parts: [{ text }] });
const say = (text: string): LlmResponse => ({ content: { role: 'model', parts: [{ text }] } });
const call = (...names: string[]): LlmResponse => ({
  content: { role: 'model', parts: names.map((name, i) => ({ functionCall: { id: `call_${i + 1}`, name, args: {} } })) },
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

if (mode === 'boxes') {
  const seen: ToolContext[] = [];
  const tool = (name: string, value: string) =>
    new FunctionTool({
      name,
      description: name,
      execute: (_args, toolContext) => {
        seen.push(toolContext!);
        toolContext!.state.set(name, value);
      },
    });
  const model = new ScriptedLlm({ responses: [call('weather', 'news'), say('はい')] });
  const agent = new LlmAgent({ name: 'guide', model, tools: [tool('weather', '晴れ'), tool('news', '花火大会')] });
  const runner = new InMemoryRunner({ agent, appName: 'guide_app' });
  await runner.sessionService.createSession({ appName: 'guide_app', userId: 'u1', sessionId: 's1' });
  for await (const _event of runner.runAsync({ userId: 'u1', sessionId: 's1', newMessage: user('今日の東京は？') })) {
    // 出来事は流すだけ
  }
  const [a, b] = seen as [ToolContext, ToolContext];
  console.log('道具             weather / news');
  console.log(`functionCallId   ${a.functionCallId} / ${b.functionCallId}`);
  console.log(`stateDelta       ${json(a.actions.stateDelta)} / ${json(b.actions.stateDelta)}`);
  console.log(`userContent      ${a.userContent?.parts?.[0]?.text} / ${b.userContent?.parts?.[0]?.text}`);
  console.log(`agentName        ${a.agentName} / ${b.agentName}`);
  console.log(`userId           ${a.userId} / ${b.userId}`);
  console.log(`toolContext は同じもの？         ${a === b}`);
  console.log(`actions は同じもの？             ${a.actions === b.actions}`);
  console.log(`invocationContext は同じもの？   ${a.invocationContext === b.invocationContext}`);
  process.exit(0);
}

if (mode === 'reuse') {
  const tool = (name: string) =>
    new FunctionTool({
      name,
      description: name,
      execute: (_args, toolContext) => {
        // 自分の呼び出しの id を添えて、申し送りを書く
        toolContext!.actions.stateDelta[`todo:${toolContext!.functionCallId}`] = `${name} から`;
      },
    });
  const tools = [tool('weather'), tool('news')];
  const invocationContext = new InvocationContext({ invocationId: 'e-1', session: createSession({ id: 's1', appName: 'guide_app', userId: 'u1' }) });

  const shared = new Context({ invocationContext, functionCallId: 'call_1' });
  for (const t of tools) await t.runAsync({ args: {}, toolContext: shared });
  console.log('1 つの Context を使い回す');
  console.log(`  stateDelta: ${json(shared.actions.stateDelta)}`);

  console.log('呼び出しごとに new Context');
  for (const [i, t] of tools.entries()) {
    const toolContext = new Context({ invocationContext, functionCallId: `call_${i + 1}` });
    await t.runAsync({ args: {}, toolContext });
    console.log(`  ${t.name} の stateDelta: ${json(toolContext.actions.stateDelta)}`);
  }
  process.exit(0);
}

if (mode === 'stop') {
  for (const stop of [false, true]) {
    const save = new FunctionTool({
      name: 'save',
      description: 'しまう',
      execute: (_args, toolContext) => {
        toolContext!.invocationContext.endInvocation = stop;
        return 'しまった';
      },
    });
    const model = new ScriptedLlm({ responses: [call('save'), say('しまいました。')] });
    const runner = new InMemoryRunner({ agent: new LlmAgent({ name: 'guide', model, tools: [save] }), appName: 'guide_app' });
    await runner.sessionService.createSession({ appName: 'guide_app', userId: 'u1', sessionId: 's1' });
    console.log(`endInvocation = ${stop}`);
    for await (const event of runner.runAsync({ userId: 'u1', sessionId: 's1', newMessage: user('しまって') })) {
      console.log(`  ${event.author}: ${describe(event)}`);
    }
    console.log(`  モデルを呼んだ回数: ${model.requests.length}`);
  }
  process.exit(0);
}

if (mode === 'copy') {
  let box: InvocationContext | undefined;
  const save = new FunctionTool({
    name: 'save',
    description: 'しまう',
    execute: (_args, toolContext) => {
      box = toolContext!.invocationContext;
      box.endInvocation = true;
    },
  });
  const first = new LlmAgent({ name: 'first', model: new ScriptedLlm({ responses: [call('save')] }), tools: [save] });
  const second = new LlmAgent({ name: 'second', model: new ScriptedLlm({ responses: [say('続きです。'), say('来ない')] }) });
  // 本物でも Runner がするように、呼ぶ側の箱を 1 つ作る。モデルを呼べるのは、2 人あわせて 2 回まで
  const parent = new InvocationContext({
    invocationId: 'e-1',
    session: createSession({ id: 's1', appName: 'guide_app', userId: 'u1' }),
    runConfig: createRunConfig({ maxLlmCalls: 2 }),
  });
  for await (const event of first.runAsync(parent)) console.log(`${event.author}: ${describe(event)}`);
  console.log(`  箱は同じもの？ ${box === parent}　session は同じもの？ ${box!.session === parent.session}`);
  console.log(`  agent: 呼ぶ側 ${parent.agent?.name ?? '（無い）'}・first の箱 ${box!.agent?.name}`);
  console.log(`  endInvocation: 呼ぶ側 ${parent.endInvocation}・first の箱 ${box!.endInvocation}`);
  for (let i = 0; i < 2; i++) {
    for await (const event of second.runAsync(parent)) console.log(`${event.author}: ${describe(event)}`);
  }
  process.exit(0);
}

// claude: 引き継ぎの道具。引数は 1 つも無い。質問の原文とユーザーの id は、モデルにきかずに、文脈から読む
let llmCalls = 0;
const runCommand: RunCommand = async (command, args, options) => {
  llmCalls++;
  console.log(`  （claude を起動: ${llmCalls} 回目。渡した文字の中に「taro-001」は ${args.join('\n').includes('taro-001') ? 'ある' : '無い'}）`);
  return execCommand(command, args, options);
};
const handOver = new FunctionTool({
  name: 'hand_over',
  description: '担当者に引き継ぐ。返金や解約のように、自分で決められない相談のときに使う。',
  parameters: z.object({}),
  execute: (_args, toolContext) => {
    const ticket = {
      id: toolContext!.functionCallId,
      userId: toolContext!.userId,
      question: toolContext!.userContent?.parts?.[0]?.text,
      from: toolContext!.agentName,
    };
    console.log('  引き継ぎの票:');
    for (const [key, value] of Object.entries(ticket)) console.log(`    ${key}: ${value}`);
    return { status: '引き継ぎました' };
  },
});
const agent = new LlmAgent({
  name: 'support_agent',
  model: new ClaudeCliLlm({ model: 'haiku', runCommand }),
  instruction: 'お店の相談係。自分で決められない相談は、hand_over で担当者に引き継いでから答える。日本語で、1 文で短く答える。',
  tools: [handOver],
});
const runner = new InMemoryRunner({ agent, appName: 'support_app' });
await runner.sessionService.createSession({ appName: 'support_app', userId: 'taro-001', sessionId: 's1' });
for await (const event of runner.runAsync({ userId: 'taro-001', sessionId: 's1', newMessage: user('先週買った傘が折れていました。返金できますか？') })) {
  console.log(`  ${event.author}: ${describe(event)}`);
}
console.log(`終わり（claude を起動したのは ${llmCalls} 回）`);
