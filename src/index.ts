// mini-adk の入口。本物（@google/adk）と同じ名前の部品を、回が進むごとに、ここから 1 つずつ出していく。

// 第 2 回: モデルの口
export type { Content, FunctionCall, FunctionResponse, GenerateContentConfig, Part } from './genai_types.ts';
export { BaseLlm } from './models/base_llm.ts';
export type { LlmRequest } from './models/llm_request.ts';
export type { LlmResponse } from './models/llm_response.ts';
export { ScriptedLlm } from './models/scripted_llm.ts';

// 第 3 回: claude コマンドをモデルにする ①（文章だけを返す所まで）
export { ClaudeCliLlm, buildClaudeArgs, contentsToPrompt, toLlmResponse } from './models/claude_cli_llm.ts';
export type { ClaudeArgsParams, ClaudeCliLlmParams, ClaudeResult, RunCommand } from './models/claude_cli_llm.ts';

// 第 4 回: ツールを作る（関数の宣言を作って、LlmRequest に足す所まで）
export type { FunctionDeclaration, Schema, Tool } from './genai_types.ts';
export { registerTool, registerToolDeclaration } from './models/llm_request.ts';
export type { RegisterToolDeclarationParams } from './models/llm_request.ts';
export { BaseTool } from './tools/base_tool.ts';
export type { BaseToolParams, RunAsyncToolRequest, ToolProcessLlmRequest } from './tools/base_tool.ts';
export { FunctionTool, zodObjectToSchema } from './tools/function_tool.ts';
export type { ToolExecuteArgument, ToolExecuteFunction, ToolInputParameters, ToolOptions } from './tools/function_tool.ts';

// 第 5 回: claude コマンドをモデルにする ②（関数の宣言を指示文とスキーマに直し、返事を関数呼び出しに戻す）
export {
  buildFunctionCallSchema,
  buildFunctionSystemInstruction,
  collectFunctionDeclarations,
  toJsonSchema,
} from './models/claude_cli_functions.ts';

// 第 6 回: claude コマンドをモデルにする ③（子プロセスの失敗・時間切れ・使用量）
export type { GenerateContentResponseUsageMetadata } from './genai_types.ts';
export { ClaudeCliError, execCommand, parseClaudeResult, toUsageMetadata } from './models/claude_cli_llm.ts';
export type { ClaudeUsage, RunCommandOptions } from './models/claude_cli_llm.ts';

// 第 7 回: エージェントのループ（モデル → 関数呼び出し → 道具を動かす → もう一度モデル）
export type { Event } from './events/event.ts';
export {
  AF_FUNCTION_CALL_ID_PREFIX,
  generateClientFunctionCallId,
  getFunctionCalls,
  getFunctionResponses,
  isFinalResponse,
  populateClientFunctionCallId,
} from './events/event.ts';
export { handleFunctionCallsAsync } from './agents/functions.ts';
export { convertFunctionPartsToText } from './models/claude_cli_functions.ts';
export type { HandleFunctionCallsParams } from './agents/functions.ts';
export { LlmAgent } from './agents/llm_agent.ts';
export { LlmCallsLimitExceededError } from './agents/invocation_context.ts';
export type { LlmAgentConfig, RunAsyncParams } from './agents/llm_agent.ts';
export type { RunConfig } from './agents/run_config.ts';

// 第 8 回: Event（すべてを出来事の列にして流す。createEvent・EventActions）
export { createEvent, createNewEventId } from './events/event.ts';
export type { CreateEventParams } from './events/event.ts';
export { createEventActions, isDefaultEventActions, mergeEventActions } from './events/event_actions.ts';
export type { EventActions } from './events/event_actions.ts';
export { Context } from './agents/context.ts';
export { newInvocationContextId } from './agents/invocation_context.ts';
export { mergeParallelFunctionResponseEvents } from './agents/functions.ts';

