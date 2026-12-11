import { expect, test } from 'vitest';
import * as miniAdk from '../src/index.js';

// 第 1 回は骨組みだけ。入口が読み込めて、まだ何も出していないことを確かめる。
test('入口は、まだ何も出していない', () => {
  expect(Object.keys(miniAdk)).toEqual([]);
});
