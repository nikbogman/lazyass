// A page as text: what is on it, with a ref for each thing that can be acted on.

const ACTABLE = new Set([
  "button",
  "link",
  "textbox",
  "searchbox",
  "checkbox",
  "radio",
  "combobox",
  "listbox",
  "option",
  "menuitem",
  "menuitemcheckbox",
  "menuitemradio",
  "tab",
  "switch",
  "slider",
  "spinbutton",
  "treeitem",
  "gridcell",
]);

export const cut = (s: string, n = 200) => (s.length > n ? s.slice(0, n) + "..." : s);
/** One short line. */
export const clean = (s: string | number | boolean | null | undefined) =>
  cut(
    String(s ?? "")
      .replace(/\s+/g, " ")
      .trim(),
  );

const statesOf = (props: Record<string, any>) => [
  ...["checked", "pressed", "expanded", "selected"]
    .filter((k) => props[k] !== undefined)
    .map((k) => `${k}=${props[k]}`),
  ...["disabled", "focused", "required"].filter((k) => props[k] === true),
  ...(props.level ? [`level=${props.level}`] : []),
];

/** `words`: all that the page says. `refs`: ref to DOM node. */
export function outlineOf(nodes: any[]) {
  const byId = new Map<string, any>(nodes.map((n) => [n.nodeId, n]));
  const lines: string[] = [];
  const words: string[] = [];
  const refs = new Map<string, number>();
  const walk = (n: any, depth: number, above: string) => {
    const role = n.role?.value;
    if (role === "InlineTextBox" || role === "LineBreak") return;
    const goOn = (next: number, name: string) => {
      for (const c of n.childIds ?? []) if (byId.has(c)) walk(byId.get(c), next, name);
    };
    if (n.ignored) return goOn(depth, above);
    const props = Object.fromEntries((n.properties ?? []).map((p: any) => [p.name, p.value?.value]));
    const label = clean(n.name?.value);
    const value = clean(n.value?.value);
    words.push(label, value);
    const isRoot = role === "RootWebArea";
    const actable = !isRoot && n.backendDOMNodeId !== undefined && (ACTABLE.has(role) || props.focusable === true);
    const plain =
      isRoot || role === "generic" || role === "none" || (role === "StaticText" && (!label || above.includes(label)));
    if (plain && !actable) return goOn(depth, above);
    const ref = actable ? `e${n.backendDOMNodeId}` : undefined;
    if (ref) refs.set(ref, n.backendDOMNodeId);
    const parts = [
      role === "StaticText" ? "text" : role,
      label && JSON.stringify(label),
      value && `value=${JSON.stringify(value)}`,
      ...statesOf(props),
      ref && `[ref=${ref}]`,
    ];
    lines.push("  ".repeat(Math.min(depth, 8)) + parts.filter(Boolean).join(" "));
    goOn(depth + 1, label);
  };
  if (nodes[0]) walk(nodes[0], 0, "");
  return { lines, words: words.join(" "), refs, title: clean(nodes[0]?.name?.value) };
}
