// What agents wrote. It becomes React elements and never HTML, so a tag in it is shown as it was typed.
// ponytail: no tables, no `_` for emphasis, no reference links: those show as text. Use a library if agents need them.
import type { ReactNode } from "react";

import { Icon } from "./icon.tsx";

/** A link only opens another `https:` page. Any other address is no link. */
export const isWebAddress = (url: string | undefined): url is string =>
  url !== undefined && URL.canParse(url) && new URL(url).protocol === "https:";

// An address may have brackets, in pairs: https://en.wikipedia.org/wiki/Bun_(disambiguation)
const INLINE =
  /(?<ticks>`+)(?<code>[^`]|[^`].*?[^`])\k<ticks>(?!`)|\*\*(?<strong>\S|\S.*?\S)\*\*|\*(?<em>[^\s*]|[^\s*][^*]*?[^\s*])\*|\[(?<label>[^\]]+)\]\((?<href>(?:[^()\s]|\([^()\s]*\))+)\)|(?<url>https:\/\/(?:[^\s<>"'`()]|\([^\s<>"'`()]*\))*(?:[^\s<>"'`()\].,;:!?*]|\([^\s<>"'`()]*\)))/gs;

function inline(text: string, isInLink = false): ReactNode[] {
  const parts: ReactNode[] = [];
  let end = 0;
  for (const m of text.matchAll(INLINE)) {
    const { code, strong, em, label, href, url } = m.groups ?? {};
    if (m.index > end) parts.push(text.slice(end, m.index));
    end = m.index + m[0].length;
    const key = m.index;
    const address = href ?? url;
    if (code !== undefined) parts.push(<code key={key}>{code}</code>);
    else if (strong !== undefined) parts.push(<strong key={key}>{inline(strong, isInLink)}</strong>);
    else if (em !== undefined) parts.push(<em key={key}>{inline(em, isInLink)}</em>);
    else if (!isInLink && isWebAddress(address))
      parts.push(
        <a key={key} href={address} target="_blank" rel="noreferrer">
          {label === undefined ? address : inline(label, true)}
        </a>,
      );
    else parts.push(m[0]);
  }
  parts.push(text.slice(end));
  return parts;
}

const Ticked = ({ isDone, children }: { isDone: boolean; children: ReactNode }) => (
  <>
    <Icon name={isDone ? "check" : "clock"} />
    <div>
      <span className="sr">{isDone ? "Done: " : "Not yet: "}</span>
      {children}
    </div>
  </>
);

const FENCE = /^\s*(`{3,}|~{3,})/;
const HEADING = /^(#{1,6})\s+(.*?)\s*#*$/;
const ITEM = /^(\s*)([-*+]|\d{1,9}[.)])\s+(.*)$/;
const isBlank = (line: string | undefined) => line === undefined || !line.trim();
const startsBlock = (line: string) => FENCE.test(line) || HEADING.test(line) || ITEM.test(line) || line.startsWith(">");

/** Quotes and lists in each other, further than anyone reads. Without an end, React would give up on the whole page. */
const MAX_DEPTH = 20;

function blocks(lines: string[], depth = 0): ReactNode[] {
  if (depth > MAX_DEPTH) return [<p key="deep">{lines.join("\n")}</p>];
  const out: ReactNode[] = [];
  let at = 0;
  /** The lines from here on as long as this holds. */
  const take = (hold: (line: string, i: number) => boolean) => {
    const from = at;
    while (at < lines.length && hold(lines[at]!, at)) at++;
    return lines.slice(from, at);
  };
  while (at < lines.length) {
    const key = at;
    const line = lines[at]!;
    const fence = FENCE.exec(line)?.[1];
    const [, marks = "", heading] = HEADING.exec(line) ?? [];
    const item = ITEM.exec(line);
    if (isBlank(line)) at++;
    else if (fence) {
      at++;
      const code = take((l) => !l.trim().startsWith(fence));
      at++;
      out.push(<pre key={key}>{code.join("\n")}</pre>);
    } else if (heading !== undefined) {
      at++;
      // app.css makes them larger in a document, where they are its sections.
      if (marks.length <= 2) out.push(<h2 key={key}>{inline(heading)}</h2>);
      else out.push(<h3 key={key}>{inline(heading)}</h3>);
    } else if (line.startsWith(">")) {
      const quoted = take((l) => l.startsWith(">")).map((l) => l.replace(/^> ?/, ""));
      out.push(<blockquote key={key}>{blocks(quoted, depth + 1)}</blockquote>);
    } else if (item) {
      const indent = item[1]!.length;
      const isNumbered = /\d/.test(item[2]!);
      const items: ReactNode[] = [];
      for (let next = item; at < lines.length;) {
        const itemKey = at;
        const first = next[3]!;
        at++;
        // What belongs to the item is indented more than its mark, or goes on right below it.
        const rest = take((l, i) =>
          isBlank(l)
            ? !isBlank(lines[i + 1]) && /^\s*/.exec(lines[i + 1]!)![0].length > indent
            : /^\s*/.exec(l)![0].length > indent || (!isBlank(lines[i - 1]) && !startsBlock(l)),
        );
        const margin = Math.min(...rest.filter((l) => !isBlank(l)).map((l) => /^\s*/.exec(l)![0].length));
        const inner = rest.map((l) => l.slice(margin));
        const done = /^\[([ xX])\]\s+(.*)$/.exec(first);
        const isPlain = inner.every((l) => !isBlank(l) && !startsBlock(l));
        const text = done?.[2] ?? first;
        const said = isPlain ? inline([text, ...inner].join("\n")) : blocks([text, ...inner], depth + 1);
        items.push(
          <li key={itemKey} className={done ? (done[1] === " " ? "check" : "check is-done") : undefined}>
            {done ? <Ticked isDone={done[1] !== " "}>{said}</Ticked> : said}
          </li>,
        );
        const blank = isBlank(lines[at]) ? 1 : 0;
        const following = ITEM.exec(lines[at + blank] ?? "");
        if (!following || following[1]!.length !== indent || /\d/.test(following[2]!) !== isNumbered) break;
        at += blank;
        next = following;
      }
      const start = Number.parseInt(item[2]!, 10);
      out.push(
        isNumbered ? (
          <ol key={key} start={start}>
            {items}
          </ol>
        ) : (
          <ul key={key}>{items}</ul>
        ),
      );
    } else {
      at++;
      out.push(<p key={key}>{inline([line, ...take((l) => !isBlank(l) && !startsBlock(l))].join("\n"))}</p>);
    }
  }
  return out;
}

const linesOf = (text: string) => text.replace(/\r\n?/g, "\n").replaceAll("\t", "    ").split("\n");

export function Markdown({ children }: { children: string }) {
  const all = blocks(linesOf(children));
  return all.length ? <div className="md">{all}</div> : null;
}

/** Its first line as the heading of a message, and the rest below it. */
export function Led({ children }: { children: string }) {
  const [first = "", ...rest] = linesOf(children.trim());
  if (startsBlock(first)) return <Markdown>{children}</Markdown>;
  return (
    <>
      <h2 className="heading">{inline(first.replace(/([^.])\.$/, "$1"))}</h2>
      <Markdown>{rest.join("\n")}</Markdown>
    </>
  );
}
