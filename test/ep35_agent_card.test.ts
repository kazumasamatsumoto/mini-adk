import { describe, expect, test, vi } from 'vitest';
import {
  AGENT_CARD_PATH,
  AgentCardBuilder,
  BaseAgent,
  FunctionTool,
  LlmAgent,
  LoopAgent,
  ParallelAgent,
  ScriptedLlm,
  SequentialAgent,
  Workflow,
  buildAgentSkills,
  getA2AAgentCard,
  isAgentCardBuilder,
  node,
} from '../src/index.ts';
import type { AgentCard, Event, LlmAgentConfig } from '../src/index.ts';

// 第 35 回「A2A とは何か」。エージェントから名刺（AgentCard）を作る。通信はしない。
// 本物は adk-js/core/src/a2a/agent_card.ts（504〜1268 行）。
// 確かめる中身は、本物のテスト core/test/a2a/agent_card_test.ts の同じ場合に合わせた
// （認証・ExampleTool・planner・codeExecutor・responseModalities と、名刺を読む側 resolveAgentCard は無い）。

class CustomAgent extends BaseAgent {
  constructor(name: string, description?: string, subAgents?: BaseAgent[]) {
    super({ name, description, subAgents });
  }
  protected async *runAsyncImpl(): AsyncGenerator<Event, void, void> {
    yield* [];
  }
}

const model = new ScriptedLlm({ responses: [] });
const llm = (config: Omit<LlmAgentConfig, 'model'>) => new LlmAgent({ model, ...config });
const tool = (name: string, description: string) => new FunctionTool({ name, description, execute: () => 'ok' });
const transport = { url: 'http://localhost:8000/jsonrpc', transport: 'JSONRPC' };
const byId = (card: AgentCard, id: string) => card.skills.find((skill) => skill.id === id);

describe('名刺の形', () => {
  test('何も言わなければ、既定の値が入る', async () => {
    const card = await new AgentCardBuilder({ agent: new CustomAgent('test_agent', 'Test agent description') }).build();
    expect(card).toEqual({
      name: 'test_agent',
      description: 'Test agent description',
      url: 'http://localhost:80/a2a',
      version: '0.0.1',
      protocolVersion: '0.3.0',
      preferredTransport: 'JSONRPC',
      capabilities: { streaming: true },
      skills: [{ id: 'test_agent', name: 'custom', description: 'Test agent description', tags: ['custom_agent'] }],
      defaultInputModes: ['text/plain'],
      defaultOutputModes: ['text/plain'],
      supportsAuthenticatedExtendedCard: false,
    });
  });

  test('渡したものが、そのまま載る。rpcUrl の終わりの / は取る', async () => {
    const provider = { organization: 'ACME', url: 'https://acme.example.com' };
    const card = await new AgentCardBuilder({
      agent: new CustomAgent('test_agent'),
      rpcUrl: 'https://example.com/a2a/',
      capabilities: { streaming: true, pushNotifications: true },
      docUrl: 'https://docs.example.com',
      provider,
      agentVersion: '2.0.0',
    }).build();
    expect(card).toMatchObject({
      description: 'An ADK Agent',
      documentationUrl: 'https://docs.example.com',
      url: 'https://example.com/a2a',
      version: '2.0.0',
      capabilities: { streaming: true, pushNotifications: true },
      provider,
    });
  });

  test('渡さなかった項目は、名刺に出てこない（JSON にしても、読み戻しても同じ）', async () => {
    const card = await new AgentCardBuilder({ agent: llm({ name: 'writer' }) }).build();
    for (const key of ['provider', 'documentationUrl', 'additionalInterfaces']) {
      expect(card).not.toHaveProperty(key);
    }
    expect(JSON.parse(JSON.stringify(card))).toStrictEqual(card);
  });

  test('名刺の置き場所の名前', () => {
    expect(AGENT_CARD_PATH).toBe('.well-known/agent-card.json');
  });
});

