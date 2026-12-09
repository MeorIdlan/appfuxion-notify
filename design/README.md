# Design system

Foundations for the Appfuxion Notify operations dashboard. `tokens.json` is the single source of
truth; `tokens.css` and `theme.css` are generated from it and committed.

## Brief

The dashboard is an operations surface: an engineer or support lead has to answer "did the campaign
go out, and what failed?" without hunting. The shell exists to prove the foundation: the API
answers, the channel vocabulary is shared, and the theme holds in both palettes.

- **Primary action**: check the API connection again.
- **Information priorities**: (1) is the API reachable, (2) which channels the platform sends on,
  (3) which theme the operator prefers.
- **Deliberately left out**: campaign tables, filters, charts, navigation and sign-in. Those are the
  Operations Dashboard epic, built against this system rather than invented alongside it.

The character is operational: dense, calm, one accent used sparingly, status carried by an icon and
words as well as colour.

## Source

The palette and scale come from the Open Design foundations run for this project (`design-system.md`
and `design-system.html` in the `appfuxion-notify` Open Design project). That document is the design
decision; this file and `tokens.json` are its transcription into code. When the two disagree,
`tokens.json` is what ships and the difference is recorded under "Decisions and deviations".

## Palette

Semantic roles only. An app never names a hue.

| Role              | Light     | Dark      | Used for                                            |
| ----------------- | --------- | --------- | --------------------------------------------------- |
| `surface`         | `#f1f4f7` | `#0d131b` | Application ground, behind every panel              |
| `surface-raised`  | `#ffffff` | `#151d27` | Panels, tables, menus, inputs, dialogs              |
| `surface-sunken`  | `#e5eaf0` | `#080d13` | Table headers, wells, pressed and hover fills       |
| `border`          | `#d2dae4` | `#283444` | Hairline separators and table grid (decorative)     |
| `border-strong`   | `#707c8a` | `#5c6c7f` | Meaningful boundaries: input outline, selected tab  |
| `ink`             | `#101823` | `#e9eef5` | Primary text, table values, headings                |
| `ink-muted`       | `#49586b` | `#a7b4c4` | Column headers, secondary labels, resting nav       |
| `ink-subtle`      | `#58687b` | `#8494a6` | Timestamps, counts, helper text                     |
| `accent`          | `#1c4fd4` | `#7cb0ff` | Primary action, links, selection, active tab        |
| `accent-hover`    | `#163fa8` | `#9ac4ff` | Hover and press only; never a resting colour        |
| `accent-ink`      | `#ffffff` | `#08121f` | Text and icons on an accent fill                    |
| `accent-surface`  | `#e4ebfb` | `#14263a` | Selected row, active nav, accent badge tint         |
| `success`         | `#0f6b45` | `#4fd69a` | Delivered state: text, border, icon                 |
| `success-ink`     | `#ffffff` | `#04160d` | Label on a **solid** success fill                   |
| `success-surface` | `#e1f2e9` | `#0c2a1d` | Success pill and banner tint                        |
| `warning`         | `#8a5300` | `#f0b44c` | Partial failure, retry budget low, quota near limit |
| `warning-ink`     | `#ffffff` | `#1c1204` | Label on a **solid** warning fill                   |
| `warning-surface` | `#fbeed6` | `#2a1f0a` | Warning pill and banner tint                        |
| `danger`          | `#b02a1e` | `#ff8878` | Failed, suppressed, credentials rejected            |
| `danger-ink`      | `#ffffff` | `#1b0705` | Label on a **solid** danger fill                    |
| `danger-surface`  | `#fbe6e3` | `#2c1512` | Danger pill, banner and field-error tint            |
| `info`            | `#0d6076` | `#63c8e0` | Queued, retrying, processing; never decorative      |
| `info-ink`        | `#ffffff` | `#04161c` | Label on a **solid** info fill                      |
| `info-surface`    | `#dfeff3` | `#0c2530` | Info pill and banner tint                           |
| `focus-ring`      | `#1c4fd4` | `#8fc0ff` | 2px ring at 2px offset; never removed               |

### The `-ink` rule

A tone role (`success`, `warning`, `danger`, `info`) is the readable text, border and icon colour on
its own `-surface` tint. The matching `-ink` role is the label colour on a **solid** fill of that
tone. Keeping the two apart is what makes the contrast table below hold: `success` on
`success-surface` is 5.63:1, while `success-ink` on the same tint would be 1.23:1 and is never used.

Status is never colour alone: every state ships as icon + label + tint, and a bare coloured dot is
not a status. The accent is the only saturated colour reserved for action and selection — keep it
under 5% of pixels.

### Contrast

