# mini-adk

Google の Agent Development Kit（ADK、TypeScript 版 [`@google/adk`](https://github.com/google/adk-js)）を、
本物のソースを読みながら、TypeScript で小さく作り直す練習のリポジトリです。
解説動画のシリーズ「ADK を作ってみる」と 1 回ずつ対応しています。

## 決まり

1. **本物を読む** … 手本は google/adk-js の v2.6.0（コミット 3e23741、Apache-2.0）。中心は `core/src`。
2. **同じ名前で小さく作る** … クラス・メソッド・型の名前は本物に合わせる（`LlmAgent`・`BaseLlm`・`FunctionTool`・`Event`・`Session`・`Runner` など）。
   本物にある機能のうち、その回に要らないものは作らない。作らなかったものは、その回の説明に書く。
3. **テストと実際の実行で確かめる** … `npm test`（vitest）が通ること。動かして見せる回は、実際に動かした出力を記録する。

モデルには Gemini の API キーを使いません。まず台本どおりに答える偽物のモデルで作り、
そのあと、手元の公式の `claude` コマンド（Claude のサブスクリプションでログイン済みのもの）を子プロセスとして呼ぶアダプタをつなぎます。
公式のコマンドをそのまま呼ぶだけで、ログイン情報を取り出したり、ほかの人に使わせたりはしません（自分のマシンで自分が使う前提）。

## 回とタグ

回ごとに 1 つ以上コミットし、その回の終わりにタグ（`ep02`、`ep03` …）を打ちます。
ある回の時点のコードは `git checkout ep05` のように取り出せます。

| タグ | 回 | 入るもの |
|---|---|---|
| `ep01` | 第 1 回 概要 | 骨組みだけ（package.json・tsconfig.json・空の `src/index.ts`・入口のテスト 1 つ） |
| `ep02` | 第 2 回 モデルの口 | `BaseLlm`・`LlmRequest`・`LlmResponse`・`Content` と `Part`・台本どおりに答える偽物のモデル `ScriptedLlm` |
| `ep03` | 第 3 回 claude コマンドをモデルにする ① | `ClaudeCliLlm`（`BaseLlm` を継ぐ。手元の `claude` コマンドを子プロセスとして呼び、文章だけを返す）・引数を組み立てる `buildClaudeArgs`・JSON を `LlmResponse` に直す `toLlmResponse` |
| `ep04` | 第 4 回 ツールを作る | `BaseTool`・`FunctionTool`（名前・説明・Zod のスキーマから、関数の宣言 `FunctionDeclaration` を作る）・宣言を `LlmRequest` に足す `processLlmRequest` と `registerToolDeclaration` |
| `ep05` | 第 5 回 claude コマンドをモデルにする ② | `ClaudeCliLlm` の関数呼び出し対応（宣言を指示文と返事のスキーマに直して渡し、`structured_output` の `functionCalls` を `functionCall` の `Part` に戻す）・`collectFunctionDeclarations`・`buildFunctionSystemInstruction`・`toJsonSchema`・`buildFunctionCallSchema` |
| `ep06` | 第 6 回 claude コマンドをモデルにする ③ | `ClaudeCliLlm` の失敗・時間切れ・使用量（`spawn` で起動する `execCommand`・`ClaudeCliError`・`parseClaudeResult`・`timeoutMs` と `abortSignal`・`toUsageMetadata` と `LlmResponse.usageMetadata`） |
| `ep07` | 第 7 回 エージェントループ | `LlmAgent`（`runAsync` → `runAsyncImpl` の `while (true)` → `runOneStepAsync` → `callLlmAsync`・`postprocess`・`runAndHandleError`）・道具を動かす `handleFunctionCallsAsync`・最小の `Event` と `isFinalResponse`・`getFunctionCalls`・`getFunctionResponses`・`populateClientFunctionCallId`・`maxLlmCalls` と `LlmCallsLimitExceededError`・`convertFunctionPartsToText` |
| `ep08` | 第 8 回 Event | `Event` の項目（`id`・`invocationId`・`author`・`actions`・`longRunningToolIds`・`branch`・`timestamp`）と作る関数 `createEvent`・`createNewEventId`・`EventActions` と `createEventActions`・`isDefaultEventActions`・`mergeEventActions`・道具が `actions` を書く所 `Context`（`actions` だけ）・`mergeParallelFunctionResponseEvents`・`newInvocationContextId`・`isFinalResponse` が `skipSummarization` を見る |
| `ep09` | 第 9 回 Session と SessionService | `Session` と `createSession`・`BaseSessionService`（`getOrCreateSession`・`appendEvent`）と `upsertSessionEvent`・`InMemorySessionService`（`createSession`・`getSession`・`deleteSession`・`appendEvent`）・セッションの出来事から依頼の `contents` を組み直す `getContents`・`LlmAgent.runAsync` の `session` と `invocationId` |
| `ep10` | 第 10 回 Runner | `Runner`（`runAsync` → `resolveSession` でセッションを取り出す → `appendNewMessageToSession` で質問を足す → `agent.runAsync` → `processAndAppendEvent` で出来事を足してから `yield`）・`runEphemeral`・`autoCreateSession`・`InMemoryRunner`・`SessionNotFoundError` |
| `ep11` | 第 11 回 State | `State`（`set` が `session.state` と `stateDelta` の両方に書く）・`Context.state` と `ReadonlyContext`・`appendEvent` の `temp:` の扱い（`trimTempDeltaState`）・`app:` と `user:` の状態（`mergeStates`）・指示文の `{key}` を埋める `injectSessionState`・`appendInstructions`・指示文を返す関数 `InstructionProvider`・`outputKey`・`Runner.runAsync` の `stateDelta` |
| `ep12` | 第 12 回 InvocationContext と ToolContext | `InvocationContext`（1 回の実行で 1 つの箱。`userContent`・`session`・`agent`・`runConfig`・`abortSignal`・`endInvocation`・`incrementLlmCallCount`・`clone`）・`requireAgent`・`createRunConfig`・`ReadonlyContext` と `Context` の読む口（`userContent`・`invocationId`・`userId`・`sessionId`・`agentName`・`session`・`abortSignal`）・別名の `ToolContext` と `CallbackContext`・`LlmAgent.runAsync(invocationContext)` と `createInvocationContext`（自分用の写し）・`processLlmRequest` の `toolContext` |
| `ep13` | 第 13 回 コールバック | `LlmAgent` の `beforeModelCallback`・`afterModelCallback`・`beforeToolCallback`・`afterToolCallback`（1 つでも配列でも）と `canonicalBeforeModelCallbacks` など・`handleBeforeModelCallback`・`handleAfterModelCallback`・`inheritUnsetModelFields`・`handleFunctionCallsAsync` の `beforeToolCallbacks` と `afterToolCallbacks`・`normalizeCallbackResponse`・`Promise.allSettled` で待つ |
| `ep14` | 第 14 回 サブエージェントと transfer_to_agent | `BaseAgent`（`name`・`description`・`parentAgent`・`subAgents`・`rootAgent`・`findAgent`・`findSubAgent`・`validateAgentName`。`runAsync` と `createInvocationContext` を `LlmAgent` から移した）・`LlmAgent` の `disallowTransferToParent`・`disallowTransferToPeers`・`isLlmAgent`・`getTransferTargets`・`buildTransferTool`・`AgentTransferLlmRequestProcessor`・`handleFunctionCallsPostprocess` と `getAgentByName`・`runAsyncImpl` の `stepTransferred`・`getContents` の `agentName`（ほかのエージェントの発言を「For context:」に）・`Runner` の `determineAgentForResumption` と `isRoutableLlmAgent` |
| `ep15` | 第 15 回 SequentialAgent・ParallelAgent・LoopAgent | モデルを持たない 3 つのエージェント `SequentialAgent`（順に）・`ParallelAgent`（同時に。`createBranchAbort`・`createBranchCtxForSubAgent`・`mergeAgentRuns`）・`LoopAgent`（繰り返し。`maxIterations`）・止める道具 `ExitLoopTool` と `EXIT_LOOP`・`InvocationContext.branch` と、出来事の `branch`・`getContents` の枝の絞り込み（`isSegmentPrefix`） |
| `ep16` | 第 16 回 AgentTool | エージェントを道具にする `AgentTool`（宣言の名前と説明は包んだエージェントのもの、引数は `request` の文字 1 つ。`runAsync` が新しい `Runner` と `InMemorySessionService` で使い捨てのセッションを作って子を回し、最後の発言の文章を返す）・`isAgentTool`・`AgentToolConfig`・`isInternalStateKey`・`publicState`・`INTERNAL_STATE_PREFIX`・`Part.thought` |
| `ep17` | 第 17 回 ストリーミング | 返事の届け方 `StreamingMode`（`NONE`・`SSE`・`BIDI`）と `RunConfig.streamingMode`・`LlmResponse.partial`（出来事にも載る）・`SSE` なら `stream = true` でモデルを呼ぶ `callLlmAsync`・partial の出来事を足さない `appendEvent` と `processAndAppendEvent`・partial を最後の答えにしない `isFinalResponse`・partial の関数呼び出しを動かさない `postprocess`・細切れを束ねる `StreamingResponseAggregator`・`ClaudeCliLlm` の stream の枝（`buildClaudeStreamArgs`・`streamCommand`・`parseClaudeStreamLine`・`toStreamResponse`） |
| `ep18` | 第 18 回 コマンドラインから動かす | `run` コマンド（`npm run adk -- run <エージェントのファイル>`）。入口 `src/cli_entrypoint.ts` → 引数を読む `createProgram` → `runAgent`・ファイルからエージェントを取り出す `AgentFile.load` と `isBaseAgent`・1 行ずつ聞く `runInteractively` と `getUserInput`・答えを書く `printEvent`・質問をファイルで渡す `--replay`・会話を残す `--save_session` と `--session_id`・続ける `--resume` |
| `ep19` | 第 19 回 まとめ | 新しい部品は無し（`src/` は `ep18` と同じ）。ここまでの部品だけをつなぐ実行例 `examples/ep19.ts`（1 回の質問が通る道を、入った関数の順に書く `trace`・全部の部品を通す `all`）と、作ったもの・作らなかったものの表 |
| `ep20` | 第 20 回 続編の地図 | 新しい部品は無し（`src/` は `ep19` と同じ）。作らなかった 5 つ（プラグイン・再開・ワークフロー・A2A・ライブ）を、どの順で、今あるどの行につないで作るかの表 |
| `ep21` | 第 21 回 プラグインとは何か | プラグインの形 `BasePlugin`（`name` と、何もしない割り込み口 14 個。継いで、使う所だけを上書きする）・見分ける `isBasePlugin`。**形だけで、`Runner` はまだプラグインを受け取らない**（登録して呼ぶ係は第 22 回） |
| `ep22` | 第 22 回 PluginManager | 登録したプラグインを順に呼び、最初に値を返した所で止める `PluginManager`（`registerPlugin`・`getPlugin`・`getPlugins`・`hasPlugins` と、口ごとの `run〜` 14 個）・`PluginCallbackName`・`RunnerConfig.plugins` と `Runner.pluginManager`・`InvocationContext.pluginManager`・`Runner` の `handleNewMessage`・`runAsyncWithPlugins`・`runWithPluginLifecycle`・`finishRun`・`notifyRunError`・`BaseAgent`・`LlmAgent`・`handleFunctionCallsAsync` からの呼び出し・`AgentToolConfig.includePlugins`・`toError`・`isInvocationCancellation` |
| `ep23` | 第 23 回 LoggingPlugin | 割り込み口ごとに、そこで見えるものを書くプラグイン `LoggingPlugin`（12 個の口。何も差し替えない）・道具の結果が失敗かを見分ける `classifyToolResultError` と `toolResultClassifier`・同じ失敗を 2 回書かないための印 `markToolErrorRecorded` と `popToolErrorRecorded`・書く先 `logger`（`setLogger` で差し替えられる） |
| `ep24` | 第 24 回 ReflectAndRetryToolPlugin | 失敗した道具を、理由と助言を付けてモデルにやり直させるプラグイン `ReflectAndRetryToolPlugin`（`maxRetries`・`throwExceptionIfRetryExceeded`・`trackingScope`・`reflectionGuidance`・`retryExceededGuidance`・`extractErrorFromResult`・`getScopeKey`）・失敗を数える `ScopedFailureTracker`・`TrackingScope` と `resolveScopeKey`・印の `REFLECT_AND_RETRY_RESPONSE_TYPE`・その印を失敗と見なす `classifyToolResultError` の決まり・`getErrorMessage`・`describeValueType` |
| `ep25` | 第 25 回 プラグインの残り | 全部のエージェントに同じ指示を足すプラグイン `GlobalInstructionPlugin`（文字なら `{key}` を埋め、関数なら返した文をそのまま使う）。ほかの 3 つ（`ContextFilterPlugin`・`ToolCallIntegrityPlugin`・`SecurityPlugin`）は、本物を読んだだけで、作っていない |
| `ep26` | 第 26 回 長く走るツール | 答えがすぐには出ない仕事を頼む `LongRunningFunctionTool`（説明の後ろに「途中の状態が返ったら、もう一度呼ばないで」の文を足す）・`BaseTool.isLongRunning`・呼び出しの id を集める `getLongRunningFunctionCalls`・関数呼び出しの `Event` に付く `longRunningToolIds`・長く走る道具が何も返さなければ、結果の出来事を作らない `handleFunctionCallsAsync` |
| `ep27` | 第 27 回 途中で止める | 答えを待つ間は止まるための設定 `ResumabilityConfig`（`Runner`・`InMemoryRunner` の `resumabilityConfig`）と `createResumabilityConfig`・答えの出ていない呼び出しを一歩の間覚える `PauseTracker`・`InvocationContext` の `isResumable`・`getUnresolvedLongRunningCallIds`・`shouldPauseInvocation`・`setAgentState`・係の進み具合を出来事に残す `EventActions.agentState`・`endOfAgent` と `createAgentStateEvent`・`LlmAgent`・`SequentialAgent`・`LoopAgent`・`ParallelAgent` が止まる所。**止まる所と残すものだけ。続きから動かす所は第 28 回** |
| `ep28` | 第 28 回 続きから動かす | 待っていた関数の返事を渡すと、同じ実行の続きが動く `Runner.runAsync`（返事の id から実行の id を探す `resolveInvocationId`・続きの箱を作る `setupContextForResumedInvocation`・返事を、呼び出したエージェントに届ける `determineAgentForResumption` の Case 1）・`findEventByFunctionCallId` と `findMatchingFunctionCall`・`InvocationContext` の `populateInvocationAgentStates` と `getEvents`・`hasPausedTrailingEvent`・`isLastBranchEventPaused`・`BaseAgent.loadAgentState`・`SequentialAgent`・`LoopAgent`・`ParallelAgent`・`LlmAgent` が、控えた所から始める所・途中の状態を、あとの返事で置き換える `getContents` |
| `ep29` | 第 29 回 ワークフローとは何か | 流れの中の 1 つの仕事 `BaseNode`（名前・説明・中身を書く場所 `runImpl`）と入口の `START`・次はどこかを表す `Edge`・ノードと辺の表 `Graph`（`getNextPendingNodes`・`validate`・`terminalNodeNames`）・使う人が書いた辺の列からグラフを作って確かめる `createGraphFromEdgeItems`・どの札にも合わないときの `DEFAULT_ROUTE`。**形だけで、ノードはまだ動かせない**（動かす係は第 30 回から） |
| `ep30` | 第 30 回 ノードを動かす係 | ノードを 1 つ動かす `executeChildNode`（箱を作り、`BaseNode.run` を回し、出来事を箱に控えて流し、箱を返す）・ノード 1 回分の箱 `NodeContext`（`runNode`・`output`・`route`・`interruptIds`・`state`・`abortSignal`）・状態の控え `NodeState`・`createNodeState` と名前 `NodeStatus`・出来事の通り道 `AsyncQueue`（`pushAndWait`）・`BaseNode.run` と `timeout`・`NodeTimeoutError`・`NodeReportedError`・`InvocationAbortedError`・`Event` の `output`・`route`・`nodeInfo` と `isEvent`。**動かせるのは 1 つずつ。グラフを回す `Workflow` は、まだ無い** |
| `ep31` | 第 31 回 関数とエージェントを、ノードにする | 関数をノードにする `FunctionNode`（値・約束・generator・`Content`・出来事を返せる。`ctx.state` に書いたものを、出来事に載せる）と、直す係の列 `NODE_BUILDERS`・入口 `node()`・エージェントもノード（`BaseAgent` が `BaseNode` を継ぐ。`runImpl`）・入力を user の発言にし、答えの文章を出力にする `runLlmAgentAsNode`・`LlmAgent` の `includeContents` と `getCurrentTurnContents`・入力と出力の形 `inputSchema`・`outputSchema` と `NodeSchemaValidationError`・辺の列と `ctx.runNode` に、関数とエージェントをそのまま書ける。**ノードを順に進める `Workflow` は、まだ無い** |
| `ep32` | 第 32 回 枝分かれと合流 | グラフを回す `Workflow`（整理券のあるノードを全部始め、どれか 1 つが終わるたびに次を積む。`maxConcurrency`。1 つが失敗したら兄弟に合図する）・整理券 `Trigger`・合流の `JoinNode`（前の全員が終わってから 1 回だけ動く）・同じノードを列の数だけ並べて動かす `ParallelWorker` と `node(…, { parallelWorker: true })`・枝の名前 `BranchPath`・`createSubBranch`・`commonPrefixOf`・`RunNodeOptions` の `useSubBranch`・`overrideBranch`・`overrideNodePath`。**続きから動かすこと・失敗のやり直し・`Runner` にじかに渡すことは、まだできない** |
| `ep33` | 第 33 回 ワークフローに人の確認を挟む | 人への頼み `RequestInput` と `isRequestInput`・頼みと返事を出来事の形にする `createRequestInputEvent`・`createRequestInputResponse`・返事の形を確かめる `responseSchema` と `interruptResponseMismatch`・届いた返事を読む `resolvedInterruptResponses`・`unwrapResponse`・返事が来たときの動き方 `rerunOnResume` と `ctx.resumeInputs`・`NodeResult`・`Runner` に `Workflow` をじかに渡す `runNodeAsInvocation`。終わったノードを飛ばす所は、まだ無い（第 34 回で足した） |
| `ep34` | 第 34 回 止まった所から戻す | Event の列から、ノードごとの控えを組み立て直す `reconstructNodeRuns` と `RehydratedNode`・終わったノードを動かさずに済ませる `isFastForwardable`・`makeFastForwardResult`・何回目の実行かまで入れた道 `runPath`・待ちに入ったノードの入力の控え・失敗したノードのやり直し `RetryConfig`（`retryConfig`）と `shouldRetryNode`・`getRetryDelaySeconds` |
| `ep35` | 第 35 回 A2A とは何か | 別々に動くエージェント同士が話す約束 A2A（v0.3.0）の、名刺の形 `AgentCard`・`AgentSkill`・`AgentInterface`（ライブラリを足さず、自分で書いた型）と置き場所 `AGENT_CARD_PATH`・エージェントから名刺を作る `AgentCardBuilder` と `getA2AAgentCard`・できることを並べる `buildAgentSkills`。**名刺を作るだけで、通信はまだできない**（受ける側は第 36 回、呼ぶ側は第 38 回） |
| `ep36` | 第 36 回 受ける側を作る | エージェントを、HTTP で頼みを受けるサーバーにする `toA2a`（`node:http` だけ。JSON-RPC の `message/send` と名刺）・届いた頼みを `Runner` に渡し、出来事を A2A の知らせに直す `A2AAgentExecutor`・`createExecutorContext`・`getFinalTaskStatusUpdate`・知らせを作る `a2a_event.ts`・受付 `DefaultRequestHandler`・`JsonRpcTransportHandler`・`InMemoryTaskStore`（本物は `@a2a-js/sdk` に任せている所）。**直せるのは文章だけ**（関数呼び出し・ファイルは第 37 回）。認証は無い |
| `ep37` | 第 37 回 やりとりの形を変換する | 中身を 1 つずつ行き来させる `toA2APart`・`toGenAIPart`（文章・考えの途中・ファイル・関数呼び出し・関数の結果・プログラムとその結果）・出来事を行き来させる `toA2AMessage`・`toAdkEvent`・メモの名前 `A2AMetadataKeys` と `getA2AEventMetadata`・`Part` の `inlineData` ほか 4 つ。第 36 回の `A2AAgentExecutor` が、これを使うようになり、**道具の呼び出しと結果も、返事待ちの中身も、相手に届く** |
| `ep38` | 第 38 回 呼ぶ側を作る | 遠くのエージェントを、サブエージェントと同じ形（`BaseAgent`）で使う `RemoteA2AAgent`・まだ見せていない出来事を選ぶ `toMissingRemoteSessionParts` と `presentAsUserMessage`・人の返事を待っている仕事に届ける `getUserFunctionCallAt`・控えを付ける `A2ARemoteAgentRunProcessor`・名刺を取ってきて確かめる `resolveAgentCard`・送る係 `Client`（`fetch` だけ）・時間切れの `fetchWithTimeout`・出来事の `customMetadata` |
| `ep39` | 第 39 回 2 つのエージェントをつないで動かす | 新しい部品は無し（`src/` は `ep38` と同じ）。頼む側と受ける側を、別々のプロセスで動かす実行例 `examples/ep39.ts`（プロセス A）・`examples/ep39_shop.ts`（プロセス B。A が起こす）と、流れた文字をそのまま控える中継 `startTap`・プロセスを起こす `startShop`（`examples/ep39_parts.ts`） |
| `ep40` | 第 40 回 ライブ（概要） | 新しい部品は無し（`src/` は `ep39` と同じ）。ライブ（声や映像のやりとり。本物の `Runner.runLive`）は、読むだけで、作っていない。ふつうの質問と何が違うのか・作らない理由・もし作るなら足す所を、下の「第 40 回」に書いた |
| `ep41` | 第 41 回 続編のまとめ | 新しい部品は無し（`src/` は `ep39` と同じ）。第 21〜39 回の部品を、1 つの実行に全部つないだ実行例とテスト。本物との大きさの比べと、まだ作っていないもの（MCP・Artifacts・Memory・Skills・Planner など）を、下の「第 41 回」に書いた |

第 19 回までで、1 回の質問が通る道はひととおりできています。第 20 回からは続編で、そこで作らなかったものを足していきます（まだ作っていないものは、下の「第 20 回」の表に予定として書いてあります）。

## 回ごとの中身

### 第 2 回 モデルの口（`ep02`）

エージェントがモデルを呼ぶ所を作りました。呼ぶ側が `generateContentAsync` に `LlmRequest` を 1 つ渡し、
呼ばれる側が `LlmResponse` を `yield` で返し、呼ぶ側が `for await` で受け取ります。

| ファイル | 中身 | 本物であたる所（adk-js/） |
|---|---|---|
| `src/genai_types.ts` | `Content`・`Part`・`FunctionCall`・`FunctionResponse`・`GenerateContentConfig` | 本物は `@google/genai` の型をそのまま使う（`core/src/models/llm_request.ts` の先頭の import） |
| `src/models/llm_request.ts` | `LlmRequest`（`model`・`contents`・`config`） | `core/src/models/llm_request.ts` の `interface LlmRequest` |
| `src/models/llm_response.ts` | `LlmResponse`（`content`・`errorCode`・`errorMessage`） | `core/src/models/llm_response.ts` の `interface LlmResponse` |
| `src/models/base_llm.ts` | `abstract class BaseLlm`（`model` と `generateContentAsync`） | `core/src/models/base_llm.ts` の `abstract class BaseLlm` |
| `src/models/scripted_llm.ts` | `ScriptedLlm`。台本（`responses`）を前から 1 つずつ返し、受け取った依頼を `requests` に残す | 本物の src には無い。テストの `core/test/tools/agent_tool_test.ts` の `ScriptedResponseLlm` が同じ形 |
| `examples/ep02.ts` | 呼ぶ側の例（`npm run ep02`） | `core/src/agents/llm_agent.ts` の `callLlmAsync`（`llm.generateContentAsync(...)` を呼び、`for await` で受け取る） |
| `test/ep02_models.test.ts` | 上の動きのテスト 9 個 | — |

作らなかったもの: `BaseLlm` の `connect`（ライブ接続）・`supportedModels`・`maybeAppendUserContent`・`isBaseLlm`、
`LlmRequest` の `toolsDict`（第 4 回で作った）・`liveConnectConfig`・キャッシュの設定、
`LlmResponse` の `partial`・`turnComplete`・`usageMetadata`・`finishReason` など。

確かめたこと: `async *` の関数は、呼んだだけでは中身が動かず、`for await` が 1 つ目を取りに来て初めて動き出します
（`npm run ep02` の 1 行目が「受け取った依頼は 0 件」になる）。

### 第 3 回 claude コマンドをモデルにする ①（`ep03`）

モデルの口（`BaseLlm`）の中身を、手元の公式の `claude` コマンドにしました。文章だけを返す所までです。
呼ぶ側は第 2 回と同じ形（`generateContentAsync` に `LlmRequest` を渡し、`for await` で `LlmResponse` を受け取る）で、
呼ばれる側の `ClaudeCliLlm` が、引数を組み立て、`claude` を子プロセスとして起動し、標準出力の JSON を `LlmResponse` に直して `yield` で返します。

`ClaudeCliLlm` は API キーもログイン情報も持ちません（`constructor` に、キーを受け取る引数がありません）。
渡すのは引数だけ、受け取るのは標準出力の JSON だけです。ログインしているのは `claude` コマンド自身です
（`claude auth status` の `authMethod` で確かめられます）。

| ファイル | 中身 | 本物であたる所（adk-js/） |
|---|---|---|
| `src/models/claude_cli_llm.ts` の `ClaudeCliLlm` | `BaseLlm` を継ぐ。`generateContentAsync` が、引数を組み立てる → 子プロセスを起動する → JSON を `LlmResponse` に直す → `yield` | `core/src/models/google_llm.ts` の `class Gemini extends BaseLlm`（`generateContentAsync` のストリーミングでない枝: `generateContent` → `createLlmResponse` → `yield llmResponse`） |
| 同じファイルの `buildClaudeArgs` | `claude` に渡す引数の列を作る（下の表） | `google_llm.ts` は、API に渡す `params`（`model`・`contents`・`config`）を作る |
| 同じファイルの `contentsToPrompt` | 発言の列（`contents`）を、1 つの文字列の入力に直す | 本物は `contents` をそのまま API に渡す |
| 同じファイルの `toLlmResponse` | JSON の `structured_output.text` を `LlmResponse` の `content` に、`is_error` なら `errorCode`・`errorMessage` に | `core/src/models/llm_response.ts` の `createLlmResponse` |
| 同じファイルの `RunCommand` | 子プロセスを起動する関数の型。`ClaudeCliLlm` に渡して差し替えられる（テストでは偽物を渡し、`claude` を呼ばない） | — |
| `examples/ep03.ts` | 呼ぶ側の例（`npm run ep03`。モデルを 1 回呼ぶ） | `core/src/agents/llm_agent.ts` の `callLlmAsync` |
| `test/ep03_claude_cli_llm.test.ts` | 上の動きのテスト 15 個（`claude` は呼ばない） | — |

`claude` に渡す引数（`buildClaudeArgs`）:

| 引数 | 意味 |
|---|---|
| `-p <入力>` | 画面を開かず、返事を標準出力に書いて終わる |
| `--model haiku` | どのモデルで答えるか |
| `--output-format json` | 返事の文章だけでなく、結果・使用量などをまとめた JSON を 1 つ書かせる |
| `--tools ""` | 組み込みの道具を 1 つも渡さない |
| `--strict-mcp-config` | 設定にある MCP サーバーをつながない |
| `--setting-sources ""` | ユーザー・プロジェクト・ローカルの設定ファイルを読まない |
| `--system-prompt <指示>` | 指示文を、こちらのものにする |
| `--json-schema <スキーマ>` | 返事を、スキーマどおりの JSON にさせる（JSON の `structured_output` に入って返る） |

確かめたこと（claude 2.1.339・haiku で、同じ質問を 1 回ずつ。数字は、返ってきた JSON の `usage` の
`input_tokens`＋`cache_creation_input_tokens`＋`cache_read_input_tokens`。環境によって変わります）:

| 呼び方 | 読み込んだトークン |
|---|---|
| 上の引数を全部付ける | 1,105 |
| `--system-prompt` を外す | 4,317 |
| `--tools ""` を外す | 33,327 |
| `--strict-mcp-config` と `--setting-sources ""` を外す | 997,192（うち `cache_creation_input_tokens` が 503,924） |

作らなかったもの: 関数呼び出し（第 5 回）、子プロセスの失敗・時間切れ・`abortSignal`・使用量（第 6 回）、ストリーミング、
本物の `LLMRegistry`（モデルの名前からクラスを探す登録簿。`core/src/models/registry.ts`）。

規約の注意: 公式のコマンドをそのまま呼ぶだけです。ログイン情報（トークンなど）を取り出したり、ほかの道具に渡したりしません。
自分のマシンで自分が使う前提で、ほかの人に使わせるサービスにはしません。規約は変わることがあるので、使う前に自分で確かめてください。

### 第 4 回 ツールを作る（`ep04`）

道具（ツール）を作りました。道具は、モデルが「これを動かしてほしい」と頼める関数です。
モデルは TypeScript の関数を直接は見られないので、名前・説明・引数の形を書いた「関数の宣言」（`FunctionDeclaration`）を、
モデルへの依頼（`LlmRequest`）に入れて知らせます。この回は、宣言を作って `LlmRequest` に足す所までです（モデルは呼びません）。

呼ぶ側が `tool.processLlmRequest({ llmRequest })` を呼ぶと、呼ばれる側の `BaseTool.processLlmRequest` が
`this._getDeclaration()` で宣言を作り（`FunctionTool` が、Zod のスキーマを `toSchema` → `zodObjectToSchema` で直す）、
`registerToolDeclaration` が、道具そのものを `llmRequest.toolsDict` に、宣言を `llmRequest.config.tools` に足します。

| ファイル | 中身 | 本物であたる所（adk-js/） |
|---|---|---|
| `src/tools/base_tool.ts` | `abstract class BaseTool`（`name`・`description`・`_getDeclaration`・`runAsync`・`processLlmRequest`） | `core/src/tools/base_tool.ts` の `abstract class BaseTool`（70〜182 行） |
| `src/tools/function_tool.ts` の `FunctionTool` | `BaseTool` を継ぐ。`_getDeclaration` が宣言を作り、`runAsync` が引数を Zod で確かめてから `execute` を呼ぶ | `core/src/tools/function_tool.ts` の `class FunctionTool`（225 行〜）の `constructor`・`_getDeclaration`・`runAsync`・`validateArgs` |
| 同じファイルの `toSchema`・`zodObjectToSchema` | Zod のオブジェクトのスキーマを、宣言に入れる `Schema` に直す（Zod の `toJSONSchema` を使い、`additionalProperties` を消し、`type` を大文字にする） | `function_tool.ts` の `toSchema`（137〜149 行）、`core/src/utils/simple_zod_to_json.ts` の `zodObjectToSchema` の Zod v4 の枝（136〜171 行） |
| `src/models/llm_request.ts` の `toolsDict`・`registerToolDeclaration`・`registerTool` | 道具そのものを `toolsDict` に、宣言を `config.tools` の `functionDeclarations` に足す | `core/src/models/llm_request.ts` の `toolsDict`（51 行）・`registerToolDeclaration`（425〜448 行）・`registerTool`（454〜464 行） |
| `src/genai_types.ts` の `FunctionDeclaration`・`Schema`・`Tool`、`GenerateContentConfig.tools` | 宣言と、その入れ物の型 | 本物は `@google/genai` の型をそのまま使う |
| `examples/ep04.ts` | 呼ぶ側の例（`npm run ep04`。モデルは呼ばない） | `core/src/agents/llm_agent.ts` の `runOneStepAsync` の中の、道具を 1 つずつ回す for 文の `await tool.processLlmRequest({toolContext, llmRequest})`（2665〜2666 行） |
| `test/ep04_function_tool.test.ts` | 上の動きのテスト 19 個 | — |

`npm run ep04` で足される宣言:

```json
{
  "name": "get_weather",
  "description": "都市の今の天気を返す。",
  "parameters": {
    "type": "OBJECT",
    "properties": {
      "city": { "type": "STRING", "description": "都市の名前。例: 東京" }
    },
    "required": ["city"]
  }
}
```

本物との違い:

- `LlmRequest.toolsDict` は、本物では省けません。mini-adk は、道具を使わない第 2 回・第 3 回の依頼がそのまま書けるように、省けるようにしました
  （省いた依頼に道具を足すときは、`registerToolDeclaration` が `Object.create(null)` で作ります）。
- 同じ名前の道具を 2 回足すと、いつも `Duplicate tool name: <名前>` のエラーにします。本物は、先に入っているのが
  「モデルの中で動く道具」（in-model tool）のときだけ、エラーにせず置き換えます。
- `runAsync` のエラーの文は、`Error in tool '<名前>': ` に、もとのエラーの `message` を続けたものです。本物は `formatError` で文にします。

作らなかったもの: 道具に渡す文脈（`toolContext`。第 12 回）、`runAsync` を呼ぶ側（エージェントのループ。第 7 回）、
`ToolOptions` の `response`（戻り値のスキーマ）・`isLongRunning`・`customMetadata`・`requireConfirmation`（人の確認）、
Zod v3 と、`@google/genai` の `Schema` を直接書いた `parameters`、ライブ用の `_callLive`、`isBaseTool`・`isFunctionTool`、道具の束（toolset）、
`zodObjectToSchema` の中の `readOnly` の削除と数・長さの制約の直し。

まだできないこと（第 4 回の時点）: 宣言は `LlmRequest` に入りましたが、`ClaudeCliLlm` はまだ `config.tools` を読みません。
宣言を `claude` コマンドに伝え、返事を関数呼び出しに戻すのは第 5 回です。

### 第 5 回 claude コマンドをモデルにする ②（`ep05`）

`ClaudeCliLlm` が、関数の宣言（第 4 回で `LlmRequest` の `config.tools` に入れたもの）を読み、
モデルの返事を関数呼び出し（`functionCall` の `Part`）に戻すようにしました。

本物の `Gemini` は、宣言を `config.tools` に入れたまま API に渡し（`core/src/models/google_llm.ts` 300〜304 行）、
返事の `candidate.content` をそのまま `LlmResponse` にします（`core/src/models/llm_response.ts` 176〜180 行）。
Gemini には関数呼び出しの口があるので、`functionCall` の `Part` が、はじめから返事に入っています。
`claude` コマンドは `--tools ""` で道具の口を閉じているので、宣言を**指示文**と**返事のスキーマ**に直して伝え、
返ってきた `structured_output` を `functionCall` の `Part` に組み立て直します。呼ぶ側から見ると、Gemini と同じ形の `LlmResponse` が返ります。

本物にも、口の無いモデルのための同じ考えの直し方があります。Gemma 3 用の `Gemma`（`core/src/models/gemma_llm.ts`）は、
宣言を JSON にして指示文に足し（`moveFunctionCallsIntoSystemInstruction` → `buildGemmaFunctionSystemInstruction`）、
返事の文章の中から JSON を探して `functionCall` の `Part` に置き換えます（`extractFunctionCallsFromResponse`）。
mini-adk は `--json-schema` で返事の形を決められるので、文章の中から JSON を探す所がありません。

| ファイル | 中身 | 本物であたる所（adk-js/） |
|---|---|---|
| `src/models/claude_cli_functions.ts` の `collectFunctionDeclarations` | `config.tools` から宣言を全部集める | `gemma_llm.ts` の `moveFunctionCallsIntoSystemInstruction` の中の for 文（726〜736 行） |
| 同じファイルの `buildFunctionSystemInstruction` | 宣言を JSON にして並べ、呼び方の決まりを書いた文章を作る | `gemma_llm.ts` の `buildGemmaFunctionSystemInstruction`（672〜689 行） |
| 同じファイルの `toJsonSchema` | 宣言の引数の形（`type` が大文字）を、JSON Schema（小文字）に直す | 第 4 回の `zodObjectToSchema` が大文字にしたものを戻す |
| 同じファイルの `buildFunctionCallSchema` | `--json-schema` に渡す返事のスキーマ（`text` と `functionCalls`。`functionCalls` の 1 つは、宣言ごとに `name` と `args` の形が決まる `anyOf`） | 本物には無い（Gemma は文章の中から JSON を探す） |
| `src/models/claude_cli_llm.ts` の `generateContentAsync` | 宣言があれば、指示文に空行で区切って足し、返事のスキーマを差し替える。依頼そのものは書き換えない | `gemma_llm.ts` の `Gemma.generateContentAsync`（930〜951 行。依頼の写しを作ってから直す） |
| 同じファイルの `toLlmResponse` | `structured_output.functionCalls` の 1 つ 1 つを `{ functionCall: { name, args } }` の `Part` に。`text` が空でなければ、その前に文章の `Part` | `gemma_llm.ts` の `extractFunctionCallsFromResponse`（789〜828 行）の `content.parts = [{functionCall}]` |
| 同じファイルの `buildClaudeArgs` の `jsonSchema` | 返事のスキーマを渡せるようにした（省けば第 3 回と同じ文章だけのスキーマ） | — |
| 同じファイルの `execCommand` | 子プロセスを起動する既定の関数を export した（実行例が包んで、標準出力を覗くため） | — |
| `examples/ep05.ts` | 呼ぶ側の例（`npm run ep05`。モデルを 1 回呼ぶ。道具は動かさない） | `core/src/agents/llm_agent.ts` の `callLlmAsync`（`llm.generateContentAsync(...)` を呼び、`for await` で受け取る） |
| `test/ep05_function_calls.test.ts` | 上の動きのテスト 18 個（`claude` は呼ばない） | — |

関数呼び出しの `id` は付けません。本物でも、`id` の無い関数呼び出しには、エージェントの側が `adk-` で始まる `id` を付けます
（`core/src/agents/llm_agent.ts` の `populateClientFunctionCallId(mergedEvent)` → `core/src/events/event.ts` 237〜243 行）。

作らなかったもの: これまでのやり取りに入った関数呼び出しと関数の結果を、入力の文章に直す所
（本物の Gemma では `convertContentPartsForGemma`。mini-adk の `contentsToPrompt` は、まだ文章の `Part` だけを読みます。道具を動かして結果を返すエージェントのループの回で作ります）、
`config.tools` を消すこと（本物の Gemma は写しから消す。mini-adk は依頼を書き換えず、そもそも `config.tools` を `claude` に渡しません）、
道具の名前が宣言にあるかの確かめ（スキーマの `enum` に任せています）。

### 第 6 回 claude コマンドをモデルにする ③（`ep06`）

`ClaudeCliLlm` が、子プロセスの失敗・時間切れ・中止を扱い、使用量を返すようにしました。

本物の `Gemini.generateContentAsync` は、API の失敗を自分では受け止めません（`core/src/models/google_llm.ts` の 253〜346 行は `try … finally` で、`catch` がありません）。
`generateContent` が投げたエラーは、呼ぶ側の `LlmAgent` の `runAndHandleError`（`core/src/agents/llm_agent.ts` 3413〜3484 行）が `catch` で受け、
`errorCode`・`errorMessage` の返事に直します。止めるための `abortSignal` は、`Runner.runAsync` → `InvocationContext` →
`callLlmAsync` の `llm.generateContentAsync(llmRequest, stream, invocationContext.abortSignal)`（3205〜3210 行）と渡り、
`Gemini` は `requestToSend.config.abortSignal` に入れて API の呼び出しに渡します（`google_llm.ts` 282〜284 行）。
`google_llm.ts` には、時間切れの扱いは書かれていません（`timeout` という文字が 0 個）。
使用量は、`createLlmResponse` が API の答えの `usageMetadata` を `LlmResponse` に入れます（`core/src/models/llm_response.ts` 174・183 行。失敗の返事にも入れる）。

mini-adk も同じ形にしました。子プロセスの失敗は `ClaudeCliError` を投げ（本物の `generateContent` が投げるのにあたる）、時間切れと中止は `AbortSignal` の理由
（`TimeoutError`・`AbortError`）をそのまま投げます。ただし `claude` は、API の失敗（例: 存在しないモデルの名前）のときも、終了コード 1 と一緒に
失敗の JSON（`is_error: true`）を標準出力に書くので、それは投げずに `errorCode`・`errorMessage` の返事にします。

| ファイル | 中身 | 本物であたる所（adk-js/） |
|---|---|---|
| `src/models/claude_cli_llm.ts` の `execCommand` | `spawn` で子プロセスを起動する。標準入力は閉じる。起動できない（`ENOENT` など）・終了コードが 0 でないときは `ClaudeCliError`。`signal` が止まったら子プロセスを止め、`signal.reason` を投げる。はじめから止まっていれば起動しない | `google_llm.ts` 331 行の `this.apiClient.models.generateContent(params)`（API を呼ぶ所） |
| 同じファイルの `ClaudeCliError` | 子プロセスの失敗。`exitCode`・`stdout`・`stderr` を持つ | — |
| 同じファイルの `parseClaudeResult` | 標準出力を `JSON.parse` する。読めない・オブジェクトでなければ `ClaudeCliError`（出力は 200 文字で切ってエラーの文に入れる） | — |
| 同じファイルの `generateContentAsync` の `stream`・`abortSignal` | 本物と同じ 3 つの引数にした。`AbortSignal.timeout(timeoutMs)` と `abortSignal` を `AbortSignal.any` で 1 つにまとめて `runCommand` に渡す。終了コードが 0 でなくても、標準出力が失敗の JSON なら、それを読む | `google_llm.ts` の `generateContentAsync`（205〜209 行）と、`abortSignal` を `config` に入れる 282〜284 行 |
| 同じファイルの `ClaudeCliLlmParams.timeoutMs` | 時間切れまでのミリ秒（既定は 120000 ＝ 2 分。この値は決めたもの） | 本物の `google_llm.ts` には無い |
| 同じファイルの `toUsageMetadata` | `claude` の `usage` を、本物と同じ名前の項目に直す: `promptTokenCount` ＝ `input_tokens`＋`cache_creation_input_tokens`＋`cache_read_input_tokens`、`cachedContentTokenCount` ＝ `cache_read_input_tokens`、`candidatesTokenCount` ＝ `output_tokens`、`totalTokenCount` ＝ その和 | `llm_response.ts` の `createLlmResponse` の `usageMetadata`（174 行） |
| 同じファイルの `toLlmResponse` | 使用量を、うまくいったときも失敗したときも `usageMetadata` に入れる。`is_error` で `api_error_status` があれば、その番号を `errorCode` にする | `llm_response.ts` 183・193・205・213 行、`llm_agent.ts` の `runAndHandleError` の `String(errorResponse.error.code …)`（3457 行） |
| `src/models/llm_response.ts` の `usageMetadata`、`src/genai_types.ts` の `GenerateContentResponseUsageMetadata` | 使用量の項目と型 | `llm_response.ts` 82 行（型は `@google/genai` のもの） |
| `examples/ep06.ts` | 呼ぶ側の例（`npm run ep06 -- <場合>`。`ok`・`model`・`timeout`・`abort` は `claude` を 1 回起動する。`missing`・`broken` は `claude` を呼ばない） | `llm_agent.ts` の `callLlmAsync`（呼ぶ行）と `runAndHandleError`（`catch`） |
| `examples/broken_claude.mjs` | 壊れた JSON を書く偽物のコマンド | — |
| `test/ep06_failures.test.ts` | 上の動きのテスト 25 個（`execCommand` は `claude` の代わりに `node` を起動して確かめる） | — |

`claude` の JSON の `subtype` は、`is_error` が `true` でも `success` のことがあります（存在しないモデルの名前で確かめた。claude 2.1.346）。
そのため、`errorCode` には `subtype` より先に `api_error_status`（このときは 404）を使います。

作らなかったもの: 失敗したときにもう一度呼ぶこと（本物は `@google/genai` の `retryOptions` を `httpOptions` に入れて SDK に任せる。`google_llm.ts` 352 行）、
エラーを返事に直す呼ぶ側（本物の `runAndHandleError`。エージェントのループの回で作ります）、
プラグインの `onModelErrorCallback`、使用量の `thoughtsTokenCount` などの細かい項目、`claude` の `total_cost_usd`。

### 第 7 回 エージェントループ（`ep07`）

1 人で回る、最小のエージェント `LlmAgent` を作りました。質問を 1 つ渡すと、
「モデルを呼ぶ → 返事に関数呼び出しがあれば道具を動かす → 結果を足して、もう一度モデルを呼ぶ」を、
モデルが関数を呼ばずに答えるまで繰り返し、途中の出来事（`Event`）を `yield` で 1 つずつ返します。

本物の `LlmAgent`（`core/src/agents/llm_agent.ts`）の形のままです。`runAsyncImpl` の `while (true)`（1694 行）が、
一歩（`runOneStepAsync`、2473〜2773 行）を `for await` で回し、最後の出来事が `isFinalResponse`（`core/src/events/event.ts` 191〜207 行）なら `break` します（1743〜1748 行）。
一歩の中では、`callLlmAsync`（3119 行〜）がモデルを呼び、`postprocess`（2775〜2878 行）が返事を出来事にして、
関数呼び出しがあれば `handleFunctionCallsPostprocess` → `core/src/agents/functions.ts` の `handleFunctionCallsAsync`（347〜377 行）が道具を動かします。
モデルや道具の流れが `Error` を投げたら、`runAndHandleError`（3413〜3484 行）が `errorCode`・`errorMessage` の出来事にします。
止まらないモデルへの備えは、モデルを呼ぶ回数の上限 `maxLlmCalls`（本物の既定は 500。`core/src/agents/run_config.ts` 331 行、数えるのは `callLlmAsync` の 3149 行）です。

| ファイル | 中身 | 本物であたる所（adk-js/） |
|---|---|---|
| `src/agents/llm_agent.ts` の `LlmAgent` | `runAsync`（入口）・`runAsyncImpl`（`while (true)`）・`runOneStepAsync`（依頼を毎回作り、道具の宣言を足し、モデルを呼ぶ）・`postprocess`（返事を出来事に。関数呼び出しがあれば道具を動かす）・`callLlmAsync`（回数を数えてモデルを呼ぶ）・`runAndHandleError` | `core/src/agents/llm_agent.ts` の同じ名前のメソッド |
| 同じファイルの `LlmCallsLimitExceededError`・`RunConfig.maxLlmCalls` | モデルを呼ぶ回数の上限（既定 500。0 以下なら上限なし） | `core/src/agents/invocation_context.ts` 194・243〜255 行、`core/src/agents/run_config.ts` 137・331 行 |
| 同じファイルの `RunContext` | 1 回の実行の間に持ち回るもの（これまでの発言・`abortSignal`・回数） | 本物の `InvocationContext`（第 12 回）のうち、使う所だけ |
| `src/agents/functions.ts` の `handleFunctionCallsAsync` | 関数呼び出しを全部（`Promise.all` で同時に）動かし、結果を呼び出しの順に並べた 1 つの出来事（role は `user`）にする。道具が無い・道具が投げたときは、エラーの文を結果にする | `core/src/agents/functions.ts` の `handleFunctionCallsAsync`・`handleFunctionCallList`・`executeSingleFunctionCall`・`callToolAsync`・`answerUnresolvableCall`・`normalizeCallbackResponse` |
| `src/events/event.ts` の `Event`・`getFunctionCalls`・`getFunctionResponses`・`isFinalResponse`・`populateClientFunctionCallId` | 出来事（`LlmResponse` に `author` を足しただけ）と、それを読む関数 | `core/src/events/event.ts` の同じ名前のもの |
| `src/models/claude_cli_functions.ts` の `convertFunctionPartsToText` | 2 回目からの依頼に入る関数呼び出しと関数の結果を、`claude` に読ませる文章の `Part` に直す | `core/src/models/gemma_llm.ts` の `convertContentPartsForGemma`（634〜663 行） |
| `examples/ep07.ts` | 呼ぶ側の例（`npm run ep07 -- claude`・`scripted`・`limit`。`claude` は、モデルを 2 回くらい呼ぶ） | `Runner.runAsync` を `for await` で回す側 |
| `test/ep07_llm_agent.test.ts` | 上の動きのテスト 25 個（`claude` は呼ばない） | — |

本物との違い:

- 本物は、出来事を `Runner` が `Session` に足し（`core/src/runner/runner.ts` 1216 行の `appendEvent`）、次の一歩で
  `CONTENT_REQUEST_PROCESSOR` が `session.events` から依頼の `contents` を組み直します（`core/src/agents/processors/content_request_processor.ts` 163 行）。
  mini-adk には、まだ `Session` も `Runner` も無いので、`runAsyncImpl` が出来事の `content` を `RunContext.contents` に足します。
- `Event` は、`LlmResponse` に `author` を足しただけです（`id`・`invocationId`・`timestamp`・`actions` などと `createEvent` は第 8 回）。
  `isFinalResponse` は、関数呼び出しと関数の結果があるかだけを見ます（本物は `partial`・`skipSummarization`・長く動く道具なども見る）。
- 止めたとき（`abortSignal`）、モデルが投げた `AbortError` は `runAndHandleError` が出来事にしますが、`runAsyncImpl` が止まっているのを見て、それを返さずに終わります（本物も、`for await` の中で `abortSignal?.aborted` を見て `return` する）。

作らなかったもの: 依頼を組み立てる `requestProcessors`（指示文・これまでの発言・エージェントの移り先など）と `responseProcessors`、
コールバック（第 13 回）、サブエージェントと `transfer_to_agent`（第 14 回）、道具の人の確認・認証・長く動く道具、
ストリーミング（`partial`、第 17 回）、再開（`agentState`）、`outputSchema` と `outputKey`、プラグイン。

### 第 8 回 Event（`ep08`）

エージェントが流す出来事（`Event`）を、本物と同じ項目にしました。出来事は、モデルの返事（`LlmResponse`）に、
`id`（英数字 8 文字）・`invocationId`（1 回の実行の id。`e-` で始まる）・`author`（誰の）・`timestamp`（いつの）・
`actions`（`EventActions`。この出来事で「したこと」）などを足したものです。作るのは `createEvent` だけで、無い項目を埋めます。

本物の `LlmAgent` は、一歩の最初に、もとになる出来事 `modelResponseEvent` を `createEvent` で作り（`core/src/agents/llm_agent.ts` 2615〜2619 行）、
モデルの返事が来たら、それを重ねて出来事にします（`createEvent({...modelResponseEvent, ...llmResponse})`、2830〜2835 行。`id` はもとのまま、`actions` は新しい入れ物）。
道具の結果の出来事は、道具に渡した `Context` の `actions` をそのまま載せて作り（`core/src/agents/functions.ts` 751〜763 行）、
同時に動かした道具の結果は `mergeParallelFunctionResponseEvents`（990〜1022 行）が `mergeEventActions`（`core/src/events/event_actions.ts` 248〜315 行）で 1 つにまとめます。
道具が `toolContext.actions.skipSummarization = true` と書くと、`isFinalResponse`（`core/src/events/event.ts` 191〜199 行）が `true` を返し、ループはモデルをもう呼ばずに止まります
（本物では `tools/exit_loop_tool.ts` 48〜49 行などが書く）。

エージェントは、出来事を `AsyncGenerator` で 1 つずつ `yield` します。受け取る側が引いた分だけ進むので、
1 つ目の出来事（関数呼び出し）で `break` すると、道具も 2 回目のモデルも動きません（`postprocess` の `yield` が、道具を動かす行より前にあるため。本物も 2850 行の `yield` が 2865 行より前）。

| ファイル | 中身 | 本物であたる所（adk-js/） |
|---|---|---|
| `src/events/event.ts` の `Event`・`CreateEventParams`・`createEvent`・`createNewEventId` | 出来事の項目と、作る関数 | `core/src/events/event.ts` 76〜186 行・372〜387 行 |
| 同じファイルの `isFinalResponse` | `actions.skipSummarization` か `longRunningToolIds` があれば `true`。でなければ、関数呼び出しも関数の結果も無いとき `true` | `event.ts` 191〜207 行 |
| `src/events/event_actions.ts` の `EventActions`・`createEventActions`・`isDefaultEventActions`・`mergeEventActions` | 「したこと」の入れ物と、作る・確かめる・重ねる関数 | `core/src/events/event_actions.ts` 36〜315 行 |
| `src/agents/context.ts` の `Context` | 道具に渡す文脈のうち、`actions` を書く所と `functionCallId` だけ | `core/src/agents/context.ts` の `class Context`（88〜105 行・114〜116 行） |
| `src/agents/invocation_context.ts` の `newInvocationContextId` | 1 回の実行の id（`e-` ＋ UUID） | `core/src/agents/invocation_context.ts` 785〜787 行 |
| `src/agents/functions.ts` の `executeSingleFunctionCall`・`buildResponseEvent`・`mergeParallelFunctionResponseEvents` | 道具に `Context` を渡し、結果を 1 つずつ出来事にして、1 つにまとめる | `core/src/agents/functions.ts` 582〜587 行・751〜763 行・990〜1022 行 |
| `src/agents/llm_agent.ts` | `runAsync` が `invocationId` を作り、`runOneStepAsync` が `modelResponseEvent` を作り、`postprocess` と `runAndHandleError` が `createEvent` で出来事を作る | `llm_agent.ts` 2615〜2619 行・2830〜2835 行・3465〜3470 行 |
| `src/tools/base_tool.ts`・`function_tool.ts` | `runAsync` に `toolContext` を渡せるようにし、`execute` の 2 つ目の引数にした | `core/src/tools/base_tool.ts` の `RunAsyncToolRequest`、`function_tool.ts` の `ToolExecuteFunction`（53〜56 行） |
| `examples/ep08.ts` | 呼ぶ側の例（`npm run ep08 -- scripted`・`skip`・`merge`・`break`・`claude`。`claude` だけが claude を起動する） | `Runner.runAsync` を `for await` で回す側 |
| `test/ep08_event.test.ts` | 上の動きのテスト 25 個（`claude` は呼ばない） | — |

本物との違い:

- `Context` は、本物では実行の文脈（`invocationContext`）を必ず受け取り、状態・ファイル・人の確認なども扱います。mini-adk は `actions` と `functionCallId` だけです（第 12 回で広げます）。
  `RunAsyncToolRequest.toolContext` も、本物では省けませんが、mini-adk は第 4 回のように `args` だけでも呼べるよう、省けるようにしました。
- `EventActions` は、`skipSummarization`・`stateDelta`・`artifactDelta`・`transferToAgent`・`escalate` の 5 つだけです。`mergeEventActions` は、`stateDelta` の書き込みの順の印を運びません。
- `createEvent` は、出来事に印の記号（`Symbol.for('google.adk.event')`）を付けません（本物は `isEvent` で使う）。`createNewEventId` は、id の作り方の差し替え（`setIdProvider`）をしません。
- 第 7 回のテストは、出来事の比べ方だけを直しました（第 8 回で足した項目を外してから、残りを `toEqual` で比べる。足した項目は第 8 回のテストで確かめる）。

作らなかったもの: `isEvent`、出来事の名前の書き方を変える `transformToCamelCaseEvent`・`transformToSnakeCaseEvent`（保存用）、`stringifyContent`・`getEventTokens`・思考（thought）の扱い、
長く動く道具（`longRunningToolIds` は、いつも空）、認証と人の確認の頼み、ストリーミング（`partial`、第 17 回）。

### 第 9 回 Session と SessionService（`ep09`）

会話を覚えるための入れ物 `Session` と、それをしまう係 `InMemorySessionService` を作りました。
`Session` は、`id`・`appName`・`userId`・`state`・`events`（これまでの出来事）・`lastUpdateTime` を持つだけのオブジェクトです。
`InMemorySessionService` は、セッションをメモリの中の表（`appName` → `userId` → `sessionId`）にしまい、
`createSession` で作り、`getSession` で取り出し、`appendEvent` で出来事を 1 つ足します。

`getSession` が返すのは、しまってあるものの**写し**です（本物は lodash の `cloneDeep`。`core/src/sessions/in_memory_session_service.ts` 133〜134 行）。
写しの `events` に `push` しても、しまってあるものは変わりません。それでも会話が残るのは、`appendEvent` が、
渡された写しと、しまってあるものの**両方**に足すからです（同じファイルの 296 行の `super.appendEvent({session, event})` と、
342〜343 行の `super.appendEvent({session: storageSession, event})`。足す所は `core/src/sessions/base_session_service.ts` 170〜198 行・`upsertSessionEvent` 241〜248 行）。

本物では、呼ぶ側は `Runner` です。`runAsync` の中で `getSession`（`core/src/runner/runner.ts` 433 行 → 316〜325 行）、
質問を `appendEvent`（700〜703 行）、エージェントの出来事を 1 つずつ `appendEvent`（1216〜1219 行）します。
エージェントは一歩ごとに `session.events` から依頼の `contents` を組み直します
（`core/src/agents/processors/content_request_processor.ts` 162〜179 行 → `content_processor_utils.ts` の `getContents`）。
mini-adk にはまだ `Runner` が無いので（第 10 回）、実行例 `examples/ep09.ts` の `turn` が、同じ順に手で呼びます。

| ファイル | 中身 | 本物であたる所（adk-js/） |
|---|---|---|
| `src/sessions/session.ts` | `Session`・`CompositeSessionKey`・`createSession` | `core/src/sessions/session.ts` 12〜80 行 |
| `src/sessions/base_session_service.ts` | `BaseSessionService`（`createSession`・`getSession`・`deleteSession` は抽象。`getOrCreateSession`・`appendEvent` は中身あり）・`upsertSessionEvent`・要求の型 | `core/src/sessions/base_session_service.ts` 19〜248 行 |
| `src/sessions/in_memory_session_service.ts` | `InMemorySessionService`。表は 3 段とも `Object.create(null)`。返すのは `structuredClone` の写し。`getSession` の `config`（`numRecentEvents`・`afterTimestamp`）。`appendEvent` は写しとしまったものの両方に足し、`lastUpdateTime` を出来事の `timestamp` にする | `core/src/sessions/in_memory_session_service.ts` 48〜349 行 |
| `src/agents/processors/content_processor_utils.ts` | `getContents`。`content` のある出来事の `content` を、写して順に並べる | `core/src/agents/processors/content_processor_utils.ts` の `getContents`（65〜113 行） |
| `src/agents/llm_agent.ts` | `runAsync` に `session`（渡すと、一歩ごとに `getContents(session.events)` で依頼を作る）と `invocationId` を足した。`newMessage` と `session` は、どちらか 1 つ | `core/src/agents/processors/content_request_processor.ts` 151〜179 行、`core/src/runner/runner.ts` の `runAsync` の `invocationId` |
| `examples/ep09.ts` | 呼ぶ側の例（`npm run ep09 -- copy`・`scripted`・`claude`・`forget`。`claude` と `forget` は claude を 2 回起動する） | `core/src/runner/runner.ts` の `runAsync`（第 10 回で `Runner` にする） |
| `test/ep09_session.test.ts` | 上の動きのテスト 29 個（`claude` は呼ばない） | — |

本物との違い:

- 状態の決まり（`app:`・`user:`・`temp:` で始まる項目と、`appState`・`userState`・`mergeStates`）は第 11 回です。第 9 回の時点では `actions.stateDelta` を、そのまま `session.state` に書きます
  （本物は `defineStateProperty` で書き、`__proto__` という名前の項目も安全に扱います。mini-adk はふつうの代入です）。
- 出来事にまだ `partial` が無いので（第 17 回）、`appendEvent` の最初の `if (event.partial) return event;` がありません。
- `getContents` は、枝（`branch`）・ほかのエージェントの発言の書き直し・関数の結果の並べ直し・`adk-` の id の取り外しをしません（並べ直しは第 28 回で足しました）。
- 警告は `console.warn` です（本物は `logger.warn`）。
- 本物と同じく、同じ `sessionId` でもう一度 `createSession` すると、しまってあるものを黙って置き換えます（エラーにしません）。

作らなかったもの: `listSessions`、`DatabaseSessionService`・`VertexAiSessionService`、`StaleSessionError`、`Runner`（第 10 回）、`State`（第 11 回）。

### 第 10 回 Runner（`ep10`）

全部をつなぐ係 `Runner` を作りました。呼ぶ側は `runner.runAsync({ userId, sessionId, newMessage })` を `for await` で回すだけです。
第 9 回の実行例が手で書いていた「セッションを取り出す → 質問を足す → エージェントを回す → 出来事を足す」を、`Runner` が本物と同じ順に引き受けます。

本物の `Runner.runAsync`（`core/src/runner/runner.ts` 391〜402 行）は `runAsyncInternal`（404〜593 行）に入り、
`resolveSession`（433 行 → 316〜325 行）でセッションを取り出します。無ければ `SessionNotFoundError`（439〜447 行。`autoCreateSession` が `true` なら `getOrCreateSession` で作る）。
質問は `setupContextForNewInvocation` → `handleNewMessage` → `appendNewMessageToSession`（651〜704 行）が、`author` が `user` の出来事にして `appendEvent` します（700〜703 行）。
そのあと `runAsyncWithPlugins`（944〜1020 行）が `runRoot`（1162〜1171 行。`agent.runAsync(invocationContext)` を回す）を `for await` で回し、
出来事を 1 つ受けるたびに `processAndAppendEvent`（989〜992 行 → 1179〜1222 行。`appendEvent` は 1216〜1219 行）で**足してから** `yield` します（997 行）。
そのため、呼ぶ側が出来事を受け取った時点で、その出来事はもうセッションにしまってあります。

`InMemoryRunner`（`core/src/runner/in_memory_runner.ts` 38〜86 行）は、しまう係に `InMemorySessionService` を入れた `Runner` です（`appName` の既定は `'InMemoryRunner'`）。
`runEphemeral`（`runner.ts` 336〜368 行）は、使い捨てのセッションを作って回し、`finally` で消します。

| ファイル | 中身 | 本物であたる所（adk-js/） |
|---|---|---|
| `src/runner/runner.ts` の `Runner` | `constructor`（`appName`・`agent`・`sessionService`・`autoCreateSession`）・`resolveSession`・`runEphemeral`・`runAsync`・`appendNewMessageToSession`・`processAndAppendEvent` | `core/src/runner/runner.ts` の同じ名前のもの（274〜308・316〜325・336〜368・391〜593・651〜704・1179〜1222 行） |
| 同じファイルの `RunnerConfig`・`RunnerRunAsyncParams`・`RunEphemeralParams` | 渡すものの型 | `runner.ts` の `RunnerConfig`（126〜201 行）と、`runAsync`・`runEphemeral` の引数 |
| `src/runner/in_memory_runner.ts` の `InMemoryRunner` | `Runner` を継ぎ、`InMemorySessionService` を入れる | `core/src/runner/in_memory_runner.ts` |
| `src/errors/session_not_found_error.ts` の `SessionNotFoundError` | セッションが見つからないときのエラー | `core/src/errors/session_not_found_error.ts` |
| `examples/ep10.ts` | 呼ぶ側の例（`npm run ep10 -- order`・`break`・`missing`・`ephemeral`・`claude`。`claude` だけが claude を 2 回起動する） | `Runner.runAsync` を `for await` で回す側 |
| `test/ep10_runner.test.ts` | 上の動きのテスト 22 個（`claude` は呼ばない） | — |

本物との違い:

- 本物は、実行の文脈（`InvocationContext`）を作ってエージェントに渡します（`createInvocationContext`、595〜649 行）。mini-adk は第 12 回まで `InvocationContext` が無いので、
  `agent.runAsync({ session, invocationId, runConfig, abortSignal })` をそのまま渡します。`LlmAgent` は第 9 回のままです。
- プラグイン（`beforeRun`・`onUserMessage`・`onEvent`・`afterRun` のコールバック）、止まった実行の再開（`resumabilityConfig`）、ワークフロー、ファイル（`artifactService`）、記憶（`memoryService`）、
  出来事の圧縮（`eventsCompactionConfig`）、実行の記録（`recordInvocation`）、道具の後片付け（`close`）、止めたときの出来事を作る `synthesizeAbortEvents` は作っていません。
- 質問と一緒に状態の変更を渡す `stateDelta` は、第 11 回で足しました。`customMetadata`・ライブ（`runLive`）も作っていません。
- `appName` は必ず渡します（本物は `app` から取れるので省ける）。
- 止めたときは、本物と同じく、受け取ったあと（`processAndAppendEvent` の前と後）に `abortSignal` を見て `break` します。

作らなかったもの: `App`、`isRunner`、`runLive`、`close` と `Symbol.asyncDispose`、`InMemoryArtifactService`・`InMemoryMemoryService`。

### 第 11 回 State（`ep11`）

状態（`session.state`。キーと値の入れ物）を、道具が書き、指示文が読めるようにしました。

道具が `toolContext.state.set(key, value)` を呼ぶと、`State` は同じ値を **2 か所**に書きます（`core/src/sessions/state.ts` 128〜135 行）。
1 つは `value`（実行中の `session.state` そのもの）、もう 1 つは `delta`（この呼び出しの `actions.stateDelta` そのもの）です。
どちらも、`Context` の `constructor` が `new State(options.invocationContext.session.state, this.eventActions.stateDelta)` で渡した入れ物です（`core/src/agents/context.ts` 97〜100 行）。

`stateDelta` は、道具の結果の出来事に載り（`core/src/agents/functions.ts` 761 行の `actions: toolContext.actions`）、`Runner` の `appendEvent` に届きます
（`core/src/runner/runner.ts` 1216〜1219 行）。`appendEvent` は、渡された写しと、しまってあるものの両方の `state` に移します
（`core/src/sessions/in_memory_session_service.ts` 296・343 行 → `core/src/sessions/base_session_service.ts` 170〜234 行）。
指示文の `{key}` は、一歩ごとに、モデルを呼ぶ前に `session.state` の値で埋まります
（`core/src/agents/processors/instructions_llm_request_processor.ts` 74〜88・139〜152 行 → `core/src/agents/instructions.ts` 167〜273 行）。

`npm run ep11 -- ways` で、2 か所のうち片方だけに書いて、どこから読めるかを確かめた結果:

| 書き方 | 同時に動いた隣の道具 | 次の一歩の指示文 | 次の質問の指示文 |
|---|---|---|---|
| `state.set`（両方） | 読める | 入る | 入る |
| `session.state` だけ | 読める | 入る | **入らない**（書いたのは写しなので、しまわれない） |
| `actions.stateDelta` だけ | **読めない**（まだ出来事が届いていない） | 入る（`appendEvent` が写しにも移すため） | 入る |

キーの頭の言葉で、届く範囲が変わります（`npm run ep11 -- prefix`）:

| キー | 届く範囲 |
|---|---|
| `memo` | そのセッションだけ |
| `temp:draft` | その実行の間だけ。出来事からも外れ、しまわれない |
| `user:name` | 同じアプリの、同じユーザーの全部のセッション |
| `app:notice` | 同じアプリの全員 |

指示文の `{key}` の決まり: 無い key は `Context variable not found` を投げます（モデルを呼ぶ前。`errorCode` の出来事にはならず、`runAsync` を回している側まで届く）。
`{key?}` なら、無ければ空の文字。`null` も空の文字。オブジェクトと配列は JSON。`${key}` や、キーの名前として読めない波かっこは、そのまま残ります。

| ファイル | 中身 | 本物であたる所（adk-js/） |
|---|---|---|
| `src/sessions/state.ts` の `State` | `get`・`set`・`has`・`setDefault`・`hasDelta`・`update`・`toRecord`・`APP_PREFIX`・`USER_PREFIX`・`TEMP_PREFIX` | `core/src/sessions/state.ts` の `class State`（29〜196 行） |
| `src/sessions/internal_state.ts` の `defineStateProperty` | `__proto__` という名前でも、自分の項目として書く | `core/src/sessions/internal_state.ts` 234〜245 行 |
| `src/agents/readonly_context.ts` の `ReadonlyContext` | 読むだけの文脈（`state` だけ） | `core/src/agents/readonly_context.ts` 17〜78 行 |
| `src/agents/context.ts` の `Context` | `ReadonlyContext` を継ぎ、`state` を足した | `core/src/agents/context.ts` 88〜112 行 |
| `src/agents/instructions.ts` の `injectSessionState` | 指示文の `{key}` を埋める | `core/src/agents/instructions.ts` 48〜318 行 |
| `src/agents/processors/instructions_llm_request_processor.ts` の `processAgentInstruction` | 指示文が文字なら埋め、関数ならそのまま使う | 同じ名前のファイルの 74〜88 行 |
| `src/models/llm_request.ts` の `appendInstructions` | 指示文を依頼に足す | `core/src/models/llm_request.ts` 353〜377 行 |
| `src/agents/llm_agent.ts` | `canonicalInstruction`・`outputKey` と `maybeSaveOutputToState`・道具に `invocationContext` を渡す | `core/src/agents/llm_agent.ts` 1349〜1359・1484〜1586 行 |
| `src/sessions/base_session_service.ts` | `appendEvent`（`temp:` を先に `state` に書く → 出来事から外す → 残りを書く）・`trimTempDeltaState`・`mergeStates` | `core/src/sessions/base_session_service.ts` 170〜234・253〜271・300〜316 行 |
| `src/sessions/in_memory_session_service.ts` | `appState`・`userState` の表 | `core/src/sessions/in_memory_session_service.ts` 59〜66・76〜88・322〜340 行 |
| `src/runner/runner.ts` の `stateDelta` | 質問と一緒に、状態の変更を渡す | `core/src/runner/runner.ts` 688〜698 行 |
| `examples/ep11.ts` | 実行例（`npm run ep11 -- ways`・`prefix`・`template`・`output`・`claude`。`claude` だけが claude を 3 回くらい起動する） | — |
| `test/ep11_state.test.ts` | 上の動きのテスト 37 個（`claude` は呼ばない） | — |

本物との違い:

- 書き込みの順の印（`core/src/sessions/state_write_order.ts`）がありません。本物は、遅れて届いた古い `stateDelta` が、あとから書いた新しい値を巻き戻さないように、
  印を比べて飛ばします（`shouldApplyDeltaWrite`）。同時に動かした道具が同じ key を書いたときの直し（`functions.ts` の `applyLatestStateWrites`）もありません。
- 書いてよいキーと型を決める `schema`（`StateSchemaError`）、ADK の中だけで使う鍵（`__adk_internal_`）を外す所、`Runner` に渡された `stateDelta` の確かめ（`sanitizeCallerStateDelta`）はありません。
- 指示文の `{artifact.名前}`（ファイル）と、ワークフローの `{Class.field}` は埋めません（そのまま残ります）。
- `outputKey` は文章をそのまま書きます。本物は、`outputSchema` があれば JSON として読んでから書き、思考（`thought`）を除き、ほかのエージェントの出来事を飛ばします。
- `RunContext.session` は、いつもあるようにしました。`session` を渡さずに `agent.runAsync` を呼ぶと、実行の間だけの使い捨てのセッションになります。

作らなかったもの: `globalInstruction`・`staticInstruction`、`outputSchema`、コールバックから `state` を書くこと（第 13 回）。

### 第 12 回 InvocationContext と ToolContext（`ep12`）

文脈の箱を 2 段にしました。外側の `InvocationContext` は 1 回の実行（質問 1 つ）で 1 つ、内側の `Context` は道具の呼び出し 1 つに 1 つです。
`ToolContext` は、`Context` を道具の側から呼ぶ名前で、継いだクラスではなく別名です（`core/src/tools/tool_context.ts` 21〜24 行）。

外側の箱は `Runner` が実行のはじめに作り（`core/src/runner/runner.ts` 805〜813 行 → 595〜649 行）、エージェントが自分用に写します
（`core/src/agents/base_agent.ts` 335 行 → 542〜549 行の `{...parentContext, agent: this}`）。その写しが、一歩・後片付け・道具を動かす所へ渡り、
`executeSingleFunctionCall` が、関数呼び出し 1 つごとに `new Context({invocationContext, functionCallId, …})` を作ります（`core/src/agents/functions.ts` 582〜587 行）。

| もの | どこにある | 同時に動いた 2 つの道具で |
|---|---|---|
| `functionCallId`・`actions`（`stateDelta` など） | `Context` が自分で持つ | 別々 |
| `userContent`・`invocationId`・`userId`・`sessionId`・`agentName`・`session`・`abortSignal` | `InvocationContext` から引く | 同じ |

`npm run ep12 -- reuse` は、比べるために `Context` を 1 つだけ作って 2 つの道具で使い回します。`functionCallId` が同じになるので、
それをキーにして書いたものは、あとの道具が上書きします。本物の `requestConfirmation`・`requestCredential` も、`functionCallId` をキーにして
`actions` に書きます（`core/src/agents/context.ts` 191〜202・251〜267 行）。

エージェントが箱を写すときの決まり（`npm run ep12 -- copy`）:

| 項目 | 写したあと |
|---|---|
| `agent` | 自分に差し替わる |
| `endInvocation` | 別々。道具が `true` にしても、止まるのはそのエージェントのループだけ。呼んだ側の箱は変わらない |
| `session` | 同じものを指す |
| モデルを呼んだ回数（`maxLlmCalls` の数え係） | 同じ係を指す。1 回の実行の全員で数える |

| ファイル | 中身 | 本物であたる所（adk-js/） |
|---|---|---|
| `src/agents/invocation_context.ts` | `InvocationContext`・`InvocationCostManager`・`LlmCallsLimitExceededError`（`llm_agent.ts` から移した）・`requireAgent` | `core/src/agents/invocation_context.ts` 194〜256・297〜783・1363〜1371 行 |
| `src/agents/run_config.ts` | `RunConfig` と `createRunConfig`（`llm_agent.ts` から移した） | `core/src/agents/run_config.ts` 292〜333 行 |
| `src/agents/readonly_context.ts`・`src/agents/context.ts` | 外側の箱を読む口・`functionCallId`・`actions`・`state`・`abortSignal` | 同じ名前のファイルの 17〜78 行・88〜116 行 |
| `src/tools/tool_context.ts` | 別名 `ToolContext`・`CallbackContext` | 同じ名前のファイルの 21〜24 行 |
| `src/agents/functions.ts` | `invocationContext` を受け取り、`author` と `invocationId` もそこから取る | `core/src/agents/functions.ts` 71〜73・572〜764 行 |
| `src/agents/llm_agent.ts` | `runAsync(parentContext)`・`createInvocationContext`・`endInvocation` で止まる・`processLlmRequest` に `toolContext` を渡す | `core/src/agents/base_agent.ts` 328〜371・542〜549 行、`llm_agent.ts` 1734〜1741・2627〜2630・2677〜2682・3149 行 |
| `src/runner/runner.ts` の `createInvocationContext` | 実行のはじめに箱を作る | `core/src/runner/runner.ts` 595〜649 行 |
| `examples/ep12.ts` | 実行例（`npm run ep12 -- boxes`・`reuse`・`stop`・`copy`・`claude`。`claude` だけが claude を 2 回くらい起動する） | — |
| `test/ep12_context.test.ts` | 上の動きのテスト 23 個（`claude` は呼ばない） | — |

本物との違い:

- 箱が持つものは、ここまでの回で作ったものだけです。本物には、ファイル・記憶・認証の係、プラグイン、枝（`branch`）、再開、声の会話なども入ります。
- `Context` の `saveArtifact`・`searchMemory`・`requestCredential`・`requestConfirmation` などは、その係がまだ無いので作っていません。
- 第 11 回までの呼び方（`agent.runAsync({ newMessage })`・`new Context()`・`new ReadonlyContext({ session })`）も動くように、
  `toInvocationContext` と `runWithoutRunner` で `InvocationContext` に直しています。本物は `InvocationContext` だけを受け取ります。
- 型 `RunContext` は、`InvocationContext` に置き換えました。

作らなかったもの: コールバック（第 13 回。`CallbackContext` は名前だけ）、サブエージェントに箱を渡すこと（第 14 回）、枝（`branch`）。

### 第 13 回 コールバック（`ep13`）

モデルと道具の前後に、自分の関数で割り込めるようにしました。決まりは 1 つで、**何も返さなければそのまま進み、返せばそれが使われます**。

| コールバック | 受け取るもの | 返すと |
|---|---|---|
| `beforeModelCallback` | `context`・`request`（書き換えてよい） | モデルを呼ばず、それを返事にする。呼んだ回数にも数えない。`afterModelCallback` は呼ばれない |
| `afterModelCallback` | `context`・`response` | もとの返事と差し替わる（使用量は、もとの返事から引き継ぐ） |
| `beforeToolCallback` | `tool`・`args`（書き換えてよい）・`context` | 道具を動かさず、それを関数の結果にする。`afterToolCallback` は**呼ばれる** |
| `afterToolCallback` | `tool`・`args`・`context`・`response` | もとの結果と差し替わる。道具が投げたときも、`{ error }` を受け取って呼ばれる |

「前が返したとき、後は呼ばれるか」がモデルと道具で違うのは、後を呼ぶ行の場所が違うためです。モデルの後は、モデルの返事を受け取る `for await` の中にあり
（`core/src/agents/llm_agent.ts` 3214〜3226 行）、前が返すと、その手前の `return`（3135〜3138 行）で終わります。
道具の後は、道具を動かす `if` の外にあります（`core/src/agents/functions.ts` 640〜684 行が道具、702〜712 行が後）。

どれも配列で渡せます。前から順に呼び、はじめに何か返したもので止まります（`npm run ep13 -- list`）。

コールバックが投げたときは、道具が投げたときと違い、関数の結果（`{ error }`）にはなりません。`runAndHandleError` が `errorCode` の出来事にして、ループが止まります
（`npm run ep13 -- throw`。本物では `functions.ts` 944〜946 行 → `llm_agent.ts` 2917・2928〜2930 行 → `runAndHandleError`）。

前のコールバックで断っても、質問そのものは、もうセッションにしまってあります（`Runner` がエージェントを回す前に足すため）。次の質問のとき、依頼の `contents` に入ります
（`npm run ep13 -- history`）。モデルに見せたくないものは、断るだけでなく、毎回の `request` からも消します。`request.contents` は写しなので、書き換えてもセッションは変わりません。

| ファイル | 中身 | 本物であたる所（adk-js/） |
|---|---|---|
| `src/agents/llm_agent.ts` の型 8 つ（`SingleBeforeModelCallback` など） | コールバックの形 | `core/src/agents/llm_agent.ts` 527〜625 行 |
| 同じファイルの `normalizeCallbackArray`・`canonicalBeforeModelCallbacks` など | 1 つでも配列でも、配列に直す | 1426〜1473 行 |
| 同じファイルの `callLlmAsync`・`handleBeforeModelCallback`・`handleAfterModelCallback`・`inheritUnsetModelFields` | モデルの前と後 | 3119〜3279・3331〜3411・444〜458 行 |
| `src/agents/functions.ts` の `executeSingleFunctionCall`・`normalizeCallbackResponse` | 道具の前と後 | `core/src/agents/functions.ts` 572〜764・424〜437 行 |
| 同じファイルの `handleFunctionCallsAsync` | コールバックを渡す。`Promise.allSettled` で全部を待ってから投げる | 347〜377・882〜984 行 |
| `examples/ep13.ts` | 実行例（`npm run ep13 -- order`・`before`・`rewrite`・`list`・`throw`・`history`・`claude`。`claude` だけが claude を 2 回くらい起動する） | — |
| `test/ep13_callbacks.test.ts` | 上の動きのテスト 25 個（`claude` は呼ばない） | — |

本物との違い:

- 本物は、エージェントのコールバックの前に、プラグインの同じ名前のものを先に呼びます（`pluginManager.runBeforeModelCallback` など）。プラグインが返せば、エージェントのものは呼ばれません。mini-adk にはプラグインがありません。
- 使用量のほかの項目（`partial`・`turnComplete`・`modelVersion` など）の引き継ぎ、検索の出どころ（`groundingMetadata`）を足す所はありません。
- コールバックの型の戻り値に `void` を足しました（何も返さない関数を、そのまま渡せるように）。

作らなかったもの: エージェントの前後（`beforeAgentCallback`・`afterAgentCallback`。`core/src/agents/base_agent.ts`）、プラグインと `onModelErrorCallback`・`onToolErrorCallback`。

### 第 14 回 サブエージェントと transfer_to_agent（`ep14`）

エージェントの下に、別のエージェント（サブエージェント）を並べられるようにしました。モデルが `transfer_to_agent` を呼ぶと、その名前のエージェントが、同じ実行の中で続きを答えます。

`transfer_to_agent` は、名前を書くだけの道具です。`execute` は `toolContext.actions.transferToAgent = args.agent_name` と書いて `'Transfer queued'` を返すだけで、
相手のエージェントは動かしません（`core/src/agents/processors/agent_transfer_llm_request_processor.ts` 102〜108 行）。
動かすのは、道具を呼んだ側の `LlmAgent` です。関数の結果の出来事の `actions.transferToAgent` を読み、`getAgentByName` で相手を探し、
同じ `InvocationContext` で `nextAgent.runAsync(invocationContext)` を回して、相手の出来事をそのまま `yield` します
（`core/src/agents/llm_agent.ts` 2991〜3004 行・3101〜3117 行）。移した一歩のあとは、自分のモデルを呼び直しません（`stepTransferred`。1714〜1723・1743〜1748 行）。

| 移せる相手（`getTransferTargets`） | 条件 |
|---|---|
| 自分の `subAgents` | いつも |
| 親 | 親が `LlmAgent` で、`disallowTransferToParent` でない |
| 兄弟（親の `subAgents` から自分を除く） | 親が `LlmAgent` で、`disallowTransferToPeers` でない |

移せる相手がいると、一歩ごとに、依頼に 2 つが足されます（`AgentTransferLlmRequestProcessor.runAsync`。130〜155 行）。

- 指示文: 相手の名前と `description` を並べ、「ほかの係が合うなら `transfer_to_agent` を呼ぶ」と書いた英文（本物と同じ文）。
- 道具: `transfer_to_agent`。引数 `agent_name` の取れる値（`enum`）は、今の相手の名前だけ。だから道具は、一歩ごとに作り直します。
  相手にいない名前は引数の確かめで失敗し、道具の失敗としてモデルに返ります。

移った相手の依頼では、ほかのエージェントの出来事が「For context:」で始まる user の発言に直ります（`getContents` の `agentName`。
`core/src/agents/processors/content_processor_utils.ts` 88〜95・570〜636 行）。

次の質問は、最後に話したエージェントが受けます。`Runner` が、質問を足したあと、出来事を後ろから見て選びます
（`determineAgentForResumption`。`core/src/runner/runner.ts` 826〜832・1682〜1722 行）。ただし、そのエージェントか、その上の誰かが
`disallowTransferToParent` なら、根に戻ります（`isRoutableLlmAgent`。1780〜1792 行）。

| ファイル | 中身 | 本物であたる所（adk-js/） |
|---|---|---|
| `src/agents/base_agent.ts` | `BaseAgent`・`validateAgentName` | `core/src/agents/base_agent.ts` 99〜202・328〜371・480〜549・703〜767 行 |
| `src/agents/processors/agent_transfer_llm_request_processor.ts` | `getTransferTargets`・`hasTransferTargets`・`buildTransferTool`・`AgentTransferLlmRequestProcessor`・`AGENT_TRANSFER_LLM_REQUEST_PROCESSOR` | 同じ名前のファイルの 39〜209 行 |
| `src/agents/llm_agent.ts` | `BaseAgent` を継ぐ・`isLlmAgent`・`disallowTransferToParent`・`disallowTransferToPeers`・一歩ごとに係を呼ぶ・`handleFunctionCallsPostprocess`・`getAgentByName`・`stepTransferred` | `core/src/agents/llm_agent.ts` 683〜694・1037〜1051・1155〜1156・1231〜1238・1694〜1748・2880〜3005・3101〜3117 行 |
| `src/agents/processors/content_processor_utils.ts` | `getContents(events, agentName)`・`convertForeignEvent` | `core/src/agents/processors/content_processor_utils.ts` 65〜113・510〜512・570〜636 行 |
| `src/runner/runner.ts` | `determineAgentForResumption`・`isRoutableLlmAgent`・`agent` を `BaseAgent` に | `core/src/runner/runner.ts` 826〜832・1338〜1347・1619〜1723・1780〜1792 行 |
| `src/agents/invocation_context.ts`・`src/runner/in_memory_runner.ts` | `agent` の型を `BaseAgent` に | — |
| `examples/ep14.ts` | 実行例（`npm run ep14 -- tree`・`request`・`transfer`・`next`・`claude`。`claude` だけが claude を 4 回くらい起動する） | — |
| `test/ep14_transfer.test.ts` | 上の動きのテスト 35 個（`claude` は呼ばない） | — |

本物との違い:

- 本物の `LlmAgent` は、依頼を組み立てる係を列（`requestProcessors`）で持ち、移す係は列の最後に入ります。親にも兄弟にも移さず子もいないときは、列に入れません（1231〜1238 行。入れても相手は 0 人なので、足すものは同じく無い）。mini-adk は `runOneStepAsync` が毎回直に呼びます。
- 本物は、係が出した出来事の `transferToAgent` でも移ります（2533〜2551 行。止めた実行の再開のため）。mini-adk は、関数の結果の出来事だけです。
- 本物は、自分の出来事かどうかを枝（`branch`）でも見ます（`isOwnBranchEvent`）。mini-adk には枝が無いので、`author` だけで見ます。
- `determineAgentForResumption` の Case 1（最後の出来事が関数の結果なら、それを頼んだエージェント。再開のため）は、`ep14` の時点では作っていません（第 28 回で足しました）。
- `getContents` は、考えた過程（`thought`）の `Part` や、画像などの `Part` を見分けません。

作らなかったもの: エージェントの前後のコールバック（`beforeAgentCallback`・`afterAgentCallback`）、`clone`、声の会話（`runLive`）、
順に・同時に・繰り返し回す組み合わせのエージェント（第 15 回で作った）、エージェントを道具にする `AgentTool`（第 16 回）。

### 第 15 回 SequentialAgent・ParallelAgent・LoopAgent（`ep15`）

モデルを持たないエージェントを 3 つ作りました。どれも `BaseAgent` を継ぎ、`runAsyncImpl` の中で、子（`subAgents`）の `runAsync` に自分の箱を渡して回し、
子の出来事を受け取るたびに、そのまま `yield` するだけです。違うのは、子の回し方だけです。

| エージェント | 子の回し方 | 本物（adk-js/） |
|---|---|---|
| `SequentialAgent` | 前から 1 人ずつ（`for`） | `core/src/agents/sequential_agent.ts` の `runAsyncImpl`（93〜157 行。子を回すのは 127 行） |
| `ParallelAgent` | 全員の `runAsync` を先に呼び、`mergeAgentRuns` が `Promise.race` で、来た順に 1 本にまとめる | `core/src/agents/parallel_agent.ts` の `runAsyncImpl`（61〜141 行）・`mergeAgentRuns`（253〜293 行） |
| `LoopAgent` | 前から 1 人ずつを、`while` で繰り返す。子の出来事に `actions.escalate` があれば、その子が終わった所で止まる。`maxIterations` 周でも止まる | `core/src/agents/loop_agent.ts` の `runAsyncImpl`（119〜207 行。`escalate` は 176〜178 行） |

`escalate` を書くのは、道具の `exit_loop` です（`core/src/tools/exit_loop_tool.ts` 45〜51 行）。中身は 2 行で、`toolContext.actions.escalate = true` と
`toolContext.actions.skipSummarization = true` を書いて、空の文字を返すだけです。`escalate` は関数の結果の出来事に載り、`LoopAgent` が読んで止まります。
`skipSummarization` があると `isFinalResponse` が `true` を返すので、道具を呼んだ `LlmAgent` も、結果をまとめるためにモデルを呼び直しません。

`ParallelAgent` は、子ごとに枝（`branch`。「親の名前.子の名前」）を付けた箱を作ります（`createBranchCtxForSubAgent`。本物の 192〜208 行）。
出来事に枝が付き、依頼の `contents` を組み直すとき、兄弟の枝の出来事は外れます（`getContents` の `currentBranch` → `isSegmentPrefix`。本物の
`core/src/agents/processors/content_processor_utils.ts` 115〜121 行と `core/src/utils/branch_trie.ts` 15〜24 行）。同時に動く子どうしは、互いの途中の発言を読みません。
`ParallelAgent` の後に置いた子（枝なし）は、両方の枝の出来事を読みます。

`mergeAgentRuns` は、子ごとに次の出来事を 1 つだけ待ち、流し終えてから、その子の次を頼みます（本物の 268・276・281 行）。
そのため、1 人の子は、出した出来事が受け取られる（`Runner` がセッションに足す）まで先へ進みません。直の子の出来事に `escalate` があれば、
そこで終わり、兄弟の止める合図（`createBranchAbort` で作った、親とは別の `AbortController`）を止めます。

`npm run ep15 -- time` で、0.3 秒かかる偽物のモデルを 2 人つないで、かかった時間を比べた結果（手元の Mac。動かすたびに少し変わります）:

| 根 | かかった時間 |
|---|---|
| `SequentialAgent` | 610 ms |
| `ParallelAgent` | 310 ms |

| ファイル | 中身 | 本物であたる所（adk-js/） |
|---|---|---|
| `src/agents/sequential_agent.ts` | `SequentialAgent`・`isSequentialAgent` | `core/src/agents/sequential_agent.ts` 57〜157 行 |
| `src/agents/parallel_agent.ts` | `ParallelAgent`・`isParallelAgent`・`createBranchAbort`・`createBranchCtxForSubAgent`・`nextAgentRunStep`・`asksThisAgentToExit`・`mergeAgentRuns` | `core/src/agents/parallel_agent.ts` 21〜141・151〜293 行 |
| `src/agents/loop_agent.ts` | `LoopAgent`（`maxIterations`。省くと `Number.MAX_SAFE_INTEGER`）・`LoopAgentConfig`・`isLoopAgent` | `core/src/agents/loop_agent.ts` 62〜207 行 |
| `src/tools/exit_loop_tool.ts` | `ExitLoopTool`・`EXIT_LOOP` | `core/src/tools/exit_loop_tool.ts` 20〜57 行 |
| `src/utils/branch_trie.ts` | `isSegmentPrefix` | `core/src/utils/branch_trie.ts` 15〜24 行 |
| `src/agents/invocation_context.ts` | `branch` | `core/src/agents/invocation_context.ts` 130・317・486 行 |
| `src/agents/llm_agent.ts`・`src/agents/functions.ts` | 出来事に箱の `branch` を付ける・`getContents` に今の枝を渡す | `core/src/agents/llm_agent.ts` 2615〜2619 行、`core/src/agents/functions.ts` 762 行、`core/src/agents/processors/content_request_processor.ts` 171〜179 行 |
| `src/agents/processors/content_processor_utils.ts` | `getContents(events, agentName, currentBranch)`・`isEventBelongsToBranch` | `core/src/agents/processors/content_processor_utils.ts` 65〜121 行 |
| `examples/ep15.ts` | 実行例（`npm run ep15 -- seq`・`parallel`・`time`・`loop`・`max`・`claude`。`claude` だけが claude を 4〜8 回起動する） | — |
| `test/ep15_workflow_agents.test.ts` | 上の動きのテスト 35 個（`claude` は呼ばない） | — |

本物との違い:

- 本物の 3 つは、止めた実行の再開のための状態（`loadAgentState`・`setAgentState`・`createAgentStateEvent`・`PauseTracker`・`endOfAgents`）を持ちます。`ep15` の mini-adk にはありません（止まる所は第 27 回で足しました）。
- 声の会話（`runLiveImpl`）はありません（本物の `SequentialAgent` は、子に `task_completed` の道具を足します。`ParallelAgent` は本物でも未対応）。
- 本物は、閉じ忘れを防ぐ包み `Aclosing`（`core/src/utils/context_utils.ts`）で子の流れを回します。mini-adk は `for await` と `return()` です。
- 本物の v2.6.0 では、3 つのクラスに `@deprecated` が付いています（`Workflow` を使うように、と書いてある。`sequential_agent.ts` 78〜86 行・`parallel_agent.ts` 46〜54 行・`loop_agent.ts` 97〜105 行）。
- `LlmAgent` の `runAsyncImpl` が「自分の出来事か」を見るのは、まだ `author` だけです（本物は枝も見る。`isOwnBranchEvent`）。
- 本物の `runAndHandleError` は、エラーの出来事に `branch` を付けません（`llm_agent.ts` 3465〜3470 行）。mini-adk も同じです。

作らなかったもの: `Workflow`（本物の `core/src/workflow/`）、エージェントを道具にする `AgentTool`（第 16 回）、`isolationScope`。

### 第 16 回 AgentTool（`ep16`）

エージェントを、道具（ツール）として呼べるようにしました。親のエージェントのモデルが、子のエージェントを関数のように呼び、答えを関数の結果として受け取ります。
第 14 回の `transfer_to_agent` は、続きの返事を相手に任せます。`AgentTool` は、子の答えを受け取ったあと、親のモデルがもう 1 回呼ばれて、親が答えます。

`AgentTool` も、ほかの道具と同じ 2 つの仕事をします（本物は `core/src/tools/agent_tool.ts`）。

1. モデルに自分を知らせる（`_getDeclaration`。218〜253 行）… 名前と説明は、包んだエージェントの `name` と `description`（constructor の 206〜216 行）。
   引数は `request`（文字）1 つです（229〜242 行。エージェントに `inputSchema` が無いとき）。
2. 頼まれたら動く（`runAsync`。255〜389 行）… 呼ぶ側は、ほかの道具と同じ `core/src/agents/functions.ts` の `callToolAsync`（228 行の `tool.runAsync({args, toolContext})`）。

`runAsync` の中は、次の順です。

| 順 | すること | 本物（agent_tool.ts） |
|---|---|---|
| 1 | `request` の文字を、子への user の質問（`Content`）にする | 271〜282 行 |
| 2 | 子のための `Runner` を作る。しまう係は新しい `InMemorySessionService`。`appName` は親のもの（無ければ子の名前） | 284〜304 行 |
| 3 | 親の `state` を写して、子のセッションを作る。`temp:`・`_adk`・ADK の中だけのキーは写さない | 309〜320 行 |
| 4 | `runner.runAsync` で子を回す。出来事を受け取るたびに、`stateDelta` を親の `toolContext.state` に写し（`temp:` は除く）、中身のある最後の発言を覚える | 328〜356 行 |
| 5 | 最後の発言の文章の `Part` を改行でつないで返す（考え `thought` の `Part` は外す） | 358〜388 行 |

返した文字は、`executeSingleFunctionCall` が `{ result: … }` に直して（本物の `normalizeCallbackResponse`。functions.ts 424〜437 行）、関数の結果の出来事になります。
子の会話（質問・子のモデルの返事・子の道具の呼び出し）は、使い捨てのセッションにしか入らず、親のセッションには残りません。
子も、親の会話を読みません。子に届く依頼の `contents` は、`request` の文字 1 つだけです（呼ぶたびに新しいセッションなので、前の呼び出しも覚えていません）。
親に戻るのは、答えの文字と、`state` の変更だけです。

| ファイル | 中身 | 本物であたる所（adk-js/） |
|---|---|---|
| `src/tools/agent_tool.ts` | `AgentTool`（`_getDeclaration`・`runAsync`）・`AgentToolConfig`・`isAgentTool` | `core/src/tools/agent_tool.ts` 95〜144・189〜390 行 |
| `src/sessions/internal_state.ts` | `INTERNAL_STATE_PREFIX`・`isInternalStateKey`・`publicState` | `core/src/sessions/internal_state.ts` 21〜52・164〜166・253〜266 行 |
| `src/genai_types.ts` | `Part.thought` | `@google/genai` の `Part` |
| `examples/ep16.ts` | 実行例（`npm run ep16 -- declare`・`call`・`state`・`claude`。`claude` だけが claude を 3 回くらい起動する） | — |
| `test/ep16_agent_tool.test.ts` | 上の動きのテスト 22 個（`claude` は呼ばない。確かめる中身は、本物のテスト `core/test/tools/agent_tool_test.ts` の同じ名前の場合に合わせた） | — |

本物との違い:

- 包んだエージェントの `inputSchema`・`outputSchema`（引数を JSON の文字にして渡し、答えを JSON として確かめて返す。本物の 61〜90・221〜228・267〜270・362〜378 行）は作っていません。mini-adk の `LlmAgent` に、まだその項目が無いためです。
- 子の `Runner` に渡す係のうち、ファイル（`ForwardingArtifactService`）・記憶・認証・プラグイン（`includePlugins`）・キャッシュの設定（`resolveChildContextCacheConfig`）は、mini-adk に無いので渡していません。
- 検索の根拠を `state` に写す `propagateGroundingMetadata` と、Vertex AI のときに宣言へ返り値の形（`response`）を足す分かれ道（245〜250 行）はありません。
- `skipSummarization` は、本物と同じく受け取って持つだけで、`toolContext.actions` には書きません（本物の 259〜265 行の注。書くと、親の関数の結果の出来事が最後の答えに見え、親のループが止まってしまうため）。
- 子の流れを閉じる包み `Aclosing` の代わりに、`for await` を使います（途中で `return` すると、`return()` が呼ばれて閉じます）。

### 第 17 回 ストリーミング（`ep17`）

モデルの返事を、できあがるのを待たずに、細切れ（partial）で受け取れるようにしました。
本物では、1 回の実行の設定 `RunConfig` の `streamingMode` で決めます（`core/src/agents/run_config.ts` 23〜37・77 行）。
既定は `StreamingMode.NONE`（返事を 1 つの出来事で届ける）で、`StreamingMode.SSE` にすると、細切れの出来事（`partial: true`）が順に流れ、
最後に全部の文章の出来事（`partial: false`）が来ます。`StreamingMode.BIDI` は `createRunConfig` が断ります（335〜341 行。声の会話は `Runner.runLive` の受け持ち）。

呼ぶ側と呼ばれる側の順:

| 順 | すること | 本物（adk-js/core/src/） | mini-adk |
|---|---|---|---|
| 1 | `callLlmAsync` が `streamingMode === SSE` を `stream` にして、モデルの `generateContentAsync` を呼ぶ | `agents/llm_agent.ts` 3204〜3210 行 | `src/agents/llm_agent.ts` 491〜495 行 |
| 2 | モデルが `stream` を見て、細切れを `yield` する。束ねる係に通し、最後に束ねた返事を `yield` | `models/google_llm.ts` 306〜329 行（`generateContentStream` → `aggregator.processResponse` → `aggregator.close()`）と `utils/streaming_utils.ts` の `GeminiStreamingResponseAggregator`（374〜522 行） | `src/models/claude_cli_llm.ts` の stream の枝（467〜487 行）と `src/utils/streaming_utils.ts` の `StreamingResponseAggregator` |
| 3 | 返事を出来事にする。partial の関数呼び出しは動かさない | `agents/llm_agent.ts` の `postprocess`（2859〜2863 行） | `src/agents/llm_agent.ts` 407〜409 行 |
| 4 | partial でない出来事の後だけ、次の返事のために出来事の id を作り直す（1 つの返事の細切れと、束ねた出来事は同じ id） | `agents/llm_agent.ts` の `runOneStepAsync`（2752〜2757 行） | `src/agents/llm_agent.ts` 362〜364 行 |
| 5 | partial は最後の答えではない。流れが partial のまま終わったら、警告してループを止める | `events/event.ts` の `isFinalResponse`（204 行）、`agents/llm_agent.ts` の `runAsyncImpl`（1750〜1753 行） | `src/events/event.ts` 82 行、`src/agents/llm_agent.ts` 299〜302 行 |
| 6 | partial の出来事は、セッションに足さずに `yield` だけする | `runner/runner.ts` の `processAndAppendEvent`（1212〜1220 行）、`sessions/base_session_service.ts` の `appendEvent`（171〜173 行） | `src/runner/runner.ts` 219 行、`src/sessions/base_session_service.ts` 81〜83 行 |

細切れは、画面に早く出すためだけのものです。セッションに残るのは束ねた出来事だけなので、次の依頼の `contents` にも、束ねた文章だけが入ります。

`ClaudeCliLlm` の stream の枝は、`claude` を `--output-format stream-json --verbose --include-partial-messages` で起動し（`buildClaudeStreamArgs`）、
標準出力を 1 行ずつ読み（`streamCommand`）、1 行の JSON（`parseClaudeStreamLine`）の `text_delta` を文章の細切れに直して（`toStreamResponse`）、束ねる係に通します。
最後の `result` の行の使用量は、束ねた返事に入ります。
関数の宣言がある依頼は、`stream` が `true` でも細切れにしません（これまでの `--output-format json` の 1 回の返事）。
`--json-schema` を付けると、`claude` が流す細切れは返事の JSON の書きかけ（`input_json_delta`）になり、文章として読めないためです（`npm run ep17 -- raw` で確かめた。claude 2.1.347）。

`npm run ep17 -- claude` で、同じ質問を `SSE` と `NONE` で 1 回ずつ聞いた結果（手元の Mac・claude 2.1.347・haiku。動かすたびに変わります）: `SSE` は、はじめの細切れが 1.09 秒で届き、
partial の出来事が 42 個流れたあと、2.78 秒で束ねた出来事が来ました（partial の文章をつなぐと、束ねた文章と同じ）。`NONE` は、起動から 4.70 秒後に 1 つの出来事が来ました。
セッションに残ったのは、どちらも user と poet の 2 個です。

| ファイル | 中身 | 本物であたる所（adk-js/） |
|---|---|---|
| `src/agents/run_config.ts` | `StreamingMode`・`RunConfig.streamingMode`・`createRunConfig` の既定と `validateStreamingMode` | `core/src/agents/run_config.ts` 23〜37・77・292〜341 行 |
| `src/models/llm_response.ts` | `partial` | `core/src/models/llm_response.ts` 48 行 |
| `src/utils/streaming_utils.ts` | `StreamingResponseAggregator`（`processResponse`・`close`）・`isEmptyContentPart` | `core/src/utils/streaming_utils.ts` の `GeminiStreamingResponseAggregator`（374〜522 行）と `NonProgressiveStrategy`（252〜335 行）・`isEmptyContentPart`（527〜537 行） |
| `src/models/claude_cli_llm.ts` | stream の枝・`buildClaudeStreamArgs`・`StreamCommand` と `streamCommand`・`ClaudeStreamMessage`・`parseClaudeStreamLine`・`toStreamResponse` | `core/src/models/google_llm.ts` 306〜329 行 |
| `src/agents/llm_agent.ts`・`src/events/event.ts`・`src/runner/runner.ts`・`src/sessions/base_session_service.ts` | 上の表の 1・3〜6 | 上の表 |
| `src/models/scripted_llm.ts` | 台本の 1 つを配列にできる（1 回の呼び出しで細切れを順に返す）・受け取った `stream` を残す `streams` | 本物のテストの `CountingMockLlm`（`core/test/agents/llm_agent_test.ts`） |
| `examples/ep17.ts` | 実行例（`npm run ep17 -- mode`・`scripted`・`tool`・`raw`・`claude`。`raw` と `claude` が claude を 2 回ずつ起動する） | — |
| `test/ep17_streaming.test.ts` | 上の動きのテスト 39 個（`claude` は呼ばない。`streamCommand` は node を起動して確かめる。確かめる中身は、本物のテスト `core/test/agents/run_config_test.ts`・`utils/streaming_utils_test.ts`・`agents/llm_agent_test.ts` の同じ名前の場合に合わせた） | — |

本物との違い:

- 本物の `StreamingMode` は TypeScript の `enum` です。mini-adk は node で型を外してそのまま動かす（`enum` は外せない）ので、同じ名前のオブジェクトと型にしました。値と使い方は同じです。
- 束ねる係は、本物の既定のやり方（`NonProgressiveStrategy`）だけを作りました。関数呼び出しの引数まで細切れで届ける `ProgressiveStrategy`（`PROGRESSIVE_SSE_STREAMING`。既定で off）はありません。
- `claude` の細切れのうち、読むのは文章（`text_delta`）だけです。考え（`thinking_delta`）は読みません。
- 本物の `callLlmAsync` は、`SSE` でないときに partial を落とす所を、`supportCfc`（ライブの API を使う道）の枝にだけ持っています（3174〜3180 行）。ふつうの道（3188 行の else から）では落としません。mini-adk も落としません。細切れにするかどうかは、モデルの側が `stream` を見て決めます。
- 本物と同じく、1 つの返事の細切れと束ねた出来事は、`modelResponseEvent` の `actions` を分け合います（`createEventActions` は浅い写し）。そのため、束ねた出来事に `outputKey` の値を書くと、先に受け取った細切れの出来事の `actions.stateDelta` からも見えます。

作らなかったもの: 声の会話（`BIDI`・`Runner.runLive`・`turnComplete`）、`supportCfc`、`ProgressiveStrategy`、検索の根拠・引用・`finishReason` の束ね方、キャッシュの設定。

### 第 18 回 コマンドラインから動かす（`ep18`）

エージェントのファイルの場所を渡すだけで、端末から会話できるコマンド `run` を作りました（本物の `adk run` にあたるもの。
本物は、`@google/adk` とは別のパッケージ `@google/adk-devtools`、つまり adk-js の `dev/` にあります）。

```console
$ npm run --silent adk -- run examples/ep18_scripted_agent.ts
Running agent poet, type exit to exit.
[user]: 秋の季語は？
[poet]: 秋なら、月見や紅葉があります。
[user]: exit
```

エージェントのファイルには、`Runner` も `Session` も書きません。`rootAgent` という名前で、エージェントを 1 つ出す（`export`）だけです。残りはコマンドがします。

| 順 | すること | 本物（adk-js/dev/src/） | mini-adk |
|---|---|---|---|
| 1 | 打った文字を、コマンドの表に渡す | `cli_entrypoint.ts` 9〜10 行 | `src/cli_entrypoint.ts` |
| 2 | 引数を読んで `runAgent` を呼ぶ | `cli/cli.ts` の `createProgram`（`run` は 1107〜1172 行。呼ぶのは 1148 行） | `src/cli/cli.ts` |
| 3 | ファイルを読み込み、出したものの中からエージェントを探す | `utils/agent_loader.ts` の `AgentFile.load`（219〜431 行。読み込むのは 334 行、`rootAgent` を探すのは 393〜409 行） | `src/utils/agent_loader.ts` |
| 4 | セッションを 1 つ作る（`appName` はエージェントの名前、`userId` は `test_user`） | `cli/cli_run.ts` の `runAgent`（678〜681 行） | `src/cli/cli_run.ts` |
| 5 | `Runner` を作り、1 行聞く → `runner.runAsync` → 出来事を書く、を繰り返す | 同じファイルの `runInteractively`（441〜528 行） | 同じファイルの同じ名前 |

会話が続くのは、`while` の外でセッションを 1 つだけ作り、同じ `sessionId` を毎回渡すからです。

`printEvent`（本物の 126〜158 行）が書くのは、文章だけです。関数呼び出しと関数の結果の出来事には文章が無いので、画面に出ません。
モデルの失敗（`errorCode` のある出来事）は標準エラーに書き、終了コードを 1 にします。会話は続きます。
`runAsync` が投げたときも、その質問だけを失敗にして、次の質問を待ちます。

| 引数（名前は本物と同じ） | すること |
|---|---|
| `--replay <file>` | `{ "state": {…}, "queries": ["…"] }` のファイルを読み、`state` を入れたセッションで、質問を順に聞いて終わる |
| `--save_session` | 終わるときに、会話を `<id>.session.json` に書く（エージェントのファイルの隣） |
| `--session_id <id>` | 上の `<id>`。無ければ、終わるときに聞く |
| `--resume <file>` | 残した会話の出来事を、新しいセッションに 1 つずつ足して書き直し、続きを聞く |

| ファイル | 中身 | 本物であたる所（adk-js/） |
|---|---|---|
| `src/cli_entrypoint.ts` | 入口 | `dev/src/cli_entrypoint.ts` |
| `src/cli/cli.ts` | `createProgram` | `dev/src/cli/cli.ts` 893・1107〜1172 行 |
| `src/cli/cli_run.ts` | `runAgent`・`runInteractively`・`runFromInputFile`・`getUserInput`・`printEvent` | `dev/src/cli/cli_run.ts` 126〜224・336〜528・551〜731 行 |
| `src/utils/agent_loader.ts` | `AgentFile` | `dev/src/utils/agent_loader.ts` 198〜431 行 |
| `src/utils/file_utils.ts` | `getAbsolutePath`・`loadFileData`・`saveToFile` | `dev/src/utils/file_utils.ts` 20〜22・89〜145 行 |
| `src/agents/base_agent.ts` の `isBaseAgent` | エージェントの目印（`Symbol.for('google.adk.baseAgent')`）で見分ける | `core/src/agents/base_agent.ts` 71〜85・105 行 |
| `examples/ep18_scripted_agent.ts`・`examples/ep18_agent.ts`・`examples/ep18_replay.json` | 実行例のエージェント（台本・`claude`）と、質問のファイル | — |
| `test/ep18_cli_run.test.ts` | 上の動きのテスト 27 個（`claude` は呼ばない。node で本当にコマンドを起動し、標準入力に文字を流し込んで確かめる） | — |

本物との違い:

- 本物は、エージェントのファイルを esbuild で 1 つの JavaScript にまとめてから読み込みます（`agent_loader.ts` 240〜324 行）。mini-adk は、Node.js が TypeScript の型を外してそのまま読めるので、まとめません。
- 本物は `App` と `Workflow` のファイルも受け取り、`root_agent` などの別の綴りも探します。
- 本物は、エージェントの隣の `.env` を読み（`loadDotenvForAgent`）、ファイル・記憶・認証の係も `Runner` に渡します。mini-adk にはありません。
- 行の待ち方。mini-adk は、`readline` の行の流れ（`asyncIterator`）から取ります。先に届いた行は順番を待ち、入力が終わったら `exit` と同じに扱います。本物は `rl.question` で 1 行ずつ聞きます。
- 残した会話を読むとき、本物は、危ない名前のキー（`__proto__` など）を外し、出来事に「戻したもの」という印を付けます（`sanitizeRestoredEvent`・`markRestored`）。mini-adk は、`state` から ADK の中だけのキーを外すだけです。
- 引数は、本物は commander、mini-adk は `node:util` の `parseArgs` で読みます。綴りは下線の形（`--save_session`）だけです。

作らなかったもの: `adk web`・`adk api_server`・`adk create`・`adk eval`・`adk deploy`、`--reload_agents`（ファイルを直したら読み直す）、人の答えを待つ出来事の見せ方。

### 第 19 回 まとめ（`ep19`）

新しい部品は足していません。作ったものを本物と比べ、作らなかったものが、作った道のどこに差し込まれるかをまとめました。
行の番号は、本物が v2.6.0（3e23741）の `core/src`、mini-adk がこのタグのものです。

1 回の質問が通る道は、本物と同じです（`npm run ep19 -- trace` が、入った関数を順に書きます）。

| 順 | すること | 本物（adk-js/core/src/） | mini-adk（src/） |
|---|---|---|---|
| 1 | セッションを取り出す | `runner/runner.ts` 433 → `resolveSession` 316〜325 → `getSession` | `runner/runner.ts` 120 → 78〜84 |
| 2 | 質問を、出来事にしてしまう | `runner/runner.ts` 780 → `appendNewMessageToSession` 651〜704 | `runner/runner.ts` 141 → 190〜210 |
| 3 | エージェントを回す | `runner/runner.ts` 979・1166 → `agents/base_agent.ts` の `runAsync` 328 → `runAsyncImpl` | `runner/runner.ts` 150 → `agents/base_agent.ts` 62 |
| 4 | 一歩ずつ繰り返す | `agents/llm_agent.ts` の `runAsyncImpl` 1694〜1754 | `agents/llm_agent.ts` 268〜304 |
| 5 | モデルを呼ぶ | `agents/llm_agent.ts` の `callLlmAsync` 3205 → `models/google_llm.ts` の `generateContentAsync` 205 | `agents/llm_agent.ts` 491 → `models/*.ts` の `generateContentAsync` |
| 6 | 返事を出来事にする | `agents/llm_agent.ts` の `postprocess` 2832〜2850 | `agents/llm_agent.ts` 393〜400 |
| 7 | 道具を動かす | `agents/llm_agent.ts` 2909 → `agents/functions.ts` の `callToolAsync` 228 → `tool.runAsync` | `agents/llm_agent.ts` 430 → `agents/functions.ts` 119 |
| 8 | 出来事をしまってから流す | `runner/runner.ts` 989・997 → `processAndAppendEvent` 1179 → `appendEvent` 1216 | `runner/runner.ts` 155・160 → 213〜226 |

作らなかったもの（どれも本物にはあります）:

| 作らなかったもの | 本物のファイル（adk-js/core/src/） | 作った道の、どこに差し込まれるか |
|---|---|---|
| プラグイン（全部のエージェントに効くコールバック） | `plugins/` | `runner/runner.ts` 764（質問が来たとき）・949（回す前）・1193（出来事 1 つごと）・1064（回した後）、`agents/llm_agent.ts` 3251・3351（モデルの前後）、`agents/functions.ts` 613・691（道具の前後） |
| 再開（止まった実行の続き） | `apps/resumability_config.ts` | `runner/runner.ts` 459・526・549 → `setupContextForResumedInvocation` 850 → `populateInvocationAgentStates` 907、`agents/llm_agent.ts` の `runAsyncImpl` の頭 1626 |
| ライブ（声の会話） | `agents/live_request_queue.ts`・`models/base_llm_connection.ts` | 別の入口 `Runner.runLive`（`runner/runner.ts` 1380）→ 1504 → `BaseAgent.runLive` → `LlmAgent.runLiveFlow` 1802 → `llm.connect` 1880 |
| ワークフロー（グラフで順番を決める） | `workflow/` | `runner/runner.ts` の `runRoot` 1165〜1167 で分かれ、`runNodeAsInvocation` に入る |
| A2A（ほかの場所のエージェントと話す） | `a2a/` | 呼びに行く側: `RemoteA2AAgent.runAsyncImpl`（`a2a/a2a_remote_agent.ts` 312。`LlmAgent` の代わり）。呼ばれる側: `A2AAgentExecutor.execute`（`a2a/agent_executor.ts` 199）が `runner.runAsync` を呼ぶ |
| ファイルと記憶 | `artifacts/`・`memory/` | `Runner` が箱に入れ（`runner/runner.ts` 624〜635）、道具が `Context` から使う（`agents/context.ts` 144〜156・236〜246） |
| 人の確認と認証 | `tools/tool_confirmation.ts`・`auth/` | 道具を動かした後（`agents/llm_agent.ts` 2938〜2975） |
| 履歴の圧縮 | `apps/compaction.ts`・`context/` | 回し終わった後（`runner/runner.ts` 1085 → 1095〜1131） |
| 計画・コードの実行・依頼の下ごしらえの列 | `planners/`・`code_executors/`・`agents/processors/` | 依頼を組み立てる列 `requestProcessors`（`agents/llm_agent.ts` 1185〜1201。回すのは 2508〜2512）と `responseProcessors`（1225〜1229。2784） |
| 道具の束（MCP など） | `tools/base_toolset.ts`・`tools/mcp/` | 道具の宣言を足す所（`agents/llm_agent.ts` 2632〜2648） |
| 実行の記録（OpenTelemetry） | `telemetry/` | 道のそれぞれを包む: `runner/runner.ts` 430・`agents/base_agent.ts` 332・`agents/llm_agent.ts` 3201・`agents/functions.ts` 224 |
| エージェントの前後のコールバック | `agents/base_agent.ts` | `runAsync` の中（339・359） |

mini-adk にあって、本物の `core/src` に無いもの: `ClaudeCliLlm` と `claude_cli_functions.ts`（手元の `claude` コマンドをモデルにする）、`ScriptedLlm`（台本のモデル）、
`genai_types.ts`（本物は `@google/genai` の型を使う）、`LlmAgent.runWithoutRunner`（`Runner` を作る前の回の呼び方を残すため）。
`src/cli/`・`src/cli_entrypoint.ts`・`src/utils/agent_loader.ts`・`src/utils/file_utils.ts` にあたるものは、本物では別のパッケージ（`dev/`）にあります。

| ファイル | 中身 |
|---|---|
| `examples/ep19.ts` | 実行例（`npm run ep19 -- trace`・`claude`・`all`。`claude` だけが claude を 1〜2 回起動する） |
| `test/ep19_whole.test.ts` | 上の動きのテスト 5 個（`claude` は呼ばない。node で実行例を本当に起動して確かめる） |

### 第 20 回 続編の地図（`ep20`）

新しい部品は足していません（`src/` は `ep19` と同じ）。第 19 回で「作らなかったもの」に入れた 5 つを、第 21 回から順に足していくための地図です。
**この表にあるものは、このタグの時点では、まだ 1 つも作っていません。** 行の番号は、本物が v2.6.0（3e23741）の `core/src`、mini-adk がこのタグの `src` のものです。

5 つの置き場所と大きさ（本物の `core/src`。`wc -l` の行数で、空行とコメントを含む。`core/src` にテストは入っていない）:

| 作るもの | 何か | 本物の置き場所 | 大きさ |
|---|---|---|---|
| プラグイン | `Runner` に付けて、どのエージェントにも効く割り込み | `plugins/` | 13 個・7,621 行 |
| 再開 | 答えがすぐに出ない道具で止まり、あとから届いた返事で続ける | `tools/long_running_tool.ts`・`apps/resumability_config.ts`。残りは `runner/runner.ts`・`agents/` などの中 | 専用のファイルは 2 個・88 行 |
| ワークフロー | 進む順番を、モデルではなく自分がグラフで決める | `workflow/` | 32 個・7,096 行 |
| A2A | 別のプロセスで動くエージェントと話すための約束 | `a2a/` | 16 個・6,109 行 |
| ライブ | 送りながら受け取る、声や映像のやりとり | `agents/live_request_queue.ts`・`models/base_llm_connection.ts` など。残りは `runner/runner.ts`・`agents/llm_agent.ts` の中 | 専用のファイルのうち、おもな 4 個・688 行 |

どの順で、どこにつなぐか:

| 順 | 作るもの（回） | 本物で、呼ぶ行 → 入る関数 | mini-adk で、つなぐ所 |
|---|---|---|---|
| 1 | プラグイン（第 21〜25 回） | `agents/llm_agent.ts` 3251 → `plugins/plugin_manager.ts` の `runBeforeModelCallback` 532 → `runCallbacks` 139。`Runner` は 288 で `PluginManager` を作り、643 で実行の箱に入れる | `src/runner/runner.ts` の `constructor` 67・`createInvocationContext` 178、`src/agents/llm_agent.ts` 513 と 514 の間（モデルの前）・529 と 530 の間（モデルの後）、`src/agents/functions.ts` 108（道具の前）・127（道具の後）、`src/runner/runner.ts` 218（出来事 1 つごと） |
| 2 | 再開（第 26〜28 回） | 印を付ける: `agents/llm_agent.ts` 2844 → `agents/functions.ts` の `getLongRunningFunctionCalls` 99。返事の届け先: `runner/runner.ts` 829 → `determineAgentForResumption` 1619 の Case 1。続きの箱: `runner/runner.ts` 549 → `setupContextForResumedInvocation` 850 | `src/tools/base_tool.ts` 33（`isLongRunning` を足す）、`src/agents/llm_agent.ts` 397（印）、`src/agents/functions.ts` 120（何も返さなかったときを分ける）、`src/runner/runner.ts` 129・134（続きの箱）・236（返事の届け先）。止める側の `isFinalResponse`（`src/events/event.ts` 74）は、もうある |
| 3 | ワークフロー（第 29〜34 回） | `runner/runner.ts` の `runRoot` 1167 → `workflow/run_node_as_invocation.ts` 51 → `workflow/node_context.ts` の `runNode` 279 → `workflow/node_runner.ts` の `executeChildNode` 104 → `workflow/base_node.ts` の `run` 166 → `workflow/workflow.ts` の `runLoop` 336。エージェントもノードになる（`agents/base_agent.ts` 101・395） | `src/runner/runner.ts` 150（エージェントか、ワークフローかで分ける）、`src/agents/base_agent.ts` 38（エージェントをノードとして動かせるようにする） |
| 4 | A2A（第 35〜39 回） | 呼ぶ側: `agents/base_agent.ts` 349 → `a2a/a2a_remote_agent.ts` の `RemoteA2AAgent.runAsyncImpl` 312。受ける側: `a2a/agent_executor.ts` の `execute` 199 → `runner/runner.ts` の `runAsync` 391 | 呼ぶ側: `src/agents/base_agent.ts` 75 の `runAsyncImpl` を、通信で書くクラスを足す（呼ぶ行 69 はそのまま）。受ける側: `src/runner/runner.ts` 111 の `runAsync` を、外から呼ぶ |
| 5 | ライブ（第 40 回。概要だけで、作らない） | 別の入口 `Runner.runLive`（`runner/runner.ts` 1380）→ 1504 → `agents/base_agent.ts` の `runLive` 409 → `agents/llm_agent.ts` の `runLiveFlow` 1802 → `llm.connect` 1880 | つなぐ所が無い。`src/runner/runner.ts` に `runLive` が無く、`src/models/base_llm.ts` の口は、依頼を 1 つ渡して返事をもらう `generateContentAsync` 26 だけ |

第 41 回で、足した部品を全部通し、本物ともう一度比べます。

この順にしたわけ: 本物のソースで、あとの部品が前の部品を使っています。

- ワークフロー → プラグイン: `workflow/node_runner.ts` 223・293 が、ノードの前後で `pluginManager` を呼ぶ。
- ワークフロー → 再開: ノードが人に聞いて止まるときの出来事に、`longRunningToolIds` の印を使う（`workflow/utils/hitl_utils.ts` 76、読むのは `workflow/node_runner.ts` 437）。
- A2A → 再開: 送る形に直すときに、同じ印を渡す（`a2a/agent_executor.ts` 332）。
- A2A → ワークフロー: 公開できるのは、エージェントかワークフロー（`a2a/agent_to_a2a.ts` 397 の `RunnableRoot`）。

プラグインと再開の間には、この向きの決め手は見つかりませんでした。今ある関数の間に行を足すだけで済むプラグインを、先にします。
ライブを作らないのは、`connect` で本当につなぐのが Gemini のライブの API（`models/google_llm.ts` 486）で、これを動かすには Gemini の API キーが要るためです。

新しいライブラリは入れません（依存は `zod` だけのまま）。A2A は、本物が `@a2a-js/sdk` と `express` に任せている所を、約束の形の型と Node.js の標準（`node:http`・`fetch`）で書く予定です。

続編でも作らないもの: 道具の束と MCP、ファイル（`artifacts/`）、記憶（`memory/`）、`skills/`、計画（`planners/`）など。

### 第 21 回 プラグインとは何か（`ep21`）

プラグインは、`Runner` に 1 回付ければ、その `Runner` が回すどのエージェントにも効く割り込みです。この回は、その形 `BasePlugin` だけを作りました。
**このタグの時点では、`Runner` もエージェントも、まだプラグインを呼びません。** `RunnerConfig` に `plugins` が無いので、渡すと型の確認で止まります。登録して呼ぶ係（`PluginManager`）と、つなぎは第 22 回です。

第 13 回のコールバックとの違い（本物の `core/src` で確かめたもの）:

| | コールバック | プラグイン |
|---|---|---|
| 付ける所 | エージェント 1 つ（`agents/llm_agent.ts` 1175〜1178 行の `this.beforeModelCallback = config.beforeModelCallback` など） | `Runner`（`runner/runner.ts` 152 行の `plugins`。287〜288 行で `PluginManager` に渡す） |
| 呼ぶ側が読む所 | 自分の項目 `this`（3264 行の `this.canonicalBeforeModelCallbacks`） | 実行の箱（3251 行の `invocationContext.pluginManager`） |
| 効く範囲 | 付けたエージェントだけ | その実行で動く全部のエージェント |
| 形 | 関数（配列でもよい） | `BasePlugin` を継いだクラス。名前（`name`）を持ち、いくつもの割り込みで `this` を共有できる |
| 割り込み口 | 6 個（エージェント・モデル・道具の、前と後） | 21 個（`plugins/plugin_manager.ts` 29〜50 行の `PluginCallbackName`） |
| 呼ばれる順 | 後 | 先。値を返すと、エージェントのコールバックは呼ばれない（`llm_agent.ts` 3259〜3261 行の `return` が、3264 行の `for` より上にある） |

全部のエージェントに効くのは、箱が配られるからです。`Runner` が `pluginManager` を入れた箱を 1 つ作り（`runner/runner.ts` 643 行）、エージェントは動き出すときに、その箱を自分用に写します
（`agents/base_agent.ts` 335 行 → 545〜548 行の `{...parentContext, agent: this}`）。差し替わるのは `agent` だけなので、`pluginManager` は、どのエージェントでも同じものです。
`transfer_to_agent` で移した相手も、同じ箱を受け取ります（`llm_agent.ts` 2996 行）。`AgentTool` は子のために新しい `Runner` を作りますが、既定では、親のプラグインをそのまま渡します（`tools/agent_tool.ts` 213・298〜300 行）。

`BasePlugin` の割り込み口は、どれも `return;` だけの、中身のあるメソッドです（抽象メソッドではない）。だから、継いだクラスは使う所だけを上書きすればよく、呼ぶ側は、上書きしたかを確かめずに呼べます。
戻り値の決まりはコールバックと同じで、`undefined` なら「そのまま進む」、値なら「それを使う」です。引数の名前は少し違います。

| 割り込み口 | コールバックの引数 | プラグインの引数 |
|---|---|---|
| `beforeModelCallback` | `context`・`request` | `callbackContext`・`llmRequest` |
| `afterModelCallback` | `context`・`response` | `callbackContext`・`llmResponse` |
| `beforeToolCallback` | `tool`・`args`・`context` | `tool`・`toolArgs`・`toolContext` |
| `afterToolCallback` | `tool`・`args`・`context`・`response` | `tool`・`toolArgs`・`toolContext`・`result` |

店番（`shop`）が在庫の係（`stock`）に移して答えさせ、モデルが 3 回呼ばれる例で、記録に残った回数（`npm run ep21 -- one` など）:

| 付け方 | 残った回数 |
|---|---|
| コールバックを `shop` にだけ付ける（`one`） | 1 回 |
| 同じコールバックを 2 人に付ける（`both`） | 3 回 |
| プラグイン 1 つを、2 人のコールバックに手で渡す（`hand`） | 3 回（道具も、同じプラグインが 2 回と数えた） |

| ファイル | 中身 | 本物であたる所（adk-js/） |
|---|---|---|
| `src/plugins/base_plugin.ts` の `BasePlugin` | `name` と、割り込み口 14 個 | `core/src/plugins/base_plugin.ts` 137〜547 行 |
| 同じファイルの `isBasePlugin` | プラグインの目印（`Symbol.for('google.adk.basePlugin')`）で見分ける | 34〜50・552〜558 行 |
| `examples/ep21.ts` | 実行例（`npm run ep21 -- one`・`both`・`shape`・`hand`。どれも claude を呼ばない） | — |
| `test/ep21_base_plugin.test.ts` | 上の動きのテスト 29 個（`BasePlugin` の確かめる中身は、本物のテスト `core/test/plugins/base_plugin_test.ts` の同じ名前の場合に合わせた） | — |

本物との違い:

- 割り込み口は、本物の 21 個のうち 14 個です。相手がまだ無い 7 個は作っていません: ワークフローのノードの前後（`beforeNodeCallback`・`afterNodeCallback`）、履歴の圧縮の前後（`beforeContextCompaction`・`afterContextCompaction`）、
  道具を選ぶ前（`beforeToolSelection`）、内部用の `resolveModelOverride`・`beforeModelCall`。この最後の 2 つだけは、本物でも、無くてもよい形（`?`）です。

作らなかったもの: `PluginManager` と `Runner` へのつなぎ（第 22 回）、出来合いのプラグイン（第 23〜25 回）、`App`（本物は `App` にもプラグインを付けられる）。

### 第 22 回 PluginManager（`ep22`）

`Runner` に `plugins` を渡せるようにし、登録したプラグインを順に呼ぶ係 `PluginManager` を作りました。第 21 回で作った 14 個の割り込み口は、すべてつながりました。

回し方は 2 つです（本物の `core/src/plugins/plugin_manager.ts`）:

| 回し方 | 決まり | 使う口 |
|---|---|---|
| `runCallbacks`（139〜160 行） | 登録した順に呼ぶ。`undefined` でない値が返ったら、そこで止めて、その値を返す。投げたら、プラグインの名前と口の名前を付けて投げ直す（もとのエラーは `cause`） | 下の 2 つ以外の 12 個 |
| `runNotificationCallbacks`（163〜177 行） | 全員に知らせる。返した値は使わない。投げても次へ進む | `onAgentErrorCallback`・`onRunErrorCallback` |

止まるのは、その口の、その 1 回だけです。1 つ目のプラグインが `beforeRunCallback` で値を返すと、2 つ目の `beforeRunCallback` は呼ばれませんが、2 つ目の `onEventCallback` や `afterRunCallback` は呼ばれます。
休みの間は代わりに答えるプラグイン `closed` と、`beforeRunCallback` で記録するプラグイン `record` を付けて、質問を 1 回したとき:

| 付ける順 | 記録 |
|---|---|
| `[closed, record]`（`npm run ep22 -- order closed record`） | 0 件 |
| `[record, closed]`（`npm run ep22 -- order record closed`） | 1 件 |

呼ぶ所（本物の行。`core/src/` の中）:

| 口 | 呼ぶ関数 | 行 | 値を返すと |
|---|---|---|---|
| `onUserMessageCallback` | `runner/runner.ts` の `handleNewMessage` | 764〜769 | 質問が差し替わってから、会話にしまわれる |
| `beforeRunCallback` | 同 `runAsyncWithPlugins` | 948〜951 | エージェントを回さず、それを答えの出来事にする |
| `onEventCallback` | 同 `processAndAppendEvent` | 1193〜1196 | 会話にしまう前に、出来事が差し替わる（`id`・`invocationId`・`timestamp` は、もとのまま） |
| `afterRunCallback` | 同 `runWithPluginLifecycle` → `finishRun` | 1045 → 1064 | （返すものは無い） |
| `onRunErrorCallback` | 同 `runWithPluginLifecycle` → `notifyRunError` | 1040 → 1138〜1141 | （知らせるだけ） |
| `beforeAgentCallback`・`afterAgentCallback` | `agents/base_agent.ts` の `handleBeforeAgentCallback`・`handleAfterAgentCallback` | 586・654 | 動かさずに答える・出来事を 1 つ足す |
| `onAgentErrorCallback` | 同 `handleAgentErrorCallback` | 460 | （知らせるだけ） |
| `beforeModelCallback`・`afterModelCallback` | `agents/llm_agent.ts` の `handleBeforeModelCallback`・`handleAfterModelCallback` | 3251・3351 | モデルを呼ばずに返事にする・返事が差し替わる |
| `onModelErrorCallback` | 同 `runAndHandleError` | 3439 | エラーの代わりに、それが返事になる |
| `beforeToolCallback`・`afterToolCallback` | `agents/functions.ts` の `executeSingleFunctionCall` | 613・691 | 道具を動かさずに結果にする・結果が差し替わる |
| `onToolErrorCallback` | 同 `executeSingleFunctionCall`・`answerUnresolvableCall` | 662・525 | `{ error }` の代わりに、それが結果になる |

| ファイル | 中身 | 本物であたる所（adk-js/） |
|---|---|---|
| `src/plugins/plugin_manager.ts` | `PluginManager`・`PluginCallbackName` | `core/src/plugins/plugin_manager.ts` 29〜50・66〜586 行 |
| `src/runner/runner.ts` | 5 つの口を呼ぶ所 | `core/src/runner/runner.ts`（上の表） |
| `src/runner/in_memory_runner.ts` | `plugins` を受け取って `Runner` に渡す | `core/src/runner/in_memory_runner.ts` 65・76 行 |
| `src/agents/invocation_context.ts` | 箱の `pluginManager` | `core/src/agents/invocation_context.ts` 148・400・502 行 |
| `src/agents/base_agent.ts`・`llm_agent.ts`・`functions.ts` | 9 つの口を呼ぶ所 | 上の表 |
| `src/tools/agent_tool.ts` | 子の `Runner` に、親のプラグインを渡す（`includePlugins`。既定は `true`） | `core/src/tools/agent_tool.ts` 213・298〜300 行 |
| `src/utils/error_utils.ts` | `toError`・`isInvocationCancellation` | `core/src/utils/error_utils.ts` 53〜57・60 行〜 |
| `examples/ep22.ts` | 実行例（`npm run ep22 -- order closed record`・`skip`・`trace`・`fail`・`same`・`claude`） | — |
| `test/ep22_plugin_manager.test.ts` | 上の動きのテスト 65 個 | `core/test/plugins/plugin_manager_test.ts` などの同じ場合に合わせた |

本物との違い:

- 本物の口は 21 個、mini-adk は 14 個です（残りの 7 個は、第 21 回に書いたとおり）。
- 本物は、登録したとき・途中で止めたときに `logger` で記録を残します。mini-adk には `logger` が無いので、知らせる先が投げたときなどに `console.error` に書くだけです。
- エージェントごとの `beforeAgentCallback`・`afterAgentCallback`（コールバックの方）は、mini-adk にまだありません。エージェントの前後は、プラグインだけが割り込めます。
- 本物では `InvocationContext` の `pluginManager` は省けません。mini-adk は、前の回までの呼び方のために、省けば空の `PluginManager` を作ります。
- `onModelErrorCallback` の返事は、mini-adk では、もとの出来事（`author`・`id` など）に重ねて出来事にしてから流します。
- 途中で止めた（abort）ときに、本物が会話に足す中止の出来事（`synthesizeAbortEvents`）と、回した後の圧縮（`runPostInvocationCompaction`）はありません。

作らなかったもの: 出来合いのプラグイン（第 23〜25 回）、`App`（本物は `App` に付けたプラグインを、`Runner` に付けたものより前に並べる。`runner/runner.ts` 286〜288 行）。

### 第 23 回 LoggingPlugin（`ep23`）

エージェントの中で起きたことを、割り込み口ごとに 1 かたまりずつ書くプラグイン `LoggingPlugin` を作りました。`new InMemoryRunner({ agent, plugins: [new LoggingPlugin()] })` のように付けるだけで動きます。
どの口も最後に `undefined` を返すので、何も差し替えず、後ろのプラグインも止めません。付けても付けなくても、答えは同じです。

使う口と、そこで見えるもの（行は本物の `core/src/plugins/logging_plugin.ts`。口は本物も同じ 12 個）:

| 口 | 見出し | 見えるもの | 本物 |
|---|---|---|---|
| `onUserMessageCallback` | USER MESSAGE RECEIVED | 質問・セッション・ユーザー・アプリ | 138〜156 行 |
| `beforeRunCallback`・`afterRunCallback` | INVOCATION STARTING・COMPLETED | 実行の id・エージェント | 158〜169・221〜230 行 |
| `beforeAgentCallback`・`afterAgentCallback` | AGENT STARTING・COMPLETED | エージェントの名前・枝 | 232〜257 行 |
| `beforeModelCallback` | LLM REQUEST | モデルの名前・指示文（200 文字まで）・渡した道具の名前。**発言の列（`contents`）は書かない** | 259〜287 行 |
| `afterModelCallback` | LLM RESPONSE | 返事の文章（200 文字まで）か、頼んだ関数の名前・トークンの数・`errorCode` | 289〜324 行 |
| `onModelErrorCallback` | LLM ERROR | 投げられたエラー | 382〜395 行 |
| `beforeToolCallback` | TOOL STARTING | 引数（300 文字まで） | 326〜341 行 |
| `afterToolCallback` | TOOL COMPLETED（失敗なら TOOL ERROR） | 結果（300 文字まで） | 343〜380 行 |
| `onToolErrorCallback` | TOOL ERROR | 引数と、投げられたエラー | 397〜421 行 |
| `onEventCallback` | EVENT YIELDED | `id`・`author`・中身（関数は名前だけ）・最後の答えか | 171〜219 行 |

**道具が投げると、口を 2 つ通ります。** `core/src/agents/functions.ts` の `executeSingleFunctionCall` は、投げられたものを `catch` して `onToolErrorCallback` を呼び（661〜667 行）、
誰も直さなければ `{ error: … }` を結果にして（676 行）、そのまま下へ進み、`afterToolCallback` も呼びます（690〜696 行）。両方の口で素直に書くと、1 回の失敗が「ERROR」と「COMPLETED」の 2 回になります（`npm run ep23 -- naive`）。
`LoggingPlugin` は、`onToolErrorCallback` で、その呼び出しの `toolContext` に印を付け（`markToolErrorRecorded`）、`afterToolCallback` の先頭で、印があれば消して何も書かずに戻ります（`popToolErrorRecorded`）。
印になるのは、`toolContext` が関数呼び出し 1 つに 1 つで、2 つの口に同じものが渡るからです（582 行で作る）。

**投げずに失敗を返す道具**は、そのままでは COMPLETED と書かれます。結果の `isError`（`is_error`）が `true` なら失敗と見なし、それ以外の形は `toolResultClassifier` に決めさせます（`npm run ep23 -- classify off`・`classify on`）。

**実行が投げたときは、COMPLETED が出ません**（`npm run ep23 -- crash`）。失敗したときに呼ばれるのは `onAgentErrorCallback` と `onRunErrorCallback` で、`LoggingPlugin` は（本物も）この 2 つを上書きしていないためです。

引数・結果・指示文・質問は、そのまま書かれます。秘密の値を伏せる仕組みは `LoggingPlugin` にはありません（本物では、ファイルに書く `DebugLoggingPlugin` が、鍵の名前などを見て `[REDACTED]` にします）。

| ファイル | 中身 | 本物であたる所（adk-js/） |
|---|---|---|
| `src/plugins/logging_plugin.ts` | `LoggingPlugin`・`LoggingPluginOptions` | `core/src/plugins/logging_plugin.ts` 37〜493 行 |
| `src/plugins/_callback_helpers.ts` | `ToolResultClassifier`・`toolResultClassification`・`validateToolResultClassifier`・`classifyToolResultError`・`markToolErrorRecorded`・`popToolErrorRecorded` | `core/src/plugins/_callback_helpers.ts` 42〜74・157〜161・178〜199・227〜338 行 |
| `src/utils/logger.ts` | `Logger`・`LogLevel`・`logger`・`setLogger`・`getLogger`・`resetLogger`・`setLogLevel` | `core/src/utils/logger.ts` |
| `examples/ep23.ts` | 実行例（`npm run ep23 -- plain`・`log`・`naive`・`classify off`・`classify on`・`crash`・`claude`。`claude` だけが claude を 2〜3 回起動する） | — |
| `test/ep23_logging_plugin.test.ts` | 上の動きのテスト 46 個 | `core/test/plugins/logging_plugin_test.ts` の同じ場合に合わせた |

本物との違い:

- 出来事の、ワークフローのノードの行（`Node Path`・`Node Output`・`Node Error`）と、返事の `Turn Complete`・`Finish Reason` の行は、mini-adk にその項目が無いので書きません。
- `ReflectAndRetryToolPlugin` の返事を失敗と見なす決まり（`_callback_helpers.ts` 267〜275 行）は、そのプラグインを作った第 24 回で足しました。
- `LLM REQUEST` の `Model` は、mini-adk では `default` になります。本物は、依頼を組み立てるときにモデルの名前を入れますが、mini-adk の `LlmAgent` は入れず、呼ばれた `BaseLlm` の `model` に任せているためです。
- 書く先は、本物は Node.js では winston（`core/src/utils/logger_node.ts`）です。mini-adk は、本物がブラウザなどのために持つ `SimpleLogger`（`console` に書く）だけです。
- 前の回までに `console.warn`・`console.error` で書いていた所は、`logger` に替えていません。

作らなかったもの: `DebugLoggingPlugin`（`core/src/plugins/debug_logging_plugin.ts`。1 回の実行の全部を、切り詰めずに YAML のファイルに足す）。

### 第 24 回 ReflectAndRetryToolPlugin（`ep24`）

道具が失敗したとき、`{ error: … }` の代わりに「なぜ失敗したか・何に気をつけて直すか・何回目か」を書いた結果（ここでは「手紙」と呼びます）をモデルに返すプラグイン `ReflectAndRetryToolPlugin` を作りました。
`new InMemoryRunner({ agent, plugins: [new ReflectAndRetryToolPlugin({ maxRetries: 3 })] })` のように付けます。

**プラグインは、道具を呼び直しません。** 手紙は、いつもの道具の結果と同じ道でモデルに届きます。引数を直してもう一度頼むかは、それを読んだモデルが決めます。プラグインがするのは、手紙を書くことと、続けて失敗した回数を数えて止めることだけです。

道具が投げてから、モデルに届くまで（行は本物の `core/src/`）:

| 順 | 呼ぶ行 | 入る所・返るもの |
|---|---|---|
| 1 | `agents/functions.ts` 661〜667 行。投げられたものを `catch` して `runOnToolErrorCallback` | `plugins/reflect_retry_tool_plugin.ts` `onToolErrorCallback`（328 行）→ 342 行で `handleToolError` |
| 2 | `handleToolError` 424・425 行。鍵を決め、1 つ足す | `getScopeKey`（488 行）と `ScopedFailureTracker.increment`（`plugins/_reflect_retry_utils.ts` 239 行） |
| 3 | 428〜431 行。上限を超えていれば投げる | 超えていなければ 470 行で手紙を作って返す |
| 4 | `functions.ts` 671・672 行。値が返ったので、それを結果にする | `{ error }` は作られない |
| 5 | `functions.ts` 690〜696 行。**同じ手紙を持って、道具の後の口も呼ぶ** | `afterToolCallback` の 261〜267 行。`response_type` を見て、自分の手紙なら何もしないで戻る |

5 が要です。ここで見分けないと、手紙を「成功した結果」と数えて回数を 0 に戻してしまい、`retry_count` はいつまでも 1 のまま、上限に届きません（`npm run ep24 -- forget`）。

**数え方**: 道具の名前ごとに、続けて失敗した回数を数え、成功すると 0 に戻ります。既定（`TrackingScope.INVOCATION`）では、鍵は実行の id で、実行が終わると消えます。`GLOBAL` なら、実行をまたいで足し続けます。
1 つの返事の中で同じ道具が 2 つ失敗したら、1 回目・2 回目と数えます（`npm run ep24 -- parallel`）。

**上限を超えたら**: 既定では、もとのエラーを投げます。ただし、`LlmAgent` で動かしていると、投げたものは `runAndHandleError`（`agents/llm_agent.ts` 3413 行〜）が受けて `errorCode` の付いた出来事に直すので、`runner.runAsync` を回している側には飛んできません（`npm run ep24 -- limit throw`）。
`throwExceptionIfRetryExceeded: false` なら、「この道具はもう使うな」という手紙を返し、モデルに別の手を考えさせます（`npm run ep24 -- limit soft`）。

**投げずに失敗を返す道具**は、そのままでは成功と数えられます。`extractErrorFromResult` を上書きして失敗を返すと、投げたときと同じ `handleToolError` を通ります（`npm run ep24 -- quiet off`・`quiet on`）。

**助言は替えられます。** `reflectionGuidance` に文字か関数を渡します（`npm run ep24 -- hint`）。手紙は頼みごとであって、命令ではありません。手元の `claude` コマンドをつないで動かした 2 回ずつの記録では、もとの英語の助言では呼び直さず、「台帳は漢字」「`functionCalls` で頼む」と書いた助言では 2 回とも「傘」で呼び直しました（回数が少ないので、いつもそうなるとは言えません）。

`LoggingPlugin` と一緒に付けるとき、どちらを先に付けても、失敗は TOOL ERROR として 1 回だけ書かれます。やり直しのプラグインが先だと、値を返した所で止まるので `LoggingPlugin` の失敗の口は呼ばれませんが、後の口に届いた手紙の印を `classifyToolResultError` が失敗と見なすためです。

| ファイル | 中身 | 本物であたる所（adk-js/） |
|---|---|---|
| `src/plugins/reflect_retry_tool_plugin.ts` | `ReflectAndRetryToolPlugin` とオプション・助言の関数の型 | `core/src/plugins/reflect_retry_tool_plugin.ts` |
| `src/plugins/_reflect_retry_utils.ts` | `ScopedFailureTracker`・`TrackingScope`・`resolveScopeKey`・`validateMaxRetries`・印 | `core/src/plugins/_reflect_retry_utils.ts` 16〜18・149〜304 行 |
| `src/plugins/_callback_helpers.ts` | 手紙の印を失敗と見なす決まりを足した | `core/src/plugins/_callback_helpers.ts` 144〜155・267〜275 行 |
| `src/utils/error_utils.ts` | `getErrorMessage`・`describeValueType` を足した | `core/src/utils/error_utils.ts` 118〜124・224〜234 行 |
| `examples/ep24.ts` | 実行例（`npm run ep24 -- plain`・`retry`・`letter`・`limit throw`・`limit soft`・`reset`・`forget`・`parallel`・`scope run`・`scope global`・`quiet off`・`quiet on`・`hint`・`claude off`・`claude on`・`claude hint`。`claude` だけが claude を 2〜4 回起動する） | — |
| `test/ep24_reflect_retry_tool_plugin.test.ts` | 上の動きのテスト 46 個 | `core/test/plugins/reflect_retry_tool_plugin_test.ts` の同じ場合に合わせた |

助言の文（英語）は、モデルが読むものなので、本物の文（535〜593 行）をそのまま使っています。

本物との違い:

- 人の確認や認証を頼んで止まった呼び出しを飛ばす所（269〜284 行）と、止まった実行の数を残す所（`isPausedInvocation`）は、mini-adk に止める仕組みがまだ無いので作っていません。実行が終われば、いつも数を消します。
- 本物の `TrackingScope` は `enum` です。mini-adk は型を外してそのまま動かすので、同じ名前のオブジェクトと型にしました（使い方は同じ）。

作らなかったもの: モデルの返事そのものが壊れていたときにやり直させる `ReflectAndRetryModelPlugin`（`core/src/plugins/reflect_retry_model_plugin.ts`。数える係は同じ `ScopedFailureTracker`）。

### 第 25 回 プラグインの残り（`ep25`）

全部のエージェントに、同じ指示を足すプラグイン `GlobalInstructionPlugin` を作りました。
`new InMemoryRunner({ agent, plugins: [new GlobalInstructionPlugin('お客さまは {user_name} さん。')] })` のように付けます。

指示を書いてから、モデルに届くまで（行は本物の `core/src/`）:

| 順 | 呼ぶ行 | 入る所・返るもの |
|---|---|---|
| 1 | `agents/llm_agent.ts` `callLlmAsync` 3125 行 → `handleBeforeModelCallback` 3251 行。文脈と `llmRequest` を渡す | `plugins/plugin_manager.ts` `runCallbacks`（139 行）→ `plugins/global_instruction_plugin.ts` `beforeModelCallback`（45 行） |
| 2 | 57 行。指示の文を決める | `resolveGlobalInstruction`（102 行）。文字なら `injectSessionState` で `{key}` を埋め（106 行）、関数なら呼んだ答えをそのまま使う（108 行） |
| 3 | 78 行。`llmRequest.config.systemInstruction` の前に足す | 値は返さない（99 行）。`runCallbacks` は次のプラグインへ進む |
| 4 | `callLlmAsync` 3135 行。返事が無いので、下へ進む | 3205 行の `generateContentAsync` に、書き換わった同じ `llmRequest` が渡る |

- **返さないのに届く**のは、呼ぶ側と同じ 1 つの `llmRequest` を書き換えているからです。値を返すと、それがモデルの返事になり、モデルは呼ばれません。
- **何回呼んでも重なりません。** 依頼は、一歩ごとに新しく作るからです（本物の `runOneStepAsync` 2497〜2501 行）。会話（`Session`）にも残りません。
- **順番で変わるもの**: `LoggingPlugin` より後に付けると、ログには足す前の指示文が出ます（`npm run ep25 -- log first`・`log last`）。2 つ付けるなら、後に付けた方が前に来ます（名前は分ける）。
- **無い `{key}`** を書くと、モデルを呼ぶ前に投げ、全部のエージェントが止まります（`npm run ep25 -- missing`）。無くてもよいなら `{key?}` と書きます。
- 指示は頼みごとで、必ず守られるわけではありません。

本物を読んだだけで、**作っていない 3 つ**:

| 本物（`core/src/plugins/`） | していること | 作らない理由 |
|---|---|---|
| `context_filter_plugin.ts` `ContextFilterPlugin` | モデルの前で、古い質問のまとまりを `llmRequest.contents` から外す。関数の呼び出しと結果の組は切り離さない | 割り込み方は `GlobalInstructionPlugin` と同じ（同じ口で依頼を書き換える）。残すために印を付ける発言（`staticInstruction` や、読み込んだファイル）が、mini-adk にはまだ無い |
| `tool_call_integrity_plugin.ts` `ToolCallIntegrityPlugin` | 会話にしまう前に、関数呼び出しへ HMAC の印を付け、実行の前と道具の前に確かめる。合わなければ投げる | mini-adk が道具を動かすのは、モデルが今返した呼び出しだけ（`handleFunctionCallsAsync` を呼ぶ所は 1 か所）。本物のように、会話にしまった呼び出しを後から動かす道（`agents/processors/request_confirmation_llm_request_processor.ts` 156 行など）が、まだ無い。印を入れる `Event.customMetadata` も無い |
| `security_plugin.ts` `SecurityPlugin` | 道具の前で決まり（`BasePolicyEngine`）に聞き、`ALLOW`・`DENY`・`CONFIRM` に分ける。既定の `InMemoryPolicyEngine` は、全部 `ALLOW` | `CONFIRM` には、止まって人の返事を待つ仕組み（`requestConfirmation`）が要る。mini-adk にはまだ無い |

| ファイル | 中身 | 本物であたる所（adk-js/） |
|---|---|---|
| `src/plugins/global_instruction_plugin.ts` | `GlobalInstructionPlugin` | `core/src/plugins/global_instruction_plugin.ts` |
| `examples/ep25.ts` | 実行例（`npm run ep25 -- plain`・`global`・`func`・`missing`・`log first`・`log last`・`claude off`・`claude on`。`claude` だけが claude を 2 回起動する） | — |
| `test/ep25_global_instruction_plugin.test.ts` | 上の動きのテスト 23 個 | `core/test/plugins/global_instruction_plugin_test.ts` の同じ場合に合わせた |

本物との違い:

- 本物の指示文は、文字のほかに `Part`・配列・`Content` のこともあり、形ごとに前へ足します（79〜97 行）。mini-adk の指示文は文字だけなので、文字の場合だけを作りました。
- 本物には、根のエージェントに書く `globalInstruction` という古い項目もあります（使うのをやめる予定。`agents/processors/instructions_llm_request_processor.ts` 111〜127 行）。mini-adk には、はじめからありません。

### 第 26 回 長く走るツール（`ep26`）

課長の承認のように、答えがすぐには出ない仕事を頼む道具 `LongRunningFunctionTool` を作りました。
裏で走らせ続ける仕組みではありません。`execute` は、受け付けた番号のような途中の状態をすぐに返すか、何も返さずに終わります。

伝える相手は 2 人です（行は本物の `core/src/`）:

| 相手 | 何で伝えるか | 呼ぶ行 → 入る所 → 返るもの |
|---|---|---|
| モデル | 宣言の説明の後ろに足す文。「途中の状態が返っていたら、もう一度呼ばないで」 | `agents/llm_agent.ts` `runOneStepAsync` 2666 行 → `tools/base_tool.ts` `processLlmRequest` 153 行 → `tools/long_running_tool.ts` `_getDeclaration` 43 行（足すのは 46 行）→ 169 行の `registerToolDeclaration` が依頼に入れる |
| 会話を見せる側（画面など） | 関数呼び出しの出来事に付く印 `longRunningToolIds` | `agents/llm_agent.ts` `postprocess` 2845 行 → `agents/functions.ts` `getLongRunningFunctionCalls` 99 行（`isLongRunning` を見て、id を集める）→ 2844 行で出来事に入れ、2850 行で流す |

道具が返したもので、その後が変わります:

| 返したもの | 結果の出来事 | モデル |
|---|---|---|
| 途中の状態（`{ status: '承認待ち' }`・空文字・`0`・`false` も） | 作る | もう 1 回呼ばれ、状態を読んで答える |
| 何も返さない（`undefined`・`null`） | 作らない（`agents/functions.ts` 732〜745 行）。`actions` に書いたものがあれば、中身の無い出来事で運ぶ | 呼ばれない。最後の出来事が、印の付いた関数呼び出しになり、`isFinalResponse` が `true` になるため |

- **印は「待っている」ではなく「長く走る道具の呼び出し」という意味**です。途中の状態を返したときも、返さなかったときも、同じように付きます。
- **`isFinalResponse` に気をつける所**: 印の付いた出来事は `true` になりますが、道具が途中の状態を返したなら、その後にも出来事が続きます（`npm run ep26 -- long`）。最初の `true` で読むのをやめると、答えを取りこぼします。
- **`FunctionTool` に `isLongRunning: true` を渡す**こともできます。印は付きますが、説明の文は足されません。
- 足す文は頼みごとで、必ず守られるわけではありません。二重に受け付けて困る仕事は、道具の側でも確かめます。

| ファイル | 中身 | 本物であたる所（adk-js/） |
|---|---|---|
| `src/tools/long_running_tool.ts` | `LongRunningFunctionTool` | `core/src/tools/long_running_tool.ts` |
| `src/tools/base_tool.ts`・`function_tool.ts` | `isLongRunning` を受け取って持つ | `core/src/tools/base_tool.ts` 76・88 行、`function_tool.ts` 105・254 行 |
| `src/agents/functions.ts` | `getLongRunningFunctionCalls`・何も返さないとき | `core/src/agents/functions.ts` 99〜115・652〜658・727〜745・947〜956 行 |
| `src/agents/llm_agent.ts` | 印を付ける（`postprocess`） | `core/src/agents/llm_agent.ts` 2837〜2849 行 |
| `examples/ep26.ts` | 実行例（`npm run ep26 -- declare`・`plain`・`long`・`silent`・`mixed`・`screen`・`claude plain`・`claude long`。後ろに `vague` を付けると、道具の説明を分かりにくくする） | — |
| `test/ep26_long_running_tool.test.ts` | 上の動きのテスト 32 個 | `core/test/tools/long_running_tool_test.ts`・`core/test/agents/functions_test.ts`・`llm_agent_test.ts` の同じ場合に合わせた |

本物との違い:

- 本物には、止めた実行を続きから動かす設定（`resumabilityConfig`）があり、そのときは、途中の状態を返しても止まります（`agents/llm_agent.ts` 1725〜1741 行の `PauseTracker`）。`ep26` の時点の mini-adk には無く、本物で設定していないときと同じ動きです（止まる所は第 27 回で足しました）。
- 本物で最初から付いてくる 2 つの長く走る道具（`get_user_choice`・`adk_request_input`）は作っていません。
- 本物は、認証の頼み・人の確認の頼みにも、同じ印を使います（`agents/functions.ts` 148・202 行）。mini-adk には、どちらの頼みもまだありません。

### 第 27 回 途中で止める（`ep27`）

課長の返事のような、すぐには出ない答えを待つ間、どこかでプログラムが待ち続けるわけではありません。
答えの出ていない呼び出しがあれば、一歩の終わりでループを抜け、上の係も `Runner` も終わります。残るのは、`Session` の出来事だけです。

```ts
new InMemoryRunner({ agent, resumabilityConfig: createResumabilityConfig({ isResumable: true }) });
```

設定を渡さないとき（第 26 回まで）と、渡したときの違い:

| 場合 | 設定なし | `isResumable: true` |
|---|---|---|
| 道具が何も返さない | 止まる（印の付いた呼び出しが、最後の出来事になるため） | 止まる |
| 道具が途中の状態（「承認待ち」）を返す | 止まらない。モデルをもう 1 回呼ぶ | 結果の出来事を流してから止まる |
| `SequentialAgent` の 1 人目が答えを待っている | 2 人目が動く | 2 人目は動かない |
| `LoopAgent` の子が答えを待っている | 次の子・次の周へ進む | 進まない |
| `ParallelAgent` の子が答えを待っている | 兄弟は最後まで動き、外の係は先へ進む | 兄弟は最後まで動き、外の係も止まる |

止まるまでの道（行は本物の `core/src/`）:

1. `runner/runner.ts` 293 行で設定を受け取り、645 行で 1 回の実行の箱に入れる → `agents/invocation_context.ts` 514 行。読むのは `isResumable`（550 行）。
2. `agents/llm_agent.ts` `runAsyncImpl` 1702 行で、一歩ごとに `PauseTracker` を作る。1725 行の `observe` → `invocation_context.ts` 879 行 → `getUnresolvedLongRunningCallIds`（702 行）が返した id を、885 行で覚える。
3. 覚えても、すぐには止めない。1726 行で出来事を流し、道具を動かし、結果の出来事も流す。
4. 一歩が終わったら、1730 行で `shouldPause`（890 行）を聞き、1740 行で `while` を抜け、1757 行で終わる。1764・1765 行の「終わった」（`endOfAgent`）の出来事は流さない。
5. `agents/sequential_agent.ts` も、子の出来事を 132 行で見て、143〜147 行で終わる。`runner/runner.ts` 979 行の `for await` も終わる。

`Session` に残るもの（`npm run ep27 -- session`）:

| 出来事 | 何が分かるか |
|---|---|
| `user` の質問 | 何を頼まれたか |
| `agentState`（`{"currentSubAgent":"applicant"}`） | 誰の番で止まったか |
| 印（`longRunningToolIds`）の付いた関数呼び出し | どの呼び出しの答えを待っているか |
| 途中の状態の、関数の結果（返したときだけ） | 受付番号など |

- **「止まった」という印は、どこにも書かれません。** 答えの出ていない呼び出しが残っていて、`endOfAgent` が無い。それが、止まっているということです。
- **印を見た瞬間には止まりません。** 同時に頼まれた、すぐ終わる道具は動き、その結果も残ります。
- `Session` が残るのは、しまう係が覚えている間だけです。`InMemorySessionService` なら、プログラムを終えれば消えます。
- 止まった後に答えを届けて、続きから動かす所は、`ep27` の時点ではまだありません（第 28 回で足しました）。

| ファイル | 中身 | 本物であたる所（adk-js/） |
|---|---|---|
| `src/apps/resumability_config.ts` | `ResumabilityConfig`・`createResumabilityConfig` | `core/src/apps/resumability_config.ts` |
| `src/agents/invocation_context.ts` | `isResumable`・`setAgentState`・`resetSubAgentStates`・`getUnresolvedLongRunningCallIds`・`shouldPauseInvocation`・`PauseTracker` | `core/src/agents/invocation_context.ts` 550〜602・702〜760・875〜904 行 |
| `src/agents/llm_agent.ts` | 一歩の終わりで止まる | `core/src/agents/llm_agent.ts` 1692〜1767 行 |
| `src/agents/sequential_agent.ts`・`loop_agent.ts`・`parallel_agent.ts` | 子が止まったら、自分も止まる。進み具合を控える | 同じ名前のファイルの `runAsyncImpl` |
| `src/agents/base_agent.ts` | `createAgentStateEvent` | `core/src/agents/base_agent.ts` 245〜266 行 |
| `src/events/event_actions.ts` | `agentState`・`endOfAgent` | `core/src/events/event_actions.ts` 88・94 行 |
| `src/runner/runner.ts` | 設定を箱に入れる。進み具合だけの出来事は、次の質問の受け手を選ぶときに飛ばす | `core/src/runner/runner.ts` 293・645・1697・1730〜1735 行 |
| `examples/ep27.ts` | 実行例（`npm run ep27 -- silent`・`pending`・`pending on`・`team`・`team on`・`session`・`finish`・`after`・`claude`・`claude on`） | — |
| `test/ep27_pause.test.ts` | 上の動きのテスト 40 個 | `core/test/runner/pause_invocation_test.ts`・`core/test/agents/invocation_context_test.ts`・`loop_agent_test.ts`・`parallel_agent_test.ts`・`core/test/apps/resumability_config_test.ts` の同じ場合に合わせた |

本物との違い:

- 続きから動かす側（`setupContextForResumedInvocation`・`populateInvocationAgentStates`・`loadAgentState`・`hasPausedTrailingEvent`・`isLastBranchEventPaused`）は、`ep27` の時点では作っていません（第 28 回で足しました）。
- 本物には、止まる道がほかにもあります。道具を動かす前の確認の頼みと `runConfig.pauseOnToolCalls` は、`endInvocation` を立てて止めます（`agents/llm_agent.ts` 2973・2890 行）。mini-adk には、どちらもありません。
- 本物の `PauseTracker` は、ワークフローの部品（`NodeTool`）がその場で答えたものを外します。mini-adk には、まだワークフローがありません。

### 第 28 回 続きから動かす（`ep28`）

止まった後で、待っていた返事が届いたら、同じ `runAsync` に渡します。新しい入口はありません。
返事は、ただの文章ではなく、**待っている呼び出しと同じ id を持った、関数の返事**（`functionResponse`）の形にします。

```ts
runner.runAsync({
  userId, sessionId,
  newMessage: { role: 'user', parts: [{ functionResponse: { id: call.id, name: call.name, response: { status: '承認' } } }] },
});
```

続きが動くまでの道（行は本物の `core/src/`。`isResumable: true` のとき）:

1. **どの実行の続きか**: `runner/runner.ts` 526 行の `resolveInvocationId` → 2010 行 → `resolveInvocationIdFromFunctionResponses`（1916 行）。返事の id と同じ id の関数呼び出しを、後ろから探し（1937〜1948 行）、その出来事の `invocationId` を返す（1981 行）。見つからなければ投げる（1958 行）。
2. **返事を Session に足す**: 549 行の `setupContextForResumedInvocation`（850 行）→ 同じ実行の id で箱を作り（874 行）、885 行の `handleNewMessage` → 780 行の `appendNewMessageToSession` → 700 行の `appendEvent`。
3. **控えを組み立て直す**: 907 行の `populateInvocationAgentStates` → `agents/invocation_context.ts` 608 行。Session の出来事を前から読み、「誰の番か」（622〜628 行）と「終わったか」（619〜621 行）を箱に戻す。
4. **根から回す**: 根の係の控えがあれば、根のまま（911 行）。なければ、返事の相手を探す（913 行）。もう「終わった」と書かれていれば、何も動かさない（571〜577 行）。
5. **控えた子から始める**: `agents/sequential_agent.ts` 100 行の `loadAgentState` → 101 行の `getStartIndex`（159 行）→ 104 行の `for` が、その番号から始まる。控えを取り直すのは、続きの子が終わってから（110 行）。
6. **モデルに見せる**: `agents/processors/content_processor_utils.ts` 98 行 → `rearrangeEventsForLatestFunctionResponse`（715 行）→ 817 行の `mergeFunctionResponseEvents`（663 行）。同じ id の「承認待ち」は、届いた返事で置き換える（695 行）。

渡し方で、起きることが変わります:

| 渡したもの | 起きること |
|---|---|
| 待っている呼び出しと同じ id の、関数の返事 | 同じ実行の続きが動く |
| ただの文章（「承認します」） | 新しい実行になる。`SequentialAgent` なら、1 人目から |
| 知らない id の返事 | エラーを投げる。Session にも足さない |
| 2 つ頼んだうちの、1 つだけの返事 | Session に足すだけ。モデルは呼ばれない。そろったら動く |
| もう終わった実行への、同じ返事 | Session に足すだけ。何も動かない |
| `invocationId` だけ（返事なし） | 答えの無い呼び出しがあれば、止まったまま |

設定（`resumabilityConfig`）が無くても、返事は、その関数を呼んだエージェントに届きます（`runner/runner.ts` 1654・1670 行）。
ただし動くのはその 1 人だけで、`SequentialAgent` の次の子へは進みません（`npm run ep28 -- team off`）。

- **`Runner` は、返事の中身を見ません。** 「却下」でも続きは動き、次の係の番が来ます。注文してよいかは、次の係（の指示文か、道具の中）で確かめます。
- エージェントも `Runner` も、作り直してかまいません。続きに要るのは、`Session` の出来事だけです（`npm run ep28 -- fresh`）。
- 続きから始まるのは、係の番と、モデルを呼ぶ所からです。道具の途中の行に戻るわけではありません。

| ファイル | 中身 | 本物であたる所（adk-js/） |
|---|---|---|
| `src/runner/runner.ts` | どの実行の続きかを探し、返事を足し、続きの箱を作る。返事を、呼び出したエージェントに届ける | `core/src/runner/runner.ts` 450〜578・728〜927・1619〜1680・1893〜2025・2137〜2197・2238〜2273 行 |
| `src/agents/functions.ts` | 返事と、もとの呼び出しを合わせる | `core/src/agents/functions.ts` 1256〜1390 行 |
| `src/agents/invocation_context.ts` | 控えの組み立て直し・答えの無い呼び出しが残っているか | `core/src/agents/invocation_context.ts` 608〜672・789〜848・1120〜1346 行 |
| `src/agents/base_agent.ts` | `loadAgentState` | `core/src/agents/base_agent.ts` 219〜236 行 |
| `src/agents/sequential_agent.ts`・`loop_agent.ts`・`parallel_agent.ts` | 控えた所から始める | 同じ名前のファイルの `runAsyncImpl` |
| `src/agents/llm_agent.ts` | 答えが無ければモデルを呼ばない・移した先の続きを回す | `core/src/agents/llm_agent.ts` 1626〜1690・1729・2483〜2495・3007〜3088 行 |
| `src/agents/processors/content_processor_utils.ts` | 返事を、もとの呼び出しの後ろに並べる | `core/src/agents/processors/content_processor_utils.ts` 663〜901 行 |
| `examples/ep28.ts` | 実行例（`npm run ep28 -- reply`・`model`・`text`・`team`・`team off`・`session`・`fresh`・`two`・`twice`・`wrong`・`claude yes`・`claude no`）。課長の返事は、どれも台本 | — |
| `test/ep28_resume.test.ts` | 上の動きのテスト 48 個 | `core/test/runner/resume_invocation_test.ts`・`runner_test.ts`・`core/test/agents/resumable_llm_agent_test.ts`・`sequential_agent_test.ts`・`loop_agent_test.ts`・`parallel_agent_test.ts` の同じ場合に合わせた |

本物との違い:

- 本物は、頼んだのに動かなかった道具（途中で落ちたとき）を、続きで動かし直します（`agents/llm_agent.ts` 2695〜2717 行）。mini-adk にはありません。
- 道具の確認の頼み（`adk_request_confirmation`）・入力の頼み（`adk_request_input`）に、ただの文章で答える道（`runner/runner.ts` 2032〜2132 行の `isPlainTextResumeReply`）は作っていません。その頼み自体が、まだ無いためです。
- 中止の出来事・ワークフローの部品（`NodeTool`）の場合分けは、mini-adk には無いので省いています。
- 第 10 回の「`newMessage` が無ければ投げる」のエラーの文は、本物と同じ「newMessage か invocationId のどちらかが要る」に変わりました。
- `tsconfig.json` の `target` を ES2023 にしました（`findLast`・`findLastIndex`・`toReversed` を使うため）。

### 第 29 回 ワークフローとは何か（`ep29`）

次に動く係を、誰が決めるか。サブエージェントと `transfer_to_agent` では、モデルが名前を書きます。
ワークフローでは、自分が書いた表が決めます。ノード（1 つの仕事）は「札」（route）を出すだけで、札から行き先を引くのは表です。

```ts
const edges: EdgeItem[] = [
  ['START', intake, check],                             // 左から順に、いつも次へ
  [check, { under: order, [DEFAULT_ROUTE]: approve }],  // check の札で分かれる。どれにも合わなければ approve
  [approve, { yes: order, no: notify }],
];
const graph = createGraphFromEdgeItems(edges);
graph.getNextPendingNodes('check', 'over');             // ['approve']
```

表ができて、引かれるまでの道（行は本物の `core/src/workflow/`）:

1. **作る**: `workflow.ts` 182 行（`Workflow` の `constructor`）→ `graph.ts` 264 行の `createGraphFromEdgeItems`。
2. **ほどく**: 265 行 → `utils/graph_parser.ts` 215 行の `parseEdgeItems` → 223 行の `processChain`（198 行）。隣どうしの 2 つずつに分け、次が札の表なら 207 行、ノードなら 209 行。どちらも `new Edge` を足す。
3. **集める**: 265 行の `new Graph`（125 行）。辺の両端から、ノードを 1 回ずつ集める。
4. **確かめる**: 266 行 → 250 行の `validate` → `utils/graph_validation.ts` 237 行の `validateGraph`。おかしければ投げる。終わりのノードの名前を返す。
5. **引く**: ノードが 1 つ終わると、`workflow.ts` 584 行 → 593 行の `bufferDownstreamTriggers` → 600 行 → `graph.ts` 153 行の `getNextPendingNodes`。返ってきた名前のノードを、次に動かす。

動かす前に確かめること（`validateGraph`。順番も本物と同じ）:

| 確かめること | おかしいと |
|---|---|
| 名前が重なっていない | 名前で行き先を引けない |
| 入口（`START`）がある・入口から出る辺に札が無い | 始められない |
| どのノードにも、入口から着ける | つなぎ忘れ |
| 同じ辺が 2 つ無い | 同じノードを 2 回動かす |
| `DEFAULT_ROUTE` が、1 つのノードに 1 つまで | 行き先が決まらない |
| 札の無い辺だけの輪が無い | 出口が無く、終わらない |
| ノード自身の決まり（`validateOutgoingEdges`） | そのノードが断る |

- **札がどの辺にも合わないと、エラーにならず、そこで止まります**（空の配列。記録は `debug` だけ）。困るなら `DEFAULT_ROUTE` を書きます。
- 札の付いた辺の輪は書けます。ただし、回る回数の上限はありません（本物も同じ。`samples/workflows/routes/loop_escalation/agent.ts` 25〜27 行）。
- この回の実行例とテストは、グラフを作って表を引くだけです。ノードの中身は、1 つも動かしていません。

| ファイル | 中身 | 本物であたる所（adk-js/） |
|---|---|---|
| `src/workflow/base_node.ts` | ノードの土台・入口の `START` | `core/src/workflow/base_node.ts` 30〜158・256〜289 行 |
| `src/workflow/graph.ts` | 辺・表・次を引く所 | `core/src/workflow/graph.ts` |
| `src/workflow/utils/graph_parser.ts` | 書いた列を、辺にほどく | `core/src/workflow/utils/graph_parser.ts` |
| `src/workflow/utils/graph_validation.ts` | つなぎ方を確かめる | `core/src/workflow/utils/graph_validation.ts` |
| `src/workflow/utils/workflow_graph_utils.ts` | 列に書かれたものを、ノードに直す | `core/src/workflow/utils/workflow_graph_utils.ts` 68〜147 行 |
| `examples/ep29.ts` | 実行例（`npm run ep29 -- delegate`・`delegate claude`・`graph`・`next`・`paths`・`check`・`loop`） | — |
| `test/ep29_graph.test.ts` | 上の動きのテスト 37 個 | `core/test/workflow/graph_test.ts`・`graph_parser_test.ts`・`graph_validation_test.ts`・`base_node_test.ts`・`workflow_graph_utils_test.ts` の同じ場合に合わせた |

本物との違い:

- `Workflow`（グラフを持って、ノードを順に動かす係）は、まだありません。本物では `createGraphFromEdgeItems` を呼ぶのは `Workflow` の `constructor` だけで、入口（`index.ts`）からは出していません。
- 本物の `BaseNode` は、やり直し・時間切れ・入力と出力の形なども持ち、中身を回して出来事に直す `run`（166〜182 行）もあります。
- 本物は、関数・道具・エージェントも、そのまま辺の列に書けます（`BaseAgent` は `BaseNode` を継いでいます。`agents/base_agent.ts` 99〜101 行）。mini-adk は、ノードと `'START'` だけです。
- 本物の `Workflow` には、表の代わりに関数で流れを書く形（`dynamicEntry`。`workflow.ts` 54〜57 行）もあります。作っていません。

### 第 30 回 ノードを動かす係（`ep30`）

ノード 1 つが始まって終わるまで。登場するのは 3 人です。

| だれ | すること | 本物（`core/src/workflow/`） | mini-adk |
|---|---|---|---|
| 呼ぶ側 | 状態の控え（`NodeState`）に `RUNNING` と書いてから、動かす係を呼ぶ。返ってきた箱を見て、終わりの状態を書く | `workflow.ts`（`prepareNodeStateForStarting`・`runLoop`・`handleCompletion`） | まだ無い。`examples/ep30.ts` の `runOneNode` が、1 つ分だけ代わりをする |
| 動かす係 | 箱（`NodeContext`）を作り、ノードを回し、出来事を箱に控えて流す。箱を返すか、投げる | `node_runner.ts` | `src/workflow/node_runner.ts` |
| ノード | 出来事か、値を出す | `base_node.ts` | `src/workflow/base_node.ts` |

**動かす係は、状態を書きません。** 終わりの状態は、呼ぶ側が決めます:

| 動かす係から来たもの | 呼ぶ側が書く状態 | 本物の `workflow.ts` |
|---|---|---|
| （呼ぶ前） | `INACTIVE` → `RUNNING` | 439・443 行 |
| 箱。`interruptIds` が空でない | `WAITING` | 558・559 行 |
| 箱。前のノードがそろうのを待つノードで、出力も札も無い（第 32 回） | `WAITING` | 565〜570 行 |
| 箱。それ以外 | `COMPLETED` | 574 行 |
| 投げられたエラー | `FAILED` | 351・354 行 |

1 つのノードが動くまでの道（行は本物の `core/src/workflow/`）:

1. **控えを作る**: `workflow.ts` 420 行 → 432 行の `prepareNodeStateForStarting`。`createNodeState`（`node_state.ts` 53 行。既定は `INACTIVE`）で作り、443 行で `RUNNING`。
2. **呼ぶ**: 421 行 → 447 行の `startNodeTask` → 528 行 → `node_runner.ts` 104 行の `executeChildNode` → 130 行 → 141 行の `runChildNode`。
3. **箱を作る**: 189 行の `new NodeContext`（`node_context.ts` 161 行）。`output`・`route`・`interruptIds` は、空から始まる。
4. **回す**: 244 行 → 398 行の `runOnce` → 485 行の `node.run(child, input)` → `base_node.ts` 166 行。中身（`runImpl`）が出したものを、177 行の `toEvent` が出来事に直す。
5. **控えて、流す**: 486 行 → 408 行の `consume`。417 行で `output`、428 行で `route`、440 行で `interruptIds` を箱に書き、461 行で通り道へ入れて、待つ。
6. **箱を返す**: 309 行 → `workflow.ts` 542 行 → 348 行 → 362 行の `handleCompletion`（550 行）が、箱を見て状態を書く。投げたときは 543 行 → 351〜354 行。

- **出来事を 1 つ出すたびに、ノードは待ちます。** `pushAndWait`（`utils/async_queue.ts` 59 行）は、受け取る側が次をもらいに来るまで終わりません。だから、次の行に進んだとき、その出来事はもう `Session` にあります（`npm run ep30 -- order`）。`partial` の出来事だけは待ちません。
- **投げなくても、失敗になります。** エラーの出来事（`errorCode`）を出して、出力も札も待っている id も残さなければ、`NodeReportedError` を投げます（326〜339 行）。何か残せば、立ち直ったと見なします（`npm run ep30 -- report`・`recover`）。
- **時間の決まり（`timeout`。秒）**を過ぎると、`NodeTimeoutError` を投げます。ノードは力ずくでは止まりません。`ctx.abortSignal` を見て、自分でやめます（見ないノードは、裏で動き続けます。その後の出来事は、流れません）。
- `NodeStatus` の 7 つの名前のうち、`PENDING` と `CANCELLED` は、本物の v2.6.0 の `core/src` では、定義のほかに使う所がありません。`INACTIVE` は、控えを作ったときの既定としてだけ出てきます。
- `NodeState`（ノードの状態）と、`ctx.state`（会話の状態。第 11 回）は別のものです。

| ファイル | 中身 | 本物であたる所（adk-js/） |
|---|---|---|
| `src/workflow/node_runner.ts` | ノードを 1 つ動かす | `core/src/workflow/node_runner.ts` |
| `src/workflow/node_context.ts` | ノード 1 回分の箱 | `core/src/workflow/node_context.ts` |
| `src/workflow/node_state.ts`・`node_status.ts` | 状態の控えと、名前 | 同じ名前のファイル |
| `src/workflow/errors.ts` | 時間切れ・知らせた失敗・中止 | `core/src/workflow/errors.ts` 48〜161 行 |
| `src/workflow/base_node.ts` | `run`・`toEvent`・`toContent`・`timeout` を足した | `core/src/workflow/base_node.ts` 60・166〜182・228〜247・298〜334 行 |
| `src/utils/async_queue.ts` | 出来事の通り道 | `core/src/utils/async_queue.ts` |
| `src/events/event.ts` | `output`・`route`・`nodeInfo` と、目印を見る `isEvent` | `core/src/events/event.ts` 23〜64・130〜151・177・356〜364 行 |
| `examples/ep30.ts` | 実行例（`npm run ep30 -- done`・`wait`・`throw`・`report`・`recover`・`slow`・`value`・`order`・`child`）。モデルは呼ばない | — |
| `test/ep30_node_runner.test.ts` | 上の動きのテスト 44 個 | `core/test/workflow/node_execution_test.ts`・`foundations_test.ts`・`base_node_test.ts`・`node_error_event_test.ts`・`core/test/utils/async_queue_test.ts` の同じ場合に合わせた |

本物との違い:

- `Workflow` が無いので、グラフ（第 29 回）と動かす係は、まだつながっていません。ノードが投げたときに本物の `Workflow` が流すエラーの出来事（`reportNodeError`）もありません。
- 本物の動かす係は、ほかに、失敗のやり直し（`retryConfig`。`runChildNode` の `while`）・枝・会話の範囲・ノードの前後のプラグイン（`beforeNodeCallback`・`afterNodeCallback`）・子の出力を親の出力にする `useAsOutput`・実行の記録・続きから動かすときのための入力の控えも受け持ちます。
- 本物では、`Workflow` の中の `ctx.runNode` は、番号を振る係（`dynamic_node_scheduler.ts`）を通ってから、動かす係に入ります。mini-adk は、いつもじかに入ります（本物の 313 行の道）。中のノードが待ちに入っても、外のノードには伝わりません。
- `ctx.state` に書いた変更は、箱の `actions.stateDelta` と、手元の `session.state` に入りますが、出来事には載りません。載せるのは、本物では `FunctionNode` などの、継いだクラスです（第 31 回）。
- 本物は、出来事の目印を、ふつうの項目として付けます（写しにも残る）。mini-adk は、数え上げに出ない形で付けました。
- 本物の入口は、`executeChildNode` を出していません（使う人は `ctx.runNode` から入る）。

### 第 31 回 関数とエージェントを、ノードにする（`ep31`）

前のノードの答えは、次のノードのどこに入るか。

| 次のノード | 入力が入る所 | 出力になるもの | 本物（`core/src/`） |
|---|---|---|---|
| 関数（`FunctionNode`） | 2 つ目の引数 `(ctx, input)` | 返した値（`yield` なら、最後の値） | `workflow/nodes/function_node.ts` |
| `LlmAgent` | user の発言（動いている間だけ） | モデルの最後の文章 | `workflow/run_llm_agent_as_node.ts` |
| ほかのエージェント（`SequentialAgent` など） | どこにも入らない | 無い（自分で `output` を付けた出来事を出さなければ） | `agents/base_agent.ts` の `runImpl` |

```ts
function total(_ctx: NodeContext, order: Order) {
  return { item: order.item, total: order.price * order.count };
}
const writer = new LlmAgent({ name: 'writer', model, instruction: '…' });
function sign(_ctx: NodeContext, text: string) {
  return `${text} ― 椅子の店`;
}
createGraphFromEdgeItems([['START', total, writer, sign]]);  // 関数もエージェントも、そのまま書ける
```

出力が、次の入力になるまでの道（行は本物の `core/src/`）:

1. **直す**: `workflow/utils/graph_parser.ts` 122 行 → `workflow/utils/workflow_graph_utils.ts` 97 行の `buildNode` → 128 行の `buildInnerNode`。関数なら 139・140 行 → `workflow/node_builders.ts` 19 行 → 27 行の `new FunctionNode`。エージェントは 135・136 行で、同じものを返す（もうノードなので）。
2. **呼ぶ**: 動かす係の `workflow/node_runner.ts` 485 行の `node.run(child, input)` → `workflow/base_node.ts` 166 行 → 170 行で入力の形を確かめ、171 行で `runImpl` へ。
3. **関数**: `workflow/nodes/function_node.ts` 94 行 → 107 行の `this.handler(ctx, input)`。返ったものを 119 行で `yield` し、`toEvent`（210 行）が 268〜275 行で、`output` に入れた出来事にする。
4. **エージェント**: `agents/llm_agent.ts` 1612 行 → `workflow/run_llm_agent_as_node.ts` 50 行。101 行で入力を会話に置き、76 行で `runAsync` を回し、209 行で文章を `output` に書き、81 行で入力を会話から外す。
5. **控える**: `workflow/node_runner.ts` 417 行で、出来事の `output` を箱に書く。最後に書いたものが残る。
6. **渡す**: `workflow/workflow.ts` 587 行 → 593 行の `bufferDownstreamTriggers` → 616 行の `input: output` → 518・531 行で、次のノードの入力になる。

関数が返すものと、できる出来事:

| 返すもの | 出来事 | 次の入力 |
|---|---|---|
| ふつうの値・約束の値 | `output` と、見せるための `content` | その値 |
| `createEvent` で作った出来事 | そのまま | その `output` |
| `Content`（`{ role, parts }`） | `content` だけ | **`undefined`** |
| `null`・`undefined` | 無い（`ctx.state` に書いていれば、それを運ぶ出来事だけ） | `undefined` |
| generator | `yield` ごとに 1 つ | 最後の値 |

- **エージェントは、これまでの会話を読みません。** ノードとして動くときは、`includeContents` を自分で書いていなければ `'none'` になり、今の番の発言（＝入力）だけをモデルに渡します。会話も読ませたいなら `includeContents: 'default'` と書きます。本物も同じで、`'none'` への書き換えは、そのエージェントに残ります。
- **入力の発言は、Session にしまわれません。** 手元の `session.events` に置くだけで、通り道には流さないためです。終わると（投げても）外します。
- 名前の無い関数は、`node(関数, { name })` で名前を付けます。渡さないと投げます。
- `inputSchema`・`outputSchema`（Zod）を付けると、入る前と、出す前に確かめます。合わなければ `NodeSchemaValidationError`。

| ファイル | 中身 | 本物であたる所（adk-js/） |
|---|---|---|
| `src/workflow/nodes/function_node.ts` | 関数のノード | 同じ名前のファイル |
| `src/workflow/node_builders.ts`・`node.ts` | 直す係の列・入口 | 同じ名前のファイル |
| `src/workflow/run_llm_agent_as_node.ts` | `LlmAgent` をノードとして動かす | 同じ名前のファイル |
| `src/workflow/utils/workflow_graph_utils.ts`・`graph_parser.ts` | 直す所・上書きした写し・直したものを覚える `nodeMap` | 同じ名前のファイル |
| `src/workflow/base_node.ts`・`errors.ts` | 入力と出力の形 | `base_node.ts` 189〜222 行・`errors.ts` 198〜229 行 |
| `src/agents/base_agent.ts`・`llm_agent.ts` | `BaseNode` を継ぐ・`runImpl`・`includeContents` | 395〜400 行・1612〜1617 行 |
| `src/agents/processors/content_processor_utils.ts` | 今の番の発言だけを読む | 348〜453 行 |
| `examples/ep31.ts` | 実行例（`npm run ep31 -- graph`・`chain`・`claude`・`returns`・`state`・`session`・`history`・`team`・`child`・`schema`） | — |
| `test/ep31_function_and_agent_nodes.test.ts` | 上の動きのテスト 52 個 | `core/test/workflow/function_node_test.ts`・`node_builders_test.ts`・`agent_as_node_test.ts`・`agent_node_contents_test.ts`・`schema_validation_test.ts` の同じ場合に合わせた |

本物との違い:

- この回の時点では `Workflow` がまだ無いので、実行例では `runInOrder` が、一本道のグラフだけを順に進めます（枝分かれと合流は第 32 回）。
- 道具（`BaseTool`）を直す `ToolNode`、並べて動かす `parallelWorker`（第 32 回で足した）、関数の前に利用者の許可を取る `authConfig` は、ありません。
- `LlmAgent` の `mode: 'task'`（`finish_task` を呼ぶまで続ける）と、指示文に前のノードの出力を埋める印（`workflowInstructionScope`）は、ありません。
- 本物は、`LlmAgent` の `outputSchema` をモデルにも渡して、その形で答えさせます。mini-adk は、答えを JSON として読み、形を確かめるだけです。

### 第 32 回 枝分かれと合流（`ep32`）

並べて動かした答えがそろうまで、誰が待っているのか。

```ts
new Workflow({ name: 'buy', edges: [['START', [shopA, shopB, shopC], compare]] });       // compare は 3 回動く
new Workflow({ name: 'buy', edges: [['START', [shopA, shopB, shopC], join, compare]] }); // compare は 1 回。{ shopA: …, shopB: …, shopC: … } が届く
```

待っているのは `JoinNode` ではなく、`Workflow` です。`JoinNode` は「前の全員を待ってほしい」という印を出すだけで、そろうまで動きません。

グラフが回る道（行は本物の `core/src/workflow/`）:

1. **始める**: `workflow.ts` 260 行の `seedStartTriggers`（321 行）。START の先のノードごとに、整理券（`Trigger`）を積む。2 つ以上あれば、枝を分ける印を付ける（325 行）。
2. **全部始める**: 342 行の `scheduleReadyNodes`（395 行）。整理券のあるノードを、待たずに次々と始め、約束を `loop.pending` に置く（545 行）。同じノードが動いている間は、次の整理券を取らない（397 行）。
3. **1 つ終わるのを待つ**: 348 行の `Promise.race`。いちばん先に終わった 1 つだけを受け取り、`handleCompletion`（550 行）へ。
4. **次を選ぶ**: 600 行の `getNextPendingNodes`（`graph.ts` 153 行）。ノードの出した札（`route`）で、次のノードの名前が決まる。
5. **ふつうのノードなら**: 615 行の `pushTrigger`。すぐ整理券を積む。だから、3 つから来れば 3 回動く。
6. **合流なら**: 612 行で「届いた」と印を付け、613 行の `bufferBarrierTrigger`（632 行）。前の全員が届いて、終わっているか（641〜644 行）。まだなら戻る（646 行）。そろったら、名前ごとに出力を集め（664〜667 行）、整理券を 1 枚だけ積む（672 行）。
7. **2 に戻る**。動いているものが無くなったら終わり（344 行）、終わりのノードの出力を、自分の出力にする（`finalize` 726 行）。

並べ方は 2 つ:

| | 枝分かれ（`['START', [a, b, c], join]`） | `ParallelWorker` |
|---|---|---|
| 並べるもの | 違うノード | 同じノード |
| 入力 | 全員に同じもの | 列の 1 つずつ |
| いくつ | 書いた数 | 列の長さ。動かすまで分からなくてよい |
| 同時に動く数 | 全部（`maxConcurrency` で絞る） | 8（`maxParallelWorkers` で変える） |
| 待つ係 | `Workflow` | `ParallelWorker` の `Promise.all` |
| 結果 | `{ 名前: 出力 }` | 列（入力の並びのまま） |

- **合流に来ないノードがあると、合流は動きません。** 札で別の道へ行った場合です。エラーにもならず、`Workflow` は出力の無いまま終わります（`npm run ep32 -- skip`）。
- **出力が無くても、終われば「そろった」に数えます。** その名前の値は `undefined` です。
- **終わりのノードで出力を残してよいのは、1 つだけ。** 2 つ以上あると `Workflow` が投げます。合流させるか、出力を残さないようにします。
- **枝**: 並べたノードは、`shopA@1` のような自分だけの枝で動きます。エージェントに渡す会話を選ぶとき、隣の枝の発言は外れます。`ctx.runNode` を `Promise.all` で自分で並べるときは、`useSubBranch: true` を付けないと、エージェントが隣の入力を読みます（`npm run ep32 -- agents`）。
- **失敗**: 1 つが投げると、動いている兄弟の `ctx.abortSignal` に合図が届きます。止まるかどうかは、そのノードしだい。全員が終わってから、もとのエラーを投げます。

| ファイル | 中身 | 本物であたる所（`core/src/workflow/`） |
|---|---|---|
| `src/workflow/workflow.ts` | グラフを回す `Workflow` | `workflow.ts` |
| `src/workflow/trigger.ts` | 整理券 | `trigger.ts` |
| `src/workflow/nodes/join_node.ts` | 合流 | 同じ名前のファイル |
| `src/workflow/nodes/parallel_worker.ts` | 列の数だけ動かす | 同じ名前のファイル |
| `src/workflow/branch_path.ts` | 枝の名前 | `branch_path.ts` |
| `src/workflow/node_runner.ts` | 枝と、止める合図を、子に渡す | `node_runner.ts` 157〜187 行 |
| `src/workflow/base_node.ts` | `requiresAllPredecessors` | `base_node.ts` 135〜137 行 |
| `src/workflow/node_builders.ts`・`utils/workflow_graph_utils.ts` | `parallelWorker` の包み | `node_builders.ts` 59〜62 行・`workflow_graph_utils.ts` 97〜126 行 |
| `examples/ep32.ts` | 実行例（`npm run ep32 -- naive`・`join`・`route 25000`・`route 40000`・`skip`・`branch`・`worker`・`pool`・`agents`・`fail`） | — |
| `test/ep32_fan_out_join.test.ts` | 上の動きのテスト 46 個 | `core/test/workflow/workflow_test.ts`・`routing_test.ts`・`join_node_test.ts`・`parallel_test.ts`・`parallel_worker_test.ts`・`branch_path_test.ts`・`workflow_advanced_test.ts` の同じ場合に合わせた |

本物との違い:

- 待ちに入ったノードがあれば、その id を返して止まるだけです。続きから動かす所（`utils/rehydration_utils.ts`）と、失敗のやり直し（`retryConfig`）は、ありません。
- グラフの代わりに関数で書く `dynamicEntry`、出力が出るまで待つ `waitForOutput`、失敗を出来事にして流す所（`reportNodeError`）は、ありません。
- 本物は `Runner` に `Workflow` をじかに渡せます（`run_node_as_invocation.ts`）。mini-adk はまだなので、実行例の `run` が代わりをします。

### 第 33 回 ワークフローに人の確認を挟む（`ep33`）

止まったノードは、人の返事を、どうやって受け取るのか。

```ts
function ask(_ctx: NodeContext, input: Quote) {
  return new RequestInput({ message: '買ってよいですか？', responseSchema: z.object({ approved: z.boolean() }) });
}
function decide(_ctx: NodeContext, reply: { approved: boolean }) { … }   // 返事は、ここに届く

const runner = new InMemoryRunner({ agent: new Workflow({ name: 'purchase', edges: [['START', quote, ask, decide, …]] }) });
// 1 回目の runAsync: 質問を渡す → 頼みの出来事（id 付き）が流れて、終わる
// 2 回目の runAsync: その id を付けた返事を渡す → decide から先が進む
newMessage: { role: 'user', parts: [createRequestInputResponse(id, { approved: true })] }
```

**受け取りません。** 聞いたノードは、もう動きません。返事がそのまま「聞いたノードの出力」になり、次のノードの入力になります。

止まるまで（行は本物の `core/src/`）:

1. **頼みを出す**: ノードが `RequestInput`（`workflow/request_input.ts` 64 行）を返す。`workflow/base_node.ts` 172〜174 行が見つけて、`createRequestInputEvent`（`workflow/utils/hitl_utils.ts` 53 行）を呼ぶ。
2. **出来事になる**: `adk_request_input` という関数呼び出しと、同じ id の「待ち」の印（`longRunningToolIds`）。長く走る道具（第 26 回）と同じ形。
3. **箱に控える**: `workflow/node_runner.ts` 437〜440 行で、id を `interruptIds` に入れる。
4. **次へ進まない**: `workflow/workflow.ts` 558〜562 行で `WAITING` にして、戻る。次の整理券を積まない。動くものが無くなり、`finalize`（726〜729 行）が id を渡して終わる。

返事で進むまで:

1. **届く**: `runner/runner.ts` 700 行で、返事が Session に入る。1165〜1167 行で、`Workflow` なら `runNodeAsInvocation`（`workflow/run_node_as_invocation.ts` 51 行）へ。
2. **読み直す**: `workflow/workflow.ts` 249 行の `applyResumeInputs`（306 行）→ `workflow/utils/rehydration_utils.ts` 184 行の `resolvedInterruptResponses`。待ちの印のある id と、返事の id を合わせ、`ctx.resumeInputs` に入れる。
3. **START から、もう一度**: 260 行。前の番の続きの行から動くのではない。グラフを、頭からたどり直す。
4. **聞いたノードの番**: `workflow.ts` 480〜503 行。中身を動かさず、返事を出力にした結果を置く。あとは、ふつうに終わったノードと同じで、次へ渡る（550 行 → 584 行 → 616 行）。

| `rerunOnResume` | 返事が来ると | 使いどころ |
|---|---|---|
| `false`（関数の既定） | 中身は動かない。返事が出力になる | 聞くノードと、決めるノードを分ける |
| `true` | 中身が頭からもう 1 回動く。`ctx.resumeInputs[id]` に返事がある（id は自分で決めておく） | 聞くのと決めるのを、1 つのノードで |

- **返事の形**: `{ result: 値 }` と包めば、値だけが届きます。中が JSON の文字なら読みます。`responseSchema` があれば、オブジェクトの返事だけを確かめ、違えば投げます。頼みは待ったままなので、もう一度答えられます。文字だけの返事は、確かめません。
- 知らない id への返事と、済んだ頼みへの 2 回目の返事は、投げます。
- 並んだノードの 1 つが聞いても、隣のノードは最後まで動きます（`WAITING` のノードがあっても、動いているものは待つ）。
- 頼みと返事は、モデルに渡す会話からは外します（`agents/processors/content_processor_utils.ts` 299〜303 行）。

| ファイル | 中身 | 本物であたる所（`core/src/`） |
|---|---|---|
| `src/workflow/request_input.ts` | 人への頼み | 同じ名前のファイル |
| `src/workflow/utils/hitl_utils.ts` | 頼みと返事を、出来事の形に | 同じ名前のファイル（認証の分は無い） |
| `src/workflow/utils/rehydration_utils.ts` | 届いた返事を読む | 同じ名前のファイルの 184〜267・508〜563 行 |
| `src/workflow/run_node_as_invocation.ts` | ノードを、1 回の実行としてまるごと動かす | 同じ名前のファイルの 51〜129・182〜192 行 |
| `src/workflow/workflow.ts` | 返事を読む `applyResumeInputs`・返事を出力にする所 | `workflow.ts` 306〜317・475〜503 行 |
| `src/workflow/base_node.ts`・`node_context.ts`・`node_runner.ts` | `rerunOnResume`・`resumeInputs`・`NodeResult` | 172〜176 行・192〜194 行・194 行 |
| `src/runner/runner.ts` | `Workflow` を根として回す | 465〜492・1162〜1171 行 |
| `src/agents/framework_function_calls.ts` | `adk_request_input` の名前 | 同じ名前のファイルの 22 行 |
| `examples/ep33.ts` | 実行例（`npm run ep33 -- stop`・`yes`・`no`・`session`・`rerun`・`two`・`shape`・`wrong`） | — |
| `test/ep33_request_input.test.ts` | 上の動きのテスト 32 個 | `core/test/workflow/hitl_test.ts`・`hitl_flow_test.ts`・`resume_test.ts`・`rehydration_scope_test.ts`・`run_node_as_invocation_test.ts` の同じ場合に合わせた |

本物との違い:

- （第 33 回の時点。第 34 回で直しました）**終わったノードも、続きのたびに、もう 1 回動きます**（実行例の `quote`）。入力は、はじめの質問です。本物は、Session に残った出力を使って飛ばします（`workflow.ts` 458〜473 行）。
- **実行の id**: mini-adk は、第 28 回の仕組みで返事の id から聞いた実行を探し、同じ id で続けます。本物は、`Workflow` では番ごとに新しい id にして、「待ちで終わった番」をつなげて 1 つの実行と見なします（`rehydration_utils.ts` 68 行の `eventsForCurrentRun`）。
- 本物は、待っている頼みが 1 つなら、ただの文章も返事と見なします（`run_node_as_invocation.ts` 143〜172 行）。mini-adk では、新しい質問になります。
- `ctx.runNode` で動かした中のノードや、`ParallelWorker` の中で聞く形は、続きから進みません（番号を振る係 `dynamic_node_scheduler.ts` が無いため）。認証の頼みもありません。

### 第 34 回 止まった所から戻す（`ep34`）

止まったワークフローを続けるとき、もう終わったノードは、また動くのか。途中で失敗したら、どこからやり直すのか。

```ts
const runner = new InMemoryRunner({ agent: new Workflow({ name: 'purchase', edges: [['START', quote, ask, order]] }) });
// 1 回目: 質問 → quote が動く → ask が頼みを出して、終わる
// 2 回目: 返事 → quote は動かない。会話に残った出力を使う → order が動く
node(order, { retryConfig: { maxAttempts: 3, initialDelay: 0.2, backoffFactor: 2, jitter: 0 } })   // 失敗したら、このノードだけを、その場でもう 1 回
```

**止まったときの状態は、どこにもしまっていません。** 会話（Session）に残った出来事を頭から読み、「どのノードが、何を出したか」の控えを、続きのたびに組み立て直します。

止まった所から戻す（行は本物の `core/src/workflow/`）:

1. **組み立て直す**: `workflow.ts` 245 行 → `utils/rehydration_utils.ts` 286 行の `reconstructNodeRuns`。出来事の道（`nodeInfo.path`）でノードを分け、出力・札・頼み・返事・入力を控える（383〜406 行）。
2. **START から、たどり直す**: 260 行。途中の行へ飛ぶのではない。
3. **ノードの番が来たら、控えを見る**: 463〜464 行。結果があれば `isFastForwardable`（431 行）が true。
4. **動かさずに、結果を置く**: 465〜472 行。`makeFastForwardResult`（449 行）が、終わったノードと同じ形の箱を作る。`executeChildNode` は呼ばない。

失敗したノードをやり直す:

1. **受け止める**: `node_runner.ts` 240〜255 行。`runOnce` が投げたものを、動かす係が受け止める。Workflow は、まだ知らない。
2. **やり直すかを決める**: 278 行 → `utils/retry_utils.ts` 67 行の `shouldRetryNode`。回数と、エラーの名前を見る。
3. **待つ時間を決める**: 282 行 → `getRetryDelaySeconds`（108 行）。失敗するたびに `backoffFactor` 倍。
4. **数えて、待って、もう 1 回**: 283〜284 行 → 240〜244 行。箱を空にして（`resetState`）、同じ入力で動かす。

| | 返事を待って止まった | 失敗した |
|---|---|---|
| 続きを決めるもの | 会話の出来事 | 手元の控え（`attemptCount`）。途中の回数は、会話に残らない |
| だれが | `Workflow` | ノードを動かす係 |
| いつ | 次の `runAsync` | 同じ `runAsync` の中 |
| 終わったノード | 動かない | 動かない（Workflow は、次へ進んでいないだけ） |
| あきらめたら | — | 投げて、実行ごと終わる。次の質問は START から |

- **何も返さないノードは、続きのたびに動きます。** 出力も札も無ければ、終わったしるしが会話に残らないためです（実行例の `quiet`）。2 回して困る仕事は、最後に何かを返してください。
- 失敗する前に流した出来事は、取り消せません。やり直すと、もう 1 回流れます（実行例の `event`）。外に送った注文も、同じです。
- `maxAttempts` は、はじめの 1 回も数えます。省けば 5 回。待つ時間は 1 秒から始まり、2 倍ずつ、上限 60 秒。`jitter`（ばらつき）は、省けば 1 で、0 秒から 2 倍までの間でばらつきます。
- `exceptions` に書いたエラーだけを、やり直せます。クラスでも、名前でもよい。書き間違いは、ノードを作るときに投げます。

| ファイル | 中身 | 本物であたる所（`core/src/workflow/`） |
|---|---|---|
| `src/workflow/utils/rehydration_utils.ts` | 控えの組み立て直しと、飛ばしてよいかの判断 | 同じ名前のファイルの 286〜488 行 |
| `src/workflow/retry_config.ts` | やり直しの設定 | 同じ名前のファイル |
| `src/workflow/utils/retry_utils.ts` | やり直すかと、待つ時間 | 同じ名前のファイル |
| `src/workflow/workflow.ts` | 始める前の `rehydrate`・番が来たときに控えを見る所 | 235〜249・458〜527 行 |
| `src/workflow/node_runner.ts` | やり直しのループ・入力の控え・`runPath` を書く所 | 238〜290・341〜364・443〜450・571〜587・636〜652 行 |
| `src/workflow/run_node_as_invocation.ts` | 渡す入力を、届いた発言そのものにした | 70 行 |
| `examples/ep34.ts` | 実行例（`npm run ep34 -- resume`・`table`・`two`・`loop`・`quiet`・`retry`・`filter`・`giveup`・`event`・`both`） | — |
| `test/ep34_rehydration_and_retry.test.ts` | 上の動きのテスト 39 個 | `core/test/workflow/resume_test.ts`・`resume_loopback_test.ts`・`foundations_test.ts`・`node_execution_test.ts`・`workflow_advanced_test.ts` の同じ場合に合わせた |

本物との違い:

- **何回目の控えかを、番号で見分けます。** 動かす係が、出来事の `nodeInfo.runPath` に `purchase@1.draft@2` のように書きます。本物は、グラフのノードには番号を書かず、結果か頼みが出たら 1 回分が終わりと見なして、出てきた順に分けます（`rehydration_utils.ts` 304〜365 行）。
- **実行の範囲は、実行の id で決めます。** 本物は、番ごとに id が新しくなるので、「待ちで終わった番」をさかのぼってつなぎます（`eventsForCurrentRun`。68〜120 行）。
- 失敗を出来事にして流す所（`node_error_event.ts`）はありません。投げるだけです。
- `ctx.runNode` で動かした子の失敗は、親に `retryConfig` があれば、親ごとやり直します。本物は、親をやり直しません（`node_runner.ts` 269〜271 行）。
- `ctx.runNode` で動かした子と、`ParallelWorker` の中の、もう終わった分を飛ばす所はありません（`dynamic_node_scheduler.ts`）。親が動き直せば、子も動き直します。

### 第 35 回 A2A とは何か（`ep35`）

別の会社のサーバーで動くエージェントに、仕事を頼みたい。何ができて、どこへ送ればよいのかを、どうやって知るのか。

```ts
const card = await getA2AAgentCard(shop, [
  { url: 'https://shop.example.com/jsonrpc', transport: 'JSONRPC' },
  { url: 'https://shop.example.com/rest', transport: 'HTTP+JSON' },
]);
// card.skills … できること　card.url … 宛先　card.preferredTransport … そこでの話し方
```

**A2A（Agent2Agent）は、別々に動くエージェント同士が話すための、公開された約束です。** 受ける側は、自分の名刺（Agent Card）を JSON で置いておき、頼む側は、まずそれを読みます。この回で作るのは、名刺だけです。通信はしません。

名刺に書くこと（A2A v0.3 の形）:

| 分け方 | 項目 |
|---|---|
| だれか | `name`・`description`・`version`・`provider`・`documentationUrl` |
| 何ができるか | `skills`・`capabilities`・`defaultInputModes`・`defaultOutputModes` |
| どこへ、どう送るか | `url`・`preferredTransport`・`additionalInterfaces`・`protocolVersion` |

名刺を作る流れ（行は本物の `core/src/a2a/`）:

1. **入口の列を渡す**: `agent_to_a2a.ts` の `toA2a` が、入口を 2 つ並べ（450〜459 行）、462 行で `getA2AAgentCard` を呼ぶ。
2. **宛先を決める**: `agent_card.ts` 690〜696 行 → `AgentCardBuilder` の constructor（590 行）。1 つ目の入口が `url` と `preferredTransport` になる（605〜609 行）。
3. **できることを並べる**: `build`（627 行）→ `buildAgentSkills`（710 行）。自分・道具・すぐ下の子の順。
4. **名刺にまとめる**: 635〜647 行。

- **指示文（`instruction`）は、名刺に載りません。** 名刺は、認証なしでだれにでも見せるものだからです（`agent_card.ts` 824〜827 行）。載るのは `description` と、道具の名前・説明です。だから、見せたくないことは `description` に書かないでください（実行例の `secret`）。
- 説明を書かないと、`An LLM-based agent` のような決まり文句になります。頼む側は、それを読んで相手を選べません（実行例の `nodesc`）。
- 並ぶのは、すぐ下の子までです。孫は並びません。
- 約束の版によって、名刺の形が違います。本物の v2.6.0 が使う `@a2a-js/sdk` は 0.3 系で、名刺にも `0.3.0` と書きます。A2A の v1.0 では、宛先が `supportedInterfaces` という 1 つの列にまとまり、`url` や `preferredTransport` は無くなりました。

| ファイル | 中身 | 本物であたる所（`core/src/a2a/`） |
|---|---|---|
| `src/a2a/types.ts` | 名刺の形（自分で書いた型） | 本物は `@a2a-js/sdk` に任せている |
| `src/a2a/agent_card.ts` | 名刺を作る係と、できることを並べる関数 | 同じ名前のファイルの 500〜1268 行 |
| `examples/ep35.ts` | 実行例（`npm run ep35 -- card`・`read`・`secret`・`nodesc`・`team`・`flow`・`entry`・`wrong`） | — |
| `test/ep35_agent_card.test.ts` | 上の動きのテスト 29 個 | `core/test/a2a/agent_card_test.ts` の同じ場合に合わせた |

本物との違い:

- 認証のしかた（`securitySchemes`・`defaultSkillSecurity`）は書けません。本物でも、名刺に書くだけで、この部品が守ってくれるわけではありません（567〜569 行）。
- 聞き方の例（`ExampleTool`）、返せる形（`responseModalities`）、`planner`・`codeExecutor` の能力は並びません。
- ファイルや URL の名刺を受け取って確かめる `resolveAgentCard` は、第 35 回の時点（タグ `ep35`）では、ありません。URL の分は、第 38 回で足しました。

### 第 36 回 受ける側を作る（`ep36`）

よそから HTTP で届いた頼みは、どこで、自分のエージェントへの質問に変わるのか。

```ts
const server = await toA2a(shop, { allowUnauthenticated: true });
server.listen(0, '127.0.0.1');   // ポートは OS が選ぶ
// GET  /.well-known/agent-card.json … 名刺
// POST /jsonrpc                     … 頼み（message/send）
```

**`A2AAgentExecutor.execute` の中で、変わります。** 番号と文章を置き換えて、いつもの `runner.runAsync` を呼ぶだけです。エージェントのコードは、1 行も変わりません。

| A2A で届くもの | ADK での名前 |
|---|---|
| `contextId`（会話の番号。無ければ受ける側が作る） | `sessionId` |
| `message.parts` | `newMessage.parts` |
| 認証した相手の名前（無ければ `A2A_USER_<contextId>`） | `userId` |

| ADK から出るもの | A2A で返るもの |
|---|---|
| 文章の入った `Event` | `Task.artifacts` に 1 つ増える |
| 出来事が終わった | `Task.status` が `completed` |
| エラーの `Event`・投げられたエラー | `failed` と、理由の文 |
| 長く走る道具を呼んだまま終わった | `input-required` |

1 回の頼みが通る道（行は本物の `core/src/a2a/`）:

1. **HTTP を受ける**: `agent_to_a2a.ts` 525〜532 行。本物はここを express と `@a2a-js/sdk` に任せている。mini-adk は `src/a2a/server/` に、`node:http` で書いた。
2. **番号を決めて、動かす係を呼ぶ**: これも本物では SDK の `DefaultRequestHandler`。`agentExecutor.execute(requestContext, eventBus)`。
3. **会話を用意する**: `agent_executor.ts` 122〜132 行。`contextId` を `sessionId` にして、`getAdkSession`（392 行）が、取り出すか作る。
4. **Runner に渡す**: 198〜212 行。`runner.runAsync({ userId, sessionId, newMessage })`。
5. **出来事を、知らせに直して出す**: 213〜231 行 → `convertAdkEventToA2AEvent`（319 行）。
6. **最後の様子を出す**: 234〜240 行 → `getFinalTaskStatusUpdate`（`event_processor_utils.ts` 49 行）。

- **会話は `contextId`、仕事は `taskId` です。** 続きを話すときは、返ってきた `contextId` を付けて送ります。付けなければ、別の会話になります（実行例の `talk`）。終わった仕事には、足せません。
- 失敗は 2 通りあります。封筒を受け付けられなければ JSON-RPC の `error`、エージェントが動いて失敗したら `result` の中の `failed` です。どちらも、HTTP の番号は 200 のことがあります（実行例の `broken`）。
- `allowUnauthenticated: true` と書かなければ、作りません。サーバーに届く人なら、だれでもエージェントと道具を動かせてしまうためです。

| ファイル | 中身 | 本物であたる所 |
|---|---|---|
| `src/a2a/agent_to_a2a.ts` | `toA2a` | `core/src/a2a/agent_to_a2a.ts` 396〜535 行 |
| `src/a2a/agent_executor.ts` | `A2AAgentExecutor` | `core/src/a2a/agent_executor.ts` 107〜412 行 |
| `src/a2a/executor_context.ts` | 1 回の頼みの箱 | 同じ名前のファイル |
| `src/a2a/a2a_event.ts`・`event_processor_utils.ts`・`part_converter_utils.ts` | 知らせを作る・最後の様子を決める・文章だけを直す | 同じ名前のファイルの一部 |
| `src/a2a/server/` | HTTP・封筒・受付 | `@a2a-js/sdk` と express に任せている |
| `examples/ep36.ts` | 実行例（`npm run ep36 -- card`・`once`・`trace`・`talk`・`broken`・`closed`・`claude`） | — |
| `test/ep36_agent_to_a2a.test.ts` | 上の動きのテスト 39 個 | `core/test/a2a/agent_executor_test.ts`・`agent_to_a2a_test.ts`・`agent_to_a2a_body_parsing_test.ts`・`executor_context_test.ts` の同じ場合に合わせた |

本物との違い:

- 認証（`authentication`）がありません。手元で試すときだけ使ってください。
- 答えは、終わってから 1 回で返します。少しずつ返す `message/stream`、あとから聞く `tasks/get`、止める `tasks/cancel` はありません。名刺にも `streaming: false` と書きます。
- 関数呼び出しと、その結果は、第 36 回の時点（タグ `ep36`）では、相手に載せません。第 37 回から、データとして載せます。
- 割り込み（`beforeExecuteCallback` など）、人への確認が残っているときに止める所（`getUnansweredRequestEvent`）、遠くから届いた印（`remoteDelivered`）はありません。
- JSON だと名乗らない頼みは、415 で断ります。本物は、読まずに、JSON-RPC の `error` を返します。

### 第 37 回 やりとりの形を変換する（`ep37`）

A2A には「道具の呼び出し」という種類がありません。では、どうやって相手に届けるのか。

A2A の中身（`Part`）の種類は、`text`・`file`・`data` の 3 つだけです。ADK の中身は、もっと多い。そこで、**`data` に入れて、何のデータかを、メモ（`metadata`）の `adk_type` に書いて**送ります。受け取った側は、札を見て、元の形に戻します。

```ts
toA2APart({ functionCall: { id: 'c1', name: 'check_stock', args: {} } });
// { kind: 'data', data: { id: 'c1', name: 'check_stock', args: {} }, metadata: { adk_type: 'function_call' } }
```

| ADK の `Part` | A2A の `Part` | メモ（`metadata`） |
|---|---|---|
| `text` | `text` | — |
| `text` と `thought` | `text` | `adk_thought: true` |
| `inlineData` | `file`（`bytes`） | — |
| `fileData` | `file`（`uri`） | — |
| `functionCall` | `data` | `adk_type: function_call`（答えを待つなら `adk_is_long_running: true` も） |
| `functionResponse` | `data` | `adk_type: function_response` |
| `executableCode` | `data` | `adk_type: executable_code` |
| `codeExecutionResult` | `data` | `adk_type: code_execution_result` |

札の無い `data`（ADK でない相手から届いたもの）は、JSON の文章にして、モデルに読ませます。

出来事（`Event`）の、中身でない所も、メモに書きます（`getA2AEventMetadata`）。**でも、戻すときは、全部は信じません**（`createAdkEventFromMetadata`）。メモは、相手が好きに書けるからです。

| 出来事の項目 | 送るとき | 戻すとき |
|---|---|---|
| `content.parts` | `parts` | 戻す |
| `longRunningToolIds` | 中身ごとの印 | 印のある `functionCall` の id を集める |
| `errorCode`・`errorMessage`・`usageMetadata`・`actions.escalate` | メモに書く | 戻す |
| `author`・`branch`・`invocationId` | メモに書く | **メモは読まず、受け取った側が決める** |
| `actions.transferToAgent` | メモに書く | **戻さない** |
| `actions.stateDelta`・`id`・`timestamp` | 送らない | 新しく作る |

| ファイル | 中身 | 本物であたる所（`core/src/a2a/`） |
|---|---|---|
| `src/a2a/part_converter_utils.ts` | 中身を 1 つずつ、行き来させる | `part_converter_utils.ts` |
| `src/a2a/event_converter_utils.ts` | 出来事を、行き来させる | `event_converter_utils.ts` |
| `src/a2a/metadata_converter_utils.ts` | メモの名前と、メモを作る関数 | `metadata_converter_utils.ts` 114〜236 行 |
| `src/a2a/a2a_event.ts`・`event_processor_utils.ts`・`agent_executor.ts` | 見分ける関数・待っている中身を載せる所・変換を呼ぶ所 | 同じ名前のファイル |
| `examples/ep37.ts` | 実行例（`npm run ep37 -- parts`・`trip`・`wait`・`other`・`lost`） | — |
| `test/ep37_a2a_converters.test.ts` | 上の動きのテスト 56 個 | `core/test/a2a/` の同じ場合に合わせた |

本物との違い:

- 直し方の差し替え（`partConverter`）、動画の情報（`videoMetadata`）、引用・検索の根拠・`customMetadata`、話し終わった印（`turnComplete`）、仕事の履歴から答えを読む所はありません。
- 本物は、考えの途中でない文章を戻すと `thought: false` が付き、ファイルには空の `metadata` が付きます。mini-adk は、どちらも書きません。
- 形の合わない中身（`file` の無いファイルなど）は、受付が `-32602` で断ります。

気をつける所: 道具の引数と結果も、モデルの考えの途中も、頼んだ相手に届くようになりました（本物も同じです）。相手に見せたくないものは、道具の結果に入れないでください。
ファイルは `Part` として届きますが、読めるかどうかはモデルの口しだいです（`ClaudeCliLlm` は文章だけを渡すので、ファイルは読めません）。

### 第 38 回 呼ぶ側を作る（`ep38`）

遠くのエージェントを、どうやって、手元のサブエージェントと同じ形で使うのか。

`RemoteA2AAgent` は、`LlmAgent` と同じく `BaseAgent` を継ぎます。呼ぶ側が呼ぶのは、どちらも `runAsync`。違うのは `runAsyncImpl` の中身だけで、**モデルを呼ぶ代わりに、頼みを A2A で送り、返事を自分の名前の出来事に戻します**。

```ts
const shop = new RemoteA2AAgent({ name: 'shop', description: '椅子の在庫を答える', agentCard: 'http://127.0.0.1:8080' });
const desk = new LlmAgent({ name: 'desk', model, subAgents: [shop] }); // 手元のエージェントと同じ場所に置く
```

1 回の頼みが通る道（行は本物の `core/src/`）:

1. **呼ぶ**: `agents/llm_agent.ts` 2996 行の `nextAgent.runAsync` → `agents/base_agent.ts` 328 行 → 349 行の `runAsyncImpl` → `a2a/a2a_remote_agent.ts` 312 行。
2. **つなぐ**: 同 316 行 → `init`（278 行）。初めて動くときに 1 回だけ、名刺を取ってきて確かめ（`agent_card.ts` 149・207・369 行）、送る係を作る。
3. **選ぶ**: 人の返事なら、待っている仕事へ（`a2a_remote_agent_utils.ts` 40 行）。そうでなければ、相手がまだ見ていない出来事を全部（同 335 行）。
4. **送る**: `a2a_remote_agent.ts` 399〜411 行で発言にし、483 行の `client.sendMessage`。ここから先は、本物では `@a2a-js/sdk` の担当。
5. **戻す**: 491 行の `toAdkEvent` → 控えを付け（`a2a_remote_agent_run_processor.ts` 246 行）、500 行で `yield`。

| 何を送るか | 中身 | 付ける番号 |
|---|---|---|
| 初めての頼み | 会話の全部。ほかのエージェントの発言は `For context:` と `[名前] said: …` に直す | なし |
| 2 回目から | 相手が最後に答えた所より、後ろだけ | `contextId`（前の返事の控えから） |
| 待っていた、人の返事 | 返事の出来事だけ | `contextId` と `taskId` |

失敗しても投げず、`errorMessage` の入った出来事を流します。その回の頼みは、相手がまだ聞いていない話なので、次に動いたときに、もう一度送ります。

| ファイル | 中身 | 本物であたる所（`core/src/`） |
|---|---|---|
| `src/a2a/a2a_remote_agent.ts` | `RemoteA2AAgent` | `a2a/a2a_remote_agent.ts` 104〜526 行 |
| `src/a2a/a2a_remote_agent_utils.ts` | 何を送るかを選ぶ | `a2a/a2a_remote_agent_utils.ts` 40〜100・317〜454 行 |
| `src/a2a/a2a_remote_agent_run_processor.ts` | 返事の控えを付ける | `a2a/a2a_remote_agent_run_processor.ts` 246〜278 行 |
| `src/a2a/agent_card.ts` の終わり | 名刺を取ってきて、確かめる | `a2a/agent_card.ts` 149〜488 行 |
| `src/a2a/client/client.ts` | 封筒に入れて送り、返事を開ける | `@a2a-js/sdk` に任せている |
| `src/utils/fetch_utils.ts` | 時間切れの付いた `fetch` | `utils/fetch_utils.ts` 34〜56 行 |
| `examples/ep38.ts` | 実行例（`npm run ep38 -- swap`・`team`・`card`・`diff`・`wait`・`down`・`claude`） | — |
| `test/ep38_remote_a2a_agent.test.ts` | 上の動きのテスト 40 個 | `core/test/a2a/` の同じ場合に合わせた |

本物との違い:

- 返事は 1 回で受け取ります（`message/send` だけ）。少しずつ受け取る `sendMessageStream` と、細切れをまとめる `aggregatePartial` はありません。
- 認証がありません。だから、認証情報を送る中身から取り除く所（`withoutCredentialParts`）もありません。
- 名刺をファイルから読む道、宛先の決まりをゆるめる設定、取りに行く前に相手の住所を調べる所（`refuseLinkLocalHost`）はありません。
- `clientFactory`・`messageSendConfig`・`metadata`・中身の直し方の差し替え・追跡の情報はありません。

気をつける所: `agentCard` に URL だけを渡すと、初めて動くまで `description` は空です。親のモデルは、説明を読んで渡す相手を選ぶので、サブエージェントにするときは、説明を自分で書くか、名刺そのものを渡してください。
会話の中身（道具の引数と結果も）は、遠くの相手に届きます。

### 第 39 回 2 つのエージェントをつないで動かす（`ep39`）

別々のプロセスにいる 2 つのエージェントは、1 往復で、何をやりとりするのか。

**HTTP の 2 往復だけです。流れるのは、JSON の文字だけです。** エージェントも、道具も、会話（`Session`）も、相手のプロセスには渡りません。

| 回 | A が送る | B が返す |
|---|---|---|
| 1（初めてのときだけ） | `GET /.well-known/agent-card.json` | 名刺（`AgentCard`） |
| 2 | `POST /jsonrpc`。封筒の中の `message` に、質問 | 封筒の中の `result` に、終わった仕事（`Task`） |

1 往復の道（行は mini-adk のタグ `ep39`）:

1. **A を出る**: `src/a2a/a2a_remote_agent.ts` 144 行の `client.sendMessage` → `src/a2a/client/client.ts` 33 行。35 行の `fetch` が、文字にして送る。
2. **B に入る**: `src/a2a/agent_to_a2a.ts` 67 行の `createServer` → `src/a2a/server/` の 3 つ → `src/a2a/agent_executor.ts` 39 行の `execute`。
3. **質問になる**: 57 行の `runner.runAsync({ userId, sessionId, newMessage })`。ここから先は、ふつうの 1 回の実行。
4. **B を出る**: 出来事を、仕事に書き込み（`default_request_handler.ts` 63 行）、`http_handlers.ts` 33 行の `sendJson` が、文字にして返す。
5. **A の出来事になる**: `client.ts` 48 行で返り、`a2a_remote_agent.ts` 150 行の `toAdkEvent` が、出来事 1 つにする。

- **会話は、プロセスごとに 1 つずつあります。** 同じ話でも、A には 2 件（質問と、答え）、B には 4 件（質問・道具の呼び出し・結果・答え）です（実行例の `talk`）。つないでいるのは、`contextId` だけです。
- `InMemorySessionService` は、プロセスのメモリの中です。B を起こし直すと、`contextId` が同じでも、B は前の話を覚えていません。A は、B がもう見たはずの分を送らないので、話がつながらなくなります（`restart`）。続けたいなら、受ける側の会話を、プロセスの外にしまう必要があります。
- 名刺にも、頼みにも、返事にも、指示文（`instruction`）は出てきません。道具の引数と結果は、返事に載ります。

本物の例: `samples/` の A2A の例は `samples/a2a/agent.ts` の 1 つで、1 つのプロセスの中だけで動き、通信はしません（`createInMemoryA2AClient` が、`executor.execute` を直接呼ぶ）。
別のプロセスとつなぐ所は、テストにあります（`tests/integration/a2a/basic/a2a_agent_test.ts`）。`tests/cross_language/a2a/` では、Go で書いた相手ともつないでいます。

| ファイル | 中身 | 本物であたる所 |
|---|---|---|
| `examples/ep39.ts` | プロセス A。実行例（`npm run ep39 -- ask`・`trace`・`wire`・`talk`・`restart`・`team`・`claude`） | `tests/integration/a2a/basic/a2a_agent_test.ts` |
| `examples/ep39_shop.ts` | プロセス B。店員を 1 人、サーバーにして待つ | `adk api_server --a2a`（`dev/src/server/adk_api_server.ts`） |
| `examples/ep39_parts.ts` | プロセスを起こす `startShop`・流れた文字を控える `startTap`・しまうたびに書く `NotedSessionService` | `tests/integration/test_case_utils.ts` の `BaseTestServer` |
| `test/ep39_two_processes.test.ts` | 上の動きのテスト 24 個（本当に別のプロセスを起こす） | — |

本物との違い:

- 本物は、名刺に `streaming: true` と書くのが既定なので、ふつうは `message/stream` で送り、返事を少しずつ受け取ります。mini-adk は、`message/send` で、1 回にまとめて受け取ります。
- `wire` は、間に中継（同じマシンの中）を 1 つ置いて、通った文字を控えます。名刺には、中継のポートを書かせます。名刺を取った所と違う宛先は、A が断るためです。

### 第 40 回 ライブ（概要）（`ep40`）

エージェントと声で話すのは、ふつうの質問と何が違うのか。

**新しい部品は足していません（`src/` は `ep39` と同じ）。ライブは、作っていませんし、本物も動かしていません。** ここに書いてあるのは、本物のソース（v2.6.0・3e23741）を読んで分かることだけです。行の番号は、本物が `core/src`、mini-adk がこのタグの `src` のものです。

ふつうの質問は、1 つ送って、返事が終わるまで受け取ります。ライブは、**つないだまま、送りながら、同時に受け取ります**。

| | ふつうの質問（mini-adk にもある） | ライブ（本物だけ） |
|---|---|---|
| 入口 | `Runner.runAsync`（`runner/runner.ts` 391。mini-adk は 140） | `Runner.runLive`（1380） |
| 渡すもの | 質問 1 つ（`newMessage`） | あとから足せる列（`LiveRequestQueue`） |
| モデルの口 | `generateContentAsync`（依頼 1 つ → 返事） | `connect`（`models/base_llm.ts` 79）→ 接続（`BaseLlmConnection`） |
| 動く係 | 1 つ。送ってから、受け取る | 2 つ。送る係 `runSendLoop` と、受け取る係 `runReceiveLoop` が同時に動く |
| 終わり方 | 返事が終わったら | 列を閉じる・接続が切れる |
| 声や映像のかたまり | — | 流すが、`Session` には残さない（`runner/runner.ts` 1214・1599） |

呼ぶ順（本物）:

1. `runner/runner.ts` の `runLive` 1380 → 1466 `runLiveWithPlugins` 1473 → 1504 `runLive`
2. `agents/base_agent.ts` の `runLive` 409 → 430 `runLiveImpl`
3. `agents/llm_agent.ts` の `runLiveImpl` 1769 → 1772 `runLiveFlow` 1802
4. つなぐ: 1880 `llm.connect` → `models/google_llm.ts` 445 → 486 `live.connect` → 501 `GeminiLlmConnection`
5. 送る係: 1947（`await` しない）→ `runSendLoop` 2082 → 2099 `liveRequestQueue.get` → 2127 `dispatchLiveRequest` 2149 → 2174 `connection.sendRealtime`
6. 受け取る係: 1967 → `runReceiveLoop` 2201 → 2215 `connection.receive` → 2256 `postprocessLive` 2340 → 出来事を流す

設定の `StreamingMode.BIDI` は、ライブの入口ではありません。本物の `createRunConfig` は、`BIDI` を断ります（`agents/run_config.ts` 336）。mini-adk も同じです（`src/agents/run_config.ts` 40）。

本物の、今の版でできないこと（どれもソースに書いてあります）:

- `ParallelAgent`・`LangGraphAgent`・`RemoteA2AAgent` の `runLiveImpl` は、投げるだけです。
- `runLive` は、`Workflow` をじかに渡すと投げます（`runner/runner.ts` 1393）。
- モデルの前後のコールバックと、モデルを呼ぶ回数の上限は、`callLlmAsync`（`agents/llm_agent.ts` 3125・3149・3220）の中にあり、`runLive` の道（`runLiveFlow`）には出てきません。道具の前後のコールバックは、渡しています（2457）。
- 流しっぱなしの道具（`agents/active_streaming_tool.ts`）に、届いた声を分ける列（`stream`）は、型と、配る行（2121）と、受け取る行（`tools/function_tool.ts` 352）があります。`core/src` の中で、この列を作って渡す行はありません。本物の文書（`docs/guides/runners/index.md` の Limitations）にも、`runLive` は用意しない、と書いてあります。

作らない理由:

- つなぐ相手が、Gemini のライブの API です（`core/src` で `live.connect` を呼ぶのは、`models/google_llm.ts` 486 の 1 か所）。API キーなどの用意が要り、手元では動かして確かめられません。
- 偽の接続を作れば、列と 2 つの係の形だけは真似できます（本物の `samples/flows/agent.ts` も、偽の接続で動く例です）。でも、相手が話し終わったか・割り込んだかを決めるのも、声を文字に直すのも、向こう側の仕事です。そこを確かめられないものを、「ライブを作った」とは言えません。

もし作るなら、足す所:

| 足すもの | mini-adk で、足す所 | 本物 |
|---|---|---|
| 送るものをためる列 `LiveRequestQueue` | 新しいファイル | `agents/live_request_queue.ts` 111 |
| 入口 `runLive` | `src/runner/runner.ts`（`runAsync` 140 のとなり） | `runner/runner.ts` 1380 |
| `runLive`・`runLiveImpl` | `src/agents/base_agent.ts` と、すべてのエージェント | `agents/base_agent.ts` 409・491 |
| モデルの口 `connect` と、接続 `BaseLlmConnection` | `src/models/base_llm.ts`（`generateContentAsync` 26 のとなり） | `models/base_llm.ts` 79・`models/base_llm_connection.ts` 14 |
| 送る係と、受け取る係 | `src/agents/llm_agent.ts` | `agents/llm_agent.ts` 2082・2201 |

### 第 41 回 続編のまとめ（`ep41`）

部品を全部つなぐと、1 回の質問は、どこを通るのか。

**新しい部品は足していません（`src/` は `ep39` と同じ）。** 第 21〜39 回で作ったものを、`examples/ep41.ts` で 1 つの `Runner` につなぎました。
行の番号は、本物が v2.6.0（3e23741）の `core/src`、mini-adk がこのタグの `src` のものです。

```text
質問 → [在庫の係・予算の係] → 合流 → 課長に聞く（止まる）
課長の返事 → 札で分かれる → 支払いの係が経理に申請（止まる）／ 断られたら、見送る
経理の返事 → 注文（1 回目は失敗し、やり直す） → 部署の数だけ知らせる
```

| 部品 | この実行の中で、していること | 本物で、効く所 |
|---|---|---|
| `GlobalInstructionPlugin`・`LoggingPlugin`・自作のプラグイン | どの係がモデルを呼ぶときにも、割り込む | `agents/llm_agent.ts` 3251 → `plugins/plugin_manager.ts` の `runBeforeModelCallback` 532 |
| `ReflectAndRetryToolPlugin` | 予算の道具が投げた失敗を、やり直しの手紙にして、モデルに返す | `agents/functions.ts` 662 → `plugins/reflect_retry_tool_plugin.ts` の `onToolErrorCallback` 327 |
| `Workflow`・`JoinNode`・`ParallelWorker`・`RetryConfig` | 順番・合流・札の分かれ道・やり直し | `runner/runner.ts` の `runRoot` 1167 → `workflow/run_node_as_invocation.ts` 51 → `workflow/workflow.ts` の `runLoop` 336 |
| `RequestInput`・`LongRunningFunctionTool` | 人の返事を待って止まる。返事は、次の `runAsync` で渡す | 続き: `workflow/workflow.ts` 245 `reconstructNodeRuns`（出来事から、終わったノードの控えを組み立て直す） |
| `AgentTool`・`RemoteA2AAgent`・`toA2a` | 在庫の係の道具が、別のプロセスの店に聞く | `tools/agent_tool.ts` 329 → `agents/base_agent.ts` 349 → `a2a/a2a_remote_agent.ts` 312・483 → 向こうの `a2a/agent_executor.ts` 113・199 → 向こうの `Runner.runAsync` |

1 つの流れに入れられなかったもの:

- **`SequentialAgent` の続き。** `Runner` に渡す根は 1 つなので、ワークフローの根とは分けて、`npm run ep41 -- agents` で動かします。続きの覚え方も違います。
- **`ResumabilityConfig` が効くのは、エージェントの側です。** ワークフローは、これが無くても（`npm run ep41 -- all off`）続きから動きます。出来事から組み立て直すからです。`SequentialAgent` は、これが無いと（`npm run ep41 -- agents off`）、返事を待たずに 2 人目まで進み、返事が来ても 2 人目は動きません。
- **ライブ**は、作っていません（第 40 回）。

プラグインが効くのは、渡した `Runner` の中だけです。`AgentTool` は、子の `Runner` にも同じプラグインを渡します（本物は `tools/agent_tool.ts` 298〜299）。別のプロセスの店は、自分の `Runner` で動くので、こちらのプラグインは届きません。

大きさ（`find … -name '*.ts'` のファイルの数と、`wc -l` の行数。どちらも、テストは `src` の外にあるので、入っていない）:

| | 本物 `core/src`（v2.6.0） | mini-adk `src`（`ep19`） | mini-adk `src`（`ep41`） |
|---|---|---|---|
| ファイル | 402 個 | 44 個 | 101 個 |
| 行（空行とコメントを含む） | 114,984 行 | 5,042 行 | 13,091 行 |
| 行（空行と、コメントだけの行を除く） | 80,430 行 | 3,370 行 | 9,400 行 |

ファイルの名前と置き場所が本物と同じものは、101 個のうち 87 個。その 87 個は、本物では 33,672 行、mini-adk では 11,402 行です。

まだ作っていないもの（どれも本物にあります。mini-adk にはありません）:

| 作っていないもの | 何をするか | 本物で、呼ぶ所 → 入る所 |
|---|---|---|
| 道具の束と MCP | 別に動く MCP サーバーの道具を、エージェントの道具にする | `agents/llm_agent.ts` の `convertToolUnionToTools` → `tools/base_toolset.ts` の `getToolsWithPrefix` → `tools/mcp/mcp_toolset.ts` の `getTools`。動かすのは `tools/mcp/mcp_tool.ts` の `runAsyncImpl` |
| Artifacts | ファイルを、名前と版の番号でしまう | `agents/context.ts` の `saveArtifact` → `artifacts/in_memory_artifact_service.ts` の `saveArtifact` |
| Memory | 別の会話で話したことを、探す | `tools/load_memory_tool.ts` → `agents/context.ts` の `searchMemory` → `memory/in_memory_memory_service.ts` の `searchMemory` |
| Skills | 手順書の一覧だけを先に見せ、要るときに中身を読ませる | `tools/skill/skill_toolset.ts` → `tools/skill/load_skill_tool.ts` の `runAsync` |
| Planner | 答える前に計画を書かせる指示を足し、返事から計画の部分を分ける | `agents/llm_agent.ts` の `requestProcessors` → `agents/processors/nl_planning_processor.ts` → `planners/plan_re_act_planner.ts` |
| ほか | 認証と確認（`auth/`・`tools/tool_confirmation.ts`）、履歴の圧縮（`apps/compaction.ts`・`context/`）、コードの実行（`code_executors/`）、実行の記録（`telemetry/`）、ライブ（`Runner.runLive`） | |

本物との違いで、気をつけること: 本物の `LlmAgent` は、ノードの設定 `rerunOnResume` を省くと `true` です（`agents/llm_agent.ts` 1147）。mini-adk の `LlmAgent` は、省くと `false` です。実行例では、どちらでも読み間違えないように、`rerunOnResume: false` と書いています。

| ファイル | 中身 |
|---|---|
| `examples/ep41.ts` | 実行例（`npm run ep41 -- all`・`no`・`agents`・`claude`。`all` と `agents` は、後ろに `off` を付けると `ResumabilityConfig` を外す） |
| `test/ep41_whole.test.ts` | 上の動きのテスト 12 個（`claude` は呼ばない。実行例を、本当に 2 つのプロセスで動かして確かめる） |

## 使い方

Node.js 24 で確かめています。

```console
$ npm install
$ npm test          # vitest
$ npm run typecheck # tsc --noEmit
$ npm run ep02      # 第 2 回の実行例（node examples/ep02.ts）
$ npm run ep03      # 第 3 回の実行例（claude コマンドを 1 回呼ぶ。ログイン済みの claude が要る）
$ npm run ep04      # 第 4 回の実行例（node examples/ep04.ts。モデルは呼ばない）
$ npm run ep05      # 第 5 回の実行例（claude コマンドを 1 回呼ぶ。ログイン済みの claude が要る）
$ npm run ep06 -- ok      # 第 6 回の実行例（ok・model・timeout・abort は claude を 1 回起動する。missing・broken は呼ばない）
$ npm run ep07 -- claude  # 第 7 回の実行例（エージェントのループ。claude を 2 回くらい起動する。scripted・limit は呼ばない）
$ npm run ep08 -- scripted  # 第 8 回の実行例（出来事の項目。skip・merge・break も claude を呼ばない。claude は 2 回くらい起動する）
$ npm run ep09 -- copy      # 第 9 回の実行例（getSession の写しと appendEvent。scripted も claude を呼ばない。claude・forget は 2 回起動する）
$ npm run ep10 -- order     # 第 10 回の実行例（Runner。break・missing・ephemeral も claude を呼ばない。claude は 2 回起動する）
$ npm run ep11 -- ways      # 第 11 回の実行例（State と指示文の {key}。prefix・template・output も claude を呼ばない。claude は 3 回くらい起動する）
$ npm run ep12 -- boxes     # 第 12 回の実行例（2 段の箱。reuse・stop・copy も claude を呼ばない。claude は 2 回くらい起動する）
$ npm run ep13 -- order     # 第 13 回の実行例（コールバック。before・rewrite・list・throw・history も claude を呼ばない。claude は 2 回くらい起動する）
$ npm run ep14 -- transfer  # 第 14 回の実行例（サブエージェントと transfer_to_agent。tree・request・next も claude を呼ばない。claude は 4 回くらい起動する）
$ npm run ep15 -- loop      # 第 15 回の実行例（順に・同時に・繰り返し。seq・parallel・time・max も claude を呼ばない。claude は 4〜8 回起動する）
$ npm run ep16 -- call      # 第 16 回の実行例（エージェントを道具にする。declare・state も claude を呼ばない。claude は 3 回くらい起動する）
$ npm run ep17 -- scripted  # 第 17 回の実行例（ストリーミング。mode・tool も claude を呼ばない。raw・claude は 2 回ずつ起動する）
$ npm run adk -- run examples/ep18_scripted_agent.ts  # 第 18 回（コマンドから会話する。claude を呼ばない。npm run ep18 は claude のエージェントで、1 行聞くたびに 1〜2 回起動する）
$ npm run ep19 -- trace     # 第 19 回の実行例（1 回の質問が通る道。all も claude を呼ばない。claude は 1〜2 回起動する）
$ npm run ep21 -- one       # 第 21 回の実行例（コールバックとプラグインの違い。both・shape・hand も claude を呼ばない）
$ npm run ep22 -- order closed record  # 第 22 回の実行例（PluginManager。skip・trace・fail・same も claude を呼ばない。claude は 2 回くらい起動する）
$ npm run ep23 -- log       # 第 23 回の実行例（LoggingPlugin。plain・naive・classify off・classify on・crash も claude を呼ばない。claude は 2〜3 回起動する）
$ npm run ep24 -- retry     # 第 24 回の実行例（ReflectAndRetryToolPlugin。claude のほかの場合は claude を呼ばない。claude on は 2〜4 回起動する）
$ npm run ep25 -- global    # 第 25 回の実行例（GlobalInstructionPlugin。plain・func・missing・log first・log last も claude を呼ばない。claude は 2 回起動する）
$ npm run ep26 -- long      # 第 26 回の実行例（長く走る道具。declare・plain・silent・mixed・screen も claude を呼ばない。claude は 3〜4 回起動する）
$ npm run ep27 -- team on   # 第 27 回の実行例（途中で止める。silent・pending・team・session・finish・after も claude を呼ばない。claude は 1〜2 回起動する）
$ npm run ep28 -- team      # 第 28 回の実行例（続きから動かす。reply・model・text・team off・session・fresh・two・twice・wrong も claude を呼ばない。claude yes・claude no は 3〜4 回起動する）
$ npm run ep29 -- graph     # 第 29 回の実行例（ワークフローの形。delegate・next・paths・check・loop も claude を呼ばない。delegate claude は 2〜4 回起動する）
$ npm run ep30 -- done      # 第 30 回の実行例（ノードを 1 つ動かす。wait・throw・report・recover・slow・value・order・child も、どれも claude を呼ばない）
$ npm run ep31 -- chain     # 第 31 回の実行例（関数とエージェントをノードにする。graph・returns・state・session・history・team・child・schema も claude を呼ばない。claude は 1 回起動する）
$ npm run ep32 -- join      # 第 32 回の実行例（枝分かれと合流。naive・route 25000・route 40000・skip・branch・worker・pool・agents・fail も、どれも claude を呼ばない）
$ npm run ep33 -- yes       # 第 33 回の実行例（人の確認を挟む。返事は台本。stop・no・session・rerun・two・shape・wrong も、どれも claude を呼ばない）
$ npm run ep34 -- resume    # 第 34 回の実行例（止まった所から戻す。返事も失敗も台本。table・two・loop・quiet・retry・filter・giveup・event・both も、どれも claude を呼ばない）
$ npm run ep35 -- card      # 第 35 回の実行例（A2A の名刺を作る。通信はしない。read・secret・nodesc・team・flow・entry・wrong も、どれも claude を呼ばない）
$ npm run ep36 -- once      # 第 36 回の実行例（頼みを HTTP で受けるサーバー。127.0.0.1 だけで待ち、終わったら止める。card・trace・talk・broken・closed も claude を呼ばない。claude は 3〜4 回起動する）
$ npm run ep37 -- parts     # 第 37 回の実行例（ADK と A2A の形を行き来させる。trip・wait は 127.0.0.1 のサーバーを通す。other・lost も、どれも claude を呼ばない）
$ npm run ep38 -- swap      # 第 38 回の実行例（遠くのエージェントを呼ぶ。サーバーは 127.0.0.1。team・card・diff・wait・down も claude を呼ばない。claude は 3 回くらい起動する）
$ npm run ep39 -- wire      # 第 39 回の実行例（2 つのプロセスの 1 往復。B は 127.0.0.1 で待ち、終わったら止める。ask・trace・talk・restart・team も claude を呼ばない。claude は 3 回くらい起動する）
$ npm run ep41 -- all       # 第 41 回の実行例（続編の部品を全部つなぐ。店は 127.0.0.1 の別のプロセスで、終わったら止める。no・agents・agents off・all off も claude を呼ばない。claude は 8 回くらい起動する）
```

## 作り

- TypeScript（ESM、`"type": "module"`）。ビルドはせず、型の確認は `tsc --noEmit`、実行は vitest。
- スキーマは [zod](https://zod.dev/)（v4）。第 4 回から、道具の引数の形に使う。
- 実行例は、Node.js が TypeScript の型を外してそのまま動かす（`node examples/ep02.ts`）。そのため import は `./base_llm.ts` のように `.ts` まで書く
  （tsconfig.json の `allowImportingTsExtensions`）。
- `src/index.ts` … 入口。回が進むごとに、ここから部品を出す。
- `src/models/` … モデルの口（`BaseLlm`）と、渡すもの・返るもの。偽物のモデル（`ScriptedLlm`）と、`claude` コマンドを呼ぶモデル（`ClaudeCliLlm`）。
- `src/tools/` … 道具の土台（`BaseTool`）と、関数を道具にする `FunctionTool`。繰り返しを止める `exit_loop`（第 15 回から）。エージェントを道具にする `AgentTool`（第 16 回から）。答えがすぐには出ない仕事の `LongRunningFunctionTool`（第 26 回から）。
- `src/agents/` … エージェント（`LlmAgent`）と、道具を動かす `handleFunctionCallsAsync`（第 7 回から）。エージェントの土台 `BaseAgent` と、移す係（第 14 回から）。子を順に・同時に・繰り返し回す `SequentialAgent`・`ParallelAgent`・`LoopAgent`（第 15 回から）。
- `src/events/` … 出来事（`Event`）と、それを読む関数（第 7 回から）。出来事に付く「したこと」（`EventActions`。第 8 回から）。
- `src/sessions/` … 会話の入れ物（`Session`）と、それをしまう係（`InMemorySessionService`。第 9 回から）。状態を読み書きする `State`（第 11 回から）。
- `src/utils/` … 小さな道具の関数（枝を比べる `isSegmentPrefix`。第 15 回から。細切れを束ねる `StreamingResponseAggregator`。第 17 回から。エージェントのファイルを読む `AgentFile` と、ファイルの読み書き。第 18 回から。記録を書く先 `logger`。第 23 回から。出来事の通り道 `AsyncQueue`。第 30 回から）。
- `src/runner/` … 全部をつなぐ係（`Runner`・`InMemoryRunner`。第 10 回から）。`src/errors/` … エラーのクラス（第 10 回から）。
- `src/plugins/` … プラグインの形（`BasePlugin`。第 21 回から）と、登録したプラグインを順に呼ぶ `PluginManager`（第 22 回から）。ログを取る `LoggingPlugin`（第 23 回から）。失敗した道具をやり直させる `ReflectAndRetryToolPlugin`（第 24 回から）。全部のエージェントに同じ指示を足す `GlobalInstructionPlugin`（第 25 回から）。
- `src/workflow/` … ワークフロー。ノードの土台 `BaseNode` と、辺の表 `Graph`（第 29 回から）。ノードを 1 つ動かす `executeChildNode` と、渡す箱 `NodeContext`（第 30 回から）。関数のノード `FunctionNode` と、エージェントをノードとして動かす `runLlmAgentAsNode`（第 31 回から）。グラフを回す `Workflow` と、合流の `JoinNode`、列の数だけ動かす `ParallelWorker`（第 32 回から）。人への頼み `RequestInput` と、`Workflow` を 1 回の実行として動かす `runNodeAsInvocation`（第 33 回から）。終わったノードの控えを組み立て直す `reconstructNodeRuns` と、やり直しの決まり `RetryConfig`（第 34 回から）。
- `src/a2a/` … 別々に動くエージェント同士が話す約束 A2A。名刺の形 `AgentCard` と、それを作る `AgentCardBuilder`（第 35 回から）。頼みを受けるサーバーにする `toA2a` と、`Runner` に渡す `A2AAgentExecutor`（第 36 回から）。ADK の出来事・中身と、A2A の発言・中身を行き来させる `toA2APart`・`toGenAIPart`・`toA2AMessage`・`toAdkEvent`（第 37 回から）。遠くのエージェントをサブエージェントと同じ形で呼ぶ `RemoteA2AAgent` と、`src/a2a/client/`（送る係。第 38 回から）。`src/a2a/server/` は、本物がライブラリに任せている受付。
- `src/apps/` … 実行の設定。答えを待つ間は止まり、返事で続きから動く `ResumabilityConfig`（第 27 回・第 28 回）。
- `src/cli_entrypoint.ts` と `src/cli/` … 端末から動かす `run` コマンド（第 18 回から）。
- `tsconfig.json` の `"types": ["node"]` … 第 3 回から `node:child_process` を使うため（第 6 回から `spawn`）。
- `examples/` … 回ごとの実行例。
- `test/` … 回ごとのテスト。

## ライセンス

Apache-2.0。手本の google/adk-js（Copyright Google LLC、Apache-2.0）を読んで、同じ名前・同じ考え方で書き直したものです。
本物のコードをそのまま写した所があれば、そのファイルの先頭に出どころを書きます。
