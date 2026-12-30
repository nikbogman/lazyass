// What the browser server is given, and the tools it offers to the Verifier.

/** `hosts`: what the app may reach besides itself. `shots` and `profile` are folders. */
export type Options = { url: string; hosts: string[]; shots: string; profile: string };

const text = { type: "string" };
const number = { type: "integer" };
const flag = { type: "boolean" };
export const KEYS: Record<string, [code: string, vk: number, typed?: string]> = {
  ArrowUp: ["ArrowUp", 38],
  ArrowDown: ["ArrowDown", 40],
  ArrowLeft: ["ArrowLeft", 37],
  ArrowRight: ["ArrowRight", 39],
  Enter: ["Enter", 13, "\r"],
  Escape: ["Escape", 27],
  Tab: ["Tab", 9],
  Backspace: ["Backspace", 8],
  Delete: ["Delete", 46],
  Space: ["Space", 32, " "],
  Home: ["Home", 36],
  End: ["End", 35],
  PageUp: ["PageUp", 33],
  PageDown: ["PageDown", 34],
};

const tool = (name: string, description: string, properties: object, required: string[]) => ({
  name,
  description,
  inputSchema: { type: "object", properties, required, additionalProperties: false },
});

export const TOOLS = [
  tool(
    "open",
    "Opens a path of the app on a screen. Each screen name has its own cookies and size (default 1280x720; a phone is about 390x844 with touch, a TV 1920x1080). Returns the page.",
    {
      screen: text,
      path: { type: "string", description: 'Starts with "/". Never a full URL.' },
      width: number,
      height: number,
      touch: flag,
    },
    ["screen", "path"],
  ),
  tool(
    "look",
    "The page as a text outline, with a [ref=..] for what can be acted on. `from` skips lines of a long page.",
    { screen: text, from: number },
    ["screen"],
  ),
  tool("click", "Clicks or taps an element.", { screen: text, ref: text }, ["screen", "ref"]),
  tool(
    "type",
    "Replaces the text of a field. `submit` presses Enter after it.",
    { screen: text, ref: text, text, submit: flag },
    ["screen", "ref", "text"],
  ),
  tool(
    "press",
    "Presses a key, as on a keyboard or TV remote.",
    { screen: text, key: { type: "string", enum: Object.keys(KEYS) } },
    ["screen", "key"],
  ),
  tool(
    "wait",
    "Waits until a text shows on the page, or with `gone` until it no longer does.",
    { screen: text, text, gone: flag, seconds: number },
    ["screen", "text"],
  ),
  tool("screenshot", "Saves a picture of the screen under a short name, and shows it.", { screen: text, name: text }, [
    "screen",
    "name",
  ]),
  tool("problems", "Console errors and failed requests since the last call.", {}, []),
];
