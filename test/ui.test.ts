// @vitest-environment jsdom
import { h, render } from "preact";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createDefaultRules, DEFAULT_SETTINGS, applyCorrection } from "../src/core";
import type { FillLogEntry, Rule, Settings } from "../src/core/types";

type StorageListener = (
  changes: Record<string, { oldValue?: unknown; newValue?: unknown }>,
  area: string
) => void;

function setupMockChrome(initialRules?: Rule[], initialSettings?: Settings) {
  const store: Record<string, unknown> = {
    rules: initialRules ?? createDefaultRules(),
    settings: initialSettings ?? { ...DEFAULT_SETTINGS },
    fillLog: [] as FillLogEntry[],
    tabLogs: {
      "42": {
        hostname: "example.com",
        updatedAt: Date.now(),
        entries: [
          {
            id: "qf-1",
            hostname: "example.com",
            labelText: "College Email",
            ruleId: "builtin-email",
            ruleKey: "email",
            ruleLabel: "Email",
            confidence: 0.94,
            decision: "FILL",
            timestamp: Date.now()
          } satisfies FillLogEntry
        ]
      }
    }
  };

  const listeners = new Set<StorageListener>();
  const sentMessages: unknown[] = [];

  const mockChrome = {
    storage: {
      local: {
        async get(keys: string | string[]) {
          const list = Array.isArray(keys) ? keys : [keys];
          const out: Record<string, unknown> = {};
          for (const k of list) {
            if (k in store) out[k] = structuredClone(store[k]);
          }
          return out;
        },
        async set(patch: Record<string, unknown>) {
          const changes: Record<string, { oldValue?: unknown; newValue?: unknown }> = {};
          for (const [k, v] of Object.entries(patch)) {
            changes[k] = { oldValue: store[k], newValue: structuredClone(v) };
            store[k] = structuredClone(v);
          }
          for (const fn of listeners) {
            fn(changes, "local");
          }
        }
      },
      onChanged: {
        addListener(fn: StorageListener) {
          listeners.add(fn);
        },
        removeListener(fn: StorageListener) {
          listeners.delete(fn);
        }
      }
    },
    tabs: {
      async query() {
        return [{ id: 42, url: "https://example.com/signup" }];
      },
      async sendMessage() {
        return { ok: true };
      }
    },
    runtime: {
      openOptionsPage: vi.fn(),
      async sendMessage(msg: Record<string, unknown>) {
        sentMessages.push(msg);
        if (msg.type === "QUICKFILL_GET_TAB_STATE") {
          const tabLogs = store.tabLogs as Record<string, { entries: FillLogEntry[] }>;
          return {
            rules: structuredClone(store.rules),
            settings: structuredClone(store.settings),
            entries: structuredClone(tabLogs[String(msg.tabId)]?.entries ?? [])
          };
        }
        if (msg.type === "QUICKFILL_TRIGGER_FILL") {
          return { ok: true, filledCount: 3, suggestCount: 1, entries: [] };
        }
        if (msg.type === "QUICKFILL_APPLY_CORRECTION") {
          const updated = applyCorrection(store.rules as Rule[], {
            wrongRuleId: (msg.wrongRuleId as string | null) ?? null,
            targetRuleId: (msg.targetRuleId as string | null) ?? null,
            labelText: String(msg.labelText ?? "")
          });
          store.rules = updated;
          return { ok: true, rules: updated };
        }
        return { ok: true };
      }
    }
  };

  (globalThis as unknown as { chrome: typeof mockChrome }).chrome = mockChrome;
  return { store, sentMessages, mockChrome };
}

async function flushUi() {
  await new Promise((r) => setTimeout(r, 25));
}

