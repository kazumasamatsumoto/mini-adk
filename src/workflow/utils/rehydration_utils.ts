// 第 33 回: Session の出来事から、「どの頼みに、どんな返事が来たか」を読み直す。
// 本物では adk-js/core/src/workflow/utils/rehydration_utils.ts の resolvedInterruptResponses（184〜234 行）・unwrapResponse（508〜526 行）。
//
// 読み直すのは、頼みと返事だけ。終わったノードの出力や札を読み直して、もう 1 回動かさずに済ませる所（reconstructNodeRuns）は、まだ無い（第 34 回）。
import type { Event } from '../../events/event.ts';
import { REQUEST_INPUT_FUNCTION_CALL_NAME, interruptResponseMismatch, responseSchemasByInterruptId } from './hitl_utils.ts';

/**
 * 頼みの id → 返事。まだ返事の無い頼みは、入らない。
 * 今届いた返事が、どの待っている頼みにも合わない・頼んだ形と違うなら、投げる。前の番の間違いは、読み飛ばす。
 */
export function resolvedInterruptResponses(events: readonly Event[]): Map<string, unknown> {
  const responseSchemas = responseSchemasByInterruptId(events);
  const newestUserTurn = events.findLast((event) => event.author === 'user');
  const raised = new Set<string>();
  const open = new Set<string>();
  const resolved = new Map<string, unknown>();

  for (const event of events) {
    if (event.author !== 'user') {
      for (const id of event.longRunningToolIds ?? []) {
        raised.add(id);
        open.add(id);
      }
      continue;
    }
    for (const { functionResponse } of event.content?.parts ?? []) {
      const id = functionResponse?.id;
      if (!id) {
        continue;
      }
      const isNewest = event === newestUserTurn;
      if (!open.has(id)) {
        if (isNewest && functionResponse.name === REQUEST_INPUT_FUNCTION_CALL_NAME) {
          throw new Error(raised.has(id) ? `Interrupt '${id}' has already been answered.` : `The reply carries interrupt id '${id}', which this run did not raise.`);
        }
        continue;
      }
      const schema = responseSchemas.get(id);
      const response = unwrapResponse(functionResponse.response, schema);
      const mismatch = interruptResponseMismatch(id, response, schema);
      if (mismatch) {
        if (isNewest) {
          throw new Error(mismatch);
        }
        continue;
      }
      open.delete(id);
      resolved.set(id, response);
    }
  }
  return resolved;
}

/** ノードが 1 回の頼みで出した id と、そのときの枝 */
export interface AnsweredInterrupt {
  interruptIds: string[];
  branch?: string;
}

/**
 * parentPath のすぐ下のノードごとに、返事の来た頼みを、聞いた順に並べる。同じノードが 2 回聞いていたら、2 つ並ぶ。
 * 本物には無い、この回だけの小さな形。本物は、出力や札も一緒に、1 回分ずつ組み立て直す（reconstructNodeRuns の 286〜410 行）。
 */
export function answeredInterruptsByNode(
  events: readonly Event[],
  parentPath: string,
  resolved: ReadonlyMap<string, unknown>,
): Map<string, AnsweredInterrupt[]> {
  const answered = new Map<string, AnsweredInterrupt[]>();
  for (const { nodeInfo, longRunningToolIds: interruptIds = [], branch } of events) {
    const nodeName = nodeInfo?.path ? directChildName(nodeInfo.path, parentPath) : undefined;
    if (nodeName && interruptIds.length > 0 && interruptIds.every((id) => resolved.has(id))) {
      answered.set(nodeName, [...(answered.get(nodeName) ?? []), { interruptIds, branch }]);
    }
  }
  return answered;
}

/** 親.子 の形の道から、すぐ下の子の名前を取り出す。もっと下なら undefined（本物の 473〜483 行） */
function directChildName(path: string, parentPath: string): string | undefined {
  const prefix = `${parentPath}.`;
  const rest = path.startsWith(prefix) ? path.slice(prefix.length) : '';
  return rest && !rest.includes('.') ? rest.split('@')[0] : undefined;
}

/**
 * { result: 値 } の包みを外す。中が文字で、JSON として読めれば、読んだものにする。
 * ただし、文字を頼んでいたなら、文字のまま渡す（「42」を、数にしない）
 */
export function unwrapResponse(response: unknown, responseSchema?: unknown): unknown {
  if (!isRecord(response) || Object.keys(response).length !== 1 || !('result' in response)) {
    return response;
  }
  const value = response['result'];
  if (typeof value !== 'string' || acceptsString(responseSchema)) {
    return value;
  }
  try {
    return JSON.parse(value);
  } catch {
    return value;
  }
}

/** その形は、文字を受け取るか（本物の 537〜555 行） */
function acceptsString(jsonSchema: unknown): boolean {
  if (!isRecord(jsonSchema)) {
    return false;
  }
  return (
    [jsonSchema['type']].flat().includes('string') ||
    [jsonSchema['anyOf'], jsonSchema['oneOf']].some((branches) => Array.isArray(branches) && branches.some(acceptsString))
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
