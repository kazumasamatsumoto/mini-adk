import { describe, expect, test } from 'vitest';
import {
  AGENT_TRANSFER_LLM_REQUEST_PROCESSOR,
  BaseAgent,
  Context,
  FunctionTool,
  InMemoryRunner,
  InvocationContext,
  LlmAgent,
  ScriptedLlm,
  buildTransferTool,
  createEvent,
  createSession,
  determineAgentForResumption,
  getContents,
  getTransferTargets,
  isLlmAgent,
  isRoutableLlmAgent,
  validateAgentName,
} from '../src/index.ts';
import type { Content, Event, LlmAgentConfig, LlmRequest, LlmResponse } from '../src/index.ts';

// 第 14 回「サブエージェントと transfer_to_agent」。
// 木を作る … 本物は adk-js/core/src/agents/base_agent.ts の constructor（185〜202 行）→ setParentAgentForSubAgents（703〜717 行）、
//   findAgent・findSubAgent（501〜524 行）、rootAgent（133〜135 行 → getRootAgent 761〜767 行）、validateAgentName（727〜743 行）。
// 移せる相手と道具 … agents/processors/agent_transfer_llm_request_processor.ts の getTransferTargets（39〜60 行）・
//   buildTransferTool（82〜110 行）・AgentTransferLlmRequestProcessor.runAsync（130〜155 行）・指示文（157〜201 行）。
// 移す … agents/llm_agent.ts の handleFunctionCallsPostprocess（2991〜3004 行）・getAgentByName（3101〜3117 行）・
//   runAsyncImpl の stepTransferred（1701・1714〜1723・1743〜1748 行）。
// 次の質問の受け手 … runner/runner.ts の determineAgentForResumption（1619 行〜。作ったのは 1682〜1722 行の Case 2・3）と isRoutableLlmAgent（1780〜1792 行）。
// ほかのエージェントの発言 … agents/processors/content_processor_utils.ts の getContents（65〜113 行）・convertForeignEvent（570〜636 行）。
// モデルは、台本どおりに答える偽物（ScriptedLlm）。claude は呼ばない。

const user = (text: string): Content => ({ role: 'user', parts: [{ text }] });
const say = (text: string): LlmResponse => ({ content: { role: 'model', parts: [{ text }] } });
const transfer = (agentName: string): LlmResponse => ({
  content: { role: 'model', parts: [{ functionCall: { id: 'c1', name: 'transfer_to_agent', args: { agent_name: agentName } } }] },
});
const textOf = (event: Event | undefined) => event?.content?.parts?.map((part) => part.text ?? '').join('');
const responseOf = (event: Event | undefined) => event?.content?.parts?.[0]?.functionResponse?.response;
const agent = (name: string, responses: LlmResponse[] = [], config: Partial<LlmAgentConfig> = {}) =>
  new LlmAgent({ name, model: new ScriptedLlm({ responses }), description: `${name} の係`, ...config });
const modelOf = (a: LlmAgent) => a.model as ScriptedLlm;
const declarationsOf = (request: LlmRequest | undefined) =>
  request?.config?.tools?.flatMap((tool) => tool.functionDeclarations ?? []) ?? [];
const textsOf = (contents: Content[]) => contents.map((content) => content.parts?.map((part) => part.text ?? '').join(' | '));

/** LlmAgent ではないエージェント（親が LlmAgent でないときの確かめに使う） */
class PlainAgent extends BaseAgent {
  protected override async *runAsyncImpl(context: InvocationContext): AsyncGenerator<Event, void, void> {
    yield createEvent({ invocationId: context.invocationId, author: this.name, content: { role: 'model', parts: [{ text: 'plain' }] } });
  }
}

/** 根のエージェントを Runner で回し、質問を前から順にする。出来事を質問ごとに集める */
async function ask(root: BaseAgent, questions: string[]) {
  const runner = new InMemoryRunner({ agent: root, appName: 'app' });
  await runner.sessionService.createSession({ appName: 'app', userId: 'u1', sessionId: 's1' });
  const turns: Event[][] = [];
  for (const question of questions) {
    const events: Event[] = [];
    for await (const event of runner.runAsync({ userId: 'u1', sessionId: 's1', newMessage: user(question) })) {
      events.push(event);
    }
    turns.push(events);
  }
  const session = await runner.sessionService.getSession({ appName: 'app', userId: 'u1', sessionId: 's1' });
  return { turns, session: session! };
}

