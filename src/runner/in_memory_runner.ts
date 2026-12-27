// 第 10 回: しまう係に InMemorySessionService を入れた Runner。
// 本物では adk-js/core/src/runner/in_memory_runner.ts の class InMemoryRunner（38〜86 行）。
// 本物は、ファイル（artifact）と記憶（memory）の係も、メモリの中のものを入れる。mini-adk にはまだ無いので、セッションだけ。
// 第 22 回: プラグインを受け取り、そのまま Runner に渡す（本物の 65・76 行）。
// 第 27 回: 止まるための設定（resumabilityConfig）も、そのまま渡す（本物の 80 行）。
// 第 33 回: ワークフローも、そのまま渡せる。
import type { ResumabilityConfig } from '../apps/resumability_config.ts';
import type { BasePlugin } from '../plugins/base_plugin.ts';
import { InMemorySessionService } from '../sessions/in_memory_session_service.ts';
import type { RunnableRoot } from '../workflow/run_node_as_invocation.ts';
import { Runner } from './runner.ts';

export class InMemoryRunner extends Runner {
  constructor(params: { agent: RunnableRoot; appName?: string; plugins?: BasePlugin[]; resumabilityConfig?: ResumabilityConfig }) {
    const { agent, appName, plugins = [], resumabilityConfig } = params;

    super({
      appName: appName ?? 'InMemoryRunner',
      agent,
      plugins,
      sessionService: new InMemorySessionService(),
      resumabilityConfig,
    });
  }
}
