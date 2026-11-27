# Studio floor — Kiln UI, second pass

Status: proposed, awaiting approval
Date: 2026-11-19
Supersedes: `2026-11-19-daylight-studio-design.md`

## Why this pass exists

The Daylight studio pass took the wrong lesson from ronasit.com. It kept the whitespace and the thin rules and dropped everything that makes that site recognisable: Zona Pro's geometric voice, electric blue, pastel colour blocks, large radii, and display type at 60–90px. The result was structurally honest but visually empty.

This pass imports the reference's actual visual language — verified from its shipped CSS — while keeping the qualities the first pass got right: no gradients, no glows, no shadow kit, no decorative chrome, no fake depth.

Measured from ronasit.com's own stylesheets:

- Typeface: `ZonaProFont`, weights 500/600 dominant, 60px and 90px display sizes.
- Colour: `#fff` (94 uses), `#03030f` (56), `#26a0f8` (33), `#f3f3f3`, `#98e8fc`, `#ffcf82`, `#a4e6af`, `#8980f6`, `#93989c`.
- Radii: 16, 20, 24, 30, 32, 40, 56, 86px, plus full circles. Nothing square, nothing 6px.

The first pass used `#f8f8f4`, `#2547ff`, 6px radii, and 11px labels. It inverted the reference.

## Intent

Kiln should look like a design studio built it: one saturated colour field, bold geometric type, and soft blocks that carry meaning. It must still read as a working tool, not a marketing page, and it must not look generated.

## Goals

- Give the empty state one unmistakable, memorable moment: a blue field with big type.
- Use colour to say *where you are* — training, memories, generated preview — not to decorate.
- Replace neutral Archivo with a geometric grotesque that has a voice at 80px.
- Keep long chat sessions calm: white ground, generous leading, colour only at the edges of a turn.
- Preserve every control, ID, `data-*` hook, sheet, popover, and behavior.
- Keep every text/background pair at WCAG AA or better.

## Non-goals

- No feature changes, new routes, storage changes, or model changes.
- No dark mode.
- No UI framework or build step.
- No marketing sections, illustration, stock imagery, or icon set.
- No change to generated page/app CSS (`worker/apps.js`, `worker/templates.js`).

## Anti-goals

These would make the pass a failure even if it renders:

- Gradients used as decoration, glow, glass, grain, or coloured shadows.
- Cards as the default container for everything.
- Invented numbers or fabricated stats.
- Load-in animations on sections, hover lift, or hover scale.
- Emoji, hand-drawn arrows, or decorative SVG blobs.

## Approaches considered

**Studio floor** *(chosen)* — light workspace, Ronasit's palette and radii applied to real surfaces, blue hero field, pastel panel identity, Manrope display type. Keeps the light ground the previous pass got right and adds the colour, roundness, and scale it lacked.

**One field** — near-black `#03030f` ground with blue and white panels floating on it. Closest to Ronasit's hero blocks and the boldest option, but it returns to a dark workspace for long chats, which the first pass deliberately moved away from.

**Index** — white and near-black only, 90px type, numbered sections, blue hairlines, no tint, no large radii. Bigger and bolder than Daylight but the same austere family, so it risks reading bland a second time.

Chosen because the complaint was missing colour, mass, and character, and Studio floor is the only option that supplies all three without undoing the light workspace.

## Tokens

### Colour

| Token | Value | Use |
| --- | --- | --- |
| `--white` | `#ffffff` | stage, composer field, sheet body |
| `--ground` | `#f9f9f9` | app ground, composer wrap |
| `--ground-2` | `#f3f3f3` | rail, hover, preview header |
| `--ink` | `#03030f` | text, black actions |
| `--ink-2` | `#20202e` | secondary text, 12px labels on tinted ground |
| `--muted` | `#6b6f75` | metadata, placeholder (5.06:1 on white) |
| `--blue` | `#26a0f8` | hero field only — never text on white |
| `--blue-ink` | `#0a63ad` | links, focus ring, small marks (6.31:1 on white) |
| `--blue-wash` | `#e9f7fe` | user turn, selected rows, winner card |
| `--cyan` | `#98e8fc` | memories sheet header |
| `--peach` | `#ffcf82` | training sheet header |
| `--violet` | `#8980f6` | generated-preview chrome |
| `--mint` | `#a4e6af` | live engine status only |
| `--rule` | `#e6e6ea` | 1px structure |
| `--rule-strong` | `#cdcdd4` | field and frame borders |
| `--danger` | `#b42318` | destructive actions, errors |
| `--danger-wash` | `#fef1ef` | error background |

Rules that bind the palette:

- `--blue` is a **field colour**. Near-black type on it measures 7.03:1. White or blue text on it does not pass, so neither is allowed.
- Text on white uses `--blue-ink`, never `--blue`.
- `--muted` is not used on `--ground-2` (4.56:1 is borderline at small sizes); use `--ink-2` there.
- Black type is used on `--cyan` (14.3:1) and `--peach` (13.5:1).

### Type

