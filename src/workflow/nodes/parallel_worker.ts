// 第 32 回: 1 つのノードを、列の数だけ、並べて動かす ParallelWorker。
// 本物では adk-js/core/src/workflow/nodes/parallel_worker.ts の class ParallelWorker（69〜191 行）・isParallelWorker（196〜203 行）。
//
// 違うノードを並べるなら、グラフの枝分かれ（['START', [a, b, c], join]）。
// 同じノードを、いくつあるか動かすまで分からない列に使うなら、これ。
//
// 働き手（worker）を何人か同時に始め、それぞれが、列の次の 1 つを取っては動かす。結果は、列の並びのまま返す。
// 本物との違い: 続きから動かすときに、終わった分を飛ばす所（rerunOnResume）と、番号の係を通ったときの中断（NodeInterruptedError）は無い。
import { BaseNode } from '../base_node.ts';
import type { RunnableNode } from '../graph.ts';
import type { NodeContext } from '../node_context.ts';
import { buildNode } from '../utils/workflow_graph_utils.ts';

/** 省いたときの、同時に動かす数（本物の 19 行）。列がどれだけ長くても、いちどきには動かさない */
const DEFAULT_MAX_PARALLEL_WORKERS = 8;

const PARALLEL_WORKER_SIGNATURE_SYMBOL = Symbol.for('google.adk.workflow.parallelWorker');

export interface ParallelWorkerConfig {
  /** 同時に動かす数。省けば 8。いくらでもよければ Infinity */
  maxParallelWorkers?: number;
}

export class ParallelWorker extends BaseNode {
  readonly [PARALLEL_WORKER_SIGNATURE_SYMBOL] = true;
  readonly maxParallelWorkers?: number;
  readonly inner: BaseNode;

  constructor(inner: RunnableNode, config: ParallelWorkerConfig = {}) {
    const built = buildNode(inner);
    super({ name: built.name, rerunOnResume: true });
    if (config.maxParallelWorkers !== undefined && config.maxParallelWorkers < 1) {
      throw new Error('maxParallelWorkers must be greater than or equal to 1.');
    }
    this.inner = built;
    this.maxParallelWorkers = config.maxParallelWorkers;
  }

  protected async *runImpl(ctx: NodeContext, input: unknown): AsyncGenerator<unknown, void, void> {
    const items: unknown[] = Array.isArray(input) ? input : [input];
    const results = new Array<unknown>(items.length);
    const poolSize = Math.min(this.maxParallelWorkers ?? DEFAULT_MAX_PARALLEL_WORKERS, items.length);

    let nextIndex = 0;
    // undefined を投げられても失敗と分かるよう、エラーとは別に持つ
    let failed = false;
    let firstError: unknown;
    const isAborted = () => ctx.abortSignal?.aborted === true || ctx.invocationContext.abortSignal?.aborted === true;

    const worker = async (): Promise<void> => {
      while (!failed && ctx.interruptIds.length === 0 && !isAborted()) {
        const i = nextIndex++;
        if (i >= items.length) {
          break;
        }
        try {
          const child = await ctx.runNode(this.inner, items[i], {
            useSubBranch: true,
            runId: String(i),
            overrideNodePath: `${ctx.nodePath}.${this.inner.name}@${i}`,
          });
          if (child.interruptIds.length > 0) {
            ctx.interruptIds.push(...child.interruptIds.filter((id) => !ctx.interruptIds.includes(id)));
            break;
          }
          results[i] = child.output;
        } catch (err) {
          if (!failed) {
            failed = true;
            firstError = err;
          }
          break;
        }
      }
    };

    await Promise.all(Array.from({ length: poolSize }, () => worker()));

    if (failed) {
      throw firstError;
    }
    if (ctx.interruptIds.length > 0 || (items.length > 0 && isAborted())) {
      // 穴のある列は、出さない
      return;
    }
    yield results;
  }
}

export function isParallelWorker(value: unknown): value is ParallelWorker {
  return (
    typeof value === 'object' &&
    value !== null &&
    PARALLEL_WORKER_SIGNATURE_SYMBOL in value &&
    value[PARALLEL_WORKER_SIGNATURE_SYMBOL] === true
  );
}
