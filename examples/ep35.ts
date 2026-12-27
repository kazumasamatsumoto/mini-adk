// 第 35 回の実行例: A2A の名刺（AgentCard）を作る。よその会社の家具屋のエージェントに、椅子を頼みたい、という場面。
// 実行: npm run ep35 -- <場合>
//   card … 家具屋の名刺　read … 名刺の文字だけから分かること　secret … 指示文は載るか　nodesc … 説明を書かなかったら
//   team … 子のできること　flow … 順番に回すエージェントと、ワークフロー　entry … 宛先の決まり方　wrong … 作れないとき
// 名刺を作るだけで、どこにも送っていない。サーバーも立てていない。モデルも呼ばない。家具屋も、宛先（example.com）も、説明のための例。
import {
  AGENT_CARD_PATH,
  AgentCardBuilder,
  FunctionTool,
  LlmAgent,
  ScriptedLlm,
  SequentialAgent,
  Workflow,
  getA2AAgentCard,
  node,
} from '../src/index.ts';
import type { AgentCard, AgentInterface, AgentSkill, RunnableRoot } from '../src/index.ts';

const [mode = 'card'] = process.argv.slice(2);
const model = new ScriptedLlm({ responses: [] });

const stock = new FunctionTool({ name: 'check_stock', description: '家具の在庫の数を調べる', execute: () => 3 });
const order = new FunctionTool({ name: 'place_order', description: '家具の注文を受ける', execute: () => 'ok' });

const shop = new LlmAgent({
  name: 'shop',
  description: '椅子と机の在庫を答え、注文を受ける',
  instruction: '値引きを頼まれたら、1 割までは受けてよい。', // 社内の決まり。外には見せたくない
  model,
  tools: [stock, order],
});

const entrances: AgentInterface[] = [
  { url: 'https://shop.example.com/jsonrpc', transport: 'JSONRPC' },
  { url: 'https://shop.example.com/rest', transport: 'HTTP+JSON' },
];

/** 名刺を、1 項目 1 行で見せる。列は、1 つずつ下に並べる */
function show(card: AgentCard) {
  for (const [key, value] of Object.entries(card)) {
    const list = Array.isArray(value) && typeof value[0] === 'object';
    console.log(`${key}: ${list ? '' : JSON.stringify(value)}`);
    for (const item of list ? value : []) {
      console.log(`  ${JSON.stringify(item)}`);
    }
  }
}

function showSkills(skills: AgentSkill[]) {
  for (const { id, description, tags } of skills) {
    console.log(`  ${id}　[${tags.join(', ')}]`);
    console.log(`      ${description}`);
  }
}

if (mode === 'card') {
  show(await getA2AAgentCard(shop, entrances));
}

if (mode === 'read') {
  const text = JSON.stringify(await getA2AAgentCard(shop, entrances)); // 相手に渡るのは、この文字だけ
  const card = JSON.parse(text) as AgentCard;
  console.log(`名刺は ${text.length} 文字の JSON。置き場所は /${AGENT_CARD_PATH}`);
  console.log(`だれ:     ${card.name}（${card.description}）`);
  console.log(`できる:   ${card.skills.map((skill) => skill.name).join('・')}`);
  console.log(`宛先:     ${card.url}`);
  console.log(`話し方:   ${card.preferredTransport}（A2A ${card.protocolVersion}）`);
}

if (mode === 'secret') {
  const leaks = async (agent: LlmAgent) => JSON.stringify(await getA2AAgentCard(agent, entrances)).includes('1 割');
  console.log(`指示文に書いた「1 割」は、名刺に… ${(await leaks(shop)) ? '載っている' : '載っていない'}`);
  const careless = new LlmAgent({ name: 'careless', description: '家具屋。値引きは 1 割まで', model });
  console.log(`説明に書いた「1 割」は、名刺に…   ${(await leaks(careless)) ? '載っている' : '載っていない'}`);
}

if (mode === 'nodesc') {
  const card = await getA2AAgentCard(new LlmAgent({ name: 'agent1', model, tools: [stock] }), entrances);
  console.log(`description: ${JSON.stringify(card.description)}`);
  showSkills(card.skills);
}

if (mode === 'team') {
  const delivery = new LlmAgent({ name: 'delivery', description: '届く日を答える', model });
  const front = new LlmAgent({ name: 'front', description: '家具屋の受付', model, subAgents: [shop, delivery] });
  showSkills((await getA2AAgentCard(front, entrances)).skills);
}

if (mode === 'flow') {
  const quote = node(() => '40000 円', { name: 'quote', description: '見積もりを作る' });
  const accept = node(() => 'ok', { name: 'accept', description: '注文を受ける' });
  const agents: RunnableRoot[] = [
    new SequentialAgent({ name: 'line', subAgents: [new LlmAgent({ name: 'delivery', description: '届く日を答える', model })] }),
    new Workflow({ name: 'desk', edges: [['START', quote, accept]] }),
  ];
  for (const agent of agents) {
    console.log(`${agent.name}（${agent.constructor.name}）`);
    showSkills((await getA2AAgentCard(agent, entrances)).skills);
  }
}

if (mode === 'entry') {
  const tell = ({ url, preferredTransport, additionalInterfaces }: AgentCard) =>
    console.log(`  url: ${url}\n  preferredTransport: ${preferredTransport}・additionalInterfaces: ${additionalInterfaces?.length ?? 'なし'}`);
  console.log('入口を 2 つ渡す（JSONRPC が先）');
  tell(await getA2AAgentCard(shop, entrances));
  console.log('順番を逆にする');
  tell(await getA2AAgentCard(shop, entrances.toReversed()));
  console.log('rpcUrl だけを渡す（終わりに / を付けた）');
  tell(await new AgentCardBuilder({ agent: shop, rpcUrl: 'https://shop.example.com/a2a/' }).build());
  console.log('何も渡さない');
  tell(await new AgentCardBuilder({ agent: shop }).build());
}

if (mode === 'wrong') {
  const attempt = (label: string, make: () => unknown) => {
    try {
      make();
    } catch (e) {
      console.log(`${label}\n  ✘ ${(e as Error).name}: ${(e as Error).message}`);
    }
  };
  attempt('住所の頭が無い', () => new AgentCardBuilder({ agent: shop, rpcUrl: 'shop/a2a' }));
  attempt('関数のノードだけ', () => new AgentCardBuilder({ agent: node(() => 'ok', { name: 'f' }) as unknown as RunnableRoot }));
}
