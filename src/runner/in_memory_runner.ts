// 第 10 回: しまう係に InMemorySessionService を入れた Runner。
// 本物では adk-js/core/src/runner/in_memory_runner.ts の class InMemoryRunner（38〜86 行）。
// 本物は、ファイル（artifact）と記憶（memory）の係も、メモリの中のものを入れる。mini-adk にはまだ無いので、セッションだけ。
// 第 22 回: プラグインを受け取り、そのまま Runner に渡す（本物の 65・76 行）。
import type { BaseAgent } from '../agents/base_agent.ts';
import type { BasePlugin } from '../plugins/base_plugin.ts';
import { InMemorySessionService } from '../sessions/in_memory_session_service.ts';
import { Runner } from './runner.ts';

export class InMemoryRunner extends Runner {
  constructor(params: { agent: BaseAgent; appName?: string; plugins?: BasePlugin[] }) {
    const { agent, appName, plugins = [] } = params;

    super({
      appName: appName ?? 'InMemoryRunner',
      agent,
      plugins,
      sessionService: new InMemorySessionService(),
    });
  }
}
