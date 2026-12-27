// 第 35 回: A2A（Agent2Agent）の約束のうち、名刺（Agent Card）の形。
// 本物の ADK は、この型を自分では書かず、ライブラリ @a2a-js/sdk（0.3 系。約束の版は v0.3）から持ってくる（core/src/a2a/agent_card.ts 7〜14 行）。
// mini-adk はライブラリを足さないので、A2A の公開の仕様 v0.3.0（https://a2a-protocol.org/v0.3.0/specification の 5 章）を読んで、使う項目だけを自分で書いた。
//
// 気をつける所: 約束の版によって、名刺の形が違う。v1.0 では、宛先が supportedInterfaces という 1 つの列にまとまり、
// url・preferredTransport・additionalInterfaces・いちばん上の protocolVersion は無くなった。ここにあるのは v0.3 の形。
//
// 無いもの: 認証（securitySchemes・security）、署名（signatures）、絵（iconUrl）、能力ごとの例と形式（examples・inputModes・outputModes）。

/** 名刺を置いておく場所。サーバーの住所の後ろに付ける（仕様の 5.3） */
export const AGENT_CARD_PATH = '.well-known/agent-card.json';

/** 名刺。頼む側は、これを読んで、だれが・何をできて・どこへ送ればよいかを知る */
export interface AgentCard {
  // だれか
  name: string;
  description: string;
  /** このエージェントの版 */
  version: string;
  provider?: AgentProvider;
  documentationUrl?: string;
  // 何ができるか
  skills: AgentSkill[];
  /** 通信のしかたで、できること（少しずつ返せるか、など） */
  capabilities: AgentCapabilities;
  /** 受け取れる形と、返せる形（text/plain など） */
  defaultInputModes: string[];
  defaultOutputModes: string[];
  // どこへ、どう送るか
  /** A2A の約束の版 */
  protocolVersion: string;
  /** 主な宛先 */
  url: string;
  /** 主な宛先での話し方。省けば JSONRPC */
  preferredTransport?: string;
  /** 使える入口の全部 */
  additionalInterfaces?: AgentInterface[];
  /** 認証した相手にだけ見せる、くわしい名刺があるか */
  supportsAuthenticatedExtendedCard?: boolean;
}

/** できること 1 つ */
export interface AgentSkill {
  id: string;
  name: string;
  description: string;
  tags: string[];
}

/** 入口 1 つ。宛先と、そこでの話し方（JSONRPC・HTTP+JSON・GRPC） */
export interface AgentInterface {
  url: string;
  transport: string;
}

export interface AgentCapabilities {
  /** 答えを、少しずつ返せるか */
  streaming?: boolean;
  /** 長い仕事の途中経過を、あとから知らせられるか */
  pushNotifications?: boolean;
}

export interface AgentProvider {
  organization: string;
  url: string;
}
