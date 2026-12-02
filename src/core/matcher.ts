import {
  containsWordSequence,
  levenshtein,
  normalizeText,
  parseAutocompleteTokens,
  tokenize
} from "./normalize";
import type {
  FieldSignals,
  MatchCandidate,
  MatchDecision,
  MatchResult,
  Rule,
  Settings,
  SignalBreakdownEntry,
  SignalName
} from "./types";

export const SIGNAL_WEIGHTS: Record<SignalName, number> = {
  autocomplete: 0.95,
  labelTexts: 0.85,
  inputType: 0.8,
  ariaLabel: 0.7,
  nameId: 0.6,
  placeholder: 0.55,
  nearbyText: 0.3
};

const SUPPORTED_SEMANTIC_INPUT_TYPES = new Set(["email", "tel", "url"]);
const AMBIGUITY_GAP = 0.15;
const AMBIGUITY_PENALTY = 0.8;
const TIE_EPSILON = 1e-9;

/**
 * Computes match strength s in [0, 1] between a normalized signal text and a normalized keyword:
 * - exact full-string match = 1.0
 * - whole-word keyword inside the text = 0.8
 * - fuzzy match (Levenshtein <= 1 on keywords of 5+ chars) = 0.5
 * - otherwise = 0
 */
export function computeTextMatchStrength(
  signalTextNormalized: string,
  keywordNormalized: string
): number {
  if (!signalTextNormalized || !keywordNormalized) return 0;

  if (signalTextNormalized === keywordNormalized) {
    return 1.0;
  }

  const hayWords = tokenize(signalTextNormalized);
  const needleWords = tokenize(keywordNormalized);
  if (hayWords.length === 0 || needleWords.length === 0) return 0;

  if (containsWordSequence(hayWords, needleWords)) {
    return 0.8;
  }

  if (keywordNormalized.length >= 5) {
    // Check contiguous windows of the same word count as the keyword
    const winLen = needleWords.length;
    if (hayWords.length >= winLen) {
      const limit = hayWords.length - winLen;
      for (let i = 0; i <= limit; i++) {
        const candidateSlice = hayWords.slice(i, i + winLen).join(" ");
        if (Math.abs(candidateSlice.length - keywordNormalized.length) <= 1) {
          if (levenshtein(candidateSlice, keywordNormalized) <= 1) {
            return 0.5;
          }
        }
      }
    }

    // Also check single tokens (catches unsplit multi-word forms like "firstname" vs "first name")
    if (needleWords.length > 1) {
      for (const word of hayWords) {
        if (Math.abs(word.length - keywordNormalized.length) <= 1) {
          if (levenshtein(word, keywordNormalized) <= 1) {
            return 0.5;
          }
        }
      }
    }
  }

  return 0;
}

function findBestKeywordMatch(
  texts: readonly string[],
  keywords: readonly string[]
): { strength: number; matchedTerm: string | null; sourceText: string } {
  let bestStrength = 0;
  let bestTerm: string | null = null;
  let bestSource = "";

  for (const rawText of texts) {
    const normText = normalizeText(rawText);
    if (!normText) continue;

    for (const rawKw of keywords) {
      const normKw = normalizeText(rawKw);
      if (!normKw) continue;

      const s = computeTextMatchStrength(normText, normKw);
      if (
        s > bestStrength ||
        (s > 0 &&
          s === bestStrength &&
          bestTerm !== null &&
          normKw.length > bestTerm.length)
      ) {
        bestStrength = s;
        bestTerm = normKw;
        bestSource = rawText;
      }
    }
  }

  return { strength: bestStrength, matchedTerm: bestTerm, sourceText: bestSource };
}

function findMatchingNegativeKeyword(
  signals: FieldSignals,
  negativeKeywords: readonly string[]
): string | null {
  if (negativeKeywords.length === 0) return null;

  const inspectTexts = [
    ...signals.labelTexts,
    signals.name,
    signals.id,
    signals.placeholder,
    signals.ariaLabel
  ];

  const normalizedEntries = inspectTexts
    .map((t) => normalizeText(t))
    .filter(Boolean)
    .map((norm) => ({ norm, words: tokenize(norm) }));

  if (normalizedEntries.length === 0) return null;

  for (const rawNeg of negativeKeywords) {
    const normNeg = normalizeText(rawNeg);
    if (!normNeg) continue;
    const negWords = tokenize(normNeg);

    for (const entry of normalizedEntries) {
      if (containsWordSequence(entry.words, negWords)) {
        return normNeg;
      }
      if (negWords.length === 1) {
        const single = negWords[0]!;
        for (const word of entry.words) {
          if (word === `${single}name` || word === `${single}s`) {
            return normNeg;
          }
        }
      }
    }
  }

  return null;
}

