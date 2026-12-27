export class DesktopStop extends Error {
  readonly code: string;
  readonly runId?: string;
}

export function desktopRoot(): string;
export function desktopStatus(root?: string): Promise<
  { state: "idle" } | { state: "active" | "blocked"; runId: string; project: string; pid: number }
>;
export function requireIdleDesktop(root?: string): Promise<void>;
export function withDesktopPush<T>(work: () => T | PromiseLike<T>, root?: string): Promise<T>;
