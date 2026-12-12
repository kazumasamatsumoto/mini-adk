import { expect, test } from 'vitest';
import * as miniAdk from '../src/index.ts';

// 入口（src/index.ts）から出しているものを確かめる。回が進むごとに、ここに名前が増える。
// 型（Content・Part・LlmRequest・LlmResponse・RunCommand など）は実行時には残らないので、ここには出てこない。
test('入口から出しているクラスと関数（第 6 回の時点）', () => {
  expect(Object.keys(miniAdk).sort()).toEqual([
    'BaseLlm',
    'BaseTool',
    'ClaudeCliError',
    'ClaudeCliLlm',
    'FunctionTool',
    'ScriptedLlm',
    'buildClaudeArgs',
    'buildFunctionCallSchema',
    'buildFunctionSystemInstruction',
    'collectFunctionDeclarations',
    'contentsToPrompt',
    'execCommand',
    'parseClaudeResult',
    'registerTool',
    'registerToolDeclaration',
    'toJsonSchema',
    'toLlmResponse',
    'toUsageMetadata',
    'zodObjectToSchema',
  ]);
});
