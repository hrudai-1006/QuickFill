import type { FillableElement } from "./extract";

type OverlayKind = "filled" | "suggest";

type OverlayEntry = {
  element: FillableElement;
  kind: OverlayKind;
  label: string;
  confidencePct: number;
  originalOutline: string;
  originalOutlineOffset: string;
  originalTitle: string | null;
  chip?: HTMLButtonElement;
  onMouseEnter?: () => void;
  onMouseLeave?: () => void;
  onFocus?: () => void;
  onBlur?: () => void;
};

/**
 * Manages non-intrusive visual indicators on matched form fields:
 * - Filled fields: subtle green outline + "<rule label> - <confidence>%" tooltip
 * - Suggested fields: yellow outline + inline "Fill?" chip (click to fill)
 * All overlay DOM lives inside a single fixed ShadowRoot container so page layout
 * and React/Vue reconciliation are never disturbed.
 */
export class OverlayManager {
  private host: HTMLDivElement | null = null;
  private shadow: ShadowRoot | null = null;
  private tooltipEl: HTMLDivElement | null = null;
  private fillAllBarEl: HTMLDivElement | null = null;
  private entries = new Map<FillableElement, OverlayEntry>();
  private rafPending = false;
  private listenersAttached = false;

  private readonly handleViewportChange = () => {
    if (this.rafPending) return;
    this.rafPending = true;
    window.requestAnimationFrame(() => {
      this.rafPending = false;
      this.repositionAll();
    });
  };

  private ensureHost(): ShadowRoot {
    if (this.host && this.host.isConnected && this.shadow) {
      return this.shadow;
    }

    const host = document.createElement("div");
    host.setAttribute("data-quickfill-ui", "true");
    host.style.position = "fixed";
    host.style.inset = "0";
    host.style.pointerEvents = "none";
    host.style.zIndex = "2147483646";
    host.style.margin = "0";
    host.style.padding = "0";

    const shadow = host.attachShadow({ mode: "open" });

    const tooltip = document.createElement("div");
    tooltip.style.position = "fixed";
    tooltip.style.display = "none";
    tooltip.style.pointerEvents = "none";
    tooltip.style.background = "#0f172a";
    tooltip.style.color = "#f8fafc";
    tooltip.style.border = "1px solid rgba(34, 197, 94, 0.55)";
    tooltip.style.borderRadius = "6px";
    tooltip.style.padding = "4px 8px";
    tooltip.style.fontFamily =
      "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif";
    tooltip.style.fontSize = "11px";
    tooltip.style.fontWeight = "600";
    tooltip.style.lineHeight = "1.2";
    tooltip.style.whiteSpace = "nowrap";
    tooltip.style.boxShadow = "0 4px 12px rgba(15, 23, 42, 0.28)";
    tooltip.style.zIndex = "2147483647";
    shadow.appendChild(tooltip);

    (document.documentElement || document.body).appendChild(host);
    this.host = host;
    this.shadow = shadow;
    this.tooltipEl = tooltip;

    if (!this.listenersAttached) {
      window.addEventListener("scroll", this.handleViewportChange, true);
      window.addEventListener("resize", this.handleViewportChange, true);
      this.listenersAttached = true;
    }

    return shadow;
  }

  markFilled(el: FillableElement, ruleLabel: string, confidence: number): void {
    this.clearElement(el);
    this.ensureHost();

    const confidencePct = Math.round(confidence * 100);
    const tooltipText = `${ruleLabel} - ${confidencePct}%`;

    const originalOutline = el.style.outline;
    const originalOutlineOffset = el.style.outlineOffset;
    const originalTitle = el.getAttribute("title");

    el.style.outline = "2px solid rgba(22, 163, 74, 0.72)";
    el.style.outlineOffset = "1px";
    if (!originalTitle) {
      el.setAttribute("title", tooltipText);
    }

    const showTip = () => this.showTooltip(el, tooltipText);
    const hideTip = () => this.hideTooltip();

    el.addEventListener("mouseenter", showTip);
    el.addEventListener("mouseleave", hideTip);
    el.addEventListener("focus", showTip);
    el.addEventListener("blur", hideTip);

    this.entries.set(el, {
      element: el,
      kind: "filled",
      label: ruleLabel,
      confidencePct,
      originalOutline,
      originalOutlineOffset,
      originalTitle,
      onMouseEnter: showTip,
      onMouseLeave: hideTip,
      onFocus: showTip,
      onBlur: hideTip
    });
  }

