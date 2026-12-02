import { render } from "preact";
import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import { DEFAULT_SETTINGS } from "../core/defaults";
import { resolveRuleValue } from "../core/template";
import type { ExportBundle, Rule, Settings } from "../core/types";
import { normalizeDisabledSiteInput } from "../shared/messages";
import {
  STORAGE_KEYS,
  clearAllFillLogs,
  loadRulesAndSettings,
  saveRules,
  saveSettings
} from "../shared/storage";
import { RuleModal } from "./RuleModal";
import { TestMatcherBox } from "./TestMatcherBox";
import "./options.css";

export function OptionsApp() {
  const [rules, setRules] = useState<Rule[]>([]);
  const [settings, setSettings] = useState<Settings>(DEFAULT_SETTINGS);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState("");
  const [showAllValues, setShowAllValues] = useState(false);
  const [revealedIds, setRevealedIds] = useState<Record<string, boolean>>({});
  const [editingRule, setEditingRule] = useState<Rule | "new" | null>(null);
  const [newSiteInput, setNewSiteInput] = useState("");
  const [quickKwInputs, setQuickKwInputs] = useState<Record<string, string>>({});
  const [statusMsg, setStatusMsg] = useState<{
    kind: "success" | "error";
    text: string;
  } | null>(null);
  const [logCount, setLogCount] = useState(0);

  const importInputRef = useRef<HTMLInputElement>(null);

  const loadAll = async () => {
    const [{ rules: loadedRules, settings: loadedSettings }, logRes] =
      await Promise.all([
        loadRulesAndSettings(),
        chrome.storage.local.get([STORAGE_KEYS.fillLog])
      ]);
    setRules(loadedRules);
    setSettings(loadedSettings);
    setLogCount(
      Array.isArray(logRes[STORAGE_KEYS.fillLog])
        ? logRes[STORAGE_KEYS.fillLog].length
        : 0
    );
    setLoading(false);
  };

  useEffect(() => {
    void loadAll();
    const listener = (
      changes: Record<string, chrome.storage.StorageChange>,
      area: string
    ) => {
      if (area !== "local") return;
      const rulesChange = changes[STORAGE_KEYS.rules];
      if (rulesChange?.newValue) {
        setRules(rulesChange.newValue as Rule[]);
      }
      const settingsChange = changes[STORAGE_KEYS.settings];
      if (settingsChange?.newValue) {
        setSettings(settingsChange.newValue as Settings);
      }
      const logChange = changes[STORAGE_KEYS.fillLog];
      if (logChange?.newValue) {
        const nextLog = logChange.newValue;
        setLogCount(Array.isArray(nextLog) ? nextLog.length : 0);
      }
    };
    chrome.storage.onChanged.addListener(listener);
    return () => chrome.storage.onChanged.removeListener(listener);
  }, []);

  const persistRules = async (nextRules: Rule[]) => {
    setRules(nextRules);
    await saveRules(nextRules);
  };

  const persistSettings = async (nextSettings: Settings) => {
    setSettings(nextSettings);
    await saveSettings(nextSettings);
    try {
      await chrome.runtime.sendMessage({ type: "QUICKFILL_REFRESH_BADGE" });
    } catch {
      // ignore if background sleeping
    }
  };

  const handleSaveRule = async (saved: Rule) => {
    const exists = rules.some((r) => r.id === saved.id);
    const nextRules = exists
      ? rules.map((r) => (r.id === saved.id ? saved : r))
      : [...rules, saved];
    await persistRules(nextRules);
    setEditingRule(null);
    setStatusMsg({ kind: "success", text: `Saved rule "${saved.label}".` });
  };

  const handleToggleRule = async (ruleId: string) => {
    const nextRules = rules.map((r) =>
      r.id === ruleId ? { ...r, enabled: !r.enabled } : r
    );
    await persistRules(nextRules);
  };

  const handleDeleteRule = async (rule: Rule) => {
    if (rule.builtin) return;
    const nextRules = rules.filter((r) => r.id !== rule.id);
    await persistRules(nextRules);
    setStatusMsg({ kind: "success", text: `Deleted custom rule "${rule.label}".` });
  };

  const handleDuplicateRule = async (rule: Rule) => {
    const existingKeys = new Set(rules.map((r) => r.key));
    let candidateKey = `${rule.key}_copy`;
    let suffix = 2;
    while (existingKeys.has(candidateKey)) {
      candidateKey = `${rule.key}_copy_${suffix++}`;
    }
    const copy: Rule = {
      ...rule,
      id: `custom-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      key: candidateKey,
      label: `${rule.label} (Copy)`,
      keywords: [...rule.keywords],
      negativeKeywords: [...rule.negativeKeywords],
      autocompleteTokens: [...rule.autocompleteTokens],
      inputTypes: [...rule.inputTypes],
      builtin: false,
      createdAt: Date.now()
    };
    await persistRules([...rules, copy]);
    setEditingRule(copy);
  };

  const handleRemoveKeyword = async (ruleId: string, kw: string) => {
    const nextRules = rules.map((r) =>
      r.id === ruleId
        ? { ...r, keywords: r.keywords.filter((item) => item !== kw) }
        : r
    );
    await persistRules(nextRules);
  };

  const handleQuickAddKeyword = async (ruleId: string) => {
    const raw = (quickKwInputs[ruleId] || "").trim();
    if (!raw) return;
    const nextRules = rules.map((r) => {
      if (r.id !== ruleId) return r;
      if (r.keywords.some((k) => k.toLowerCase() === raw.toLowerCase())) {
        return r;
      }
      return { ...r, keywords: [...r.keywords, raw] };
    });
    setQuickKwInputs((prev) => ({ ...prev, [ruleId]: "" }));
    await persistRules(nextRules);
  };

  const handleExportJson = () => {
    const bundle: ExportBundle = {
      version: 1,
      exportedAt: Date.now(),
      rules,
      settings
    };
    const blob = new Blob([JSON.stringify(bundle, null, 2)], {
      type: "application/json"
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    const dateStamp = new Date().toISOString().slice(0, 10);
    a.href = url;
    a.download = `quickfill-backup-${dateStamp}.json`;
    a.click();
    URL.revokeObjectURL(url);
    setStatusMsg({ kind: "success", text: "Exported rules and settings JSON." });
  };

  const handleImportJson = async (e: Event) => {
    const input = e.currentTarget as HTMLInputElement;
    const file = input.files?.[0];
    input.value = "";
    if (!file) return;

    try {
      const text = await file.text();
      const parsed = JSON.parse(text) as Partial<ExportBundle>;
      if (!parsed || !Array.isArray(parsed.rules)) {
        throw new Error("Invalid bundle: missing rules array.");
      }

      const validRules: Rule[] = [];
      for (const item of parsed.rules) {
        if (!item || typeof item.id !== "string" || typeof item.key !== "string" || typeof item.label !== "string") {
          throw new Error("Invalid rule entry in JSON bundle.");
        }
        validRules.push({
          id: item.id,
          key: item.key,
          label: item.label,
          value: typeof item.value === "string" ? item.value : "",
          keywords: Array.isArray(item.keywords) ? item.keywords.map(String) : [],
          negativeKeywords: Array.isArray(item.negativeKeywords)
            ? item.negativeKeywords.map(String)
            : [],
          autocompleteTokens: Array.isArray(item.autocompleteTokens)
            ? item.autocompleteTokens.map(String)
            : [],
          inputTypes: Array.isArray(item.inputTypes) ? item.inputTypes.map(String) : [],
          enabled: typeof item.enabled === "boolean" ? item.enabled : true,
          builtin: Boolean(item.builtin),
          createdAt: typeof item.createdAt === "number" ? item.createdAt : Date.now()
        });
      }

      await persistRules(validRules);
      if (parsed.settings && typeof parsed.settings === "object") {
        await persistSettings({
          ...DEFAULT_SETTINGS,
          ...parsed.settings
        });
      }

      setStatusMsg({
        kind: "success",
        text: `Imported ${validRules.length} rules and settings.`
      });
    } catch (err) {
      setStatusMsg({
        kind: "error",
        text: err instanceof Error ? err.message : "Failed to import JSON file."
      });
    }
  };

  const handleAddDisabledSite = async (e: Event) => {
    e.preventDefault();
    const host = normalizeDisabledSiteInput(newSiteInput);
    if (!host) return;
    if (!settings.disabledSites.includes(host)) {
      await persistSettings({
        ...settings,
        disabledSites: [...settings.disabledSites, host]
      });
    }
    setNewSiteInput("");
  };

  const filteredRules = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return rules;
    return rules.filter(
      (r) =>
        r.label.toLowerCase().includes(q) ||
        r.key.toLowerCase().includes(q) ||
        r.keywords.some((k) => k.toLowerCase().includes(q))
    );
  }, [rules, search]);

  const filledRuleCount = useMemo(
    () => rules.filter((r) => resolveRuleValue(r, rules).trim().length > 0).length,
    [rules]
  );

  if (loading) {
    return <div class="page-shell">Loading QuickFill...</div>;
  }

  return (
    <div class="page-shell">
      <header class="topbar">
        <div class="brand">
          <img src="../icons/icon48.png" alt="QuickFill" />
          <div>
            <h1>QuickFill</h1>
            <p>Personal confidence-gated autofill · 100% local in chrome.storage.local</p>
          </div>
        </div>

        <div class="topbar-actions">
          <span class="stats-pill">
            {filledRuleCount} / {rules.length} filled
          </span>
          <span class="stats-pill">
            Mode: {settings.mode === "auto" ? "Auto" : "Manual"}
          </span>
          <button
            type="button"
            class="btn btn-primary"
            onClick={() => setEditingRule("new")}
          >
            + Add Rule
          </button>
          <button type="button" class="btn" onClick={handleExportJson}>
            Export JSON
          </button>
          <button
            type="button"
            class="btn"
            onClick={() => importInputRef.current?.click()}
          >
            Import JSON
          </button>
          <input
            ref={importInputRef}
            type="file"
            accept=".json,application/json"
            class="hidden-input"
            onChange={handleImportJson}
          />
        </div>
      </header>

      {filledRuleCount === 0 && (
        <div class="banner banner-info">
          <span>
            <strong>Welcome!</strong> All seed rules start empty for your privacy. Click any{" "}
            <em>Empty — set value</em> link or <strong>Edit</strong> to fill in your details (tip:{" "}
            <code>Full Name</code> can use <code>{"{{first_name}} {{last_name}}"}</code>).
          </span>
        </div>
      )}

      {statusMsg && (
        <div
          class={`banner ${
            statusMsg.kind === "error" ? "banner-error" : "banner-success"
          }`}
        >
          <span>{statusMsg.text}</span>
          <button
            type="button"
            class="btn btn-xs"
            onClick={() => setStatusMsg(null)}
          >
            Dismiss
          </button>
        </div>
      )}

      <div class="main-grid">
        <div class="left-col">
          <section class="card">
            <div class="card-header">
              <div>
                <h2 class="card-title">Autofill Rules</h2>
                <p class="card-subtitle">
                  Your profile is this rule list. Built-in rules can be edited or disabled, not deleted.
                </p>
              </div>
            </div>

            <div class="toolbar">
              <input
                type="search"
                class="input search-input"
                placeholder="Search rules by label, key, or keyword..."
                value={search}
                onInput={(e) => setSearch(e.currentTarget.value)}
              />
              <button
                type="button"
                class="btn"
                onClick={() => setShowAllValues((v) => !v)}
              >
                {showAllValues ? "Mask all values" : "Reveal all values"}
              </button>
            </div>

            <div class="table-wrap">
              <table class="rules-table">
                <thead>
                  <tr>
                    <th>On</th>
                    <th>Rule</th>
                    <th>Value</th>
                    <th>Keywords</th>
                    <th>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredRules.map((rule) => {
                    const isRevealed = showAllValues || Boolean(revealedIds[rule.id]);
                    const hasValue = rule.value.length > 0;
                    const resolved = rule.value.includes("{{")
                      ? resolveRuleValue(rule, rules)
                      : null;

                    return (
                      <tr key={rule.id} class={rule.enabled ? "" : "row-disabled"}>
                        <td>
                          <label class="switch" title={rule.enabled ? "Enabled" : "Disabled"}>
                            <input
                              type="checkbox"
                              checked={rule.enabled}
                              onChange={() => void handleToggleRule(rule.id)}
                            />
                            <span class="slider-toggle" />
                          </label>
                        </td>

                        <td>
                          <div class="rule-title-row">
                            <span class="rule-label">{rule.label}</span>
                            <span
                              class={`badge ${
                                rule.builtin ? "badge-builtin" : "badge-custom"
                              }`}
                            >
                              {rule.builtin ? "Built-in" : "Custom"}
                            </span>
                          </div>
                          <code class="rule-key">{rule.key}</code>
                        </td>

                        <td class="value-cell">
                          {hasValue ? (
                            <div>
                              <div class="value-row">
                                <span class="value-text">
                                  {isRevealed ? rule.value : "••••••••"}
                                </span>
                                <button
                                  type="button"
                                  class="btn btn-xs"
                                  onClick={() =>
                                    setRevealedIds((prev) => ({
                                      ...prev,
                                      [rule.id]: !prev[rule.id]
                                    }))
                                  }
                                >
                                  {isRevealed ? "Hide" : "Show"}
                                </button>
                              </div>
                              {isRevealed && resolved !== null && (
                                <div class="resolved-preview">
                                  → {resolved || "(empty)"}
                                </div>
                              )}
                            </div>
                          ) : (
                            <button
                              type="button"
                              class="value-empty"
                              onClick={() => setEditingRule(rule)}
                            >
                              Empty — set value
                            </button>
                          )}
                        </td>

                        <td>
                          <div class="tags-wrap">
                            {rule.keywords.map((kw) => (
                              <span key={kw} class="tag">
                                {kw}
                                <button
                                  type="button"
                                  class="tag-remove"
                                  aria-label={`Remove keyword ${kw}`}
                                  onClick={() => void handleRemoveKeyword(rule.id, kw)}
                                >
                                  ×
                                </button>
                              </span>
                            ))}
                            <input
                              type="text"
                              class="input"
                              style={{ width: "92px", padding: "2px 6px", fontSize: "11px" }}
                              placeholder="+ keyword"
                              value={quickKwInputs[rule.id] || ""}
                              onInput={(e) =>
                                setQuickKwInputs((prev) => ({
                                  ...prev,
                                  [rule.id]: e.currentTarget.value
                                }))
                              }
                              onKeyDown={(e) => {
                                if (e.key === "Enter") {
                                  e.preventDefault();
                                  void handleQuickAddKeyword(rule.id);
                                }
                              }}
                            />
                          </div>
                        </td>

                        <td>
                          <div class="actions-cell">
                            <button
                              type="button"
                              class="btn btn-xs"
                              onClick={() => setEditingRule(rule)}
                            >
                              Edit
                            </button>
                            <button
                              type="button"
                              class="btn btn-xs"
                              onClick={() => void handleDuplicateRule(rule)}
                            >
                              Duplicate
                            </button>
                            <button
                              type="button"
                              class="btn btn-xs btn-danger"
                              disabled={rule.builtin}
                              title={
                                rule.builtin
                                  ? "Built-in rules cannot be deleted; disable or edit instead"
                                  : "Delete rule"
                              }
                              onClick={() => void handleDeleteRule(rule)}
                            >
                              Delete
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </section>

          <section class="card">
            <div class="card-header">
              <div>
                <h2 class="card-title">Settings</h2>
                <p class="card-subtitle">
                  Control confidence thresholds, autofill mode, disabled hostnames, and log limit.
                </p>
              </div>
            </div>

            <div class="settings-grid">
              <div class="field-group">
                <span class="field-label">Autofill Mode</span>
                <div class="segmented">
                  <button
                    type="button"
                    class={settings.mode === "auto" ? "active" : ""}
                    onClick={() =>
                      void persistSettings({ ...settings, mode: "auto" })
                    }
                  >
                    Auto
                  </button>
                  <button
                    type="button"
                    class={settings.mode === "manual" ? "active" : ""}
                    onClick={() =>
                      void persistSettings({ ...settings, mode: "manual" })
                    }
                  >
                    Manual only
                  </button>
                </div>
                <span class="hint-text">
                  Manual mode only fills when you press Alt+Shift+F or click Fill now.
                </span>
              </div>

              <div class="field-group">
                <label class="field-label" for="auto-threshold-slider">
                  <span>Auto-fill threshold</span>
                  <strong class="mono">
                    {Math.round(settings.autoThreshold * 100)}%
                  </strong>
                </label>
                <input
                  id="auto-threshold-slider"
                  type="range"
                  min="0.50"
                  max="0.99"
                  step="0.01"
                  value={settings.autoThreshold}
                  onInput={(e) => {
                    const nextAuto = Number(e.currentTarget.value);
                    void persistSettings({
                      ...settings,
                      autoThreshold: nextAuto,
                      suggestThreshold: Math.min(settings.suggestThreshold, nextAuto)
                    });
                  }}
                />
              </div>

              <div class="field-group">
                <label class="field-label" for="suggest-threshold-slider">
                  <span>Suggest (&quot;Fill?&quot;) threshold</span>
                  <strong class="mono">
                    {Math.round(settings.suggestThreshold * 100)}%
                  </strong>
                </label>
                <input
                  id="suggest-threshold-slider"
                  type="range"
                  min="0.20"
                  max={settings.autoThreshold}
                  step="0.01"
                  value={settings.suggestThreshold}
                  onInput={(e) =>
                    void persistSettings({
                      ...settings,
                      suggestThreshold: Number(e.currentTarget.value)
                    })
                  }
                />
              </div>

              <div class="field-group">
                <label class="field-label" for="log-limit-input">
                  <span>Fill log entry limit</span>
                  <span class="hint-text">{logCount} logged (values never saved)</span>
                </label>
                <div class="tag-input-row">
                  <input
                    id="log-limit-input"
                    class="input"
                    type="number"
                    min="10"
                    max="2000"
                    value={settings.logLimit}
                    onChange={(e) =>
                      void persistSettings({
                        ...settings,
                        logLimit: Math.max(10, Number(e.currentTarget.value) || 200)
                      })
                    }
                  />
                  <button
                    type="button"
                    class="btn"
                    onClick={async () => {
                      await clearAllFillLogs();
                      setLogCount(0);
                      setStatusMsg({ kind: "success", text: "Cleared local fill logs." });
                    }}
                  >
                    Clear log
                  </button>
                </div>
              </div>
            </div>

            <div class="field-group" style={{ marginTop: "16px" }}>
              <label class="field-label" for="disabled-site-input">
                <span>Disabled Sites (hostnames)</span>
                <span class="hint-text">QuickFill never runs on these sites</span>
              </label>
              <form class="tag-input-row" onSubmit={handleAddDisabledSite}>
                <input
                  id="disabled-site-input"
                  class="input"
                  type="text"
                  placeholder="e.g. bank.example.com"
                  value={newSiteInput}
                  onInput={(e) => setNewSiteInput(e.currentTarget.value)}
                />
                <button type="submit" class="btn">
                  Disable site
                </button>
              </form>
              <div class="tags-wrap">
                {settings.disabledSites.length === 0 && (
                  <span class="hint-text">No disabled sites.</span>
                )}
                {settings.disabledSites.map((host) => (
                  <span key={host} class="tag mono">
                    {host}
                    <button
                      type="button"
                      class="tag-remove"
                      aria-label={`Re-enable ${host}`}
                      onClick={() =>
                        void persistSettings({
                          ...settings,
                          disabledSites: settings.disabledSites.filter((s) => s !== host)
                        })
                      }
                    >
                      ×
                    </button>
                  </span>
                ))}
              </div>
            </div>
          </section>
        </div>

        <div class="right-col">
          <TestMatcherBox rules={rules} settings={settings} />
        </div>
      </div>

      {editingRule !== null && (
        <RuleModal
          rule={editingRule === "new" ? null : editingRule}
          allRules={rules}
          onSave={handleSaveRule}
          onClose={() => setEditingRule(null)}
        />
      )}
    </div>
  );
}

const mountEl = document.getElementById("app");
if (mountEl) {
  render(<OptionsApp />, mountEl);
}
