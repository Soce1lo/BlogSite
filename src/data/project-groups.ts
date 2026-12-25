// Stable group identifiers preserve existing /projects/#project-group-* links.
export const projectGroups = [
  { id: "programming", label: "C 编程与软件设计", topics: ["C", "Algorithms", "Design Patterns"] },
  { id: "embedded-systems", label: "嵌入式与系统实验", topics: ["嵌入式与系统实验"] },
  { id: "investment", label: "投资学习", topics: ["投资学习"] },
];

export function groupProjects<T>(entries: T[], topic: (entry: T) => string | undefined) {
  const groups = projectGroups.map((group) => ({ ...group, entries: [] as T[] }));
  const other = { id: "other", label: "其他项目", entries: [] as T[] };
  for (const entry of entries) {
    const name = topic(entry);
    const group = groups.find(({ topics }) => name && topics.includes(name)) ?? other;
    group.entries.push(entry);
  }
  return [...groups, other].filter((group) => group.entries.length > 0);
}
