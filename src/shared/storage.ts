import { DEFAULT_SETTINGS, createDefaultRules } from "../core/defaults";
import type { FillLogEntry, Rule, Settings } from "../core/types";

export const STORAGE_KEYS = {
  rules: "rules",
  settings: "settings",
  fillLog: "fillLog",
  tabLogs: "tabLogs",
  seededBuiltinIds: "seededBuiltinIds"
} as const;

export type TabLogRecord = {
  hostname: string;
  entries: FillLogEntry[];
  updatedAt: number;
};

export type TabLogMap = Record<string, TabLogRecord>;

function sanitizeSettings(raw: unknown): Settings {
  if (!raw || typeof raw !== "object") {
    return { ...DEFAULT_SETTINGS };
  }
  const obj = raw as Partial<Settings>;
  const autoThreshold =
    typeof obj.autoThreshold === "number" &&
    obj.autoThreshold >= 0.1 &&
    obj.autoThreshold <= 1
      ? obj.autoThreshold
      : DEFAULT_SETTINGS.autoThreshold;
  const rawSuggest =
    typeof obj.suggestThreshold === "number" &&
    obj.suggestThreshold >= 0.05 &&
    obj.suggestThreshold <= 1
      ? obj.suggestThreshold
      : DEFAULT_SETTINGS.suggestThreshold;

  return {
    mode: obj.mode === "manual" ? "manual" : "auto",
    autoThreshold,
    suggestThreshold: Math.min(rawSuggest, autoThreshold),
    disabledSites: Array.isArray(obj.disabledSites)
      ? obj.disabledSites.filter((s): s is string => typeof s === "string" && s.length > 0)
      : [],
    logLimit:
      typeof obj.logLimit === "number" && obj.logLimit >= 1
        ? Math.round(obj.logLimit)
        : DEFAULT_SETTINGS.logLimit
  };
}

function sanitizeRule(raw: unknown): Rule | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Partial<Rule>;
  if (typeof r.id !== "string" || typeof r.key !== "string" || typeof r.label !== "string") {
    return null;
  }
  return {
    id: r.id,
    key: r.key,
    label: r.label,
    value: typeof r.value === "string" ? r.value : "",
    keywords: Array.isArray(r.keywords)
      ? r.keywords.filter((k): k is string => typeof k === "string")
      : [],
    negativeKeywords: Array.isArray(r.negativeKeywords)
      ? r.negativeKeywords.filter((k): k is string => typeof k === "string")
      : [],
    autocompleteTokens: Array.isArray(r.autocompleteTokens)
      ? r.autocompleteTokens.filter((k): k is string => typeof k === "string")
      : [],
    inputTypes: Array.isArray(r.inputTypes)
      ? r.inputTypes.filter((k): k is string => typeof k === "string")
      : [],
    enabled: typeof r.enabled === "boolean" ? r.enabled : true,
    builtin: Boolean(r.builtin),
    createdAt: typeof r.createdAt === "number" ? r.createdAt : Date.now()
  };
}

export async function loadRulesAndSettings(): Promise<{
  rules: Rule[];
  settings: Settings;
}> {
  const result = await chrome.storage.local.get([
    STORAGE_KEYS.rules,
    STORAGE_KEYS.settings,
    STORAGE_KEYS.seededBuiltinIds
  ]);

  const defaultRules = createDefaultRules();
  const seededIds = new Set<string>(
    Array.isArray(result[STORAGE_KEYS.seededBuiltinIds])
      ? (result[STORAGE_KEYS.seededBuiltinIds] as string[])
      : []
  );

  let rules: Rule[];
  let shouldWriteRules = false;
  let shouldWriteSeeded = false;
  const rawRules = result[STORAGE_KEYS.rules];
  if (Array.isArray(rawRules) && rawRules.length > 0) {
    rules = rawRules
      .map((item: unknown) => sanitizeRule(item))
      .filter((r): r is Rule => r !== null);
    if (rules.length === 0) {
      rules = defaultRules;
      shouldWriteRules = true;
    } else {
      const existingIds = new Set(rules.map((r) => r.id));
      const existingKeys = new Set(rules.map((r) => r.key));
      for (const def of defaultRules) {
        if (!seededIds.has(def.id)) {
          seededIds.add(def.id);
          shouldWriteSeeded = true;
          if (!existingIds.has(def.id) && !existingKeys.has(def.key)) {
            rules.push(def);
            shouldWriteRules = true;
          }
        }
      }
    }
  } else {
    rules = defaultRules;
    for (const def of defaultRules) seededIds.add(def.id);
    shouldWriteRules = true;
    shouldWriteSeeded = true;
  }

  let settings: Settings;
  let shouldWriteSettings = false;
  if (result[STORAGE_KEYS.settings]) {
    settings = sanitizeSettings(result[STORAGE_KEYS.settings]);
  } else {
    settings = { ...DEFAULT_SETTINGS };
    shouldWriteSettings = true;
  }

  if (shouldWriteRules || shouldWriteSettings || shouldWriteSeeded) {
    const patch: Record<string, unknown> = {};
    if (shouldWriteRules) patch[STORAGE_KEYS.rules] = rules;
    if (shouldWriteSettings) patch[STORAGE_KEYS.settings] = settings;
    if (shouldWriteSeeded) patch[STORAGE_KEYS.seededBuiltinIds] = Array.from(seededIds);
    await chrome.storage.local.set(patch);
  }

  return { rules, settings };
}