- One family: **Manrope Variable**, self-hosted woff2, weights 400–800, SIL OFL, `Helvetica Neue`, Arial fallback. Replaces Archivo and its font file.
- `ui-monospace` only for code, token counts, and numeric evidence.
- Display: weight 600, tracking `-0.04em`, line-height 0.98. `clamp(44px, 6vw, 80px)`; mobile `clamp(36px, 10vw, 48px)`.
- Section titles in sheets: 24px/600, tracking `-0.03em`.
- Body 15.5px/1.62. Prose 16.5px/1.72, max 68ch.
- Labels and metadata: 12px, weight 600, sentence case, no tracking, no uppercase.
- Buttons: 13px, weight 600. Pills.

### Shape

| Surface | Radius |
| --- | --- |
| Hero field | 40px (28px below 640px) |
| Composer | 28px |
| User turn block | 24px |
| Suggestion tile, example card, popover | 20px |
| Sheet inner card, field, preview frame | 16px |
| Brand mark, small icon button | 6px / full |
| Buttons | 999px |

Square corners are removed as the default. Rules still carry structure; the radius belongs to things you touch or read as a unit.

### Spacing

4, 8, 12, 16, 24, 32, 48, 64. Top bar 68px. Rail 264px. Sheets 420px. Reading column 880px.

## Structure

```text
┌─────────────────────────────────────────────────────────────────────┐
│ ▣ kiln    Preview  Training  Memories  New chat        [ account ]  │
├───────────────┬─────────────────────────────────────────────────────┤
│ MODELS        │  ┌───────────────────────────────────────────────┐  │
│ ┌───────────┐ │  │  #26a0f8 field, 40px radius                   │  │
│ │ ● My Model│ │  │                                               │  │
│ └───────────┘ │  │  Talk it through.                             │  │
│   Copy editor │  │  Build the thing.                             │  │
│               │  │                                               │  │
│ CHAT HISTORY  │  │  Kiln is a small local model with a maker's   │  │
│  Landing page │  │  temperament...                               │  │
│  Task app     │  │  ─────────────────────────────────────────    │  │
│               │  │  1,173 pairs trained here   meaning index     │  │
│ LOCAL MODEL   │  └───────────────────────────────────────────────┘  │
│    1,173      │                                                     │
│    pairs      │  Start with a brief                                 │
│ ● Local ready │  ┌────────────────────┐ ┌────────────────────┐      │
│               │  │ Build a task app → │ │ Build a landing →  │      │
└───────────────┴─────────────────────────────────────────────────────┘
```

### Top bar

- White, 1px `--rule` bottom border.
- Brand mark: 18px `--blue` rounded square, 6px radius, near-black kiln-door shelf inside. Word `kiln` at 21px/700, `-0.045em`.
- Global actions: 13px/600 text buttons; hover fills a `--ground-2` pill. `New chat` stays the one black pill. Account stays an outlined pill.
- Nothing else moves into the top bar.

### Rail

- `--ground-2` fill, no right border. The value change separates rail from stage.
- Section labels 12px/600 `--ink-2`: `Models`, `Chat history`, `Local model`.
- Active model sits in a white card: 16px radius, 1px `--rule`, `--blue-ink` dot. No left bar.
- History rows are flat; the current one becomes a white rounded row.
- Rail footer becomes the stat moment: pair count at 24px/600 over a 12px `pairs` label, model name, then the existing local-model note and status dot (`--mint` when live, `--danger` when down, `--muted` otherwise).

### Empty state

- One blue field, full width of the reading column, 40px radius, padding `clamp(28px, 4vw, 48px)`.
- Inside: `Working in <model>` at 12px/600 near-black at 70% opacity; headline in two lines (second line can stay `--ink`, not a second colour — the field is already the accent); lede max 46ch at 15.5px.
- A 1px near-black rule at 25% opacity, then a stat row built only from live data: `` `${pairs} pairs trained here` `` and `meaning index ready` / `word matching only`.
- Suggestions move below the field: label 12px/600, then a two-column grid of white tiles, 20px radius, 1px `--rule`, 16px padding, prompt at 14.5px. Hover darkens the border and turns the trailing `→` `--blue-ink`. No fill change, no lift.
- Below 640px: single column, field radius 28px, headline `clamp(36px, 10vw, 48px)`.

### Transcript

- Turns separated by 1px `--rule`, 32px vertical padding.
- User turn: `You` label 12px/600 `--muted`, then a `--blue-wash` block, 24px radius, 18px 20px padding, 17px/1.55 weight 500. The 3px black left rule is removed.
- Assistant turn: 8px `--blue-ink` rounded square mark, `Kiln` label, model metadata right-aligned in `--muted`. Prose 16.5px, max 68ch, no block, no bubble.
- Tools (`Copy`, `Why this answer`, `Teach this miss`) stay hidden until hover/focus, 12px, hover fills a `--ground-2` pill.
- Reasoning, plan, citations keep rules rather than cards; citations get 12px `--muted` text and `--blue-ink` links.
- Built-page preview: 16px radius frame, 1px `--rule-strong`, `--ground-2` header. The iframe is unchanged.