// 第 9 回: Session と SessionService（会話を覚える。getSession・appendEvent・InMemorySessionService）
export { createSession } from './sessions/session.ts';
export type { CompositeSessionKey, Session } from './sessions/session.ts';
export { BaseSessionService, upsertSessionEvent } from './sessions/base_session_service.ts';
export type {
  AppendEventRequest,
  CreateSessionRequest,
  DeleteSessionRequest,
  GetSessionConfig,
  GetSessionRequest,
} from './sessions/base_session_service.ts';
export { InMemorySessionService } from './sessions/in_memory_session_service.ts';
export { getContents } from './agents/processors/content_processor_utils.ts';

// 第 10 回: Runner（全部をつなぐ。セッションを取り出す → 質問を足す → agent.runAsync → 出来事を足して yield）
export { Runner } from './runner/runner.ts';
export type { RunEphemeralParams, RunnerConfig, RunnerRunAsyncParams } from './runner/runner.ts';
export { InMemoryRunner } from './runner/in_memory_runner.ts';
export { SessionNotFoundError } from './errors/session_not_found_error.ts';

// 第 11 回: State（stateDelta と、指示文の {key} への埋め込み）
export { State } from './sessions/state.ts';
export { mergeStates, trimTempDeltaState } from './sessions/base_session_service.ts';
export { ReadonlyContext } from './agents/readonly_context.ts';
export { injectSessionState } from './agents/instructions.ts';
export type { InstructionProvider } from './agents/llm_agent.ts';
export { appendInstructions } from './models/llm_request.ts';

// 第 12 回: InvocationContext と ToolContext（1 回の実行で 1 つの箱と、道具の呼び出しごとに作る箱）
export { InvocationContext, requireAgent } from './agents/invocation_context.ts';
export type { InvocationContextParams } from './agents/invocation_context.ts';
export { createRunConfig } from './agents/run_config.ts';
export { CallbackContext, ToolContext } from './tools/tool_context.ts';

// 第 13 回: コールバック（モデルと道具の前後に割り込む。何も返さなければそのまま進み、返せばそれが使われる）
export type {
  AfterModelCallback,
  AfterToolCallback,
  BeforeModelCallback,
  BeforeToolCallback,
  SingleAfterModelCallback,
  SingleAfterToolCallback,
  SingleBeforeModelCallback,
  SingleBeforeToolCallback,
} from './agents/llm_agent.ts';

// 第 14 回: サブエージェントと transfer_to_agent（エージェントの木・移す道具・移した相手を同じ箱で回す・次の質問の受け手）
export { BaseAgent, validateAgentName } from './agents/base_agent.ts';
export type { BaseAgentConfig } from './agents/base_agent.ts';
export { isLlmAgent } from './agents/llm_agent.ts';
export {
  AGENT_TRANSFER_LLM_REQUEST_PROCESSOR,
  AgentTransferLlmRequestProcessor,
  buildTransferTool,
  getTransferTargets,
  hasTransferTargets,
} from './agents/processors/agent_transfer_llm_request_processor.ts';
export { determineAgentForResumption, isRoutableLlmAgent } from './runner/runner.ts';

// 第 15 回: SequentialAgent・ParallelAgent・LoopAgent（モデルを持たず、子を順に・同時に・繰り返し回す）と exit_loop
export { SequentialAgent, isSequentialAgent } from './agents/sequential_agent.ts';
export { ParallelAgent, isParallelAgent } from './agents/parallel_agent.ts';
export { LoopAgent, isLoopAgent } from './agents/loop_agent.ts';
export type { LoopAgentConfig } from './agents/loop_agent.ts';
export { EXIT_LOOP, ExitLoopTool } from './tools/exit_loop_tool.ts';
export { isSegmentPrefix } from './utils/branch_trie.ts';

// 第 16 回: AgentTool（エージェントを道具にする。新しい Runner と使い捨てのセッションで回し、最後の発言の文章を返す）
export { AgentTool, isAgentTool } from './tools/agent_tool.ts';
export type { AgentToolConfig } from './tools/agent_tool.ts';
export { INTERNAL_STATE_PREFIX, isInternalStateKey, publicState } from './sessions/internal_state.ts';

