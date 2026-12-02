import type { FillLogEntry } from "../core/types";

export function getSiteKey(urlString: string): string {
  if (!urlString) return "unknown";
  try {
    const parsed = new URL(urlString);
    if (parsed.protocol === "file:") {
      return "local-file";
    }
    if (parsed.hostname) {
      return parsed.hostname.toLowerCase();
    }
    return parsed.protocol.replace(":", "") || "unknown";
  } catch {
    return "unknown";
  }
}

export function normalizeDisabledSiteInput(raw: string): string {
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed) return "";
  if (trimmed === "local-file" || trimmed.startsWith("file://")) {
    return "local-file";
  }
  try {
    const withScheme = trimmed.includes("://") ? trimmed : `https://${trimmed}`;
    const parsed = new URL(withScheme);
    return parsed.hostname.toLowerCase();
  } catch {
    return trimmed.replace(/\/.*$/, "").replace(/:\d+$/, "");
  }
}

export type QuickFillMessage =
  | { type: "QUICKFILL_FILL_NOW" }
  | { type: "QUICKFILL_RE_EVALUATE" }
  | { type: "QUICKFILL_CLEAR_SITE_UI" }
  | {
      type: "QUICKFILL_LOG_RESULTS";
      hostname: string;
      entries: FillLogEntry[];
    }
  | {
      type: "QUICKFILL_TRIGGER_FILL";
      tabId: number;
    }
  | {
      type: "QUICKFILL_GET_TAB_STATE";
      tabId: number;
      hostname: string;
    }
  | {
      type: "QUICKFILL_APPLY_CORRECTION";
      tabId: number;
      logEntryId: string;
      wrongRuleId: string | null;
      targetRuleId: string | null;
      labelText: string;
    }
  | {
      type: "QUICKFILL_REFRESH_BADGE";
      tabId?: number;
    };

export type FillScanSummary = {
  ok: boolean;
  filledCount: number;
  suggestCount: number;
  entries: FillLogEntry[];
};
