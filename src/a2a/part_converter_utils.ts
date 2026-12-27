// 第 36 回: A2A の中身（Part）と、ADK の中身（Part）を直す関数。今は、文章だけの最小限。
// 本物では adk-js/core/src/a2a/part_converter_utils.ts の toGenAIContent（297〜312 行）と toA2AParts（120〜144 行）。
// 本物は、関数呼び出し・関数の結果・ファイルも直す。考えの途中（thought）には、印を付けて送る。丁寧な変換は第 37 回。
import type { Content, Part } from '../genai_types.ts';
import { A2AError } from './server/a2a_error.ts';
import type { Part as A2APart, Message } from './types.ts';

/** 届いた発言を、ADK の発言にする。文章でないものは断る（捨てると、届いたと思われてしまう） */
export function toGenAIContent(message: Message): Content {
  const parts = message.parts.map((part): Part => {
    if (part.kind !== 'text') {
      throw A2AError.contentTypeNotSupported(part.kind);
    }
    return { text: part.text };
  });
  return { role: message.role === 'user' ? 'user' : 'model', parts };
}

/** ADK の中身から、文章だけを A2A の中身にする。関数呼び出しと、考えの途中は、まだ載せない */
export function toA2AParts(parts: readonly Part[] = []): A2APart[] {
  return parts.flatMap((part) => (part.text && !part.thought ? [{ kind: 'text' as const, text: part.text }] : []));
}
