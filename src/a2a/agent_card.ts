// 第 35 回: エージェントから、A2A の名刺（AgentCard）を作る。
// 本物では adk-js/core/src/a2a/agent_card.ts の AgentCardBuilder（571〜668 行）・getA2AAgentCard（690〜696 行）・buildAgentSkills（710〜720 行）と、その下の関数。
//
// 名刺は、だれにでも見せるもの。載せるのは、名前・説明・道具の名前と説明だけで、指示文（instruction）は載せない。
//
// 本物との違い:
//   - 認証（securitySchemes・defaultSkillSecurity）、聞き方の例（ExampleTool）、返せる形（responseModalities）、
//     planner と codeExecutor の能力は無い（mini-adk に、もとになるものが無い）
//   - 道具の束（toolset）が無いので、道具の列をそのまま読む（本物は canonicalTools で開く）。途中で失敗する所が無いので、受け止める所も無い
//   - isRunnableRoot は、本物では workflow/run_node_as_invocation.ts の 209〜211 行にある
import { isBaseAgent } from '../agents/base_agent.ts';
import { isLlmAgent } from '../agents/llm_agent.ts';
import type { LlmAgent } from '../agents/llm_agent.ts';
import { isLoopAgent } from '../agents/loop_agent.ts';
import { isParallelAgent } from '../agents/parallel_agent.ts';
import { isSequentialAgent } from '../agents/sequential_agent.ts';
import { describeValueType } from '../utils/error_utils.ts';
import { fetchWithTimeout } from '../utils/fetch_utils.ts';
import { START } from '../workflow/base_node.ts';
import type { BaseNode } from '../workflow/base_node.ts';
import type { RunnableRoot } from '../workflow/run_node_as_invocation.ts';
import { isWorkflow } from '../workflow/workflow.ts';
import { AGENT_CARD_PATH, type AgentCapabilities, type AgentCard, type AgentInterface, type AgentProvider, type AgentSkill } from './types.ts';

const AGENT_CARD_BUILDER_SIGNATURE_SYMBOL = Symbol.for('google.adk.agentCardBuilder');

/** AgentCardBuilder に渡すもの（本物の 507〜536 行） */
export interface AgentCardBuilderOptions {
  agent: RunnableRoot;
  /** 宛先。transports を渡さないときに使う。省けば http://localhost:80/a2a */
  rpcUrl?: string;
  /** 省けば { streaming: true } */
  capabilities?: AgentCapabilities;
  docUrl?: string;
  provider?: AgentProvider;
  /** 省けば 0.0.1 */
  agentVersion?: string;
  /** 入口の列。1 つ目が、主な宛先になる */
  transports?: AgentInterface[];
}

export type GetA2AAgentCardOptions = Omit<AgentCardBuilderOptions, 'agent' | 'rpcUrl' | 'transports'>;

export function isAgentCardBuilder(obj: unknown): obj is AgentCardBuilder {
  return (
    typeof obj === 'object' &&
    obj !== null &&
    AGENT_CARD_BUILDER_SIGNATURE_SYMBOL in obj &&
    obj[AGENT_CARD_BUILDER_SIGNATURE_SYMBOL] === true
  );
}

export function isRunnableRoot(value: unknown): value is RunnableRoot {
  return isBaseAgent(value) || isWorkflow(value);
}

/** 名刺を作る係 */
export class AgentCardBuilder {
  readonly [AGENT_CARD_BUILDER_SIGNATURE_SYMBOL] = true;
  private readonly options: AgentCardBuilderOptions;
  private readonly url: string;
  private readonly preferredTransport: string;
  private readonly transports?: AgentInterface[];

  constructor(options: AgentCardBuilderOptions) {
    if (!isRunnableRoot(options?.agent)) {
      throw new TypeError(`AgentCardBuilder requires a BaseAgent or Workflow, got ${describeValueType(options?.agent)}.`);
    }
    this.options = options;

    const primaryTransport = options.transports?.[0];
    if (primaryTransport) {
      this.url = primaryTransport.url;
      this.preferredTransport = primaryTransport.transport;
      this.transports = options.transports;
    } else {
      this.url = normalizeRpcUrl(options.rpcUrl || 'http://localhost:80/a2a');
      this.preferredTransport = 'JSONRPC';
    }
  }

  async build(): Promise<AgentCard> {
    const { agent, capabilities, docUrl, provider, agentVersion } = this.options;
    const skills = await buildAgentSkills(agent);

    const card: AgentCard = {
      name: agent.name,
      description: agent.description || 'An ADK Agent',
      url: this.url,
      version: agentVersion || '0.0.1',
      protocolVersion: '0.3.0',
      preferredTransport: this.preferredTransport,
      capabilities: capabilities ?? { streaming: true },
      skills,
      defaultInputModes: ['text/plain'],
      defaultOutputModes: ['text/plain'],
      supportsAuthenticatedExtendedCard: false,
    };
    // 渡されなかった項目は、undefined も入れない（JSON にしたとき、同じ形になる）
    if (docUrl !== undefined) {
      card.documentationUrl = docUrl;
    }
    if (provider !== undefined) {
      card.provider = provider;
    }
    if (this.transports !== undefined) {
      card.additionalInterfaces = this.transports;
    }
    return card;
  }
}

