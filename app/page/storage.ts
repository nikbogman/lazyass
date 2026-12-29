// What the user typed, kept in this browser so that a reload doesn't lose it.
import { useState } from "react";

import type { Check } from "../../factory/src/guards.ts";

function parsed<T>(text: string | null, is: Check<T>): T | undefined {
  try {
    const value: unknown = JSON.parse(text ?? "null");
    return is(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

/** Every value whose key starts with `prefix`. */
export function allStored<T>(prefix: string, is: Check<T>): T[] {
  try {
    const keys = Object.keys(localStorage).filter((key) => key.startsWith(prefix));
    return keys.flatMap((key) => parsed(localStorage.getItem(key), is) ?? []);
  } catch {
    return []; // the browser allows no storage
  }
}

/** Without a value it is removed. */
export function store(key: string, value?: unknown) {
  try {
    if (value === undefined) localStorage.removeItem(key);
    else localStorage.setItem(key, JSON.stringify(value));
  } catch (e) {
    console.warn(e); // full, or not allowed: then only this page knows it
  }
}

function stored<T>(key: string, is: Check<T>): T | undefined {
  try {
    return parsed(localStorage.getItem(key), is);
  } catch {
    return undefined;
  }
}

/** Like `useState`, but it is still there after a reload. The key must stay the same. */
export function useStored<T>(key: string, is: Check<T>, initial: T): [T, (value: T) => void] {
  const [value, setValue] = useState(() => stored(key, is) ?? initial);
  const set = (next: T) => {
    setValue(next);
    store(key, next === initial ? undefined : next);
  };
  return [value, set];
}
