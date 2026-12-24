import { Array as Arr, Order, String as Str, pipe } from "effect";

export const BASE_API_URL = "https://metaforge.app/api/arc-raiders";

/**
 * Parses the message parameters into a formatted string
 * @param params - The parameters to parse
 * @returns The formatted string
 */
export const parseMessageParams = (params: string[]) =>
  pipe(
    params,
    Arr.flatMap((param) => {
      const trimmed = Str.trim(param);

      return trimmed ? [trimmed] : [];
    }),
    Arr.join(" "),
  );

/**
 * Formats milliseconds as a human-readable duration string (e.g. "45m", "2h 30m")
 */
export const formatMinutes = (ms: number): string => {
  const minutes = Math.floor(ms / 60_000);

  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  const mins = minutes % 60;

  return mins > 0 ? `${hours}h ${mins}m` : `${hours}h`;
};

/** Normalize for matching: lowercase, no spaces */
export const normalize = (s: string) =>
  pipe(s, Str.toLowerCase, Str.replace(/\s/g, ""));

/** Normalize for a remote text search, which matches the words as written: lowercase, single spaces */
export const searchText = (s: string) =>
  pipe(s, Str.toLowerCase, Str.trim, Str.replace(/\s+/g, " "));

/** Transforms a string into a slug: lowercase, no spaces, hyphens instead of spaces */
export const slugify = (s: string) =>
  pipe(
    s,
    Str.toLowerCase,
    Str.trim,
    Str.replace(/[^\w\s-]/g, ""),
    Str.replace(/[\s_]+/g, "-"),
    Str.replace(/--+/g, "-"),
    Str.replace(/^-+|-+$/g, ""),
  );

/** Sorts an array of items by a given key in descending order */
export const sortByDesc = <T>(items: readonly T[], key: (item: T) => number) =>
  Arr.sort(items, Order.mapInput(Order.flip(Order.Number), key));
