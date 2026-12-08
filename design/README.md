# Design system

Foundations for the Appfuxion Notify operations dashboard. `tokens.json` is the single source of
truth; `tokens.css` and `theme.css` are generated from it and committed.

## Brief

The shell exists to prove the foundation: the API answers, the channel vocabulary is shared, and
the theme holds in both palettes.

- **Primary action**: check the API connection again.
- **Information priorities**: (1) is the API reachable, (2) which channels the platform sends on,
  (3) which theme the operator prefers.
- **Deliberately left out**: campaign tables, filters, charts, navigation and sign-in. Those are the
  Operations Dashboard epic, built against this system rather than invented alongside it.

The character is operational: dense, calm, one accent used sparingly, status carried by an icon and
words as well as colour.

## Palette

Semantic roles only. An app never names a hue.

| Role              | Light     | Dark      | Used for                                  |
| ----------------- | --------- | --------- | ----------------------------------------- |
| `surface`         | `#f7f8fa` | `#0b0f17` | Page background                           |
| `surface-raised`  | `#ffffff` | `#131a24` | Cards, header, footer                     |
| `surface-sunken`  | `#eef0f4` | `#080b12` | Pressed/hover fills on neutral controls   |
| `border`          | `#d8dde5` | `#26313f` | Hairlines, card edges, dividers           |
| `border-strong`   | `#7d8797` | `#5a6b80` | Control borders that must be seen (3:1)   |
| `ink`             | `#101828` | `#e8edf3` | Primary text                              |
| `ink-muted`       | `#475467` | `#a7b4c4` | Secondary text                            |
| `ink-subtle`      | `#5f6b7a` | `#8b98a9` | Eyebrows, footnotes                       |
| `accent`          | `#1d4ed8` | `#6ea8ff` | Primary fill, focus, links                |
| `accent-hover`    | `#1e40af` | `#8bbcff` | Accent hover                              |
| `accent-ink`      | `#ffffff` | `#07101f` | Text and icons on the accent fill         |
| `accent-surface`  | `#e8edfb` | `#12263f` | Selected and emphasis backgrounds         |
| `success`         | `#067647` | `#2f9e68` | Success border/icon                       |
| `success-ink`     | `#05603a` | `#86efac` | Success pill text                         |
| `success-surface` | `#e7f6ee` | `#102a1c` | Success pill fill                         |
| `warning`         | `#b54708` | `#d97706` | Warning border/icon                       |
| `warning-ink`     | `#93370d` | `#fec84b` | Warning pill text                         |
| `warning-surface` | `#fef0c7` | `#2e1f05` | Warning pill fill                         |
| `danger`          | `#d92d20` | `#f04438` | Danger border/icon                        |
| `danger-ink`      | `#912018` | `#fda29b` | Danger pill text                          |
| `danger-surface`  | `#fee4e2` | `#2d1210` | Danger pill fill                          |
| `info`            | `#175cd3` | `#3b82f6` | Informational border/icon                 |
| `info-ink`        | `#1849a9` | `#a4c8ff` | Informational pill text                   |
| `info-surface`    | `#eff4ff` | `#0f1d33` | Informational pill fill                   |
| `focus-ring`      | `#1d4ed8` | `#8bbcff` | Keyboard focus outline (3:1 against page) |

### Contrast

Every pair below is enforced by `design/tokens.test.mjs`; a failure is a design bug, not a review
comment.

| Pair                       | Minimum | Light | Dark  |
| -------------------------- | ------- | ----- | ----- |
| Primary text on the page   | 4.5     | 16.70 | 16.29 |
| Secondary text on the page | 4.5     | 7.23  | 9.10  |
| Tertiary text on the page  | 4.5     | 5.11  | 6.54  |
| Primary text on a card     | 4.5     | 17.75 | 14.85 |
| Secondary text on a card   | 4.5     | 7.69  | 8.30  |
| Text on the accent fill    | 4.5     | 6.70  | 7.90  |
| Success pill text          | 4.5     | 6.86  | 10.92 |
| Warning pill text          | 4.5     | 6.62  | 10.33 |
| Danger pill text           | 4.5     | 7.18  | 8.97  |
| Info pill text             | 4.5     | 7.43  | 9.88  |
| Strong borders on the page | 3       | 3.42  | 3.52  |
| Focus ring on the page     | 3       | 6.31  | 9.80  |

## Typography

System sans and system mono: no font file to load, no layout shift, and the dashboard stays legible
at the sizes operations teams actually run.

| Step          | Size      | Line height | Weight |
| ------------- | --------- | ----------- | ------ |
| `display`     | 2rem      | 2.5rem      | 600    |
| `title`       | 1.5rem    | 2rem        | 600    |
| `heading`     | 1.125rem  | 1.5rem      | 600    |
| `subheading`  | 1rem      | 1.375rem    | 600    |
| `body`        | 0.9375rem | 1.375rem    | 400    |
| `body-strong` | 0.9375rem | 1.375rem    | 500    |
| `caption`     | 0.8125rem | 1.125rem    | 400    |
| `mono`        | 0.875rem  | 1.25rem     | 400    |

`display` carries `-0.02em` tracking and `title` `-0.01em`; the dense steps carry none.

## Space, shape and motion

- **Spacing**: 4 px base (`--spacing: 0.25rem`), so `p-4` is 16 px and touch targets use `min-h-11`
  (44 px).
- **Radii**: `sm` 4 px, `md` 6 px, `lg` 8 px, `xl` 12 px, `full` for pills.
- **Shadows**: `raised` for cards, `overlay` for dialogs and menus. Nothing else.
- **Breakpoints**: `sm` 40rem, `md` 48rem, `lg` 64rem. `max-w-page` is 64rem, `max-w-prose` 42rem.
- **Motion**: `fast` 120 ms, `base` 180 ms, `slow` 320 ms, with `standard`, `enter` and `exit`
  easings. Motion only marks a state change or an arrival, and `prefers-reduced-motion` collapses
  every duration to 0.01 ms.

## Icons

One outline set, 1.5–2 px stroke on a 24 px grid, painted in `currentColor`. Icons are defined once
in `apps/web/src/components/Icon.tsx` as an inline `<symbol>` sprite and referenced with `<use>`; a
decorative icon is always `aria-hidden` and never the only carrier of state.

## Using the system

- Build from the generated utilities: `bg-surface`, `text-ink-muted`, `border-border`, `p-4`,
  `gap-2`, `rounded-md`, `shadow-raised`, `text-body-strong`, `max-w-page`.
- No Tailwind palette utilities (`bg-blue-500`), no arbitrary values (`bg-[#fff]`, `p-[13px]`), no
  second icon library, no emoji as icons. `design/usage.test.mjs` fails the build on those.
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

- **Inline icon sprite instead of CSS masks.** Chromium ignores the fragment of an external SVG used
  as a mask (`mask: url('/icons.svg#logo')` paints nothing), so the set lives inline and is painted
  with `currentColor` through `<use>`. One icon set, one source, same rule: no second library.
- **Palette authored in-repo first.** The design flow starts in Open Design, but its OpenCode runtime
  had no provider configured when this scaffold was built. These values are a deliberately
  conservative operational baseline; the Open Design foundations run is the first task of the
  Operations Dashboard epic, and its output is transcribed into `tokens.json` (never hand-edited CSS)
  before any dashboard screen is drawn.
- **No preflight.** Only `tailwindcss/utilities.css` is imported, so `app.css` carries a minimal base
  reset (border-box, margin and list resets, form inheritance). The Tailwind palette never ships.