/** 終わりの / を取り、完全な URL かを確かめる */
function normalizeRpcUrl(rpcUrl: string): string {
  const url = rpcUrl.replace(/\/+$/, '');
  if (!URL.canParse(url)) {
    throw new TypeError(`rpcUrl must be an absolute URL, got "${rpcUrl}".`);
  }
  return url;
}

/** エージェントと、入口の列から、名刺を作る */
export async function getA2AAgentCard(
  agent: RunnableRoot,
  transports: AgentInterface[],
  options?: GetA2AAgentCardOptions,
): Promise<AgentCard> {
  return new AgentCardBuilder({ ...options, agent, transports }).build();
}

// --- できること（skills）を並べる ---

/** 自分のできることと、すぐ下の子のできること */
export async function buildAgentSkills(agent: RunnableRoot): Promise<AgentSkill[]> {
  const [primarySkills, subAgentSkills] = await Promise.all([buildPrimarySkills(agent), buildSubAgentSkills(agent)]);
  return [...primarySkills, ...subAgentSkills];
}

/** エージェントなら子、ワークフローならノード（START は除く） */
function getChildNodes(agent: BaseNode): readonly BaseNode[] {
  if (isBaseAgent(agent)) {
    return agent.subAgents;
  }
  return isWorkflow(agent) ? agent.graph.nodes.filter((node) => node.name !== START.name) : [];
}

async function buildPrimarySkills(agent: BaseNode): Promise<AgentSkill[]> {
  return isLlmAgent(agent) ? buildLlmAgentSkills(agent) : buildNonLlmAgentSkills(agent);
}

async function buildSubAgentSkills(agent: BaseNode): Promise<AgentSkill[]> {
  const result: AgentSkill[] = [];
  for (const sub of getChildNodes(agent)) {
    for (const skill of await buildPrimarySkills(sub)) {
      result.push({
        id: `${sub.name}_${skill.id}`,
        name: `${sub.name}: ${skill.name}`,
        description: skill.description,
        tags: [`sub_agent:${sub.name}`, ...skill.tags],
      });
    }
  }
  return result;
}

function buildLlmAgentSkills(agent: LlmAgent): AgentSkill[] {
  // 名刺は、だれにでも見せる。だから、説明（description）だけを使い、指示文（instruction）は読まない
  const skills: AgentSkill[] = [
    { id: agent.name, name: 'model', description: buildAgentDescription(agent), tags: ['llm'] },
  ];
  skills.push(...buildToolSkills(agent));
  return skills;
}

function buildToolSkills(agent: LlmAgent): AgentSkill[] {
  return agent.tools.map((tool) => ({
    id: `${agent.name}-${tool.name}`,
    name: tool.name,
    description: tool.description || `Tool: ${tool.name}`,
    tags: ['llm', 'tools'],
  }));
}

function buildNonLlmAgentSkills(agent: BaseNode): AgentSkill[] {
  const [skillName, tag] = getAgentKind(agent);
  const skills: AgentSkill[] = [{ id: agent.name, name: skillName, description: buildAgentDescription(agent), tags: [tag] }];

  const childNodes = getChildNodes(agent);
  if (childNodes.length > 0) {
    const children = childNodes.map((sub) => `${sub.name}: ${sub.description || 'No description'}`);
    skills.push({
      id: `${agent.name}-sub-agents`,
      name: 'sub-agents',
      description: `Orchestrates: ${children.join('; ')}`,
      tags: [tag, 'orchestration'],
    });
  }
  return skills;
}

/** 能力の名前・印・説明が無いときの決まり文句（本物の getAgentSkillName・getAgentTypeTag・getDefaultAgentDescription。1212〜1262 行） */
function getAgentKind(agent: BaseNode): [skillName: string, tag: string, defaultDescription: string] {
  if (isLlmAgent(agent)) {
    return ['model', 'llm', 'An LLM-based agent'];
  }
  if (isLoopAgent(agent)) {
    return ['workflow', 'loop_workflow', 'A loop workflow agent'];
  }
  if (isSequentialAgent(agent)) {
    return ['workflow', 'sequential_workflow', 'A sequential workflow agent'];
  }
  if (isParallelAgent(agent)) {
    return ['workflow', 'parallel_workflow', 'A parallel workflow agent'];
  }
  if (isWorkflow(agent)) {
    return ['workflow', 'graph_workflow', 'A graph-based workflow agent'];
  }
  return ['custom', 'custom_agent', 'A custom agent'];
}

/** 説明の文。自分で書いた説明と、子の回し方。どちらも無ければ、決まり文句 */
function buildAgentDescription(agent: BaseNode): string {
  const parts = [agent.description, getWorkflowDescription(agent)].filter(Boolean);
  return parts.join(' ') || getAgentKind(agent)[2];
}

