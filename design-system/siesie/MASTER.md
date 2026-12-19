# Siesie design system

The source of truth is the code: `src/styles/tokens.css` (colours, type, radii, elevation, motion) and `src/components/ui.tsx` (buttons, fields, pills, dialogs). This page explains the rules behind them.

## Principles

- **Warm minimalism.** Calm surfaces, generous spacing, one accent used with restraint. Expensive comes from control, not decoration.
- **People who do the work are "workers".** Never "pro" or "professional", in the app, emails, texts or alerts. `tests/consistency.test.mjs` checks this. Code names such as `.pro-card` and the `PRO-` referral codes stay as they are.
- **Trust is shown, not claimed.** Verified badges, real prices, real reviews. Never invent metrics, reviews or workers; empty states say so plainly.
- **Escrow wording is gated.** Escrow and payment-protection claims appear only where `LIVE_BACKEND` is false, until live payments, payouts and refunds have been checked end to end. Transactional states on a real booking ("Siesie is holding it") stay, because they describe what actually happened.

## Colour

One palette, designed twice. Siesie opens in light mode; visitors can choose dark or "Match my device" in the appearance menu, and the choice is remembered. `<html data-mode="light|dark">` switches it; `src/lib/theme.ts` and the inline script in `index.html` set it before first paint. Use the tokens (`bg-tile`, `text-ink-soft`…), never raw hex or Tailwind greys.

| Role | Token | Use |
|---|---|---|
| Page | `canvas` | Page background |
| Raised surface | `tile`, `tile-dim` | Cards, sheets, header |
| Recessed surface | `grout` | Bands, chips, inputs at rest |
| Non-text marks | `grout-deep` | Inactive stars, dashed slots |
| Hairlines | `line`, `line-strong` | 1px borders, separators |
| Text | `ink`, `ink-mid`, `ink-soft`, `ink-faint` | `ink-faint` is the floor for words |
| Brand text and icons | `brand` | Links, active states |
| Brand fill | `brand-fill`, `brand-hover`, `on-brand` | Buttons and active chips; white text in both modes |
| Deep panel | `brand-deep` (`.hero-brand`) | Hero, closing band; always light text |
| Ratings | `star` | Stars only |
| Held money | `ochre`, `ochre-deep`, `ochre-wash` | **Only** funds held in escrow |
| Released / verified | `celadon`, `celadon-deep`, `celadon-fill`, `celadon-wash` | Released money, verified badges |
| Disputed / destructive | `kiln`, `kiln-deep`, `kiln-wash` | Disputes, errors, destructive actions |

On a coloured fill (`bg-kiln`, `bg-celadon-fill`, `bg-brand-fill`) the text is `text-white` / `text-on-brand`. On an inverse chip (`bg-ink`) it is `text-canvas`. Never use `text-tile` for text on a fill: in dark mode the tile is dark.

## Type

- **Display:** Bricolage Grotesque, sentence case, weights 650–750, tight tracking. `.display` for page titles, `.display-narrow` for panel titles.
- **Body and UI:** Atkinson Hyperlegible Next. 16px body; 15px secondary; **12px is the floor** for any words.
- **Money and counts:** `.figure` (Bricolage with tabular figures, plain zeros). Always `GH₵` via `money()`.
- **References:** `.reference` (Atkinson Mono) for booking and payment codes only.
- **Wordmark:** Dela Gothic One, nothing else.

## Components and states