describe('エージェントの木', () => {
  test('subAgents に渡すと、子の parentAgent が親になり、rootAgent はいちばん上になる', () => {
    const grandchild = agent('grandchild');
    const child = agent('child', [], { subAgents: [grandchild] });
    const root = agent('root', [], { subAgents: [child] });
    expect(child.parentAgent).toBe(root);
    expect(grandchild.parentAgent).toBe(child);
    expect(root.parentAgent).toBeUndefined();
    expect(grandchild.rootAgent).toBe(root);
    expect(root.rootAgent).toBe(root);
    expect(root.subAgents).toEqual([child]);
  });

  test('親のいるエージェントを、別の親に渡すと投げる', () => {
    const child = agent('child');
    agent('first', [], { subAgents: [child] });
    expect(() => agent('second', [], { subAgents: [child] })).toThrow(
      'Agent "child" already has a parent agent, current parent: "first", trying to add: "second"',
    );
  });

  test('findAgent は自分と子孫を深さ優先で探す。findSubAgent は自分を含めない', () => {
    const grandchild = agent('grandchild');
    const child = agent('child', [], { subAgents: [grandchild] });
    const root = agent('root', [], { subAgents: [child] });
    expect(root.findAgent('root')).toBe(root);
    expect(root.findAgent('grandchild')).toBe(grandchild);
    expect(root.findSubAgent('root')).toBeUndefined();
    expect(root.findSubAgent('child')).toBe(child);
    expect(root.findAgent('nobody')).toBeUndefined();
    expect(child.findAgent('root')).toBeUndefined();
  });

  test('名前は識別子の形で、user は使えない', () => {
    expect(validateAgentName('billing_agent-2')).toBe('billing_agent-2');
    expect(() => agent('user')).toThrow("Agent name cannot be 'user'.");
    expect(() => agent('my agent')).toThrow('Found invalid agent name: "my agent"');
    expect(() => agent('2nd')).toThrow('Found invalid agent name');
  });

  test('description は省けば空の文字列', () => {
    expect(new LlmAgent({ name: 'a', model: new ScriptedLlm({ responses: [] }) }).description).toBe('');
    expect(agent('a').description).toBe('a の係');
  });

  test('isLlmAgent は LlmAgent だけを見分ける', () => {
    expect(isLlmAgent(agent('a'))).toBe(true);
    expect(isLlmAgent(new PlainAgent({ name: 'p' }))).toBe(false);
    expect(isLlmAgent({ name: 'a' })).toBe(false);
  });
});

describe('移せる相手（getTransferTargets）', () => {
  test('親がいなければ、子だけ', () => {
    const root = agent('root', [], { subAgents: [agent('billing'), agent('shipping')] });
    expect(getTransferTargets(root).map((a) => a.name)).toEqual(['billing', 'shipping']);
  });

  test('子から見ると、自分の子・親・兄弟（自分は除く）の順', () => {
    const billing = agent('billing', [], { subAgents: [agent('refund')] });
    agent('root', [], { subAgents: [billing, agent('shipping')] });
    expect(getTransferTargets(billing).map((a) => a.name)).toEqual(['refund', 'root', 'shipping']);
  });

  test('disallowTransferToParent で親が、disallowTransferToPeers で兄弟が消える', () => {
    const noParent = agent('no_parent', [], { disallowTransferToParent: true });
    const noPeers = agent('no_peers', [], { disallowTransferToPeers: true });
    agent('root', [], { subAgents: [noParent, noPeers] });
    expect(getTransferTargets(noParent).map((a) => a.name)).toEqual(['no_peers']);
    expect(getTransferTargets(noPeers).map((a) => a.name)).toEqual(['root']);
  });

  test('親が LlmAgent でなければ、子だけ（親にも兄弟にも移せない）', () => {
    const child = agent('child');
    new PlainAgent({ name: 'plain', subAgents: [child, agent('peer')] });
    expect(getTransferTargets(child)).toEqual([]);
  });
});

