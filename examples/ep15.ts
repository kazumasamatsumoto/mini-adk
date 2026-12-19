// 第 15 回の実行例: SequentialAgent・ParallelAgent・LoopAgent。
// 実行: npm run ep15 -- <場合>
//   seq … 順に。書く係 → 見る係。後の係は、前の係の答えを {draft}（outputKey）と For context: で読む
//   parallel … 同時に。2 人の係は別々の枝（branch）で動き、兄弟の途中の発言を読まない。後に置いた係は、両方を読む
//   time … 0.3 秒かかる偽物のモデルを 2 人。順に回すのと、同時に回すのとで、かかった時間を比べる
//   loop … 繰り返し。見る係が exit_loop を呼ぶと止まる
//   max … 止める道具が無ければ、maxIterations 周で止まる
//   claude … 手元の claude コマンドで。案を 2 人が同時に出し、書く係と見る係が、良くなるまで繰り返す（claude を 4〜8 回起動する）
import {
  ClaudeCliLlm,
  EXIT_LOOP,
  FunctionTool,
  InMemoryRunner,
  LlmAgent,
  LoopAgent,
  ParallelAgent,
  ScriptedLlm,
  SequentialAgent,
} from '../src/index.ts';
import type { BaseAgent, Content, Event, LlmAgentConfig, LlmRequest, LlmResponse, RunCommand } from '../src/index.ts';
import { execCommand } from '../src/models/claude_cli_llm.ts';
import { z } from 'zod';

const mode = process.argv[2] ?? 'seq';
const user = (text: string): Content => ({ role: 'user', parts: [{ text }] });
const say = (text: string): LlmResponse => ({ content: { role: 'model', parts: [{ text }] } });
const call = (name: string, args: Record<string, unknown> = {}): LlmResponse => ({
  content: { role: 'model', parts: [{ functionCall: { id: 'call_1', name, args } }] },
});
const json = (value: unknown) => JSON.stringify(value);

/** 出来事の中身を 1 行に。枝と、actions の escalate・skipSummarization も出す */
const describe = (event: Event): string => {
  if (event.errorCode) return `エラー ${event.errorCode}: ${event.errorMessage}`;
  const body = (event.content?.parts ?? [])
    .map((part) => {
      if (part.functionCall) return `［関数呼び出し ${part.functionCall.name} ${json(part.functionCall.args ?? {})}］`;
      if (part.functionResponse) return `［関数の結果 ${json(part.functionResponse.response)}］`;
      return part.text ?? '';
    })
    .join('');
  const flags = [
    event.branch ? `branch=${event.branch}` : '',
    event.actions.escalate ? 'escalate' : '',
    event.actions.skipSummarization ? 'skipSummarization' : '',
  ].filter(Boolean);
  return flags.length > 0 ? `${body}　（${flags.join('・')}）` : body;
};

/** 台本のモデルを持つエージェント */
const scripted = (name: string, responses: LlmResponse[], config: Partial<LlmAgentConfig> = {}) =>
  new LlmAgent({ name, model: new ScriptedLlm({ responses }), ...config });
const requestsOf = (agent: LlmAgent) => (agent.model as ScriptedLlm).requests;
const contentsOf = (request: LlmRequest | undefined) =>
  (request?.contents ?? []).map((content) => `${content.role}: ${(content.parts ?? []).map((part) => part.text ?? (part.functionCall ? '［関数呼び出し］' : '［関数の結果］')).join(' / ')}`);

/** 根のエージェントを Runner で回す。出来事は 1 行ずつ出す */
async function ask(root: BaseAgent, question: string, show = true) {
  const runner = new InMemoryRunner({ agent: root, appName: 'copy_app' });
  await runner.sessionService.createSession({ appName: 'copy_app', userId: 'u1', sessionId: 's1' });
  console.log(`質問: ${question}`);
  for await (const event of runner.runAsync({ userId: 'u1', sessionId: 's1', newMessage: user(question) })) {
    if (show) console.log(`  ${event.author}: ${describe(event)}`);
  }
}

if (mode === 'seq') {
  const writer = scripted('writer', [say('秋の空、どこまでも青い。')], { outputKey: 'draft' });
  const reviewer = scripted('reviewer', [say('短くて、よい。')], { instruction: '見る係。下書きは「{draft}」。' });
  const pipeline = new SequentialAgent({ name: 'pipeline', subAgents: [writer, reviewer] });
  console.log(`pipeline の子: ${pipeline.subAgents.map((a) => a.name).join(' → ')}・pipeline にモデルはあるか: ${'model' in pipeline}`);
  await ask(pipeline, '秋の一言を書いて');
  console.log(`reviewer の指示文: ${requestsOf(reviewer)[0]?.config?.systemInstruction}`);
  console.log('reviewer の依頼の contents:');
  for (const line of contentsOf(requestsOf(reviewer)[0])) console.log(`  ${line}`);
  console.log(`モデルを呼んだ回数: writer ${requestsOf(writer).length}・reviewer ${requestsOf(reviewer).length}`);
  process.exit(0);
}

