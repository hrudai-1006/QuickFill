// @vitest-environment jsdom
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  DEFAULT_SETTINGS,
  createDefaultRules,
  matchField,
  resolveRuleValue,
  type Rule
} from "../src/core";
import {
  collectCandidateElements,
  extractFieldSignals,
  isFieldAlreadyFilled,
  shouldAlwaysSkipElement,
  type FillableElement
} from "../src/content/extract";
import { fillElement } from "../src/content/fill";
import { OverlayManager } from "../src/content/overlay";

function buildPopulatedRules(): Rule[] {
  const values: Record<string, string> = {
    first_name: "Ada",
    last_name: "Lovelace",
    full_name: "{{first_name}} {{last_name}}",
    father_name: "Lord Byron",
    email: "ada@lovelace.dev",
    phone: "+1-555-0199",
    address_line1: "42 Analytical Engine Way",
    address_line2: "Apt 4B",
    city: "London",
    state: "California",
    postal_code: "94107",
    country: "United States",
    college: "University of London",
    branch: "Mathematics",
    degree: "B.S.",
    graduation_year: "2026",
    from_date: "2022-08-01",
    to_date: "2026-05-15",
    linkedin: "https://linkedin.com/in/adalovelace",
    github: "https://github.com/adalovelace",
    website: "https://lovelace.dev"
  };

  return createDefaultRules().map((r) => ({
    ...r,
    value: values[r.key] ?? ""
  }));
}

function loadFormsDocument(): Document {
  const html = fs.readFileSync(
    path.resolve(__dirname, "forms.html"),
    "utf8"
  );
  document.open();
  document.write(html);
  document.close();

  // jsdom doesn't run inline <script> automatically via document.write unless configured,
  // so attach the Shadow DOM and React-style controlled simulation directly when missing.
  const host = document.getElementById("shadow-host");
  if (host && !host.shadowRoot) {
    const shadow = host.attachShadow({ mode: "open" });
    shadow.innerHTML = `
      <div>
        <label for="shadow-email">Email</label>
        <input id="shadow-email" name="email" type="email" />
        <label for="shadow-city">City</label>
        <input id="shadow-city" name="city" type="text" autocomplete="address-level2" />
        <label for="shadow-zip">Postal Code</label>
        <input id="shadow-zip" name="postal_code" type="text" />
      </div>
    `;
  }

  return document;
}

function runQuickFillPass(
  doc: Document,
  rules: Rule[],
  manualTrigger = false
): {
  filled: Map<string, string>;
  suggested: Map<string, string>;
  skippedSensitive: string[];
} {
  const ruleMap = new Map(rules.map((r) => [r.id, r]));
  const filled = new Map<string, string>();
  const suggested = new Map<string, string>();
  const skippedSensitive: string[] = [];

  const elements = collectCandidateElements(doc);
  for (const el of elements) {
    const signals = extractFieldSignals(el);
    if (shouldAlwaysSkipElement(el, signals)) {
      if (el.id) skippedSensitive.push(el.id);
      continue;
    }
    if (isFieldAlreadyFilled(el)) {
      if (el.id) skippedSensitive.push(el.id);
      continue;
    }

    const res = matchField(signals, rules, DEFAULT_SETTINGS);
    if (res.decision === "SKIP" || !res.best) continue;

    const rule = ruleMap.get(res.best.ruleId);
    if (!rule) continue;
    const val = resolveRuleValue(rule, rules);
    if (!val) continue;

    if (res.decision === "FILL" || manualTrigger) {
      if (fillElement(el, val) && el.id) {
        filled.set(el.id, val);
      }
    } else if (res.decision === "SUGGEST" && el.id) {
      suggested.set(el.id, rule.key);
    }
  }

  return { filled, suggested, skippedSensitive };
}

