/** Label colours: dot colour + chip classes through theme-independent pairs that read in light and dark. */
export const LABEL_COLORS = [
  { key: "blue", dot: "#3b82f6" },
  { key: "green", dot: "#22a35a" },
  { key: "amber", dot: "#e8a10c" },
  { key: "red", dot: "#e5484d" },
  { key: "purple", dot: "#8e4ec6" },
  { key: "pink", dot: "#d6409f" },
  { key: "teal", dot: "#12a594" },
  { key: "gray", dot: "#8b8d98" },
] as const;

export function labelDot(color: string) {
  return LABEL_COLORS.find((c) => c.key === color)?.dot ?? "#3b82f6";
}
