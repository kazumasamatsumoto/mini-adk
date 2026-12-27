// 第 36 回: 頼み 1 つを、仕事（Task）1 つにして、動かす係に渡し、知らせを集めて、出来上がった仕事を返す。
// 本物の ADK は、ここを自分では書かず、ライブラリ @a2a-js/sdk 0.3.14 に任せている（DefaultRequestHandler・ResultManager・InMemoryTaskStore）。
// ADK が足しているのは、AdkDefaultRequestHandler（core/src/a2a/request_metadata.ts 57 行）だけ。
//
// ライブラリとの違い:
//   - 知らせの通り道（ExecutionEventBus）は、列に並べず、その場で仕事に書き込む。答えは、いつも終わってから 1 回で返す
//     （少しずつ返す message/stream、先に受付だけ返す blocking: false、あとから様子を聞く tasks/get、途中で止める tasks/cancel は無い）
//   - 届いた頼みの形を、zod で確かめる
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { TaskState } from '../a2a_event.ts';
import type { A2AEvent } from '../a2a_event.ts';
import type { Message, Task } from '../types.ts';
import { A2AError } from './a2a_error.ts';

/** 動かす係に渡すもの。会話の番号と、仕事の番号が、決まっている */
export interface RequestContext {
  userMessage: Message;
  taskId: string;
  contextId: string;
  /** 続きを頼まれた仕事。新しい頼みなら、無い */
  task?: Task;
}

/** 動かす係が出す知らせ。仕事を作らずに発言だけで答える道（Message）は、mini-adk には無い */
export type TaskEvent = Exclude<A2AEvent, Message>;

/** 知らせの出し口 */
export interface ExecutionEventBus {
  publish(event: TaskEvent): void;
}

/** 動かす係の形。A2AAgentExecutor が、これに合わせる */
export interface AgentExecutor {
  execute(ctx: RequestContext, eventBus: ExecutionEventBus): Promise<void>;
}

/** 仕事をしまう所の形 */
export interface TaskStore {
  load(taskId: string): Promise<Task | undefined>;
  save(task: Task): Promise<void>;
}

export class InMemoryTaskStore implements TaskStore {
  private readonly tasks = new Map<string, Task>();

  async load(taskId: string): Promise<Task | undefined> {
    return structuredClone(this.tasks.get(taskId));
  }
  async save(task: Task): Promise<void> {
    this.tasks.set(task.id, structuredClone(task));
  }
}

/** 知らせを 1 つずつ受け取り、手元の仕事に書き込む */
export class ResultManager {
  currentTask?: Task;

  constructor(task?: Task) {
    this.currentTask = task;
  }

  processEvent(event: TaskEvent): void {
    if (event.kind === 'task') {
      this.currentTask = event;
      return;
    }
    const task = this.currentTask;
    if (!task) {
      throw new Error(`Received ${event.kind} for unknown task ${event.taskId}`);
    }
    if (event.kind === 'status-update') {
      task.status = event.status;
    } else {
      task.artifacts = [...(task.artifacts ?? []), event.artifact];
    }
  }
}

const TERMINAL_STATES: string[] = [TaskState.COMPLETED, TaskState.FAILED, TaskState.CANCELED, TaskState.REJECTED];

/** 中身 1 つの形（ファイルとデータは第 37 回から）。ファイルは、中身そのものか、置き場所の、どちらか */
const metadata = z.record(z.string(), z.unknown()).optional();
const file = z.union([z.looseObject({ bytes: z.string() }), z.looseObject({ uri: z.string() })]);
const part = z.discriminatedUnion('kind', [
  z.looseObject({ kind: z.literal('text'), text: z.string(), metadata }),
  z.looseObject({ kind: z.literal('file'), file, metadata }),
  z.looseObject({ kind: z.literal('data'), data: z.record(z.string(), z.unknown()), metadata }),
]);

/** 要る項目がそろっているか。知らない項目は、そのまま通す */
const messageSendParams = z.looseObject({
  message: z.looseObject({
    role: z.enum(['user', 'agent']),
    messageId: z.string().min(1),
    parts: z.array(part).min(1),
    contextId: z.string().trim().min(1).optional(),
    taskId: z.string().min(1).optional(),
  }),
});

export class DefaultRequestHandler {
  private readonly taskStore: TaskStore;
  private readonly agentExecutor: AgentExecutor;

  constructor(taskStore: TaskStore, agentExecutor: AgentExecutor) {
    this.taskStore = taskStore;
    this.agentExecutor = agentExecutor;
  }

  /** message/send の中身。仕事が終わる（か、止まる）まで待って、仕事を返す */
  async sendMessage(params: unknown): Promise<Task> {
    const checked = messageSendParams.safeParse(params);
    if (!checked.success) {
      throw A2AError.invalidParams(`Invalid method parameters: ${checked.error.issues[0]?.path.join('.')}`);
    }

    const requestContext = await this.createRequestContext(checked.data.message);
    const resultManager = new ResultManager(requestContext.task);
    await this.agentExecutor.execute(requestContext, {
      publish: (event) => resultManager.processEvent(event),
    });

    const task = resultManager.currentTask;
    if (!task) {
      throw A2AError.internalError('Agent execution finished without a result, and no task context found.');
    }
    await this.taskStore.save(task);
    return task;
  }

  /** 番号を決める。付いてきた番号は使い、無ければ作る */
  private async createRequestContext(message: Message): Promise<RequestContext> {
    let task: Task | undefined;
    if (message.taskId) {
      task = await this.taskStore.load(message.taskId);
      if (!task) {
        throw A2AError.taskNotFound(message.taskId);
      }
      if (TERMINAL_STATES.includes(task.status.state)) {
        throw A2AError.invalidRequest(`Task ${task.id} is in a terminal state (${task.status.state}) and cannot be modified.`);
      }
      task.history = [...(task.history ?? []), message];
    }

    const taskId = message.taskId ?? randomUUID();
    const contextId = message.contextId ?? task?.contextId ?? randomUUID();
    return { userMessage: { ...message, taskId, contextId }, taskId, contextId, task };
  }
}
