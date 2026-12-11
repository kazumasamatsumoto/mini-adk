import { describe, expect, test } from 'vitest';
import { z } from 'zod';
import {
  ClaudeCliLlm,
  FunctionTool,
  buildClaudeArgs,
  buildFunctionCallSchema,
  buildFunctionSystemInstruction,
  collectFunctionDeclarations,
  toJsonSchema,
  toLlmResponse,
} from '../src/index.ts';
import type { ClaudeResult, Content, FunctionDeclaration, LlmRequest, LlmResponse, RunCommand } from '../src/index.ts';

// 第 5 回「claude コマンドをモデルにする ②」。
// 呼ぶ側（このテスト）が、関数の宣言の入った LlmRequest を generateContentAsync に渡すと、
// 呼ばれる側（ClaudeCliLlm）が、宣言を「指示文」と「返事のスキーマ」に直して claude に渡し、
// 返ってきた structured_output の functionCalls を、関数呼び出し（functionCall の Part）に戻して yield で返すことを確かめる。
// テストでは claude を呼ばない。子プロセスを起動する所（runCommand）を、決まった JSON を返す偽物に差し替える。

const user = (text: string): Content => ({ role: 'user', parts: [{ text }] });

async function collect(generator: AsyncGenerator<LlmResponse, void>): Promise<LlmResponse[]> {
  const out: LlmResponse[] = [];
  for await (const llmResponse of generator) {
    out.push(llmResponse);
  }
  return out;
}

type Call = { command: string; args: readonly string[] };

function fakeRunCommand(stdout: string): { runCommand: RunCommand; calls: Call[] } {
  const calls: Call[] = [];
  const runCommand: RunCommand = async (command, args) => {
    calls.push({ command, args });
    return stdout;
  };
  return { runCommand, calls };
}

/** claude -p --output-format json がうまくいったときの出力（使う項目だけ） */
const success = (structured: Record<string, unknown>): string =>
  JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: JSON.stringify(structured), structured_output: structured });

/** 引数の値を、名前で取り出す */
const argOf = (args: readonly string[], name: string): string | undefined => args[args.indexOf(name) + 1];

const WEATHER: FunctionDeclaration = {
  name: 'get_weather',
  description: '都市の今の天気を返す。',
  parameters: {
    type: 'OBJECT',
    properties: { city: { type: 'STRING', description: '都市の名前。例: 東京' } },
    required: ['city'],
  },
};

const TIME: FunctionDeclaration = {
  name: 'get_time',
  description: '都市の今の時刻を返す。',
  parameters: { type: 'OBJECT', properties: { city: { type: 'STRING' } }, required: ['city'] },
};

/** 天気の道具を processLlmRequest で足した依頼を作る（第 4 回と同じ道） */
async function weatherRequest(): Promise<LlmRequest> {
  const tool = new FunctionTool({
    name: 'get_weather',
    description: '都市の今の天気を返す。',
    parameters: z.object({ city: z.string().describe('都市の名前。例: 東京') }),
    execute: ({ city }) => ({ city, weather: '晴れ' }),
  });
  const llmRequest: LlmRequest = { contents: [user('東京の天気は？')] };
  await tool.processLlmRequest({ llmRequest });
  return llmRequest;
}

describe('collectFunctionDeclarations', () => {
  test('config.tools が無ければ、空の配列', () => {
    expect(collectFunctionDeclarations(undefined)).toEqual([]);
    expect(collectFunctionDeclarations([])).toEqual([]);
  });

  test('いくつかの Tool に分かれていても、宣言を全部、順に集める', () => {
    expect(collectFunctionDeclarations([{ functionDeclarations: [WEATHER] }, {}, { functionDeclarations: [TIME] }])).toEqual([
      WEATHER,
      TIME,
    ]);
  });
});

describe('buildFunctionSystemInstruction', () => {
  test('宣言が無ければ、空の文字列', () => {
    expect(buildFunctionSystemInstruction([])).toBe('');
  });

  test('宣言を JSON にして並べ、呼び方の決まりを書く', () => {
    expect(buildFunctionSystemInstruction([WEATHER, TIME])).toBe(
      '次の関数を使えます:\n' +
        `[${JSON.stringify(WEATHER)},\n${JSON.stringify(TIME)}\n]\n` +
        '関数を呼ぶときは、functionCalls に name と args を入れ、text は空の文字列にしてください。\n' +
        '関数を呼ばないときは、functionCalls を空の配列にし、text に答えを書いてください。\n',
    );
  });
});

