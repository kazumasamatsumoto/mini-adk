// mini-adk の入口。本物（@google/adk）と同じ名前の部品を、回が進むごとに、ここから 1 つずつ出していく。

// 第 2 回: モデルの口
export type { Content, FunctionCall, FunctionResponse, GenerateContentConfig, Part } from './genai_types.ts';
export { BaseLlm } from './models/base_llm.ts';
export type { LlmRequest } from './models/llm_request.ts';
export type { LlmResponse } from './models/llm_response.ts';
export { ScriptedLlm } from './models/scripted_llm.ts';

// 第 3 回: claude コマンドをモデルにする ①（文章だけを返す所まで）
export { ClaudeCliLlm, buildClaudeArgs, contentsToPrompt, toLlmResponse } from './models/claude_cli_llm.ts';
export type { ClaudeArgsParams, ClaudeCliLlmParams, ClaudeResult, RunCommand } from './models/claude_cli_llm.ts';
