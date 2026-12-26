// 第 15 回: 枝（branch）の比べ方。枝は「親の名前.子の名前」のように . でつないだ道のり（ParallelAgent が子ごとに付ける）。
// 本物では adk-js/core/src/utils/branch_trie.ts の isSegmentPrefix（15〜24 行）。
// getContents が、今の枝から見える出来事かを決めるのに使う（content_processor_utils.ts の isEventBelongsToBranch）。

/**
 * targetBranch の出来事が、currentBranch から見えるか。
 * 見える: 枝の無い出来事・同じ枝・上の枝（currentBranch が targetBranch. で始まる）。
 * 見えない: 兄弟の枝・下の枝。'p.ab' と 'p.a' のような、文字だけが前で一致するものも見えない（. まで比べる）。
 */
export function isSegmentPrefix(currentBranch: string, targetBranch: string): boolean {
  return (
    !targetBranch ||
    targetBranch === currentBranch ||
    (!!currentBranch && currentBranch.startsWith(`${targetBranch}.`))
  );
}

/** 第 28 回: branch が、ancestor より下の枝か（同じ枝は含まない）。ancestor が無ければ根なので、枝の付いたものは全部下。本物の workflow/branch_path.ts の isDescendantOf（52〜57 行） */
export function isDescendantBranch(branch: string | undefined, ancestor: string | undefined): boolean {
  return Boolean(branch) && branch !== ancestor && isSegmentPrefix(branch!, ancestor ?? '');
}
