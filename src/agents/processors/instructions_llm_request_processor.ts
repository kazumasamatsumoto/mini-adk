// 第 11 回: 指示文を、依頼に入れる前に仕上げる processAgentInstruction。
// 本物では adk-js/core/src/agents/processors/instructions_llm_request_processor.ts の processAgentInstruction（74〜88 行）。
// 本物は、依頼を組み立てる係の列（requestProcessors）の 1 つ INSTRUCTIONS_LLM_REQUEST_PROCESSOR の中で呼ぶ（139〜154 行）。
// mini-adk には係の列が無いので、LlmAgent の runOneStepAsync が直に呼ぶ。
import { injectSessionState } from '../instructions.ts';
import type { InvocationContext } from '../invocation_context.ts';
import type { LlmAgent } from '../llm_agent.ts';
import { ReadonlyContext } from '../readonly_context.ts';

/** 指示文が文字なら {key} を埋める。関数が返した指示文なら、そのまま返す */
export async function processAgentInstruction(agent: LlmAgent, invocationContext: InvocationContext): Promise<string> {
  const { instruction, requireStateInjection } = await agent.canonicalInstruction(
    new ReadonlyContext(invocationContext),
  );
  if (requireStateInjection) {
    return injectSessionState(instruction, new ReadonlyContext(invocationContext));
  }
  return instruction;
}
