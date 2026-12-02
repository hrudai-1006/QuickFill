import type { FieldSignals } from "../core/types";

export type FillableElement =
  | HTMLInputElement
  | HTMLTextAreaElement
  | HTMLSelectElement;

const ALLOWED_INPUT_TYPES = new Set([
  "",
  "text",
  "email",
  "tel",
  "url",
  "number",
  "date",
  "month"
]);

const SKIP_AUTOCOMPLETE_EXACT = new Set([
  "one-time-code",
  "new-password",
  "current-password",
  "webauthn"
]);

const SENSITIVE_ATTR_SUBSTRINGS = [
  "card",
  "cvv",
  "cvc",
  "otp",
  "captcha",
  "passwd",
  "password"
];

const SENSITIVE_TEXT_REGEX =
  /\b(cvv|cvc|otp|captcha|password|passcode|credit\s*card|debit\s*card|card\s*number|security\s*code|one[\s-]*time\s*code|verification\s*code|pin\s*number)\b/i;

const SELECT_PLACEHOLDER_REGEX = /^(select|choose|pick|--+|please\s+select|\s*)$/i;

const IGNORED_TEXT_TAGS = new Set([
  "INPUT",
  "TEXTAREA",
  "SELECT",
  "OPTION",
  "OPTGROUP",
  "SCRIPT",
  "STYLE",
  "NOSCRIPT",
  "TEMPLATE",
  "SVG"
]);

/**
 * Extracts visible text inside an element while ignoring nested form controls and UI overlays.
 */
function getCleanElementText(node: Element | null): string {
  if (!node) return "";
  if (node.getAttribute("data-quickfill-ui") === "true") return "";

  const parts: string[] = [];
  const walk = (current: Node) => {
    if (current.nodeType === Node.TEXT_NODE) {
      const text = current.textContent?.trim();
      if (text) parts.push(text);
      return;
    }
    if (current.nodeType !== Node.ELEMENT_NODE) return;
    const elem = current as Element;
    if (IGNORED_TEXT_TAGS.has(elem.tagName)) return;
    if (elem.getAttribute("data-quickfill-ui") === "true") return;
    if (elem.getAttribute("aria-hidden") === "true" && elem.textContent?.trim() === "*") {
      return;
    }
    for (const child of Array.from(elem.childNodes)) {
      walk(child);
    }
  };

  walk(node);
  return parts.join(" ").replace(/\s+/g, " ").trim();
}

function isElementHidden(el: HTMLElement): boolean {
  if (el.hidden) return true;
  if (el.getAttribute("aria-hidden") === "true") return true;
  try {
    const view = el.ownerDocument?.defaultView;
    const style = view?.getComputedStyle?.(el);
    if (style) {
      if (style.display === "none" || style.visibility === "hidden") {
        return true;
      }
    }
  } catch {
    // Ignore computed style errors in non-browser DOM mocks
  }
  return false;
}

function getElementInputType(el: FillableElement): string {
  if (el.tagName === "TEXTAREA") return "textarea";
  if (el.tagName === "SELECT") return "select";
  const attrType = el.getAttribute("type");
  const propType = (el as HTMLInputElement).type;
  return (attrType || propType || "text").trim().toLowerCase();
}

function queryByIdInRoot(root: Node, id: string): Element | null {
  if (!id) return null;
  const docOrShadow = root as Partial<Document | ShadowRoot>;
  if (typeof docOrShadow.getElementById === "function") {
    const found = docOrShadow.getElementById(id);
    if (found) return found;
  }
  if (typeof docOrShadow.querySelector === "function") {
    try {
      const escaped = typeof CSS !== "undefined" && CSS.escape ? CSS.escape(id) : id.replace(/([^\w-])/g, "\\$1");
      const found = docOrShadow.querySelector(`#${escaped}`);
      if (found) return found;
    } catch {
      // ignore selector escape failures
    }
  }
  return document.getElementById(id);
}

