// 第 33 回: ノードを、1 回の実行としてまるごと動かし、出来事の流れにして返す。Runner に渡された Workflow は、ここから動く。
// 本物では adk-js/core/src/workflow/run_node_as_invocation.ts の runNodeAsInvocation（51〜129 行）・extractNodeInput（182〜192 行）。
//
// 本物との違い:
//   - 返事で続きを動かすとき、はじめのノードに渡すのは、はじめの質問。本物は、届いた返事をそのまま渡す。
//     本物では、終わったノードは動かさず、前の出力を使うので、入力は読まれない。mini-adk は、まだ START からもう 1 回動かすため（第 34 回）
//   - 待っている頼みが 1 つのとき、ただの文章を返事と見なす所（resumeInputsFromPlainText。143〜172 行）は無い。返事は、関数の返事の形だけ
//   - 関数や道具を、そのまま根にする asRunnableRoot は無い
import type { BaseAgent } from '../agents/base_agent.ts';
import type { InvocationContext } from '../agents/invocation_context.ts';
import { createEvent, getFunctionResponses } from '../events/event.ts';
import type { Event } from '../events/event.ts';
import type { Content } from '../genai_types.ts';
import { AsyncQueue } from '../utils/async_queue.ts';
import { toContent } from './base_node.ts';
import type { BaseNode } from './base_node.ts';
import { NodeContext } from './node_context.ts';
import type { Workflow } from './workflow.ts';

/** Runner が回せるもの（本物の 26 行） */
export type RunnableRoot = BaseAgent | Workflow;

export async function* runNodeAsInvocation(node: BaseNode, ic: InvocationContext): AsyncGenerator<Event, void, void> {
  const channel = new AsyncQueue<Event>();
  const root = new NodeContext({ invocationContext: ic, channel, nodePath: '', runId: node.name });

  let result: NodeContext | undefined;
  const settle = (async () => {
    try {
      result = await root.runNode(node, extractNodeInput(firstQuestion(ic)));
      channel.close();
    } catch (err) {
      channel.fail(err);
    }
  })();

  let lastOutput: unknown;
  try {
    for await (const event of channel) {
      lastOutput = event.output ?? lastOutput;
      yield event;
    }
  } finally {
    // 受け取る側が途中でやめても、入れる側を待たせたままにしない
    channel.close();
    await settle;
  }

  // 全体の出力が、流れの最後の出力になるようにする。もうなっていれば、2 回は言わない
  const output = result?.output;
  if (!result?.interruptIds.length && output !== undefined && !Object.is(lastOutput, output)) {
    yield createEvent({ author: node.name, invocationId: ic.invocationId, branch: ic.branch, content: toContent(output), output });
  }
}

/** この実行を始めた質問。返事で続きを動かすときも、はじめの質問に戻る */
function firstQuestion(ic: InvocationContext): Content | undefined {
  const question = ic
    .getEvents({ currentInvocation: true })
    .find((event) => event.author === 'user' && event.content?.parts?.length && getFunctionResponses(event).length === 0);
  return question?.content ?? ic.userContent;
}

/** 文章があれば、つないだ文字。無ければ、発言のまま */
function extractNodeInput(content?: Content): unknown {
  const texts = content?.parts?.flatMap((part) => part.text ?? []) ?? [];
  return texts.length > 0 ? texts.join('') : content;
}
