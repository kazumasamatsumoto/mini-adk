// 第 6 回の実行例: 呼ぶ側。ClaudeCliLlm に 1 回だけ質問し、うまくいったとき・失敗したとき・時間切れ・中止を見る。
// 実行: npm run ep06 -- <場合>（ok・model・missing・broken・timeout・abort のどれか 1 つ）
//   ok      … claude を 1 回呼ぶ。返事と使用量（usageMetadata）を出す
//   model   … claude を、存在しないモデルの名前で 1 回呼ぶ（claude は終了コード 1 と、失敗の JSON を書く）
//   missing … 存在しないコマンドを起動しようとする（claude は呼ばない）
//   broken  … 壊れた JSON を書く偽物のコマンド（examples/broken_claude.mjs）を起動する（claude は呼ばない）
//   timeout … claude を 1 回起動し、1000 ミリ秒で時間切れにする
//   abort   … claude を 1 回起動し、500 ミリ秒後に AbortController で止める
import { ClaudeCliLlm, execCommand } from '../src/index.ts';
import type { ClaudeUsage, LlmRequest, RunCommand } from '../src/index.ts';

const kase = process.argv[2] ?? 'ok';

// ok のときだけ、子プロセスを起動する関数を包んで、claude が書いた usage（使用量）の 4 項目を出す
const showUsage: RunCommand = async (command, args, options) => {
  const stdout = await execCommand(command, args, options);
  const usage = JSON.parse(stdout).usage as ClaudeUsage;
  const { input_tokens, cache_creation_input_tokens, cache_read_input_tokens, output_tokens } = usage;
  console.log('usage:', JSON.stringify({ input_tokens, cache_creation_input_tokens, cache_read_input_tokens, output_tokens }));
  return stdout;
};

const llm = new ClaudeCliLlm({
  model: kase === 'model' ? 'no-such-model' : 'haiku',
  command: kase === 'missing' ? 'claude-no-such-command' : kase === 'broken' ? './examples/broken_claude.mjs' : 'claude',
  timeoutMs: kase === 'timeout' ? 1000 : 120_000,
  runCommand: kase === 'ok' ? showUsage : execCommand,
});
const llmRequest: LlmRequest = {
  contents: [{ role: 'user', parts: [{ text: '日本でいちばん高い山は？' }] }],
  config: { systemInstruction: '一文で、短く答えてください。' },
};

// 呼ぶ側が止めるための AbortController（本物では、Runner の runAsync に渡す abortSignal）
const controller = new AbortController();
if (kase === 'abort') setTimeout(() => controller.abort(), 500);

const started = Date.now();
try {
  for await (const llmResponse of llm.generateContentAsync(llmRequest, false, controller.signal)) {
    console.log('content:', JSON.stringify(llmResponse.content));
    console.log('errorCode:', llmResponse.errorCode, '/ errorMessage:', llmResponse.errorMessage);
    console.log('usageMetadata:', JSON.stringify(llmResponse.usageMetadata));
  }
} catch (error) {
  const { name, message } = error as Error;
  console.log(`投げられた: ${name}: ${message}`);
}
console.log(`かかった時間: ${Date.now() - started} ミリ秒`);
