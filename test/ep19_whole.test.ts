import { spawn } from 'node:child_process';
import path from 'node:path';
import { beforeAll, describe, expect, test } from 'vitest';

// 第 19 回「まとめ」。src には何も足していない。
// ここまでの部品をつないだ実行例 examples/ep19.ts を node で本当に起動し、1 回の質問が通る順と、全部の部品が動くことを確かめる。
// モデルは、台本どおりに答える偽物（ScriptedLlm）。claude は呼ばない。

const ROOT = path.resolve(import.meta.dirname, '..');

function run(mode: string): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(ROOT, 'examples/ep19.ts'), mode], { cwd: ROOT });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => (stdout += d));
    child.stderr.on('data', (d) => (stderr += d));
    child.on('error', reject);
    child.on('close', (code) => resolve({ code, stdout, stderr }));
  });
}

describe('trace: 1 回の質問が通る道', () => {
  let out: string;
  let steps: string[];
  beforeAll(async () => {
    const result = await run('trace');
    expect(result.stderr).toBe('');
    expect(result.code).toBe(0);
    out = result.stdout;
    // 「 1. getSession …」のような番号つきの行から、入った関数の名前だけを取り出す
    steps = [...out.matchAll(/^\s*\d+\. ([\w.]+)/gm)].map((m) => m[1]!);
  });

  test('取り出す → 質問をしまう → エージェント → モデル → しまう → 道具 → しまう → モデル → しまう、の順に入る', () => {
    expect(steps).toEqual([
      'sessionService.getSession',
      'sessionService.appendEvent',
      'agent.runAsync',
      'model.generateContentAsync',
      'sessionService.appendEvent',
      'tool.runAsync',
      'sessionService.appendEvent',
      'model.generateContentAsync',
      'sessionService.appendEvent',
    ]);
  });

  test('呼ぶ側が受け取るのは 3 個。どれも、しまった後に届く', () => {
    const lines = out.split('\n');
    const received = lines.flatMap((line, i) => (line.includes('受け取った') ? [i] : []));
    expect(received).toHaveLength(3);
    for (const i of received) {
      expect(lines[i - 1]).toContain('sessionService.appendEvent');
    }
  });

  test('2 回目のモデルには、質問・関数呼び出し・関数の結果の 3 つが届く。セッションに残るのは 4 個', () => {
    expect(out).toContain('model.generateContentAsync（1 回目・contents 1 個）');
    expect(out).toContain('model.generateContentAsync（2 回目・contents 3 個）');
    expect(out).toContain('しまってある出来事: 4 個（user → poet → poet → poet）');
  });
});

describe('all: 作った部品を全部つないで 1 回動かす', () => {
  let out: string;
  beforeAll(async () => {
    const result = await run('all');
    expect(result.stderr).toBe('');
    expect(result.code).toBe(0);
    out = result.stdout;
  });

  test('4 種類のエージェント・道具・コールバック・State・細切れが、全部動く', () => {
    const passed = out.match(/^動いた部品: (.*)$/m)![1]!.split('・');
    for (const name of [
      'InMemoryRunner',
      'InMemorySessionService',
      'LlmAgent',
      'SequentialAgent',
      'ParallelAgent',
      'LoopAgent',
      'FunctionTool',
      'AgentTool',
      'transfer_to_agent',
      'ExitLoopTool',
      'beforeModelCallback',
      'afterToolCallback',
      'State',
      'partial',
    ]) {
      expect(passed).toContain(name);
    }
  });

  test('細切れは流れるが、セッションには残らない。state には、道具と outputKey が書いた値が残る', () => {
    expect(out).toMatch(/流れた出来事: \d+ 個（うち細切れ 2 個）/);
    const flowed = Number(out.match(/流れた出来事: (\d+) 個/)![1]);
    const stored = Number(out.match(/しまってある出来事: (\d+) 個/)![1]);
    // しまってあるのは、流れたものから細切れ 2 個を引いて、質問 1 個を足した数
    expect(stored).toBe(flowed - 2 + 1);
    expect(out).toContain('state: {"kigo":"月見","haiku":"月見する縁側に猫まるくなる"}');
  });
});
