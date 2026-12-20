// 第 16 回の実行例: AgentTool（エージェントを道具にする）。
// 実行: npm run ep16 -- <場合>
//   declare … 包んだエージェントから、関数の宣言ができる（名前・説明・引数 request）
//   call … 親の係が、訳す係を道具として呼ぶ。訳す係に届いた依頼と、親のセッションに残った出来事を見る
//   state … 親の state が子に写る（temp: は写らない）。子が書いた state が親に戻る（temp: は戻らない）
//   claude … 手元の claude コマンドで。親の係と訳す係の両方を claude にする（claude を 3 回くらい起動する）
import { AgentTool, ClaudeCliLlm, FunctionTool, InMemoryRunner, LlmAgent, ScriptedLlm } from '../src/index.ts';
import type { BaseAgent, Content, Event, LlmAgentConfig, LlmRequest, LlmResponse, RunCommand } from '../src/index.ts';
import { execCommand } from '../src/models/claude_cli_llm.ts';
import { z } from 'zod';

const mode = process.argv[2] ?? 'call';
const user = (text: string): Content => ({ role: 'user', parts: [{ text }] });
const say = (text: string): LlmResponse => ({ content: { role: 'model', parts: [{ text }] } });
const call = (name: string, args: Record<string, unknown> = {}): LlmResponse => ({
  content: { role: 'model', parts: [{ functionCall: { id: 'call_1', name, args } }] },
});
const json = (value: unknown) => JSON.stringify(value);

/** 出来事の中身を 1 行に。stateDelta があれば、それも出す */
const describe = (event: Event): string => {
  if (event.errorCode) return `エラー ${event.errorCode}: ${event.errorMessage}`;
  const body = (event.content?.parts ?? [])
    .map((part) => {
      if (part.functionCall) return `［関数呼び出し ${part.functionCall.name} ${json(part.functionCall.args ?? {})}］`;
      if (part.functionResponse) return `［関数の結果 ${json(part.functionResponse.response)}］`;
      return part.text ?? '';
    })
    .join('');
  const delta = Object.keys(event.actions.stateDelta).length > 0 ? `　（stateDelta ${json(event.actions.stateDelta)}）` : '';
  return `${body}${delta}`;
};

/** 台本のモデルを持つエージェント */
const scripted = (name: string, responses: LlmResponse[], config: Partial<LlmAgentConfig> = {}) =>
  new LlmAgent({ name, model: new ScriptedLlm({ responses }), ...config });
const requestsOf = (agent: LlmAgent) => (agent.model as ScriptedLlm).requests;
const contentsOf = (request: LlmRequest | undefined) =>
  (request?.contents ?? []).map((content) => `${content.role}: ${(content.parts ?? []).map((part) => part.text ?? (part.functionCall ? '［関数呼び出し］' : `［関数の結果 ${json(part.functionResponse?.response)}］`)).join(' / ')}`);

/** 根のエージェントを Runner で回す。出来事は 1 行ずつ出す。最後に親のセッションを返す */
async function ask(root: BaseAgent, question: string, state?: Record<string, unknown>) {
  const runner = new InMemoryRunner({ agent: root, appName: 'book_app' });
  await runner.sessionService.createSession({ appName: 'book_app', userId: 'u1', sessionId: 's1', state });
  console.log(`質問: ${question}`);
  for await (const event of runner.runAsync({ userId: 'u1', sessionId: 's1', newMessage: user(question) })) {
    console.log(`  ${event.author}: ${describe(event)}`);
  }
  return (await runner.sessionService.getSession({ appName: 'book_app', userId: 'u1', sessionId: 's1' }))!;
}

if (mode === 'declare') {
  const translator = scripted('translator', [], { description: '日本語の文を、英語に訳す' });
  const tool = new AgentTool({ agent: translator });
  console.log(`道具の名前: ${tool.name}`);
  console.log(`道具の説明: ${tool.description}`);
  console.log('関数の宣言:');
  console.log(JSON.stringify(tool._getDeclaration(), null, 2));
  process.exit(0);
}

