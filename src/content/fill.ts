import type { FillableElement } from "./extract";

function getNativeValueSetter(
  el: FillableElement
): ((v: string) => void) | undefined {
  const win = el.ownerDocument?.defaultView;
  if (el.tagName === "TEXTAREA") {
    const proto = win?.HTMLTextAreaElement?.prototype ?? HTMLTextAreaElement.prototype;
    return Object.getOwnPropertyDescriptor(proto, "value")?.set;
  }
  if (el.tagName === "SELECT") {
    const proto = win?.HTMLSelectElement?.prototype ?? HTMLSelectElement.prototype;
    return Object.getOwnPropertyDescriptor(proto, "value")?.set;
  }
  const proto = win?.HTMLInputElement?.prototype ?? HTMLInputElement.prototype;
  return Object.getOwnPropertyDescriptor(proto, "value")?.set;
}

function dispatchInputEvent(el: FillableElement, value: string): void {
  const win = el.ownerDocument?.defaultView;
  const InputEventCtor = win?.InputEvent ?? (typeof InputEvent !== "undefined" ? InputEvent : null);
  if (InputEventCtor) {
    try {
      el.dispatchEvent(
        new InputEventCtor("input", {
          bubbles: true,
          composed: true,
          data: value,
          inputType: "insertText"
        })
      );
      return;
    } catch {
      // Fallback to standard Event below if DOM mock rejects InputEventInit
    }
  }
  el.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
}

function dispatchFillEvents(el: FillableElement, value: string, includeFocusCycle: boolean): void {
  if (includeFocusCycle) {
    try {
      el.dispatchEvent(new FocusEvent("focusin", { bubbles: true, composed: true }));
      el.dispatchEvent(new FocusEvent("focus", { bubbles: false }));
    } catch {
      // Ignore if FocusEvent constructor is unavailable in minimal mocks
    }
  }

  dispatchInputEvent(el, value);
  el.dispatchEvent(new Event("change", { bubbles: true, composed: true }));

  if (includeFocusCycle) {
    try {
      el.dispatchEvent(new FocusEvent("focusout", { bubbles: true, composed: true }));
      el.dispatchEvent(new FocusEvent("blur", { bubbles: false }));
    } catch {
      // Ignore
    }
  }
}

function matchSelectOption(
  select: HTMLSelectElement,
  targetValue: string
): HTMLOptionElement | null {
  const normalizedTarget = targetValue.trim().toLowerCase();
  if (!normalizedTarget) return null;

  const options = Array.from(select.options).filter((o) => !o.disabled);

  // 1. Exact value match
  for (const opt of options) {
    if (opt.value.trim().toLowerCase() === normalizedTarget) {
      return opt;
    }
  }

  // 2. Exact visible text match
  for (const opt of options) {
    if ((opt.textContent || "").trim().toLowerCase() === normalizedTarget) {
      return opt;
    }
  }

  // 3. Unique unambiguous prefix/substring match on visible text
  if (normalizedTarget.length >= 3) {
    const partialMatches = options.filter((opt) => {
      const txt = (opt.textContent || "").trim().toLowerCase();
      return txt.startsWith(normalizedTarget) || txt.includes(normalizedTarget);
    });
    if (partialMatches.length === 1) {
      return partialMatches[0] ?? null;
    }
  }

  return null;
}

/**
 * Sets a form field's value using the native prototype setter and dispatches
 * bubbling `input` and `change` events so React/Angular/Vue controlled inputs accept it.
 * Never submits forms or clicks buttons.
 */
export function fillElement(el: FillableElement, value: string): boolean {
  if (!value || !el.isConnected) return false;

  if (el.tagName === "SELECT") {
    const select = el as HTMLSelectElement;
    const matched = matchSelectOption(select, value);
    if (!matched) return false;

    const nativeSetter = getNativeValueSetter(select);
    if (nativeSetter) {
      nativeSetter.call(select, matched.value);
    } else {
      select.value = matched.value;
    }
    select.dataset.quickfillFilled = "true";
    dispatchFillEvents(select, matched.value, false);
    return true;
  }

  const nativeSetter = getNativeValueSetter(el);
  if (nativeSetter) {
    nativeSetter.call(el, value);
  } else {
    el.value = value;
  }

  // HTML5 date/month inputs clear invalidly formatted strings back to ""
  const inputType = el.tagName === "INPUT" ? (el as HTMLInputElement).type : "";
  if ((inputType === "date" || inputType === "month") && !el.value) {
    return false;
  }

  el.dataset.quickfillFilled = "true";
  dispatchFillEvents(el, value, true);
  return true;
}
