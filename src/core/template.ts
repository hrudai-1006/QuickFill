import type { Rule } from "./types";

const PLACEHOLDER_REGEX = /\{\{\s*([a-zA-Z0-9_.-]+)\s*\}\}/g;
const MAX_DEPTH = 12;

export function extractTemplateKeys(template: string): string[] {
  if (!template) return [];
  const keys: string[] = [];
  const seen = new Set<string>();
  const regex = new RegExp(PLACEHOLDER_REGEX.source, "g");
  let match: RegExpExecArray | null;
  while ((match = regex.exec(template)) !== null) {
    const key = match[1];
    if (key && !seen.has(key)) {
      seen.add(key);
      keys.push(key);
    }
  }
  return keys;
}

function buildRuleLookup(rules: readonly Rule[]): Map<string, Rule> {
  const map = new Map<string, Rule>();
  for (const rule of rules) {
    if (!map.has(rule.key)) {
      map.set(rule.key, rule);
    }
  }
  return map;
}

function resolveRecursive(
  template: string,
  lookup: Map<string, Rule>,
  visited: Set<string>,
  depth: number
): string {
  if (!template || depth > MAX_DEPTH) return "";
  if (!template.includes("{{")) return template;

  let hadEmptyReplacement = false;
  const replaced = template.replace(PLACEHOLDER_REGEX, (_full, rawKey: string) => {
    const key = rawKey.trim();
    if (!key || visited.has(key)) {
      hadEmptyReplacement = true;
      return "";
    }
    const target = lookup.get(key);
    if (!target || !target.value) {
      hadEmptyReplacement = true;
      return "";
    }
    const nextVisited = new Set(visited);
    nextVisited.add(key);
    const resolved = resolveRecursive(target.value, lookup, nextVisited, depth + 1);
    if (!resolved) {
      hadEmptyReplacement = true;
    }
    return resolved;
  });

  if (hadEmptyReplacement) {
    return replaced.replace(/[^\S\r\n]{2,}/g, " ").trim();
  }
  return replaced;
}

/**
 * Resolves `{{key}}` template placeholders using values from `rules`.
 * Protects against cycles and cleans redundant whitespace when placeholders are empty.
 */
export function resolveTemplate(
  template: string,
  rules: readonly Rule[],
  selfKey?: string
): string {
  if (!template) return "";
  const lookup = buildRuleLookup(rules);
  const visited = new Set<string>();
  if (selfKey) {
    visited.add(selfKey);
  }
  return resolveRecursive(template, lookup, visited, 0);
}

export function resolveRuleValue(rule: Rule, rules: readonly Rule[]): string {
  return resolveTemplate(rule.value, rules, rule.key);
}

export function validateTemplate(
  selfKey: string,
  template: string,
  rules: readonly Rule[]
): { missingKeys: string[]; hasCycle: boolean } {
  const lookup = buildRuleLookup(rules);
  const keys = extractTemplateKeys(template);
  const missingKeys = keys.filter((k) => k !== selfKey && !lookup.has(k));

  let hasCycle = false;
  const checkCycle = (expr: string, stack: Set<string>) => {
    if (hasCycle) return;
    for (const ref of extractTemplateKeys(expr)) {
      if (ref === selfKey || stack.has(ref)) {
        hasCycle = true;
        return;
      }
      const nextRule = lookup.get(ref);
      if (nextRule && nextRule.value.includes("{{")) {
        const nextStack = new Set(stack);
        nextStack.add(ref);
        checkCycle(nextRule.value, nextStack);
      }
    }
  };

  checkCycle(template, new Set(selfKey ? [selfKey] : []));
  return { missingKeys, hasCycle };
}
