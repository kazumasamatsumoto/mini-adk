// 第 29 回: ワークフローのノードの土台 BaseNode。ノードは、流れの中の「1 つの仕事」。名前と、中身（runImpl）を持つ。
// 本物では adk-js/core/src/workflow/base_node.ts の abstract class BaseNode（87〜248 行）・isBaseNode（256〜263 行）・START（281〜289 行）。
// 第 30 回: 中身を回して、出したものを出来事に直す run（166〜182 行）・toEvent（228〜247 行）・toContent（298〜312 行）と、
// 時間の決まり timeout（60 行）を足した。run を呼ぶのは、ノードを動かす係（node_runner.ts）。
//
// 第 31 回: 入力と出力の形（inputSchema・outputSchema）と、それを確かめる validateInput（189〜202 行）・validateOutput（209〜222 行）を足した。
// BaseAgent も BaseNode を継ぐようにした（本物の agents/base_agent.ts 99〜101 行）。
//
// 第 32 回: 合流のノードかを答える requiresAllPredecessors（135〜137 行）を足した。
//
// 第 33 回: 人への頼み（RequestInput）を出来事に直す所（172〜176 行）と、返事が来たときの動き方 rerunOnResume（48・118 行）を足した。
//
// 第 34 回: やり直しの設定 retryConfig（57・95〜101・120〜123 行）を足した。使うのは、ノードを動かす係（node_runner.ts）。
//
// 本物との違い: 出力が出るまで待つ waitForOutput・書いてよい状態の決まり stateSchema・会話の範囲 isolationScope は無い。形に書けるのは、本物は Zod の v3・v4 と genai の Schema、mini-adk は Zod の v4 だけ。
import type { z } from 'zod';
import { createEvent, isEvent } from '../events/event.ts';
import type { Event } from '../events/event.ts';
import type { Content } from '../genai_types.ts';
import { NodeSchemaValidationError } from './errors.ts';
import type { Edge } from './graph.ts';
import type { NodeContext } from './node_context.ts';
import { isRequestInput } from './request_input.ts';
import { prepareRetryConfig } from './retry_config.ts';
import type { PreparedRetryConfig, RetryConfig } from './retry_config.ts';
import { createRequestInputEvent } from './utils/hitl_utils.ts';

/** ノードに付ける目印。どのファイルから読み込んだものでも、同じ記号で見分けられる（本物の 30 行） */
const BASE_NODE_SIGNATURE_SYMBOL = Symbol.for('google.adk.workflow.baseNode');

/** BaseNode を作るときに渡すもの（本物の 37〜77 行のうち、7 つ） */
export interface BaseNodeConfig {
  /** 名前。1 つのグラフの中で、重ならないこと */
  name: string;
  /** 何をするノードか */
  description?: string;
  /** 第 30 回: 終わるまでに使ってよい時間（秒）。省けば、決まりなし */
  timeout?: number;
  /** 第 31 回: 入力の形。合わなければ、中身を動かさずに投げる */
  inputSchema?: z.ZodType;
  /** 第 31 回: 出力の形。合わなければ、流さずに投げる */
  outputSchema?: z.ZodType;
  /** 第 33 回: 人の返事が来たとき、中身をもう 1 回動かすか。省けば false で、返事がそのまま、このノードの出力になる */
  rerunOnResume?: boolean;
  /** 第 34 回: 失敗したときの、やり直しの決まり。省けば、やり直さない */
  retryConfig?: RetryConfig;
}

export abstract class BaseNode<TInput = unknown, TOutput = unknown> {
  readonly [BASE_NODE_SIGNATURE_SYMBOL] = true;
  readonly name: string;
  readonly description: string;
  readonly timeout?: number;
  readonly inputSchema?: z.ZodType;
  readonly outputSchema?: z.ZodType;
  readonly rerunOnResume: boolean;
  readonly retryConfig?: RetryConfig;
  /** 第 34 回: retryConfig の、エラーのクラスを名前に直したもの。動かす係が読むのは、こちら */
  readonly preparedRetryConfig?: PreparedRetryConfig;

