import { matchField } from "../core/matcher";
import { resolveRuleValue } from "../core/template";
import type { FillLogEntry, Rule } from "../core/types";
import {
  getSiteKey,
  type FillScanSummary,
  type QuickFillMessage
} from "../shared/messages";
import { loadRulesAndSettings } from "../shared/storage";
import {
  collectCandidateElements,
  extractFieldSignals,
  getPrimaryLabelForLog,
  isFieldAlreadyFilled,
  shouldAlwaysSkipElement,
  type FillableElement
} from "./extract";
import { fillElement } from "./fill";
import { FormObserver } from "./observer";
import { OverlayManager } from "./overlay";

declare global {
  interface Window {
    __quickfillInitialized?: boolean;
    __quickfillTeardown?: () => void;
  }
}

function isExtensionContextValid(): boolean {
  try {
    return Boolean(typeof chrome !== "undefined" && chrome.runtime && chrome.runtime.id);
  } catch {
    return false;
  }
}

const FRAME_PREFIX = `qf-${Math.random().toString(36).slice(2, 8)}`;
const elementIds = new WeakMap<FillableElement, string>();
let idCounter = 0;

function getElementLogId(el: FillableElement): string {
  let existing = elementIds.get(el);
  if (!existing) {
    idCounter += 1;
    existing = `${FRAME_PREFIX}-${idCounter}`;
    elementIds.set(el, existing);
  }
  return existing;
}

