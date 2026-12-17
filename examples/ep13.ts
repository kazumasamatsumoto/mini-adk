// 第 13 回の実行例: モデルと道具の前後に割り込む、コールバック。
// 実行: npm run ep13 -- <場合>
//   order … 4 つのコールバックが、どの順に呼ばれるか
//   before … 前のコールバックが返したとき、モデルと道具は動くか。後のコールバックは呼ばれるか
//   rewrite … 何も返さずに、依頼と引数を書き換える
//   list … 配列で渡したとき、どこで止まるか
//   throw … 道具が投げたときと、コールバックが投げたとき
//   history … 前のコールバックで断った質問は、次の依頼に残るか
//   claude … 手元の claude コマンドで。前で断る・後で電話番号を隠す（claude を 2 回くらい起動する）
import { z } from 'zod';
import { ClaudeCliLlm, FunctionTool, InMemoryRunner, LlmAgent, ScriptedLlm } from '../src/index.ts';
import type {
  Content,
  Event,
  LlmAgentConfig,
  LlmResponse,
  RunCommand,
  SingleAfterToolCallback,
  SingleBeforeModelCallback,
} from '../src/index.ts';
import { execCommand } from '../src/models/claude_cli_llm.ts';

const mode = process.argv[2] ?? 'order';
const user = (text: string): Content => ({ role: 'user', parts: [{ text }] });
const say = (text: string): LlmResponse => ({ content: { role: 'model', parts: [{ text }] } });
const call = (name: string, args: Record<string, unknown> = {}): LlmResponse => ({
  content: { role: 'model', parts: [{ functionCall: { id: 'call_1', name, args } }] },
});
const json = (value: unknown) => JSON.stringify(value);

/** 出来事の中身を 1 行に */
const describe = (event: Event): string => {
  if (event.errorCode) return `エラー ${event.errorCode}: ${event.errorMessage}`;
  return (event.content?.parts ?? [])
    .map((part) => {
      if (part.functionCall) return `［関数呼び出し ${part.functionCall.name}］`;
      if (part.functionResponse) return `［関数の結果 ${json(part.functionResponse.response)}］`;
      return part.text ?? '';
    })
    .join('');
};

/** エージェントを作り、質問を前から順にする。出来事は 1 行ずつ出す */
async function ask(config: Omit<LlmAgentConfig, 'name'>, questions: string[] = ['？'], print = true) {
  const runner = new InMemoryRunner({ agent: new LlmAgent({ name: 'shop', ...config }), appName: 'shop_app' });
  await runner.sessionService.createSession({ appName: 'shop_app', userId: 'u1', sessionId: 's1' });
  for (const question of questions) {
    if (questions.length > 1) console.log(`質問: ${question}`);
    for await (const event of runner.runAsync({ userId: 'u1', sessionId: 's1', newMessage: user(question) })) {
      if (print) console.log(`  ${event.author}: ${describe(event)}`);
    }
  }
}

if (mode === 'order') {
  let n = 0;
  const log = (name: string) => console.log(`${++n}. ${name}`);
  const search = new FunctionTool({ name: 'search', description: '探す', execute: () => log('      道具 search が動く') });
  await ask(
    {
      model: new ScriptedLlm({ responses: [call('search'), say('見つかりました。')] }),
      tools: [search],
      beforeModelCallback: () => log('beforeModelCallback'),
      afterModelCallback: ({ response }) => log(`afterModelCallback（${response.content?.parts?.[0]?.functionCall ? '関数呼び出し' : '文章'}）`),
      beforeToolCallback: () => log('   beforeToolCallback'),
      afterToolCallback: () => log('   afterToolCallback'),
    },
    ['？'],
    false,
  );
  process.exit(0);
}

if (mode === 'before') {
  let after = 0;
  let ran = 0;
  console.log('beforeModelCallback が返事を返す');
  const first = new ScriptedLlm({ responses: [] });
  await ask({ model: first, beforeModelCallback: () => say('ただいま準備中です。'), afterModelCallback: () => void after++ });
  console.log(`  モデルを呼んだ回数: ${first.requests.length}　afterModelCallback: ${after} 回`);

  console.log('beforeToolCallback が結果を返す');
  const search = new FunctionTool({ name: 'search', description: '探す', execute: () => ran++ });
  await ask({
    model: new ScriptedLlm({ responses: [call('search'), say('3 件ありました。')] }),
    tools: [search],
    beforeToolCallback: () => ({ count: 3 }),
    afterToolCallback: () => void after++,
  });
  console.log(`  道具を動かした回数: ${ran}　afterToolCallback: ${after} 回`);
  process.exit(0);
}

