// 第 14 回: ほかのエージェントに移せるとき、依頼（LlmRequest）に「移す道具」と「相手の一覧の指示文」を足す係。
// 本物では adk-js/core/src/agents/processors/agent_transfer_llm_request_processor.ts:
//   getTransferTargets（39〜60 行）・buildTransferTool（82〜110 行）・AgentTransferLlmRequestProcessor（119〜206 行）。
// 本物は、LlmAgent の constructor が係の列（requestProcessors）の最後にこれを足し（llm_agent.ts 1231〜1238 行）、
// runOneStepAsync が列を前から回す（2508〜2511 行）。mini-adk には係の列が無いので、LlmAgent の runOneStepAsync が直に呼ぶ。
//
// 道具は、名前を actions.transferToAgent に書いて 'Transfer queued' を返すだけ。相手のエージェントを動かすのは、
// 道具を呼んだ側の LlmAgent（handleFunctionCallsPostprocess。本物の llm_agent.ts 2991〜3004 行）。
//
// 本物との違い: 本物は BaseLlmRequestProcessor を継ぎ、Symbol の印（isAgentTransferLlmRequestProcessor）も持つ。
import { z } from 'zod';
import type { Event } from '../../events/event.ts';
import { appendInstructions } from '../../models/llm_request.ts';
import type { LlmRequest } from '../../models/llm_request.ts';
import type { BaseTool } from '../../tools/base_tool.ts';
import { FunctionTool } from '../../tools/function_tool.ts';
import type { BaseAgent } from '../base_agent.ts';
import { Context } from '../context.ts';
import type { InvocationContext } from '../invocation_context.ts';
import { isLlmAgent } from '../llm_agent.ts';
import type { LlmAgent } from '../llm_agent.ts';

/** 移せる相手。自分の子、親（LlmAgent のとき）、兄弟（自分を除く）の順 */
export function getTransferTargets(agent: LlmAgent): BaseAgent[] {
  const targets: BaseAgent[] = [];
  targets.push(...agent.subAgents);

  if (!agent.parentAgent || !isLlmAgent(agent.parentAgent)) {
    return targets;
  }

  if (!agent.disallowTransferToParent) {
    targets.push(agent.parentAgent);
  }

  if (!agent.disallowTransferToPeers) {
    targets.push(...agent.parentAgent.subAgents.filter((peerAgent) => peerAgent.name !== agent.name));
  }

  return targets;
}

/** 移せる相手が 1 人でもいるか */
export function hasTransferTargets(agent: LlmAgent): boolean {
  return getTransferTargets(agent).length > 0;
}

const TRANSFER_TOOL_NAME = 'transfer_to_agent';

/**
 * transfer_to_agent の道具を作る。呼ぶたびに作るのは、引数 agent_name の取れる値（enum）を、今の相手の名前だけにするため。
 * 相手にいない名前は、引数の確かめで失敗し、道具の失敗としてモデルに返る（モデルは選び直せる）。
 */
export function buildTransferTool(transferTargets: readonly BaseAgent[]): BaseTool {
  if (transferTargets.length === 0) {
    throw new Error('transferTargets must contain at least one agent.');
  }
  const [firstTarget, ...restTargets] = transferTargets;
  const targetNames: [string, ...string[]] = [firstTarget!.name, ...restTargets.map((target) => target.name)];
  return new FunctionTool({
    name: TRANSFER_TOOL_NAME,
    description:
      'Transfer the question to another agent. This tool hands off control to another agent when it is more suitable to answer the user question according to the agent description.',
    parameters: z.object({
      agent_name: z.enum(targetNames).describe('the agent name to transfer to.'),
    }),
    execute: (args: { agent_name: string }, toolContext?: Context) => {
      if (!toolContext) {
        throw new Error('toolContext is required.');
      }
      toolContext.actions.transferToAgent = args.agent_name;
      return 'Transfer queued';
    },
  });
}

export class AgentTransferLlmRequestProcessor {
  /** 移せる相手がいれば、指示文を足し、transfer_to_agent の道具を依頼に登録する。出来事は出さない */
  // eslint-disable-next-line require-yield
  async *runAsync(invocationContext: InvocationContext, llmRequest: LlmRequest): AsyncGenerator<Event, void, void> {
    if (!isLlmAgent(invocationContext.agent)) {
      return;
    }

    const transferTargets = this.getTransferTargets(invocationContext.agent);
    if (!transferTargets.length) {
      return;
    }

    appendInstructions(llmRequest, [this.buildTargetAgentsInstructions(invocationContext.agent, transferTargets)]);

    const toolContext = new Context({ invocationContext });
    await buildTransferTool(transferTargets).processLlmRequest({
      toolContext,
      llmRequest,
    });
  }

  private buildTargetAgentsInfo(targetAgent: BaseAgent): string {
    return `
Agent name: ${targetAgent.name}
Agent description: ${targetAgent.description}
`;
  }

  /** 相手の名前と説明を並べ、移し方を書いた指示文（本物と同じ英文） */
  private buildTargetAgentsInstructions(agent: LlmAgent, targetAgents: BaseAgent[]): string {
    const formattedAgentNames = targetAgents
      .map((targetAgent) => targetAgent.name)
      .sort()
      .map((name) => `\`${name}\``)
      .join(', ');

    let instructions = `
You have a list of other agents to transfer to:

${targetAgents.map((t) => this.buildTargetAgentsInfo(t)).join('\n')}

If you are the best to answer the question according to your description, you
can answer it.

If another agent is better for answering the question according to its
description, call \`${TRANSFER_TOOL_NAME}\` function to transfer the
question to that agent. When transferring, do not generate any text other than
the function call.

**NOTE**: the only available agents for \`${TRANSFER_TOOL_NAME}\` function are
${formattedAgentNames}.
`;

    if (agent.parentAgent && isLlmAgent(agent.parentAgent) && !agent.disallowTransferToParent) {
      instructions += `
If neither you nor the other agents are best for the question, transfer to your parent agent ${agent.parentAgent.name}.
`;
    }
    return instructions;
  }

  private getTransferTargets(agent: LlmAgent): BaseAgent[] {
    return getTransferTargets(agent);
  }
}

export const AGENT_TRANSFER_LLM_REQUEST_PROCESSOR = new AgentTransferLlmRequestProcessor();
