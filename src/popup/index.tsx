import { render } from "preact";
import { useEffect, useMemo, useState } from "preact/hooks";
import { DEFAULT_SETTINGS } from "../core/defaults";
import { normalizeText } from "../core/normalize";
import type { FillLogEntry, Rule, Settings } from "../core/types";
import {
  getSiteKey,
  type FillScanSummary,
  type QuickFillMessage
} from "../shared/messages";
import {
  loadRulesAndSettings,
  saveSettings
} from "../shared/storage";
import "./popup.css";

const NONE_TARGET = "__NONE__";

function isInjectableUrl(url?: string): boolean {
  if (!url) return false;
  return (
    url.startsWith("http://") ||
    url.startsWith("https://") ||
    url.startsWith("file://")
  );
}

export function PopupApp() {
  const [tabId, setTabId] = useState<number | null>(null);
  const [tabUrl, setTabUrl] = useState<string>("");
  const [hostname, setHostname] = useState<string>("unknown");
  const [rules, setRules] = useState<Rule[]>([]);
  const [settings, setSettings] = useState<Settings>(DEFAULT_SETTINGS);
  const [entries, setEntries] = useState<FillLogEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyFill, setBusyFill] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);

  // "Wrong? Fix it" state
  const [fixingId, setFixingId] = useState<string | null>(null);
  const [fixTargetId, setFixTargetId] = useState<string>(NONE_TARGET);

  const refreshState = async () => {
    const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
    const activeTab = tabs[0];
    const currentTabId = activeTab?.id ?? null;
    const currentUrl = activeTab?.url ?? "";
    const host = getSiteKey(currentUrl);

    setTabId(currentTabId);
    setTabUrl(currentUrl);
    setHostname(host);

    if (currentTabId !== null) {
      try {
        const res = (await chrome.runtime.sendMessage({
          type: "QUICKFILL_GET_TAB_STATE",
          tabId: currentTabId,
          hostname: host
        } satisfies QuickFillMessage)) as {
          rules: Rule[];
          settings: Settings;
          entries: FillLogEntry[];
        };
        setRules(res.rules);
        setSettings(res.settings);
        setEntries(res.entries);
        setLoading(false);
        return;
      } catch {
        // Fallback to direct local load
      }
    }

    const local = await loadRulesAndSettings();
    setRules(local.rules);
    setSettings(local.settings);
    setEntries([]);
    setLoading(false);
  };

  useEffect(() => {
    void refreshState();
  }, []);

  const siteEnabled = !settings.disabledSites.includes(hostname);
  const canRunOnTab = tabId !== null && isInjectableUrl(tabUrl);

  const sortedRules = useMemo(
    () => [...rules].sort((a, b) => a.label.localeCompare(b.label)),
    [rules]
  );

  const handleToggleSite = async () => {
    if (!hostname || hostname === "unknown") return;
    const nextDisabled = siteEnabled
      ? Array.from(new Set([...settings.disabledSites, hostname]))
      : settings.disabledSites.filter((s) => s !== hostname);
    const nextSettings: Settings = {
      ...settings,
      disabledSites: nextDisabled
    };
    setSettings(nextSettings);
    await saveSettings(nextSettings);

    if (tabId !== null) {
      try {
        await chrome.tabs.sendMessage(tabId, {
          type: siteEnabled ? "QUICKFILL_CLEAR_SITE_UI" : "QUICKFILL_RE_EVALUATE"
        } satisfies QuickFillMessage);
      } catch {
        // Tab may not have content script loaded
      }
      try {
        await chrome.runtime.sendMessage({
          type: "QUICKFILL_REFRESH_BADGE",
          tabId
        } satisfies QuickFillMessage);
      } catch {
        // Ignore
      }
    }
  };

  const handleSwitchMode = async (mode: Settings["mode"]) => {
    const nextSettings: Settings = { ...settings, mode };
    setSettings(nextSettings);
    await saveSettings(nextSettings);
    if (mode === "auto" && tabId !== null && siteEnabled) {
      try {
        await chrome.tabs.sendMessage(tabId, {
          type: "QUICKFILL_RE_EVALUATE"
        } satisfies QuickFillMessage);
        await refreshState();
      } catch {
        // Ignore
      }
    }
  };

  const handleFillNow = async () => {
    if (tabId === null || !canRunOnTab) return;
    setBusyFill(true);
    setFeedback(null);
    try {
      const summary = (await chrome.runtime.sendMessage({
        type: "QUICKFILL_TRIGGER_FILL",
        tabId
      } satisfies QuickFillMessage)) as FillScanSummary;

      if (!summary.ok) {
        setFeedback("Could not scan this page (make sure rules have saved values).");
      } else {
        setFeedback(
          `Filled ${summary.filledCount} field${summary.filledCount === 1 ? "" : "s"} · ${summary.suggestCount} suggestion${summary.suggestCount === 1 ? "" : "s"}`
        );
      }
      await refreshState();
    } catch {
      setFeedback("Failed to trigger autofill on this tab.");
    } finally {
      setBusyFill(false);
    }
  };

  const openFixFlow = (entry: FillLogEntry) => {
    setFixingId(entry.id);
    setFixTargetId(NONE_TARGET);
  };

  const handleApplyFix = async (entry: FillLogEntry) => {
    if (tabId === null) return;
    const targetRuleId = fixTargetId === NONE_TARGET ? null : fixTargetId;
    try {
      await chrome.runtime.sendMessage({
        type: "QUICKFILL_APPLY_CORRECTION",
        tabId,
        logEntryId: entry.id,
        wrongRuleId: entry.ruleId,
        targetRuleId,
        labelText: entry.labelText
      } satisfies QuickFillMessage);

      setFixingId(null);
      setFeedback(
        targetRuleId
          ? `Learned "${normalizeText(entry.labelText)}" for future forms.`
          : `Blocked "${normalizeText(entry.labelText)}" from matching ${entry.ruleLabel ?? "that rule"}.`
      );
      await refreshState();
    } catch {
      setFeedback("Could not apply correction.");
    }
  };

  if (loading) {
    return <div class="popup-wrap">Loading...</div>;
  }

  return (
    <div class="popup-wrap">
      <header class="popup-header">
        <div class="popup-brand">
          <img src="../icons/icon48.png" alt="QuickFill" />
          <h1>QuickFill</h1>
        </div>
        <button
          type="button"
          class="btn"
          onClick={() => chrome.runtime.openOptionsPage()}
        >
          Edit Rules
        </button>
      </header>

      <section class="card">
        <div class="control-row">
          <div>
            <div class="site-name" title={hostname}>
              {hostname}
            </div>
            <div class="site-caption">
              {siteEnabled ? "Active on this site" : "Disabled on this site"}
            </div>
          </div>
          <label class="switch" title="Enable or disable QuickFill on this site">
            <input
              type="checkbox"
              checked={siteEnabled}
              disabled={!canRunOnTab}
              onChange={() => void handleToggleSite()}
            />
            <span class="slider-toggle" />
          </label>
        </div>

        <div class="control-row">
          <span class="site-caption">Autofill mode</span>
          <div class="segmented">
            <button
              type="button"
              class={settings.mode === "auto" ? "active" : ""}
              onClick={() => void handleSwitchMode("auto")}
            >
              Auto
            </button>
            <button
              type="button"
              class={settings.mode === "manual" ? "active" : ""}
              onClick={() => void handleSwitchMode("manual")}
            >
              Manual
            </button>
          </div>
        </div>

        <button
          type="button"
          class="btn btn-primary"
          disabled={!canRunOnTab || !siteEnabled || busyFill}
          onClick={() => void handleFillNow()}
        >
          {busyFill ? "Scanning..." : "Fill now"}
        </button>

        <div class="shortcut-hint">
          Fills all matching fillable fields at once · Shortcut: Alt+Shift+F
        </div>
        {feedback && <div class="feedback-bar">{feedback}</div>}
      </section>

      <section class="card">
        <div class="control-row">
          <h2 class="section-title">Last Fill Log</h2>
          <span class="site-caption">{entries.length} field(s)</span>
        </div>

        {entries.length === 0 ? (
          <div class="empty-note">
            No fields filled or suggested on this page yet.
          </div>
        ) : (
          <div class="log-list">
            {entries.map((entry) => {
              const pct = Math.round(entry.confidence * 100);
              const isFixing = fixingId === entry.id;
              const normPhrase = normalizeText(entry.labelText);
              const selectedTarget =
                fixTargetId === NONE_TARGET
                  ? null
                  : rules.find((r) => r.id === fixTargetId) ?? null;

              return (
                <div key={entry.id} class="log-item">
                  <div class="log-top">
                    <div>
                      <div class="log-label">{entry.labelText}</div>
                      <div class="log-meta">
                        <span>
                          Rule: <strong>{entry.ruleLabel ?? "Unknown"}</strong>{" "}
                          {entry.ruleKey && <code class="mono">({entry.ruleKey})</code>}
                        </span>
                      </div>
                    </div>
                    <span
                      class={`pill ${
                        entry.decision === "FILL" ? "pill-fill" : "pill-suggest"
                      }`}
                    >
                      {entry.decision} {pct}%
                    </span>
                  </div>

                  <div class="control-row">
                    {entry.correctedToRuleKey ? (
                      <span class="pill pill-fixed">
                        Fixed →{" "}
                        {entry.correctedToRuleKey === "__NONE__"
                          ? "Don't fill"
                          : entry.correctedToRuleKey}
                      </span>
                    ) : (
                      <span class="site-caption">
                        {new Date(entry.timestamp).toLocaleTimeString()}
                      </span>
                    )}

                    <button
                      type="button"
                      class="btn btn-xs"
                      onClick={() =>
                        isFixing ? setFixingId(null) : openFixFlow(entry)
                      }
                    >
                      {isFixing ? "Close" : "Wrong? Fix it"}
                    </button>
                  </div>

                  {isFixing && (
                    <div class="fix-box">
                      <label class="site-caption" for={`fix-select-${entry.id}`}>
                        Pick the correct rule for &quot;{entry.labelText}&quot;:
                      </label>
                      <select
                        id={`fix-select-${entry.id}`}
                        class="fix-select"
                        value={fixTargetId}
                        onChange={(e) => setFixTargetId(e.currentTarget.value)}
                      >
                        <option value={NONE_TARGET}>None / don&apos;t fill here</option>
                        {sortedRules.map((r) => (
                          <option key={r.id} value={r.id}>
                            {r.label} ({r.key})
                          </option>
                        ))}
                      </select>

                      <div class="fix-preview">
                        {selectedTarget ? (
                          <span>
                            Adds <code>{normPhrase || entry.labelText}</code> as a keyword on{" "}
                            <strong>{selectedTarget.label}</strong>
                            {entry.ruleId && entry.ruleId !== selectedTarget.id
                              ? ` and as a negative keyword on ${entry.ruleLabel}`
                              : ""}
                            .
                          </span>
                        ) : (
                          <span>
                            Adds <code>{normPhrase || entry.labelText}</code> as a negative
                            keyword on <strong>{entry.ruleLabel ?? "this rule"}</strong>.
                          </span>
                        )}
                      </div>

                      <div class="fix-actions">
                        <button
                          type="button"
                          class="btn btn-xs"
                          onClick={() => setFixingId(null)}
                        >
                          Cancel
                        </button>
                        <button
                          type="button"
                          class="btn btn-xs"
                          onClick={() => void handleApplyFix(entry)}
                        >
                          Apply Fix
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}

const mountEl = document.getElementById("app");
if (mountEl) {
  render(<PopupApp />, mountEl);
}
