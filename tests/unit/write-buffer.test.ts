import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WriteBuffer } from '../../src/core/write-buffer.js';

const offline = Object.assign(new Error('offline'), { code: 'ECONNREFUSED' });

const failOffline = () => {
  throw offline;
};

describe('WriteBuffer', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  const setup = (write: (items: number[], id: string) => void, options = {}) => {
    const onDrop = vi.fn();
    return {
      onDrop,
      buffer: new WriteBuffer<number>({
        name: 'test',
        write: (items, id) => new Promise((resolve) => resolve(write(items, id))),
        onDrop,
        ...options,
      }),
    };
  };

  it('writes in batches and in order', async () => {
    const batches: number[][] = [];
    const { buffer } = setup((items) => void batches.push(items), { batchSize: 2 });
    buffer.add(1, 2, 3, 4, 5);
    expect(await buffer.flush()).toBe(true);
    expect(batches).toEqual([[1, 2], [3, 4], [5]]);
  });

  it('retries the same batch with the same id after an outage', async () => {
    const attempts: Array<[number[], string]> = [];
    const { buffer, onDrop } = setup((items, id) => {
      attempts.push([[...items], id]);
      if (attempts.length < 3) throw offline;
    });
    buffer.add(1);
    await buffer.flush();
    buffer.add(2);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(attempts.slice(0, 3).map(([items]) => items)).toEqual([[1], [1], [1]]);
    expect(new Set(attempts.slice(0, 3).map(([, id]) => id)).size).toBe(1);
    expect(attempts[3]?.[0]).toEqual([2]);
    expect(buffer.size).toBe(0);
    expect(onDrop).not.toHaveBeenCalled();
  });

  it('drops only the item that the database refuses', async () => {
    const written: number[] = [];
    const { buffer, onDrop } = setup((items) => {
      if (items.includes(3)) throw new Error('invalid input');
      written.push(...items);
    });
    buffer.add(1, 2, 3, 4, 5);
    await buffer.flush();
    expect(written).toEqual([1, 2, 4, 5]);
    expect(onDrop).toHaveBeenCalledExactlyOnceWith(1, expect.any(Error));
  });

  it('drops the oldest items when the queue is full', () => {
    const { buffer, onDrop } = setup(failOffline, { maxQueued: 3 });
    buffer.add(1, 2, 3, 4, 5);
    expect(onDrop).toHaveBeenCalledWith(2, expect.any(Error));
    expect(buffer.dropped).toBe(2);
  });
});