function scoreRule(rule: Rule, signals: FieldSignals): MatchCandidate | null {
  const breakdown: SignalBreakdownEntry[] = [];
  const matchedKeywords = new Set<string>();
  const directMatchedKeywords = new Set<string>();

  // 1. autocomplete (0.95)
  const autoTokens = parseAutocompleteTokens(signals.autocomplete);
  const ruleAutoTokens = rule.autocompleteTokens
    .map((t) => t.trim().toLowerCase())
    .filter(Boolean);
  for (const token of autoTokens) {
    if (ruleAutoTokens.includes(token)) {
      breakdown.push({
        signal: "autocomplete",
        weight: SIGNAL_WEIGHTS.autocomplete,
        strength: 1.0,
        contribution: SIGNAL_WEIGHTS.autocomplete,
        matchedTerm: token,
        sourceText: signals.autocomplete
      });
      break;
    }
  }

  // 2. aria-label (0.70)
  if (signals.ariaLabel) {
    const ariaMatch = findBestKeywordMatch([signals.ariaLabel], rule.keywords);
    if (ariaMatch.strength > 0 && ariaMatch.matchedTerm) {
      breakdown.push({
        signal: "ariaLabel",
        weight: SIGNAL_WEIGHTS.ariaLabel,
        strength: ariaMatch.strength,
        contribution: SIGNAL_WEIGHTS.ariaLabel * ariaMatch.strength,
        matchedTerm: ariaMatch.matchedTerm,
        sourceText: ariaMatch.sourceText
      });
      matchedKeywords.add(ariaMatch.matchedTerm);
      directMatchedKeywords.add(ariaMatch.matchedTerm);
    }
  }

  // 3. labelTexts (0.85)
  if (signals.labelTexts.length > 0) {
    const labelMatch = findBestKeywordMatch(signals.labelTexts, rule.keywords);
    if (labelMatch.strength > 0 && labelMatch.matchedTerm) {
      breakdown.push({
        signal: "labelTexts",
        weight: SIGNAL_WEIGHTS.labelTexts,
        strength: labelMatch.strength,
        contribution: SIGNAL_WEIGHTS.labelTexts * labelMatch.strength,
        matchedTerm: labelMatch.matchedTerm,
        sourceText: labelMatch.sourceText
      });
      matchedKeywords.add(labelMatch.matchedTerm);
      directMatchedKeywords.add(labelMatch.matchedTerm);
    }
  }

  // 4. input type (0.80, only for email / tel / url)
  const typeLower = signals.type.trim().toLowerCase();
  if (SUPPORTED_SEMANTIC_INPUT_TYPES.has(typeLower)) {
    const ruleTypes = rule.inputTypes.map((t) => t.trim().toLowerCase());
    if (ruleTypes.includes(typeLower)) {
      breakdown.push({
        signal: "inputType",
        weight: SIGNAL_WEIGHTS.inputType,
        strength: 1.0,
        contribution: SIGNAL_WEIGHTS.inputType,
        matchedTerm: typeLower,
        sourceText: signals.type
      });
    }
  }

  // 5. name or id attribute (0.60)
  const nameIdTexts = [signals.name, signals.id].filter(Boolean);
  if (nameIdTexts.length > 0) {
    const nameIdMatch = findBestKeywordMatch(nameIdTexts, rule.keywords);
    if (nameIdMatch.strength > 0 && nameIdMatch.matchedTerm) {
      breakdown.push({
        signal: "nameId",
        weight: SIGNAL_WEIGHTS.nameId,
        strength: nameIdMatch.strength,
        contribution: SIGNAL_WEIGHTS.nameId * nameIdMatch.strength,
        matchedTerm: nameIdMatch.matchedTerm,
        sourceText: nameIdMatch.sourceText
      });
      matchedKeywords.add(nameIdMatch.matchedTerm);
      directMatchedKeywords.add(nameIdMatch.matchedTerm);
    }
  }

  // 6. placeholder (0.55)
  if (signals.placeholder) {
    const placeholderMatch = findBestKeywordMatch([signals.placeholder], rule.keywords);
    if (placeholderMatch.strength > 0 && placeholderMatch.matchedTerm) {
      breakdown.push({
        signal: "placeholder",
        weight: SIGNAL_WEIGHTS.placeholder,
        strength: placeholderMatch.strength,
        contribution: SIGNAL_WEIGHTS.placeholder * placeholderMatch.strength,
        matchedTerm: placeholderMatch.matchedTerm,
        sourceText: placeholderMatch.sourceText
      });
      matchedKeywords.add(placeholderMatch.matchedTerm);
      directMatchedKeywords.add(placeholderMatch.matchedTerm);
    }
  }

  // 7. nearby text (0.30)
  if (signals.nearbyText) {
    const nearbyMatch = findBestKeywordMatch([signals.nearbyText], rule.keywords);
    if (nearbyMatch.strength > 0 && nearbyMatch.matchedTerm) {
      breakdown.push({
        signal: "nearbyText",
        weight: SIGNAL_WEIGHTS.nearbyText,
        strength: nearbyMatch.strength,
        contribution: SIGNAL_WEIGHTS.nearbyText * nearbyMatch.strength,
        matchedTerm: nearbyMatch.matchedTerm,
        sourceText: nearbyMatch.sourceText
      });
      matchedKeywords.add(nearbyMatch.matchedTerm);
    }
  }

  if (breakdown.length === 0) return null;

  // Noisy-OR: confidence = 1 - PRODUCT(1 - w_i * s_i)
  let product = 1;
  for (const item of breakdown) {
    product *= 1 - item.weight * item.strength;
  }
  const rawConfidence = Math.max(0, Math.min(1, 1 - product));
  if (rawConfidence <= 0) return null;

  return {
    ruleId: rule.id,
    ruleKey: rule.key,
    ruleLabel: rule.label,
    builtin: rule.builtin,
    confidence: rawConfidence,
    rawConfidence,
    matchedKeywords: Array.from(matchedKeywords),
    directMatchedKeywords: Array.from(directMatchedKeywords),
    breakdown
  };
}

