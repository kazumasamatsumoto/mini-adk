// 第 33 回: 人への頼みと、その返事を、出来事の形にする関数。
// 本物では adk-js/core/src/workflow/utils/hitl_utils.ts。HITL は Human-in-the-Loop（流れの中に、人が入ること）。
//
// 頼みは「関数呼び出し」、返事は「関数の返事」の形を借りる。だから、長く走る道具（第 26〜28 回）と同じ道で、止まり、届く。
// 本物との違い: 認証の頼み（createAuthRequestEvent など）は無い。
import { z } from 'zod';
import { REQUEST_INPUT_FUNCTION_CALL_NAME } from '../../agents/framework_function_calls.ts';
import { createEvent, getFunctionCalls } from '../../events/event.ts';
import type { Event } from '../../events/event.ts';
import type { Part } from '../../genai_types.ts';
import type { RequestInput } from '../request_input.ts';

export { REQUEST_INPUT_FUNCTION_CALL_NAME } from '../../agents/framework_function_calls.ts';

/** 返事の形を入れる項目の名前。ほかの言語の ADK と同じ綴り（本物の 46 行） */
const RESPONSE_SCHEMA_ARG = 'response_schema';

/** 頼みを、出来事に直す。関数呼び出しの形にして、その id に「長く走る」の印を付ける（本物の 53〜78 行） */
export function createRequestInputEvent(requestInput: RequestInput): Event {
  const args: Record<string, unknown> = {
    interruptId: requestInput.interruptId,
    payload: requestInput.payload ?? null,
    message: requestInput.message ?? null,
    [RESPONSE_SCHEMA_ARG]: requestInput.responseSchema ? z.toJSONSchema(requestInput.responseSchema) : null,
  };

  return createEvent({
    content: {
      role: 'model',
      parts: [{ functionCall: { name: REQUEST_INPUT_FUNCTION_CALL_NAME, args, id: requestInput.interruptId } }],
    },
    longRunningToolIds: [requestInput.interruptId],
  });
}

/** 返事を作る。user の発言に入れて、Runner に渡す（本物の 194〜205 行） */
export function createRequestInputResponse(interruptId: string, response: Record<string, unknown>): Part {
  return { functionResponse: { id: interruptId, name: REQUEST_INPUT_FUNCTION_CALL_NAME, response } };
}

/** 頼みの出来事に書いてある、返事の形を集める。id → JSON Schema（本物の 88〜107 行） */
export function responseSchemasByInterruptId(events: readonly Event[]): Map<string, unknown> {
  const schemas = new Map<string, unknown>();
  for (const call of events.flatMap(getRequestInputCalls)) {
    const schema = call.args?.[RESPONSE_SCHEMA_ARG];
    if (call.id && schema) {
      schemas.set(call.id, schema);
    }
  }
  return schemas;
}

/** 返事が、頼んだ形と違えば、その説明を返す。合っていれば undefined。ただの文字や数は、確かめない（本物の 133〜162 行） */
export function interruptResponseMismatch(interruptId: string, value: unknown, jsonSchema: unknown): string | undefined {
  if (typeof value !== 'object' || value === null) {
    return undefined;
  }
  const result = compileJsonSchema(jsonSchema)?.safeParse(value);
  if (!result || result.success) {
    return undefined;
  }
  const issues = result.error.issues
    .map((issue) => `${issue.message}${issue.path.length ? ` at '${issue.path.join('.')}'` : ''}`)
    .join('; ');
  return (
    `The reply to interrupt '${interruptId}' does not match the responseSchema it declared: ${issues}. ` +
    'The interrupt is still waiting, so you can answer it again.'
  );
}

/** 頼みの出来事か（本物の 165〜169 行） */
export function hasRequestInputFunctionCall(event: Event): boolean {
  return getRequestInputCalls(event).length > 0;
}

/** 頼みの出来事から、id を取り出す（本物の 179〜188 行） */
export function getRequestInputInterruptIds(event: Event): string[] {
  return getRequestInputCalls(event).flatMap((call) => call.id ?? []);
}

function getRequestInputCalls(event: Event) {
  return getFunctionCalls(event).filter((call) => call.name === REQUEST_INPUT_FUNCTION_CALL_NAME);
}

/** JSON Schema から、確かめる係を作る。作れなければ、確かめない（本物の utils/schema.ts 139〜148 行） */
function compileJsonSchema(jsonSchema: unknown): z.ZodType | undefined {
  if (typeof jsonSchema !== 'object' || jsonSchema === null) {
    return undefined;
  }
  try {
    return z.fromJSONSchema(jsonSchema as Parameters<typeof z.fromJSONSchema>[0]);
  } catch {
    return undefined;
  }
}
