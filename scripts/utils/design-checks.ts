import { breakpoints } from "../../publisher/site/breakpoints";

export const screens = [
  { name: "desktop", width: 1440, height: 920 },
  { name: "tablet", width: 834, height: 1112 },
  { name: "mobile", width: 390, height: 844 },
];
export const boundaries = [320, ...Object.values(breakpoints).flatMap((limit) => [limit, limit + 1])];

// The site map is generated locally from listed routes. Never resolve arbitrary user URLs.
export function reviewPath(route: string, base: string, sitemap: string) {
  if (!/^\/(?:[a-zA-Z0-9_-]+\/)*$/u.test(route)) throw new Error("请输入站内目录路径");
  const url = new URL(route.slice(1), base);
  if (!sitemap.includes(`<loc>${url.href}</loc>`)) throw new Error("站点地图未列出此路径");
  return url.pathname;
}

export interface Geometry {
  width: number;
  overflow: number;
  columns: number;
  menu: boolean;
  focused: boolean;
  scrollY: number;
  monthStrip?: { visible: number; overflow: number };
  placeholder?: { text: string; surface: string; opacity: number };
  home?: { intro: number; domains: number; domainCount: number; subtitle: boolean };
  outline?: boolean;
  headings: number;
  collisions: string[];
  clipped: string[];
  targets: string[];
  titleSize: number;
  textSize: number;
  readingWidth: number;
  inset: number;
}

function hintContrast({ text, surface, opacity }: NonNullable<Geometry["placeholder"]>) {
  const luminance = (color: string) => {
    const rgb = /^rgb\((\d+), (\d+), (\d+)\)$/u.exec(color);
    if (!rgb) return NaN;
    const channels = rgb.slice(1).map(c => Number(c) / 255)
      .map(c => c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
    return channels[0] * 0.2126 + channels[1] * 0.7152 + channels[2] * 0.0722;
  };
  const a = luminance(text), b = luminance(surface);
  return opacity === 1 ? (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05) : NaN;
}

export function layoutIssues(sample: Geometry) {
  const compact = sample.width <= breakpoints.compact;
  const tablet = sample.width <= breakpoints.tablet;
  const columns = sample.focused ? (tablet ? 1 : 2) : compact ? 1 : tablet ? 2 : 3;
  const issues: string[] = [];
  if (sample.focused && sample.scrollY > 1) issues.push("页首进入专注模式时意外滚动");
  if (sample.placeholder && !(hintContrast(sample.placeholder) >= 4.5)) issues.push("搜索提示对比度不足或无法核实");
  if (sample.overflow > 1) issues.push(`页面横向溢出 ${sample.overflow}px`);
  if (compact && sample.monthStrip && sample.monthStrip.visible <= 4 && sample.monthStrip.overflow > 1) {
    issues.push("四个月以内的月份导航不应横向滚动");
  }
  if (sample.columns !== columns || sample.menu !== (compact && !sample.focused)) issues.push("分栏或菜单与断点不符");
  if (sample.home) {
    const stacked = sample.width <= breakpoints.stacked;
    const domainColumns = stacked && sample.home.domainCount !== 3 ? 2 : 3;
    if (sample.home.intro !== (stacked ? 1 : 2) || sample.home.domains !== domainColumns) {
      issues.push("当前关注或星域列数与断点不符");
    }
    if (sample.home.subtitle !== (sample.width > breakpoints.narrow)) issues.push("站点副标题与断点不符");
  }
  if (sample.outline !== undefined && sample.outline !== tablet) issues.push("正文目录按钮与断点不符");
  if (sample.headings !== 1) issues.push("检查主标题数量");
  if (sample.readingWidth && sample.titleSize <= sample.textSize) issues.push("标题与正文层级不清");
  if (sample.readingWidth > 41 * sample.textSize) issues.push("正文行宽过长");
  if (sample.inset < 15) issues.push("主栏距屏边不足");
  for (const selector of sample.collisions) issues.push("元素重叠 " + selector);
  for (const selector of sample.clipped) issues.push("容器溢出 " + selector);
  for (const selector of sample.targets) issues.push("主要按钮热区不足 " + selector);
  return issues;
}