export async function saveRules(rules: Rule[]): Promise<void> {
  await chrome.storage.local.set({ [STORAGE_KEYS.rules]: rules });
}

export async function saveSettings(settings: Settings): Promise<void> {
  await chrome.storage.local.set({ [STORAGE_KEYS.settings]: sanitizeSettings(settings) });
}

export async function getTabLogEntries(
  tabId: number,
  expectedHostname?: string
): Promise<FillLogEntry[]> {
  const data = await chrome.storage.local.get([STORAGE_KEYS.tabLogs]);
  const map = (data[STORAGE_KEYS.tabLogs] as TabLogMap | undefined) ?? {};
  const record = map[String(tabId)];
  if (!record) return [];
  if (expectedHostname && record.hostname !== expectedHostname) {
    return [];
  }
  return record.entries;
}

export async function recordTabLogEntries(
  tabId: number,
  hostname: string,
  entries: FillLogEntry[],
  logLimit: number
): Promise<void> {
  const data = await chrome.storage.local.get([
    STORAGE_KEYS.tabLogs,
    STORAGE_KEYS.fillLog
  ]);
  const tabLogs: TabLogMap = {
    ...((data[STORAGE_KEYS.tabLogs] as TabLogMap | undefined) ?? {})
  };
  const existingRecord = tabLogs[String(tabId)];
  const mergedTabEntries = mergeTabEntries(
    existingRecord && existingRecord.hostname === hostname ? existingRecord.entries : [],
    entries
  );

  tabLogs[String(tabId)] = {
    hostname,
    entries: mergedTabEntries,
    updatedAt: Date.now()
  };

  // Keep global fillLog capped at logLimit and strictly value-free
  const existingGlobal = Array.isArray(data[STORAGE_KEYS.fillLog])
    ? (data[STORAGE_KEYS.fillLog] as FillLogEntry[])
    : [];
  const nextGlobal = [...entries, ...existingGlobal].slice(0, Math.max(1, logLimit));

  await chrome.storage.local.set({
    [STORAGE_KEYS.tabLogs]: tabLogs,
    [STORAGE_KEYS.fillLog]: nextGlobal
  });
}

function mergeTabEntries(
  existing: FillLogEntry[],
  incoming: FillLogEntry[]
): FillLogEntry[] {
  const byId = new Map<string, FillLogEntry>();
  for (const item of existing) {
    byId.set(item.id, item);
  }
  for (const item of incoming) {
    byId.set(item.id, item);
  }
  return Array.from(byId.values()).sort((a, b) => b.timestamp - a.timestamp);
}

export async function updateTabLogEntry(
  tabId: number,
  logEntryId: string,
  updater: (entry: FillLogEntry) => FillLogEntry
): Promise<void> {
  const data = await chrome.storage.local.get([STORAGE_KEYS.tabLogs]);
  const tabLogs = { ...((data[STORAGE_KEYS.tabLogs] as TabLogMap | undefined) ?? {}) };
  const record = tabLogs[String(tabId)];
  if (!record) return;
  tabLogs[String(tabId)] = {
    ...record,
    entries: record.entries.map((entry) =>
      entry.id === logEntryId ? updater(entry) : entry
    )
  };
  await chrome.storage.local.set({ [STORAGE_KEYS.tabLogs]: tabLogs });
}

export async function clearTabLog(tabId: number): Promise<void> {
  const data = await chrome.storage.local.get([STORAGE_KEYS.tabLogs]);
  const tabLogs = { ...((data[STORAGE_KEYS.tabLogs] as TabLogMap | undefined) ?? {}) };
  if (String(tabId) in tabLogs) {
    delete tabLogs[String(tabId)];
    await chrome.storage.local.set({ [STORAGE_KEYS.tabLogs]: tabLogs });
  }
}

export async function clearAllFillLogs(): Promise<void> {
  await chrome.storage.local.set({
    [STORAGE_KEYS.fillLog]: [],
    [STORAGE_KEYS.tabLogs]: {}
  });
}