describe('transfer_to_agent の道具（buildTransferTool）', () => {
  test('宣言の引数は agent_name で、取れる値は移せる相手の名前だけ', () => {
    const tool = buildTransferTool([agent('billing'), agent('shipping')]);
    expect(tool._getDeclaration()).toEqual({
      name: 'transfer_to_agent',
      description:
        'Transfer the question to another agent. This tool hands off control to another agent when it is more suitable to answer the user question according to the agent description.',
      parameters: {
        type: 'OBJECT',
        properties: {
          agent_name: { type: 'STRING', enum: ['billing', 'shipping'], description: 'the agent name to transfer to.' },
        },
        required: ['agent_name'],
      },
    });
  });

  test('相手が 1 人もいなければ投げる', () => {
    expect(() => buildTransferTool([])).toThrow('transferTargets must contain at least one agent.');
  });

  test('動かすと、actions.transferToAgent に名前を書き、Transfer queued を返すだけ（相手は動かさない）', async () => {
    const billing = agent('billing', [say('呼ばれてはいけない')]);
    const tool = buildTransferTool([billing]);
    const toolContext = new Context();
    const result = await tool.runAsync({ args: { agent_name: 'billing' }, toolContext });
    expect(result).toBe('Transfer queued');
    expect(toolContext.actions.transferToAgent).toBe('billing');
    expect(modelOf(billing).requests).toHaveLength(0);
  });

  test('相手にいない名前は、引数の確かめで失敗する（actions には書かない）', async () => {
    const tool = buildTransferTool([agent('billing')]);
    const toolContext = new Context();
    await expect(tool.runAsync({ args: { agent_name: 'nobody' }, toolContext })).rejects.toThrow("Error in tool 'transfer_to_agent'");
    expect(toolContext.actions.transferToAgent).toBeUndefined();
  });
});

describe('依頼に足すもの（AgentTransferLlmRequestProcessor）', () => {
  test('移せる相手がいると、依頼に transfer_to_agent の宣言と、相手を並べた指示文が入る', async () => {
    const root = agent('root', [say('はい')], { instruction: '受付の係。', subAgents: [agent('shipping'), agent('billing')] });
    await ask(root, ['こんにちは']);
    const request = modelOf(root).requests[0];
    expect(declarationsOf(request).map((d) => d.name)).toEqual(['transfer_to_agent']);
    expect(Object.keys(request?.toolsDict ?? {})).toEqual(['transfer_to_agent']);
    const instruction = request?.config?.systemInstruction as string;
    expect(instruction.startsWith('受付の係。\n\n')).toBe(true);
    expect(instruction).toContain('\nAgent name: shipping\nAgent description: shipping の係\n');
    expect(instruction).toContain('\nAgent name: billing\nAgent description: billing の係\n');
    expect(instruction).toContain('**NOTE**: the only available agents for `transfer_to_agent` function are\n`billing`, `shipping`.');
    expect(instruction).not.toContain('parent agent');
  });

  test('子で親に移せるときは、親に戻す 1 文も入る。disallowTransferToParent なら入らない', async () => {
    const shipping = agent('shipping', [say('配送です')]);
    const quiet = agent('quiet', [say('静か')], { disallowTransferToParent: true });
    agent('root', [], { subAgents: [shipping, quiet] });
    const runOne = async (a: LlmAgent) => {
      const context = new InvocationContext({ invocationId: 'e-1', agent: a, session: createSession({ id: 's', appName: 'app', events: [createEvent({ author: 'user', content: user('?') })] }) });
      for await (const _ of a.runAsync(context)) {
        // 出来事は使わない
      }
      return modelOf(a).requests[0]?.config?.systemInstruction as string;
    };
    expect(await runOne(shipping)).toContain('If neither you nor the other agents are best for the question, transfer to your parent agent root.');
    const quietInstruction = await runOne(quiet);
    expect(quietInstruction).not.toContain('parent agent');
    expect(quietInstruction).toContain('Agent name: shipping');
  });

  test('相手がいないエージェントの依頼には、何も足さない', async () => {
    const solo = agent('solo', [say('はい')]);
    await ask(solo, ['?']);
    expect(declarationsOf(modelOf(solo).requests[0])).toEqual([]);
    expect(modelOf(solo).requests[0]?.config?.systemInstruction).toBeUndefined();
  });

  test('親にも兄弟にも移さず、子もいなければ、何も足さない', async () => {
    const closed = agent('closed', [say('はい')], { disallowTransferToParent: true, disallowTransferToPeers: true });
    agent('root', [], { subAgents: [closed, agent('other')] });
    const llmRequest: LlmRequest = { contents: [], toolsDict: Object.create(null), config: {} };
    const context = new InvocationContext({ invocationId: 'e-1', agent: closed, session: createSession({ id: 's', appName: 'app' }) });
    for await (const _ of AGENT_TRANSFER_LLM_REQUEST_PROCESSOR.runAsync(context, llmRequest)) {
      // 出来事は出さない
    }
    expect(llmRequest).toEqual({ contents: [], toolsDict: {}, config: {} });
  });

  test('移す道具は、エージェント自身の道具より先に並ぶ', async () => {
    const note = new FunctionTool({ name: 'note', description: 'メモ', execute: () => 'ok' });
    const root = agent('root', [say('はい')], { tools: [note], subAgents: [agent('billing')] });
    await ask(root, ['?']);
    expect(declarationsOf(modelOf(root).requests[0]).map((d) => d.name)).toEqual(['transfer_to_agent', 'note']);
  });
});

