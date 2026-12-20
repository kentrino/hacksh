/** Preserve synchronous delivery when idle. Retain failures of fire-and-forget writes for drain. */
export function createWriteQueue<T>(write: (event: T) => void | Promise<void>) {
  let pending: Promise<void> | undefined;
  let failure: unknown;
  let failed = false;

  function recordFailure(error: unknown): void {
    if (!failed) failure = error;
    failed = true;
  }

  function track(execution: Promise<void>, retainFailure: boolean): Promise<void> {
    const barrier = execution.catch((error: unknown) => {
      if (retainFailure) recordFailure(error);
    });
    pending = barrier;
    void barrier.then(() => {
      if (pending === barrier) pending = undefined;
    });
    return retainFailure ? barrier : execution;
  }

  function enqueue(event: T, retainFailure: boolean): void | Promise<void> {
    if (pending)
      return track(
        pending.then(() => write(event)),
        retainFailure,
      );
    try {
      const result = write(event);
      if (result) return track(Promise.resolve(result), retainFailure);
    } catch (error) {
      if (retainFailure) recordFailure(error);
      else return Promise.reject(error);
    }
  }

  return {
    enqueue,
    settled: () => pending,
    async drain(this: void) {
      await pending;
      if (failed) throw failure;
    },
  };
}
