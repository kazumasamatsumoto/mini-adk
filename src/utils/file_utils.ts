// 第 18 回: コマンドが使う、ファイルの読み書き。
// 本物では adk-js/dev/src/utils/file_utils.ts の getAbsolutePath（20〜22 行）・loadFileData（89〜102 行）・saveToFile（114〜145 行）。
import * as fs from 'node:fs/promises';
import * as path from 'node:path';

/** 打たれた場所を、今いる場所から数えた絶対パスにする。絶対パスはそのまま */
export function getAbsolutePath(p: string): string {
  return path.resolve(process.cwd(), p);
}

/** JSON のファイルを読む。読めなければ、場所を書いて投げる */
export async function loadFileData<T>(filePath: string): Promise<T> {
  try {
    return JSON.parse(await fs.readFile(filePath, { encoding: 'utf-8' })) as T;
  } catch (e) {
    throw new Error(`Failed to read or parse file ${filePath}: ${(e as Error).message}`, { cause: e });
  }
}

/** JSON にして書く */
export async function saveToFile<T>(filePath: string, data: T): Promise<void> {
  await fs.writeFile(filePath, JSON.stringify(data, null, 2), { encoding: 'utf-8' });
}