if (mode === 'call') {
  const translator = scripted('translator', [say('Autumn is a good season for reading.')], {
    description: '日本語の文を、英語に訳す',
  });
  const host = scripted('host', [call('translator', { request: '秋は読書の季節です' }), say('英語では「Autumn is a good season for reading.」です。')], {
    tools: [new AgentTool({ agent: translator })],
  });
  const session = await ask(host, '「秋は読書の季節です」を英語にして');
  console.log('translator に届いた依頼の contents:');
  for (const line of contentsOf(requestsOf(translator)[0])) console.log(`  ${line}`);
  console.log('host の 2 回目の依頼の contents:');
  for (const line of contentsOf(requestsOf(host)[1])) console.log(`  ${line}`);
  console.log(`親のセッションの出来事の author: ${session.events.map((e) => e.author).join(' → ')}`);
  console.log(`モデルを呼んだ回数: host ${requestsOf(host).length}・translator ${requestsOf(translator).length}`);
  process.exit(0);
}

if (mode === 'state') {
  // 親の道具 mark が temp: に書いてから、keeper を呼ぶ。keeper の道具 save_word は、ふつうのキーと temp: の両方に書く
  const mark = new FunctionTool({
    name: 'mark',
    description: '下書きを置く',
    execute: async (_args, toolContext) => {
      toolContext!.state.set('temp:draft', '親の下書き');
      return 'marked';
    },
  });
  const save = new FunctionTool({
    name: 'save_word',
    description: '言葉を覚える',
    parameters: z.object({ word: z.string() }),
    execute: async ({ word }, toolContext) => {
      toolContext!.state.set('word', word);
      toolContext!.state.set('temp:note', '子のメモ');
      return 'saved';
    },
  });
  const keeper = scripted('keeper', [call('save_word', { word: '月' }), say('「月」を覚えました。')], {
    instruction: '話題は {topic}。',
    tools: [save],
    beforeModelCallback: ({ context }) => {
      if (requestsOf(keeper).length === 0) console.log(`  （keeper のセッションの state: ${json(context.session.state)}）`);
    },
  });
  const host = scripted('host', [call('mark'), call('keeper', { request: '季語を 1 つ覚えて' }), say('覚えました。')], {
    tools: [mark, new AgentTool({ agent: keeper })],
    beforeToolCallback: ({ tool, context }) => {
      if (tool.name === 'keeper') console.log(`  （host の state・keeper を呼ぶ前: ${json(context.state.toRecord())}）`);
    },
  });
  const session = await ask(host, '季語を 1 つ覚えて', { topic: '秋' });
  console.log(`keeper の指示文: ${requestsOf(keeper)[0]?.config?.systemInstruction}`);
  console.log(`親のセッションの state: ${json(session.state)}`);
  process.exit(0);
}

// claude: 親の係（host）が、訳す係（translator）を道具として呼ぶ。2 人とも、モデルは手元の claude
const t0 = performance.now();
const sec = () => `${((performance.now() - t0) / 1000).toFixed(1)} 秒`;
let llmCalls = 0;
const model = (name: string) => {
  const runCommand: RunCommand = async (command, args, options) => {
    const n = ++llmCalls;
    console.log(`  （claude を起動: ${n} 回目・${name}・${sec()}）`);
    try {
      return await execCommand(command, args, options);
    } finally {
      console.log(`  （claude が終わった: ${n} 回目・${name}・${sec()}）`);
    }
  };
  return new ClaudeCliLlm({ model: 'haiku', runCommand });
};
const translator = new LlmAgent({
  name: 'translator',
  description: '日本語の文を、自然な英語に訳す',
  model: model('translator'),
  instruction: '渡された日本語の文を、自然な英語 1 文に訳す。訳文だけを答える。',
  beforeModelCallback: ({ request }) => {
    console.log('  translator に届いた依頼の contents:');
    for (const line of contentsOf(request)) console.log(`    ${line}`);
  },
});
const host = new LlmAgent({
  name: 'host',
  model: model('host'),
  instruction: '本屋の店員。英語にする必要があるときは、自分で訳さず、必ず translator を呼ぶ。最後に、訳を日本語で短く紹介する。',
  tools: [new AgentTool({ agent: translator })],
});
await ask(host, '「秋は、読書にいちばんいい季節です」を英語にして');
console.log(`終わり（claude を起動したのは ${llmCalls} 回）`);