Measured with the WCAG 2.1 relative-luminance formula, `(L_lighter + 0.05) ÷ (L_darker + 0.05)`,
from the hex values above. Text pairs must clear 4.5:1; meaningful borders and focus indicators must
clear 3:1. `design/tokens.test.mjs` fails the build on any pair below its floor in either theme.

| Foreground / background            | Use                                   | Min | Light | Dark  |
| ---------------------------------- | ------------------------------------- | --- | ----- | ----- |
| `ink` / `surface`                  | Body text on the page ground          | 4.5 | 16.16 | 16.00 |
| `ink` / `surface-raised`           | Table cells, panel and dialog copy    | 4.5 | 17.84 | 14.56 |
| `ink-muted` / `surface`            | Secondary text on the page            | 4.5 | 6.58  | 8.85  |
| `ink-muted` / `surface-raised`     | Column headers and secondary labels   | 4.5 | 7.26  | 8.06  |
| `ink-muted` / `surface-sunken`     | Header labels on a sunken header      | 4.5 | 6.00  | 9.25  |
| `ink-subtle` / `surface`           | Tertiary text on the page             | 4.5 | 5.17  | 6.01  |
| `ink-subtle` / `surface-raised`    | Timestamps, counts and helper text    | 4.5 | 5.70  | 5.47  |
| `ink-subtle` / `surface-sunken`    | Meta text inside wells                | 4.5 | 4.72  | 6.28  |
| `accent` / `surface-raised`        | Links and accent text                 | 4.5 | 6.73  | 7.69  |
| `accent` / `accent-surface`        | Selected nav and selected row label   | 4.5 | 5.64  | 6.95  |
| `accent-ink` / `accent`            | Primary button and solid badge label  | 4.5 | 6.73  | 8.52  |
| `success` / `success-surface`      | Delivered pill label                  | 4.5 | 5.63  | 8.37  |
| `warning` / `warning-surface`      | Partial-failure pill label            | 4.5 | 5.52  | 8.73  |
| `danger` / `danger-surface`        | Failed pill label                     | 4.5 | 5.48  | 7.40  |
| `info` / `info-surface`            | Queued and retrying pill label        | 4.5 | 6.02  | 8.22  |
| `success-ink` / `success`          | Solid success badge                   | 4.5 | 6.54  | 10.14 |
| `warning-ink` / `warning`          | Solid warning badge                   | 4.5 | 6.33  | 9.97  |
| `danger-ink` / `danger`            | Solid danger badge                    | 4.5 | 6.57  | 8.38  |
| `info-ink` / `info`                | Solid info badge                      | 4.5 | 7.11  | 9.56  |
| `border-strong` / `surface`        | Control boundary on the page          | 3   | 3.85  | 3.47  |
| `border-strong` / `surface-raised` | Input and control boundary on a panel | 3   | 4.25  | 3.16  |
| `focus-ring` / `surface`           | Focus indicator, 2px at 2px offset    | 3   | 6.10  | 9.90  |
| `focus-ring` / `surface-raised`    | Focus indicator on a panel            | 3   | 6.73  | 9.02  |

`border` separates content that is already distinguishable, so it has no contrast floor.
`border-strong` is a boundary that carries meaning and clears 3:1 on every surface; an interactive
control is never identified by `border` alone.

## Typography

System sans for interface text, system mono for anything compared, copied or trusted digit by digit.
Line height is a token, not a multiplier.

| Token         | Family | Size      | Line height | Weight | Letter spacing | Use                                         |
| ------------- | ------ | --------- | ----------- | ------ | -------------- | ------------------------------------------- |
| `display`     | sans   | 2rem      | 2.375rem    | 600    | -0.02em        | Page task title, empty states; one per view |
| `title`       | sans   | 1.5rem    | 1.875rem    | 600    | -0.015em       | Panel title, campaign name in a header      |
| `heading`     | sans   | 1.1875rem | 1.625rem    | 600    | -0.01em        | Section inside a panel, dialog title        |
| `subheading`  | sans   | 1rem      | 1.375rem    | 600    | 0              | Group label, fieldset legend, caption       |
| `body`        | sans   | 1rem      | 1.5rem      | 400    | 0              | Default UI text, table cells, helper copy   |
| `body-strong` | sans   | 1rem      | 1.5rem      | 500    | 0              | Key values, selected nav, buttons           |
| `caption`     | sans   | 0.8125rem | 1.125rem    | 400    | 0.01em         | Timestamps, counts, column meta             |
| `mono`        | mono   | 0.8125rem | 1.25rem     | 400    | 0              | IDs, figures, latency, hex, log lines       |

Body stays at 16px: density comes from the 4px rhythm and 40px rows, not from shrinking text. Figures
are tabular, right-aligned, thousands separated, with the unit in the header.

## Space, shape and motion

