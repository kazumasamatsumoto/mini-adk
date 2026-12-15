// 第 11 回: 状態（state）を読み書きする State。
// 本物では adk-js/core/src/sessions/state.ts の class State（29〜196 行）。
//
// 状態は「キーと値」の入れ物。道具は toolContext.state.set(key, value) で書き、toolContext.state.get(key) で読む。
// State は、入れ物を 2 つ持つ。
//   value … 今の値。実行中のセッションの session.state そのもの（写しではない）
//   delta … まだしまっていない変更。この呼び出しの actions.stateDelta そのもの。出来事に載って appendEvent に届く
//
// 本物との違い: 本物は、書いてよいキーと型を決める schema と、書き込みの順の印（state_write_order.ts の recordStateWrite。
// 遅れて届いた古い stateDelta が、新しい値を巻き戻さないようにする）も持つ。mini-adk には、どちらも無い。
import { defineStateProperty } from './internal_state.ts';

export class State {
  /** 同じアプリの全員で使う値の、キーの頭 */
  static readonly APP_PREFIX = 'app:';
  /** 同じユーザーの、どのセッションでも使う値の、キーの頭 */
  static readonly USER_PREFIX = 'user:';
  /** 1 回の実行の間だけ使う値の、キーの頭（しまわれない） */
  static readonly TEMP_PREFIX = 'temp:';

  private readonly value: Record<string, unknown>;
  private readonly delta: Record<string, unknown>;

  // 本物は constructor の引数に private を付けて項目にする。mini-adk は Node.js が型を外すだけで動かすので、書き下す
  constructor(value: Record<string, unknown> = {}, delta: Record<string, unknown> = {}) {
    this.value = value;
    this.delta = delta;
  }

  /** delta を先に見て、無ければ value、それも無ければ defaultValue */
  get<T>(key: string, defaultValue?: T): T | undefined {
    if (Object.hasOwn(this.delta, key)) {
      return this.delta[key] as T;
    }
    if (Object.hasOwn(this.value, key)) {
      return this.value[key] as T;
    }
    return defaultValue;
  }

  /** 同じ値を、value と delta の両方に書く */
  set(key: string, value: unknown): void {
    defineStateProperty(this.value, key, value);
    defineStateProperty(this.delta, key, value);
  }

  /** value か delta のどちらかに、その key があるか */
  has(key: string): boolean {
    return Object.hasOwn(this.value, key) || Object.hasOwn(this.delta, key);
  }

  /** あれば今の値を返し、無ければ defaultValue を書いて返す */
  setDefault<T = unknown>(key: string, defaultValue?: T): T | undefined {
    if (this.has(key)) {
      return this.get<T>(key);
    }
    this.set(key, defaultValue);
    return defaultValue;
  }

  /** まだしまっていない変更があるか */
  hasDelta(): boolean {
    return Object.keys(this.delta).length > 0;
  }

  /** まとめて書く */
  update(delta: Record<string, unknown>): void {
    for (const [key, value] of Object.entries(delta)) {
      this.set(key, value);
    }
  }

  /** ふつうのオブジェクトにする（value の上に delta を重ねた写し） */
  toRecord(): Record<string, unknown> {
    return { ...this.value, ...this.delta };
  }
}