// 第 17 回: ストリーミング（partial な Event・StreamingMode。細切れを束ねる係と、claude の stream-json を 1 行ずつ読む所）
export { StreamingMode } from './agents/run_config.ts';
export { StreamingResponseAggregator, isEmptyContentPart } from './utils/streaming_utils.ts';
export {
  buildClaudeStreamArgs,
  parseClaudeStreamLine,
  streamCommand,
  toStreamResponse,
} from './models/claude_cli_llm.ts';
export type { ClaudeStreamArgsParams, ClaudeStreamMessage, StreamCommand } from './models/claude_cli_llm.ts';

// 第 18 回: コマンドラインから動かす（adk run にあたるもの）。コマンドの本体は src/cli_entrypoint.ts → src/cli/（本物でも別のパッケージ @google/adk-devtools なので、ここからは出さない）
export { isBaseAgent } from './agents/base_agent.ts';

// 第 21 回: プラグインの形 BasePlugin
export { BasePlugin, isBasePlugin } from './plugins/base_plugin.ts';

// 第 22 回: PluginManager（登録したプラグインを順に呼び、最初に値を返した所で止める）。Runner の plugins に渡す
export { PluginManager } from './plugins/plugin_manager.ts';
export type { PluginCallbackName } from './plugins/plugin_manager.ts';

// 第 23 回: ログを取るプラグイン LoggingPlugin と、書く先の logger
export { LoggingPlugin } from './plugins/logging_plugin.ts';
export type { LoggingPluginOptions } from './plugins/logging_plugin.ts';
export { toolResultClassification } from './plugins/_callback_helpers.ts';
export type { ToolResultClassification, ToolResultClassifier } from './plugins/_callback_helpers.ts';
export { LogLevel, getLogger, logger, resetLogger, setLogLevel, setLogger } from './utils/logger.ts';
export type { Logger } from './utils/logger.ts';

// 第 24 回: 失敗した道具を、理由と助言を付けてモデルにやり直させる ReflectAndRetryToolPlugin
export { ReflectAndRetryToolPlugin } from './plugins/reflect_retry_tool_plugin.ts';
export type {
  PerToolFailuresCounter,
  ReflectAndRetryToolPluginOptions,
  ToolReflectionContext,
  ToolReflectionGuidanceProvider,
} from './plugins/reflect_retry_tool_plugin.ts';
export {
  GLOBAL_SCOPE_KEY,
  REFLECT_AND_RETRY_RESPONSE_TYPE,
  ScopedFailureTracker,
  TrackingScope,
  resolveScopeKey,
} from './plugins/_reflect_retry_utils.ts';
export type { PerItemFailuresCounter, ToolFailureResponse } from './plugins/_reflect_retry_utils.ts';

// 第 25 回: 全部のエージェントに、同じ指示を足す GlobalInstructionPlugin
export { GlobalInstructionPlugin } from './plugins/global_instruction_plugin.ts';

// 第 26 回: 長く走る道具 LongRunningFunctionTool（答えがすぐには出ない仕事）と、その呼び出しの id を集める関数
export { LongRunningFunctionTool } from './tools/long_running_tool.ts';
export { getLongRunningFunctionCalls } from './agents/functions.ts';

// 第 27 回: 途中で止める。設定（ResumabilityConfig）・答えの出ていない呼び出しを覚える係（PauseTracker）・係の進み具合の控え
export { createResumabilityConfig } from './apps/resumability_config.ts';
export type { ResumabilityConfig } from './apps/resumability_config.ts';
export { PauseTracker, createBaseAgentState } from './agents/invocation_context.ts';
export type { BaseAgentState } from './agents/invocation_context.ts';
export { createSequentialAgentState } from './agents/sequential_agent.ts';
export type { SequentialAgentState } from './agents/sequential_agent.ts';
export { createLoopAgentState } from './agents/loop_agent.ts';
export type { LoopAgentState } from './agents/loop_agent.ts';

// 第 28 回: 続きから動かす。入口は同じ Runner.runAsync（newMessage に、待っていた関数の返事を入れる）。返事と、もとの呼び出しを合わせる関数
export { findEventByFunctionCallId, findMatchingFunctionCall } from './agents/functions.ts';

