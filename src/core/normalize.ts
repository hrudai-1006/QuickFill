const AUTOCOMPLETE_IGNORED = new Set([
  "",
  "off",
  "on",
  "nope",
  "false",
  "shipping",
  "billing",
  "home",
  "work",
  "mobile",
  "fax",
  "pager"
]);

/**
 * Normalizes form field text and keywords consistently:
 * strips "(required)" and "*", splits camelCase and snake_case,
 * lowercases, strips punctuation, and collapses whitespace.
 */
export function normalizeText(input: string): string {
  if (!input) return "";

  const cleaned = input
    .replace(/\(\s*required\s*\)/gi, " ")
    .replace(/\*/g, " ")
    // Split camelCase and PascalCase acronyms before lowercasing
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    // Split snake_case and punctuation into spaces
    .replace(/[_/\\\-.,:;!?'"()[\]{}<>|@#$%^&+=~`]+/g, " ")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();

  return cleaned;
}

export function tokenize(normalized: string): string[] {
  if (!normalized) return [];
  return normalized.split(" ").filter(Boolean);
}

/**
 * Checks if `needleWords` appears as a contiguous word sequence inside `haystackWords`.
 */
export function containsWordSequence(
  haystackWords: readonly string[],
  needleWords: readonly string[]
): boolean {
  if (needleWords.length === 0 || haystackWords.length < needleWords.length) {
    return false;
  }

  const limit = haystackWords.length - needleWords.length;
  for (let i = 0; i <= limit; i++) {
    let matched = true;
    for (let j = 0; j < needleWords.length; j++) {
      if (haystackWords[i + j] !== needleWords[j]) {
        matched = false;
        break;
      }
    }
    if (matched) return true;
  }
  return false;
}

/**
 * Computes Levenshtein edit distance between two strings.
 */
export function levenshtein(a: string, b: string): number {
  if (a === b) return 0;
  if (a.length === 0) return b.length;
  if (b.length === 0) return a.length;

  let prev = new Array<number>(b.length + 1);
  let curr = new Array<number>(b.length + 1);

  for (let j = 0; j <= b.length; j++) {
    prev[j] = j;
  }

  for (let i = 1; i <= a.length; i++) {
    curr[0] = i;
    const ca = a.charCodeAt(i - 1);
    for (let j = 1; j <= b.length; j++) {
      const cost = ca === b.charCodeAt(j - 1) ? 0 : 1;
      const del = (prev[j] ?? 0) + 1;
      const ins = (curr[j - 1] ?? 0) + 1;
      const sub = (prev[j - 1] ?? 0) + cost;
      curr[j] = Math.min(del, ins, sub);
    }
    const tmp = prev;
    prev = curr;
    curr = tmp;
  }

  return prev[b.length] ?? 0;
}

/**
 * Parses an HTML `autocomplete` attribute into semantic field tokens,
 * stripping section prefixes (e.g. "section-home") and contact hints ("shipping").
 */
export function parseAutocompleteTokens(raw: string): string[] {
  if (!raw) return [];
  const rawTokens = raw.trim().toLowerCase().split(/\s+/);
  const semantic: string[] = [];

  for (const token of rawTokens) {
    if (!token || AUTOCOMPLETE_IGNORED.has(token)) continue;
    if (token.startsWith("section-")) continue;
    semantic.push(token);
  }

  return semantic;
}