- **Spacing**: 4 px base (`--spacing: 0.25rem`), so `p-4` is 16 px and touch targets use `min-h-11`
  (44 px).
- **Radii**: `sm` 4 px, `md` 6 px, `lg` 10 px, `xl` 14 px, `full` for pills.
- **Shadows**: `raised` for cards, `overlay` for dialogs and menus. Nothing else. Each theme carries
  its own set: a light-theme shadow reads as a grey halo on a near-black page, so dark mode gets a
  tighter, darker shadow and relies on the border for definition.
- **Breakpoints**: `sm` 40rem, `md` 48rem, `lg` 64rem, `xl` 80rem. Containers: `page` 64rem,
  `wide` 90rem (data tables that need the room), `prose` 42rem.
- **Motion**: `fast` 120 ms, `base` 180 ms, `slow` 240 ms, with `standard`, `enter` and `exit`
  easings. Motion only marks a state change or an arrival, and `prefers-reduced-motion` collapses
  every duration to 0.01 ms.

## Icons

One outline set, 1.5–2 px stroke on a 24 px grid, painted in `currentColor`. Icons are defined once
in `apps/web/src/components/Icon.tsx` as an inline `<symbol>` sprite and referenced with `<use>`; a
decorative icon is always `aria-hidden` and never the only carrier of state. Registry components are
restyled to this set — no second icon library ships, and the shadcn `lucide-react` glyphs are
replaced with sprite references.

## Components

The primitives live in `apps/web/src/components/ui` and come from the shadcn registry on Radix, then
restyled to these tokens: `alert`, `badge`, `button`, `card`, `checkbox`, `dialog`, `dropdown-menu`,
`input`, `label`, `pagination`, `progress`, `select`, `separator`, `skeleton`, `table`, `tabs`,
`textarea`, `tooltip`. `lib/utils.ts` holds the one `cn` helper (`clsx` + `tailwind-merge`).

- `badge` and `alert` take a tone; `tint` is the default, `solid` uses the `-ink` label.
- `button` is `primary` (the single accent fill), `secondary`, `outline`, `ghost`, `danger` or
  `link`, and keeps a 44 px height in every size.
- `table` owns its horizontal scroll, so a wide campaign table never moves the page sideways.
- Registry state hooks (`data-highlighted`, `data-disabled`, `data-state`) are styled in `app.css`,
  never with an arbitrary variant in a class string.

## Using the system

- Build from the generated utilities: `bg-surface`, `text-ink-muted`, `border-border-strong`, `p-4`,
  `gap-2`, `rounded-md`, `shadow-raised`, `text-body-strong`, `max-w-page`.
- No Tailwind palette utilities (`bg-blue-500`), no arbitrary values (`bg-[#fff]`, `p-[13px]`), no
  shadcn palette variables (`bg-primary`, `text-muted-foreground`), no second icon library, no emoji
  as icons. `design/usage.test.mjs` fails the build on those.
- Status is an icon **and** words: the pill component pairs a tone with its own glyph and label.
- Every interactive element ships hover, focus-visible, pressed and disabled states; focus rings come
  from `--focus-ring` and are never removed.

## Generating

```bash
npm run design:tokens   # rewrite tokens.css and theme.css from tokens.json
npm test                # fails if the committed CSS is stale, or a contrast pair regresses
```

Never hand-edit `tokens.css` or `theme.css`. Add or change a value in `tokens.json` and regenerate.

## Decisions and deviations

- **Transcribed from the Open Design run, not invented in the repo.** The earlier baseline palette
  was a placeholder because the Open Design runtime had no provider configured; that run has since
  completed, so its palette, type scale, radii, shadows and motion are now `tokens.json`.
- **The `-ink` roles were re-pointed at their design meaning.** In the baseline, `success-ink` was the
  pill label on `success-surface`; the foundations document reserves `-ink` for a solid fill. The
  pill, badge and alert now read `success` on the tint, which is both the design intent and the only
  version that clears AA.
- **Dark mode carries its own shadows.** `tokens.json` holds `shadow.light` and `shadow.dark`; the
  generator writes the dark set into both dark blocks, and a test asserts the two declare the same
  roles.
- **`xl` breakpoint and `wide` container added.** The foundations document sizes type and density but
  not a page width, and the campaign table needs more than 64rem at desktop.
- **Inline icon sprite instead of CSS masks.** Chromium ignores the fragment of an external SVG used
  as a mask (`mask: url('/icons.svg#logo')` paints nothing), so the set lives inline and is painted
  with `currentColor` through `<use>`. One icon set, one source, same rule: no second library.
- **No preflight.** Only `tailwindcss/utilities.css` is imported, so `app.css` carries a minimal base
  reset (border-box, margin and list resets, form inheritance). The Tailwind palette never ships.
