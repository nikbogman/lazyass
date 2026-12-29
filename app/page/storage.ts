// What the user typed, kept in this browser so that a reload doesn't lose it.
import { useEffect, useState, useSyncExternalStore } from "react";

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

const readers = new Set<(key: string, value: unknown) => void>();

/** Without a value it is removed. False: only this page knows it. */
export function store(key: string, value?: unknown): boolean {
  for (const changed of readers) changed(key, value);
  try {
    if (value === undefined) localStorage.removeItem(key);
    else localStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch (e) {
    console.warn(e); // full, or not allowed
    return false;
  }
}

/** Removes it only if it still is `value`: something else may have been typed since, here or in another tab. */
export function forget(key: string, value: unknown) {
  try {
    if (localStorage.getItem(key) !== JSON.stringify(value)) return;
  } catch {
    // the browser allows no storage
  }
  store(key);
}

export function stored<T>(key: string, is: Check<T>): T | undefined {
  try {
    return parsed(localStorage.getItem(key), is);
  } catch {
    return undefined;
  }
}

/**
 * Like `useState`, but it is still there after a reload. The key and `initial` must stay the same. The last function
 * is for when it was sent: it starts anew, and leaves what another tab has stored.
 */
export function useStored<T>(key: string, is: Check<T>, initial: T): [T, (value: T) => void, () => void] {
  const [value, setValue] = useState(() => stored(key, is) ?? initial);
  useEffect(() => {
    const changed = (k: string, v: unknown) => {
      if (k === key) setValue(is(v) ? v : initial);
    };
    readers.add(changed);
    return () => void readers.delete(changed);
  }, [key, is, initial]);
  const set = (next: T) => {
    setValue(next);
    store(key, next === initial ? undefined : next);
  };
  const clear = () => {
    setValue(initial);
    forget(key, value);
  };
  return [value, set, clear];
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
