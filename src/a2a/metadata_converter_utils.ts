// 第 37 回: ADK にあって A2A に無いものを書いておく、メモ（metadata）の名前と、出来事からメモを作る関数。
// A2A の発言・仕事・知らせ・中身（Part）には、どれも metadata という自由な欄がある。ADK は、そこに adk_ で始まる名前で書く。
// 本物では adk-js/core/src/a2a/metadata_converter_utils.ts の A2AMetadataKeys（114〜134 行）・getA2AEventMetadata（168〜196 行）・
// getA2ASessionMetadata（206〜220 行）・getA2AEventMetadataFromActions（229〜236 行）。
//
// 本物との違い:
//   - 本物の A2AMetadataKeys は enum。mini-adk は node で型を外して動かすので、同じ名前のオブジェクトにした
//   - 引用・検索の根拠・customMetadata・動画の情報は、mini-adk の出来事に無いので、名前も無い
//   - contextId に会話の情報を詰める toA2AContextId は無い
import type { Event } from '../events/event.ts';
import type { EventActions } from '../events/event_actions.ts';

export const A2AMetadataKeys = {
  APP_NAME: 'adk_app_name',
  USER_ID: 'adk_user_id',
  SESSION_ID: 'adk_session_id',
  INVOCATION_ID: 'adk_invocation_id',
  AUTHOR: 'adk_author',
  BRANCH: 'adk_branch',
  /** 中身（DataPart）が何か。function_call など */
  DATA_PART_TYPE: 'adk_type',
  PARTIAL: 'adk_partial',
  ESCALATE: 'adk_escalate',
  TRANSFER_TO_AGENT: 'adk_transfer_to_agent',
  IS_LONG_RUNNING: 'adk_is_long_running',
  THOUGHT: 'adk_thought',
  ERROR_CODE: 'adk_error_code',
  ERROR_MESSAGE: 'adk_error_message',
  USAGE_METADATA: 'adk_usage_metadata',
} as const;

/** だれの、どの会話か */
export interface SessionIds {
  appName: string;
  userId: string;
  sessionId: string;
}

/** 出来事の、中身（parts）でない所を、メモにする */
export function getA2AEventMetadata(adkEvent: Event, session: SessionIds): Record<string, unknown> {
  return {
    ...getA2AEventMetadataFromActions(adkEvent.actions),
    ...getA2ASessionMetadata(session),
    [A2AMetadataKeys.INVOCATION_ID]: adkEvent.invocationId,
    [A2AMetadataKeys.AUTHOR]: adkEvent.author,
    [A2AMetadataKeys.BRANCH]: adkEvent.branch,
    [A2AMetadataKeys.ERROR_CODE]: adkEvent.errorCode,
    [A2AMetadataKeys.ERROR_MESSAGE]: adkEvent.errorMessage,
    [A2AMetadataKeys.USAGE_METADATA]: adkEvent.usageMetadata,
    [A2AMetadataKeys.PARTIAL]: adkEvent.partial,
    [A2AMetadataKeys.IS_LONG_RUNNING]: (adkEvent.longRunningToolIds ?? []).length > 0,
  };
}

export function getA2ASessionMetadata({ appName, userId, sessionId }: SessionIds): Record<string, unknown> {
  return {
    [A2AMetadataKeys.APP_NAME]: appName,
    [A2AMetadataKeys.USER_ID]: userId,
    [A2AMetadataKeys.SESSION_ID]: sessionId,
  };
}

/** 「したこと」のうち、メモにするのは 2 つだけ。状態の変更（stateDelta）は、相手に送らない */
export function getA2AEventMetadataFromActions(actions: Partial<EventActions>): Record<string, unknown> {
  return {
    [A2AMetadataKeys.ESCALATE]: actions.escalate,
    [A2AMetadataKeys.TRANSFER_TO_AGENT]: actions.transferToAgent,
  };
}

// ---- 第 38 回: 呼ぶ側が、手元の出来事の控え（customMetadata）に書く名前（本物の 137〜142 行の AdkMetadataKeys）

/** 控えの名前の頭。ほかの人が書いた控えと、ぶつからないようにする */
export const A2A_METADATA_KEY_PREFIX = 'a2a:';

export const AdkMetadataKeys = {
  TASK_ID: `${A2A_METADATA_KEY_PREFIX}task_id`,
  CONTEXT_ID: `${A2A_METADATA_KEY_PREFIX}context_id`,
} as const;
