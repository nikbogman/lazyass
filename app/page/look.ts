// Light or dark: as the device has it, or as the user chose. It is kept in the browser, the same for every tab.
import { oneOf } from "../../factory/src/guards.ts";
import { shared } from "./storage.ts";

export const LOOKS = ["device", "light", "dark"] as const;
type Look = (typeof LOOKS)[number];
const isLook = oneOf(LOOKS);

const KEY = "look";
function saved(): Look {
  try {
    const look = localStorage.getItem(KEY);
    return isLook(look) ? look : "device";
  } catch {
    return "device"; // the browser allows no storage
  }
}

const look = shared(saved());
export const useLook = look.use;

const dark = matchMedia("(prefers-color-scheme: dark)");
function show(next: Look) {
  look.set(next);
  document.documentElement.dataset.theme = next === "device" ? (dark.matches ? "dark" : "light") : next;
}

export function choose(next: Look) {
  show(next);
  try {
    localStorage.setItem(KEY, next);
  } catch (e) {
    console.warn(e); // then it lasts until a reload
  }
}

export function followLook() {
  show(look.get());
  dark.addEventListener("change", () => show(look.get()));
  // Another tab changed it.
  window.addEventListener("storage", ({ key }) => {
    if (key === KEY || key === null) show(saved());
  });
}
