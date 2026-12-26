import type { Browser, BrowserContext, BrowserType } from "playwright-core";
export function withChromium<T>(
  chromium: BrowserType, project: "blogsite" | "plugin-fixture", exercise: (browser: Browser, observe: (context: BrowserContext) => void) => Promise<T>,
  signal?: AbortSignal,
): Promise<T>;
