// 第 29 回: ワークフローのノードの土台 BaseNode。ノードは、流れの中の「1 つの仕事」。名前と、中身（runImpl）を持つ。
// 本物では adk-js/core/src/workflow/base_node.ts の abstract class BaseNode（87〜248 行）・isBaseNode（256〜263 行）・START（281〜289 行）。
//
// この回で使うのは、名前と目印だけ。ノードを動かす係（NodeRunner）と、ノードに渡す箱（NodeContext）は、まだ無い（第 30 回）。
// だから、中身（runImpl）は「書く場所」だけを決めてあり、呼ぶ所はどこにも無い。
//
// 本物との違い: 本物は、やり直し（retryConfig）・時間切れ（timeout）・入力と出力の形（inputSchema・outputSchema）・
// 続きから動かすときの設定（rerunOnResume）なども持ち、中身を回して出来事に直す run（166〜182 行）もある。使う回で足す。
// 本物では、BaseAgent も BaseNode を継ぐ（agents/base_agent.ts 99〜101 行）。mini-adk のエージェントは、まだノードではない（第 31 回）。
import type { Edge } from './graph.ts';

/** ノードに付ける目印。どのファイルから読み込んだものでも、同じ記号で見分けられる（本物の 30 行） */
const BASE_NODE_SIGNATURE_SYMBOL = Symbol.for('google.adk.workflow.baseNode');

/** BaseNode を作るときに渡すもの（本物の 37〜77 行のうち、2 つ） */
export interface BaseNodeConfig {
  /** 名前。1 つのグラフの中で、重ならないこと */
  name: string;
  /** 何をするノードか */
  description?: string;
}

export abstract class BaseNode<TInput = unknown, TOutput = unknown> {
  readonly [BASE_NODE_SIGNATURE_SYMBOL] = true;
  readonly name: string;
  readonly description: string;

  constructor(config: BaseNodeConfig) {
    if (!config.name || typeof config.name !== 'string' || config.name.trim().length === 0) {
      throw new Error('Node name must be a non-empty string.');
    }
    this.name = config.name.trim();
    this.description = config.description ?? '';
  }

  /** グラフを確かめるときに、このノードから出ていく辺を渡して呼ぶ。つなぎ方に決まりのあるノードが上書きして、投げる */
  validateOutgoingEdges(_edges: readonly Edge[]): void {}

  /** ノードの中身。継いだクラスが書く。ctx は、本物では NodeContext（第 30 回で作る） */
  protected abstract runImpl(ctx: unknown, input: TInput): AsyncGenerator<TOutput | unknown, void, void>;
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