function collectLabelTexts(el: FillableElement): string[] {
  const seen = new Set<string>();
  const results: string[] = [];
  const pushText = (raw: string) => {
    const trimmed = raw.replace(/\s+/g, " ").trim();
    if (!trimmed || seen.has(trimmed)) return;
    seen.add(trimmed);
    results.push(trimmed);
  };

  const root = el.getRootNode();

  // 1. <label for="...">
  if (el.id) {
    const rootQueryable = root as Partial<Document | ShadowRoot>;
    if (typeof rootQueryable.querySelectorAll === "function") {
      try {
        const escaped =
          typeof CSS !== "undefined" && CSS.escape
            ? CSS.escape(el.id)
            : el.id.replace(/([^\w-])/g, "\\$1");
        const labels = rootQueryable.querySelectorAll(`label[for="${escaped}"]`);
        for (const label of Array.from(labels)) {
          pushText(getCleanElementText(label));
        }
      } catch {
        // Fallback iteration if CSS selector fails
        const allLabels = rootQueryable.querySelectorAll("label[for]");
        for (const label of Array.from(allLabels)) {
          if (label.getAttribute("for") === el.id) {
            pushText(getCleanElementText(label));
          }
        }
      }
    }
  }

  // Native el.labels (for light DOM)
  if ("labels" in el && el.labels) {
    for (const label of Array.from(el.labels)) {
      pushText(getCleanElementText(label));
    }
  }

  // 2. Wrapping <label>
  const wrappingLabel = el.closest("label");
  if (wrappingLabel) {
    pushText(getCleanElementText(wrappingLabel));
  }

  // 3. aria-labelledby (handles Google Forms div[role=heading] and multi-id refs)
  const labelledBy = el.getAttribute("aria-labelledby");
  if (labelledBy) {
    const ids = labelledBy.trim().split(/\s+/);
    for (const refId of ids) {
      const target = queryByIdInRoot(root, refId);
      if (target) {
        pushText(getCleanElementText(target));
      }
    }
  }

  return results;
}

function findNearbyText(el: FillableElement): string {
  const candidates: string[] = [];
  const seen = new Set<string>();

  const addCandidate = (text: string) => {
    const clean = text.replace(/\s+/g, " ").trim();
    if (!clean || clean.length > 140 || seen.has(clean)) return;
    seen.add(clean);
    candidates.push(clean);
  };

  // Table layout: preceding <td> or <th> in the same row
  const cell = el.closest("td, th");
  if (cell) {
    let prevCell = cell.previousElementSibling;
    while (prevCell) {
      if (
        (prevCell.tagName === "TD" || prevCell.tagName === "TH") &&
        !prevCell.querySelector("input, textarea, select")
      ) {
        addCandidate(getCleanElementText(prevCell));
        break;
      }
      prevCell = prevCell.previousElementSibling;
    }
  }

  // Walk preceding siblings and up to 3 container ancestors for headings/labels
  let current: Element | null = el;
  for (let depth = 0; depth < 3 && current && candidates.length < 2; depth++) {
    let prev = current.previousElementSibling;
    let steps = 0;
    while (prev && steps < 3 && candidates.length < 2) {
      steps++;
      const tag = prev.tagName;
      if (
        tag !== "BUTTON" &&
        prev.getAttribute("role") !== "button" &&
        !prev.querySelector("input, textarea, select")
      ) {
        addCandidate(getCleanElementText(prev));
      } else {
        const heading = prev.querySelector("h1, h2, h3, h4, h5, h6, [role='heading'], legend");
        if (heading && !heading.querySelector("input, textarea, select")) {
          addCandidate(getCleanElementText(heading));
        }
      }
      prev = prev.previousElementSibling;
    }

    const parent: Element | null = current.parentElement;
    if (!parent || parent.tagName === "FORM" || parent.tagName === "BODY") break;
    if (parent.tagName === "FIELDSET") {
      const legend = parent.querySelector(":scope > legend");
      if (legend) addCandidate(getCleanElementText(legend));
    }
    current = parent;
  }

  return candidates.join(" ").trim();
}

/**
 * Builds FieldSignals from a DOM form control.
 */
export function extractFieldSignals(el: FillableElement): FieldSignals {
  const tag = el.tagName.toLowerCase();
  const type = getElementInputType(el);
  const autocomplete = el.getAttribute("autocomplete") || "";
  const name = el.getAttribute("name") || "";
  const id = el.id || "";
  const ariaLabel = el.getAttribute("aria-label") || "";
  const placeholder =
    "placeholder" in el && typeof el.placeholder === "string"
      ? el.placeholder
      : el.getAttribute("placeholder") || "";
  const labelTexts = collectLabelTexts(el);
  const nearbyText = findNearbyText(el);

  return {
    tag,
    type,
    autocomplete,
    name,
    id,
    labelTexts,
    placeholder,
    ariaLabel,
    nearbyText
  };
}

