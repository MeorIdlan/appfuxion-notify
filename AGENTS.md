# appfuxion-notify

Appfuxion take-home: a multi-tenant notification & campaign platform (email / SMS / push). NestJS backend + React TypeScript dashboard, full-stack track (Parts 0, 1, 3, 4, 5) plus DevOps (Part 6). Requirements live in `docs/prd.md`; the architecture is in `docs/system-design.md`.

## UI/UX work

Applies to any task that changes what a user sees: pages, components, styling, layout, flows. This section is the project's standard for it, not a suggestion. If the repo already has a UI stack of its own, its tokens and components play the roles described here; the order of work and the rules below do not change.

### Order of work

0. **If no design system exists yet** (no `design/README.md`), begin the design flow in Open Design first — create the design system and screen mockups there before building any screen.
1. **Read the design system already in the repo** (`design/README.md`, its tokens, components and screen mockups) and follow it. Run `ui-ux-pro-max` only for decisions the system does not already answer, and never invent a second design system for a screen that already has a mockup.
2. **Write a short brief before code**: the one primary action, the top three information priorities, and what is deliberately left out.
3. **Build with the repo's components and tokens.** Every utility comes from the generated theme and every value traces to a token: no hard-coded colour, length or font, and no arbitrary utility (`bg-[#fff]`, `p-[13px]`). Reach for a shadcn registry component before writing one by hand, then restyle it to the tokens.
4. **Verify in a real browser** with the Playwright MCP (`playwright.browser_*`), fix, then verify again. A UI task is not done until it has been looked at in a browser.

If the project's design skills disagree, the project's design system wins, then `ui-ux-pro-max`, then `frontend-ui-ux`.

### The stack

- **Tailwind CSS v4, CSS-first.** One `app.css` entry imports `tailwindcss/utilities.css` (never bare `tailwindcss` or `tailwindcss/theme.css`: preflight and the Tailwind palette must not ship) plus the generated theme. No `tailwind.config.js`; `source(none)` and `@source` scan only the app's source files.
- **One palette, generated.** `design/tokens.json` is the only place a colour, length, font, radius, shadow, duration or motion value is written. A script generates `tokens.css` (custom properties, light and dark) and `theme.css` (the `@theme inline` block) from it; both outputs are committed, and a design test fails on a stale one. Never hand-write a theme value.
- **Semantic names only.** Compose from `bg-surface`, `text-ink-muted`, `border-border`, `p-4`, `gap-2`, `rounded-md`, `shadow-float`, `text-body-strong`. A linter or test should refuse Tailwind's own palette and arbitrary values.
- **shadcn/ui on Radix is where code comes from, not where design comes from.** Components live under `src/components/ui`, are added from the registry, then restyled to the tokens: no shadcn default look ships. Its icon library is off, because the one icon set is the project's own (masked `.icon .i-<name>` elements painted in `currentColor`).
- **`*.json` tokens carry the contrast pairs.** A pair that fails WCAG 2.1 AA in either theme is a design bug, caught by a test rather than by review.

### The tools, in order

| Tool | Role |
|---|---|
| `ui-ux-pro-max` (skill) | decides the design system: style, palette, type pairing, UX rules for the stack. Run its search before designing anything the design system does not already answer. |
| `frontend-ui-ux` (skill) | execution and polish: spacing, hierarchy, states, micro-interactions. Load it when building. |
| shadcn MCP / CLI | the component source. Search the registry (`shadcn.search_items_in_registries`), read the item and its examples, then `pnpm dlx shadcn@latest add @shadcn/<name>` from the app directory, then restyle. |
| Playwright MCP (`playwright.browser_*`) | verification, plus the design system's own browser checks. |

### Rules

- Mobile-first. Design at 360 px, then widen; check 360 and 1280, in every theme the app offers (light, dark, and the system setting).
- Every interactive element has hover, focus-visible, pressed and disabled states; every data view has loading, empty and error states.
- Touch targets are at least 44 px. Focus rings are visible. Keyboard reachability follows reading order.
- WCAG 2.1 AA contrast in every theme. State is never colour alone: its own icon and its own words.
- Motion only for a reason (a state change, an arrival), through the motion tokens and the presence helper, and it respects `prefers-reduced-motion`.
- One icon set, no emoji as icons, no second icon library.
- Plain interface copy: say what a thing does. No "seamless", "powerful", "supercharge". Write in the languages the app ships, with the same meaning in each.

### Definition of done

- Screenshots at 360 and 1280 px in every theme, reviewed against the brief.
- No console errors on the changed pages.
- For a change to an existing screen: capture the "before" screenshot first, then show before and after.
- If the design itself changed (a new token, component or screen state), the design system moves with it in the same change: its README and preview, its manifest, then its tests, browser checks and renders.
