import { useState, useEffect } from "preact/hooks";
import { normalizeText } from "../core/normalize";
import { resolveTemplate, validateTemplate } from "../core/template";
import type { Rule } from "../core/types";

type RuleModalProps = {
  rule: Rule | null; // null = create new custom rule
  allRules: Rule[];
  onSave: (rule: Rule) => void;
  onClose: () => void;
};

function slugifyKey(label: string): string {
  const norm = normalizeText(label).replace(/\s+/g, "_");
  return norm.replace(/[^a-z0-9_]/g, "").slice(0, 40);
}

export function RuleModal({ rule, allRules, onSave, onClose }: RuleModalProps) {
  const isNew = rule === null;
  const [label, setLabel] = useState(rule?.label ?? "");
  const [key, setKey] = useState(rule?.key ?? "");
  const [keyManuallyEdited, setKeyManuallyEdited] = useState(!isNew);
  const [value, setValue] = useState(rule?.value ?? "");
  const [maskValue, setMaskValue] = useState(false);
  const [keywords, setKeywords] = useState<string[]>(rule?.keywords ?? []);
  const [negativeKeywords, setNegativeKeywords] = useState<string[]>(
    rule?.negativeKeywords ?? []
  );
  const [autocompleteTokens, setAutocompleteTokens] = useState<string[]>(
    rule?.autocompleteTokens ?? []
  );
  const [inputTypes, setInputTypes] = useState<string[]>(rule?.inputTypes ?? []);

  const [kwInput, setKwInput] = useState("");
  const [negInput, setNegInput] = useState("");
  const [autoInput, setAutoInput] = useState("");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  const handleLabelChange = (nextLabel: string) => {
    setLabel(nextLabel);
    if (isNew && !keyManuallyEdited) {
      setKey(slugifyKey(nextLabel));
    }
  };

  const addTagsFromString = (
    raw: string,
    current: string[],
    setter: (next: string[]) => void
  ) => {
    const pieces = raw
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    if (pieces.length === 0) return;
    const next = [...current];
    for (const p of pieces) {
      if (!next.some((existing) => existing.toLowerCase() === p.toLowerCase())) {
        next.push(p);
      }
    }
    setter(next);
  };

  const handleSubmit = (e: Event) => {
    e.preventDefault();
    const cleanLabel = label.trim();
    const cleanKey = key.trim().toLowerCase();

    if (!cleanLabel) {
      setError("Label is required.");
      return;
    }
    if (!/^[a-z][a-z0-9_]*$/.test(cleanKey)) {
      setError(
        "Key must start with a letter and contain only lowercase letters, numbers, and underscores."
      );
      return;
    }
    const duplicateKey = allRules.some(
      (r) => r.key === cleanKey && r.id !== rule?.id
    );
    if (duplicateKey) {
      setError(`Key "${cleanKey}" is already used by another rule.`);
      return;
    }

    // Flush any unsubmitted text sitting in tag inputs
    const finalKeywords = [...keywords];
    if (kwInput.trim()) {
      for (const p of kwInput.split(",").map((s) => s.trim()).filter(Boolean)) {
        if (!finalKeywords.includes(p)) finalKeywords.push(p);
      }
    }
    const finalNegs = [...negativeKeywords];
    if (negInput.trim()) {
      for (const p of negInput.split(",").map((s) => s.trim()).filter(Boolean)) {
        if (!finalNegs.includes(p)) finalNegs.push(p);
      }
    }
    const finalAuto = [...autocompleteTokens];
    if (autoInput.trim()) {
      for (const p of autoInput.split(",").map((s) => s.trim().toLowerCase()).filter(Boolean)) {
        if (!finalAuto.includes(p)) finalAuto.push(p);
      }
    }

    const nextRule: Rule = {
      id:
        rule?.id ??
        `custom-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      key: cleanKey,
      label: cleanLabel,
      value,
      keywords: finalKeywords,
      negativeKeywords: finalNegs,
      autocompleteTokens: finalAuto,
      inputTypes,
      enabled: rule?.enabled ?? true,
      builtin: rule?.builtin ?? false,
      createdAt: rule?.createdAt ?? Date.now()
    };

    onSave(nextRule);
  };

  const templateCheck = validateTemplate(key.trim(), value, allRules);
  const resolvedPreview = value.includes("{{")
    ? resolveTemplate(value, allRules, key.trim())
    : null;

  const availableTemplateKeys = allRules
    .map((r) => r.key)
    .filter((k) => k && k !== key.trim());

  return (
    <div class="modal-backdrop" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div class="modal-card" role="dialog" aria-modal="true" aria-labelledby="rule-modal-title">
        <div class="modal-header">
          <h2 id="rule-modal-title">{isNew ? "Add Custom Rule" : `Edit "${rule.label}"`}</h2>
          <button type="button" class="btn btn-xs" onClick={onClose}>
            Close
          </button>
        </div>

        <form onSubmit={handleSubmit}>
          <div class="modal-body">
            {error && <div class="banner banner-error">{error}</div>}

            <div class="field-group">
              <label class="field-label" for="rule-label-input">
                <span>Label</span>
                <span class="hint-text">Human-readable name</span>
              </label>
              <input
                id="rule-label-input"
                class="input"
                type="text"
                value={label}
                placeholder="e.g. College Email"
                onInput={(e) => handleLabelChange(e.currentTarget.value)}
                required
              />
            </div>

            <div class="field-group">
              <label class="field-label" for="rule-key-input">
                <span>Key</span>
                <span class="hint-text">Used in templates: {`{{${key || "key"}}}`}</span>
              </label>
              <input
                id="rule-key-input"
                class="input mono"
                type="text"
                value={key}
                disabled={rule?.builtin === true}
                placeholder="e.g. college_email"
                onInput={(e) => {
                  setKeyManuallyEdited(true);
                  setKey(e.currentTarget.value);
                }}
                required
              />
              {rule?.builtin && (
                <span class="hint-text">Built-in rule keys cannot be renamed.</span>
              )}
            </div>

            <div class="field-group">
              <label class="field-label" for="rule-value-input">
                <span>Value</span>
                <button
                  type="button"
                  class="btn btn-xs"
                  onClick={() => setMaskValue((m) => !m)}
                >
                  {maskValue ? "Show" : "Mask"}
                </button>
              </label>
              <input
                id="rule-value-input"
                class="input"
                type={maskValue ? "password" : "text"}
                value={value}
                placeholder={
                  key === "full_name"
                    ? "e.g. {{first_name}} {{last_name}}"
                    : "Enter value or {{template}}"
                }
                onInput={(e) => setValue(e.currentTarget.value)}
              />
              <div class="hint-text">
                Templates: use <code>{"{{key}}"}</code> to insert another rule&apos;s value (e.g.{" "}
                <code>{"{{first_name}} {{last_name}}"}</code>).
              </div>
              {availableTemplateKeys.length > 0 && (
                <div class="sample-chips">
                  {availableTemplateKeys.slice(0, 8).map((k) => (
                    <button
                      key={k}
                      type="button"
                      class="sample-chip mono"
                      onClick={() => setValue((prev) => `${prev}${prev && !prev.endsWith(" ") ? " " : ""}{{${k}}}`)}
                    >
                      +{`{{${k}}}`}
                    </button>
                  ))}
                </div>
              )}
              {resolvedPreview !== null && (
                <div class="resolved-preview">
                  Preview: <strong>{resolvedPreview || "(empty)"}</strong>
                </div>
              )}
              {templateCheck.hasCycle && (
                <div class="error-text">Warning: circular template reference detected.</div>
              )}
              {templateCheck.missingKeys.length > 0 && (
                <div class="error-text">
                  Unknown template key(s): {templateCheck.missingKeys.join(", ")}
                </div>
              )}
            </div>

            <div class="field-group">
              <label class="field-label" for="rule-kw-input">
                <span>Keywords</span>
                <span class="hint-text">Trigger phrases (Enter or comma to add)</span>
              </label>
              <div class="tag-input-row">
                <input
                  id="rule-kw-input"
                  class="input"
                  type="text"
                  value={kwInput}
                  placeholder="Add keyword phrase..."
                  onInput={(e) => setKwInput(e.currentTarget.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === ",") {
                      e.preventDefault();
                      addTagsFromString(kwInput, keywords, setKeywords);
                      setKwInput("");
                    }
                  }}
                />
                <button
                  type="button"
                  class="btn"
                  onClick={() => {
                    addTagsFromString(kwInput, keywords, setKeywords);
                    setKwInput("");
                  }}
                >
                  Add
                </button>
              </div>
              <div class="tags-wrap">
                {keywords.map((kw) => (
                  <span key={kw} class="tag">
                    {kw}
                    <button
                      type="button"
                      class="tag-remove"
                      aria-label={`Remove keyword ${kw}`}
                      onClick={() => setKeywords(keywords.filter((k) => k !== kw))}
                    >
                      ×
                    </button>
                  </span>
                ))}
              </div>
            </div>

            <div class="field-group">
              <label class="field-label" for="rule-neg-input">
                <span>Negative Keywords</span>
                <span class="hint-text">Reject rule if found in field signals</span>
              </label>
              <div class="tag-input-row">
                <input
                  id="rule-neg-input"
                  class="input"
                  type="text"
                  value={negInput}
                  placeholder="Add negative keyword..."
                  onInput={(e) => setNegInput(e.currentTarget.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === ",") {
                      e.preventDefault();
                      addTagsFromString(negInput, negativeKeywords, setNegativeKeywords);
                      setNegInput("");
                    }
                  }}
                />
                <button
                  type="button"
                  class="btn"
                  onClick={() => {
                    addTagsFromString(negInput, negativeKeywords, setNegativeKeywords);
                    setNegInput("");
                  }}
                >
                  Add
                </button>
              </div>
              <div class="tags-wrap">
                {negativeKeywords.map((neg) => (
                  <span key={neg} class="tag tag-neg">
                    {neg}
                    <button
                      type="button"
                      class="tag-remove"
                      aria-label={`Remove negative keyword ${neg}`}
                      onClick={() =>
                        setNegativeKeywords(negativeKeywords.filter((n) => n !== neg))
                      }
                    >
                      ×
                    </button>
                  </span>
                ))}
              </div>
            </div>

            <details class="details-block">
              <summary>Advanced Signals (autocomplete tokens &amp; input types)</summary>
              <div class="modal-body" style={{ marginTop: "10px" }}>
                <div class="field-group">
                  <label class="field-label" for="rule-auto-input">
                    <span>Autocomplete tokens</span>
                    <span class="hint-text">e.g. email, given-name, postal-code</span>
                  </label>
                  <div class="tag-input-row">
                    <input
                      id="rule-auto-input"
                      class="input mono"
                      type="text"
                      value={autoInput}
                      placeholder="Add autocomplete token..."
                      onInput={(e) => setAutoInput(e.currentTarget.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" || e.key === ",") {
                          e.preventDefault();
                          addTagsFromString(
                            autoInput.toLowerCase(),
                            autocompleteTokens,
                            setAutocompleteTokens
                          );
                          setAutoInput("");
                        }
                      }}
                    />
                    <button
                      type="button"
                      class="btn"
                      onClick={() => {
                        addTagsFromString(
                          autoInput.toLowerCase(),
                          autocompleteTokens,
                          setAutocompleteTokens
                        );
                        setAutoInput("");
                      }}
                    >
                      Add
                    </button>
                  </div>
                  <div class="tags-wrap">
                    {autocompleteTokens.map((tok) => (
                      <span key={tok} class="tag mono">
                        {tok}
                        <button
                          type="button"
                          class="tag-remove"
                          onClick={() =>
                            setAutocompleteTokens(
                              autocompleteTokens.filter((t) => t !== tok)
                            )
                          }
                        >
                          ×
                        </button>
                      </span>
                    ))}
                  </div>
                </div>

                <div class="field-group">
                  <span class="field-label">Semantic input types</span>
                  <div class="tags-wrap">
                    {["email", "tel", "url"].map((t) => (
                      <label key={t} class="tag" style={{ cursor: "pointer" }}>
                        <input
                          type="checkbox"
                          checked={inputTypes.includes(t)}
                          onChange={(e) => {
                            if (e.currentTarget.checked) {
                              setInputTypes([...inputTypes, t]);
                            } else {
                              setInputTypes(inputTypes.filter((x) => x !== t));
                            }
                          }}
                        />
                        type=&quot;{t}&quot;
                      </label>
                    ))}
                  </div>
                </div>
              </div>
            </details>
          </div>

          <div class="modal-footer">
            <button type="button" class="btn" onClick={onClose}>
              Cancel
            </button>
            <button type="submit" class="btn btn-primary">
              Save Rule
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