function getPrimaryKeywordForCandidate(candidate: MatchCandidate): string | null {
  const sorted = [...candidate.breakdown].sort(
    (a, b) => b.contribution - a.contribution
  );
  for (const entry of sorted) {
    if (entry.signal !== "autocomplete" && entry.signal !== "inputType" && entry.matchedTerm) {
      return entry.matchedTerm;
    }
  }
  const top = sorted[0];
  return top?.matchedTerm ?? null;
}

function strictlyContainsPhrase(container: string, inner: string): boolean {
  if (!container || !inner || container === inner) return false;
  const containerWords = tokenize(container);
  const innerWords = tokenize(inner);
  if (containerWords.length <= innerWords.length && container.length <= inner.length) {
    return false;
  }
  return containsWordSequence(containerWords, innerWords);
}

/**
 * Rule A dominates rule B if A matched a keyword kA (on a direct field signal, or B also only
 * matched via nearbyText) that strictly contains B's primary matched keyword kB.
 */
function candidateDominates(a: MatchCandidate, b: MatchCandidate): boolean {
  if (a.ruleId === b.ruleId) return false;

  const bPrimary = getPrimaryKeywordForCandidate(b);
  if (!bPrimary) return false;

  const aKeywords =
    b.directMatchedKeywords.length > 0
      ? a.directMatchedKeywords
      : a.matchedKeywords;

  for (const kA of aKeywords) {
    if (strictlyContainsPhrase(kA, bPrimary)) {
      return true;
    }
  }
  return false;
}

function maxKeywordLength(c: MatchCandidate): number {
  let max = 0;
  for (const kw of c.matchedKeywords) {
    if (kw.length > max) max = kw.length;
  }
  return max;
}

function compareCandidates(
  a: MatchCandidate,
  b: MatchCandidate,
  ruleOrder: Map<string, number>
): number {
  if (Math.abs(b.confidence - a.confidence) > TIE_EPSILON) {
    return b.confidence - a.confidence;
  }
  // Custom rules win ties against built-ins
  if (a.builtin !== b.builtin) {
    return a.builtin ? 1 : -1;
  }
  const lenDiff = maxKeywordLength(b) - maxKeywordLength(a);
  if (lenDiff !== 0) return lenDiff;

  return (ruleOrder.get(a.ruleId) ?? 0) - (ruleOrder.get(b.ruleId) ?? 0);
}

/**
 * Pure matching entry point: evaluates `signals` against `rules` using `settings`
 * and returns a decision ("FILL" | "SUGGEST" | "SKIP"), the best candidate, and ranked alternatives.
 */
