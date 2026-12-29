export class DesktopStop extends Error {
  readonly code: string;
  readonly runId?: string;
}

export function desktopRoot(): string;
export function desktopStatus(root?: string): Promise<
  { state: "idle" } |
  { state: "active"; runId: string; project: "blogsite" | "plugin-fixture" | "push"; pid: number } |
  { state: "blocked"; runId: string; project: "push"; pid: number; reason: "DESKTOP_OWNER_LOST"; cleaned: false }
>;
export function requireIdleDesktop(root?: string): Promise<void>;
export function withDesktopPush<T>(work: () => T | PromiseLike<T>, root?: string): Promise<T>;
