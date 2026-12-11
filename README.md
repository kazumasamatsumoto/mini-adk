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

続きの予定は、動画のリポジトリ（adk-challenge）の EPISODES.md にあります。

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
```

## 作り

- TypeScript（ESM、`"type": "module"`）。ビルドはせず、型の確認は `tsc --noEmit`、実行は vitest。
- スキーマは [zod](https://zod.dev/)（v4）。第 4 回から、道具の引数の形に使う。
- 実行例は、Node.js が TypeScript の型を外してそのまま動かす（`node examples/ep02.ts`）。そのため import は `./base_llm.ts` のように `.ts` まで書く
  （tsconfig.json の `allowImportingTsExtensions`）。
- `src/index.ts` … 入口。回が進むごとに、ここから部品を出す。
- `src/models/` … モデルの口（`BaseLlm`）と、渡すもの・返るもの。偽物のモデル（`ScriptedLlm`）と、`claude` コマンドを呼ぶモデル（`ClaudeCliLlm`）。
- `src/tools/` … 道具の土台（`BaseTool`）と、関数を道具にする `FunctionTool`。
- `tsconfig.json` の `"types": ["node"]` … 第 3 回から `node:child_process` を使うため。
- `examples/` … 回ごとの実行例。
- `test/` … 回ごとのテスト。

## ライセンス

Apache-2.0。手本の google/adk-js（Copyright Google LLC、Apache-2.0）を読んで、同じ名前・同じ考え方で書き直したものです。
本物のコードをそのまま写した所があれば、そのファイルの先頭に出どころを書きます。
