import { expect, test } from 'vitest';
import * as miniAdk from '../src/index.ts';

// 入口（src/index.ts）から出しているものを確かめる。回が進むごとに、ここに名前が増える。
// 型（Content・Part・LlmRequest・LlmResponse など）は実行時には残らないので、ここには出てこない。
test('入口から出しているクラス（第 2 回の時点）', () => {
  expect(Object.keys(miniAdk).sort()).toEqual(['BaseLlm', 'ScriptedLlm']);
});
