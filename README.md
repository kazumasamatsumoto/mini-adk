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
`LlmRequest` の `toolsDict`（第 4 回で作る）・`liveConnectConfig`・キャッシュの設定、
`LlmResponse` の `partial`・`turnComplete`・`usageMetadata`・`finishReason` など。

確かめたこと: `async *` の関数は、呼んだだけでは中身が動かず、`for await` が 1 つ目を取りに来て初めて動き出します
（`npm run ep02` の 1 行目が「受け取った依頼は 0 件」になる）。

## 使い方

Node.js 24 で確かめています。

```console
$ npm install
$ npm test          # vitest
$ npm run typecheck # tsc --noEmit
$ npm run ep02      # 第 2 回の実行例（node examples/ep02.ts）
```

## 作り

- TypeScript（ESM、`"type": "module"`）。ビルドはせず、型の確認は `tsc --noEmit`、実行は vitest。
- スキーマは [zod](https://zod.dev/)。
- 実行例は、Node.js が TypeScript の型を外してそのまま動かす（`node examples/ep02.ts`）。そのため import は `./base_llm.ts` のように `.ts` まで書く
  （tsconfig.json の `allowImportingTsExtensions`）。
- `src/index.ts` … 入口。回が進むごとに、ここから部品を出す。
- `src/models/` … モデルの口（`BaseLlm`）と、渡すもの・返るもの。
- `examples/` … 回ごとの実行例。
- `test/` … 回ごとのテスト。

## ライセンス

Apache-2.0。手本の google/adk-js（Copyright Google LLC、Apache-2.0）を読んで、同じ名前・同じ考え方で書き直したものです。
本物のコードをそのまま写した所があれば、そのファイルの先頭に出どころを書きます。