// 第 29 回: ワークフローの形。ノード（BaseNode・START）と、辺（Edge）と、その表（Graph）。まだ動かせない（動かす係は、第 30 回から）
// createGraphFromEdgeItems は、本物では Workflow の constructor だけが呼ぶ（入口からは出していない）。Workflow は第 32 回からなので、それまでの実行例のために、ここから出す
export { BaseNode, START } from './workflow/base_node.ts';
export type { BaseNodeConfig } from './workflow/base_node.ts';
export { DEFAULT_ROUTE, Edge, Graph, createGraphFromEdgeItems } from './workflow/graph.ts';
export type { ChainElement, EdgeItem, NodeLike, RouteValue, RoutingMap } from './workflow/graph.ts';

// 第 30 回: ノードを 1 つ動かす係（executeChildNode）。渡す箱（NodeContext）・出来事の通り道（AsyncQueue）・状態の控え（NodeState）と名前（NodeStatus）
// 本物の入口は executeChildNode を出していない（使う人は ctx.runNode から入る）。控えを書く Workflow は第 32 回からなので、それまでの実行例のために、ここから出す
export { NodeContext } from './workflow/node_context.ts';
export type { NodeContextOptions } from './workflow/node_context.ts';
export { executeChildNode } from './workflow/node_runner.ts';
export type { ExecuteChildNodeParams, RunNodeOptions } from './workflow/node_runner.ts';
export { createNodeState } from './workflow/node_state.ts';
export type { NodeState } from './workflow/node_state.ts';
export { NodeStatus } from './workflow/node_status.ts';
export { InvocationAbortedError, NodeReportedError, NodeTimeoutError } from './workflow/errors.ts';
export { AsyncQueue } from './utils/async_queue.ts';
export { isEvent } from './events/event.ts';
export type { NodeInfo, Route, RouteKey } from './events/event.ts';

// 第 31 回: 関数をノードにする FunctionNode と、直す入口 node。エージェント（BaseAgent）も、ノード（BaseNode）になった
export { FunctionNode } from './workflow/nodes/function_node.ts';
export type { FunctionNodeConfig, FunctionNodeHandler, FunctionNodeResult } from './workflow/nodes/function_node.ts';
export { node } from './workflow/node.ts';
export type { NodeOptions } from './workflow/node.ts';
export type { RunnableNode } from './workflow/graph.ts';
export { NodeSchemaValidationError } from './workflow/errors.ts';

// 第 32 回: グラフを回す Workflow。合流の JoinNode と、同じノードを列の数だけ並べて動かす ParallelWorker
export { Workflow } from './workflow/workflow.ts';
export type { WorkflowConfig } from './workflow/workflow.ts';
export { JoinNode } from './workflow/nodes/join_node.ts';
export { ParallelWorker } from './workflow/nodes/parallel_worker.ts';
export type { ParallelWorkerConfig } from './workflow/nodes/parallel_worker.ts';

// 第 33 回: 人の確認を挟む。頼み RequestInput（ノードが出すと、そこで止まる）と、返事を作る createRequestInputResponse。Runner に、ワークフローをじかに渡せるようになった
// 本物の入口は、createRequestInputResponse・getRequestInputInterruptIds・hasRequestInputFunctionCall を出していない（返事は、functionResponse を自分で書く）。実行例のために、ここから出す
export { RequestInput, isRequestInput } from './workflow/request_input.ts';
export type { RequestInputParams } from './workflow/request_input.ts';
export { REQUEST_INPUT_FUNCTION_CALL_NAME, createRequestInputResponse, getRequestInputInterruptIds, hasRequestInputFunctionCall } from './workflow/utils/hitl_utils.ts';
export type { NodeResult } from './workflow/node_context.ts';
export type { RunnableRoot } from './workflow/run_node_as_invocation.ts';

