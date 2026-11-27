# Daylight studio — Kiln UI redesign

Status: superseded by `2026-11-19-studio-floor-design.md` — the reference read was too literal about restraint and dropped the colour, radii, and display scale that make ronasit.com recognisable.
Date: 2026-11-19

## Intent

Kiln should feel like a credible local AI studio, not a generated dark-mode landing page. The new UI takes the useful qualities of the Ronasit reference — white space, one strong grotesque, black-on-light contrast, thin rules, and a single confident CTA — and applies them to a working chat product.

This is a visual and layout pass. Chat, page building, app building, training, memory inspection, auth, and local-history behavior stay intact.

## What is wrong now

- Dark brown surfaces plus ember gradients and glows make every control feel decorative.
- Instrument Serif italic, tiny all-caps mono labels, tracked-out eyebrows, and pill chips all compete for attention.
- Rounded cards with soft shadows make unrelated controls look equally important.
- The warm palette and serif treatment land on a recognizable AI-generated aesthetic.
- The rail, inspector, and chat all use the same weight, so the screen has no clear reading order.

## Direction: Daylight studio

A bright, typographic workspace. The interface is mostly paper, ink, and one work signal: cobalt blue. Black is reserved for primary actions. Structure comes from alignment and 1px rules, not floating cards.

This borrows Ronasit's confidence and restraint, not its marketing layout, logo, or content. Kiln remains an app: the workspace is left-aligned and task-first.

### Goals

- Establish an obvious reading order: brand and global actions, then models/history, then the conversation, then the composer.
- Make long chat sessions comfortable on a light surface.
- Make generated pages, app previews, model training, and memory evidence feel like parts of one studio.
- Keep the product honest and practical: no ornamental gradients, glows, noise, or fake depth.
- Preserve all current behavior, controls, IDs, and responsive access to every panel.

### Non-goals

- No feature changes, new routes, accounts, storage behavior, or model changes.
- No dark mode in this pass.
- No external UI framework or build step.
- No marketing-page sections or decorative illustration.
- No change to the generated page/app content or sandbox rules.

## Tokens

### Color

| Token | Value | Use |
| --- | --- | --- |
| `--paper` | `#f8f8f4` | app background |
| `--surface` | `#ffffff` | composer, sheets, popovers |
| `--wash` | `#ecece6` | subtle grouping and selected rows |
| `--ink` | `#141518` | primary text and black actions |
| `--ink-2` | `#50535a` | body and secondary text |
| `--ink-3` | `#6d7076` | metadata and muted labels (darkened for AA contrast) |
| `--rule` | `#d8d8d1` | 1px structure |
| `--rule-strong` | `#b9bab2` | field and popover borders |
| `--signal` | `#2547ff` | focus, links, active model bar |
| `--signal-wash` | `#edf0ff` | selected/active background |
| `--danger` | `#b42318` | destructive actions and errors |
| `--danger-wash` | `#fef1ef` | error background |

No gradients, glows, grain overlays, or colored shadows. The only shadow allowed is a shallow neutral shadow on the account popover if the border alone is insufficient; sheets use a border.

### Type

- One family: **Archivo Variable**, self-hosted woff2, weights 400/500/600/700, with `Helvetica Neue`, Arial, sans-serif as fallback.
- `ui-monospace` is used only for code, token counts, and numeric evidence — never for labels or navigation.
- Headline: `clamp(40px, 4.7vw, 62px)`, weight 500, line-height 1, tracking `-0.05em`. Sentence case. No italic.
- Body: 15.5px/1.65, max 68 characters. Prose 16px/1.7.
- Labels and metadata: 11–12px, sentence case, no letter-spacing, `--ink-3`.
- Buttons: 13px, weight 600.
- No all-caps labels, tracked-out eyebrows, or italic accent words.

### Shape and spacing

- Structural surfaces have square corners.
- Inputs and the composer use a 10px radius; primary buttons are 999px pills.
- Cards are not the default container. Use a top rule, a left rule, or whitespace first.
- Spacing scale: 4, 8, 12, 16, 24, 32, 48, 64.
- Top bar 64px. Rail 252px. Training/inspector sheets 420px. Main reading column 860px, ideally 720px for prose.

## Structure

