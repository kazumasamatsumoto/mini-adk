// 第 9 回: セッションの出来事の列から、モデルへの依頼の contents を組み直す getContents。
// 本物では adk-js/core/src/agents/processors/content_processor_utils.ts の getContents（65〜113 行）。
// 本物は、一歩ごとに CONTENT_REQUEST_PROCESSOR（processors/content_request_processor.ts 151〜179 行）が
// invocationContext.session.events を渡して呼ぶ。
//
// 本物との違い: 本物は、枝（branch）の違う出来事を外し、ほかのエージェントの発言を「〜が言った」という user の発言に直し、
// 関数の結果の並びを整え、adk- で始まる関数呼び出しの id を外してから並べる。mini-adk は、content のある出来事の
// content を、写して順に並べるだけ（エージェントは 1 人で、枝も無いため）。
import type { Content } from '../../genai_types.ts';
import type { Event } from '../../events/event.ts';

export function getContents(events: readonly Event[]): Content[] {
  const contents: Content[] = [];
  for (const event of events) {
    if (!event.content) {
      continue;
    }
    contents.push(structuredClone(event.content));
  }
  return contents;
}
