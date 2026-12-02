import { describe, expect, it } from "vitest";
import {
  DEFAULT_RULES,
  DEFAULT_SETTINGS,
  applyCorrection,
  computeTextMatchStrength,
  createDefaultRules,
  extractTemplateKeys,
  levenshtein,
  matchField,
  normalizeText,
  parseAutocompleteTokens,
  resolveRuleValue,
  resolveTemplate,
  validateTemplate,
  type FieldSignals,
  type Rule,
  type Settings
} from "../src/core";

function makeSignals(overrides: Partial<FieldSignals> = {}): FieldSignals {
  return {
    tag: "input",
    type: "text",
    autocomplete: "",
    name: "",
    id: "",
    labelTexts: [],
    placeholder: "",
    ariaLabel: "",
    nearbyText: "",
    ...overrides
  };
}

function makeCustomRule(partial: Partial<Rule> & { id: string; key: string; label: string }): Rule {
  return {
    value: "custom-val",
    keywords: [],
    negativeKeywords: [],
    autocompleteTokens: [],
    inputTypes: [],
    enabled: true,
    builtin: false,
    createdAt: 1700000001000,
    ...partial
  };
}

describe("normalize.ts", () => {
  it("normalizes casing, asterisks, (required), camelCase, snake_case, and punctuation", () => {
    expect(normalizeText("First Name *")).toBe("first name");
    expect(normalizeText("Email Address (required)")).toBe("email address");
    expect(normalizeText("Email (Required):")).toBe("email");
    expect(normalizeText("firstName")).toBe("first name");
    expect(normalizeText("first_name")).toBe("first name");
    expect(normalizeText("userEmailAddress")).toBe("user email address");
    expect(normalizeText("ZIP / Postal Code *")).toBe("zip postal code");
    expect(normalizeText("Father's Name")).toBe("father s name");
    expect(normalizeText("HTMLInputValue")).toBe("html input value");
  });

  it("parses autocomplete tokens stripping section and shipping/billing hints", () => {
    expect(parseAutocompleteTokens("email")).toEqual(["email"]);
    expect(parseAutocompleteTokens("shipping address-line1")).toEqual(["address-line1"]);
    expect(parseAutocompleteTokens("section-home billing postal-code")).toEqual(["postal-code"]);
    expect(parseAutocompleteTokens("off")).toEqual([]);
  });

  it("computes Levenshtein distance accurately", () => {
    expect(levenshtein("email", "email")).toBe(0);
    expect(levenshtein("email", "emal")).toBe(1);
    expect(levenshtein("github", "githb")).toBe(1);
    expect(levenshtein("email", "emial")).toBe(2);
  });
});

describe("defaults.ts", () => {
  it("ships all 21 built-in seed rules with empty values", () => {
    const expectedKeys = [
      "full_name",
      "first_name",
      "last_name",
      "father_name",
      "email",
      "phone",
      "address_line1",
      "address_line2",
      "city",
      "state",
      "postal_code",
      "country",
      "college",
      "branch",
      "degree",
      "graduation_year",
      "from_date",
      "to_date",
      "linkedin",
      "github",
      "website"
    ];
    expect(DEFAULT_RULES.map((r) => r.key)).toEqual(expectedKeys);
    for (const rule of DEFAULT_RULES) {
      expect(rule.value).toBe("");
      expect(rule.builtin).toBe(true);
      expect(rule.enabled).toBe(true);
    }
  });
});

describe("template.ts", () => {
  it("resolves {{key}} templates including nested templates and empty trimming", () => {
    const rules = createDefaultRules().map((r) => {
      if (r.key === "first_name") return { ...r, value: "Ada" };
      if (r.key === "last_name") return { ...r, value: "Lovelace" };
      if (r.key === "full_name") return { ...r, value: "{{first_name}} {{last_name}}" };
      return r;
    });

    const fullName = rules.find((r) => r.key === "full_name")!;
    expect(resolveRuleValue(fullName, rules)).toBe("Ada Lovelace");

    // Partial empty substitution cleans double space
    const partial = rules.map((r) => (r.key === "last_name" ? { ...r, value: "" } : r));
    expect(resolveRuleValue(fullName, partial)).toBe("Ada");

    // Both empty becomes empty string (not a single space)
    const allEmpty = rules.map((r) =>
      r.key === "first_name" || r.key === "last_name" ? { ...r, value: "" } : r
    );
    expect(resolveRuleValue(fullName, allEmpty)).toBe("");
  });

  it("handles cyclic and missing template references safely without infinite recursion", () => {
    const rules: Rule[] = [
      makeCustomRule({ id: "1", key: "a", label: "A", value: "{{b}}" }),
      makeCustomRule({ id: "2", key: "b", label: "B", value: "{{a}}" })
    ];
    expect(resolveTemplate("{{a}}", rules)).toBe("");
    expect(validateTemplate("a", "{{b}}", rules).hasCycle).toBe(true);
    expect(validateTemplate("a", "{{missing_key}}", rules).missingKeys).toEqual(["missing_key"]);
    expect(extractTemplateKeys("{{first_name}} {{ last_name }}")).toEqual([
      "first_name",
      "last_name"
    ]);
  });
});

