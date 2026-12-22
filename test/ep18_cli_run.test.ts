import { spawn } from 'node:child_process';
import { mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { InMemorySessionService, LlmAgent, ScriptedLlm, isBaseAgent } from '../src/index.ts';
import { AgentFile } from '../src/utils/agent_loader.ts';
import { getAbsolutePath, loadFileData, saveToFile } from '../src/utils/file_utils.ts';
import type { Session } from '../src/index.ts';

// 第 18 回「コマンドラインから動かす（adk run にあたるもの）」。
// 本物は adk-js/dev/src/cli_entrypoint.ts → cli/cli.ts の createProgram（1107〜1172 行の run）→ cli/cli_run.ts の runAgent（551〜731 行）、
// utils/agent_loader.ts の AgentFile.load（219〜431 行）、utils/file_utils.ts の getAbsolutePath・loadFileData・saveToFile。
// 確かめる中身は、本物のテスト（dev/test/cli/cli_run_test.ts・dev/test/utils/agent_loader_test.ts）の同じ場合に合わせた。
// 本物のテストは readline と Runner を偽物に差し替える。ここでは node で本当にコマンドを起動し、標準入力に文字を流し込んで確かめる。
// モデルは、台本どおりに答える偽物（ScriptedLlm）。claude は呼ばない。

const ROOT = path.resolve(import.meta.dirname, '..');
const ENTRY = path.join(ROOT, 'src/cli_entrypoint.ts');
const FIX = path.join(ROOT, 'test/fixtures/ep18');

interface Result {
  code: number | null;
  stdout: string;
  stderr: string;
}

/** コマンドを起動し、標準入力に input を流し込んで閉じる */
function adk(args: string[], input = '', cwd = ROOT): Promise<Result> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [ENTRY, ...args], { cwd });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => (stdout += d));
    child.stderr.on('data', (d) => (stderr += d));
    child.on('error', reject);
    child.on('close', (code) => resolve({ code, stdout, stderr }));
    child.stdin.on('error', () => {});
    child.stdin.end(input);
  });
}

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'mini-adk-ep18-'));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe('isBaseAgent', () => {
  test('エージェントなら true。同じ形をしただけのものや、ほかの値は false', () => {
    const agent = new LlmAgent({ name: 'a', model: new ScriptedLlm({ responses: [] }) });
    expect(isBaseAgent(agent)).toBe(true);
    expect(isBaseAgent({ name: 'a', subAgents: [] })).toBe(false);
    expect(isBaseAgent(null)).toBe(false);
    expect(isBaseAgent(undefined)).toBe(false);
    expect(isBaseAgent('a')).toBe(false);
  });
});

describe('AgentFile.load', () => {
  const nameOf = async (file: string) => (await new AgentFile(path.join(FIX, file)).load()).name;

  test('rootAgent という名前で出したものを、ほかのエージェントより先に選ぶ', async () => {
    expect(await nameOf('root_agent.ts')).toBe('poet');
  });

  test('rootAgent が無ければ、default で出したもの', async () => {
    expect(await nameOf('default_agent.ts')).toBe('by_default');
  });

  test('どちらも無ければ、出したものの中から探し、2 つ以上なら警告して 1 つ目を使う', async () => {
    const result = await adk(['run', path.join(FIX, 'named_agents.ts')], 'exit\n');
    expect(result.stdout).toContain('Running agent first_agent');
    expect(result.stderr).toContain('Multiple agents found');
    expect(result.stderr).toContain('first_agent');
    expect(result.code).toBe(0);
  });

  test('エージェントを出していないファイルは投げる（名前が rootAgent でも、目印が無ければ違う）', async () => {
    await expect(new AgentFile(path.join(FIX, 'no_agent.ts')).load()).rejects.toThrow(/No BaseAgent instance found/);
  });

  test('ファイルが無ければ、その場所を書いて投げる', async () => {
    const missing = path.join(dir, 'missing.ts');
    await expect(new AgentFile(missing).load()).rejects.toThrow(`Agent file ${missing} does not exist`);
  });

  test('2 回目の load は、同じエージェントを返す', async () => {
    const file = new AgentFile(path.join(FIX, 'root_agent.ts'));
    expect(await file.load()).toBe(await file.load());
  });
});

