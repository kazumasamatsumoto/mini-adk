import { describe, expect, test } from 'vitest';
import { z } from 'zod';
import { BaseTool, FunctionTool, registerToolDeclaration } from '../src/index.ts';
import type { FunctionDeclaration, LlmRequest, RunAsyncToolRequest } from '../src/index.ts';

// 第 4 回「ツールを作る」。
// FunctionTool が、名前・説明・Zod のスキーマから「関数の宣言」（FunctionDeclaration）を作り、
// BaseTool.processLlmRequest が、その宣言を LlmRequest（config.tools と toolsDict）に足すことを確かめる。
// モデルは呼ばない。

/** 天気を返す道具。テストごとに新しく作る */
function weatherTool() {
  return new FunctionTool({
    name: 'get_weather',
    description: '都市の今の天気を返す。',
    parameters: z.object({
      city: z.string().describe('都市の名前。例: 東京'),
    }),
    execute: ({ city }) => ({ city, weather: '晴れ' }),
  });
}

/** 道具がまだ 1 つも入っていない依頼。toolsDict は、本物と同じく Object.create(null) で作る */
function emptyRequest(): LlmRequest {
  return { contents: [{ role: 'user', parts: [{ text: '東京の天気は？' }] }], toolsDict: Object.create(null) };
}

describe('FunctionTool の constructor', () => {
  test('BaseTool を継いでいて、name と description を持つ', () => {
    const tool = weatherTool();
    expect(tool).toBeInstanceOf(BaseTool);
    expect(tool.name).toBe('get_weather');
    expect(tool.description).toBe('都市の今の天気を返す。');
  });

  test('name を省くと、execute の関数の名前が使われる', () => {
    function getTime() {
      return '12:00';
    }
    const tool = new FunctionTool({ description: '今の時刻を返す。', execute: getTime });
    expect(tool.name).toBe('getTime');
  });

  test('name が無く、execute にも名前が無ければ、本物と同じ文のエラー', () => {
    expect(() => new FunctionTool({ description: '名前が無い。', execute: (() => () => 1)() })).toThrow(
      'Tool name cannot be empty. Either name the `execute` function or provide a `name`.',
    );
  });
});

describe('FunctionTool._getDeclaration', () => {
  test('名前・説明・引数のスキーマが、関数の宣言になる', () => {
    expect(weatherTool()._getDeclaration()).toEqual({
      name: 'get_weather',
      description: '都市の今の天気を返す。',
      parameters: {
        type: 'OBJECT',
        properties: {
          city: { type: 'STRING', description: '都市の名前。例: 東京' },
        },
        required: ['city'],
      },
    });
  });

  test('省略できる引数は required に入らない。配列・列挙・入れ子も直る', () => {
    const tool = new FunctionTool({
      name: 'search',
      description: '探す。',
      parameters: z.object({
        query: z.string(),
        limit: z.number().optional(),
        exact: z.boolean().optional(),
        tags: z.array(z.string()).optional(),
        order: z.enum(['asc', 'desc']).optional(),
        range: z.object({ from: z.string() }).optional(),
      }),
      execute: () => [],
    });

    expect(tool._getDeclaration().parameters).toEqual({
      type: 'OBJECT',
      properties: {
        query: { type: 'STRING' },
        limit: { type: 'NUMBER' },
        exact: { type: 'BOOLEAN' },
        tags: { type: 'ARRAY', items: { type: 'STRING' } },
        order: { type: 'STRING', enum: ['asc', 'desc'] },
        range: { type: 'OBJECT', properties: { from: { type: 'STRING' } }, required: ['from'] },
      },
      required: ['query'],
    });
  });

  test('parameters を省くと、引数の無いオブジェクトのスキーマになる', () => {
    const tool = new FunctionTool({ name: 'now', description: '今の時刻を返す。', execute: () => '12:00' });
    expect(tool._getDeclaration()).toEqual({
      name: 'now',
      description: '今の時刻を返す。',
      parameters: { type: 'OBJECT', properties: {} },
    });
  });

  test('宣言は JSON にできる（Zod のオブジェクトや関数が残っていない）', () => {
    const declaration = weatherTool()._getDeclaration();
    expect(JSON.parse(JSON.stringify(declaration))).toEqual(declaration);
  });
});

