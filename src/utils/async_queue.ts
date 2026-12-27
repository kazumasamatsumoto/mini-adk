// 第 30 回: 出来事の通り道 AsyncQueue。片方が入れ（push）、もう片方が for await で受け取る。
// 本物では adk-js/core/src/utils/async_queue.ts の class AsyncQueue（25〜147 行）。
//
// ノードは「入れる側」、受け取って Session にしまう係は「取り出す側」。別々に進む 2 つを、ここでつなぐ。
// pushAndWait は、取り出す側が次をもらいに来るまで終わらない。だから、出来事を 1 つずつ、しまい終えてから先へ進める。
// 本物との違い: 古い名前の error（fail の別名）は無い。
export class AsyncQueue<T> implements AsyncIterable<T> {
  private queue: { value: T; ack?: () => void }[] = [];
  private resolvers: { resolve: (value: IteratorResult<T>) => void; reject: (reason?: unknown) => void }[] = [];
  private closed = false;
  private failure?: { error: unknown };
  /** 取り出す側が今持っているものを、入れた側に「済んだ」と知らせる関数 */
  private deliveredAck?: () => void;

  /** 入れるだけ。待たない */
  push(value: T): void {
    this.enqueue(value);
  }

  /** 入れて、取り出す側が処理し終える（次をもらいに来る）まで待つ */
  pushAndWait(value: T): Promise<void> {
    return new Promise<void>((resolve) => this.enqueue(value, resolve));
  }

  private enqueue(value: T, ack?: () => void): void {
    if (this.closed) {
      ack?.();
      return;
    }
    const resolver = this.resolvers.shift();
    if (resolver) {
      this.deliveredAck = ack;
      resolver.resolve({ value, done: false });
    } else {
      this.queue.push({ value, ack });
    }
  }

  private releaseDelivered(): void {
    const ack = this.deliveredAck;
    this.deliveredAck = undefined;
    ack?.();
  }

  /** 待っている pushAndWait を、全部放す */
  private releaseAll(): void {
    this.releaseDelivered();
    for (const item of this.queue) {
      item.ack?.();
      item.ack = undefined;
    }
  }

  /** 失敗で終わる。たまっているものを渡し終えてから、取り出す側に投げる。はじめの失敗が残る */
  fail(error: unknown): void {
    if (this.failure) {
      return;
    }
    this.failure = { error };
    this.closed = true;
    this.releaseAll();
    while (this.resolvers.length > 0) {
      this.resolvers.shift()!.reject(error);
    }
  }

  /** もう入れない。取り出す側の for await が終わる */
  close(): void {
    if (this.closed) {
      return;
    }
    this.closed = true;
    this.releaseAll();
    while (this.resolvers.length > 0) {
      this.resolvers.shift()!.resolve({ value: undefined as never, done: true });
    }
  }

  [Symbol.asyncIterator](): AsyncIterator<T> {
    return {
      next: (): Promise<IteratorResult<T>> => {
        // 次をもらいに来た = 前のものは、済んだ
        this.releaseDelivered();
        const item = this.queue.shift();
        if (item) {
          this.deliveredAck = item.ack;
          return Promise.resolve({ value: item.value, done: false });
        }
        if (this.failure) {
          return Promise.reject(this.failure.error);
        }
        if (this.closed) {
          return Promise.resolve({ value: undefined as never, done: true });
        }
        return new Promise<IteratorResult<T>>((resolve, reject) => {
          this.resolvers.push({ resolve, reject });
        });
      },
    };
  }
}