  constructor(config: BaseNodeConfig) {
    if (!config.name || typeof config.name !== 'string' || config.name.trim().length === 0) {
      throw new Error('Node name must be a non-empty string.');
    }
    this.name = config.name.trim();
    this.description = config.description ?? '';
    this.timeout = config.timeout;
    this.inputSchema = config.inputSchema;
    this.outputSchema = config.outputSchema;
    this.rerunOnResume = config.rerunOnResume ?? false;
    this.retryConfig = config.retryConfig;
    this.preparedRetryConfig = config.retryConfig ? prepareRetryConfig(config.retryConfig) : undefined;
  }

  /** 第 32 回: 前のノードが全部終わるまで、動かさないでほしいか。JoinNode だけが true にする。読むのは Workflow */
  get requiresAllPredecessors(): boolean {
    return false;
  }

  /** グラフを確かめるときに、このノードから出ていく辺を渡して呼ぶ。つなぎ方に決まりのあるノードが上書きして、投げる */
  validateOutgoingEdges(_edges: readonly Edge[]): void {}

  /** ノードの中身。継いだクラスが書く。値を yield すれば出力に、createEvent で作った出来事を yield すれば、そのまま流れる */
  protected abstract runImpl(ctx: NodeContext, input: TInput): AsyncGenerator<Event | TOutput | unknown, void, void>;

  /** 第 30 回: 中身を回し、出したものを 1 つずつ出来事に直す。動かす係（node_runner.ts）が呼ぶ */
  async *run(ctx: NodeContext, input: TInput): AsyncGenerator<Event, void, void> {
    const validatedInput = this.validateInput(input);
    for await (const item of this.runImpl(ctx, validatedInput)) {
      if (isRequestInput(item)) {
        // 第 33 回: 人への頼みは、「待っている」印の付いた出来事にする
        yield createRequestInputEvent(item);
        continue;
      }
      const event = this.toEvent(ctx, item);
      if (event) {
        yield event;
      }
    }
  }

  /** 第 31 回: 入力の形を確かめる。Content は、確かめずに通す */
  protected validateInput(input: TInput): TInput {
    return this.validate('input', this.inputSchema, input) as TInput;
  }

  /** 第 31 回: 出力の形を確かめる */
  protected validateOutput(output: unknown): unknown {
    return this.validate('output', this.outputSchema, output);
  }

  private validate(direction: 'input' | 'output', schema: z.ZodType | undefined, value: unknown): unknown {
    if (!schema || isContent(value)) {
      return value;
    }
    try {
      return schema.parse(value);
    } catch (cause) {
      throw new NodeSchemaValidationError({ nodeName: this.name, direction, cause });
    }
  }

  /** 第 30 回: 出したもの 1 つを、出来事に直す。null と undefined は飛ばす */
  protected toEvent(ctx: NodeContext, data: unknown): Event | null {
    if (data === null || data === undefined) {
      return null;
    }
    if (isEvent(data)) {
      if (data.output !== undefined) {
        data.output = this.validateOutput(data.output);
      }
      return data;
    }
    const output = this.validateOutput(data);
    return createEvent({
      author: this.name,
      invocationId: ctx.invocationId,
      branch: ctx.branch,
      content: toContent(output),
      output,
    });
  }
}

/** ノードか */
export function isBaseNode(value: unknown): value is BaseNode {
  return (
    typeof value === 'object' &&
    value !== null &&
    BASE_NODE_SIGNATURE_SYMBOL in value &&
    value[BASE_NODE_SIGNATURE_SYMBOL] === true
  );
}

/** 入口の目印になるノード。動かすことはない */
class StartNode extends BaseNode {
  // eslint-disable-next-line require-yield
  protected async *runImpl(): AsyncGenerator<never, void, void> {
    throw new Error('START node is never executed.');
  }
}

/** グラフの入口。辺の列には、文字の 'START' と書く */
export const START: BaseNode = new StartNode({ name: '__START__' });

/** 第 31 回: Content の形か（本物の 266〜273 行） */
export function isContent(value: unknown): value is Content {
  return typeof value === 'object' && value !== null && 'parts' in value && Array.isArray(value.parts);
}

/** 第 30 回: 値を、画面に見せるための Content に直す。本物は Part やその列も見分ける。mini-adk は、文字・Content・それ以外（JSON の文字にする） */
export function toContent(val: unknown): Content | undefined {
  if (val === null || val === undefined) {
    return undefined;
  }
  if (isContent(val)) {
    return val;
  }
  const text = typeof val === 'string' ? val : (JSON.stringify(val) ?? String(val));
  return { role: 'model', parts: [{ text }] };
}