describe('toJsonSchema', () => {
  test('type を小文字に直す（OBJECT → object、STRING → string）。入れ子の properties と items も直す', () => {
    expect(
      toJsonSchema({
        type: 'OBJECT',
        description: '引数',
        properties: {
          city: { type: 'STRING', description: '都市' },
          days: { type: 'ARRAY', items: { type: 'INTEGER' } },
          unit: { type: 'STRING', enum: ['C', 'F'] },
        },
        required: ['city'],
      }),
    ).toEqual({
      type: 'object',
      description: '引数',
      properties: {
        city: { type: 'string', description: '都市' },
        days: { type: 'array', items: { type: 'integer' } },
        unit: { type: 'string', enum: ['C', 'F'] },
      },
      required: ['city'],
    });
  });

  test('もとのスキーマは書き換えない', () => {
    const before = JSON.stringify(WEATHER.parameters);
    toJsonSchema(WEATHER.parameters ?? {});
    expect(JSON.stringify(WEATHER.parameters)).toBe(before);
  });
});

describe('buildFunctionCallSchema', () => {
  test('返事は text と functionCalls。functionCalls の 1 つは、宣言ごとに name と args の形が決まる', () => {
    expect(buildFunctionCallSchema([WEATHER, TIME])).toEqual({
      type: 'object',
      properties: {
        text: { type: 'string' },
        functionCalls: {
          type: 'array',
          items: {
            anyOf: [
              {
                type: 'object',
                properties: {
                  name: { type: 'string', enum: ['get_weather'] },
                  args: {
                    type: 'object',
                    properties: { city: { type: 'string', description: '都市の名前。例: 東京' } },
                    required: ['city'],
                  },
                },
                required: ['name', 'args'],
              },
              {
                type: 'object',
                properties: {
                  name: { type: 'string', enum: ['get_time'] },
                  args: { type: 'object', properties: { city: { type: 'string' } }, required: ['city'] },
                },
                required: ['name', 'args'],
              },
            ],
          },
        },
      },
      required: ['text', 'functionCalls'],
    });
  });

  test('parameters の無い宣言は、args を空のオブジェクトの形にする', () => {
    const schema = buildFunctionCallSchema([{ name: 'now' }]) as {
      properties: { functionCalls: { items: { anyOf: { properties: { args: unknown } }[] } } };
    };
    expect(schema.properties.functionCalls.items.anyOf[0]?.properties.args).toEqual({ type: 'object', properties: {} });
  });
});

describe('buildClaudeArgs（第 5 回で足した jsonSchema）', () => {
  test('jsonSchema を渡せば、それを --json-schema に渡す。渡さなければ、第 3 回と同じ text だけのスキーマ', () => {
    const schema = buildFunctionCallSchema([WEATHER]);
    const withSchema = buildClaudeArgs({ prompt: '質問', model: 'haiku', systemPrompt: '指示', jsonSchema: schema });
    const without = buildClaudeArgs({ prompt: '質問', model: 'haiku', systemPrompt: '指示' });

    expect(argOf(withSchema, '--json-schema')).toBe(JSON.stringify(schema));
    expect(argOf(without, '--json-schema')).toBe('{"type":"object","properties":{"text":{"type":"string"}},"required":["text"]}');
    // 入れる場所以外は同じ
    expect(withSchema.slice(0, -1)).toEqual(without.slice(0, -1));
  });
});

describe('toLlmResponse（関数呼び出し）', () => {
  test('functionCalls の 1 つ 1 つを、functionCall の Part にする。text が空なら、text の Part は入れない', () => {
    const result: ClaudeResult = {
      is_error: false,
      subtype: 'success',
      structured_output: { text: '', functionCalls: [{ name: 'get_weather', args: { city: '東京' } }] },
    };
    expect(toLlmResponse(result)).toEqual({
      content: { role: 'model', parts: [{ functionCall: { name: 'get_weather', args: { city: '東京' } } }] },
    });
  });

  test('関数呼び出しの id は付けない（本物も、id の無い呼び出しには、エージェントの側があとで付ける）', () => {
    const result: ClaudeResult = { structured_output: { text: '', functionCalls: [{ name: 'get_weather', args: { city: '東京' } }] } };
    const part = toLlmResponse(result).content?.parts?.[0];
    expect(part?.functionCall).toBeDefined();
    expect(part?.functionCall).not.toHaveProperty('id');
  });

  test('text と functionCalls の両方があれば、text の Part を先に、関数呼び出しを順に続ける', () => {
    const result: ClaudeResult = {
      structured_output: {
        text: '調べます。',
        functionCalls: [
          { name: 'get_weather', args: { city: '東京' } },
          { name: 'get_time', args: { city: '東京' } },
        ],
      },
    };
    expect(toLlmResponse(result).content?.parts).toEqual([
      { text: '調べます。' },
      { functionCall: { name: 'get_weather', args: { city: '東京' } } },
      { functionCall: { name: 'get_time', args: { city: '東京' } } },
    ]);
  });

  test('functionCalls が空の配列なら、第 3 回と同じく text の Part だけ（text が空でも入れる）', () => {
    expect(toLlmResponse({ structured_output: { text: '晴れです。', functionCalls: [] } }).content?.parts).toEqual([
      { text: '晴れです。' },
    ]);
    expect(toLlmResponse({ structured_output: { text: '', functionCalls: [] } }).content?.parts).toEqual([{ text: '' }]);
  });
});