### Composer

- Wrap on `--ground` with a `--rule` top border, padding 14px 48px 16px.
- Field: white, 1px `--rule-strong`, 28px radius, min-height 84px, textarea 15px, placeholder `--muted`.
- Focus: 2px `--blue-ink` ring via `box-shadow: 0 0 0 2px`, no spread glow.
- Bar: model chip 12px `--muted`; `Ctrl ↵` mono 10px; `Web research` pill — hover `--ground-2`, pressed `--blue` fill with `--ink` text; `Send` black pill.
- Legal copy 11px `--muted`, centered, hidden below 640px.

### Sheets

- Training header block `--peach`; memories header block `--cyan`; body white. Zero radius on the header, since it belongs to the panel edge.
- Title 24px/600. Close button: 32px white circle, 1px `--rule`.
- Inputs: white, 1px `--rule-strong`, 14px radius, 13.5px text; focus ring `--blue-ink`.
- Example cards: `--ground` fill, 20px radius, no border.
- Memory results: 12px radius rows, hover `--ground-2`, selected `--blue-wash` with `--blue-ink` text; scores stay mono.
- `Why this answer` panel: white outer, `--blue-wash` winner card with 1px `--blue-ink` border. `teach-miss` becomes a `--ground` block with a 1px dashed `--rule-strong` edge and a black save pill.
- Account popover: white, 20px radius, 1px `--rule-strong`, shallow neutral shadow. Danger action stays `--danger`.

### Generated-preview chrome

- `public/preview/kiln-preview.css`: 20px radius outer frame, `--violet` bar behind the label, near-black text, white controls, `--rule-strong` frame. Generated page content stays untouched.

## Motion

- 160ms colour and border transitions, 220ms sheet slide, toast fade.
- No page-load sequences, no per-message fade, no hover lift.
- `prefers-reduced-motion: reduce` disables transitions and transforms.

## Accessibility

- Every pair in the token table is chosen to pass AA; black on `--blue` is 7.03:1, black on `--peach` 13.5:1, black on `--cyan` 14.3:1, `--blue-ink` on white 6.31:1, `--muted` on white 5.06:1.
- Visible 2px `--blue-ink` focus ring on every interactive control, including on tinted grounds.
- No colour-only state: active model also carries a dot and card, pressed research also changes fill, live status also changes text.
- All `aria-*`, dialog semantics, and accessible names are preserved.
- Primary controls stay at least 40px on touch.

## Responsive

- `> 1180px`: rail 264px + workspace; sheets as a third column at 420px.
- `980–1180px`: sheets overlay from the right with a 1px border and neutral shadow.
- `< 980px`: rail becomes the horizontal strip; active model and current chat become white rounded pills with a `--blue-ink` underline; rail footer hides.
- `< 640px`: hero field 28px radius and 24px padding; headline 36–48px; tiles single column; composer 24px radius; legal hidden; sheets full width, no shadow.
- No horizontal overflow at 390px.

## Implementation boundaries

- Rewrite `public/styles.css` around the new tokens; do not patch the Daylight values in place.
- Restyle `public/inspector.css` and `public/preview/kiln-preview.css` to the same tokens.
- `public/index.html`: rewrap the empty state in the hero field, add the stat row elements (`#emptyPairs`, `#emptyIndex`), keep every existing ID and heading.
- `public/app.js`: one addition — write `state.model.pairs` and the semantic-index state into the two new empty-state nodes in the same place `#enginePairs` is written (around line 1780). No other JS change.
- Replace `public/fonts/archivo-latin-var.woff2` with `manrope-latin-var.woff2` and its OFL text; update the `@font-face` block.
- New `public/favicon.svg`: `--blue` field, near-black kiln door.
- Preserve all IDs, `data-*` hooks, sandbox attributes, and generated classes.
- Generated page/app CSS stays independent.

## Verification

- `npm run typecheck`.
- `npm test` (currently 157/157).
- Browser pass at 1440×1000, 1024×768, and 390×844: hero field, tiles, transcript, composer focus, training, memories, account popover, generated preview; no horizontal overflow; no console errors.
- Contrast spot-check on the blue field, pastel headers, `--muted` metadata, and danger actions.
- `npm run brain -- lint-links`.

## Risks

- **Blue field readability.** Near-black on `#26a0f8` is 7:1 but visually loud. Mitigation: the field appears only in the empty state; once a chat starts, the screen is white.
- **Pastel overuse.** Three panel colours could read toy-like. Mitigation: colour is confined to sheet headers and preview chrome, never to the transcript.
- **Manrope substitution.** Zona Pro is commercial and cannot be self-hosted; Manrope is the closest open geometric grotesque with a comparable x-height and closed apertures. If it reads too soft at display size, the fallback is Archivo at the `wdth` axis expanded, which is already licensed in the repo.
- **Feature parity.** All changes are CSS plus one three-line JS write into existing state, so behavior stays stable.