describe('移す（handleFunctionCallsPostprocess → nextAgent.runAsync）', () => {
  test('受付が transfer_to_agent を呼ぶと、同じ実行の中で担当が答える。受付のモデルは 1 回だけ', async () => {
    const billing = agent('billing', [say('支払いの担当です')]);
    const root = agent('root', [transfer('billing'), say('呼ばれてはいけない')], { subAgents: [billing] });
    const { turns, session } = await ask(root, ['支払いを変えたい']);
    const events = turns[0]!;
    expect(events.map((e) => e.author)).toEqual(['root', 'root', 'billing']);
    expect(events[1]!.actions.transferToAgent).toBe('billing');
    expect(responseOf(events[1])).toEqual({ result: 'Transfer queued' });
    expect(textOf(events[2])).toBe('支払いの担当です');
    expect(modelOf(root).requests).toHaveLength(1);
    expect(modelOf(billing).requests).toHaveLength(1);
    // 出来事は、全部同じ実行の id で、全部セッションに入る
    expect(new Set(events.map((e) => e.invocationId)).size).toBe(1);
    expect(session.events.map((e) => e.author)).toEqual(['user', 'root', 'root', 'billing']);
  });

  test('担当の依頼では、受付の関数呼び出しと結果が「For context:」の user の発言に直っている', async () => {
    const billing = agent('billing', [say('はい')]);
    const root = agent('root', [transfer('billing')], { subAgents: [billing] });
    await ask(root, ['支払いを変えたい']);
    const contents = modelOf(billing).requests[0]!.contents;
    expect(contents.map((c) => c.role)).toEqual(['user', 'user', 'user']);
    expect(textsOf(contents)).toEqual([
      '支払いを変えたい',
      'For context: | [root] called tool `transfer_to_agent` with parameters: {"agent_name":"billing"}',
      'For context: | [root] tool `transfer_to_agent` returned result: {"result":"Transfer queued"}',
    ]);
  });

  test('移った先の箱は、agent だけが差し替わった写し（数え係は同じ）', async () => {
    const seen: InvocationContext[] = [];
    const billing = agent('billing', [say('はい')], {
      beforeModelCallback: ({ context }) => {
        seen.push(context.invocationContext);
      },
    });
    const root = agent('root', [transfer('billing')], {
      subAgents: [billing],
      beforeModelCallback: ({ context }) => {
        seen.push(context.invocationContext);
      },
    });
    const runner = new InMemoryRunner({ agent: root, appName: 'app' });
    await runner.sessionService.createSession({ appName: 'app', userId: 'u1', sessionId: 's1' });
    for await (const _ of runner.runAsync({ userId: 'u1', sessionId: 's1', newMessage: user('?'), runConfig: { maxLlmCalls: 1 } })) {
      // 2 回目のモデル（担当）で上限を超える
    }
    expect(seen.map((c) => c.agent?.name)).toEqual(['root', 'billing']);
    expect(seen[0]).not.toBe(seen[1]);
    expect(seen[0]!.session).toBe(seen[1]!.session);
    expect(seen[0]!.invocationId).toBe(seen[1]!.invocationId);
  });

  test('2 人で数える: 上限 1 なら、担当のモデルの呼び出しで上限を超える', async () => {
    const billing = agent('billing', [say('はい')]);
    const root = agent('root', [transfer('billing')], { subAgents: [billing] });
    const runner = new InMemoryRunner({ agent: root, appName: 'app' });
    await runner.sessionService.createSession({ appName: 'app', userId: 'u1', sessionId: 's1' });
    const events: Event[] = [];
    for await (const event of runner.runAsync({ userId: 'u1', sessionId: 's1', newMessage: user('?'), runConfig: { maxLlmCalls: 1 } })) {
      events.push(event);
    }
    expect(events.at(-1)?.author).toBe('billing');
    expect(events.at(-1)?.errorMessage).toBe('Max number of llm calls limit of 1 exceeded');
    expect(modelOf(billing).requests).toHaveLength(0);
  });

  test('担当が親に戻すと、同じ実行の中で、受付がもう一度モデルを呼ぶ', async () => {
    const billing = agent('billing', [transfer('root')]);
    const root = agent('root', [transfer('billing'), say('受付に戻りました')], { subAgents: [billing] });
    const { turns } = await ask(root, ['?']);
    expect(turns[0]!.map((e) => e.author)).toEqual(['root', 'root', 'billing', 'billing', 'root']);
    expect(textOf(turns[0]!.at(-1))).toBe('受付に戻りました');
    expect(modelOf(root).requests).toHaveLength(2);
  });

  test('兄弟に移せる', async () => {
    const shipping = agent('shipping', [transfer('billing')]);
    const billing = agent('billing', [say('支払いです')]);
    const root = agent('root', [transfer('shipping')], { subAgents: [shipping, billing] });
    const { turns } = await ask(root, ['?']);
    expect(turns[0]!.map((e) => e.author)).toEqual(['root', 'root', 'shipping', 'shipping', 'billing']);
  });

  test('相手にいない名前を頼まれたら、道具の失敗としてモデルに返し、ループは続く', async () => {
    const root = agent('root', [transfer('nobody'), say('担当が見つかりません')], { subAgents: [agent('billing')] });
    const { turns } = await ask(root, ['?']);
    const events = turns[0]!;
    expect(events.map((e) => e.author)).toEqual(['root', 'root', 'root']);
    expect(events[1]!.actions.transferToAgent).toBeUndefined();
    expect(String(responseOf(events[1])?.['error'])).toContain("Error in tool 'transfer_to_agent'");
    expect(textOf(events[2])).toBe('担当が見つかりません');
  });

  test('ほかの道具が actions.transferToAgent を書いても移る。相手の外なら、根から探す', async () => {
    const refund = agent('refund', [say('返金です')]);
    const billing = agent('billing', [], { subAgents: [refund] });
    const jump = new FunctionTool({
      name: 'jump',
      description: '飛ぶ',
      execute: (_args, toolContext) => {
        toolContext!.actions.transferToAgent = 'refund';
        return 'ok';
      },
    });
    const call: LlmResponse = { content: { role: 'model', parts: [{ functionCall: { id: 'c1', name: 'jump', args: {} } }] } };
    const shipping = agent('shipping', [call], { tools: [jump] });
    const root = agent('root', [transfer('shipping')], { subAgents: [shipping, billing] });
    expect(getTransferTargets(shipping).map((a) => a.name)).toEqual(['root', 'billing']);
    const { turns } = await ask(root, ['?']);
    expect(turns[0]!.map((e) => e.author)).toEqual(['root', 'root', 'shipping', 'shipping', 'refund']);
    expect(textOf(turns[0]!.at(-1))).toBe('返金です');
  });

  test('木に無い名前なら、getAgentByName が投げ、エラーの出来事で止まる', async () => {
    const bad = new FunctionTool({
      name: 'bad',
      description: '存在しない相手',
      execute: (_args, toolContext) => {
        toolContext!.actions.transferToAgent = 'ghost';
        return 'ok';
      },
    });
    const call: LlmResponse = { content: { role: 'model', parts: [{ functionCall: { id: 'c1', name: 'bad', args: {} } }] } };
    const root = agent('root', [call], { tools: [bad], subAgents: [agent('billing')] });
    const { turns } = await ask(root, ['?']);
    expect(turns[0]!.at(-1)?.errorMessage).toBe('Agent ghost not found in the agent tree.');
  });
});