if (mode === 'parallel') {
  const lookup = new FunctionTool({ name: 'lookup', description: '季語を調べる', parameters: z.object({}), execute: () => '秋の季語: 月・紅葉' });
  const ideaA = scripted('idea_a', [call('lookup'), say('A 案: 月を見上げる夜')], { tools: [lookup] });
  const ideaB = scripted('idea_b', [say('B 案: 紅葉の道を歩く')]);
  const judge = scripted('judge', [say('A 案にする')]);
  const ideas = new ParallelAgent({ name: 'ideas', subAgents: [ideaA, ideaB] });
  await ask(new SequentialAgent({ name: 'pipeline', subAgents: [ideas, judge] }), '秋の案を出して');
  for (const [agent, nth] of [[ideaA, 1], [ideaB, 0], [judge, 0]] as const) {
    console.log(`${agent.name} の ${nth + 1} 回目の依頼の contents:`);
    for (const line of contentsOf(requestsOf(agent)[nth])) console.log(`  ${line}`);
  }
  process.exit(0);
}

if (mode === 'time') {
  /** 0.3 秒待ってから答える偽物のモデル。始まりと終わりの時刻を残す */
  class SlowLlm extends ScriptedLlm {
    readonly who: string;
    constructor(who: string) {
      super({ responses: [say(`${who} の答え`)] });
      this.who = who;
    }
    override async *generateContentAsync(llmRequest: LlmRequest): AsyncGenerator<LlmResponse, void> {
      console.log(`  ${this.who} のモデル: 始まり`);
      await new Promise((resolve) => setTimeout(resolve, 300));
      console.log(`  ${this.who} のモデル: 終わり`);
      yield* super.generateContentAsync(llmRequest);
    }
  }
  const slow = (name: string) => new LlmAgent({ name, model: new SlowLlm(name) });
  for (const make of [
    () => new SequentialAgent({ name: 'seq', subAgents: [slow('a'), slow('b')] }),
    () => new ParallelAgent({ name: 'par', subAgents: [slow('a'), slow('b')] }),
  ]) {
    const root = make();
    const start = performance.now();
    await ask(root, `${root.constructor.name} で 2 人に聞く`, false);
    console.log(`  かかった時間: ${Math.round((performance.now() - start) / 10) * 10} ms`);
  }
  process.exit(0);
}

if (mode === 'loop') {
  const writer = scripted('writer', [say('秋の空、どこまでも青く澄みわたる。'), say('秋の空、青い。')]);
  const critic = scripted('critic', [say('長い。10 文字くらいに。'), call('exit_loop')], {
    instruction: '短ければ exit_loop を呼ぶ。長ければ、直し方を 1 文で言う。',
    tools: [EXIT_LOOP],
  });
  const loop = new LoopAgent({ name: 'polish', subAgents: [writer, critic], maxIterations: 5 });
  await ask(loop, '秋の一言を書いて');
  console.log(`モデルを呼んだ回数: writer ${requestsOf(writer).length}・critic ${requestsOf(critic).length}（maxIterations は ${loop.maxIterations}）`);
  console.log('writer の 2 回目の依頼の contents:');
  for (const line of contentsOf(requestsOf(writer)[1])) console.log(`  ${line}`);
  process.exit(0);
}

if (mode === 'max') {
  const writer = scripted('writer', [say('1 周目'), say('2 周目'), say('3 周目')]);
  const loop = new LoopAgent({ name: 'polish', subAgents: [writer], maxIterations: 2 });
  await ask(loop, '書いて');
  console.log(`モデルを呼んだ回数: writer ${requestsOf(writer).length}（maxIterations は ${loop.maxIterations}）`);
  console.log(`maxIterations を渡さないとき: ${new LoopAgent({ name: 'forever' }).maxIterations}（Number.MAX_SAFE_INTEGER）`);
  process.exit(0);
}

// claude: 案を 2 人が同時に出し（ParallelAgent）、書く係と見る係が、良くなるまで繰り返す（LoopAgent）。全体は SequentialAgent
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
const ideaSeason = new LlmAgent({
  name: 'idea_season',
  model: model('idea_season'),
  instruction: '本屋のポスターの、ひとことの案を 1 つ出す。季節（秋）の言葉を使う。日本語で 1 文だけ。',
});
const ideaReader = new LlmAgent({
  name: 'idea_reader',
  model: model('idea_reader'),
  instruction: '本屋のポスターの、ひとことの案を 1 つ出す。読む人の気持ちを書く。日本語で 1 文だけ。',
});
const writer = new LlmAgent({
  name: 'writer',
  model: model('writer'),
  instruction: 'ここまでの案と指摘を読み、本屋のポスターのひとことを 1 つだけ書く。日本語で 20 文字以内。ひとことだけを答える。',
});
const critic = new LlmAgent({
  name: 'critic',
  model: model('critic'),
  instruction:
    '直前の writer のひとことを見る。20 文字以内で、「秋」と「本」の両方の字を含むなら、exit_loop を呼ぶ（文章は書かない）。' +
    'そうでなければ、直し方を日本語の 1 文で言う。',
  tools: [EXIT_LOOP],
});
const root = new SequentialAgent({
  name: 'poster',
  subAgents: [
    new ParallelAgent({ name: 'ideas', subAgents: [ideaSeason, ideaReader] }),
    new LoopAgent({ name: 'polish', subAgents: [writer, critic], maxIterations: 3 }),
  ],
});
await ask(root, '本屋の秋のポスターに載せる、ひとことを作って');
console.log(`終わり（claude を起動したのは ${llmCalls} 回）`);
