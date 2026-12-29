// What the user typed, kept in this tab so that a reload doesn't lose it. Each tab has its own, so none can take the text
// of another. A duplicated tab starts with a copy: what is in it has its `id` already, so it can't be sent twice.
import { useState, useSyncExternalStore } from "react";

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
    const keys = Object.keys(sessionStorage).filter((key) => key.startsWith(prefix));
    return keys.flatMap((key) => parsed(sessionStorage.getItem(key), is) ?? []);
  } catch {
    return []; // the browser allows no storage
  }
}

/** Without a value it is removed. False: only this page knows it. */
export function store(key: string, value?: unknown): boolean {
  try {
    if (value === undefined) sessionStorage.removeItem(key);
    else sessionStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch (e) {
    console.warn(e); // full, or not allowed
    return false;
  }
}

export function stored<T>(key: string, is: Check<T>): T | undefined {
  try {
    return parsed(sessionStorage.getItem(key), is);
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

/** A value of this page, the same on every screen. */
export function shared<T>(first: T) {
  let value = first;
  const listeners = new Set<() => void>();
  const subscribe = (changed: () => void) => {
    listeners.add(changed);
    return () => void listeners.delete(changed);
  };
  const get = () => value;
  const set = (next: T) => {
    value = next;
    for (const changed of listeners) changed();
  };
  return { get, set, use: () => useSyncExternalStore(subscribe, get) };
}
