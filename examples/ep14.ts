// 第 14 回の実行例: サブエージェントと transfer_to_agent。
// 実行: npm run ep14 -- <場合>
//   tree … 木を作ると、親・根・移せる相手はどうなるか
//   request … 受付の依頼に、何が足されるか（指示文の終わりと、transfer_to_agent の宣言）
//   transfer … 受付が transfer_to_agent を呼ぶと、誰が、どの順で答えるか。担当の依頼には何が入るか
//   next … 次の質問は誰が受けるか（disallowTransferToParent のあり・なし）
//   claude … 手元の claude コマンドで。受付 → 配送の係、次の質問で 配送の係 → 支払いの係（claude を 4 回くらい起動する）
import { ClaudeCliLlm, InMemoryRunner, LlmAgent, ScriptedLlm, getTransferTargets } from '../src/index.ts';
import type { BaseAgent, Content, Event, LlmAgentConfig, LlmResponse, RunCommand } from '../src/index.ts';
import { execCommand } from '../src/models/claude_cli_llm.ts';

const mode = process.argv[2] ?? 'tree';
const user = (text: string): Content => ({ role: 'user', parts: [{ text }] });
const say = (text: string): LlmResponse => ({ content: { role: 'model', parts: [{ text }] } });
const transfer = (agentName: string): LlmResponse => ({
  content: { role: 'model', parts: [{ functionCall: { id: 'call_1', name: 'transfer_to_agent', args: { agent_name: agentName } } }] },
});
const json = (value: unknown) => JSON.stringify(value);

/** 出来事の中身を 1 行に */
const describe = (event: Event): string => {
  if (event.errorCode) return `エラー ${event.errorCode}: ${event.errorMessage}`;
  const body = (event.content?.parts ?? [])
    .map((part) => {
      if (part.functionCall) return `［関数呼び出し ${part.functionCall.name} ${json(part.functionCall.args)}］`;
      if (part.functionResponse) return `［関数の結果 ${json(part.functionResponse.response)}］`;
      return part.text ?? '';
    })
    .join('');
  return event.actions.transferToAgent ? `${body}　actions.transferToAgent = ${event.actions.transferToAgent}` : body;
};

/** 台本のモデルを持つエージェント */
const scripted = (name: string, description: string, responses: LlmResponse[], config: Partial<LlmAgentConfig> = {}) =>
  new LlmAgent({ name, description, model: new ScriptedLlm({ responses }), ...config });
const requestsOf = (agent: LlmAgent) => (agent.model as ScriptedLlm).requests;

/** 根のエージェントを Runner で回し、質問を前から順にする。出来事は 1 行ずつ出す */
async function ask(root: BaseAgent, questions: string[]) {
  const runner = new InMemoryRunner({ agent: root, appName: 'shop_app' });
  await runner.sessionService.createSession({ appName: 'shop_app', userId: 'u1', sessionId: 's1' });
  for (const question of questions) {
    console.log(`質問: ${question}`);
    for await (const event of runner.runAsync({ userId: 'u1', sessionId: 's1', newMessage: user(question) })) {
      console.log(`  ${event.author}: ${describe(event)}`);
    }
  }
}

if (mode === 'tree') {
  const shipping = scripted('shipping', '注文の配送を答える係', []);
  const billing = scripted('billing', '支払い方法を変える係', []);
  const reception = scripted('reception', 'お店の受付', [], { subAgents: [shipping, billing] });
  for (const agent of [reception, shipping, billing]) {
    console.log(
      `${agent.name.padEnd(9)} 親: ${(agent.parentAgent?.name ?? '-').padEnd(9)} 根: ${agent.rootAgent.name}` +
        `　移せる相手: ${getTransferTargets(agent).map((a) => a.name).join(', ')}`,
    );
  }
  console.log(`reception.findAgent('billing') === billing: ${reception.findAgent('billing') === billing}`);
  try {
    scripted('another', '別の受付', [], { subAgents: [shipping] });
  } catch (e) {
    console.log(`同じ shipping を、別の親にも渡す → ${(e as Error).message}`);
  }
  process.exit(0);
}

