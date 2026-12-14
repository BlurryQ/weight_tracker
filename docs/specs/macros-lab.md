# Spec: Macros page (Lab)

Status: approved design, ready to build.
Design reference: the interactive mock-up at https://claude.ai/artifact/5cvsSzSLwL5qTd1UfYebEf (private to the owner).
Wherever this spec says to reuse an existing component, the mock is only illustrative and the component wins.

## Goal

Add a Macros analysis section to the Lab screen (`src/screens/Lab.tsx`). Its data is the daily carbs/protein/fat already synced from MyFitnessPal via Health Connect (`state.nutrition`: `carbsG`, `proteinG`, `fatG`, `kcal`).

The app only analyses. Logging and targets stay in MFP; the protein target set here is for comparison and gets copied into MFP by hand.

Also, in the same piece of work: change the Setup weekly-target stepper step (section 6).

## Page layout (top to bottom)

Use the Lab page's existing header (← Setup, "Lab" title). Replace the "Nothing staged right now" card with:

1. **Card: Protein per {lb|kg} + Weekly split** (one card, a divider between the two parts)
2. **Card: Data check**
3. **"Setup" heading + card: Protein target**, with the small note "moves to Setup when this leaves Lab"

The page does not scroll-lock anything. There is no sticky range bar.

## 1. Protein per {lb|kg} + Weekly split

### 1a. Protein headline (top of the card)

- Title: "Protein per lb", or "Protein per kg" when `unit === 'kg'`. Use the same per-unit wording everywhere below.
- **This week's value:** protein g/day ÷ average weight, shown large to 2 dp, with unit suffix `g/lb` (or `g/kg`). Below it: "this week · {grams} g/day at {weight} {unit}".
  - "This week" = the newest week in the window that has at least one day with known protein AND a weekly average weight.
- **Status badge** (top right): "On target" (green) when this week's value ≥ the target, otherwise "Below target" (amber).
- **Right-hand figures:** the window average of the weekly g/{unit} values, and "{hit}/{n} weeks on target".

### 1b. Weekly split chart

- Header row: "Weekly split" on the left, a `g | %` segmented toggle on the right. Default **g**.
  - The toggle is component state, not persisted.
  - Reuse `src/components/ui/SegmentedControl` (size `sm`) if it fits; otherwise match its look.
- Legend: Protein, Carbs, Fat. In g mode, add a "Protein target" item drawn as a short white line.
- **One stacked bar per week** (ISO Monday weeks, same grid as Trends/History) for the weeks in the window. Bottom to top: **protein, carbs, fat**. The order matters: the protein target tick lines up with the protein segment.
  - **g mode:** segment heights are average g/day. The y-axis max is the window's largest weekly total, rounded up to the next 250 g. Gridlines every 250 g, labelled faintly ("250 g").
    - Each bar gets a **target tick**: a 2 px white horizontal line, slightly wider than the bar, at `target_g_per_lb × that week's average lbs` grams.
    - Each week uses its own weight, so the tick stays right as weight changes. Do not draw a line of best fit.
    - No tick for a week without a weekly average weight.
  - **% mode:** each bar is 100%, split by share of macro calories (4·C, 4·P, 9·F over their sum). Gridlines at 50% and 100%. No ticks.
- **Weekly average** = mean over the days in that week where all three macros are known (non-null). A week with no such days has no bar: leave its slot empty.
- **Under the bars:**
  1. A 4 px **phase strip** per bar, coloured by the phase in effect that week: `var(--cut)`, `var(--bulk)`, `var(--maintain)`; Deload uses `var(--cut)`.
     - Phase per week MUST come from `phaseAt(monday, phaseLog).raw` in `src/lib/math.ts`.
     - Maintain/Deload log entries are **one-week folded events inside the enclosing Cut/Bulk span**, not standing phases. Do not reimplement this.
  2. The **phase name** in that phase's colour at the start of each run of identical phases.
     - Condensed caps, about 10 px.
     - If the run is too narrow for the word, show the initial (C/B/M/D).
  3. Week labels ("dd/mm"). Show every label when there are 8 bars or fewer; otherwise every other one, plus the last.
- **Bar tooltip / long-press title:** "WC dd/mm: P x g · C y g · F z g · target t g protein" (g mode), or the % equivalents.

### 1c. Window (below the chart, matching Trends)

