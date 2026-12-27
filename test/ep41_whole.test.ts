import { spawn } from 'node:child_process';
import path from 'node:path';
import { beforeAll, describe, expect, test } from 'vitest';

// 第 41 回「続編のまとめ」。src には何も足していない。
// 続編（第 21〜39 回）の部品をつないだ実行例 examples/ep41.ts を node で本当に起動し、全部の部品が、1 つの実行の中で動くことを確かめる。
// 遠くの店は、もう 1 つのプロセス（examples/ep39_shop.ts）。モデルは、台本どおりに答える偽物（ScriptedLlm）。claude は呼ばない。

const ROOT = path.resolve(import.meta.dirname, '..');

async function run(...args: string[]): Promise<{ out: string; lines: string[] }> {
  const child = spawn(process.execPath, [path.join(ROOT, 'examples/ep41.ts'), ...args], { cwd: ROOT });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (d) => (stdout += d));
  child.stderr.on('data', (d) => (stderr += d));
  const code = await new Promise((resolve, reject) => {
    child.on('error', reject);
    child.on('close', resolve);
  });
  expect(stderr).toBe('');
  expect(code).toBe(0);
  return { out: stdout, lines: stdout.split('\n') };
}

/** 「A  [stock] …」の行から、そのノード（か係）の分だけを、書かれた順に取り出す */
const of = (lines: string[], name: string) =>
  lines.filter((line) => line.startsWith(`A  [${name}] `)).map((line) => line.slice(`A  [${name}] `.length));
/** 「▶」の行で、番ごとに分ける */
const turnsOf = (lines: string[]) => {
  const starts = lines.flatMap((line, i) => (line.startsWith('▶') ? [i] : []));
  return starts.map((start, i) => lines.slice(start, starts[i + 1]));
};

describe('all: 質問 1 つと、人の返事 2 つで、最後まで動く', () => {
  let out: string;
  let turns: string[][];
  beforeAll(async () => {
    const result = await run('all');
    out = result.out;
    turns = turnsOf(result.lines);
  });

  test('3 回の runAsync に分かれる。1 回目と 2 回目は、頼みを残して止まり、3 回目で終わる', () => {
    expect(turns).toHaveLength(3);
    expect(turns[0]!.at(-1)).toBe('■ 止まった。待っている頼み: adk_request_input');
    expect(turns[1]!.at(-1)).toBe('■ 止まった。待っている頼み: request_payment');
    expect(turns[2]!.filter((line) => line.startsWith('■'))).toEqual(['■ 終わった。出力 ["総務部に知らせた","経理部に知らせた"]']);
  });

  test('道具の失敗は、手紙になってモデルに届き、モデルが引数を直して呼び直す', () => {
    expect(of(turns[0]!, 'budget')).toEqual([
      '係が動く',
      'モデルを呼ぶ',
      '道具 check_budget {"section":"総務"}',
      '道具の失敗が、やり直しの手紙になった（1 回目）',
      'モデルを呼ぶ',
      '道具 check_budget {"section":"総務部"}',
      '結果 {"yen":50000}',
      'モデルを呼ぶ',
    ]);
  });

  test('在庫の係は、道具の形で、別のプロセスの店に聞く。答えは、道具の結果として戻る', () => {
    expect(of(turns[0]!, 'stock')).toEqual([
      '係が動く',
      'モデルを呼ぶ',
      '道具 far_shop {"request":"椅子はありますか?"}',
      '結果 {"result":"椅子は 3 脚あります。"}',
      'モデルを呼ぶ',
    ]);
    const first = turns[0]!;
    const at = (text: string) => first.findIndex((line) => line.includes(text));
    expect(at('A  [far_shop] 係が動く')).toBeGreaterThan(at('道具 far_shop'));
    expect(at('B  POST /jsonrpc が届く')).toBeGreaterThan(at('A  [far_shop] 係が動く'));
    expect(at('結果 {"result":"椅子は 3 脚あります。"}')).toBeGreaterThan(at('B  しまう  shop: 椅子は 3 脚あります。'));
  });

  test('課長に聞くのは、2 つの係がそろってから。聞く文に、両方の答えが入っている', () => {
    const first = turns[0]!;
    expect(first.findLastIndex((line) => /\[(stock|budget)\]/.test(line))).toBeLessThan(first.findIndex((line) => line.includes('[ask]')));
    expect(of(first, 'ask')).toEqual(['課長に聞く。在庫「椅子は 3 脚あります。」・予算「50000 円あります。」']);
  });

  test('続きの番では、終わったノードは動かない。店にも、もう聞かない', () => {
    for (const turn of turns.slice(1)) {
      for (const name of ['stock', 'budget', 'far_shop', 'ask']) {
        expect(of(turn, name)).toEqual([]);
      }
      expect(turn.filter((line) => line.startsWith('B  '))).toEqual([]);
    }
    expect(of(turns[2]!, 'decide')).toEqual([]);
    expect(of(turns[2]!, 'pay')).toEqual([]);
  });

  test('経理の返事は、もう一度モデルを呼ばずに、次のノードの入力になる', () => {
    expect(of(turns[1]!, 'pay')).toEqual(['係が動く', 'モデルを呼ぶ', '道具 request_payment {"item":"椅子","count":2}', '結果 {"status":"受付","ticket":"K-1"}']);
    expect(of(turns[2]!, 'order')).toEqual(['1 回目 … 窓口が混んでいて失敗', '2 回目 … 注文した（経理の返事 "支払ってよい"）']);
  });

  test('注文のあと、部署の数だけ、並べて知らせる', () => {
    expect(of(turns[2]!, 'notify').toSorted()).toEqual(['総務部に知らせる', '経理部に知らせる'].toSorted());
  });

  test('部品ごとの証拠を、動いた記録から数える', () => {
    const facts = Object.fromEntries([...out.matchAll(/^・(.+?) … (.+)$/gm)].map((m) => [m[1]!, m[2]!]));
    expect(facts).toEqual({
      '実行': 'runAsync 3 回・実行の id 1 種類',
      'GlobalInstructionPlugin': 'A のモデルを呼んだ 6 回のうち、6 回に「佐藤」の指示が入っていた',
      'ReflectAndRetryToolPlugin': 'やり直しの手紙 1 通',
      'LoggingPlugin': expect.stringMatching(/^見出し \d+ 個・行 \d+ 本$/),
      'Workflow': '番ごとに動いたノード stock・budget・join・ask ／ decide・pay ／ order・notify',
      'RetryConfig': '注文の挑戦 2 回',
      'LongRunningFunctionTool': '経理への申請 1 件',
      'A2A': '店（プロセス B）に届いた頼み 1 件・名刺 1 回。店の中にしまった出来事 4 件',
      'Session': expect.stringMatching(/^A にしまった出来事 \d+ 件$/),
    });
  });
});

