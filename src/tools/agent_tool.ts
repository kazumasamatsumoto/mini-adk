// 第 16 回: エージェントを道具にする AgentTool。
// 本物では adk-js/core/src/tools/agent_tool.ts の class AgentTool（189〜390 行）・AgentToolConfig（95〜121 行）・isAgentTool（134〜141 行）。
//
// 道具の 2 つの仕事を、エージェントで果たす。
//   1. モデルに自分を知らせる … 宣言の名前と説明は、包んだエージェントのもの。引数は request（文字）1 つ（_getDeclaration）
//   2. 頼まれたら動く … 新しい Runner と、使い捨てのセッションで子を回し、最後の発言の文章を返す（runAsync）
// 呼ぶ側は、ほかの道具と同じ agents/functions.ts の executeSingleFunctionCall（本物は callToolAsync の 228 行）。
// 返した文字は、関数の結果の { result: … } になって、親のモデルに戻る。親のモデルは、それを読んでもう 1 回答える。
//
// 本物との違い:
// - 包んだエージェントの inputSchema・outputSchema（引数を JSON で渡し、答えを JSON として確かめる）は作っていない（mini-adk の LlmAgent に無いため）。
// - 子の Runner に渡す係のうち、ファイル（artifact）・記憶（memory）・認証（credential）・キャッシュの設定は無い（mini-adk に無いため）。
// - 検索の根拠（groundingMetadata）を state に写す propagateGroundingMetadata は無い。
// - 宣言に返り値の形（response）を足す Vertex AI 向けの分かれ道（245〜250 行）は無い。
// - 子の流れを閉じる包み Aclosing の代わりに、for await を使う（抜けると return() が呼ばれて閉じる）。
import type { BaseAgent } from '../agents/base_agent.ts';
import type { Content, FunctionDeclaration } from '../genai_types.ts';
import { Runner } from '../runner/runner.ts';
import { InMemorySessionService } from '../sessions/in_memory_session_service.ts';
import { isInternalStateKey, publicState } from '../sessions/internal_state.ts';
import { State } from '../sessions/state.ts';
import { BaseTool } from './base_tool.ts';
import type { RunAsyncToolRequest } from './base_tool.ts';

/** AgentTool を作るときに渡すもの */
export interface AgentToolConfig {
  /** 道具にするエージェント */
  agent: BaseAgent;

  /**
   * 本物と同じく受け取って持つが、runAsync は toolContext.actions に書かない（本物の 259〜265 行の注）。
   * 書くと、親の関数の結果の出来事が「最後の答え」に見え（isFinalResponse）、親のループが止まってしまうため。
   */
  skipSummarization?: boolean;

  /** 第 22 回: 子の Runner に、親のプラグインを渡すか。既定は true（本物の 213 行） */
  includePlugins?: boolean;
}

/** AgentTool に付ける印（instanceof でなく印で見分ける。本物の 127 行） */
const AGENT_TOOL_SIGNATURE_SYMBOL = Symbol.for('google.adk.agentTool');

/** AgentTool か */
export function isAgentTool(obj: unknown): obj is AgentTool {
  return (
    typeof obj === 'object' &&
    obj !== null &&
    AGENT_TOOL_SIGNATURE_SYMBOL in obj &&
    (obj as Record<symbol, unknown>)[AGENT_TOOL_SIGNATURE_SYMBOL] === true
  );
}

/** ADK が自分で使う state のキーの頭。子のセッションには写さない（本物の 144 行） */
const ADK_STATE_PREFIX = '_adk';

/** エージェントを包んで、モデルが呼べる道具にする */
export class AgentTool extends BaseTool {
  readonly [AGENT_TOOL_SIGNATURE_SYMBOL] = true;

  private readonly agent: BaseAgent;

  private readonly skipSummarization: boolean;

  private readonly includePlugins: boolean;

  constructor(config: AgentToolConfig) {
    super({
      name: config.agent.name,
      description: config.agent.description || '',
    });
    this.agent = config.agent;
    this.skipSummarization = config.skipSummarization || false;
    this.includePlugins = config.includePlugins ?? true;
  }

  /** 宣言。引数は request の文字 1 つ（本物の 229〜242 行。inputSchema が無いとき） */
  override _getDeclaration(): FunctionDeclaration {
    const declaration: FunctionDeclaration = {
      name: this.name,
      description: this.description,
      parameters: {
        type: 'OBJECT',
        properties: {
          'request': {
            type: 'STRING',
          },
        },
        required: ['request'],
      },
    };

    return declaration;
  }

  /** 子のエージェントを、新しい Runner と使い捨てのセッションで回し、最後の発言の文章を返す */
  override async runAsync({ args, toolContext }: RunAsyncToolRequest): Promise<unknown> {
    // 本物では toolContext は省けない。mini-adk の RunAsyncToolRequest では省けるので、無ければ投げる
    if (!toolContext) {
      throw new Error('AgentTool needs toolContext.');
    }

    // 1. モデルが作った request を、子への user の質問にする
    const content: Content = {
      role: 'user',
      parts: [
        {
          text: args['request'] as string,
        },
      ],
    };

    // 2. 子のための Runner。しまう係は、新しい InMemorySessionService（親のセッションとは別）
    const parentAppName = toolContext.invocationContext.appName;
    const childAppName = parentAppName ? parentAppName : this.agent.name;

    const runner = new Runner({
      appName: childAppName,
      agent: this.agent,
      sessionService: new InMemorySessionService(),
      // 第 22 回: 親のプラグインを、子のエージェントにも効かせる（本物の 298〜300 行）
      plugins: this.includePlugins ? [...toolContext.invocationContext.pluginManager.getPlugins()] : undefined,
    });

    // 3. 親の state を写して、子のセッションを作る。temp: と _adk で始まるキーは写さない
    const parentState = Object.fromEntries(
      Object.entries(publicState(toolContext.state.toRecord())).filter(
        ([key]) =>
          !key.startsWith(State.TEMP_PREFIX) &&
          !key.startsWith(ADK_STATE_PREFIX),
      ),
    );
    const session = await runner.sessionService.createSession({
      appName: childAppName,
      userId: toolContext.invocationContext.userId,
      state: parentState,
    });

    if (toolContext.abortSignal?.aborted) {
      return '';
    }

    // 4. 子を回す。出来事を受け取るたびに、state の変更を親に写し、中身のある最後の発言を覚える
    let lastContent: Content | undefined;
    for await (const event of runner.runAsync({
      userId: session.userId,
      sessionId: session.id,
      newMessage: content,
      abortSignal: toolContext.abortSignal,
    })) {
      if (toolContext.abortSignal?.aborted) {
        return;
      }

      if (event.actions.stateDelta) {
        const filteredDelta = Object.fromEntries(
          Object.entries(event.actions.stateDelta).filter(
            ([key]) =>
              !key.startsWith(State.TEMP_PREFIX) && !isInternalStateKey(key),
          ),
        );
        if (Object.keys(filteredDelta).length > 0) {
          toolContext.state.update(filteredDelta);
        }
      }

      if (event.content?.parts?.length) {
        lastContent = event.content;
      }
    }

    if (!lastContent?.parts?.length) {
      return '';
    }

    // 5. 最後の発言の文章の Part を、改行でつなぐ（考え thought の Part は外す）
    const mergedText = lastContent.parts
      .filter((part) => !part.thought)
      .map((part) => part.text)
      .filter((text) => text)
      .join('\n');

    return mergedText;
  }
}