describe('file_utils', () => {
  test('getAbsolutePath は、今いる場所から数える。絶対パスはそのまま', () => {
    expect(getAbsolutePath('agent.ts')).toBe(path.join(process.cwd(), 'agent.ts'));
    expect(getAbsolutePath('/x/agent.ts')).toBe('/x/agent.ts');
  });

  test('saveToFile で書いたものを loadFileData で読める', async () => {
    const file = path.join(dir, 'a.json');
    await saveToFile(file, { a: 1 });
    expect(await loadFileData(file)).toEqual({ a: 1 });
  });

  test('読めない・JSON でないファイルは、場所を書いて投げる', async () => {
    const file = path.join(dir, 'broken.json');
    await writeFile(file, '{');
    await expect(loadFileData(file)).rejects.toThrow(`Failed to read or parse file ${file}`);
  });
});

describe('対話（run <agent>）', () => {
  const poet = path.join(FIX, 'root_agent.ts');

  test('質問を 1 行ずつ読み、答えを [名前]: 文章 で書く。exit で終わる', async () => {
    const result = await adk(['run', poet], 'やあ\nexit\n');
    expect(result.stdout.split('\n')).toEqual([
      'Running agent poet, type exit to exit.',
      '[user]: やあ',
      '[poet]: こんにちは。',
      '[user]: exit',
      '',
    ]);
    expect(result.stderr).toBe('');
    expect(result.code).toBe(0);
  });

  test('相対の場所は、今いる場所から数える', async () => {
    const result = await adk(['run', 'root_agent.ts'], 'exit\n', FIX);
    expect(result.stdout).toContain('Running agent poet');
    expect(result.code).toBe(0);
  });

  test('道具の呼び出しと結果は書かず、文章のある出来事だけを書く（Part の文章はつなぐ）', async () => {
    const result = await adk(['run', poet], 'やあ\n月見を覚えて\nexit\n');
    expect(result.stdout.split('\n').filter((l) => l.startsWith('[poet]'))).toEqual(['[poet]: こんにちは。', '[poet]: 覚えました。']);
    expect(result.stdout).not.toContain('save_kigo');
  });

  test('空の行と空白だけの行は飛ばす', async () => {
    const result = await adk(['run', poet], '\n   \nやあ\nexit\n');
    expect(result.stdout.split('\n').filter((l) => l.startsWith('[poet]'))).toEqual(['[poet]: こんにちは。']);
    expect(result.code).toBe(0);
  });

  test('前後に空白のある exit でも終わる。Exit や quit は質問になる', async () => {
    const padded = await adk(['run', poet], '  exit  \nやあ\n');
    expect(padded.stdout).not.toContain('[poet]');
    const upper = await adk(['run', poet], 'Exit\nexit\n');
    expect(upper.stdout).toContain('[poet]: こんにちは。');
  });

  test('exit が無くても、入力が終わったら終わる', async () => {
    const result = await adk(['run', poet], 'やあ\n');
    expect(result.stdout).toContain('[poet]: こんにちは。');
    expect(result.code).toBe(0);
  });

  test('モデルの失敗の出来事は stderr に書き、終了コードを 1 にする。会話は続く', async () => {
    const result = await adk(['run', poet], '1\n2\n3\n4\nexit\n');
    // 3 と 4 は、どちらも台本が尽きたあと
    expect(result.stderr.split('\n').filter((l) => l.startsWith('[poet] error: '))).toHaveLength(2);
    expect(result.stderr).toContain('台本が尽きた');
    expect(result.stdout).toContain('[user]: exit');
    expect(result.code).toBe(1);
  });

  test('runAsync が投げても、その質問だけ失敗にして、次の質問を待つ', async () => {
    const result = await adk(['run', path.join(FIX, 'needs_topic.ts')], '1\n2\nexit\n');
    expect(result.stderr.match(/\[ADK CLI\] Turn failed: Context variable not found/g)).toHaveLength(2);
    expect(result.stdout).toContain('[user]: exit');
    expect(result.code).toBe(0);
  });
});

describe('--replay（質問をファイルで渡す）', () => {
  const write = async (value: unknown) => {
    const file = path.join(dir, 'replay.json');
    await writeFile(file, JSON.stringify(value));
    return file;
  };

  test('state を入れたセッションを作り、queries を順に聞いて終わる', async () => {
    const file = await write({ state: { topic: '秋' }, queries: ['教えて'] });
    const result = await adk(['run', path.join(FIX, 'needs_topic.ts'), '--replay', file]);
    expect(result.stdout.split('\n')).toEqual(['[user]: 教えて', '[needs_topic]: 題に答えました。', '']);
    expect(result.code).toBe(0);
  });

  test('形の違うファイルは、エラーにして終了コードを 1 にする', async () => {
    for (const bad of [{ queries: ['a'] }, { state: {}, queries: 'a' }, { state: {}, queries: [1] }, []]) {
      const result = await adk(['run', path.join(FIX, 'root_agent.ts'), '--replay', await write(bad)]);
      expect(result.stderr).toContain('Invalid replay file');
      expect(result.code).toBe(1);
    }
  });
});

