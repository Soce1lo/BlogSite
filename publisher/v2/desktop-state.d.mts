export class DesktopStop extends Error {
  readonly code: string;
  readonly runId?: string;
}

export function desktopMessage(code: string, project?: string): string;
export function desktopRoot(): string;
export function desktopStatus(root?: string): Promise<
  { state: "idle" } |
  { state: "active"; runId: string; project: "blogsite" | "plugin-fixture" | "push"; pid: number } |
  { state: "blocked"; runId: string; project: "push"; pid: number; reason: "DESKTOP_OWNER_LOST"; cleaned: false }
>;
export function requireIdleDesktop(root?: string): Promise<void>;