describe('no: 課長が断る', () => {
  test('どの札にも合わないので、DEFAULT_ROUTE の先へ進む。支払いも注文もしない', async () => {
    const { out, lines } = await run('no');
    const turns = turnsOf(lines);
    expect(turns).toHaveLength(2);
    expect(turns[1]).toContain('■ 終わった。出力 "見送った"');
    expect(of(lines, 'pay')).toEqual([]);
    expect(of(lines, 'order')).toEqual([]);
    expect(out).toContain('経理への申請 0 件');
  });
});

describe('agents: ワークフローの代わりに、SequentialAgent を根にする', () => {
  test('控えた係から続く。2 人目は、遠くの店。サブエージェントと同じ場所に置いてある', async () => {
    const { out, lines } = await run('agents');
    const turns = turnsOf(lines);
    expect(turns).toHaveLength(2);
    expect(turns[0]!.at(-1)).toBe('■ 止まった。待っている頼み: request_payment');
    expect(of(turns[0]!, 'far_shop')).toEqual([]);
    expect(of(turns[1]!, 'applicant')).toEqual(['係が動く', 'モデルを呼ぶ']);
    expect(of(turns[1]!, 'far_shop')).toEqual(['係が動く']);
    expect(turns[1]!.some((line) => line.startsWith('B  POST /jsonrpc'))).toBe(true);
    expect(out).toContain('runAsync 2 回・実行の id 1 種類');
    expect(out).toContain('isResumable: true。控えた番: {"currentSubAgent":"applicant"} → {"currentSubAgent":"far_shop"}');
  });

  test('off: 続きの控えが無いと、経理の返事を待たずに、遠くの店まで進んでしまう', async () => {
    const { out, lines } = await run('agents', 'off');
    const turns = turnsOf(lines);
    expect(turns).toHaveLength(2);
    expect(of(turns[0]!, 'far_shop')).toEqual(['係が動く']);
    expect(turns[0]!.some((line) => line.startsWith('B  POST /jsonrpc'))).toBe(true);
    expect(of(turns[1]!, 'far_shop')).toEqual([]);
    expect(out).toContain('isResumable: false。控えた番: なし');
  });
});

describe('all off: ワークフローは、続きの控えが無くても、出来事から続きを組み立てる', () => {
  test('終わったノードは動かず、最後まで進む', async () => {
    const turns = turnsOf((await run('all', 'off')).lines);
    expect(turns).toHaveLength(3);
    for (const turn of turns.slice(1)) {
      expect([...of(turn, 'stock'), ...of(turn, 'budget'), ...of(turn, 'ask')]).toEqual([]);
    }
    expect(turns[2]).toContain('■ 終わった。出力 ["総務部に知らせた","経理部に知らせた"]');
  });
});