describe("matcher.ts - signal strength & noisy-OR math", () => {
  it("computes exact (1.0), whole-word (0.8), fuzzy <=1 for 5+ chars (0.5), and 0", () => {
    expect(computeTextMatchStrength("email", "email")).toBe(1.0);
    expect(computeTextMatchStrength("your email address", "email")).toBe(0.8);
    expect(computeTextMatchStrength("emal", "email")).toBe(0.5);
    expect(computeTextMatchStrength("female", "mail")).toBe(0);
    // 4-char keywords must NOT fuzzy-match
    expect(computeTextMatchStrength("game", "name")).toBe(0);
    expect(computeTextMatchStrength("cities", "city")).toBe(0);
  });

  it("satisfies noisy-OR gating: single weak signal stays below 0.90, agreeing signals clear 0.90", () => {
    // Only placeholder -> 0.55 (SKIP)
    const placeholderOnly = matchField(
      makeSignals({ placeholder: "Email" }),
      DEFAULT_RULES,
      DEFAULT_SETTINGS
    );
    expect(placeholderOnly.best?.ruleKey).toBe("email");
    expect(placeholderOnly.best?.confidence).toBeCloseTo(0.55, 4);
    expect(placeholderOnly.decision).toBe("SKIP");

    // Label only -> 0.85 (SUGGEST)
    const labelOnly = matchField(
      makeSignals({ labelTexts: ["Email"] }),
      DEFAULT_RULES,
      DEFAULT_SETTINGS
    );
    expect(labelOnly.best?.confidence).toBeCloseTo(0.85, 4);
    expect(labelOnly.decision).toBe("SUGGEST");

    // Label (0.85) + name (0.60) -> 0.94 (FILL)
    const twoSignals = matchField(
      makeSignals({ labelTexts: ["Email"], name: "email" }),
      DEFAULT_RULES,
      DEFAULT_SETTINGS
    );
    expect(twoSignals.best?.confidence).toBeCloseTo(0.94, 4);
    expect(twoSignals.decision).toBe("FILL");
  });
});