export function getPrimaryLabelForLog(signals: FieldSignals): string {
  return (
    signals.labelTexts[0] ||
    signals.ariaLabel ||
    signals.placeholder ||
    signals.name ||
    signals.id ||
    signals.nearbyText ||
    "(unlabeled field)"
  );
}

/**
 * Returns true if the element already has user/prefilled content and must not be overwritten.
 */
export function isFieldAlreadyFilled(el: FillableElement): boolean {
  if (el.tagName === "SELECT") {
    const select = el as HTMLSelectElement;
    if (select.dataset.quickfillFilled === "true") return true;
    if (select.selectedIndex > 0) return true;
    const firstOpt = select.options[0];
    if (!firstOpt) return false;
    const firstVal = firstOpt.value.trim();
    const firstText = (firstOpt.textContent || "").trim();
    const isPlaceholderOption =
      firstOpt.disabled ||
      firstVal === "" ||
      SELECT_PLACEHOLDER_REGEX.test(firstText);
    if (isPlaceholderOption) return false;
    return (
      firstOpt.hasAttribute("selected") ||
      select.dataset.quickfillUserModified === "true"
    );
  }

  return el.value.trim().length > 0;
}

/**
 * Returns true for fields QuickFill must NEVER touch (passwords, payment cards, OTP, captcha,
 * hidden/disabled/readonly, search inputs, etc.).
 */
export function shouldAlwaysSkipElement(
  el: FillableElement,
  signals: FieldSignals
): boolean {
  if (el.disabled) return true;
  if ("readOnly" in el && el.readOnly) return true;
  if (el.getAttribute("aria-disabled") === "true") return true;
  if (el.getAttribute("aria-readonly") === "true") return true;
  if (isElementHidden(el)) return true;

  if (el.tagName === "INPUT") {
    const typeLower = getElementInputType(el);
    if (!ALLOWED_INPUT_TYPES.has(typeLower)) return true;
    if (el.getAttribute("role") === "searchbox") return true;
    if (el.closest("[role='search']")) return true;
  }

  // Check autocomplete for cc-* or one-time-code / passwords
  const autoTokens = signals.autocomplete.trim().toLowerCase().split(/\s+/).filter(Boolean);
  for (const token of autoTokens) {
    if (token.startsWith("cc-") || SKIP_AUTOCOMPLETE_EXACT.has(token)) {
      return true;
    }
  }

  // Check name/id substrings: card, cvv, cvc, otp, captcha, password
  const nameLower = signals.name.toLowerCase();
  const idLower = signals.id.toLowerCase();
  for (const needle of SENSITIVE_ATTR_SUBSTRINGS) {
    if (nameLower.includes(needle) || idLower.includes(needle)) {
      return true;
    }
  }

  // Check visible labels / placeholder / aria-label for sensitive words
  const visibleTexts = [
    ...signals.labelTexts,
    signals.placeholder,
    signals.ariaLabel
  ];
  for (const text of visibleTexts) {
    if (text && SENSITIVE_TEXT_REGEX.test(text)) {
      return true;
    }
  }

  return false;
}

/**
 * Collects candidate input, textarea, and select elements recursively, walking open shadow roots.
 */
export function collectCandidateElements(
  root: Document | ShadowRoot | Element
): FillableElement[] {
  const results: FillableElement[] = [];

  const visit = (container: Document | ShadowRoot | Element) => {
    if (
      container instanceof Element &&
      container.getAttribute("data-quickfill-ui") === "true"
    ) {
      return;
    }

    const elements = container.querySelectorAll("*");
    for (const node of Array.from(elements)) {
      if (node.getAttribute("data-quickfill-ui") === "true") continue;

      if (
        node.tagName === "INPUT" ||
        node.tagName === "TEXTAREA" ||
        node.tagName === "SELECT"
      ) {
        results.push(node as FillableElement);
      }

      if (node.shadowRoot) {
        visit(node.shadowRoot);
      }
    }
  };

  visit(root);
  return results;
}
