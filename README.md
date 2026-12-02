# QuickFill

Confidence-gated Manifest V3 Chrome extension for single-user local form autofill.

## About

QuickFill is a personal Chrome extension (Manifest V3) built for filling repetitive signup, application, and Google Forms fields without dumping data into the wrong inputs.

Instead of relying on a single `name` attribute, QuickFill reads signals from each field (`autocomplete`, `<label>`, `aria-labelledby`, `aria-label`, `name`/`id`, `placeholder`, `type`, and nearby headings) and computes a confidence score in pure TypeScript (`src/core/`, isolated from DOM and `chrome.*` APIs so the engine can be ported to mobile):

- Fields scoring `>= 0.90` fill automatically on page load with a green outline and score tooltip.
- Fields scoring `0.60` to `0.89` (such as single-label Google Forms questions) receive a yellow `Fill?` chip and a one-click `Fill all` action rather than guessing silently.
- Clicking **Fill now** (or pressing `Alt+Shift+F`) fills all currently fillable matched fields on the page at once.
- If QuickFill guesses wrong, **Wrong? Fix it** in the popup adds that field's label as a keyword on the right rule and a negative keyword on the wrong rule.

Your profile is simply your editable rule list stored in `chrome.storage.local`, with `connect-src 'none'` enforced in the extension CSP. There is no backend, account, sync, or telemetry, and QuickFill never fills passwords, payment cards (`cc-*`), OTPs, CAPTCHAs, pre-filled inputs, or submits forms.

## Key Capabilities

- **Confidence-gated autofill (`src/core/matcher.ts`)**: Combines `autocomplete` (`0.95`), `label` text (`0.85`), semantic `input[type]` (`0.80`), `aria-label` (`0.70`), `name`/`id` (`0.60`), `placeholder` (`0.55`), and nearby text (`0.30`) with noisy-OR, negative-keyword rejection, keyword specificity filtering, and an ambiguity penalty (`x0.8` when a runner-up is within `0.15`).
- **Rule list as profile**: Ships 21 empty built-in seed rules (`full_name`, `first_name`, `last_name`, `father_name`, `email`, `phone`, `address_line1`, `address_line2`, `city`, `state`, `postal_code`, `country`, `college`, `branch`, `degree`, `graduation_year`, `from_date`, `to_date`, `linkedin`, `github`, `website`) plus custom rules and `{{key}}` templates (e.g. `{{first_name}} {{last_name}}`).
- **Two-tier in-page feedback**: High-confidence matches (`>= 0.90`) auto-fill with a green outline and hover tooltip (`<label> - <confidence>%`). Medium matches (`0.60` to `0.89`) show a yellow outline with a `Fill?` chip and a floating `QuickFill: Fill all (N)` bar when multiple suggestions are present.
- **One-shot manual fill**: Clicking **Fill now** in the popup or pressing `Alt+Shift+F` (`Option+Shift+F` on macOS) fills all currently fillable matched fields at once.
- **Local learning & debugging**: The popup **Last Fill Log** logs hostname, label, rule key, confidence, and decision (never field values) and includes **Wrong? Fix it** to add positive/negative keywords directly from corrections. The Options page includes a live **Test a label** inspector and JSON export/import.

## Project Structure

```text
src/
  core/            Pure TypeScript matching & template engine (no DOM, no chrome.*)
    types.ts       Rule, Settings, FieldSignals, MatchResult, ExportBundle types
    normalize.ts   Text normalization, camelCase/snake_case splitting, Levenshtein, autocomplete parser
    matcher.ts     Noisy-OR scoring, negative keyword filtering, specificity, ambiguity penalty, applyCorrection
    template.ts    Recursive {{key}} template resolution with cycle detection
    defaults.ts    21 empty built-in seed rules and default settings
    index.ts       Barrel export for mobile reuse
  shared/          chrome.storage.local persistence & extension message types
  content/         DOM signal extraction, native-setter filling, MutationObserver, ShadowRoot overlays
  background/      MV3 service worker (Alt+Shift+F command, badge counts, message routing)
  options/         Preact rules editor, rule modal, "Test a label" debugger, settings, JSON export/import
  popup/           Preact popup (site toggle, Auto/Manual mode, "Fill now", Last Fill Log + "Wrong? Fix it")
test/
  core.test.ts     70 unit tests (normalization, templates, defaults, matcher, corrections)
  content.test.ts  5 jsdom tests against test/forms.html and invalidated context handling
  ui.test.ts       3 Preact UI & storage migration tests
  build.test.ts    3 dist/ MV3 manifest, CSP, and bundle integrity checks
  forms.html       Manual test bench (plain, React-controlled, Google Forms ARIA, Shadow DOM, ambiguous, sensitive)
manifest.json      Manifest V3 configuration
scripts/build.mjs  Vite multi-entry build (Preact HTML pages + standalone IIFE content & background bundles)
```