- Must be **the same controls as the Trends weight view**, not a lookalike.
  - Move `WINDOW_OPTIONS`, `PhaseAnchorLine` (and `ANCHOR_LABELS`) out of `src/screens/Trends.tsx` into a shared module, e.g. `src/screens/trends/windowControls.tsx`.
  - Render them in both places with identical sizing: the "Window" label, then `SegmentedControl size="lg"` with 8W/3M/6M/1Y/ALLTIME/PHASE, then `PhaseAnchorLine` in PHASE mode.
  - Trends' `FitSpanLine` stays Trends-only.
- The window is **shared with Trends**: it reads and writes `trendWindow` / `trendWindowMode` through the existing actions (`SET_TREND_WINDOW`, `SET_TREND_WINDOW_MODE`).
  - Week count: `trendWindowMode === 'weeks' ? trendWindow (99 = all) : phaseAnchoredShowN(weekly, phaseLog, trendWindowMode)`, exactly as Trends does.
  - Anchor availability also as Trends does: `hasFoldedWeek`.
- Below the controls, a one-line dim note describing the window, plus "· shared with Trends".

### 1d. Averages row (bottom of the card)

Three columns (Protein, Carbs, Fat), averaged over the window's bars:

- **g mode:** large "{g} g", small "{pct}% of macro cal".
- **% mode:** the reverse ("{pct}%" large, "{g} g/day" small).

## 2. Data check

- Title "Data check". Top-right count: "{n} day(s) over 250 cal apart", or "gaps over 250 cal" when there are none.
- **A day is flagged when** all three macros are known and `|kcal − (4C + 4P + 9F)| > 250`.
- Only days **inside the current window**, newest first.
- Show the newest 3. If there are more, add a "Show all {n}" / "Show newest 3" toggle (component state).
- Each flag: amber dot, the date ("Sat 14 Nov"), and "Logged 3,014 cal · macros say 3,362 (348 apart)".
- When nothing is flagged: "Nothing flagged in this range."
- **No dismiss button and no persistence.** Flags simply leave as the window moves past them.

## 3. Setup section: Protein target

