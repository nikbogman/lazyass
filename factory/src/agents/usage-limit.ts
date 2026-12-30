// Whether an agent stopped at a usage limit, and when to try again.

// The messages are those of https://code.claude.com/docs/en/errors#youve-hit-your-session-limit (2026-12-27):
//   You've hit your session limit · resets 3:45pm
//   You've hit your weekly limit · resets Mon 12:00am
// NOT confirmed against a real limited `claude -p` run: that the message is the JSON `result`, the date and
// "(Time/Zone)" forms, and the older "usage limit reached|<unix seconds>". Spend limits need the user, so they fail.
const LIMIT =
  /^\s*(?:You['’]ve hit your (?:(?:session|weekly|usage|Opus|Sonnet|Haiku|Fable) )?limit\b|Claude AI usage limit reached)/i;
const RESETS =
  /resets\s+(?:at\s+)?(?:(sun|mon|tue|wed|thu|fri|sat)[a-z]*,?\s+|(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\s+(\d{1,2}),?\s+(?:at\s+)?)?(\d{1,2})(?::(\d\d))?\s*([ap])m(?:\s*\(([^)]+)\))?/i;
const RETRY = 30 * 60_000;

/** A wall clock time in a zone, as an instant. */
function instant(wall: number, zone: string): number {
  const format = new Intl.DateTimeFormat("en-US", {
    timeZone: zone,
    hourCycle: "h23",
    year: "numeric",
    month: "numeric",
    day: "numeric",
    hour: "numeric",
    minute: "numeric",
  });
  const shown = (t: number) => {
    const p = Object.fromEntries(format.formatToParts(t).map((x) => [x.type, Number(x.value)]));
    return Date.UTC(p.year!, p.month! - 1, p.day, p.hour, p.minute);
  };
  const guess = wall - (shown(wall) - wall);
  return wall - (shown(guess) - guess); // twice, for a change of summer time in between
}

/** Nothing: not a usage limit. Otherwise when to try again. */
export function usageLimit(text: string, now = Date.now()): number | undefined {
  if (!LIMIT.test(text)) return;
  const epoch = /limit reached\|(\d{10})\b/.exec(text)?.[1];
  if (epoch) return Math.max(Number(epoch) * 1000, now + 60_000);
  const m = RESETS.exec(text);
  if (!m) return now + RETRY;
  const [, weekday, month, date, hour, minute, half, zone] = m;
  const tz = zone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  const hours = (Number(hour) % 12) + (half!.toLowerCase() === "p" ? 12 : 0);
  try {
    const today = new Date(now);
    for (let i = -2; i < 370; i++) {
      const day = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate() + i));
      const name = day.toUTCString().toLowerCase(); // "mon, 28 dec 2026 ..."
      if (weekday && !name.startsWith(weekday.toLowerCase())) continue;
      if (month && !(name.slice(8, 11) === month.toLowerCase() && day.getUTCDate() === Number(date))) continue;
      const at = instant(day.getTime() + (hours * 60 + Number(minute ?? 0)) * 60_000, tz);
      // Just past is this reset, not the one a day or a week later.
      if (at >= now - 10 * 60_000) return Math.max(at, now + 60_000);
    }
  } catch {
    // an unknown time zone
  }
  return now + RETRY;
}
