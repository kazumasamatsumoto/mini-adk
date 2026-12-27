// 第 37 回: ADK の中身（Part）と、A2A の中身（Part）を、行き来させる関数。第 36 回では、文章だけだった。
// 本物では adk-js/core/src/a2a/part_converter_utils.ts の DataPartType（30〜35 行）・toA2AParts（120〜144 行）・toA2APart（153〜166 行）・
// toA2ATextPart（174 行）・toA2AFilePart（193 行）・toA2ADataPart（231〜287 行）・toGenAIContent（297 行）・toGenAIParts（322 行）・
// toGenAIPart（342〜356 行）・toGenAIPartText（364 行）・toGenAIPartFile（379 行）・toGenAIPartData（414〜441 行）。
//
// 本物との違い:
//   - 直し方の差し替え（partConverter）は無い。動画の情報（videoMetadata）も無い
//   - 本物は、考えの途中でない文章にも thought: false と書き、書くことの無いファイルにも空の metadata を付ける。mini-adk は、どちらも書かない
import type { CodeExecutionResult, Content, ExecutableCode, FunctionCall, Part } from '../genai_types.ts';
import { A2AMetadataKeys } from './metadata_converter_utils.ts';
import type { Part as A2APart, DataPart, FilePart, Message, TextPart } from './types.ts';

/** データの中身が何かを言う札。A2A には「関数呼び出し」という種類が無いので、これをメモに書いて送る */
export const DataPartType = {
  FUNCTION_CALL: 'function_call',
  FUNCTION_RESPONSE: 'function_response',
  CODE_EXEC_RESULT: 'code_execution_result',
  CODE_EXECUTABLE_CODE: 'executable_code',
} as const;

// ---- ADK → A2A

export function toA2AParts(parts: readonly Part[] = [], longRunningToolIDs: readonly string[] = []): A2APart[] {
  return parts.map((part) => toA2APart(part, longRunningToolIDs));
}

/** 1 つ直す。文章か、ファイルか、それ以外（データ）か */
export function toA2APart(part: Part, longRunningToolIDs: readonly string[] = []): A2APart {
  if (part.text !== undefined && part.text !== null) {
    return toA2ATextPart(part);
  }
  if (part.inlineData || part.fileData) {
    return toA2AFilePart(part);
  }
  return toA2ADataPart(part, longRunningToolIDs);
}

function toA2ATextPart(part: Part): TextPart {
  const a2aPart: TextPart = { kind: 'text', text: part.text || '' };
  if (part.thought) {
    a2aPart.metadata = { [A2AMetadataKeys.THOUGHT]: true };
  }
  return a2aPart;
}

function toA2AFilePart({ fileData, inlineData }: Part): FilePart {
  if (fileData) {
    return { kind: 'file', file: { uri: fileData.fileUri || '', mimeType: fileData.mimeType } };
  }
  return { kind: 'file', file: { bytes: inlineData?.data || '', mimeType: inlineData?.mimeType } };
}

function toA2ADataPart(part: Part, longRunningToolIDs: readonly string[]): DataPart {
  const { functionCall, functionResponse, executableCode, codeExecutionResult } = part;
  if (functionCall) {
    return dataPart(DataPartType.FUNCTION_CALL, functionCall, longRunningToolIDs);
  }
  if (functionResponse) {
    return dataPart(DataPartType.FUNCTION_RESPONSE, functionResponse, longRunningToolIDs);
  }
  if (executableCode) {
    return dataPart(DataPartType.CODE_EXECUTABLE_CODE, executableCode);
  }
  if (codeExecutionResult) {
    return dataPart(DataPartType.CODE_EXEC_RESULT, codeExecutionResult);
  }
  return { kind: 'data', data: {}, metadata: {} };
}

/** 中身はそのまま data に入れ、札をメモに書く。答えを待つ呼び出しなら、その印も書く */
function dataPart(
  type: string,
  data: FunctionCall | ExecutableCode | CodeExecutionResult,
  longRunningToolIDs: readonly string[] = [],
): DataPart {
  const metadata: Record<string, unknown> = { [A2AMetadataKeys.DATA_PART_TYPE]: type };
  if ('id' in data && data.id && longRunningToolIDs.includes(data.id)) {
    metadata[A2AMetadataKeys.IS_LONG_RUNNING] = true;
  }
  return { kind: 'data', data: { ...data }, metadata };
}

// ---- A2A → ADK

/** 届いた発言を、ADK の発言にする */
export function toGenAIContent(message: Message): Content {
  return { role: message.role === 'user' ? 'user' : 'model', parts: toGenAIParts(message.parts) };
}

export function toGenAIParts(a2aParts: readonly A2APart[]): Part[] {
  return a2aParts.map(toGenAIPart);
}

/** 1 つ戻す。種類（kind）で分ける */
export function toGenAIPart(a2aPart: A2APart): Part {
  if (a2aPart.kind === 'text') {
    return toGenAIPartText(a2aPart);
  }
  if (a2aPart.kind === 'file') {
    return toGenAIPartFile(a2aPart);
  }
  if (a2aPart.kind === 'data') {
    return toGenAIPartData(a2aPart);
  }
  throw new Error(`Unknown part kind: ${JSON.stringify(a2aPart)}`);
}

function toGenAIPartText({ text, metadata }: TextPart): Part {
  return metadata?.[A2AMetadataKeys.THOUGHT] ? { text, thought: true } : { text };
}

function toGenAIPartFile(a2aPart: FilePart): Part {
  const { file } = a2aPart;
  const mimeType = file?.mimeType || '';
  if (file && 'bytes' in file) {
    return { inlineData: { data: file.bytes, mimeType } };
  }
  if (file && 'uri' in file) {
    return { fileData: { fileUri: file.uri, mimeType } };
  }
  throw new Error(`Not a file part: ${JSON.stringify(a2aPart)}`);
}

/** 札を見て、元の形に戻す。札が無ければ（ADK でない相手のデータなら）、JSON の文章にして、モデルに読ませる */
function toGenAIPartData({ data, metadata }: DataPart): Part {
  if (!data) {
    throw new Error('No data in part');
  }
  const type = metadata?.[A2AMetadataKeys.DATA_PART_TYPE];
  if (type === DataPartType.FUNCTION_CALL) {
    return { functionCall: data };
  }
  if (type === DataPartType.FUNCTION_RESPONSE) {
    return { functionResponse: data };
  }
  if (type === DataPartType.CODE_EXECUTABLE_CODE) {
    return { executableCode: data };
  }
  if (type === DataPartType.CODE_EXEC_RESULT) {
    return { codeExecutionResult: data };
  }
  return { text: JSON.stringify(data) };
}