- **Buttons** (`Button`, `LinkButton`): primary, secondary, ghost, danger, light, dark. Pill shaped, at least 44px tall, rise 1px on hover, `busy` shows a spinner and blocks double submission.
- **Status pills** (`StatusPill`): colour plus icon plus words, never colour alone. 6px radius, 22px tall: a tag, not a fat pill.
- **Tags** (`.tag`, with `.tag-brand`, `.tag-held`, `.tag-released`, `.tag-upper`, `.tag-dot`): small labels such as NEW, payout status and map visibility. A hairline, 6px radius, tight padding; only money states take a faint tint. The "Worker" mark beside the wordmark (`.brand-suffix`) follows the same rule.
- **Stat cards** (`StatCard`): flat, on `.surface-flat` (tile, 1px `--color-line`, 12px radius, no shadow). A small muted label with an optional 16px icon inline before it (no box), then a bold tabular figure. `tone` colours only that icon.
- **Flat surfaces** (`.surface-flat`, `Tile flat`, `JobRow flat`): the worker workspace uses hairlines instead of blurred shadows; linked cards (`.surface-flat-link`) answer hover with their border, not a lift.
- **Empty states** (`EmptyState`): say what is missing and offer the next step.
- **Missing photos** (`PhotoPlaceholder`): the service icon on a tiled ground with a line of text. Never a broken image.
- **Service icons** (`ServiceIcon`): Siesie's 3D icons, one per service, sitting straight on the surface (no tinted square behind them). On the home service cards the icon fills its box (`fill`: 72px on phones, 80px tablet, 84px desktop) at 105%, 110% on hover; every PNG keeps at least a 4.4% transparent margin, so neither clips. 48px in the discovery rail, at least 20px anywhere else. Service cards show the title only. Masters (512px) live in `design-system/siesie/service-icons`; the app ships 160px exports in `public/icons/services`. A new service needs both, and `npm run test:consistency` fails until it has them.
- **Interface icons**: Phosphor only (`@phosphor-icons/react`, the `…Icon` exports). No Lucide, no hand-drawn SVGs, no sparkle icons. `main.tsx` sets the defaults: 24px, regular weight, hidden from screen readers (the words beside an icon, or its button's label, carry the meaning).
  - Bottom bars (`TabDock`, shared by customers and workers): one full-width bar, near-solid tile on a 1px warm hairline, no pill behind the active tab. Active: 22px `fill` icon in `--color-nav-active` (#1B4332), bold label, and a 2px bar on the top edge that slides between tabs. Inactive: `regular` in `--color-nav-idle`. Count badges are 16px, tight to the icon's top-right corner. Never 3D icons in navigation.
  - Headers (`.header-icon`, `.header-action`): 20px `regular` glyphs on 44px targets, no rings or borders; a soft square answers hover. Badges on header icons are 16px.
  - Value props and empty states: duotone, straight on the surface, never in a tinted box. Value props 26px in `--color-icon` (#1B4332) with the `icon-duotone` class, which turns the soft layer `--color-icon-soft` (#52796F). Empty states 32px in `--color-icon-soft` (`EmptyState` colours it).
  - Ticks: `Check` bold or `CheckCircle` fill in `--color-icon`. Dates: `CalendarBlank` regular in `--color-icon-soft`.
  - Ratings and favourites switch weight (`fill`), never a CSS `fill` class.
  - No pastel icon boxes anywhere, including dashboards: status colour goes on the icon itself (see Stat cards).
  - The hero eyebrow is tracked uppercase text only (no dot), and breaks only between its two sentences.
- **Dialogs**: native `<dialog>` (focus stays inside, Escape closes).
- **Calls** (`CallOverlay`, `src/data/calls.ts`): the deep forest call sheet, full screen on phones and a centred sheet on larger screens (wider for video). Phases are explicit: Calling (sent) → Ringing (the other device has it) → Connecting → Connected (with a timer) → Reconnecting; ended calls leave a one-line summary with the duration, and a missed call offers Call back and Message.
  - Controls are 60px round buttons with a label. End and Decline are kiln red, Accept is celadon; pressed (muted, camera off) is a cream face.
  - Only controls that work on this device appear: Speaker only where the browser can choose an output and there are two or more; Flip only with two or more cameras.
  - Video: the other person fills the stage, your preview is picture-in-picture (tap to swap). On a weak network Agora falls back to their low stream, then audio only, and the sheet says so.
  - Minimise turns the call into a bar above whatever owns the bottom edge; the call and its sound carry on. Escape minimises rather than hanging up.
  - Each conversation shows its finished calls inline: direction, kind, length or outcome, and Call back for missed or unanswered calls.
- **Errors**: plain language, keep what the person typed, offer a retry. Never show raw database or API errors.

## Layout

- Mobile-first. Test at 360, 375, 390, 412, 430, 768, 1024, 1280 and 1440px; nothing may scroll sideways.
- Phones get a five-tab bar (Home, Explore, Bookings, Messages, Account) with safe-area padding. Screens with their own primary action (profile, quote request) replace it with a fixed action bar.
- Public pages: `--page-max` 1240px, `--section-y` rhythm. Work and admin areas: denser, no editorial styling, compact footer.

## Motion

- Animate `transform` and `opacity` only. Durations come from `--dur-*`, easing from `--ease-*`.
- Reveals on scroll use `data-reveal` with `useReveal()`. Lists that change after mount use `.animate-rise` instead.
- Hover lift is at most 2px. `prefers-reduced-motion` turns motion off everywhere (see the end of `index.css`).

## Photography

Real, warm photos of Ghanaian homes and tradespeople, cropped with `object-cover`. The current set in `public/photos` is stock imagery and should be replaced with commissioned or licensed local photography.