The heading is "Setup" (the page-level style of the existing Setup screen's section labels) with the dim note "moves to Setup when this leaves Lab".

**When this graduates later**, the whole block goes on the Setup screen directly **below "Weekly target"**. Build it as a self-contained component (e.g. `src/screens/setup/ProteinTargetModule.tsx`) so the move is a one-line change.

### Stepper

- Label "Protein target". Value "{target} g/{unit} · {grams} g/day", where grams uses the latest weekly average weight. Buttons − / + (44 px, like the existing Setup stepper).
- **Storage:** a new persisted setting `proteinTargetPerLb: number` (always stored per **lb**). Default **1.0**.
- **Step:** 0.05 g/lb, or 0.1 g/kg when the unit is kg (convert at the edge, with the same rounding approach as `stepTarget` in Setup).
- **Hard floor 0.70 g/lb (1.54 g/kg). No upper cap in the UI.** At the floor, − is disabled (dim) and the hint reads "At the 0.70 g/lb floor — it can't go lower." Otherwise the hint reads "Never below 0.70 g/lb (1.54 g/kg). No upper limit." (show both units in the hint).

### Suggested by phase (always visible, every phase)

- Heading: "Suggested by phase · at {weight} {unit}".
- **Ranges (g per lb):**

  | Phase | Range |
  |---|---|
  | Cut / deload | 1.0–1.2 |
  | Bulk | 0.7–1.0 |
  | Maintain | 0.8–1.0 |

  Convert for kg (×2.2046), rounded to 1 dp.
- **Row order:** the current phase first, then the app's canonical order **Cut → Bulk → Maintain** (the `PHASES` order in Setup.tsx) for the rest.
  - The current phase is `state.phase`, with Deload mapped to the Cut row.
  - Examples: Cut current → Cut, Bulk, Maintain. Bulk current → Bulk, Cut, Maintain. Maintain current → Maintain, Cut, Bulk.
- **Each row:** phase name in its phase colour, range in g/{unit}, the gram range at the latest weight, and a status badge comparing the target with that row's range: "in range" / "below" / "above".
  - **Current row:** highlighted (surface background, bright text). Badge "now · in range" (green), "now · below" (amber) or "now · above" (neutral grey).
  - **Other rows:** dim text, neutral badge.
- **Below-range flag:** only when the target is below the **current** phase's range, show an amber box under the table, e.g. "Your target (0.90 g/lb) is below the Cut range. In a deficit, more protein helps hold on to muscle. Update it here and in MFP?", with a **"Use {bottom of range}"** button that sets the target there.
  - For Bulk/Maintain, swap the middle sentence for "Below this, you may be leaving muscle gain on the table."
  - Above the range gets no box and no button, because there is no upper cap.

## 4. Data & storage

- **Migration `supabase/migrations/0011_protein_target.sql`:**
  - `alter table settings add column if not exists protein_target_per_lb numeric(4,2) not null default 1.0 check (protein_target_per_lb >= 0.7 and protein_target_per_lb <= 3.0);`
  - Idempotent, in the 0009 style. The client clamp MUST match the check exactly (≥ 0.70). The upper sanity bound of 3.0 is DB-only and the client clamps to it silently.
  - Lesson from 0009: a client value the constraint rejects stalls the whole settings queue.
  - **The user runs the migration in the Supabase SQL editor before the APK is installed.** Say so clearly in the hand-back.
- **Code changes:**
  - Add `proteinTargetPerLb` to `PersistedState`, `PERSISTED_KEYS`, `initialState` (1.0), `SettingsPayload` (`src/data/queue.ts`), `upsertSettings` and the settings load in `src/data/api.ts`, plus the reducer action `SET_PROTEIN_TARGET`.
  - It is a settings field, so it goes through the existing coalesced settings queue op.
- **Old data:** a settings row without the column (or null) loads as 1.0.
- **Pure logic** goes in a new `src/lib/macros.ts`, with no React:
  - Weekly macro aggregation joined to `weeklyAverages(entries)`.
  - Per-{unit} protein.
  - Macro-calorie shares.
  - Data-check flags.
  - Suggestion ranges, status and row ordering.
  - Unit conversions.

## 5. Visual tokens

- **Macro colours** must stay off the phase palette, because Cut = cyan = accent. Add CSS variables to `src/index.css`:
  - `--macro-protein: #6fd08c`
  - `--macro-carbs: #a39a8a`
  - `--macro-fat: #f2b84b`
  - Text versions for the averages row: protein `#6fd08c`, carbs `#c9c1b2`, fat `#f2b84b`.
- Phase colours: the existing `--cut`, `--bulk` and `--maintain` variables only.
- Fonts, surfaces, card radius and label styles: copy what Trends/Setup already use (`var(--surface)`, radius 14, Barlow Condensed labels, IBM Plex Mono body). Don't copy the mock's hex values where a variable exists.

## 6. Chore: Setup weekly-target step

In `stepTarget` (`src/screens/Setup.tsx`), change the step from 0.25 lb / 0.1 kg to **0.1 lb / 0.05 kg**. Keep the existing ±2 lb clamp and 4-dp lb rounding. Check that the displayed value doesn't show float noise (e.g. −0.30000001) in either unit.

## 7. Tests (vitest, `tests/macros.test.ts` + extend existing)

- **Weekly aggregation:**
  - Only days with all three macros known count.
  - A week with none → no bar.
  - The per-week target grams use that week's weight.
  - A week without a weight → no tick and no per-lb value.
- **Shares:** sum to 100 and use 4/4/9.
- **Data check:**
  - The threshold is strictly > 250.
  - Unknown macros are never flagged.
  - Only days in the window count, ordered newest first.
- **Phase per week via `phaseAt`:** a single Maintain week inside a Cut span is Maintain for that week only, and Cut either side. This is the case the first mock got wrong.
- **Suggestions:**
  - Ordering for each current phase (including Deload → Cut row).
  - in/below/above at the boundaries (1.0 is in range for Cut, 0.99 is below).
  - The flag shows only for below-current.
- **Target:**
  - Floor clamp at 0.70.
  - kg stepping (0.1 g/kg) round-trips without drift.
  - Default 1.0 when missing.
- **Settings payload** includes `protein_target_per_lb`. Reducer/merge tests follow the existing patterns.
- **Weekly-target step:** 0.1 lb and 0.05 kg.
- `npm test` and the linter (oxlint) must pass with no new warnings.

## 8. Out of scope

- A dismiss button for data-check flags.
- Per-meal UI (`meal_nutrition` is connector-only).
- Fibre.
- Moving anything into Trends.
- Rebrand / redesign.
- Writing targets back to MFP.

## 9. Definition of done

- All of the above works on the debug APK on the user's phone (Health Connect data present).
- Tests and lint pass.
- Work is on a feature branch with focused commits.
- The migration file is present and flagged to the user to run.
- The Trends weight view looks pixel-identical after the window-controls extraction: check before/after.