describe('--save_session と --resume（会話を残して、続ける）', () => {
  let agent: string;
  beforeEach(async () => {
    // セッションはエージェントのファイルの隣に書かれるので、写しを一時フォルダに置く（zod を引けるように node_modules もつなぐ）
    await symlink(path.join(ROOT, 'node_modules'), path.join(dir, 'node_modules'));
    agent = path.join(dir, 'poet.ts');
    const source = await readFile(path.join(FIX, 'root_agent.ts'), 'utf8');
    await writeFile(agent, source.replace('../../../src/index.ts', path.join(ROOT, 'src/index.ts')));
  });

  test('終わるときに、エージェントのファイルの隣に <id>.session.json を書く', async () => {
    const result = await adk(['run', agent, '--save_session', '--session_id', 's1'], 'やあ\n月見を覚えて\nexit\n');
    expect(result.stdout).toContain(`Session saved to ${path.join(dir, 's1.session.json')}`);
    const saved = (await loadFileData<Session>(path.join(dir, 's1.session.json')))!;
    expect(saved.appName).toBe('poet');
    expect(saved.userId).toBe('test_user');
    expect(saved.state).toEqual({ kigo: '月見' });
    expect(saved.events.map((e) => e.author)).toEqual(['user', 'poet', 'user', 'poet', 'poet', 'poet']);
    expect(result.code).toBe(0);
  });

  test('--session_id が無ければ、終わるときに聞く', async () => {
    const result = await adk(['run', agent, '--save_session'], 'やあ\nexit\nasked\n');
    expect(result.stdout).toContain('Session ID to save: asked');
    expect(await readdir(dir)).toContain('asked.session.json');
  });

  test('フォルダの外を指す id は断る', async () => {
    const result = await adk(['run', agent, '--save_session', '--session_id', '../evil'], 'exit\n');
    expect(result.stderr).toContain('sessionId');
    expect(result.stdout).not.toContain('Running agent');
    expect(result.code).toBe(1);
  });

  test('--resume は、残した会話を書き直してから、続きを聞く。state も出来事も引き継ぐ', async () => {
    await adk(['run', agent, '--save_session', '--session_id', 's1'], 'やあ\n月見を覚えて\nexit\n');
    // 台本は起動し直すと先頭に戻る。続きの依頼に前の会話が入ることは、次の保存の出来事の数で確かめる
    const result = await adk(
      ['run', agent, '--resume', path.join(dir, 's1.session.json'), '--save_session', '--session_id', 's2'],
      '続き\nexit\n',
    );
    expect(result.stdout.split('\n').slice(0, 6)).toEqual([
      '[user]: やあ',
      '[poet]: こんにちは。',
      '[user]: 月見を覚えて',
      '[poet]: 覚えました。',
      '[user]: 続き',
      '[poet]: こんにちは。',
    ]);
    const saved = (await loadFileData<Session>(path.join(dir, 's2.session.json')))!;
    expect(saved.state).toEqual({ kigo: '月見' });
    expect(saved.events).toHaveLength(8);
    expect(result.code).toBe(0);
  });
});

describe('入口（createProgram）', () => {
  test('ファイルが無ければ、stderr に書いて終了コードを 1 にする', async () => {
    const result = await adk(['run', path.join(dir, 'missing.ts')]);
    expect(result.stderr).toContain('does not exist');
    expect(result.stdout).toBe('');
    expect(result.code).toBe(1);
  });

  test('エージェントの場所が無い・知らないコマンド・知らない引数は、使い方を書いて 1 で終わる', async () => {
    for (const args of [['run'], ['web'], [], ['run', 'a.ts', '--port', '80']]) {
      const result = await adk(args);
      expect(result.stderr).toContain('Usage: adk run <agent>');
      expect(result.code).toBe(1);
    }
  });

  test('sessionService を渡せる（プログラムから runAgent を呼ぶとき）', async () => {
    const { runAgent } = await import('../src/cli/cli_run.ts');
    const file = path.join(dir, 'replay.json');
    await writeFile(file, JSON.stringify({ state: {}, queries: ['やあ'] }));
    const sessionService = new InMemorySessionService();
    let sessionId = '';
    const create = sessionService.createSession.bind(sessionService);
    sessionService.createSession = async (request) => {
      const session = await create(request);
      sessionId = session.id;
      return session;
    };
    await runAgent({ agentPath: path.join(FIX, 'root_agent.ts'), inputFile: file, sessionService });
    const session = await sessionService.getSession({ appName: 'poet', userId: 'test_user', sessionId });
    expect(session?.events.map((e) => e.author)).toEqual(['user', 'poet']);
  });
});