describe('次の質問の受け手（Runner の determineAgentForResumption）', () => {
  test('移った先が最後に話したので、次の質問は、受付を通らずに担当が受ける', async () => {
    const billing = agent('billing', [say('支払いの担当です'), say('カードに変えました')]);
    const root = agent('root', [transfer('billing')], { subAgents: [billing] });
    const { turns } = await ask(root, ['支払いを変えたい', 'カードにして']);
    expect(turns[1]!.map((e) => e.author)).toEqual(['billing']);
    expect(modelOf(root).requests).toHaveLength(1);
    expect(modelOf(billing).requests).toHaveLength(2);
  });

  test('担当が disallowTransferToParent なら、次の質問は根（受付）に戻る', async () => {
    const billing = agent('billing', [say('支払いの担当です')], { disallowTransferToParent: true });
    const root = agent('root', [transfer('billing'), say('受付です')], { subAgents: [billing] });
    const { turns } = await ask(root, ['支払いを変えたい', 'ほかの質問']);
    expect(turns[1]!.map((e) => e.author)).toEqual(['root']);
    expect(modelOf(root).requests).toHaveLength(2);
  });

  test('determineAgentForResumption: user を飛ばし、最後に話した、木の中のエージェントを選ぶ。無ければ根', () => {
    const billing = agent('billing');
    const root = agent('root', [], { subAgents: [billing] });
    const at = (...authors: string[]) => createSession({ id: 's', appName: 'app', events: authors.map((author) => createEvent({ author })) });
    expect(determineAgentForResumption(at(), root)).toBe(root);
    expect(determineAgentForResumption(at('user'), root)).toBe(root);
    expect(determineAgentForResumption(at('root', 'billing', 'user'), root)).toBe(billing);
    expect(determineAgentForResumption(at('billing', 'root', 'user'), root)).toBe(root);
    expect(determineAgentForResumption(at('billing', 'stranger', 'user'), root)).toBe(billing);
  });

  test('isRoutableLlmAgent: 自分か上の誰かが親に戻れないなら false。LlmAgent でなくても false', () => {
    const deep = agent('deep');
    const mid = agent('mid', [], { subAgents: [deep], disallowTransferToParent: true });
    agent('root', [], { subAgents: [mid] });
    expect(isRoutableLlmAgent(deep)).toBe(false);
    expect(isRoutableLlmAgent(mid)).toBe(false);
    const free = agent('free');
    new PlainAgent({ name: 'plain', subAgents: [free] });
    expect(isRoutableLlmAgent(free)).toBe(false);
    expect(isRoutableLlmAgent(agent('alone'))).toBe(true);
  });
});

describe('ほかのエージェントの発言（getContents の agentName）', () => {
  const events = [
    createEvent({ author: 'user', content: user('質問') }),
    createEvent({ author: 'root', content: { role: 'model', parts: [{ text: '回します' }] } }),
    createEvent({ author: 'billing', content: { role: 'model', parts: [{ text: '担当です' }] } }),
  ];

  test('自分と user の発言はそのまま。ほかのエージェントの発言は「[名前] said:」の user の発言に', () => {
    const contents = getContents(events, 'billing');
    expect(contents.map((c) => c.role)).toEqual(['user', 'user', 'model']);
    expect(textsOf(contents)).toEqual(['質問', 'For context: | [root] said: 回します', '担当です']);
  });

  test('agentName を渡さなければ、前の回と同じく、そのまま並べる', () => {
    expect(getContents(events).map((c) => c.role)).toEqual(['user', 'model', 'model']);
  });

  test('もとの出来事は書き換えない', () => {
    getContents(events, 'billing');
    expect(events[1]!.content?.role).toBe('model');
    expect(events[1]!.author).toBe('root');
  });
});
