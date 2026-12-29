import type { Browser, BrowserContext, BrowserType } from "playwright-core";

export function isChromiumDisconnect(error: unknown): boolean;

export interface ChromiumAttempt {
  readonly runId: string;
  readonly attempt: 1 | 2;
}

export function withChromium<T>(
  chromium: BrowserType, project: "blogsite" | "plugin-fixture",
  exercise: (browser: Browser, observe: (context: BrowserContext) => void, info: ChromiumAttempt) => Promise<T>,
  signal?: AbortSignal,
  options?: { retry?: boolean; onAttempt?: (info: ChromiumAttempt) => void },
): Promise<T>;
