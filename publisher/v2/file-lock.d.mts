export function withFileLock<T>(
  filename: string, work: () => T | PromiseLike<T>, failure: (busy: boolean) => Error,
): Promise<T>;
