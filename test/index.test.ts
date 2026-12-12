import { expect, test } from 'vitest';
import * as miniAdk from '../src/index.ts';

// 入口（src/index.ts）から出しているものを確かめる。回が進むごとに、ここに名前が増える。
// 型（Content・Part・LlmRequest・LlmResponse・RunCommand など）は実行時には残らないので、ここには出てこない。
test('入口から出しているクラスと関数（第 7 回の時点）', () => {
  expect(Object.keys(miniAdk).sort()).toEqual([
    'AF_FUNCTION_CALL_ID_PREFIX',
    'BaseLlm',
    'BaseTool',
    'ClaudeCliError',
    'ClaudeCliLlm',
    'FunctionTool',
    'LlmAgent',
    'LlmCallsLimitExceededError',
    'ScriptedLlm',
    'buildClaudeArgs',
    'buildFunctionCallSchema',
    'buildFunctionSystemInstruction',
    'collectFunctionDeclarations',
    'contentsToPrompt',
    'convertFunctionPartsToText',
    'execCommand',
    'generateClientFunctionCallId',
    'getFunctionCalls',
    'getFunctionResponses',
    'handleFunctionCallsAsync',
    'isFinalResponse',
    'parseClaudeResult',
    'populateClientFunctionCallId',
    'registerTool',
    'registerToolDeclaration',
    'toJsonSchema',
    'toLlmResponse',
    'toUsageMetadata',
    'zodObjectToSchema',
  ]);
});