export function initQuickFillContent(): void {
  if (window.__quickfillInitialized && isExtensionContextValid()) {
    return;
  }
  window.__quickfillTeardown?.();
  window.__quickfillInitialized = true;

  const overlays = new OverlayManager();
  let observer: FormObserver | null = null;
  let scanning = false;
  let tornDown = false;

  const handleUserChange = (evt: Event) => {
    if (!evt.isTrusted) return;
    const target = evt.target;
    if (
      target instanceof HTMLInputElement ||
      target instanceof HTMLTextAreaElement ||
      target instanceof HTMLSelectElement
    ) {
      if (target.dataset.quickfillFilled !== "true") {
        target.dataset.quickfillUserModified = "true";
      }
    }
  };

  // Track manual user edits so QuickFill won't overwrite them (especially <select> defaults)
  document.addEventListener("change", handleUserChange, true);

  const pendingAcceptors = new Map<FillableElement, () => FillLogEntry | null>();

  const teardown = () => {
    if (tornDown) return;
    tornDown = true;
    observer?.stop();
    pendingAcceptors.clear();
    overlays.clearAll();
    document.removeEventListener("change", handleUserChange, true);
    window.__quickfillInitialized = false;
  };
  window.__quickfillTeardown = teardown;

  function refreshFillAllBar(hostname: string): void {
    for (const el of Array.from(pendingAcceptors.keys())) {
      if (!el.isConnected || el.dataset.quickfillFilled === "true") {
        pendingAcceptors.delete(el);
      }
    }
    overlays.setFillAllAction(pendingAcceptors.size, () => {
      if (tornDown || !isExtensionContextValid()) {
        teardown();
        return;
      }
      const filledEntries: FillLogEntry[] = [];
      for (const accept of Array.from(pendingAcceptors.values())) {
        const entry = accept();
        if (entry) filledEntries.push(entry);
      }
      overlays.clearFillAllAction();
      if (filledEntries.length > 0) {
        void sendLogToBackground(hostname, filledEntries);
      }
    });
  }

  async function scanAndApply(manualTrigger: boolean): Promise<FillScanSummary> {
    if (tornDown || !isExtensionContextValid()) {
      teardown();
      return { ok: false, filledCount: 0, suggestCount: 0, entries: [] };
    }
    if (scanning) {
      return { ok: true, filledCount: 0, suggestCount: 0, entries: [] };
    }
    scanning = true;

    try {
      const hostname = getSiteKey(window.location.href);
      const { rules, settings } = await loadRulesAndSettings();

      if (tornDown || !isExtensionContextValid()) {
        teardown();
        return { ok: false, filledCount: 0, suggestCount: 0, entries: [] };
      }

      if (settings.disabledSites.includes(hostname)) {
        pendingAcceptors.clear();
        overlays.clearAll();
        return { ok: true, filledCount: 0, suggestCount: 0, entries: [] };
      }

      // In manual mode, do nothing on passive page load / mutation until triggered
      if (!manualTrigger && settings.mode === "manual") {
        return { ok: true, filledCount: 0, suggestCount: 0, entries: [] };
      }

      const ruleMap = new Map<string, Rule>();
      for (const r of rules) {
        ruleMap.set(r.id, r);
      }

      const elements = collectCandidateElements(document);
      const entries: FillLogEntry[] = [];
      let filledCount = 0;
      let suggestCount = 0;

      for (const el of elements) {
        const signals = extractFieldSignals(el);
        if (shouldAlwaysSkipElement(el, signals)) {
          continue;
        }
        if (isFieldAlreadyFilled(el)) {
          continue;
        }

        const result = matchField(signals, rules, settings);
        if (result.decision === "SKIP" || !result.best) {
          continue;
        }

        const matchedRule = ruleMap.get(result.best.ruleId);
        if (!matchedRule) continue;

        const resolvedValue = resolveRuleValue(matchedRule, rules);
        if (!resolvedValue.trim()) {
          // Do not fill or suggest rules whose resolved value is still empty
          continue;
        }

        const entryId = getElementLogId(el);
        const labelText = getPrimaryLabelForLog(signals);
        const confidence = result.best.confidence;

        // On explicit manual fill ("Fill now" / Alt+Shift+F), fill all currently fillable
        // fields (both FILL and SUGGEST) in one shot without requiring extra clicks.
        if (result.decision === "FILL" || manualTrigger) {
          const ok = fillElement(el, resolvedValue);
          if (ok) {
            filledCount += 1;
            pendingAcceptors.delete(el);
            overlays.markFilled(el, matchedRule.label, confidence);
            entries.push({
              id: entryId,
              hostname,
              labelText,
              ruleId: matchedRule.id,
              ruleKey: matchedRule.key,
              ruleLabel: matchedRule.label,
              confidence,
              decision: "FILL",
              timestamp: Date.now()
            });
          }
        } else if (result.decision === "SUGGEST") {
          suggestCount += 1;
          const acceptAndReturnEntry = (): FillLogEntry | null => {
            const didFill = fillElement(el, resolvedValue);
            if (!didFill) return null;
            pendingAcceptors.delete(el);
            overlays.markFilled(el, matchedRule.label, confidence);
            return {
              id: entryId,
              hostname,
              labelText,
              ruleId: matchedRule.id,
              ruleKey: matchedRule.key,
              ruleLabel: matchedRule.label,
              confidence,
              decision: "FILL",
              timestamp: Date.now()
            };
          };

          const acceptSuggestion = () => {
            if (tornDown || !isExtensionContextValid()) {
              teardown();
              return;
            }
            const acceptedEntry = acceptAndReturnEntry();
            refreshFillAllBar(hostname);
            if (acceptedEntry) {
              void sendLogToBackground(hostname, [acceptedEntry]);
            }
          };

          pendingAcceptors.set(el, acceptAndReturnEntry);
          overlays.markSuggest(el, matchedRule.label, confidence, acceptSuggestion);
          entries.push({
            id: entryId,
            hostname,
            labelText,
            ruleId: matchedRule.id,
            ruleKey: matchedRule.key,
            ruleLabel: matchedRule.label,
            confidence,
            decision: "SUGGEST",
            timestamp: Date.now()
          });
        }
      }

      refreshFillAllBar(hostname);

      if (entries.length > 0) {
        await sendLogToBackground(hostname, entries);
      }

      return { ok: true, filledCount, suggestCount, entries };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (!isExtensionContextValid() || msg.includes("Extension context invalidated")) {
        teardown();
      }
      return { ok: false, filledCount: 0, suggestCount: 0, entries: [] };
    } finally {
      scanning = false;
    }
  }

  async function sendLogToBackground(
    hostname: string,
    entries: FillLogEntry[]
  ): Promise<void> {
    if (tornDown || !isExtensionContextValid()) {
      teardown();
      return;
    }
    try {
      await chrome.runtime.sendMessage({
        type: "QUICKFILL_LOG_RESULTS",
        hostname,
        entries
      } satisfies QuickFillMessage);
    } catch {
      if (!isExtensionContextValid()) {
        teardown();
      }
    }
  }

  // Observe dynamic fields added later (SPAs, multi-step forms)
  observer = new FormObserver(() => {
    if (tornDown || !isExtensionContextValid()) {
      teardown();
      return;
    }
    void scanAndApply(false);
  }, 300);
  observer.start();

  // Listen for manual fill triggers & site state updates
  if (isExtensionContextValid()) {
    chrome.runtime.onMessage.addListener(
      (msg: QuickFillMessage, _sender, sendResponse) => {
        if (tornDown || !isExtensionContextValid()) {
          teardown();
          return false;
        }
        if (!msg || typeof msg !== "object") return false;

        if (msg.type === "QUICKFILL_FILL_NOW") {
          const hasFields = collectCandidateElements(document).length > 0;
          if (window !== window.top && !hasFields) {
            return false;
          }
          void scanAndApply(true).then((summary) => {
            try {
              sendResponse(summary);
            } catch {
              // Ignore disconnected port
            }
          });
          return true;
        }

        if (msg.type === "QUICKFILL_RE_EVALUATE") {
          pendingAcceptors.clear();
          overlays.clearAll();
          void scanAndApply(false).then((summary) => {
            try {
              sendResponse(summary);
            } catch {
              // Ignore disconnected port
            }
          });
          return true;
        }

        if (msg.type === "QUICKFILL_CLEAR_SITE_UI") {
          pendingAcceptors.clear();
          overlays.clearAll();
          try {
            sendResponse({ ok: true });
          } catch {
            // Ignore disconnected port
          }
          return false;
        }

        return false;
      }
    );
  }

  // Initial scan on document_idle
  void scanAndApply(false);
}

initQuickFillContent();
