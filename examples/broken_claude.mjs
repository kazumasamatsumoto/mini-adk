#!/usr/bin/env node
// 第 6 回の実行例で使う、偽物の claude コマンド。引数は読まず、途中で切れた（壊れた）JSON を標準出力に書いて、終了コード 0 で終わる。
process.stdout.write('{"type":"result","is_error":false,"structured_output":{"text":"富士');
