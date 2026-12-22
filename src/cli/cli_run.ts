// 第 18 回: run の中身。エージェントのファイルを読み、セッションを 1 つ作り、1 行読むたびに Runner を回して、答えを書く。
// 本物では adk-js/dev/src/cli/cli_run.ts:
//   runAgent（551〜731 行）→ AgentFile.load（utils/agent_loader.ts 219〜431 行）でエージェントを取り出す
//   → sessionService.createSession（678〜681 行）→ runInteractively（441〜528 行）の while で
//     getUserInput（214〜224 行）→ runner.runAsync（500〜511 行）→ printEvent（126〜158 行）。
//   質問をファイルで渡す runFromInputFile（367〜427 行）、会話を残す・続ける所（633〜676・699〜721 行）。
//
// 本物との違い:
// - ファイル（artifact）・記憶（memory）・認証（credential）の係、.env の読み込み、App、ファイルを直したら読み直す --reload_agents、
//   人の答えを待つ出来事の見せ方（renderUserInputRequest）は作っていない。
// - 行の待ち方。readline の 1 行ずつの流れ（asyncIterator）から取るので、先に届いた行は順番を待ち、
//   入力が終わったら exit と同じに扱う（本物は rl.question で 1 行ずつ聞く）。
import * as path from 'node:path';
import * as readline from 'node:readline';
import type { BaseAgent } from '../agents/base_agent.ts';
import type { Event } from '../events/event.ts';
import { Runner } from '../runner/runner.ts';
import type { BaseSessionService } from '../sessions/base_session_service.ts';
import { InMemorySessionService } from '../sessions/in_memory_session_service.ts';
import { publicState } from '../sessions/internal_state.ts';
import type { Session } from '../sessions/session.ts';
import { AgentFile } from '../utils/agent_loader.ts';
import { getAbsolutePath, loadFileData, saveToFile } from '../utils/file_utils.ts';

/** 出来事 1 つを書く。文章は stdout に、モデルの失敗は stderr に。道具の呼び出しと結果は、文章が無いので何も書かない */
function printEvent(event: Event): void {
  const author = event.author ?? 'agent';

  const text = (event.content?.parts ?? []).map((part) => part.text || '').join('');
  if (text) {
    console.log(`[${author}]: ${text}`);
  }

  // モデルの失敗は、content の無い出来事で届く。文章だけを見ていると、黙って成功したように見える
  if (event.errorCode || event.errorMessage) {
    const detail = [event.errorCode, event.errorMessage].filter(Boolean).join(': ');
    console.error(`[${author}] error: ${detail}`);
    process.exitCode = 1;
  }
}

