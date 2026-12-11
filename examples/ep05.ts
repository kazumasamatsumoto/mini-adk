// 第 5 回の実行例: 呼ぶ側。道具を 1 つ依頼に足し、手元の claude コマンド（ClaudeCliLlm）に 1 回だけ渡して、返事を受け取る。
// 道具は動かさない（関数呼び出しが返ってくるのを見るだけ。動かすのはエージェントのループで、第 7 回）。
// 実行: npm run ep05（公式の claude コマンドが入っていて、ログイン済みであること。モデルを 1 回呼ぶ）
import { z } from 'zod';
import { ClaudeCliLlm, FunctionTool } from '../src/index.ts';
import type { LlmRequest, RunCommand } from '../src/index.ts';
import { execCommand } from '../src/models/claude_cli_llm.ts';

// 道具: 都市の名前を受け取って、天気を返す関数（第 4 回と同じ）
const tool = new FunctionTool({
  name: 'get_weather',
  description: '都市の今の天気を返す。',
  parameters: z.object({ city: z.string().describe('都市の名前。例: 東京') }),
  execute: ({ city }) => ({ city, weather: '晴れ' }),
});

// 依頼を作り、道具の宣言を足す
const llmRequest: LlmRequest = { contents: [{ role: 'user', parts: [{ text: '東京の天気は？' }] }] };
await tool.processLlmRequest({ llmRequest });

// claude の標準出力（JSON）の structured_output を見るために、子プロセスを起動する関数を包む
const runCommand: RunCommand = async (command, args) => {
  const stdout = await execCommand(command, args);
  console.log('structured_output:', JSON.stringify(JSON.parse(stdout).structured_output));
  return stdout;
};

const llm = new ClaudeCliLlm({ model: 'haiku', runCommand });

for await (const llmResponse of llm.generateContentAsync(llmRequest)) {
  console.log('content:', JSON.stringify(llmResponse.content, null, 2));
}
