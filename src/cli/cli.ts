// 第 18 回: コマンドの表。run の引数を読んで、runAgent に渡す。
// 本物では adk-js/dev/src/cli/cli.ts の createProgram（893 行〜。run は 1107〜1172 行）。
//
// 本物との違い: 本物は commander で引数を読み、web・api_server・create・eval・deploy なども持つ。
// mini-adk は node:util の parseArgs で、run だけ。引数の名前は本物と同じ（--save_session・--session_id・--replay・--resume）。
import { parseArgs } from 'node:util';
import { runAgent } from './cli_run.ts';

const USAGE = `Usage: adk run <agent> [options]

  <agent>                エージェントのファイル（.js か .ts）
  --replay <file>        質問をファイルで渡す（{ "state": {…}, "queries": ["…"] }）
  --save_session         終わるときに、会話をファイルに残す
  --session_id <id>      残すファイルの名前（<id>.session.json）。無ければ、終わるときに聞く
  --resume <file>        残した会話を書き直してから、続きを聞く`;

export function createProgram() {
  return {
    async parseAsync(argv: string[]): Promise<void> {
      // argv の 1 つ目は node、2 つ目はこのファイル。打った文字は 3 つ目から
      const [command, ...args] = argv.slice(2);
      if (command !== 'run') {
        failWithUsage(command ? `unknown command '${command}'` : 'missing command');
        return;
      }

      let parsed: ReturnType<typeof parseRunArgs>;
      try {
        parsed = parseRunArgs(args);
      } catch (error) {
        failWithUsage((error as Error).message);
        return;
      }

      const [agentPath] = parsed.positionals;
      if (!agentPath) {
        failWithUsage("missing required argument 'agent'");
        return;
      }

      const options = parsed.values;
      await runAgent({
        agentPath,
        inputFile: options['replay'],
        savedSessionFile: options['resume'],
        saveSession: options['save_session'],
        sessionId: options['session_id'],
      });
    },
  };
}

function parseRunArgs(args: string[]) {
  return parseArgs({
    args,
    allowPositionals: true,
    options: {
      replay: { type: 'string' },
      resume: { type: 'string' },
      save_session: { type: 'boolean', default: false },
      session_id: { type: 'string' },
    },
  });
}

function failWithUsage(message: string): void {
  console.error(`error: ${message}\n\n${USAGE}`);
  process.exitCode = 1;
}
