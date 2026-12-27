// 第 31 回: LlmAgent を、ノードとして動かす。
// 本物では adk-js/core/src/workflow/run_llm_agent_as_node.ts の runLlmAgentAsNode（50〜83 行）。呼ぶのは LlmAgent の runImpl だけ。
//
// エージェントには、引数が無い。読むのは会話だけ。だから、入力を user の発言として会話に置き、答えの文章を output に入れる。
//
// 本物との違い: finish_task を呼ぶまで続ける mode: 'task'（123〜166 行）・指示文に前のノードの出力を埋める <名前> の印
// （workflowInstructionScope。65〜68・217〜245 行）・会話の範囲（isolationScope）・空の返事の記録（debug）は無い。
import type { LlmAgent } from '../agents/llm_agent.ts';
import { createEvent, getFunctionCalls } from '../events/event.ts';
import type { Event } from '../events/event.ts';
import type { Content } from '../genai_types.ts';
import { isContent } from './base_node.ts';
import type { NodeContext } from './node_context.ts';

export async function* runLlmAgentAsNode(agent: LlmAgent, ctx: NodeContext, nodeInput: unknown): AsyncGenerator<Event, void, void> {
  // 自分で決めていなければ、これまでの会話は読まない。読むのは、入力だけ
  if (!agent.includeContentsExplicit) {
    agent.includeContents = 'none';
  }

  const inputEvent = pushNodeInputAsUserTurn(ctx, nodeInput);

  try {
    for await (const event of agent.runAsync(ctx.getInvocationContext())) {
      maybeSetOutput(agent, event);
      yield event;
    }
  } finally {
    removeEvent(ctx.session.events, inputEvent);
  }
}

/** 入力を、user の発言にして、手元の会話に置く。通り道には流さないので、しまう係（SessionService）には届かない */
function pushNodeInputAsUserTurn(ctx: NodeContext, nodeInput: unknown): Event | undefined {
  if (nodeInput === undefined || nodeInput === null) {
    return undefined;
  }
  const userEvent = createEvent({
    author: 'user',
    invocationId: ctx.invocationId,
    branch: ctx.branch,
    content: toUserContent(nodeInput),
  });
  ctx.session.events.push(userEvent);
  return userEvent;
}

function removeEvent(events: Event[], event: Event | undefined): void {
  const index = event ? events.indexOf(event) : -1;
  if (index !== -1) {
    events.splice(index, 1);
  }
}

/** モデルの文章を、ノードの出力にする。細切れと、関数呼び出しと、関数の結果は、出力にしない（本物の 172〜211 行） */
function maybeSetOutput(agent: LlmAgent, event: Event): void {
  if (event.partial || getFunctionCalls(event).length > 0) {
    return;
  }
  const content = event.content;
  if (!content || content.role !== 'model' || !content.parts) {
    return;
  }
  const text = content.parts
    .filter((part) => part.text && !part.thought)
    .map((part) => part.text)
    .join('');

  let output: unknown = text;
  if (agent.outputSchema && text.trim()) {
    try {
      output = JSON.parse(text);
    } catch {
      output = text;
    }
  }

  event.output = output;
  event.nodeInfo = { ...event.nodeInfo, messageAsOutput: true };
}

/** 入力を、user の発言の形にする。文字はそのまま、それ以外は JSON の文字に */
function toUserContent(input: unknown): Content {
  if (isContent(input)) {
    return { ...input, role: 'user' };
  }
  if (typeof input === 'string') {
    return { role: 'user', parts: [{ text: input }] };
  }
  return { role: 'user', parts: [{ text: JSON.stringify(input) }] };
}
