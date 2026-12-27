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

// ---- 第 36 回: やりとりの形（仕様の 6 章と 7.1）。頼む側が送るのは Message、受ける側が返すのは Task。
// 本物では、これも @a2a-js/sdk の型。使う項目だけを書いた。

/** 自由なメモ。約束に無いことを、名前を付けて書いてよい欄（第 37 回） */
export type Metadata = Record<string, unknown>;

/** 頼みや答えの、中身 1 つ。種類（kind）は、文章・ファイル・データの 3 つだけ（仕様の 6.5。ファイルとデータは第 37 回から） */
export type Part = TextPart | FilePart | DataPart;

export interface TextPart {
  kind: 'text';
  text: string;
  metadata?: Metadata;
}

/** ファイル。中身そのもの（bytes。base64 の文字）か、置き場所（uri）の、どちらか片方 */
export interface FilePart {
  kind: 'file';
  file: { mimeType?: string } & ({ bytes: string } | { uri: string });
  metadata?: Metadata;
}

/** 形のあるデータ。JSON のオブジェクトなら、何でも入る */
export interface DataPart {
  kind: 'data';
  data: Record<string, unknown>;
  metadata?: Metadata;
}

/** 発言 1 つ。user は頼む側、agent は受ける側 */
export interface Message {
  kind?: 'message';
  role: 'user' | 'agent';
  parts: Part[];
  /** 発言の番号。送る側が付ける */
  messageId: string;
  /** 会話の番号。受ける側が決める。続きを話すときに、同じものを付けて送る */
  contextId?: string;
  /** 仕事の番号。止まっている仕事の続きを頼むときに付ける */
  taskId?: string;
  metadata?: Metadata;
}

/** 仕事の、今の様子 */
export interface TaskStatus {
  /** submitted・working・completed・failed・input-required など（a2a_event.ts の TaskState） */
  state: string;
  message?: Message;
  timestamp?: string;
}

/** 仕事でできたもの。エージェントの答えは、ここに入る */
export interface Artifact {
  artifactId: string;
  parts: Part[];
}

/** 仕事 1 つ。1 回の頼みにつき、受ける側が 1 つ作る */
export interface Task {
  kind: 'task';
  id: string;
  contextId: string;
  status: TaskStatus;
  history?: Message[];
  artifacts?: Artifact[];
  metadata?: Metadata;
}

/** 知らせ: 仕事の様子が変わった。final なら、これで終わり */
export interface TaskStatusUpdateEvent {
  kind: 'status-update';
  taskId: string;
  contextId: string;
  status: TaskStatus;
  final: boolean;
  metadata?: Metadata;
}

/** 知らせ: できたものが 1 つ増えた */
export interface TaskArtifactUpdateEvent {
  kind: 'artifact-update';
  taskId: string;
  contextId: string;
  artifact: Artifact;
  /** 前のひと切れに続けるか */
  append?: boolean;
  /** これが、最後のひと切れか */
  lastChunk?: boolean;
  metadata?: Metadata;
}

/** message/send に渡すもの（仕様の 7.1.1） */
export interface MessageSendParams {
  message: Message;
}

/** 返す封筒（JSON-RPC 2.0）。result か error の、どちらか片方が入る。id は、届いた封筒と同じ */
export type JSONRPCResponse =
  | { jsonrpc: '2.0'; id: string | number | null; result: unknown }
  | { jsonrpc: '2.0'; id: string | number | null; error: { code: number; message: string } };
