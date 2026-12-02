import { useMemo, useState } from "preact/hooks";
import { matchField } from "../core/matcher";
import type { FieldSignals, Rule, Settings } from "../core/types";

type TestMatcherBoxProps = {
  rules: Rule[];
  settings: Settings;
};

const SAMPLE_LABELS = [
  "First Name *",
  "Email Address (required)",
  "College Email",
  "Company Name",
  "Father's Name",
  "ZIP / Postal Code"
];

export function TestMatcherBox({ rules, settings }: TestMatcherBoxProps) {
  const [labelText, setLabelText] = useState("Email Address *");
  const [nameAttr, setNameAttr] = useState("");
  const [idAttr, setIdAttr] = useState("");
  const [placeholder, setPlaceholder] = useState("");
  const [ariaLabel, setAriaLabel] = useState("");
  const [autocomplete, setAutocomplete] = useState("");
  const [inputType, setInputType] = useState("text");

  const signals: FieldSignals = useMemo(
    () => ({
      tag: "input",
      type: inputType,
      autocomplete,
      name: nameAttr,
      id: idAttr,
      labelTexts: labelText.trim() ? [labelText.trim()] : [],
      placeholder,
      ariaLabel,
      nearbyText: ""
    }),
    [labelText, nameAttr, idAttr, placeholder, ariaLabel, autocomplete, inputType]
  );

  const result = useMemo(
    () => matchField(signals, rules, settings),
    [signals, rules, settings]
  );

  const best = result.best;
  const pct = best ? Math.round(best.confidence * 100) : 0;

  return (
    <section class="card" aria-label="Test a label debugger">
      <div class="card-header">
        <div>
          <h2 class="card-title">Test a label</h2>
          <p class="card-subtitle">
            Inspect which rule matches, confidence score, and per-signal weights.
          </p>
        </div>
      </div>

      <div class="field-group">
        <label class="field-label" for="test-label-input">
          <span>Label text</span>
          <span class="hint-text">
            Auto ≥ {Math.round(settings.autoThreshold * 100)}% · Suggest ≥{" "}
            {Math.round(settings.suggestThreshold * 100)}%
          </span>
        </label>
        <input
          id="test-label-input"
          class="input"
          type="text"
          value={labelText}
          placeholder="Type any form label..."
          onInput={(e) => setLabelText(e.currentTarget.value)}
        />
        <div class="sample-chips">
          {SAMPLE_LABELS.map((sample) => (
            <button
              key={sample}
              type="button"
              class="sample-chip"
              onClick={() => setLabelText(sample)}
            >
              {sample}
            </button>
          ))}
        </div>
      </div>

      <details class="details-block">
        <summary>Optional field attributes (name, type, autocomplete...)</summary>
        <div class="extra-signals-grid">
          <div class="field-group">
            <label class="field-label" for="test-type-select">
              input type
            </label>
            <select
              id="test-type-select"
              class="select"
              value={inputType}
              onChange={(e) => setInputType(e.currentTarget.value)}
            >
              <option value="text">text</option>
              <option value="email">email</option>
              <option value="tel">tel</option>
              <option value="url">url</option>
              <option value="number">number</option>
            </select>
          </div>
          <div class="field-group">
            <label class="field-label" for="test-auto-input">
              autocomplete
            </label>
            <input
              id="test-auto-input"
              class="input mono"
              type="text"
              placeholder="e.g. email"
              value={autocomplete}
              onInput={(e) => setAutocomplete(e.currentTarget.value)}
            />
          </div>
          <div class="field-group">
            <label class="field-label" for="test-name-input">
              name
            </label>
            <input
              id="test-name-input"
              class="input mono"
              type="text"
              placeholder="e.g. first_name"
              value={nameAttr}
              onInput={(e) => setNameAttr(e.currentTarget.value)}
            />
          </div>
          <div class="field-group">
            <label class="field-label" for="test-id-input">
              id
            </label>
            <input
              id="test-id-input"
              class="input mono"
              type="text"
              placeholder="e.g. emailInput"
              value={idAttr}
              onInput={(e) => setIdAttr(e.currentTarget.value)}
            />
          </div>
          <div class="field-group">
            <label class="field-label" for="test-placeholder-input">
              placeholder
            </label>
            <input
              id="test-placeholder-input"
              class="input"
              type="text"
              value={placeholder}
              onInput={(e) => setPlaceholder(e.currentTarget.value)}
            />
          </div>
          <div class="field-group">
            <label class="field-label" for="test-aria-input">
              aria-label
            </label>
            <input
              id="test-aria-input"
              class="input"
              type="text"
              value={ariaLabel}
              onInput={(e) => setAriaLabel(e.currentTarget.value)}
            />
          </div>
        </div>
      </details>

      <div class="test-result-box">
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: "8px"
          }}
        >
          <div>
            {best ? (
              <div>
                <strong>{best.ruleLabel}</strong>{" "}
                <span class="rule-key mono">{best.ruleKey}</span>
              </div>
            ) : (
              <strong>No matching rule</strong>
            )}
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: "6px" }}>
            {best && <strong class="mono">{pct}%</strong>}
            <span
              class={`badge ${
                result.decision === "FILL"
                  ? "badge-fill"
                  : result.decision === "SUGGEST"
                    ? "badge-suggest"
                    : "badge-skip"
              }`}
            >
              {result.decision}
            </span>
          </div>
        </div>

        {result.ambiguityApplied && best && (
          <div class="hint-text" style={{ marginTop: "4px" }}>
            Ambiguity penalty (×0.8) applied: raw{" "}
            {Math.round(best.rawConfidence * 100)}% → final {pct}% (close runner-up).
          </div>
        )}

        {best && best.breakdown.length > 0 && (
          <div class="breakdown-list">
            {best.breakdown.map((item, idx) => (
              <div key={`${item.signal}-${idx}`} class="breakdown-item">
                <div class="breakdown-top">
                  <span class="mono">{item.signal}</span>
                  <span class="mono">
                    w={item.weight.toFixed(2)} × s={item.strength.toFixed(1)} ={" "}
                    {Math.round(item.contribution * 100)}%
                  </span>
                </div>
                <div class="breakdown-meta">
                  Matched <code>{item.matchedTerm ?? "-"}</code> from &quot;
                  {item.sourceText}&quot;
                </div>
              </div>
            ))}
          </div>
        )}

        {result.candidates.length > 1 && (
          <details class="details-block">
            <summary>Runner-up candidates ({result.candidates.length - 1})</summary>
            <div class="breakdown-list">
              {result.candidates.slice(1).map((c) => (
                <div key={c.ruleId} class="breakdown-item">
                  <div class="breakdown-top">
                    <span>
                      {c.ruleLabel} (<code>{c.ruleKey}</code>)
                    </span>
                    <span class="mono">{Math.round(c.confidence * 100)}%</span>
                  </div>
                </div>
              ))}
            </div>
          </details>
        )}

        {result.rejectedRules.length > 0 && (
          <details class="details-block">
            <summary>Rejected / dropped ({result.rejectedRules.length})</summary>
            <div class="breakdown-list">
              {result.rejectedRules.map((rej) => (
                <div key={rej.ruleId} class="breakdown-item">
                  <div class="breakdown-top">
                    <span>{rej.ruleLabel}</span>
                    <span class="hint-text">{rej.reason}</span>
                  </div>
                </div>
              ))}
            </div>
          </details>
        )}
      </div>
    </section>
  );
}