// 第 34 回: 止まった所から戻す。続きの番では、終わったノードを動かさず、会話に残った結果を使う。失敗したノードをやり直す決まり RetryConfig（ノードの retryConfig に書く）
// 本物の入口は、reconstructNodeRuns を出していない。組み立て直した控えを実行例で見せるために、ここから出す
export type { ErrorClass, RetryConfig } from './workflow/retry_config.ts';
export { reconstructNodeRuns } from './workflow/utils/rehydration_utils.ts';
export type { RehydratedNode } from './workflow/utils/rehydration_utils.ts';

// 第 35 回: A2A（別々に動くエージェント同士が話す約束）の名刺 AgentCard と、それを作る関数。通信はまだしない（受ける側は第 36 回、呼ぶ側は第 38 回）
// 本物の入口も、AgentCard などの型は @a2a-js/sdk のもの。buildAgentSkills は、本物の入口からは出していない。テストのために、ここから出す
export { AGENT_CARD_PATH } from './a2a/types.ts';
export type { AgentCapabilities, AgentCard, AgentInterface, AgentProvider, AgentSkill } from './a2a/types.ts';
export { AgentCardBuilder, buildAgentSkills, getA2AAgentCard, isAgentCardBuilder } from './a2a/agent_card.ts';
export type { AgentCardBuilderOptions, GetA2AAgentCardOptions } from './a2a/agent_card.ts';

// 第 36 回: A2A で頼みを受ける側。エージェントをサーバーにする toA2a と、届いた頼みを Runner に渡す A2AAgentExecutor
// 本物の入口も toA2a と A2AAgentExecutor を出している。受付（DefaultRequestHandler など）は、本物では @a2a-js/sdk のもの。テストのために、ここから出す
export { toA2a } from './a2a/agent_to_a2a.ts';
export type { ToA2aOptions } from './a2a/agent_to_a2a.ts';
export { A2AAgentExecutor } from './a2a/agent_executor.ts';
export type { AgentExecutorConfig } from './a2a/agent_executor.ts';
export { createExecutorContext } from './a2a/executor_context.ts';
export type { ExecutorContext } from './a2a/executor_context.ts';
export { TaskState } from './a2a/a2a_event.ts';
export type { A2AEvent } from './a2a/a2a_event.ts';
export { DefaultRequestHandler, InMemoryTaskStore } from './a2a/server/default_request_handler.ts';
export type { AgentExecutor, ExecutionEventBus, RequestContext, TaskStore } from './a2a/server/default_request_handler.ts';
export { JsonRpcTransportHandler } from './a2a/server/json_rpc_transport_handler.ts';
export { A2AError } from './a2a/server/a2a_error.ts';
export type { Artifact, JSONRPCResponse, Message, Part as A2APart, DataPart, FilePart, TextPart, Task, TaskArtifactUpdateEvent, TaskStatus, TaskStatusUpdateEvent } from './a2a/types.ts';

// 第 37 回: ADK の出来事・中身（Event・Part）と、A2A の発言・中身（Message・Part）を、行き来させる関数
// 本物の入口が出しているのは toA2APart と toGenAIPart の 2 つだけ。出来事を直す toA2AMessage・toAdkEvent は、実行例とテストのために、ここから出す
export { toA2APart, toGenAIPart } from './a2a/part_converter_utils.ts';
export { toA2AMessage, toAdkEvent } from './a2a/event_converter_utils.ts';
export { A2AMetadataKeys } from './a2a/metadata_converter_utils.ts';
export type { SessionIds } from './a2a/metadata_converter_utils.ts';
export type { TaskEvent } from './a2a/server/default_request_handler.ts';

// 第 38 回: A2A で頼む側。遠くのエージェントを、サブエージェントと同じ形で使う RemoteA2AAgent
// 本物の入口も RemoteA2AAgent を出している。送る係の形（Client）は、本物では @a2a-js/sdk のもの
export { RemoteA2AAgent } from './a2a/a2a_remote_agent.ts';
export type { RemoteA2AAgentConfig } from './a2a/a2a_remote_agent.ts';
export type { Client } from './a2a/client/client.ts';
export { AdkMetadataKeys } from './a2a/metadata_converter_utils.ts';
export type { MessageSendParams } from './a2a/types.ts';
