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
| `ep02` | 第 2 回 モデルの口 | これから |

続きの予定は、動画のリポジトリ（adk-challenge）の EPISODES.md にあります。

## 使い方

Node.js 24 で確かめています。

```console
$ npm install
$ npm test          # vitest
$ npm run typecheck # tsc --noEmit
```

## 作り

- TypeScript（ESM、`"type": "module"`）。ビルドはせず、型の確認は `tsc --noEmit`、実行は vitest。
- スキーマは [zod](https://zod.dev/)。
- `src/index.ts` … 入口。回が進むごとに、ここから部品を出す。
- `test/` … 回ごとのテスト。

## ライセンス

Apache-2.0。手本の google/adk-js（Copyright Google LLC、Apache-2.0）を読んで、同じ名前・同じ考え方で書き直したものです。
本物のコードをそのまま写した所があれば、そのファイルの先頭に出どころを書きます。
