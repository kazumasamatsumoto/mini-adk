// 第 31 回: ふつうの関数を、ノードにする FunctionNode。
// 本物では adk-js/core/src/workflow/nodes/function_node.ts の class FunctionNode（67〜277 行）。
//
// 関数の形は (ctx, input)。1 つ目が箱（NodeContext）、2 つ目が、前のノードの出力。
// 返したもの（または yield したもの）は、toEvent が出来事に直す:
//   出来事 → そのまま　Content → 出来事の中身（output は空）　null・undefined → 飛ばす　それ以外 → output に入れる
// ctx.state に書いたものは、次に出す出来事の stateDelta に載せる。出す出来事が無ければ、中身の無い出来事を作って運ぶ。
//
// 本物との違い: 動かす前に利用者の許可を取る authConfig（71・99〜105・133〜157 行）は無い。書いた順の印（carryDeltaStamp）も無い。
import { createEvent, isEvent } from '../../events/event.ts';
import type { Event } from '../../events/event.ts';
import { defineStateProperty } from '../../sessions/internal_state.ts';
import { BaseNode, isContent, toContent } from '../base_node.ts';
import type { BaseNodeConfig } from '../base_node.ts';
import type { NodeContext } from '../node_context.ts';

/** 関数が返してよいもの */
export type FunctionNodeResult<TOutput> = TOutput | Event | null | undefined | void;

/** ノードの中身になる関数。値・約束・generator の、どれを返してもよい */
export type FunctionNodeHandler<TInput = unknown, TOutput = unknown> = (
  ctx: NodeContext,
  input: TInput,
) =>
  | FunctionNodeResult<TOutput>
  | Promise<FunctionNodeResult<TOutput>>
  | Generator<FunctionNodeResult<TOutput>, void, unknown>
  | AsyncGenerator<FunctionNodeResult<TOutput>, void, unknown>;

/** 名前のほかに渡せるもの */
export type FunctionNodeConfig = Partial<Omit<BaseNodeConfig, 'name'>>;

export class FunctionNode<TInput = unknown, TOutput = unknown> extends BaseNode<TInput, TOutput> {
  private readonly handler: FunctionNodeHandler<TInput, TOutput>;
  /** もう出来事に載せた変更の控え。1 回の実行（箱）ごとに分ける */
  private readonly attachedStateByCtx = new WeakMap<NodeContext, Map<string, unknown>>();

  constructor(name: string, handler: FunctionNodeHandler<TInput, TOutput>, config: FunctionNodeConfig = {}) {
    if (typeof handler !== 'function') {
      throw new TypeError('FunctionNode handler must be a function.');
    }
    super({ ...config, name });
    this.handler = handler;
  }

  protected async *runImpl(ctx: NodeContext, input: TInput): AsyncGenerator<Event | TOutput | unknown, void, void> {
    const result = this.handler(ctx, input);

    if (isAsyncIterable(result)) {
      for await (const item of result) {
        yield item;
      }
    } else if (isSyncGenerator(result)) {
      for (const item of result) {
        yield item;
      }
    } else {
      yield await result;
    }

    // 最後に書いた state を、運ぶため。書いていなければ、toEvent が飛ばす
    yield undefined;
  }

  protected override toEvent(ctx: NodeContext, data: unknown): Event | null {
    const stateDelta = this.pendingStateDelta(ctx);
    const base = { author: this.name, invocationId: ctx.invocationId, branch: ctx.branch };
    const actions = stateDelta ? { stateDelta } : undefined;

    if (data === null || data === undefined) {
      return stateDelta ? createEvent({ ...base, actions }) : null;
    }

    if (isEvent(data)) {
      if (data.output !== undefined) {
        data.output = this.validateOutput(data.output);
      }
      if (stateDelta) {
        // 出来事に自分で書いた変更の方を、残す
        for (const [key, value] of Object.entries(data.actions.stateDelta)) {
          defineStateProperty(stateDelta, key, value);
        }
        data.actions.stateDelta = stateDelta;
      }
      this.applyEmittedState(ctx, data.actions.stateDelta);
      return data;
    }

    if (isContent(data)) {
      return createEvent({ ...base, content: data, actions });
    }

    const output = this.validateOutput(data);
    return createEvent({ ...base, content: toContent(output), output, actions });
  }

  /** 前の出来事の後に、ctx.state に書いたものだけを取り出す（本物の 168〜187 行） */
  private pendingStateDelta(ctx: NodeContext): Record<string, unknown> | undefined {
    let shadow = this.attachedStateByCtx.get(ctx);
    if (!shadow) {
      shadow = new Map();
      this.attachedStateByCtx.set(ctx, shadow);
    }
    const delta: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(ctx.actions.stateDelta)) {
      if (!shadow.has(key) || shadow.get(key) !== value) {
        defineStateProperty(delta, key, value);
        shadow.set(key, value);
      }
    }
    return Object.keys(delta).length > 0 ? delta : undefined;
  }

  /** 出来事に自分で書いた変更を、箱の state にも写す。載せた控えにも足し、もう 1 回載せない（本物の 194〜208 行） */
  private applyEmittedState(ctx: NodeContext, delta: Record<string, unknown>): void {
    ctx.state.update(delta);
    const shadow = this.attachedStateByCtx.get(ctx);
    for (const [key, value] of Object.entries(delta)) {
      shadow?.set(key, value);
    }
  }
}

function isAsyncIterable(value: unknown): value is AsyncIterable<unknown> {
  return value != null && typeof (value as AsyncIterable<unknown>)[Symbol.asyncIterator] === 'function';
}

/** generator か。配列や文字は、next が無いので、1 つの値として扱う */
function isSyncGenerator(value: unknown): value is Generator<unknown> {
  return (
    value != null &&
    typeof (value as Iterable<unknown>)[Symbol.iterator] === 'function' &&
    typeof (value as Generator<unknown>).next === 'function'
  );
}
