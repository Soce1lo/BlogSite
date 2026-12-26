export class DesktopStop extends Error {
  readonly code: string;
  readonly runId?: string;
}

export function requireIdleDesktop(root?: string): Promise<void>;
export function withDesktopPush<T>(work: () => T | PromiseLike<T>, root?: string): Promise<T>;