## Requirements

- Node.js 20+ and npm
- Google Chrome (or Chromium) for unpacked extension loading

## Build & Install

```bash
npm install
npm run build
```

`npm run build` runs:
1. `tsc -p tsconfig.core.json --noEmit` to verify `src/core/` has zero DOM or `chrome.*` dependencies.
2. `tsc --noEmit` for strict TypeScript checking across the repository.
3. `node scripts/build.mjs` to build the Preact pages via `vite.config.ts`, bundle `src/content/index.ts` and `src/background/index.ts` as standalone IIFE scripts into `dist/`, generate icons in `public/icons/` if missing, and copy `manifest.json` into `dist/`.

### Load Unpacked in Chrome

1. Open `chrome://extensions` and enable **Developer mode**.
2. Click **Load unpacked** and select the generated `dist/` directory.
3. Open QuickFill **Options** (click the toolbar icon then **Edit Rules**, or right-click the extension icon and choose **Options**) and fill in your rule values.

## Tests

```bash
npm test
npm run typecheck
```

To test manually against [test/forms.html](test/forms.html), either enable **Allow access to file URLs** in `chrome://extensions` on QuickFill's Details page or serve the repository locally:

```bash
python3 -m http.server 4173 --bind 127.0.0.1
```

Then open `http://127.0.0.1:4173/test/forms.html` and click **Run Page Audit**.

## Porting `src/core/` to Mobile

`src/core/` compiles standalone under [tsconfig.core.json](tsconfig.core.json) (`"lib": ["ES2022"]`, `"types": []`):

1. Copy or package `src/core/` into the mobile project.
2. Load the JSON exported from QuickFill (`ExportBundle` v1: `{ version: 1, exportedAt, rules, settings }`).
3. Map native accessibility/autofill view metadata (Android `AutofillService`/`ViewStructure` or iOS `UITextContentType`/accessibility labels) into `FieldSignals`.
4. Run `matchField(signals, rules, settings)` and resolve values via `resolveRuleValue(rule, rules)`.
5. Persist user corrections using `applyCorrection(rules, { wrongRuleId, targetRuleId, labelText })`.

## Design Notes & Limitations

- **Vite MV3 build without `crxjs`**: Classic MV3 content scripts cannot import external ES chunks cleanly without exposing chunks in `web_accessible_resources`, so `scripts/build.mjs` compiles `content.js` and `background.js` as self-contained IIFE bundles.
- **CSP-safe page overlays**: `src/content/overlay.ts` renders chips and tooltips inside a fixed ShadowRoot using JS CSSOM properties rather than injected `<style>` tags so strict page CSPs do not block them and host framework DOM trees stay untouched.
- **Name/ID weighting**: `name` and `id` share a single `0.60` weight (`max(strength(name), strength(id))`) so duplicating `name="email" id="email"` does not cross `0.90` without an agreeing second signal.
- **Closed Shadow DOM & custom non-native widgets**: Only open shadow roots (`element.shadowRoot`) and native `<input>`, `<textarea>`, and `<select>` controls are inspected; custom `div[role="listbox"]` widgets are not clicked open.
- **Restricted URLs**: Chrome blocks content scripts on `chrome://`, `chrome-extension://`, and Chrome Web Store pages.