/** 子をどう回すかの文（本物の 1093〜1207 行） */
function getWorkflowDescription(agent: BaseNode): string {
  const childNodes = getChildNodes(agent);
  if (childNodes.length === 0) {
    return '';
  }
  const last = childNodes.length - 1;
  const works = childNodes.map((sub) => sub.description || `execute the ${sub.name} agent`);

  if (isSequentialAgent(agent)) {
    return works.map((work, i) => `${i === 0 ? 'First' : i === last ? 'Finally' : 'Then'}, this agent will ${work}.`).join(' ');
  }
  if (isParallelAgent(agent) || isLoopAgent(agent)) {
    const listed = works.map((work, i) => (i === 0 ? `This agent will ${work}` : i === last ? `and ${work}` : `, ${work}`)).join(' ');
    if (isParallelAgent(agent)) {
      return `${listed} simultaneously.`;
    }
    const max = agent.maxIterations < Number.MAX_SAFE_INTEGER ? agent.maxIterations : 'unlimited';
    return `${listed} in a loop (max ${max} iterations).`;
  }
  if (isWorkflow(agent)) {
    const nodes = childNodes.map((sub) => `${sub.name}: ${sub.description.trim().replace(/\.+$/, '') || `execute the ${sub.name} node`}`);
    return `This workflow orchestrates the following nodes: ${nodes.join('; ')}.`;
  }
  return '';
}

// ---- 第 38 回: 名刺を受け取る側。取りに行って、確かめる（本物の 149〜488 行）
// 本物との違い:
//   - 名刺をファイルから読む道は無い。宛先の決まりをゆるめる設定（allowInsecureRpc・allowCrossOriginRpc）も無い
//   - 名刺を取りに行く前に、相手の住所が特別な番号（link-local）でないかを調べる所（refuseLinkLocalHost。252〜263 行）は無い
//   - 取りに行く所（fetchAgentCard）は、本物では @a2a-js/sdk の DefaultAgentCardResolver

/** 名刺そのものなら、形だけ確かめて返す。URL なら、取ってきて、宛先まで確かめる */
export async function resolveAgentCard(
  agentCard: AgentCard | string,
  { timeoutMs }: { timeoutMs: number },
): Promise<AgentCard> {
  if (typeof agentCard !== 'string') {
    validateResolvedAgentCard(agentCard);
    return agentCard;
  }
  const source = agentCard.trim();
  const card = await fetchAgentCard(source, timeoutMs);
  validateResolvedAgentCard(card);
  validateCardRpcTargets(card, source);
  return card;
}

/** 決まった場所へ、名刺を取りに行く。別の所へ回されたら（リダイレクト）、ついて行かない */
async function fetchAgentCard(source: string, timeoutMs: number): Promise<unknown> {
  const url = new URL(AGENT_CARD_PATH, source);
  const response = await fetchWithTimeout({ timeoutMs })(url, { redirect: 'manual' });
  if (response.status >= 300 && response.status < 400) {
    const location = response.headers.get('location');
    throw new Error(`Refusing to follow a redirect from the agent card endpoint (status ${response.status}, location ${location}): ${url}`);
  }
  if (!response.ok) {
    throw new Error(`Failed to fetch agent card from ${url}: HTTP ${response.status}`);
  }
  return response.json();
}

function validateResolvedAgentCard(card: unknown): asserts card is AgentCard {
  if (typeof card !== 'object' || card === null || Array.isArray(card)) {
    throw new Error('Agent card must be a non-null object.');
  }
  if (!('url' in card) || typeof card.url !== 'string' || !card.url.trim()) {
    throw new Error('Invalid RPC URL in agent card: Agent card must have a valid URL.');
  }
  if (!URL.canParse(card.url)) {
    throw new Error(`Invalid RPC URL in agent card: ${card.url}`);
  }
}

/** 名刺に書いてある宛先を、全部確かめる。https か自分のマシンの中で、しかも、名刺を取ってきた所と同じ相手であること */
function validateCardRpcTargets(card: AgentCard, source: string): void {
  for (const { url } of [card, ...(card.additionalInterfaces ?? [])]) {
    const parsed = new URL(url);
    if (parsed.protocol !== 'https:' && !isLoopbackHost(parsed.hostname)) {
      throw new Error(`Agent card RPC URL must use https, or http on a loopback host: ${url}`);
    }
    if (!sameOriginForRpc(new URL(source), parsed)) {
      throw new Error(`Agent card RPC URL must have the same origin as the location the card was fetched from (${source}): ${url}`);
    }
  }
}

/** 同じ相手か。自分のマシンを指す名前（localhost と 127.0.0.1 など）どうしなら、話し方とポートだけを比べる */
function sameOriginForRpc(source: URL, rpc: URL): boolean {
  if (isLoopbackHost(source.hostname) && isLoopbackHost(rpc.hostname)) {
    return source.protocol === rpc.protocol && source.port === rpc.port;
  }
  return source.origin === rpc.origin;
}

function isLoopbackHost(hostname: string): boolean {
  const bare = hostname.replace(/^\[|\]$/g, '').toLowerCase();
  return ['localhost', '::1', '0.0.0.0', '::'].includes(bare) || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(bare);
}