describe('宛先', () => {
  const transports = [
    { url: 'http://localhost:8000/rest', transport: 'HTTP+JSON' },
    { url: 'http://localhost:8000/jsonrpc', transport: 'JSONRPC' },
  ];

  test('1 つ目の入口が、主な宛先になる。全部は additionalInterfaces に載る', async () => {
    const card = await new AgentCardBuilder({ agent: new CustomAgent('a'), rpcUrl: 'ignored', transports }).build();
    expect(card.url).toBe('http://localhost:8000/rest');
    expect(card.preferredTransport).toBe('HTTP+JSON');
    expect(card.additionalInterfaces).toEqual(transports);
  });

  test('入口の列が空なら、rpcUrl を使い、additionalInterfaces は載せない', async () => {
    const card = await new AgentCardBuilder({ agent: new CustomAgent('a'), rpcUrl: 'https://example.com/a2a/', transports: [] }).build();
    expect(card.url).toBe('https://example.com/a2a');
    expect(card.preferredTransport).toBe('JSONRPC');
    expect(card.additionalInterfaces).toBeUndefined();
  });

  test.each(['/', '///', 'not a url', 'a2a/'])('rpcUrl %j は、完全な URL でないので投げる', (rpcUrl) => {
    expect(() => new AgentCardBuilder({ agent: new CustomAgent('a'), rpcUrl })).toThrow(
      new TypeError(`rpcUrl must be an absolute URL, got "${rpcUrl}".`),
    );
  });

  test('getA2AAgentCard は、AgentCardBuilder と同じ名刺を作る', async () => {
    const agent = llm({ name: 'writer', description: 'Writes.', subAgents: [new CustomAgent('helper', 'Helps.')] });
    const fromFunction = await getA2AAgentCard(agent, transports, { agentVersion: '3.0.0' });
    expect(fromFunction).toEqual(await new AgentCardBuilder({ agent, transports, agentVersion: '3.0.0' }).build());
    expect(fromFunction.version).toBe('3.0.0');
  });
});

describe('だれの名刺か', () => {
  test.each([
    [undefined, 'undefined'],
    [null, 'null'],
    ['not an agent', 'string'],
    [node(() => 'ok', { name: 'echo_fn' }), 'FunctionNode'],
  ])('エージェントでもワークフローでもなければ投げる（%#）', (agent, typeName) => {
    expect(() => new AgentCardBuilder({ agent: agent as unknown as BaseAgent })).toThrow(
      new TypeError(`AgentCardBuilder requires a BaseAgent or Workflow, got ${typeName}.`),
    );
  });

  test('isAgentCardBuilder は、印で見分ける', () => {
    expect(isAgentCardBuilder(new AgentCardBuilder({ agent: new CustomAgent('a') }))).toBe(true);
    expect(isAgentCardBuilder({})).toBe(false);
    expect(isAgentCardBuilder(null)).toBe(false);
  });
});

describe('LlmAgent のできること', () => {
  test('自分が 1 つ、道具が 1 つずつ。道具の列の順に並ぶ', async () => {
    const agent = llm({ name: 'shop', description: 'A shop', tools: [tool('stock', 'Checks stock'), tool('order', '')] });
    expect(await buildAgentSkills(agent)).toEqual([
      { id: 'shop', name: 'model', description: 'A shop', tags: ['llm'] },
      { id: 'shop-stock', name: 'stock', description: 'Checks stock', tags: ['llm', 'tools'] },
      { id: 'shop-order', name: 'order', description: 'Tool: order', tags: ['llm', 'tools'] },
    ]);
  });

  test('指示文は、自分の分も子の分も、名刺に載らない', async () => {
    const reviewer = llm({ name: 'reviewer', description: 'Reviews the reply.', instruction: 'ZZ_SUB_SENTINEL' });
    const root = llm({ name: 'writer', description: 'Writes.', instruction: 'ZZ_SENTINEL', subAgents: [reviewer] });
    const card = await getA2AAgentCard(root, [transport]);
    expect(JSON.stringify(card)).not.toContain('SENTINEL');
    expect(byId(card, 'writer')?.description).toBe('Writes.');
    expect(byId(card, 'reviewer_reviewer')?.description).toBe('Reviews the reply.');
  });

  test('説明が無ければ決まり文句になる。関数の指示文は、呼ばれもしない', async () => {
    const instruction = vi.fn(() => 'ZZ_DYNAMIC');
    const card = await getA2AAgentCard(llm({ name: 'dyn', instruction }), [transport]);
    expect(card.description).toBe('An ADK Agent');
    expect(byId(card, 'dyn')?.description).toBe('An LLM-based agent');
    expect(instruction).not.toHaveBeenCalled();
  });
});

