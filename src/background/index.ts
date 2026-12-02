import { applyCorrection } from "../core/matcher";
import {
  getSiteKey,
  type FillScanSummary,
  type QuickFillMessage
} from "../shared/messages";
import {
  clearTabLog,
  getTabLogEntries,
  loadRulesAndSettings,
  recordTabLogEntries,
  saveRules,
  updateTabLogEntry
} from "../shared/storage";

async function updateBadgeForTab(tabId: number): Promise<void> {
  try {
    const tab = await chrome.tabs.get(tabId);
    const hostname = getSiteKey(tab.url || "");
    const { settings } = await loadRulesAndSettings();

    if (settings.disabledSites.includes(hostname)) {
      await chrome.action.setBadgeText({ tabId, text: "OFF" });
      await chrome.action.setBadgeBackgroundColor({ tabId, color: "#64748b" });
      return;
    }

    const entries = await getTabLogEntries(tabId, hostname);
    const filledCount = entries.filter((e) => e.decision === "FILL").length;
    const suggestCount = entries.filter((e) => e.decision === "SUGGEST").length;

    if (filledCount > 0) {
      await chrome.action.setBadgeText({ tabId, text: String(filledCount) });
      await chrome.action.setBadgeBackgroundColor({ tabId, color: "#16a34a" });
    } else if (suggestCount > 0) {
      await chrome.action.setBadgeText({ tabId, text: "?" });
      await chrome.action.setBadgeBackgroundColor({ tabId, color: "#ca8a04" });
    } else {
      await chrome.action.setBadgeText({ tabId, text: "" });
    }
  } catch {
    // Tab may have closed or be inaccessible
  }
}

function isInjectableUrl(url?: string): boolean {
  if (!url) return false;
  return (
    url.startsWith("http://") ||
    url.startsWith("https://") ||
    url.startsWith("file://")
  );
}

async function triggerFillOnTab(tabId: number): Promise<FillScanSummary> {
  const empty: FillScanSummary = {
    ok: false,
    filledCount: 0,
    suggestCount: 0,
    entries: []
  };

  try {
    const response = (await chrome.tabs.sendMessage(tabId, {
      type: "QUICKFILL_FILL_NOW"
    } satisfies QuickFillMessage)) as FillScanSummary | undefined;
    await updateBadgeForTab(tabId);
    return response ?? empty;
  } catch {
    // Fallback: inject content script into already-open tabs using scripting permission
    try {
      const tab = await chrome.tabs.get(tabId);
      if (!isInjectableUrl(tab.url)) return empty;

      await chrome.scripting.executeScript({
        target: { tabId, allFrames: true },
        files: ["content.js"]
      });

      const response = (await chrome.tabs.sendMessage(tabId, {
        type: "QUICKFILL_FILL_NOW"
      } satisfies QuickFillMessage)) as FillScanSummary | undefined;
      await updateBadgeForTab(tabId);
      return response ?? empty;
    } catch {
      return empty;
    }
  }
}

chrome.runtime.onInstalled.addListener(() => {
  void loadRulesAndSettings();
});

chrome.commands.onCommand.addListener((command) => {
  if (command !== "fill-now") return;
  void (async () => {
    const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
    const activeTab = tabs[0];
    if (activeTab?.id !== undefined) {
      await triggerFillOnTab(activeTab.id);
    }
  })();
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
  if (changeInfo.status === "loading") {
    void clearTabLog(tabId).then(() => updateBadgeForTab(tabId));
  }
});

chrome.tabs.onRemoved.addListener((tabId) => {
  void clearTabLog(tabId);
});

chrome.tabs.onActivated.addListener((activeInfo) => {
  void updateBadgeForTab(activeInfo.tabId);
});

chrome.runtime.onMessage.addListener(
  (msg: QuickFillMessage, sender, sendResponse) => {
    if (!msg || typeof msg !== "object") return false;

    if (msg.type === "QUICKFILL_LOG_RESULTS") {
      const tabId = sender.tab?.id;
      if (tabId === undefined) {
        sendResponse({ ok: false });
        return false;
      }
      void (async () => {
        const { settings } = await loadRulesAndSettings();
        await recordTabLogEntries(
          tabId,
          msg.hostname,
          msg.entries,
          settings.logLimit
        );
        await updateBadgeForTab(tabId);
        sendResponse({ ok: true });
      })();
      return true;
    }

    if (msg.type === "QUICKFILL_TRIGGER_FILL") {
      void triggerFillOnTab(msg.tabId).then((summary) => sendResponse(summary));
      return true;
    }

    if (msg.type === "QUICKFILL_GET_TAB_STATE") {
      void (async () => {
        const [{ rules, settings }, entries] = await Promise.all([
          loadRulesAndSettings(),
          getTabLogEntries(msg.tabId, msg.hostname)
        ]);
        sendResponse({ rules, settings, entries });
      })();
      return true;
    }

    if (msg.type === "QUICKFILL_APPLY_CORRECTION") {
      void (async () => {
        const { rules } = await loadRulesAndSettings();
        const updatedRules = applyCorrection(rules, {
          wrongRuleId: msg.wrongRuleId,
          targetRuleId: msg.targetRuleId,
          labelText: msg.labelText
        });
        await saveRules(updatedRules);

        const targetRule = msg.targetRuleId
          ? updatedRules.find((r) => r.id === msg.targetRuleId) ?? null
          : null;

        await updateTabLogEntry(msg.tabId, msg.logEntryId, (entry) => ({
          ...entry,
          correctedToRuleKey: targetRule ? targetRule.key : "__NONE__"
        }));

        try {
          await chrome.tabs.sendMessage(msg.tabId, {
            type: "QUICKFILL_RE_EVALUATE"
          } satisfies QuickFillMessage);
        } catch {
          // Tab might not have content script active
        }

        await updateBadgeForTab(msg.tabId);
        sendResponse({ ok: true, rules: updatedRules });
      })();
      return true;
    }

    if (msg.type === "QUICKFILL_REFRESH_BADGE") {
      void (async () => {
        if (msg.tabId !== undefined) {
          await updateBadgeForTab(msg.tabId);
        } else {
          const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
          if (tabs[0]?.id !== undefined) {
            await updateBadgeForTab(tabs[0].id);
          }
        }
        sendResponse({ ok: true });
      })();
      return true;
    }

    return false;
  }
);
