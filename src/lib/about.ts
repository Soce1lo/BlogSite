import type about from "../data/about.json";

export type AboutContent = typeof about;

const aboutRoutes = {
  blog: { pages: "blog/", microlight: "/blog/" },
  notes: { pages: "notes/", microlight: "/notes/" },
  projects: { pages: "projects/", microlight: "/projects/" },
  rss: { pages: "rss.xml", microlight: "/index.xml" },
};

export function aboutRoute(link: string) {
  if (!Object.hasOwn(aboutRoutes, link)) {
    throw new Error(`关于页包含未知链接：${link}`);
  }
  return aboutRoutes[link as keyof typeof aboutRoutes];
}
