// 第 39 回の実行例の部品: もう 1 つのプロセスを起こす startShop、流れた文字を控える startTap、しまうたびに控えを書く NotedSessionService。
// 起こし方は、本物のテストに合わせた（adk-js/tests/integration/test_case_utils.ts の BaseTestServer。住所は、相手が書いた文から読み取る）。
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { connect, createServer } from 'node:net';
import type { AddressInfo } from 'node:net';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { InMemorySessionService } from '../src/index.ts';
import type { AppendEventRequest, CreateSessionRequest, Event, Part } from '../src/index.ts';

/** いつ、どのプロセスで、何が起きたか */
export interface Note {
  at: number;
  pid: number;
  text: string;
}
export const createNote = (text: string): Note => ({ at: performance.timeOrigin + performance.now(), pid: process.pid, text });

export const short = (id: unknown) => String(id ?? 'なし').replace(/[0-9a-f]{8}-[0-9a-f-]{27}/, (uuid) => uuid.slice(0, 8));
export const show = ({ text, functionCall, functionResponse }: Part): string =>
  functionCall ? `${functionCall.name} を呼ぶ` : functionResponse ? `${functionResponse.name} の結果 ${JSON.stringify(functionResponse.response)}` : (text ?? '');
export const showEvent = ({ author, content, errorMessage }: Event) => `${author}: ${content?.parts?.map(show).join(' / ') ?? `失敗 ${errorMessage}`}`;

/** ふつうの InMemorySessionService に、控えを書く所だけを足したもの。A と B が、1 つずつ持つ */
export class NotedSessionService extends InMemorySessionService {
  private readonly note: (text: string) => void;
  constructor(note: (text: string) => void) {
    super();
    this.note = note;
  }
  override async createSession(request: CreateSessionRequest) {
    const session = await super.createSession(request);
    this.note(`会話を作る  sessionId ${short(session.id)}  userId ${short(session.userId)}`);
    return session;
  }
  override async appendEvent(request: AppendEventRequest) {
    this.note(`しまう  ${showEvent(request.event)}`);
    return super.appendEvent(request);
  }
}

export interface Shop {
  url: string;
  pid: number;
  stop(): Promise<void>;
}

/** 店員（ep39_shop.ts）を、別のプロセスで起こす。住所を言うまで待つ */
export async function startShop(args: string[], onNote: (note: Note) => void): Promise<Shop> {
  const file = fileURLToPath(new URL('./ep39_shop.ts', import.meta.url));
  const child = spawn(process.execPath, [file, ...args], { stdio: ['pipe', 'pipe', 'ignore'] });
  const closed = once(child, 'close');
  child.stdin.on('error', () => {}); // もう終わった相手の標準入力を閉じても、かまわない

  const url = await new Promise<string>((resolve, reject) => {
    child.on('error', reject);
    child.on('exit', (code) => reject(new Error(`The shop process exited with code ${code} before it was ready.`)));
    createInterface({ input: child.stdout }).on('line', (line) => {
      if (line.startsWith('{')) {
        onNote(JSON.parse(line));
        return;
      }
      const found = line.match(/http:\/\/127\.0\.0\.1:\d+/);
      if (found) {
        resolve(found[0]);
      }
    });
  });

  const stop = async () => {
    child.stdin.end(); // 相手は、標準入力が閉じたら、店を閉めて終わる
    await closed;
  };
  return { url, pid: child.pid!, stop };
}

/** 線を流れた、HTTP のひとまとまり。from は、書いた側 */
export interface WireMessage {
  from: 'A' | 'B';
  head: string[];
  body: string;
}
export interface Tap {
  port: number;
  connectTo(url: string): void;
  messages(): WireMessage[];
  stop(): Promise<void>;
}

/** 区切って送られた本文（chunked）から、区切りの長さの行を外して、つなぐ */
function joinChunks(bytes: Buffer): Buffer {
  const chunks: Buffer[] = [];
  for (let at = 0; ; ) {
    const lineEnd = bytes.indexOf('\r\n', at);
    const size = Number.parseInt(bytes.toString('latin1', at, lineEnd), 16);
    if (!size) return Buffer.concat(chunks);
    chunks.push(bytes.subarray(lineEnd + 2, lineEnd + 2 + size));
    at = lineEnd + 2 + size + 2;
  }
}

/** A と B の間に立つ中継。届いた文字を、控えてから、そのまま反対側へ渡す。足しも、引きもしない */
export async function startTap(): Promise<Tap> {
  const wire: { from: 'A' | 'B'; bytes: Buffer }[] = [];
  let target = 0;
  const server = createServer((a) => {
    const b = connect(target, '127.0.0.1');
    const relay = (from: 'A' | 'B', input: typeof a, output: typeof a) => {
      input.on('data', (chunk: Buffer) => {
        const last = wire.at(-1);
        if (last?.from === from) last.bytes = Buffer.concat([last.bytes, chunk]);
        else wire.push({ from, bytes: chunk });
        output.write(chunk);
      });
      input.on('error', () => {});
      input.on('close', () => output.destroy());
    };
    relay('A', a, b);
    relay('B', b, a);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');

  return {
    port: (server.address() as AddressInfo).port,
    connectTo: (url) => void (target = Number(new URL(url).port)),
    messages: () =>
      wire.map(({ from, bytes }) => {
        const end = bytes.indexOf('\r\n\r\n');
        const head = bytes.toString('utf8', 0, end).split('\r\n');
        const rest = bytes.subarray(end + 4);
        const chunked = head.some((line) => /^transfer-encoding: chunked$/i.test(line));
        return { from, head, body: (chunked ? joinChunks(rest) : rest).toString('utf8') };
      }),
    stop: async () => void (await new Promise((resolve) => server.close(resolve))),
  };
}