  markSuggest(
    el: FillableElement,
    ruleLabel: string,
    confidence: number,
    onAccept: () => void
  ): void {
    this.clearElement(el);
    const shadow = this.ensureHost();

    const confidencePct = Math.round(confidence * 100);
    const originalOutline = el.style.outline;
    const originalOutlineOffset = el.style.outlineOffset;
    const originalTitle = el.getAttribute("title");

    el.style.outline = "2px solid rgba(234, 179, 8, 0.88)";
    el.style.outlineOffset = "1px";

    const chip = document.createElement("button");
    chip.type = "button";
    chip.textContent = "Fill?";
    chip.title = `${ruleLabel} - ${confidencePct}% (click to fill)`;
    chip.setAttribute("aria-label", `Fill ${ruleLabel} (${confidencePct}% confidence)`);
    chip.style.position = "fixed";
    chip.style.pointerEvents = "auto";
    chip.style.cursor = "pointer";
    chip.style.background = "#fef08a";
    chip.style.color = "#713f12";
    chip.style.border = "1px solid #eab308";
    chip.style.borderRadius = "9999px";
    chip.style.padding = "2px 8px";
    chip.style.fontFamily =
      "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif";
    chip.style.fontSize = "11px";
    chip.style.fontWeight = "700";
    chip.style.lineHeight = "1.3";
    chip.style.boxShadow = "0 2px 6px rgba(0, 0, 0, 0.16)";
    chip.style.zIndex = "2147483647";

    chip.addEventListener("mousedown", (e) => {
      e.preventDefault();
      e.stopPropagation();
    });
    chip.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      onAccept();
    });

    shadow.appendChild(chip);

    const entry: OverlayEntry = {
      element: el,
      kind: "suggest",
      label: ruleLabel,
      confidencePct,
      originalOutline,
      originalOutlineOffset,
      originalTitle,
      chip
    };
    this.entries.set(el, entry);
    this.positionChip(entry);
  }

  clearElement(el: FillableElement): void {
    const entry = this.entries.get(el);
    if (!entry) return;

    el.style.outline = entry.originalOutline;
    el.style.outlineOffset = entry.originalOutlineOffset;
    if (entry.originalTitle === null) {
      el.removeAttribute("title");
    } else {
      el.setAttribute("title", entry.originalTitle);
    }

    if (entry.onMouseEnter) el.removeEventListener("mouseenter", entry.onMouseEnter);
    if (entry.onMouseLeave) el.removeEventListener("mouseleave", entry.onMouseLeave);
    if (entry.onFocus) el.removeEventListener("focus", entry.onFocus);
    if (entry.onBlur) el.removeEventListener("blur", entry.onBlur);
    if (entry.chip) entry.chip.remove();

    this.entries.delete(el);
    this.hideTooltip();
  }

  setFillAllAction(count: number, onFillAll: () => void): void {
    this.clearFillAllAction();
    if (count < 2) return;

    const shadow = this.ensureHost();
    const bar = document.createElement("div");
    bar.style.position = "fixed";
    bar.style.right = "16px";
    bar.style.bottom = "16px";
    bar.style.display = "inline-flex";
    bar.style.alignItems = "center";
    bar.style.gap = "6px";
    bar.style.pointerEvents = "auto";
    bar.style.background = "#0f172a";
    bar.style.color = "#f8fafc";
    bar.style.border = "1px solid rgba(234, 179, 8, 0.7)";
    bar.style.borderRadius = "9999px";
    bar.style.padding = "5px 6px 5px 12px";
    bar.style.fontFamily =
      "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif";
    bar.style.fontSize = "12px";
    bar.style.fontWeight = "600";
    bar.style.boxShadow = "0 8px 24px rgba(15, 23, 42, 0.28)";
    bar.style.zIndex = "2147483647";

    const fillBtn = document.createElement("button");
    fillBtn.type = "button";
    fillBtn.textContent = `QuickFill: Fill all (${count})`;
    fillBtn.style.background = "#059669";
    fillBtn.style.color = "#ffffff";
    fillBtn.style.border = "none";
    fillBtn.style.borderRadius = "9999px";
    fillBtn.style.padding = "4px 10px";
    fillBtn.style.fontSize = "12px";
    fillBtn.style.fontWeight = "700";
    fillBtn.style.cursor = "pointer";
    fillBtn.addEventListener("mousedown", (e) => {
      e.preventDefault();
      e.stopPropagation();
    });
    fillBtn.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      onFillAll();
    });

    const closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.textContent = "×";
    closeBtn.title = "Dismiss";
    closeBtn.setAttribute("aria-label", "Dismiss Fill all bar");
    closeBtn.style.background = "transparent";
    closeBtn.style.color = "#94a3b8";
    closeBtn.style.border = "none";
    closeBtn.style.padding = "2px 6px";
    closeBtn.style.fontSize = "15px";
    closeBtn.style.lineHeight = "1";
    closeBtn.style.cursor = "pointer";
    closeBtn.addEventListener("mousedown", (e) => {
      e.preventDefault();
      e.stopPropagation();
    });
    closeBtn.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.clearFillAllAction();
    });

    bar.appendChild(fillBtn);
    bar.appendChild(closeBtn);
    shadow.appendChild(bar);
    this.fillAllBarEl = bar;
  }

  clearFillAllAction(): void {
    if (this.fillAllBarEl) {
      this.fillAllBarEl.remove();
      this.fillAllBarEl = null;
    }
  }

  getSuggestCount(): number {
    let count = 0;
    for (const entry of this.entries.values()) {
      if (entry.kind === "suggest" && entry.element.isConnected) {
        count += 1;
      }
    }
    return count;
  }

  clearAll(): void {
    this.clearFillAllAction();
    for (const el of Array.from(this.entries.keys())) {
      this.clearElement(el);
    }
    this.hideTooltip();
    if (this.host) {
      this.host.remove();
      this.host = null;
      this.shadow = null;
      this.tooltipEl = null;
    }
    if (this.listenersAttached) {
      window.removeEventListener("scroll", this.handleViewportChange, true);
      window.removeEventListener("resize", this.handleViewportChange, true);
      this.listenersAttached = false;
    }
  }

  private positionChip(entry: OverlayEntry): void {
    const chip = entry.chip;
    if (!chip) return;
    const el = entry.element;
    if (!el.isConnected) {
      this.clearElement(el);
      return;
    }

    const rect = el.getBoundingClientRect();
    const visible =
      rect.width > 0 &&
      rect.height > 0 &&
      rect.bottom >= 0 &&
      rect.top <= window.innerHeight &&
      rect.right >= 0 &&
      rect.left <= window.innerWidth;

    if (!visible) {
      chip.style.display = "none";
      return;
    }

    chip.style.display = "inline-flex";
    chip.style.alignItems = "center";
    const chipWidth = chip.offsetWidth || 44;
    const chipHeight = chip.offsetHeight || 20;
    const left = Math.max(4, Math.min(window.innerWidth - chipWidth - 4, rect.right - chipWidth - 6));
    const top = Math.max(4, rect.top + (rect.height - chipHeight) / 2);

    chip.style.left = `${Math.round(left)}px`;
    chip.style.top = `${Math.round(top)}px`;
  }

  private repositionAll(): void {
    for (const entry of Array.from(this.entries.values())) {
      if (!entry.element.isConnected) {
        this.clearElement(entry.element);
        continue;
      }
      if (entry.kind === "suggest") {
        this.positionChip(entry);
      }
    }
  }

  private showTooltip(el: FillableElement, text: string): void {
    if (!this.tooltipEl || !el.isConnected) return;
    const rect = el.getBoundingClientRect();
    if (rect.width === 0 && rect.height === 0) return;

    this.tooltipEl.textContent = text;
    this.tooltipEl.style.display = "block";

    const tipRect = this.tooltipEl.getBoundingClientRect();
    const top =
      rect.top - tipRect.height - 6 >= 4
        ? rect.top - tipRect.height - 6
        : rect.bottom + 6;
    const left = Math.max(
      4,
      Math.min(window.innerWidth - tipRect.width - 4, rect.left)
    );

    this.tooltipEl.style.top = `${Math.round(top)}px`;
    this.tooltipEl.style.left = `${Math.round(left)}px`;
  }

  private hideTooltip(): void {
    if (this.tooltipEl) {
      this.tooltipEl.style.display = "none";
    }
  }
}