export function matchField(
  signals: FieldSignals,
  rules: readonly Rule[],
  settings: Settings
): MatchResult {
  const scored: MatchCandidate[] = [];
  const rejectedRules: MatchResult["rejectedRules"] = [];
  const ruleOrder = new Map<string, number>();

  rules.forEach((rule, idx) => {
    ruleOrder.set(rule.id, idx);
    if (!rule.enabled) {
      rejectedRules.push({
        ruleId: rule.id,
        ruleKey: rule.key,
        ruleLabel: rule.label,
        reason: "Rule disabled"
      });
      return;
    }

    const neg = findMatchingNegativeKeyword(signals, rule.negativeKeywords);
    if (neg !== null) {
      rejectedRules.push({
        ruleId: rule.id,
        ruleKey: rule.key,
        ruleLabel: rule.label,
        reason: `Negative keyword matched: "${neg}"`
      });
      return;
    }

    const candidate = scoreRule(rule, signals);
    if (candidate) {
      scored.push(candidate);
    }
  });

  // Step 6: Specificity filtering (drop dominated less-specific rules)
  const specificCandidates: MatchCandidate[] = [];
  for (const cand of scored) {
    const dominator = scored.find((other) => candidateDominates(other, cand));
    if (dominator) {
      rejectedRules.push({
        ruleId: cand.ruleId,
        ruleKey: cand.ruleKey,
        ruleLabel: cand.ruleLabel,
        reason: `Dropped by more specific rule "${dominator.ruleLabel}"`
      });
    } else {
      specificCandidates.push(cand);
    }
  }

  specificCandidates.sort((a, b) => compareCandidates(a, b, ruleOrder));

  if (specificCandidates.length === 0) {
    return {
      decision: "SKIP",
      best: null,
      candidates: [],
      ambiguityApplied: false,
      rejectedRules
    };
  }

  // Step 7: Ambiguity penalty
  let ambiguityApplied = false;
  const best = { ...specificCandidates[0]! };
  const runnerUp = specificCandidates[1];

  if (
    runnerUp &&
    best.rawConfidence - runnerUp.rawConfidence <= AMBIGUITY_GAP + TIE_EPSILON
  ) {
    best.confidence = best.rawConfidence * AMBIGUITY_PENALTY;
    ambiguityApplied = true;
  }

  const finalCandidates = [best, ...specificCandidates.slice(1)];

  // Step 8: Decision thresholds
  let decision: MatchDecision = "SKIP";
  if (best.confidence + TIE_EPSILON >= settings.autoThreshold) {
    decision = "FILL";
  } else if (best.confidence + TIE_EPSILON >= settings.suggestThreshold) {
    decision = "SUGGEST";
  }

  return {
    decision,
    best,
    candidates: finalCandidates,
    ambiguityApplied,
    rejectedRules
  };
}

/**
 * Applies a user correction ("Wrong? Fix it"):
 * (a) adds the normalized label text as a keyword on `targetRuleId` (if provided),
 * (b) adds the normalized label text as a negativeKeyword on `wrongRuleId` (if provided and distinct).
 */
export function applyCorrection(
  rules: readonly Rule[],
  params: {
    wrongRuleId: string | null;
    targetRuleId: string | null;
    labelText: string;
  }
): Rule[] {
  const phrase = normalizeText(params.labelText);
  if (!phrase) {
    return rules.map((r) => ({ ...r }));
  }

  return rules.map((rule) => {
    const isTarget = params.targetRuleId !== null && rule.id === params.targetRuleId;
    const isWrong =
      params.wrongRuleId !== null &&
      rule.id === params.wrongRuleId &&
      rule.id !== params.targetRuleId;

    if (!isTarget && !isWrong) {
      return rule;
    }

    if (isTarget) {
      const hasKw = rule.keywords.some((k) => normalizeText(k) === phrase);
      const nextKeywords = hasKw ? rule.keywords : [...rule.keywords, phrase];
      const nextNegatives = rule.negativeKeywords.filter(
        (n) => normalizeText(n) !== phrase
      );
      return {
        ...rule,
        keywords: nextKeywords,
        negativeKeywords: nextNegatives
      };
    }

    // Wrong rule (either another rule was chosen, or "none / don't fill here")
    const hasNeg = rule.negativeKeywords.some((n) => normalizeText(n) === phrase);
    const nextNegatives = hasNeg
      ? rule.negativeKeywords
      : [...rule.negativeKeywords, phrase];
    return {
      ...rule,
      negativeKeywords: nextNegatives
    };
  });
}
