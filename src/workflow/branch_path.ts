// 第 32 回: 枝の名前。並べて動かしたノードを、名前で分ける。例: 'shopA@1'・'inner@1.x@1'（名前@何回目 を、. でつなぐ）。
// 本物では adk-js/core/src/workflow/branch_path.ts の class BranchPath（15〜64 行）・branchPathFromString（67〜72 行）・
// commonPrefixOfPaths（75〜92 行）・createSubBranch（100〜107 行）・commonPrefixOf（110〜114 行）。
//
// 付けるのは、ノードを動かす係（node_runner.ts）。合流するときに、共通の頭へ戻すのは、Workflow（workflow.ts）。
// 読むのは、エージェントに渡す会話を選ぶ所（agents/processors/content_processor_utils.ts の isEventBelongsToBranch）。
// 本物との違い: 番号だけを集める getRunIds と、下の枝かを見る isDescendantOf は無い（後の方は utils/branch_trie.ts の isDescendantBranch）。
export class BranchPath {
  private readonly segments: string[];

  constructor(segments: string[]) {
    this.segments = [...segments];
  }

  toString(): string {
    return this.segments.join('.');
  }

  getSegments(): string[] {
    return [...this.segments];
  }

  /** 1 段足した、新しい道を返す。もとは変えない */
  append(name: string, runId?: string): BranchPath {
    const segment = runId !== undefined ? `${name}@${runId}` : name;
    return new BranchPath([...this.segments, segment]);
  }
}

/** 文字から道を作る。無ければ、空の道（根） */
export function branchPathFromString(path?: string | null): BranchPath {
  return new BranchPath(path ? path.split('.') : []);
}

/** 全部の道に共通する、頭の部分 */
export function commonPrefixOfPaths(paths: BranchPath[]): BranchPath {
  const [first = [], ...rest] = paths.map((path) => path.getSegments());
  const common: string[] = [];
  for (const [i, segment] of first.entries()) {
    if (!rest.every((segments) => segments[i] === segment)) {
      break;
    }
    common.push(segment);
  }
  return new BranchPath(common);
}

/** 今の枝の下に、新しい枝の名前を作る */
export function createSubBranch(baseBranch: string | undefined | null, options: { name: string; runId?: string }): string {
  return branchPathFromString(baseBranch).append(options.name, options.runId).toString();
}

/** 枝の名前の、共通の頭。無ければ、空の文字（根） */
export function commonPrefixOf(branches: string[]): string {
  return commonPrefixOfPaths(branches.map((branch) => branchPathFromString(branch))).toString();
}
