// Inclusive CSS pixel limits. Native CSS variables cannot be used in media conditions.
export const breakpoints = { tablet: 1199, stacked: 950, compact: 800, narrow: 400 } as const;

export function mediaQuery(name: keyof typeof breakpoints) {
  return `(max-width: ${breakpoints[name]}px)`;
}

export function compileTheme(source: string) {
  return source.replace(/@media\s+\(--([\w-]+)\)/gu, (_, name: string) => {
    if (!Object.hasOwn(breakpoints, name)) throw new Error("未知的布局断点");
    return "@media " + mediaQuery(name as keyof typeof breakpoints);
  });
}