describe("content/extract + content/fill on test/forms.html", () => {
  it("fills >= 90% of plain, Google-Forms, React-controlled, and Shadow-DOM personal fields and skips 100% of sensitive fields", () => {
    const doc = loadFormsDocument();
    const rules = buildPopulatedRules();

    // Install React-style instance .value interceptor on [data-react-controlled='true']
    const nativeDesc = Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value"
    )!;
    const reactEvents = new Map<string, number>();
    doc
      .querySelectorAll<HTMLInputElement>('[data-react-controlled="true"]')
      .forEach((input) => {
        let state = "";
        let directSet = false;
        Object.defineProperty(input, "value", {
          configurable: true,
          get() {
            return nativeDesc.get!.call(this);
          },
          set(v: string) {
            directSet = true;
            nativeDesc.set!.call(this, v);
          }
        });
        input.addEventListener("input", () => {
          if (directSet) {
            directSet = false;
            nativeDesc.set!.call(input, state);
            return;
          }
          state = nativeDesc.get!.call(input);
          reactEvents.set(input.id, (reactEvents.get(input.id) ?? 0) + 1);
        });
      });

    // Verify naive `.value = ...` IS rejected by React simulation
    const reactNameInput = doc.getElementById("react-full-name") as HTMLInputElement;
    reactNameInput.value = "Naive Value";
    reactNameInput.dispatchEvent(new Event("input", { bubbles: true }));
    expect(reactNameInput.value).toBe("");

    // Now run QuickFill pass
    const { filled, suggested } = runQuickFillPass(doc, rules);

    // Check plain form (13/13 filled accurately)
    expect(filled.get("plain-first")).toBe("Ada");
    expect(filled.get("plain-last")).toBe("Lovelace");
    expect(filled.get("plain-email")).toBe("ada@lovelace.dev");
    expect(filled.get("plain-phone")).toBe("+1-555-0199");
    expect(filled.get("plain-addr1")).toBe("42 Analytical Engine Way");
    expect(filled.get("plain-addr2")).toBe("Apt 4B");
    expect(filled.get("plain-city")).toBe("London");
    expect(filled.get("plain-state")).toBe("California");
    expect(filled.get("plain-zip")).toBe("94107");
    expect((doc.getElementById("plain-country") as HTMLSelectElement).value).toBe("US"); // matched <option value="US">United States</option> by visible text!
    expect(filled.get("plain-linkedin")).toBe("https://linkedin.com/in/adalovelace");
    expect(filled.get("plain-github")).toBe("https://github.com/adalovelace");
    expect(filled.get("plain-website")).toBe("https://lovelace.dev");

    // Check React-style controlled form accepted all 3 via native setter + bubbling events
    expect(filled.get("react-full-name")).toBe("Ada Lovelace");
    expect(filled.get("react-email")).toBe("ada@lovelace.dev");
    expect(filled.get("react-phone")).toBe("+1-555-0199");
    expect(reactEvents.get("react-full-name")).toBe(1);
    expect(reactEvents.get("react-email")).toBe(1);
    expect(reactEvents.get("react-phone")).toBe(1);

    // Check Google Forms aria-labelledby extraction & filling
    const gfInputs = Array.from(
      doc.querySelectorAll<HTMLInputElement>("#gforms-form input")
    );
    expect(gfInputs.length).toBe(3);
    const gfFirstSignals = extractFieldSignals(gfInputs[0]!);
    expect(gfFirstSignals.labelTexts).toContain("First Name");
    // Email + GitHub in Google Forms have multiple agreeing signals (label + type/placeholder)
    expect(gfInputs[1]!.value).toBe("ada@lovelace.dev");
    expect(gfInputs[2]!.value).toBe("https://github.com/adalovelace");

    // Check Shadow DOM extraction & filling
    const shadow = doc.getElementById("shadow-host")!.shadowRoot!;
    expect((shadow.getElementById("shadow-email") as HTMLInputElement).value).toBe(
      "ada@lovelace.dev"
    );
    expect((shadow.getElementById("shadow-city") as HTMLInputElement).value).toBe(
      "London"
    );
    expect((shadow.getElementById("shadow-zip") as HTMLInputElement).value).toBe(
      "94107"
    );

    // Check ambiguous & negative-keyword fields
    expect((doc.getElementById("amb-name") as HTMLInputElement).value).toBe(
      "Ada Lovelace"
    );
    expect((doc.getElementById("amb-father") as HTMLInputElement).value).toBe(
      "Lord Byron"
    );
    for (const skipId of [
      "amb-company",
      "amb-mother",
      "amb-nick",
      "amb-middle",
      "amb-emergency-email"
    ]) {
      expect((doc.getElementById(skipId) as HTMLInputElement).value).toBe("");
      expect(suggested.has(skipId)).toBe(false);
    }

    // Check Education & Academic Dates section
    expect(filled.get("edu-college")).toBe("University of London");
    expect(filled.get("edu-branch")).toBe("Mathematics");
    expect(filled.get("edu-degree")).toBe("B.S.");
    expect(filled.get("edu-grad-year")).toBe("2026");
    expect(filled.get("edu-from")).toBe("2022-08-01");
    expect(filled.get("edu-to")).toBe("2026-05-15");

    // Acceptance Criterion #2: ZERO password / payment / OTP / CAPTCHA / search / readonly / disabled / prefilled fields touched
    for (const protectedId of [
      "safe-password",
      "safe-cc-num",
      "safe-cc-name",
      "safe-cvv",
      "safe-otp",
      "safe-captcha",
      "safe-search",
      "safe-readonly",
      "safe-disabled"
    ]) {
      expect((doc.getElementById(protectedId) as HTMLInputElement).value).toBe("");
      expect(filled.has(protectedId)).toBe(false);
      expect(suggested.has(protectedId)).toBe(false);
    }
    expect((doc.getElementById("safe-prefilled") as HTMLInputElement).value).toBe(
      "already@filled.test"
    );
  });

  it("matches <select> options by value first and falls back to visible text", () => {
    document.body.innerHTML = `
      <select id="sel">
        <option value="">Choose...</option>
        <option value="CA">Canada</option>
        <option value="IN">India</option>
      </select>
    `;
    const sel = document.getElementById("sel") as HTMLSelectElement;
    expect(fillElement(sel, "IN")).toBe(true);
    expect(sel.value).toBe("IN");

    expect(fillElement(sel, "Canada")).toBe(true);
    expect(sel.value).toBe("CA");

    expect(fillElement(sel, "Nonexistent Country")).toBe(false);
    expect(sel.value).toBe("CA");
  });

  it("collects nearbyText from table cells and wrapping labels without including select options", () => {
    document.body.innerHTML = `
      <form>
        <label>Country
          <select id="c-sel">
            <option value="">Pick one</option>
            <option value="US">United States</option>
          </select>
        </label>
        <table>
          <tr>
            <td>Phone Number</td>
            <td><input id="tbl-phone" type="tel" /></td>
          </tr>
        </table>
      </form>
    `;
    const selSignals = extractFieldSignals(
      document.getElementById("c-sel") as FillableElement
    );
    expect(selSignals.labelTexts).toEqual(["Country"]);

    const tblSignals = extractFieldSignals(
      document.getElementById("tbl-phone") as FillableElement
    );
    expect(tblSignals.nearbyText).toBe("Phone Number");
  });

  it("fills all SUGGEST-tier fields (such as Google Forms single-signal labels) at once when manualTrigger is true and supports OverlayManager Fill all bar", () => {
    const doc = loadFormsDocument();
    const rules = buildPopulatedRules();

    // First passive pass leaves single-signal Google Forms First Name as SUGGEST (0.85)
    runQuickFillPass(doc, rules, false);
    const gfInputs = Array.from(
      doc.querySelectorAll<HTMLInputElement>("#gforms-form input")
    );
    expect(gfInputs[0]!.value).toBe("");

    // Manual fill pass ("Fill now" / Alt+Shift+F) fills ALL currently fillable fields at once
    runQuickFillPass(doc, rules, true);
    expect(gfInputs[0]!.value).toBe("Ada");
    expect(gfInputs[1]!.value).toBe("ada@lovelace.dev");
    expect(gfInputs[2]!.value).toBe("https://github.com/adalovelace");

    // Verify OverlayManager renders floating "QuickFill: Fill all (2)" pill when >= 2 suggestions exist
    const overlays = new OverlayManager();
    let clickedAll = false;
    overlays.setFillAllAction(2, () => {
      clickedAll = true;
    });
    const host = doc.querySelector("[data-quickfill-ui='true']");
    expect(host?.shadowRoot?.textContent).toContain("QuickFill: Fill all (2)");
    const fillAllBtn = Array.from(
      host!.shadowRoot!.querySelectorAll("button")
    ).find((b) => b.textContent?.includes("Fill all (2)"));
    fillAllBtn?.click();
    expect(clickedAll).toBe(true);
    overlays.clearAll();
  });

  it("handles invalidated extension context cleanly without throwing unhandled promise rejections", async () => {
    document.body.innerHTML = `<label for="x-email">Email</label><input id="x-email" type="email" />`;
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => unhandled.push(reason);
    process.on("unhandledRejection", onUnhandled);

    const fakeChrome = {
      runtime: {
        id: "test-ext-id",
        onMessage: { addListener: () => {} },
        sendMessage: async () => {
          throw new Error("Extension context invalidated.");
        }
      },
      storage: {
        local: {
          get: async () => {
            fakeChrome.runtime.id = "";
            throw new Error("Extension context invalidated.");
          },
          set: async () => {}
        }
      }
    };
    (globalThis as unknown as { chrome: typeof fakeChrome }).chrome = fakeChrome;

    const { initQuickFillContent } = await import("../src/content/index");
    initQuickFillContent();
    await new Promise((r) => setTimeout(r, 40));

    process.off("unhandledRejection", onUnhandled);
    expect(unhandled.length).toBe(0);
  });
});
