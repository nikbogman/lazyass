// Checking data from outside. A `Check` is what turns `unknown` into a type.
export type Check<T> = (v: unknown) => v is T;

export const isText = (v: unknown): v is string => typeof v === "string";
export const isNumber = (v: unknown): v is number => typeof v === "number";
export const isFlag = (v: unknown): v is boolean => typeof v === "boolean";
export const isTable = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

export const oneOf =
  <T extends string>(all: readonly T[]): Check<T> =>
  (v): v is T =>
    all.some((x) => x === v);

export const maybe =
  <T>(is: Check<T>): Check<T | undefined> =>
  (v): v is T | undefined =>
    v === undefined || is(v);

export const listOf =
  <T>(is: Check<T>): Check<T[]> =>
  (v): v is T[] =>
    Array.isArray(v) && v.every((x) => is(x));

/** It doesn't compile when a field of T is left out. Fields that T doesn't have are let through. */
export const shape =
  <T extends object>(fields: { [K in keyof T]-?: Check<T[K]> }): Check<T> =>
  (v): v is T =>
    isTable(v) && Object.entries<Check<unknown>>(fields).every(([key, is]) => is(v[key]));