describe('ClaudeCliLlm（関数の宣言がある依頼）', () => {
  test('宣言を指示文に足し（空行で区切る）、返事のスキーマを関数呼び出しの形にして、claude に渡す', async () => {
    const { runCommand, calls } = fakeRunCommand(success({ text: '', functionCalls: [{ name: 'get_weather', args: { city: '東京' } }] }));
    const llm = new ClaudeCliLlm({ runCommand });
    const llmRequest = await weatherRequest();
    llmRequest.config = { ...llmRequest.config, systemInstruction: '短く答えてください。' };
    const declarations = collectFunctionDeclarations(llmRequest.config.tools);

    await collect(llm.generateContentAsync(llmRequest));

    expect(calls).toHaveLength(1);
    expect(calls[0]?.args).toEqual(
      buildClaudeArgs({
        prompt: '東京の天気は？',
        model: 'haiku',
        systemPrompt: '短く答えてください。\n\n' + buildFunctionSystemInstruction(declarations),
        jsonSchema: buildFunctionCallSchema(declarations),
      }),
    );
  });

  test('指示文が無ければ、決まった短い指示のあとに、宣言の指示を足す', async () => {
    const { runCommand, calls } = fakeRunCommand(success({ text: 'ok', functionCalls: [] }));
    const llm = new ClaudeCliLlm({ runCommand });
    const llmRequest = await weatherRequest();

    await collect(llm.generateContentAsync(llmRequest));

    const systemPrompt = argOf(calls[0]?.args ?? [], '--system-prompt') ?? '';
    expect(systemPrompt.startsWith('あなたは、質問に答えるアシスタントです。\n\n次の関数を使えます:\n')).toBe(true);
    expect(systemPrompt).toContain('"name":"get_weather"');
  });

  test('返ってきた functionCalls を、functionCall の Part にして 1 つだけ yield する', async () => {
    const { runCommand } = fakeRunCommand(success({ text: '', functionCalls: [{ name: 'get_weather', args: { city: '東京' } }] }));
    const llm = new ClaudeCliLlm({ runCommand });

    const got = await collect(llm.generateContentAsync(await weatherRequest()));

    expect(got).toEqual([{ content: { role: 'model', parts: [{ functionCall: { name: 'get_weather', args: { city: '東京' } } }] } }]);
  });

  test('依頼（LlmRequest）は書き換えない（config.tools も systemInstruction も、そのまま）', async () => {
    const { runCommand } = fakeRunCommand(success({ text: '', functionCalls: [] }));
    const llm = new ClaudeCliLlm({ runCommand });
    const llmRequest = await weatherRequest();
    const before = JSON.stringify({ contents: llmRequest.contents, config: llmRequest.config });

    await collect(llm.generateContentAsync(llmRequest));

    expect(JSON.stringify({ contents: llmRequest.contents, config: llmRequest.config })).toBe(before);
  });

  test('宣言の無い依頼は、第 3 回と同じ引数のまま（指示文もスキーマも足さない）', async () => {
    const { runCommand, calls } = fakeRunCommand(success({ text: '富士山です。' }));
    const llm = new ClaudeCliLlm({ runCommand });

    await collect(llm.generateContentAsync({ contents: [user('日本でいちばん高い山は？')], config: { tools: [] } }));

    expect(calls[0]?.args).toEqual(
      buildClaudeArgs({ prompt: '日本でいちばん高い山は？', model: 'haiku', systemPrompt: 'あなたは、質問に答えるアシスタントです。' }),
    );
  });
});
