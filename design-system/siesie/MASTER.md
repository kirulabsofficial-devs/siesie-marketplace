# Siesie design system

The source of truth is the code: `src/styles/tokens.css` (colours, type, radii, elevation, motion) and `src/components/ui.tsx` (buttons, fields, pills, dialogs). This page explains the rules behind them.

## Principles

- **Warm minimalism.** Calm surfaces, generous spacing, one accent used with restraint. Expensive comes from control, not decoration.
- **Trust is shown, not claimed.** Verified badges, real prices, real reviews. Never invent metrics, reviews or pros; empty states say so plainly.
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
- **Status pills** (`StatusPill`): colour plus icon plus words, never colour alone.
- **Empty states** (`EmptyState`): say what is missing and offer the next step.
- **Missing photos** (`PhotoPlaceholder`): the service icon on a tiled ground with a line of text. Never a broken image.
- **Service icons** (`ServiceIcon`): Siesie's 3D icons, one per service, sitting straight on the surface (no tinted square behind them). 52px on service cards, 44px in the discovery rail, at least 20px anywhere else. Masters (512px) live in `design-system/siesie/service-icons`; the app ships 160px exports in `public/icons/services`. A new service needs both, and `npm run test:consistency` fails until it has them.
- **Interface icons**: Lucide for in-page actions; Phosphor for the bottom bars (filled `--color-nav-active` when active, regular `--color-nav-idle` otherwise) and the arrow on service cards. Never 3D icons in navigation.
- **Dialogs**: native `<dialog>` (focus stays inside, Escape closes).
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
