// 第 18 回: エージェントのファイルを読み込み、出したもの（export）の中からエージェントを探す。
// 本物では adk-js/dev/src/utils/agent_loader.ts の class AgentFile（198〜599 行）。中心は load（219〜431 行）。
//
// 本物との違い: 本物は、esbuild で 1 つの JavaScript にまとめてから読み込む（240〜324 行）。mini-adk は、
// Node.js が TypeScript の型を外してそのまま読めるので、まとめずに import する。App と Workflow は無い。
// rootAgent の別の綴り（root_agent・agent.rootAgent など。393〜406 行）は探さない。
import * as fsPromises from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { isBaseAgent } from '../agents/base_agent.ts';
import type { BaseAgent } from '../agents/base_agent.ts';

export class AgentFile {
  private readonly filePath: string;
  private agent?: BaseAgent;

  constructor(filePath: string) {
    this.filePath = filePath;
  }

  /** ファイルを読み込み、エージェントを返す。2 回目からは、同じものを返す */
  async load(): Promise<BaseAgent> {
    if (this.agent) {
      return this.agent;
    }

    try {
      await fsPromises.stat(this.filePath);
    } catch (e) {
      if ((e as { code?: string }).code === 'ENOENT') {
        throw new Error(`Agent file ${this.filePath} does not exist`);
      }
      throw e;
    }

    // ここで、ファイルの中身が上から動く（new LlmAgent(…) も、このとき）
    const jsModule: Record<string, unknown> = await import(pathToFileURL(this.filePath).href);

    // まず、決まった名前で出したもの
    const explicitAgent = [jsModule.rootAgent, jsModule.default].find(isBaseAgent);
    if (explicitAgent) {
      return (this.agent = explicitAgent);
    }

    // 無ければ、出したもの全部から、エージェントを探す
    const rootAgents = Object.values(jsModule).filter(isBaseAgent);
    if (rootAgents.length > 1) {
      console.warn(`Multiple agents found in ${this.filePath}. Using the ${rootAgents[0]!.name} as a root agent.`);
    }
    if (rootAgents.length > 0) {
      return (this.agent = rootAgents[0]!);
    }

    throw new Error(
      `Failed to load agent ${this.filePath}: No BaseAgent instance found. Please check that file is not empty and it exports a BaseAgent (e.g. LlmAgent).`,
    );
  }
}