/** --replay のファイルの中身 */
interface InputFile {
  /** セッションの初めの状態 */
  state: Record<string, unknown>;
  /** 順に聞く質問 */
  queries: string[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

async function loadInputFile(filePath: string): Promise<InputFile> {
  const absolutePath = getAbsolutePath(filePath);
  const contents = await loadFileData<unknown>(absolutePath);

  if (
    !isRecord(contents) ||
    !isRecord(contents.state) ||
    !Array.isArray(contents.queries) ||
    !contents.queries.every((query) => typeof query === 'string')
  ) {
    throw new Error(
      `Invalid replay file ${absolutePath}: expected an object with an object "state" and an array of string "queries".`,
    );
  }

  return { state: contents.state, queries: contents.queries };
}

/** 標準入力を読む係。最初に聞くときに 1 つだけ作り、最後に閉じる */
let sharedReadline: { rl: readline.Interface; lines: AsyncIterator<string> } | undefined;

function getReadline() {
  if (!sharedReadline) {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    sharedReadline = { rl, lines: rl[Symbol.asyncIterator]() };
  }
  return sharedReadline;
}

/** 閉じないと、標準入力を待ったままになり、プロセスが終わらない */
function closeUserInput(): void {
  sharedReadline?.rl.close();
  sharedReadline = undefined;
}

/** 1 行聞く。入力が終わっていたら undefined */
async function getUserInput(prompt: string): Promise<string | undefined> {
  const { rl, lines } = getReadline();
  if (process.stdin.isTTY) {
    rl.setPrompt(prompt);
    rl.prompt();
  } else {
    process.stdout.write(prompt);
  }

  const next = await lines.next();
  if (next.done) {
    console.log();
    return undefined;
  }

  // 端末なら、打った文字がもう見えている。ファイルやパイプから来た行は見えないので、書いておく
  if (!process.stdin.isTTY) {
    console.log(next.value);
  }
  return next.value;
}

interface RunOptions {
  rootAgent: BaseAgent;
  session: Session;
  sessionService: BaseSessionService;
}

function createCliRunner({ rootAgent, session, sessionService }: RunOptions): Runner {
  return new Runner({ appName: session.appName, agent: rootAgent, sessionService });
}

/** 質問を 1 つ聞き、流れてきた出来事を順に書く */
async function runTurn(runner: Runner, session: Session, query: string): Promise<void> {
  for await (const event of runner.runAsync({
    userId: session.userId,
    sessionId: session.id,
    newMessage: { role: 'user', parts: [{ text: query }] },
  })) {
    printEvent(event);
  }
}

/** ファイルの質問を、前から順に聞く */
async function runFromInputFile(options: RunOptions, queries: string[]): Promise<void> {
  const runner = createCliRunner(options);
  for (const query of queries) {
    console.log(`[user]: ${query}`);
    await runTurn(runner, options.session, query);
  }
}

/** 対話。exit と打つか、入力が終わるまで、同じセッションで聞き続ける */
async function runInteractively(options: RunOptions): Promise<void> {
  const runner = createCliRunner(options);

  while (true) {
    const query = await getUserInput('[user]: ');
    if (query === undefined) {
      break;
    }

    const trimmed = query.trim();
    if (!trimmed) {
      continue;
    }
    if (trimmed === 'exit') {
      break;
    }

    try {
      await runTurn(runner, options.session, query);
    } catch (error) {
      // 投げられても、この質問だけの失敗にして、次の質問を待つ
      console.error(`[ADK CLI] Turn failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
}

/** runAgent に渡すもの（本物の RunAgentOptions、533〜550 行のうち、この回で使うもの） */
export interface RunAgentOptions {
  /** エージェントのファイル */
  agentPath: string;
  /** --replay: 質問のファイル */
  inputFile?: string;
  /** --resume: 残した会話のファイル */
  savedSessionFile?: string;
  saveSession?: boolean;
  sessionId?: string;
  /** しまう係。無ければメモリの中 */
  sessionService?: BaseSessionService;
}

export async function runAgent(options: RunAgentOptions): Promise<void> {
  const userId = 'test_user';
  const sessionService = options.sessionService ?? new InMemorySessionService();

  try {
    if (options.saveSession && options.sessionId !== undefined) {
      validatePathSegment(options.sessionId, 'sessionId');
    }
    const inputFile = options.inputFile ? await loadInputFile(options.inputFile) : undefined;

    // 1. ファイルから、エージェントを取り出す
    const agentFile = new AgentFile(getAbsolutePath(options.agentPath));
    const rootAgent = await agentFile.load();
    const appName = rootAgent.name;

    // 2. セッションを 1 つ作り、3. そのセッションで聞く
    let session: Session;
    if (inputFile) {
      session = await sessionService.createSession({ appName, userId, state: inputFile.state });
      await runFromInputFile({ rootAgent, session, sessionService }, inputFile.queries);
    } else if (options.savedSessionFile) {
      const saved = await loadFileData<Session>(getAbsolutePath(options.savedSessionFile));
      session = await sessionService.createSession({ appName, userId, state: publicState(saved.state) });
      for (const event of saved.events ?? []) {
        await sessionService.appendEvent({ session, event });
        printEvent(event);
      }
      await runInteractively({ rootAgent, session, sessionService });
    } else {
      session = await sessionService.createSession({ appName, userId });
      console.log(`Running agent ${rootAgent.name}, type exit to exit.`);
      await runInteractively({ rootAgent, session, sessionService });
    }

    // 4. 頼まれていれば、会話をファイルに残す
    if (options.saveSession) {
      const sessionId = options.sessionId ?? (await getUserInput('Session ID to save: ')) ?? '';
      validatePathSegment(sessionId, 'sessionId');
      const sessionPath = path.join(path.dirname(options.agentPath), `${sessionId}.session.json`);
      const stored = await sessionService.getSession({ appName, userId, sessionId: session.id });
      await saveToFile(getAbsolutePath(sessionPath), stored && { ...stored, state: publicState(stored.state) });
      console.log('Session saved to', sessionPath);
    }
  } catch (e) {
    console.error(e);
    process.exitCode = 1;
  } finally {
    closeUserInput();
  }
}

/** ファイルの名前に使ってよいか。フォルダの外を指せないようにする（本物は core/src/utils/resource_name_validation.ts 283〜305 行） */
function validatePathSegment(value: string, fieldName: string): void {
  if (!value) {
    throw new Error(`${fieldName} must not be empty.`);
  }
  if (/[/\\\0]/.test(value) || value === '.' || value === '..') {
    throw new Error(`${fieldName} '${value}' must be a single file name.`);
  }
}