describe("Preact UI: OptionsApp & PopupApp", () => {
  let container: HTMLDivElement;

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
  });

  afterEach(() => {
    render(null, container);
    container.remove();
  });

  it("renders OptionsApp with all 21 built-in rules, disabled Delete on built-ins, Test-a-label debugger, and live rule editing", async () => {
    const { store } = setupMockChrome();
    const { OptionsApp } = await import("../src/options/index");

    render(h(OptionsApp, null), container);
    await flushUi();

    const rows = container.querySelectorAll("tbody tr");
    expect(rows.length).toBe(21);

    // Built-in rules cannot be deleted
    const deleteButtons = Array.from(
      container.querySelectorAll<HTMLButtonElement>("tbody button.btn-danger")
    );
    expect(deleteButtons.length).toBe(21);
    expect(deleteButtons.every((b) => b.disabled)).toBe(true);

    // Test-a-label debugger reacts to input
    const testInput = container.querySelector<HTMLInputElement>("#test-label-input")!;
    expect(testInput).toBeTruthy();
    testInput.value = "Company Name";
    testInput.dispatchEvent(new Event("input", { bubbles: true }));
    await flushUi();
    expect(container.textContent).toContain("No matching rule");
    expect(container.textContent).toContain("SKIP");

    testInput.value = "Father's Name";
    testInput.dispatchEvent(new Event("input", { bubbles: true }));
    await flushUi();
    expect(container.textContent).toContain("father_name");
    expect(container.textContent).toContain("85%");

    testInput.value = "First Name *";
    testInput.dispatchEvent(new Event("input", { bubbles: true }));
    await flushUi();
    expect(container.textContent).toContain("First Name");
    expect(container.textContent).toContain("85%");

    // Duplicate a rule -> becomes editable & deletable custom rule
    const firstRowButtons = rows[0]!.querySelectorAll("button");
    const duplicateBtn = Array.from(firstRowButtons).find(
      (b) => b.textContent?.trim() === "Duplicate"
    )!;
    duplicateBtn.click();
    await flushUi();

    const updatedRules = store.rules as Rule[];
    expect(updatedRules.length).toBe(22);
    expect(updatedRules[21]!.builtin).toBe(false);
    expect(updatedRules[21]!.key).toBe("full_name_copy");
  });

  it("renders PopupApp with site toggle, Fill now, Last Fill Log, and 'Wrong? Fix it' learning flow", async () => {
    const customCollege: Rule = {
      id: "custom-college",
      key: "college_email",
      label: "College Email",
      value: "ada@mit.edu",
      keywords: [],
      negativeKeywords: [],
      autocompleteTokens: [],
      inputTypes: [],
      enabled: true,
      builtin: false,
      createdAt: Date.now()
    };
    const { store, sentMessages } = setupMockChrome([
      ...createDefaultRules(),
      customCollege
    ]);
    const { PopupApp } = await import("../src/popup/index");

    render(h(PopupApp, null), container);
    await flushUi();

    expect(container.textContent).toContain("example.com");
    expect(container.textContent).toContain("College Email");
    expect(container.textContent).toContain("FILL 94%");

    // Trigger "Fill now"
    const fillNowBtn = Array.from(container.querySelectorAll("button")).find(
      (b) => b.textContent?.trim() === "Fill now"
    )!;
    fillNowBtn.click();
    await flushUi();
    expect(
      sentMessages.some((m) => (m as { type: string }).type === "QUICKFILL_TRIGGER_FILL")
    ).toBe(true);
    expect(container.textContent).toContain("Filled 3 fields");

    // Open "Wrong? Fix it" and assign to College Email
    const fixBtn = Array.from(container.querySelectorAll("button")).find(
      (b) => b.textContent?.trim() === "Wrong? Fix it"
    )!;
    fixBtn.click();
    await flushUi();

    const selectEl = container.querySelector<HTMLSelectElement>("select.fix-select")!;
    expect(selectEl).toBeTruthy();
    selectEl.value = "custom-college";
    selectEl.dispatchEvent(new Event("change", { bubbles: true }));
    await flushUi();

    const applyBtn = Array.from(container.querySelectorAll("button")).find(
      (b) => b.textContent?.trim() === "Apply Fix"
    )!;
    applyBtn.click();
    await flushUi();

    const nextRules = store.rules as Rule[];
    const learnedCollege = nextRules.find((r) => r.id === "custom-college")!;
    const learnedEmail = nextRules.find((r) => r.id === "builtin-email")!;
    expect(learnedCollege.keywords).toContain("college email");
    expect(learnedEmail.negativeKeywords).toContain("college email");
  });

  it("migrates newly added built-in seed rules into existing chrome.storage.local without overwriting user values", async () => {
    const legacyRules = createDefaultRules()
      .slice(0, 5)
      .map((r) => (r.key === "email" ? { ...r, value: "saved@user.dev" } : r));
    setupMockChrome(legacyRules);
    const { loadRulesAndSettings } = await import("../src/shared/storage");

    const { rules } = await loadRulesAndSettings();
    expect(rules.length).toBe(21);
    expect(rules.find((r) => r.key === "email")?.value).toBe("saved@user.dev");
    expect(rules.some((r) => r.key === "father_name")).toBe(true);
    expect(rules.some((r) => r.key === "college")).toBe(true);
    expect(rules.some((r) => r.key === "branch")).toBe(true);
    expect(rules.some((r) => r.key === "graduation_year")).toBe(true);
    expect(rules.some((r) => r.key === "from_date")).toBe(true);
    expect(rules.some((r) => r.key === "to_date")).toBe(true);
  });
});