```text
┌────────────────────────────────────────────────────────────────────┐
│ kiln    Preview   Training   Memories   New chat       [ account ]  │
├──────────────┬─────────────────────────────────────────────────────┤
│ Models       │                                                     │
│ ● My Model   │   Talk it through.                                  │
│   Copy editor│   Build the thing.                                  │
│              │                                                     │
│ Chat history │   A local model with a maker's temperament...       │
│  ...         │                                                     │
│              │   Start with a brief                                │
│              │   ─────────────────────────────────────────────     │
│              │   Build a task app...        Build a landing...     │
│              │   Make a portfolio...        How do I center...     │
│              │                                                     │
│ Local model  │   ┌─────────────────────────────────────────────┐   │
│ Kiln-1       │   │ Ask Kiln anything...                        │   │
│ 1,173 pairs  │   │ Kiln-1 · local     Web research   [ Send ]  │   │
│              │   └─────────────────────────────────────────────┘   │
└──────────────┴─────────────────────────────────────────────────────┘
```

### Top bar

- Solid paper background, 1px bottom rule. No blur.
- Brand: a 14px black kiln-door square (solid black with a small paper-colored shelf line) and lowercase `kiln` in Archivo 700.
- Global actions are plain text buttons; hover is an underline, not a pill. `New chat` is the one black pill.
- Account control is an outlined pill signed out, and a compact avatar + first name signed in.
- Status moves to the rail footer, not the top bar: a small dot, `Local`, model name, pair count. When the model is unavailable, `Model unavailable` in `--danger`.
- Remove the `KILN-1 V1 READY` all-caps status from the top bar.

### Rail

- No background fill; a 1px right rule separates it from the workspace.
- Section labels are sentence case, 11px, muted: `Models`, `Chat history`, `Local model`.
- Model rows are flat; the active row has a 2px cobalt left bar and `--signal-wash` background. No shadow or gradient.
- History rows use the same flat treatment, with the active chat marked by a black dot.
- The rail footer carries the model status and the existing local-model note, at low emphasis.
- Rail remains scrollable without a visible scrollbar track.

### Empty state

- Left-aligned, top offset around 8vh, not centered like a marketing hero.
- Headline: `Talk it through.` / `Build the thing.` on two lines, no italic or gradient; the second line can use `--signal` as a single deliberate accent.
- One short paragraph, maximum 52ch.
- Remove the all-caps `CURIOUS · DIRECT · PRACTICAL` trait line and the `KILN-1 · LOCAL MODEL · MY MODEL` eyebrow.
- Suggestions become two columns of flat rows separated by 1px rules. Each row has the prompt in sentence case and a small `+` or arrow cue on hover. No pills.
- The composer is the primary action and sits visually below the suggestions.

### Transcript

- Each turn is separated by a 1px top rule. No bubbles.
- User turns: small `You` label; prompt at 18px/1.55 with a 3px black left rule and 18px inset. No filled card.
- Assistant turns: small black square, `Kiln` label, model/mode metadata right-aligned; prose full-width up to 68ch. No bubble, no glow, no colored dot.
- Message tools (`Copy`, `Why this answer`, `Teach this miss`) are 11px text buttons that appear on hover/focus.
- Plan details use a simple rule, 12px body; no mono all-caps summary.
- Page/app previews keep their functional header but use a 1px `--rule-strong` frame, a `--wash` header, and square corners. The iframe stays unchanged.
- Citations and memory evidence use a 1px top rule and small text, not colored cards.

### Composer

- A wide white field with a 1px `--rule-strong` border, 10px radius, no shadow.
- Textarea placeholder in `--ink-3`; focus uses a 2px cobalt ring, not a glow.
- Bottom bar: `Kiln-1 · local` left; `Ctrl ↵`, `Web research`, and a black `Send` pill right.
- `Web research` is a text toggle with a cobalt underline/pressed state, not a pill.
- Legal copy sits below the field in 10.5px `--ink-3`, centered, max 2 lines on desktop and hidden on small screens as it is now.
- The composer remains sticky at the bottom with a paper fade only if needed for legibility; no dark gradient.

### Training and memory sheets

- White `--surface`, 1px left rule, no dark panel, no heavy shadow.
- Headings use Archivo 500 at 26px; labels sentence case.
- Inputs and textareas use 1px `--rule-strong`, 8px radius, white background.
- Save/primary actions are black pills. Destructive actions are text buttons in `--danger`.
- Memory results are flat rows separated by rules; the selected row uses `--signal-wash` and a 2px cobalt left bar.
- The inspector's `Why this answer` block uses a paper background and a rule, not a colored gradient card.
- On narrow screens, both sheets slide from the right as white full-height panels with a 1px border and no dark overlay.