describe('子を持つエージェント', () => {
  test('子の能力は、子の名前を付けて並べる。印の先頭に sub_agent が付く', async () => {
    const child = llm({ name: 'stockist', description: 'Knows stock', tools: [tool('count', 'Counts')] });
    const skills = await buildAgentSkills(llm({ name: 'front', description: 'Front desk', subAgents: [child] }));
    expect(skills).toEqual([
      { id: 'front', name: 'model', description: 'Front desk', tags: ['llm'] },
      { id: 'stockist_stockist', name: 'stockist: model', description: 'Knows stock', tags: ['sub_agent:stockist', 'llm'] },
      { id: 'stockist_stockist-count', name: 'stockist: count', description: 'Counts', tags: ['sub_agent:stockist', 'llm', 'tools'] },
    ]);
  });

  test('並べるのは、すぐ下の子まで。孫は並ばない', async () => {
    const grandchild = llm({ name: 'grandchild', description: 'Hidden' });
    const child = llm({ name: 'child', description: 'Shown', subAgents: [grandchild] });
    const skills = await buildAgentSkills(llm({ name: 'root', subAgents: [child] }));
    expect(skills.map((skill) => skill.id)).toEqual(['root', 'child_child']);
  });

  const subs = () => [new CustomAgent('sub1', 'do A'), new CustomAgent('sub2', 'do B')];
  test.each([
    ['順番', new SequentialAgent({ name: 'a', subAgents: subs() }), 'First, this agent will do A. Finally, this agent will do B.', 'sequential_workflow'],
    ['同時', new ParallelAgent({ name: 'a', subAgents: subs() }), 'This agent will do A and do B simultaneously.', 'parallel_workflow'],
    ['くり返し', new LoopAgent({ name: 'a', subAgents: subs(), maxIterations: 5 }), 'This agent will do A and do B in a loop (max 5 iterations).', 'loop_workflow'],
    ['止まらない', new LoopAgent({ name: 'a', subAgents: subs() }), 'This agent will do A and do B in a loop (max unlimited iterations).', 'loop_workflow'],
  ])('回し方が、説明の文になる（%s）', async (_label, agent, description, tag) => {
    const skills = await buildAgentSkills(agent);
    expect(skills[0]).toEqual({ id: 'a', name: 'workflow', description, tags: [tag] });
    expect(skills[1]).toEqual({ id: 'a-sub-agents', name: 'sub-agents', description: 'Orchestrates: sub1: do A; sub2: do B', tags: [tag, 'orchestration'] });
    expect(skills.map((skill) => skill.id)).toEqual(['a', 'a-sub-agents', 'sub1_sub1', 'sub2_sub2']);
  });

  test('3 つ以上のときと、説明の無い子のときの文', async () => {
    const three = () => [new CustomAgent('x', 'do A'), new CustomAgent('y'), new CustomAgent('z', 'do C')];
    const [seq] = await buildAgentSkills(new SequentialAgent({ name: 'a', subAgents: three() }));
    const [par, orchestration] = await buildAgentSkills(new ParallelAgent({ name: 'a', subAgents: three() }));
    expect(seq?.description).toBe('First, this agent will do A. Then, this agent will execute the y agent. Finally, this agent will do C.');
    expect(par?.description).toBe('This agent will do A , execute the y agent and do C simultaneously.');
    expect(orchestration?.description).toBe('Orchestrates: x: do A; y: No description; z: do C');
  });

  test('子のいない回し方のエージェントは、決まり文句だけ', async () => {
    expect(await buildAgentSkills(new SequentialAgent({ name: 'a' }))).toEqual([
      { id: 'a', name: 'workflow', description: 'A sequential workflow agent', tags: ['sequential_workflow'] },
    ]);
  });
});

describe('ワークフロー', () => {
  test('ノードが、子の代わりに並ぶ。START は並ばない', async () => {
    const step = node(() => 'done', { name: 'step' });
    const skills = await buildAgentSkills(new Workflow({ name: 'graph', description: 'Runs a graph', edges: [['START', step]] }));
    expect(skills.map((skill) => skill.id)).toEqual(['graph', 'graph-sub-agents', 'step_step']);
    expect(skills[0]).toEqual({
      id: 'graph',
      name: 'workflow',
      description: 'Runs a graph This workflow orchestrates the following nodes: step: execute the step node.',
      tags: ['graph_workflow'],
    });
    expect(skills[2]).toEqual({ id: 'step_step', name: 'step: custom', description: 'A custom agent', tags: ['sub_agent:step', 'custom_agent'] });
  });

  test('ノードの説明の終わりの点は、重ねない', async () => {
    const step = node(() => 'done', { name: 'step', description: 'Does it. ' });
    const [first] = await buildAgentSkills(new Workflow({ name: 'graph', edges: [['START', step]] }));
    expect(first?.description).toBe('This workflow orchestrates the following nodes: step: Does it.');
  });
});