if (mode === 'rewrite') {
  const search = new FunctionTool({
    name: 'search',
    description: '探す',
    execute: (args) => {
      console.log(`  道具に届いた引数: ${json(args)}`);
      return { count: 3 };
    },
  });
  const model = new ScriptedLlm({ responses: [call('search', { word: '傘', limit: 9999 }), say('ありました。')] });
  await ask({
    model,
    tools: [search],
    beforeModelCallback: ({ request }) => {
      request.contents.push(user('（税込みの値段で答える）'));
    },
    beforeToolCallback: ({ args }) => {
      args['limit'] = Math.min(Number(args['limit']), 10);
    },
  });
  console.log(`  1 回目の依頼の contents: ${json(model.requests[0]!.contents.map((content) => content.parts?.[0]?.text))}`);
  process.exit(0);
}

if (mode === 'list') {
  const callback = (name: string, answer?: LlmResponse) => () => {
    console.log(`  ${name} が呼ばれた → ${answer ? '返事を返す' : '何も返さない'}`);
    return answer;
  };
  await ask({
    model: new ScriptedLlm({ responses: [say('モデルの答え')] }),
    beforeModelCallback: [callback('1 つ目'), callback('2 つ目', say('2 つ目の答え')), callback('3 つ目')],
  });
  process.exit(0);
}

if (mode === 'throw') {
  const fail = () => {
    throw new Error('在庫の係につながらない');
  };
  const search = (execute: () => unknown) => new FunctionTool({ name: 'search', description: '探す', execute });
  console.log('道具が投げる');
  await ask({ model: new ScriptedLlm({ responses: [call('search'), say('今は調べられません。')] }), tools: [search(fail)] });
  console.log('beforeToolCallback が投げる');
  await ask({
    model: new ScriptedLlm({ responses: [call('search'), say('今は調べられません。')] }),
    tools: [search(() => 'ok')],
    beforeToolCallback: fail,
  });
  process.exit(0);
}

/** 数字が 16 桁並んでいたら、カード番号とみなす */
const CARD = /\d{4}-\d{4}-\d{4}-\d{4}/g;

/** 今の質問にカード番号があれば、モデルに渡さずに断る */
const refuseCard: SingleBeforeModelCallback = ({ context }) => {
  const question = context.userContent?.parts?.[0]?.text ?? '';
  if (question.search(CARD) >= 0) {
    return say('カード番号は書かないでください。');
  }
};

/** 依頼に入っている文章の、カード番号を伏せる。何も返さない */
const maskCard: SingleBeforeModelCallback = ({ request }) => {
  for (const part of request.contents.flatMap((content) => content.parts ?? [])) {
    if (part.text) part.text = part.text.replace(CARD, '（カード番号）');
  }
};

if (mode === 'history') {
  const questions = ['0000-0000-0000-0000 で払えますか？', '営業時間は？'];
  for (const beforeModelCallback of [[refuseCard], [refuseCard, maskCard]]) {
    console.log(`beforeModelCallback: [${beforeModelCallback.map((callback) => callback.name).join(', ')}]`);
    const model = new ScriptedLlm({ responses: [say('10 時から 19 時です。')] });
    await ask({ model, beforeModelCallback }, questions);
    console.log(`  モデルを呼んだ回数: ${model.requests.length}　依頼の中のカード番号: ${json(model.requests).search(CARD) >= 0 ? 'ある' : '無い'}`);
  }
  process.exit(0);
}

// claude: 前のコールバックでカード番号を断り、後のコールバックで道具の結果から電話番号を隠す
let llmCalls = 0;
const runCommand: RunCommand = async (command, args, options) => {
  llmCalls++;
  const sent = args.join('\n');
  console.log(`  （claude を起動: ${llmCalls} 回目。渡した文字の中に、カード番号は ${sent.search(CARD) >= 0 ? 'ある' : '無い'}・電話番号は ${sent.includes('000-1234-5678') ? 'ある' : '無い'}）`);
  return execCommand(command, args, options);
};
const findOrder = new FunctionTool({
  name: 'find_order',
  description: '注文の番号から、注文の様子を調べる。',
  parameters: z.object({ orderId: z.string().describe('注文の番号。例: A-101') }),
  execute: ({ orderId }) => ({ orderId, status: '配送中', arrival: '明日の午前', phone: '000-1234-5678' }),
});

/** 道具の結果から、電話番号を隠す */
const hidePhone: SingleAfterToolCallback = ({ response }) => {
  if ('phone' in response) {
    return { ...response, phone: '（隠した）' };
  }
};

await ask(
  {
    model: new ClaudeCliLlm({ model: 'haiku', runCommand }),
    instruction: 'お店の注文係。注文のことは find_order で調べてから答える。日本語で、1 文で短く答える。',
    tools: [findOrder],
    beforeModelCallback: [refuseCard, maskCard],
    afterToolCallback: hidePhone,
  },
  ['0000-0000-0000-0000 で払えますか？', '注文 A-102 は、いつ届きますか？'],
);
console.log(`終わり（claude を起動したのは ${llmCalls} 回）`);
