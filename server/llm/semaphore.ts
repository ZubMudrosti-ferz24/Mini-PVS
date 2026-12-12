/** Process-local concurrency gate for external API slots. */
type SemaphoreWaiter = {
  resolve: (release: () => void) => void;
  reject: (error: Error) => void;
  signal?: AbortSignal;
  onAbort?: () => void;
};
type SemaphoreState = { active: number; limit: number; queue: SemaphoreWaiter[] };
const slotSemaphores = new Map<string, SemaphoreState>();

export function acquireSlotSemaphore(key: string, limit: number, signal?: AbortSignal): Promise<() => void> {
  if (signal?.aborted) return Promise.reject(new DOMException('Generation stopped.', 'AbortError'));
  const state = slotSemaphores.get(key) || { active: 0, limit: Math.max(1, limit), queue: [] };
  state.limit = Math.max(1, limit);
  slotSemaphores.set(key, state);

  const makeRelease = (): (() => void) => {
    let released = false;
    return () => {
      if (released) return;
      released = true;
      state.active = Math.max(0, state.active - 1);
      drainQueue();
      if (state.active === 0 && state.queue.length === 0) slotSemaphores.delete(key);
    };
  };

  const drainQueue = () => {
    while (state.active < state.limit && state.queue.length > 0) {
      const waiter = state.queue.shift()!;
      if (waiter.signal?.aborted) {
        waiter.signal.removeEventListener('abort', waiter.onAbort!);
        waiter.reject(new DOMException('Generation stopped.', 'AbortError'));
        continue;
      }
      waiter.signal?.removeEventListener('abort', waiter.onAbort!);
      state.active += 1;
      waiter.resolve(makeRelease());
    }
  };

  if (state.active < state.limit && state.queue.length === 0) {
    state.active += 1;
    return Promise.resolve(makeRelease());
  }

  return new Promise((resolve, reject) => {
    const waiter: SemaphoreWaiter = { resolve, reject, signal };
    if (signal) {
      waiter.onAbort = () => {
        const index = state.queue.indexOf(waiter);
        if (index >= 0) state.queue.splice(index, 1);
        reject(new DOMException('Generation stopped.', 'AbortError'));
        if (state.active === 0 && state.queue.length === 0) slotSemaphores.delete(key);
      };
      signal.addEventListener('abort', waiter.onAbort, { once: true });
    }
    state.queue.push(waiter);
    // A raised limit may free capacity immediately, but existing waiters stay FIFO.
    drainQueue();
  });
}
