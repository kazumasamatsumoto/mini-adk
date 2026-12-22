#!/usr/bin/env node
// 第 18 回: コマンドの入口。打った文字の列（process.argv）を、コマンドの表に渡すだけ。
// 本物では adk-js/dev/src/cli_entrypoint.ts（package.json の bin の adk が指すファイルのもと）。
// 実行: npm run adk -- run <エージェントのファイル>（node src/cli_entrypoint.ts run <エージェントのファイル> と同じ）
import { createProgram } from './cli/cli.ts';

createProgram()
  .parseAsync(process.argv)
  .catch((e: unknown) => {
    console.error(e);
    process.exitCode = 1;
  });
