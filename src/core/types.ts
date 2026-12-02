export type Rule = {
  id: string;
  key: string;
  label: string;
  value: string;
  keywords: string[];
  negativeKeywords: string[];
  autocompleteTokens: string[];
  inputTypes: string[];
  enabled: boolean;
  builtin: boolean;
  createdAt: number;
};

export type Mode = "auto" | "manual";

export type Settings = {
  mode: Mode;
  autoThreshold: number;
  suggestThreshold: number;
  disabledSites: string[];
  logLimit: number;
};

export type FieldSignals = {
  tag: string;
  type: string;
  autocomplete: string;
  name: string;
  id: string;
  labelTexts: string[];
  placeholder: string;
  ariaLabel: string;
  nearbyText: string;
};

export type SignalName =
  | "autocomplete"
  | "ariaLabel"
  | "labelTexts"
  | "inputType"
  | "nameId"
  | "placeholder"
  | "nearbyText";

export type SignalBreakdownEntry = {
  signal: SignalName;
  weight: number;
  strength: number;
  contribution: number;
  matchedTerm: string | null;
  sourceText: string;
};

export type MatchCandidate = {
  ruleId: string;
  ruleKey: string;
  ruleLabel: string;
  builtin: boolean;
  confidence: number;
  rawConfidence: number;
  matchedKeywords: string[];
  directMatchedKeywords: string[];
  breakdown: SignalBreakdownEntry[];
};

export type MatchDecision = "FILL" | "SUGGEST" | "SKIP";

export type MatchResult = {
  decision: MatchDecision;
  best: MatchCandidate | null;
  candidates: MatchCandidate[];
  ambiguityApplied: boolean;
  rejectedRules: Array<{
    ruleId: string;
    ruleKey: string;
    ruleLabel: string;
    reason: string;
  }>;
};

export type FillLogEntry = {
  id: string;
  hostname: string;
  labelText: string;
  ruleId: string | null;
  ruleKey: string | null;
  ruleLabel: string | null;
  confidence: number;
  decision: MatchDecision;
  timestamp: number;
  correctedToRuleKey?: string | null;
};

export type ExportBundle = {
  version: 1;
  exportedAt: number;
  rules: Rule[];
  settings: Settings;
};