if (mode === 'request') {
  const reception = scripted('reception', 'お店の受付', [say('いらっしゃいませ')], {
    instruction: 'お店の受付。',
    subAgents: [scripted('shipping', '注文の配送を答える係', []), scripted('billing', '支払い方法を変える係', [])],
  });
  await ask(reception, ['こんにちは']);
  const request = requestsOf(reception)[0]!;
  console.log('--- 指示文（systemInstruction。空の行は省いた）');
  console.log(String(request.config?.systemInstruction).split('\n').filter((line) => line.trim() !== '').join('\n'));
  console.log('--- 関数の宣言');
  console.log(json(request.config?.tools?.[0]?.functionDeclarations?.[0]?.parameters));
  console.log(`--- toolsDict: ${Object.keys(request.toolsDict ?? {}).join(', ')}`);
  process.exit(0);
}

if (mode === 'transfer') {
  const shipping = scripted('shipping', '注文の配送を答える係', [say('明日の午前に届きます。')]);
  const billing = scripted('billing', '支払い方法を変える係', []);
  const reception = scripted('reception', 'お店の受付', [transfer('shipping'), say('（2 回目は呼ばれない）')], { subAgents: [shipping, billing] });
  await ask(reception, ['注文 A-102 は、いつ届きますか？']);
  console.log(`モデルを呼んだ回数: reception ${requestsOf(reception).length}・shipping ${requestsOf(shipping).length}・billing ${requestsOf(billing).length}`);
  console.log('shipping の依頼の contents:');
  for (const content of requestsOf(shipping)[0]!.contents) {
    console.log(`  ${content.role}: ${(content.parts ?? []).map((part) => part.text).join(' / ')}`);
  }
  process.exit(0);
}

if (mode === 'next') {
  for (const disallowTransferToParent of [false, true]) {
    console.log(`shipping の disallowTransferToParent: ${disallowTransferToParent}`);
    const shipping = scripted('shipping', '注文の配送を答える係', [say('明日の午前に届きます。'), say('時間は選べません。')], { disallowTransferToParent });
    const reception = scripted('reception', 'お店の受付', [transfer('shipping'), say('受付です。')], { subAgents: [shipping] });
    await ask(reception, ['注文 A-102 は、いつ届きますか？', '時間を選べますか？']);
    console.log(`  モデルを呼んだ回数: reception ${requestsOf(reception).length}・shipping ${requestsOf(shipping).length}`);
  }
  process.exit(0);
}

// claude: 受付が配送の係に移し、次の質問では、配送の係が支払いの係（兄弟）に移す
let llmCalls = 0;
const model = (name: string) => {
  const runCommand: RunCommand = async (command, args, options) => {
    llmCalls++;
    console.log(`  （claude を起動: ${llmCalls} 回目・${name} のモデル）`);
    return execCommand(command, args, options);
  };
  return new ClaudeCliLlm({ model: 'haiku', runCommand });
};
const shipping = new LlmAgent({
  name: 'shipping',
  description: '注文の配送（いつ届くか）を答える係',
  model: model('shipping'),
  instruction: 'お店の配送係。注文 A-102 は明日の午前に届く。配送のことだけを、日本語の 1 文で答える。',
});
const billing = new LlmAgent({
  name: 'billing',
  description: '支払い方法の変更を受ける係',
  model: model('billing'),
  instruction: 'お店の支払い係。支払い方法は、カード・振込・代引きに変えられる。日本語の 1 文で答える。',
});
const reception = new LlmAgent({
  name: 'reception',
  description: 'お店の受付',
  model: model('reception'),
  instruction: 'お店の受付。自分では答えず、質問に合う係に回す。',
  subAgents: [shipping, billing],
});
await ask(reception, ['注文 A-102 は、いつ届きますか？', '支払いを振込に変えたいです。']);
console.log(`終わり（claude を起動したのは ${llmCalls} 回）`);