describe("matcher.ts - 45+ classification, specificity, ambiguity, negative keyword, and skip cases", () => {
  const cases: Array<{
    name: string;
    signals: FieldSignals;
    expectedDecision: "FILL" | "SUGGEST" | "SKIP";
    expectedRuleKey: string | null;
    extraRules?: Rule[];
  }> = [
    // --- Clean multi-signal fields (FILL) ---
    {
      name: "1. Clean first name with label + name",
      signals: makeSignals({ labelTexts: ["First Name"], name: "first_name" }),
      expectedDecision: "FILL",
      expectedRuleKey: "first_name"
    },
    {
      name: "2. Clean last name with label + autocomplete",
      signals: makeSignals({ labelTexts: ["Last Name"], autocomplete: "family-name" }),
      expectedDecision: "FILL",
      expectedRuleKey: "last_name"
    },
    {
      name: "3. Clean full name with autocomplete=name + label",
      signals: makeSignals({ labelTexts: ["Full Name"], autocomplete: "name" }),
      expectedDecision: "FILL",
      expectedRuleKey: "full_name"
    },
    {
      name: "4. Clean email with type=email + label",
      signals: makeSignals({ type: "email", labelTexts: ["Email Address"] }),
      expectedDecision: "FILL",
      expectedRuleKey: "email"
    },
    {
      name: "5. Clean phone with type=tel + label",
      signals: makeSignals({ type: "tel", labelTexts: ["Phone Number"] }),
      expectedDecision: "FILL",
      expectedRuleKey: "phone"
    },
    {
      name: "6. Clean address line 1 with autocomplete + label",
      signals: makeSignals({
        labelTexts: ["Street Address"],
        autocomplete: "address-line1"
      }),
      expectedDecision: "FILL",
      expectedRuleKey: "address_line1"
    },
    {
      name: "7. Clean address line 2 with label + placeholder",
      signals: makeSignals({
        labelTexts: ["Address Line 2"],
        placeholder: "Apartment, suite, unit"
      }),
      expectedDecision: "FILL",
      expectedRuleKey: "address_line2"
    },
    {
      name: "8. Clean city with label + id",
      signals: makeSignals({ labelTexts: ["City"], id: "city" }),
      expectedDecision: "FILL",
      expectedRuleKey: "city"
    },
    {
      name: "9. Clean state with label + autocomplete",
      signals: makeSignals({ labelTexts: ["State / Province"], autocomplete: "address-level1" }),
      expectedDecision: "FILL",
      expectedRuleKey: "state"
    },
    {
      name: "10. Clean postal code with label + name",
      signals: makeSignals({ labelTexts: ["Postal Code"], name: "postal_code" }),
      expectedDecision: "FILL",
      expectedRuleKey: "postal_code"
    },
    {
      name: "11. Clean country select with label + name",
      signals: makeSignals({ tag: "select", labelTexts: ["Country"], name: "country" }),
      expectedDecision: "FILL",
      expectedRuleKey: "country"
    },
    {
      name: "12. Clean LinkedIn with label + type=url + name",
      signals: makeSignals({ type: "url", labelTexts: ["LinkedIn URL"], name: "linkedin" }),
      expectedDecision: "FILL",
      expectedRuleKey: "linkedin"
    },
    {
      name: "13. Clean GitHub with label + placeholder",
      signals: makeSignals({
        type: "url",
        labelTexts: ["GitHub Profile"],
        placeholder: "GitHub URL"
      }),
      expectedDecision: "FILL",
      expectedRuleKey: "github"
    },
    {
      name: "14. Clean personal website with type=url + label",
      signals: makeSignals({ type: "url", labelTexts: ["Personal Website"] }),
      expectedDecision: "FILL",
      expectedRuleKey: "website"
    },

    // --- Messy labels ---
    {
      name: "15. Messy First Name * (required) with camelCase name",
      signals: makeSignals({ labelTexts: ["First Name * (Required)"], name: "firstName" }),
      expectedDecision: "FILL",
      expectedRuleKey: "first_name"
    },
    {
      name: "16. Messy E-mail ID with type=email",
      signals: makeSignals({ type: "email", labelTexts: ["E-mail ID *"] }),
      expectedDecision: "FILL",
      expectedRuleKey: "email"
    },
    {
      name: "17. Messy Mail ID label + id=mail_id",
      signals: makeSignals({ labelTexts: ["Mail ID:"], id: "mail_id" }),
      expectedDecision: "FILL",
      expectedRuleKey: "email"
    },
    {
      name: "18. Messy ZIP / PIN Code with name=zipCode",
      signals: makeSignals({ labelTexts: ["ZIP Code *"], name: "zipCode" }),
      expectedDecision: "FILL",
      expectedRuleKey: "postal_code"
    },
    {
      name: "19. Messy Indian PIN Code label + placeholder",
      signals: makeSignals({ labelTexts: ["PIN Code"], placeholder: "Enter pin code" }),
      expectedDecision: "FILL",
      expectedRuleKey: "postal_code"
    },
    {
      name: "20. Messy Mobile Number (WhatsApp) + type=tel",
      signals: makeSignals({ type: "tel", labelTexts: ["Mobile Number (required)"] }),
      expectedDecision: "FILL",
      expectedRuleKey: "phone"
    },
    {
      name: "21. Messy Google Forms aria-labelledby style heading + required star",
      signals: makeSignals({
        labelTexts: ["Last Name *", "As written on government ID"],
        ariaLabel: ""
      }),
      expectedDecision: "SUGGEST",
      expectedRuleKey: "last_name"
    },
    {
      name: "22. Messy shipping autocomplete token with section prefix",
      signals: makeSignals({ autocomplete: "section-home shipping address-line1" }),
      expectedDecision: "FILL",
      expectedRuleKey: "address_line1"
    },
    {
      name: "23. Messy typo 'Emal' + type=email",
      signals: makeSignals({ type: "email", labelTexts: ["Emal"] }),
      expectedDecision: "SUGGEST",
      expectedRuleKey: "email"
    },
    {
      name: "24. Messy typo 'Githb' in label + 'github' in id",
      signals: makeSignals({ labelTexts: ["Githb"], id: "github_url" }),
      expectedDecision: "SUGGEST",
      expectedRuleKey: "github"
    },
    {
      name: "25. Messy unsplit 'lastname' id + label 'Surname'",
      signals: makeSignals({ labelTexts: ["Surname"], id: "lastname" }),
      expectedDecision: "FILL",
      expectedRuleKey: "last_name"
    },
    {
      name: "26. Portfolio URL with aria-label + type=url",
      signals: makeSignals({ type: "url", ariaLabel: "Portfolio URL" }),
      expectedDecision: "FILL",
      expectedRuleKey: "website"
    },

    // --- Ambiguous & negative keyword cases ("Name" vs "Company Name" vs "Father's Name" etc.) ---
    {
      name: "27. Generic 'Name' + autocomplete=name fills full_name",
      signals: makeSignals({ labelTexts: ["Name"], autocomplete: "name" }),
      expectedDecision: "FILL",
      expectedRuleKey: "full_name"
    },
    {
      name: "28. 'Name' label alone suggests full_name (0.85)",
      signals: makeSignals({ labelTexts: ["Name"] }),
      expectedDecision: "SUGGEST",
      expectedRuleKey: "full_name"
    },
    {
      name: "29. 'Company Name' MUST be skipped (rejected by negative keyword)",
      signals: makeSignals({ labelTexts: ["Company Name"], name: "company_name" }),
      expectedDecision: "SKIP",
      expectedRuleKey: null
    },
    {
      name: "30. 'Father's Name' matches father_name (and never full_name)",
      signals: makeSignals({ labelTexts: ["Father's Name"], name: "father_name" }),
      expectedDecision: "FILL",
      expectedRuleKey: "father_name"
    },
    {
      name: "31. 'Mother's Name' MUST be skipped",
      signals: makeSignals({ labelTexts: ["Mother's Name *"], id: "motherName" }),
      expectedDecision: "SKIP",
      expectedRuleKey: null
    },
    {
      name: "32. 'Parent Name' MUST be skipped",
      signals: makeSignals({ labelTexts: ["Parent / Guardian Name"], name: "parent_name" }),
      expectedDecision: "SKIP",
      expectedRuleKey: null
    },
    {
      name: "33. 'Username' MUST be skipped",
      signals: makeSignals({ labelTexts: ["Username"], name: "username", autocomplete: "username" }),
      expectedDecision: "SKIP",
      expectedRuleKey: null
    },
    {
      name: "34. 'File Name' MUST be skipped",
      signals: makeSignals({ labelTexts: ["File Name"], name: "filename" }),
      expectedDecision: "SKIP",
      expectedRuleKey: null
    },
    {
      name: "35. 'College Name' matches college rule (rejected by full_name)",
      signals: makeSignals({ labelTexts: ["College Name"], name: "college_name" }),
      expectedDecision: "FILL",
      expectedRuleKey: "college"
    },
    {
      name: "36. 'School Name' matches college rule (rejected by full_name)",
      signals: makeSignals({ labelTexts: ["School Name"], placeholder: "Enter school name" }),
      expectedDecision: "FILL",
      expectedRuleKey: "college"
    },
    {
      name: "37. 'Nick Name' / 'Nickname' MUST be skipped",
      signals: makeSignals({ labelTexts: ["Nick Name"], id: "nickname" }),
      expectedDecision: "SKIP",
      expectedRuleKey: null
    },
    {
      name: "38. 'Middle Name' MUST be skipped",
      signals: makeSignals({ labelTexts: ["Middle Name"], name: "middle_name" }),
      expectedDecision: "SKIP",
      expectedRuleKey: null
    },
    {
      name: "39. 'Cardholder Name' MUST be skipped",
      signals: makeSignals({ labelTexts: ["Cardholder Name"], name: "cc_name" }),
      expectedDecision: "SKIP",
      expectedRuleKey: null
    },

    // --- Specificity ("College Email" vs "Email", "First Name" vs "Full Name") ---
    {
      name: "40. Specificity: custom College Email beats Email and drops Email",
      signals: makeSignals({
        type: "email",
        labelTexts: ["College Email"],
        name: "college_email"
      }),
      extraRules: [
        makeCustomRule({
          id: "custom-college_email",
          key: "college_email",
          label: "College Email",
          keywords: ["college email", "university email"]
        })
      ],
      expectedDecision: "FILL",
      expectedRuleKey: "college_email"
    },
    {
      name: "41. Specificity: College Email label with generic name=email suggests college_email instead of filling personal email",
      signals: makeSignals({
        type: "email",
        labelTexts: ["College Email"],
        name: "email"
      }),
      extraRules: [
        makeCustomRule({
          id: "custom-college_email",
          key: "college_email",
          label: "College Email",
          keywords: ["college email"]
        })
      ],
      expectedDecision: "SUGGEST",
      expectedRuleKey: "college_email"
    },

    // --- Non-personal / unrelated / weak fields MUST be SKIPPED ---
    {
      name: "42. Emergency Contact Email MUST be skipped",
      signals: makeSignals({ type: "email", labelTexts: ["Emergency Contact Email"], name: "emergency_email" }),
      expectedDecision: "SKIP",
      expectedRuleKey: null
    },
    {
      name: "43. Phone Country Code dropdown MUST be skipped by country rule",
      signals: makeSignals({ tag: "select", labelTexts: ["Country Code"], name: "country_code" }),
      expectedDecision: "SKIP",
      expectedRuleKey: null
    },
    {
      name: "44. IP Address MUST be skipped by address_line1",
      signals: makeSignals({ labelTexts: ["IP Address"], name: "ip_address" }),
      expectedDecision: "SKIP",
      expectedRuleKey: null
    },
    {
      name: "45. Company Website MUST be skipped by website",
      signals: makeSignals({ type: "url", labelTexts: ["Company Website"], name: "company_url" }),
      expectedDecision: "SKIP",
      expectedRuleKey: null
    },
    {
      name: "46. Unrelated field 'Favorite Color' MUST be skipped",
      signals: makeSignals({ labelTexts: ["Favorite Color"], name: "fav_color" }),
      expectedDecision: "SKIP",
      expectedRuleKey: null
    },
    {
      name: "47. Comments textarea MUST be skipped",
      signals: makeSignals({ tag: "textarea", labelTexts: ["Additional Comments"], name: "comments" }),
      expectedDecision: "SKIP",
      expectedRuleKey: null
    },
    {
      name: "48. Nearby text alone is too weak (0.30) and MUST be skipped",
      signals: makeSignals({ nearbyText: "Email" }),
      expectedDecision: "SKIP",
      expectedRuleKey: "email"
    },
    {
      name: "49. Twitter URL MUST be skipped by website rule",
      signals: makeSignals({ type: "url", labelTexts: ["Twitter Profile URL"], name: "twitter" }),
      expectedDecision: "SKIP",
      expectedRuleKey: null
    },
    {
      name: "50. Fax Number MUST be skipped by phone rule",
      signals: makeSignals({ type: "tel", labelTexts: ["Fax Number"], name: "fax" }),
      expectedDecision: "SKIP",
      expectedRuleKey: null
    },
    {
      name: "51. 'College or University' matches college rule",
      signals: makeSignals({ labelTexts: ["College or University"], name: "college" }),
      expectedDecision: "FILL",
      expectedRuleKey: "college"
    },
    {
      name: "52. 'Branch' matches branch rule",
      signals: makeSignals({ labelTexts: ["Branch"], name: "branch" }),
      expectedDecision: "FILL",
      expectedRuleKey: "branch"
    },
    {
      name: "53. 'Bank Branch' MUST be skipped by academic branch rule",
      signals: makeSignals({ labelTexts: ["Bank Branch"], name: "bank_branch" }),
      expectedDecision: "SKIP",
      expectedRuleKey: null
    },
    {
      name: "54. 'Expected Year to Graduate' matches graduation_year",
      signals: makeSignals({ labelTexts: ["Expected Year to Graduate"], name: "graduation_year" }),
      expectedDecision: "FILL",
      expectedRuleKey: "graduation_year"
    },
    {
      name: "55. 'From Date' matches from_date",
      signals: makeSignals({ type: "date", labelTexts: ["From Date"], name: "from_date" }),
      expectedDecision: "FILL",
      expectedRuleKey: "from_date"
    },
    {
      name: "56. 'To Date' matches to_date",
      signals: makeSignals({ type: "date", labelTexts: ["To Date"], name: "to_date" }),
      expectedDecision: "FILL",
      expectedRuleKey: "to_date"
    },
    {
      name: "57. 'Date of Birth' MUST be skipped by from_date/to_date",
      signals: makeSignals({ type: "date", labelTexts: ["Date of Birth"], name: "dob" }),
      expectedDecision: "SKIP",
      expectedRuleKey: null
    }
  ];

  for (const tc of cases) {
    it(tc.name, () => {
      const rules = tc.extraRules ? [...DEFAULT_RULES, ...tc.extraRules] : DEFAULT_RULES;
      const result = matchField(tc.signals, rules, DEFAULT_SETTINGS);
      expect(result.decision).toBe(tc.expectedDecision);
      expect(result.best?.ruleKey ?? null).toBe(tc.expectedRuleKey);
    });
  }

  it("gives tie-break victory to custom rules over built-ins and applies 0.8 ambiguity penalty", () => {
    const customEmail = makeCustomRule({
      id: "custom-work_email",
      key: "work_email",
      label: "Work Email",
      keywords: ["email"],
      autocompleteTokens: ["email"],
      inputTypes: ["email"]
    });
    const result = matchField(
      makeSignals({ type: "email", labelTexts: ["Email"], name: "email" }),
      [...DEFAULT_RULES, customEmail],
      DEFAULT_SETTINGS
    );
    expect(result.best?.ruleKey).toBe("work_email");
    expect(result.ambiguityApplied).toBe(true);
    expect(result.best?.rawConfidence).toBeGreaterThan(0.95);
    expect(result.best?.confidence).toBeCloseTo(result.best!.rawConfidence * 0.8, 4);
    expect(result.decision).toBe("SUGGEST");
  });

  it("ignores disabled rules completely", () => {
    const disabledRules = DEFAULT_RULES.map((r) =>
      r.key === "email" ? { ...r, enabled: false } : r
    );
    const result = matchField(
      makeSignals({ type: "email", labelTexts: ["Email"], name: "email" }),
      disabledRules,
      DEFAULT_SETTINGS
    );
    expect(result.decision).toBe("SKIP");
    expect(result.best).toBeNull();
  });

  it("respects custom thresholds in Settings", () => {
    const permissive: Settings = {
      ...DEFAULT_SETTINGS,
      autoThreshold: 0.8,
      suggestThreshold: 0.5
    };
    const result = matchField(
      makeSignals({ labelTexts: ["Email"] }),
      DEFAULT_RULES,
      permissive
    );
    expect(result.decision).toBe("FILL");
  });
});