describe('BaseTool.processLlmRequest', () => {
  test('宣言が config.tools に、道具そのものが toolsDict に足される', async () => {
    const tool = weatherTool();
    const llmRequest = emptyRequest();

    await tool.processLlmRequest({ llmRequest });

    expect(llmRequest.config?.tools).toEqual([{ functionDeclarations: [tool._getDeclaration()] }]);
    expect(Object.keys(llmRequest.toolsDict ?? {})).toEqual(['get_weather']);
    expect(llmRequest.toolsDict?.['get_weather']).toBe(tool);
  });

  test('2 つ目の道具の宣言は、同じ functionDeclarations の列に並ぶ', async () => {
    const llmRequest = emptyRequest();
    const now = new FunctionTool({ name: 'now', description: '今の時刻を返す。', execute: () => '12:00' });

    await weatherTool().processLlmRequest({ llmRequest });
    await now.processLlmRequest({ llmRequest });

    expect(llmRequest.config?.tools).toHaveLength(1);
    expect(llmRequest.config?.tools?.[0]?.functionDeclarations?.map((d) => d.name)).toEqual(['get_weather', 'now']);
    expect(Object.keys(llmRequest.toolsDict ?? {})).toEqual(['get_weather', 'now']);
  });

  test('もとの config（指示文）と contents は、そのまま残る', async () => {
    const llmRequest = emptyRequest();
    llmRequest.config = { systemInstruction: '日本語で答える。' };

    await weatherTool().processLlmRequest({ llmRequest });

    expect(llmRequest.config.systemInstruction).toBe('日本語で答える。');
    expect(llmRequest.contents).toEqual([{ role: 'user', parts: [{ text: '東京の天気は？' }] }]);
  });

  test('同じ名前の道具を 2 回足すと、本物と同じ文のエラー', async () => {
    const llmRequest = emptyRequest();
    await weatherTool().processLlmRequest({ llmRequest });

    await expect(weatherTool().processLlmRequest({ llmRequest })).rejects.toThrow('Duplicate tool name: get_weather');
    expect(llmRequest.config?.tools?.[0]?.functionDeclarations).toHaveLength(1);
  });

  test('宣言を持たない道具（_getDeclaration が undefined）は、何も足さない', async () => {
    class NoDeclarationTool extends BaseTool {
      async runAsync(_request: RunAsyncToolRequest): Promise<unknown> {
        return undefined;
      }
    }
    const llmRequest = emptyRequest();

    await new NoDeclarationTool({ name: 'nothing', description: '宣言が無い。' }).processLlmRequest({ llmRequest });

    expect(llmRequest.config).toBeUndefined();
    expect(Object.keys(llmRequest.toolsDict ?? {})).toEqual([]);
  });

  test('toolsDict を省いた依頼（第 2 回・第 3 回の形）でも、足すときに作られる', async () => {
    const llmRequest: LlmRequest = { contents: [] };

    await weatherTool().processLlmRequest({ llmRequest });

    expect(Object.keys(llmRequest.toolsDict ?? {})).toEqual(['get_weather']);
    expect(Object.getPrototypeOf(llmRequest.toolsDict)).toBeNull();
  });
});

describe('registerToolDeclaration', () => {
  test('同じ名前の宣言がすでにあれば、足さずに置き換える', () => {
    const tool = weatherTool();
    const llmRequest = emptyRequest();
    const first: FunctionDeclaration = { name: 'get_weather', description: '古い説明' };
    const second: FunctionDeclaration = { name: 'get_weather', description: '新しい説明' };

    registerToolDeclaration({ llmRequest, tool, declaration: first });
    registerToolDeclaration({ llmRequest, tool, declaration: second });

    expect(llmRequest.config?.tools).toEqual([{ functionDeclarations: [second] }]);
  });

  test('__proto__ という名前の道具でも、toolsDict の自分の項目として入る', () => {
    const tool = new FunctionTool({ name: '__proto__', description: '変な名前。', execute: () => 1 });
    const llmRequest = emptyRequest();

    registerToolDeclaration({ llmRequest, tool, declaration: tool._getDeclaration() });

    expect(Object.keys(llmRequest.toolsDict ?? {})).toEqual(['__proto__']);
    expect(Object.hasOwn(llmRequest.toolsDict ?? {}, '__proto__')).toBe(true);
  });
});

describe('FunctionTool.runAsync', () => {
  test('引数を Zod で確かめてから execute に渡し、その戻り値を返す', async () => {
    await expect(weatherTool().runAsync({ args: { city: '東京' } })).resolves.toEqual({ city: '東京', weather: '晴れ' });
  });

  test('execute が Promise を返しても、中身が返る', async () => {
    const tool = new FunctionTool({ name: 'slow', description: '待ってから返す。', execute: async () => 'done' });
    await expect(tool.runAsync({ args: {} })).resolves.toBe('done');
  });

  test('スキーマに合わない引数は、execute を呼ばずに、道具の名前の付いたエラーにする', async () => {
    let called = 0;
    const tool = new FunctionTool({
      name: 'get_weather',
      description: '都市の今の天気を返す。',
      parameters: z.object({ city: z.string() }),
      execute: () => {
        called++;
        return 'x';
      },
    });

    await expect(tool.runAsync({ args: { city: 123 } })).rejects.toThrow("Error in tool 'get_weather': ");
    expect(called).toBe(0);
  });

  test('execute が投げたエラーも、道具の名前を付けて投げ直す（もとのエラーは cause に入る）', async () => {
    const original = new Error('壊れた');
    const tool = new FunctionTool({
      name: 'broken',
      description: '必ず失敗する。',
      execute: () => {
        throw original;
      },
    });

    const error = await tool.runAsync({ args: {} }).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toBe("Error in tool 'broken': 壊れた");
    expect((error as Error).cause).toBe(original);
  });
});
