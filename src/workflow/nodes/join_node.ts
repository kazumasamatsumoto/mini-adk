// 第 32 回: 合流のノード JoinNode。
// 本物では adk-js/core/src/workflow/nodes/join_node.ts の class JoinNode（38〜54 行）。
//
// このノードは、待たない。「前の全員を待ってほしい」という印（requiresAllPredecessors）を出すだけ。
// 待つのは Workflow（workflow.ts の bufferBarrierTrigger）。そろうまで、このノードは動かない。
// 動いたときには、入力が { 前のノードの名前: 出力 } になっているので、そのまま出す。
import { createEvent } from '../../events/event.ts';
import type { Event } from '../../events/event.ts';
import { BaseNode } from '../base_node.ts';
import type { NodeContext } from '../node_context.ts';

export class JoinNode extends BaseNode {
  override get requiresAllPredecessors(): boolean {
    return true;
  }

  protected async *runImpl(ctx: NodeContext, input: unknown): AsyncGenerator<Event, void, void> {
    yield createEvent({ author: this.name, invocationId: ctx.invocationId, branch: ctx.branch, output: input });
  }
}