describe("matcher.ts - applyCorrection learning flow", () => {
  it("learns from user correction by adding keyword to target and negativeKeyword to wrong rule", () => {
    const customCollege = makeCustomRule({
      id: "custom-college_email",
      key: "college_email",
      label: "College Email",
      keywords: []
    });
    const rules = [...DEFAULT_RULES, customCollege];
    const emailRule = rules.find((r) => r.key === "email")!;

    // Wrongly matched "Student Portal Mail" as email -> fix to college_email
    const updated = applyCorrection(rules, {
      wrongRuleId: emailRule.id,
      targetRuleId: customCollege.id,
      labelText: "Student Portal Mail *"
    });

    const signals = makeSignals({
      type: "email",
      labelTexts: ["Student Portal Mail *"],
      placeholder: "Student Portal Mail"
    });
    const after = matchField(signals, updated, DEFAULT_SETTINGS);
    expect(after.best?.ruleKey).toBe("college_email");
    expect(after.decision).toBe("FILL");
    expect(
      after.rejectedRules.some(
        (r) => r.ruleKey === "email" && r.reason.includes("student portal mail")
      )
    ).toBe(true);
  });

  it("handles 'none / don't fill here' correction by only adding negative keyword to wrong rule", () => {
    const emailRule = DEFAULT_RULES.find((r) => r.key === "email")!;
    const updated = applyCorrection(DEFAULT_RULES, {
      wrongRuleId: emailRule.id,
      targetRuleId: null,
      labelText: "Spouse Email *"
    });
    const after = matchField(
      makeSignals({ type: "email", labelTexts: ["Spouse Email"], name: "spouse_email" }),
      updated,
      DEFAULT_SETTINGS
    );
    expect(after.decision).toBe("SKIP");
    expect(after.best).toBeNull();
  });
});
