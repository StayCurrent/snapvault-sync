/**
 * Run asynchronous work in bounded batches. Results keep input order and a
 * failed batch waits for its in-flight peers before rethrowing the first error.
 */
export async function mapInBatches<T, R>(
  items: readonly T[],
  batchSize: number,
  worker: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  if (!Number.isSafeInteger(batchSize) || batchSize < 1) throw new Error("Invalid batch size");
  const results = new Array<R>(items.length);
  for (let start = 0; start < items.length; start += batchSize) {
    const batch = items.slice(start, start + batchSize);
    const settled = await Promise.allSettled(batch.map((item, offset) => worker(item, start + offset)));
    for (let offset = 0; offset < settled.length; offset += 1) {
      const result = settled[offset];
      if (result?.status === "fulfilled") results[start + offset] = result.value;
    }
    const failure = settled.find((result): result is PromiseRejectedResult => result.status === "rejected");
    if (failure) throw failure.reason;
  }
  return results;
}