### Account menu

- White popover, 1px `--rule-strong`, 10px radius, shallow neutral shadow if required.
- Signed-in state: name, email, `Sign out` text button, `Clear local history` destructive text button.
- Clear-history confirmation stays inline, with `Cancel` and `Delete for this account` actions; the danger action uses `--danger`, not ember.
- No orange/ember anywhere.

## Motion

- Only state feedback: 160ms color/border transitions, 220ms sheet slide, toast fade.
- No page-load rise animations, no per-message fade, no hover lift.
- Respect `prefers-reduced-motion: reduce` by disabling transitions and transforms.

## Accessibility

- Every text/background pair meets WCAG AA. `--ink` on `--paper` and `--ink-2` on `--paper` are checked; cobalt is used for focus/links with sufficient contrast.
- Visible 2px cobalt focus ring on every interactive control.
- Keyboard: account menu, sheets, training forms, and clear-history confirmation retain their existing focus behavior.
- `aria-expanded`, `aria-pressed`, `aria-current`, and dialog semantics stay intact.
- Icon-only buttons keep accessible names.
- Mobile target size at least 40px for primary controls.
- No color-only state: selected/active controls also carry a bar, dot, or weight change.

## Responsive behavior

- `> 1180px`: three-column workspace when a sheet is open; 252px rail, 420px sheet.
- `980–1180px`: rail narrows; sheet becomes an overlay if the main column would fall below 520px.
- `< 980px`: rail becomes the existing compact horizontal strip above the stage; training and inspector become right-side overlays; history remains horizontally scrollable.
- `< 640px`: top actions collapse to the essential controls; brand tag and legal copy hide; composer and suggestion rows go single-column; account label hides as it does now.
- No horizontal page overflow at 390px.

## Copy changes

- Remove uppercase eyebrow copy from the empty state and top bar.
- Use sentence case for section labels and metadata.
- Keep the existing personality copy; do not rewrite product claims.
- Empty history copy becomes `No chats yet. Start a new chat and the old one stays here.` if space allows.
- Model status reads `Local · 1,173 pairs · meaning index ready` in sentence case.

## Implementation boundaries

- Rewrite `public/styles.css` and `public/inspector.css` around the new tokens; avoid patching the old ember token system.
- Update `public/index.html` only for structural/markup changes needed by the new layout and brand mark.
- Update `public/app.js` only where generated markup needs the new class names; leave behavior and event handling unchanged except for any new icon markup.
- Self-host Archivo woff2 under `public/fonts/` with its license; no runtime Google Fonts request.
- Preserve all IDs, `data-*` hooks, panel classes, and sandbox attributes used by tests and behavior.
- The workspace preview chrome (`public/preview/kiln-preview.css`) and favicon use the same Daylight tokens; generated pages inside the preview remain independent.
- Keep the generated page/app CSS in `worker/apps.js` and `worker/templates.js` independent of the app shell styles.

## Verification

- `npm run typecheck`.
- `npm test` (currently 157/157), including the generated-app browser checks and the account-storage clear test.
- Browser pass at 1440×1000, 1024×768, and 390×844:
  - no horizontal overflow;
  - top bar, rail, composer, training sheet, inspector sheet, account menu, and clear-history confirmation are reachable;
  - keyboard focus is visible;
  - no page errors.
- Screenshot comparison against the reference for whitespace, type hierarchy, and absence of gradients/glows.
- Manual contrast check on body text, muted text, cobalt links, and danger buttons.
- `npm run brain -- lint-links` after the brain update.

## Risks and decisions

- **Light-only:** a long chat on a bright surface can fatigue; the near-white paper and muted rules are chosen to reduce glare. Dark mode is explicitly deferred.
- **One sans:** removing the serif is the point. If Archivo cannot be self-hosted, use a system grotesque fallback and keep the same hierarchy rather than reintroducing the old serif.
- **No cards:** previews and sheets still need boundaries; they get 1px rules and white surfaces, not the old shadow kit.
- **Feature parity:** the redesign is CSS/markup-led. Any JS change is limited to generated class names or the brand mark, which keeps the existing behavior stable.
