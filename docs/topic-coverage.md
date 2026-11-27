# Topic coverage: chat and web/app development

Generated from grow-daily.json, grow-openrouter.json, grow-workers-ai.json against model/topics-web.json, model/topics-app.json, model/topics-chat.json.

## Bank coverage

| Domain | Topics | Contexts | Instances | Covered | Uncovered | Pairs recorded | Mean yield |
|---|---:|---:|---:|---:|---:|---:|---:|
| web | 460 | 32 | 14720 | 267 (1.8%) | 14453 | 4304 | 16.12 |
| app | 140 | 32 | 4480 | 22 (0.5%) | 4458 | 445 | 20.23 |
| chat | 450 | 24 | 10800 | 46 (0.4%) | 10754 | 1090 | 23.70 |
| **All** | 1050 | | 30000 | 335 (1.1%) | 29665 | 5839 | 17.43 |

Corpus now: **9086 / 20000**; gap 10914.
Instances needed to close the gap at the current yield: 627 (29665 available).

## Corpus domain mix

| Domain | Pairs | Share |
|---|---:|---:|
| Web | 5121 | 56.4% |
| App | 779 | 8.6% |
| **Web/app** | **5900** | **64.9%** |
| Chat | 3186 | 35.1% |

5167 pairs carry an explicit domain; 3919 earlier pairs are classified with the build-vocabulary heuristic.
<!-- corpus-domains: {"total":9086,"counts":{"web":5121,"app":779,"chat":3186,"build":5900},"shares":{"build":0.6494,"chat":0.3506,"web":0.5636,"app":0.0857}} -->

## Why the state total is not the corpus total

Grower state records only pairs a provider source accepted. Authored lesson files enter through `grow-corpus --from`, which deliberately writes no topic state, so those pairs exist in the corpus and appear in no `.kiln/grow-*.json`. The remainder is seed, curriculum and editor pairs, plus provider pairs accepted before this state tracking began. Some authored pairs also predate the current growth runs, so the authored total is larger than the authored share of recent growth.

| Reconciliation | Pairs |
|---|---|
| Recorded by a grower source | 5839 |
| Authored lesson pairs in the corpus | 2205 |
| Seed, curriculum, editor and pre-tracking pairs (remainder) | 1042 |
| **Corpus total** | **9086** |

## By coverage bucket

| Bucket | Topics | Instances covered | Instances left |
|---|---:|---:|---:|
| fully covered | 0 | 0 | 0 |
| three-quarters or more | 0 | 0 | 0 |
| one-quarter to three-quarters | 0 | 0 | 0 |
| under one-quarter | 274 | 335 | 8081 |
| untouched | 776 | 0 | 21584 |

## Per topic

| Domain | Topic | Covered | Left | Pairs recorded |
|---|---|---:|---:|---:|
| web | accessible link text | 4/32 | 28 | 93 |
| web | file uploads with progress | 3/32 | 29 | 48 |
| web | font display swap tradeoffs | 3/32 | 29 | 35 |
| web | landmark regions for screen readers | 3/32 | 29 | 49 |
| web | license checks for frontend libraries | 3/32 | 29 | 40 |
| web | responsive images with srcset and sizes | 3/32 | 29 | 52 |
| web | semantic HTML for page structure | 3/32 | 29 | 51 |
| web | skip links for long pages | 3/32 | 29 | 58 |
| web | autocomplete attributes for address forms | 2/32 | 30 | 23 |
| web | breadcrumbs for deep pages | 2/32 | 30 | 43 |
| web | clamp for fluid typography | 2/32 | 30 | 23 |
| web | client-side routing and the back button | 2/32 | 30 | 39 |
| web | CSS custom properties for theming | 2/32 | 30 | 37 |
| web | CSS nesting and its pitfalls | 2/32 | 30 | 44 |
| web | dark mode with prefers-color-scheme | 2/32 | 30 | 28 |
| web | debugging layout with browser devtools | 2/32 | 30 | 40 |
| web | error summaries for long forms | 2/32 | 30 | 49 |
| web | escaping user content in the DOM | 2/32 | 30 | 27 |
| web | event delegation for dynamic lists | 2/32 | 30 | 36 |
| web | flexbox for component layout | 2/32 | 30 | 35 |
| web | form validation messages that help | 2/32 | 30 | 37 |
| web | heading order inside a component | 2/32 | 30 | 23 |
| web | image alt text for decorative images | 2/32 | 30 | 39 |
| web | image captions and figures | 2/32 | 30 | 20 |
| web | image CDN transformations | 2/32 | 30 | 44 |
| web | input types for phone and email | 2/32 | 30 | 30 |
| web | logging user actions without private data | 2/32 | 30 | 25 |
| web | measuring performance with the browser | 2/32 | 30 | 41 |
| web | moving inline styles to stylesheets | 2/32 | 30 | 38 |
| web | Next.js routing and layouts | 2/32 | 30 | 27 |
| web | offline warnings in a web app | 2/32 | 30 | 28 |
| web | open redirects in login flows | 2/32 | 30 | 51 |
| web | polyfills for older browsers | 2/32 | 30 | 21 |
| web | preventing cross-site scripting in templates | 2/32 | 30 | 24 |
| web | product filters that stay shareable | 2/32 | 30 | 41 |
| web | resizing images before upload | 2/32 | 30 | 23 |
| web | retrying failed requests safely | 2/32 | 30 | 38 |
| web | right-to-left layout support | 2/32 | 30 | 31 |
| web | saving form drafts locally | 2/32 | 30 | 38 |
| web | screen reader announcements for updates | 2/32 | 30 | 40 |
| web | scroll snapping for carousels | 2/32 | 30 | 28 |
| web | server-sent events for live updates | 2/32 | 30 | 28 |
| web | server-side analytics events | 2/32 | 30 | 32 |
| web | the :has selector in practice | 2/32 | 30 | 23 |
| web | time zones in web forms | 2/32 | 30 | 28 |
| web | TypeScript types for API responses | 2/32 | 30 | 35 |
| web | when to use section versus div | 2/32 | 30 | 39 |
| web | writing a README for a frontend repo | 2/32 | 30 | 32 |
| web | AbortController for cancelled requests | 1/32 | 31 | 12 |
| web | above-the-fold content decisions | 1/32 | 31 | 15 |
| web | accessibility testing with a keyboard | 1/32 | 31 | 16 |
| web | accessible custom selects | 1/32 | 31 | 15 |
| web | account settings page layout | 1/32 | 31 | 12 |
| web | address autocomplete on checkout | 1/32 | 31 | 12 |
| web | anchor links with sticky headers | 1/32 | 31 | 26 |
| web | article metadata for sharing | 1/32 | 31 | 12 |
| web | asserting pixel accuracy sensibly | 1/32 | 31 | 16 |
| web | attribution across pages | 1/32 | 31 | 20 |
| web | audio and video embeds with captions | 1/32 | 31 | 20 |
| web | audio players with keyboard control | 1/32 | 31 | 21 |
| web | auditing npm packages | 1/32 | 31 | 12 |
| web | breadcrumb structured data | 1/32 | 31 | 20 |
| web | bug reports with browser context | 1/32 | 31 | 12 |
| web | building a responsive navigation drawer | 1/32 | 31 | 16 |
| web | button versus link semantics | 1/32 | 31 | 12 |
| web | cache busting after a deploy | 1/32 | 31 | 12 |
| web | call to action placement | 1/32 | 31 | 17 |
| web | canonical URLs for duplicate pages | 1/32 | 31 | 12 |
| web | code review checklist for CSS | 1/32 | 31 | 27 |
| web | command palettes for navigation | 1/32 | 31 | 22 |
| web | commit messages that explain why | 1/32 | 31 | 26 |
| web | converting design mockups to responsive pages | 1/32 | 31 | 20 |
| web | cookies versus local storage for auth | 1/32 | 31 | 23 |
| web | CORS headers explained | 1/32 | 31 | 21 |
| web | critical CSS for first render | 1/32 | 31 | 12 |
| web | cross-origin iframe communication | 1/32 | 31 | 20 |
| web | cross-origin requests and preflight | 1/32 | 31 | 12 |
| web | CSS Grid for page layout | 1/32 | 31 | 16 |
| web | cumulative layout shift causes | 1/32 | 31 | 12 |
| web | currency formatting with Intl | 1/32 | 31 | 12 |
| web | dashboard layout for many metrics | 1/32 | 31 | 16 |
| web | dashboards for web performance | 1/32 | 31 | 21 |
| web | date pickers and keyboard input | 1/32 | 31 | 20 |
| web | debounce and throttle for input handlers | 1/32 | 31 | 12 |
| web | deploying a static site to a CDN | 1/32 | 31 | 12 |
| web | detecting a new version of the app | 1/32 | 31 | 25 |
| web | DNS and domain setup | 1/32 | 31 | 27 |
| web | downloading generated files | 1/32 | 31 | 12 |
| web | dropdown menus with keyboard support | 1/32 | 31 | 12 |
| web | email HTML that renders everywhere | 1/32 | 31 | 12 |
| web | emoji rendering across platforms | 1/32 | 31 | 21 |
| web | feature detection over user agent sniffing | 1/32 | 31 | 22 |
| web | feature flags for a web release | 1/32 | 31 | 12 |
| web | feature toggles for unfinished pages | 1/32 | 31 | 16 |
| web | fetch error handling for non-200 responses | 1/32 | 31 | 12 |
| web | file previews in the browser | 1/32 | 31 | 12 |
| web | filter and sort interfaces | 1/32 | 31 | 16 |
| web | filtering with URL parameters | 1/32 | 31 | 11 |
| web | focus management after navigation | 1/32 | 31 | 16 |
| web | focus-visible styling | 1/32 | 31 | 12 |
| web | font loading without invisible text | 1/32 | 31 | 7 |
| web | fonts for non-Latin scripts | 1/32 | 31 | 15 |
| web | footer content that helps | 1/32 | 31 | 12 |
| web | GraphQL versus REST for a small app | 1/32 | 31 | 12 |
| web | grid template areas for a dashboard | 1/32 | 31 | 12 |
| web | handling expired sessions gracefully | 1/32 | 31 | 12 |
| web | HttpOnly cookies for sessions | 1/32 | 31 | 12 |
| web | image placeholders with blurhash | 1/32 | 31 | 27 |
| web | inline validation timing | 1/32 | 31 | 26 |
| web | instrumenting a checkout funnel | 1/32 | 31 | 25 |
| web | invalidating client caches after mutations | 1/32 | 31 | 18 |
| web | JavaScript modules and import paths | 1/32 | 31 | 11 |
| web | line length for readable paragraphs | 1/32 | 31 | 24 |
| web | lists versus divs for navigation | 1/32 | 31 | 16 |
| web | loading skeletons versus spinners | 1/32 | 31 | 16 |
| web | local storage versus IndexedDB | 1/32 | 31 | 12 |
| web | locking dependency versions | 1/32 | 31 | 28 |
| web | matching spacing to a design system | 1/32 | 31 | 12 |
| web | measuring conversion events | 1/32 | 31 | 23 |
| web | migrating CSS frameworks | 1/32 | 31 | 12 |
| web | migrating local storage schemas | 1/32 | 31 | 16 |
| web | migrating to modern JavaScript modules | 1/32 | 31 | 12 |
| web | modern image formats and fallbacks | 1/32 | 31 | 27 |
| web | monitoring frontend errors | 1/32 | 31 | 24 |
| web | multi-step form state | 1/32 | 31 | 11 |
| web | multi-tenant frontend routing | 1/32 | 31 | 16 |
| web | navigation for a one-page site | 1/32 | 31 | 11 |
| web | Next.js data fetching in server components | 1/32 | 31 | 12 |
| web | OAuth redirect flow in a web app | 1/32 | 31 | 12 |
| web | onboarding checklist UX | 1/32 | 31 | 12 |
| web | onboarding tooltips and dismissal | 1/32 | 31 | 16 |
| web | optimistic search suggestions | 1/32 | 31 | 19 |
| web | optimistic updates and rollback | 1/32 | 31 | 12 |
| web | page transitions without a framework | 1/32 | 31 | 21 |
| web | pagination cache behavior | 1/32 | 31 | 10 |
| web | parallax without jank | 1/32 | 31 | 16 |
| web | permission-based UI rendering | 1/32 | 31 | 16 |
| web | preconnect to third-party origins | 1/32 | 31 | 11 |
| web | preventing double form submission | 1/32 | 31 | 18 |
| web | preventing image hotlinking | 1/32 | 31 | 4 |
| web | preview deployments per branch | 1/32 | 31 | 16 |
| web | print stylesheets for invoices | 1/32 | 31 | 16 |
| web | priority hints for hero images | 1/32 | 31 | 23 |
| web | progressive enhancement for older browsers | 1/32 | 31 | 22 |
| web | prompting a reload after an update | 1/32 | 31 | 16 |
| web | protecting a staging site from indexing | 1/32 | 31 | 11 |
| web | pull to refresh interference | 1/32 | 31 | 12 |
| web | PWA install prompts | 1/32 | 31 | 12 |
| web | React error boundaries | 1/32 | 31 | 16 |
| web | React forms with controlled inputs | 1/32 | 31 | 7 |
| web | React keys and list rendering | 1/32 | 31 | 23 |
| web | React server components and client components | 1/32 | 31 | 11 |
| web | reading a browser console stack trace | 1/32 | 31 | 23 |
| web | redirects and SEO impact | 1/32 | 31 | 12 |
| web | reducing layout shift from web fonts | 1/32 | 31 | 11 |
| web | reducing test flakiness from animations | 1/32 | 31 | 12 |
| web | removing tracking scripts safely | 1/32 | 31 | 26 |
| web | resizing panels in a layout | 1/32 | 31 | 12 |
| web | responsive art direction | 1/32 | 31 | 12 |
| web | responsive video players | 1/32 | 31 | 16 |
| web | REST resource naming | 1/32 | 31 | 12 |
| web | retrying lazy imports | 1/32 | 31 | 16 |
| web | rich text editor content handling | 1/32 | 31 | 16 |
| web | robots.txt rules | 1/32 | 31 | 23 |
| web | route guards for signed-out users | 1/32 | 31 | 12 |
| web | safe area insets on phones | 1/32 | 31 | 16 |
| web | sanitizing rich text input | 1/32 | 31 | 12 |
| web | saving user layout preferences | 1/32 | 31 | 12 |
| web | scoping styles in components | 1/32 | 31 | 12 |
| web | security headers for a static site | 1/32 | 31 | 11 |
| web | SEO title and description writing | 1/32 | 31 | 12 |
| web | service workers for offline pages | 1/32 | 31 | 12 |
| web | setting up a staging environment | 1/32 | 31 | 16 |
| web | setting up linting and formatting | 1/32 | 31 | 12 |
| web | shared state between routes | 1/32 | 31 | 16 |
| web | sidenotes on wide screens | 1/32 | 31 | 16 |
| web | skeleton screens that match layout | 1/32 | 31 | 32 |
| web | sorting large client datasets | 1/32 | 31 | 12 |
| web | spacing scale for consistent layouts | 1/32 | 31 | 16 |
| web | static generation versus server rendering | 1/32 | 31 | 12 |
| web | sticky headers that do not cover content | 1/32 | 31 | 11 |
| web | storing session tokens in the browser | 1/32 | 31 | 11 |
| web | streaming responses to the browser | 1/32 | 31 | 22 |
| web | structuring a component library | 1/32 | 31 | 12 |
| web | suspense boundaries in practice | 1/32 | 31 | 24 |
| web | Svelte reactivity basics | 1/32 | 31 | 16 |
| web | SVG animation performance | 1/32 | 31 | 16 |
| web | system font stacks for fast pages | 1/32 | 31 | 12 |
| web | tab interfaces and aria roles | 1/32 | 31 | 12 |
| web | test data builders for components | 1/32 | 31 | 12 |
| web | testing on real phones | 1/32 | 31 | 16 |
| web | theme switching without flashing | 1/32 | 31 | 11 |
| web | throttling CPU for performance tests | 1/32 | 31 | 16 |
| web | timeouts for slow network requests | 1/32 | 31 | 11 |
| web | TLS certificates for a new site | 1/32 | 31 | 23 |
| web | toast timing and dismissal | 1/32 | 31 | 16 |
| web | touch targets on small screens | 1/32 | 31 | 12 |
| web | trusted types for DOM sinks | 1/32 | 31 | 34 |
| web | two-factor setup screens | 1/32 | 31 | 13 |
| web | undo instead of confirmation | 1/32 | 31 | 22 |
| web | variable fonts and fallbacks | 1/32 | 31 | 17 |
| web | view transitions in navigation | 1/32 | 31 | 12 |
| web | visible labels instead of placeholders | 1/32 | 31 | 12 |
| web | Vite versus webpack for a new project | 1/32 | 31 | 12 |
| web | Vue component props and emits | 1/32 | 31 | 23 |
| web | Vue reactive refs and computed values | 1/32 | 31 | 12 |
| web | web accessibility audits before launch | 1/32 | 31 | 16 |
| web | WebGL versus canvas for effects | 1/32 | 31 | 12 |
| web | WebSocket reconnect strategy | 1/32 | 31 | 13 |
| web | XML sitemaps for a small site | 1/32 | 31 | 12 |
| web | 404 pages that recover the user | 0/32 | 32 | 0 |
| web | A/B testing without flicker | 0/32 | 32 | 0 |
| web | accordion accessibility | 0/32 | 32 | 0 |
| web | alerting on frontend error spikes | 0/32 | 32 | 0 |
| web | AMP after its decline | 0/32 | 32 | 0 |
| web | analytics events that answer questions | 0/32 | 32 | 0 |
| web | animating layout properties safely | 0/32 | 32 | 0 |
| web | API pagination with cursors | 0/32 | 32 | 0 |
| web | aspect ratio boxes for media | 0/32 | 32 | 0 |
| web | auditing third-party scripts | 0/32 | 32 | 0 |
| web | avoiding any in application code | 0/32 | 32 | 0 |
| web | avoiding layout thrash in scripts | 0/32 | 32 | 0 |
| web | avoiding unnecessary re-renders | 0/32 | 32 | 0 |
| web | avoiding unused CSS in production | 0/32 | 32 | 0 |
| web | background sync for failed saves | 0/32 | 32 | 0 |
| web | background uploads with retry | 0/32 | 32 | 0 |
| web | browser storage quota limits | 0/32 | 32 | 0 |
| web | browser support policy | 0/32 | 32 | 0 |
| web | building a component from a design file | 0/32 | 32 | 0 |
| web | building a sitemap from routes | 0/32 | 32 | 0 |
| web | bundle size and tree shaking | 0/32 | 32 | 0 |
| web | caching API responses in the browser | 0/32 | 32 | 0 |
| web | caching server data on the client | 0/32 | 32 | 0 |
| web | caching static assets with hashed names | 0/32 | 32 | 0 |
| web | canvas particle effects and battery use | 0/32 | 32 | 0 |
| web | canvas rendering for simple charts | 0/32 | 32 | 0 |
| web | carousel accessibility | 0/32 | 32 | 0 |
| web | cart persistence across sessions | 0/32 | 32 | 0 |
| web | CDN caching rules for HTML | 0/32 | 32 | 0 |
| web | character counters in text areas | 0/32 | 32 | 0 |
| web | chart tooltips on touch devices | 0/32 | 32 | 0 |
| web | charts that remain accessible | 0/32 | 32 | 0 |
| web | checkout flow step design | 0/32 | 32 | 0 |
| web | choosing a framework for a marketing site | 0/32 | 32 | 0 |
| web | chunked uploads for large files | 0/32 | 32 | 0 |
| web | clearing corrupt local state | 0/32 | 32 | 0 |
| web | clickjacking protection headers | 0/32 | 32 | 0 |
| web | client-side validation without blocking | 0/32 | 32 | 0 |
| web | clipboard copy with feedback | 0/32 | 32 | 0 |
| web | color alone to convey meaning | 0/32 | 32 | 0 |
| web | color contrast in a brand palette | 0/32 | 32 | 0 |
| web | compression for text responses | 0/32 | 32 | 0 |
| web | confirm dialogs for destructive actions | 0/32 | 32 | 0 |
| web | connection quality detection | 0/32 | 32 | 0 |
| web | consent banners and tracking scripts | 0/32 | 32 | 0 |
| web | consent-aware analytics | 0/32 | 32 | 0 |
| web | container queries for responsive components | 0/32 | 32 | 0 |
| web | content previews before upload | 0/32 | 32 | 0 |
| web | Content Security Policy basics | 0/32 | 32 | 0 |
| web | contract changes between frontend and backend | 0/32 | 32 | 0 |
| web | converting a page to a component | 0/32 | 32 | 0 |
| web | cookie-free analytics options | 0/32 | 32 | 0 |
| web | Core Web Vitals and what they measure | 0/32 | 32 | 0 |
| web | CSRF tokens for form posts | 0/32 | 32 | 0 |
| web | CSS animation versus JavaScript animation | 0/32 | 32 | 0 |
| web | CSS architecture for a large site | 0/32 | 32 | 0 |
| web | dark mode image assets | 0/32 | 32 | 0 |
| web | data tables on small screens | 0/32 | 32 | 0 |
| web | debounced search input | 0/32 | 32 | 0 |
| web | debugging a slow first load | 0/32 | 32 | 0 |
| web | debugging memory growth in a long session | 0/32 | 32 | 0 |
| web | debugging network waterfalls | 0/32 | 32 | 0 |
| web | deep links into a single-page app | 0/32 | 32 | 0 |
| web | deprecating an old URL structure | 0/32 | 32 | 0 |
| web | deprecating Internet Explorer support | 0/32 | 32 | 0 |
| web | design tokens in a web project | 0/32 | 32 | 0 |
| web | device emulation limits | 0/32 | 32 | 0 |
| web | diagnosing a memory leak in a SPA | 0/32 | 32 | 0 |
| web | disabled controls and focus | 0/32 | 32 | 0 |
| web | dns-prefetch usefulness | 0/32 | 32 | 0 |
| web | documenting a component API | 0/32 | 32 | 0 |
| web | domain migration without losing traffic | 0/32 | 32 | 0 |
| web | drag and drop file uploads | 0/32 | 32 | 0 |
| web | drag handles for reordering | 0/32 | 32 | 0 |
| web | embedding a map without blocking load | 0/32 | 32 | 0 |
| web | embedding a video without slowing the page | 0/32 | 32 | 0 |
| web | empty search result recovery | 0/32 | 32 | 0 |
| web | empty states that guide the next step | 0/32 | 32 | 0 |
| web | end-to-end tests for a signup flow | 0/32 | 32 | 0 |
| web | environment variables in a frontend build | 0/32 | 32 | 0 |
| web | error boundaries around third-party widgets | 0/32 | 32 | 0 |
| web | error messages from a failed deployment | 0/32 | 32 | 0 |
| web | error pages for failed API calls | 0/32 | 32 | 0 |
| web | error recovery after a failed chunk | 0/32 | 32 | 0 |
| web | ETag and conditional requests | 0/32 | 32 | 0 |
| web | export to CSV from the browser | 0/32 | 32 | 0 |
| web | FAQ structured data | 0/32 | 32 | 0 |
| web | favicons and app icons | 0/32 | 32 | 0 |
| web | finding duplicate network requests | 0/32 | 32 | 0 |
| web | fixed footers that hide content | 0/32 | 32 | 0 |
| web | footnotes that link both ways | 0/32 | 32 | 0 |
| web | generating social preview images | 0/32 | 32 | 0 |
| web | generic types for a fetch wrapper | 0/32 | 32 | 0 |
| web | Git branches for a small team | 0/32 | 32 | 0 |
| web | graceful degradation of animations | 0/32 | 32 | 0 |
| web | handling a stale deployment tab | 0/32 | 32 | 0 |
| web | handling browser back with modals | 0/32 | 32 | 0 |
| web | handling stale service worker caches | 0/32 | 32 | 0 |
| web | hero section performance | 0/32 | 32 | 0 |
| web | hierarchy on a pricing page | 0/32 | 32 | 0 |
| web | high contrast mode support | 0/32 | 32 | 0 |
| web | hover states on touch devices | 0/32 | 32 | 0 |
| web | HTTP cache headers explained | 0/32 | 32 | 0 |
| web | HTTP/2 versus HTTP/3 | 0/32 | 32 | 0 |
| web | HTTPS redirects and HSTS | 0/32 | 32 | 0 |
| web | hydration mismatches in SSR | 0/32 | 32 | 0 |
| web | icon fonts versus SVG sprites | 0/32 | 32 | 0 |
| web | icon systems and inline SVG | 0/32 | 32 | 0 |
| web | idempotent request design | 0/32 | 32 | 0 |
| web | iframe sandbox attributes | 0/32 | 32 | 0 |
| web | image cropping in the browser | 0/32 | 32 | 0 |
| web | incremental static regeneration | 0/32 | 32 | 0 |
| web | infinite scroll accessibility | 0/32 | 32 | 0 |
| web | input font size on iOS | 0/32 | 32 | 0 |
| web | inspecting accessibility trees | 0/32 | 32 | 0 |
| web | interaction to next paint | 0/32 | 32 | 0 |
| web | internationalization of dates | 0/32 | 32 | 0 |
| web | inviting teammates in a web app | 0/32 | 32 | 0 |
| web | keyboard avoidance on mobile forms | 0/32 | 32 | 0 |
| web | keyboard navigation for menus | 0/32 | 32 | 0 |
| web | keyboard shortcuts in a web app | 0/32 | 32 | 0 |
| web | landmark duplication in components | 0/32 | 32 | 0 |
| web | large list virtualization | 0/32 | 32 | 0 |
| web | large tables with sticky headers | 0/32 | 32 | 0 |
| web | largest contentful paint optimization | 0/32 | 32 | 0 |
| web | launch checklist for a web app | 0/32 | 32 | 0 |
| web | lazy loading below the fold | 0/32 | 32 | 0 |
| web | lazy loading images without layout shift | 0/32 | 32 | 0 |
| web | live captions and transcripts | 0/32 | 32 | 0 |
| web | live regions for form errors | 0/32 | 32 | 0 |
| web | logical properties for international layouts | 0/32 | 32 | 0 |
| web | logout and session cleanup | 0/32 | 32 | 0 |
| web | markdown rendering and sanitizing | 0/32 | 32 | 0 |
| web | measuring real user performance | 0/32 | 32 | 0 |
| web | mixed content blocking | 0/32 | 32 | 0 |
| web | mobile viewport meta tag | 0/32 | 32 | 0 |
| web | mobile-first media queries | 0/32 | 32 | 0 |
| web | mock servers for frontend development | 0/32 | 32 | 0 |
| web | modal dialogs and focus trapping | 0/32 | 32 | 0 |
| web | module versus nomodule builds | 0/32 | 32 | 0 |
| web | multi-column article layout | 0/32 | 32 | 0 |
| web | naming classes that survive refactors | 0/32 | 32 | 0 |
| web | native dialog element behavior | 0/32 | 32 | 0 |
| web | notification centers in an app | 0/32 | 32 | 0 |
| web | number formatting for prices | 0/32 | 32 | 0 |
| web | offline-first form handling | 0/32 | 32 | 0 |
| web | offloading parsing to a worker | 0/32 | 32 | 0 |
| web | Open Graph previews | 0/32 | 32 | 0 |
| web | order confirmation page content | 0/32 | 32 | 0 |
| web | pagination state in the URL | 0/32 | 32 | 0 |
| web | pagination versus infinite scroll | 0/32 | 32 | 0 |
| web | password reset flow design | 0/32 | 32 | 0 |
| web | password strength guidance | 0/32 | 32 | 0 |
| web | payment form error handling | 0/32 | 32 | 0 |
| web | placeholder dimensions for CLS | 0/32 | 32 | 0 |
| web | post-launch monitoring for a website | 0/32 | 32 | 0 |
| web | pre-commit checks for a web repo | 0/32 | 32 | 0 |
| web | prefetching the next page | 0/32 | 32 | 0 |
| web | preloading a route on hover | 0/32 | 32 | 0 |
| web | preloading key resources | 0/32 | 32 | 0 |
| web | preventing horizontal overflow on mobile | 0/32 | 32 | 0 |
| web | preventing zoom on input focus | 0/32 | 32 | 0 |
| web | printing a web receipt | 0/32 | 32 | 0 |
| web | privacy policy basics for a website | 0/32 | 32 | 0 |
| web | product image galleries | 0/32 | 32 | 0 |
| web | push notification permissions | 0/32 | 32 | 0 |
| web | rate limiting client requests | 0/32 | 32 | 0 |
| web | React context for small shared state | 0/32 | 32 | 0 |
| web | React effects and cleanup | 0/32 | 32 | 0 |
| web | React state versus derived state | 0/32 | 32 | 0 |
| web | redirect after login | 0/32 | 32 | 0 |
| web | reduced motion preferences | 0/32 | 32 | 0 |
| web | reducing autoplay video cost | 0/32 | 32 | 0 |
| web | reducing font variants in use | 0/32 | 32 | 0 |
| web | refactoring a legacy jQuery page | 0/32 | 32 | 0 |
| web | reflow at narrow widths | 0/32 | 32 | 0 |
| web | removing an unused dependency | 0/32 | 32 | 0 |
| web | renewing tokens without losing form data | 0/32 | 32 | 0 |
| web | reproducing a bug only on mobile | 0/32 | 32 | 0 |
| web | reproducing a user viewport size | 0/32 | 32 | 0 |
| web | requestAnimationFrame for smooth animation | 0/32 | 32 | 0 |
| web | required field indicators | 0/32 | 32 | 0 |
| web | resolving merge conflicts in a lockfile | 0/32 | 32 | 0 |
| web | respecting reduced motion in transitions | 0/32 | 32 | 0 |
| web | responsive dashboard cards | 0/32 | 32 | 0 |
| web | restoring scroll position | 0/32 | 32 | 0 |
| web | reusing a layout across routes | 0/32 | 32 | 0 |
| web | reviewing a frontend pull request | 0/32 | 32 | 0 |
| web | rollbacks after a bad deploy | 0/32 | 32 | 0 |
| web | route-level code splitting | 0/32 | 32 | 0 |
| web | SameSite cookie settings | 0/32 | 32 | 0 |
| web | scroll-driven animations | 0/32 | 32 | 0 |
| web | search indexing in the browser | 0/32 | 32 | 0 |
| web | search results page design | 0/32 | 32 | 0 |
| web | security review of a frontend dependency | 0/32 | 32 | 0 |
| web | seeding a demo account | 0/32 | 32 | 0 |
| web | seeding local development data | 0/32 | 32 | 0 |
| web | session expiry and refresh | 0/32 | 32 | 0 |
| web | session replay privacy | 0/32 | 32 | 0 |
| web | share links and deep linking | 0/32 | 32 | 0 |
| web | shared state between tabs | 0/32 | 32 | 0 |
| web | sharing via the Web Share API | 0/32 | 32 | 0 |
| web | smooth scrolling accessibility | 0/32 | 32 | 0 |
| web | snapshot tests that stay useful | 0/32 | 32 | 0 |
| web | social proof without clutter | 0/32 | 32 | 0 |
| web | sortable table markup | 0/32 | 32 | 0 |
| web | source maps in production | 0/32 | 32 | 0 |
| web | split views on desktop | 0/32 | 32 | 0 |
| web | splitting CSS by route | 0/32 | 32 | 0 |
| web | stacking contexts and z-index bugs | 0/32 | 32 | 0 |
| web | sticky hover bugs | 0/32 | 32 | 0 |
| web | sticky table columns | 0/32 | 32 | 0 |
| web | structured content with JSON-LD | 0/32 | 32 | 0 |
| web | structured data for products | 0/32 | 32 | 0 |
| web | subresource integrity for scripts | 0/32 | 32 | 0 |
| web | subscription cancellation screens | 0/32 | 32 | 0 |
| web | subsetting fonts for speed | 0/32 | 32 | 0 |
| web | subtitle tracks for video | 0/32 | 32 | 0 |
| web | switching between local and production APIs | 0/32 | 32 | 0 |
| web | table of contents that tracks scroll | 0/32 | 32 | 0 |
| web | tables with proper headers | 0/32 | 32 | 0 |
| web | tag manager governance | 0/32 | 32 | 0 |
| web | testimonials that build trust | 0/32 | 32 | 0 |
| web | testing a site on slow networks | 0/32 | 32 | 0 |
| web | testing with mocked network failures | 0/32 | 32 | 0 |
| web | text spacing overrides | 0/32 | 32 | 0 |
| web | third-party script loading strategies | 0/32 | 32 | 0 |
| web | toast notifications that are announced | 0/32 | 32 | 0 |
| web | tooltips that work with touch | 0/32 | 32 | 0 |
| web | transactional email templates | 0/32 | 32 | 0 |
| web | translating dynamic content | 0/32 | 32 | 0 |
| web | transpiling for modern targets | 0/32 | 32 | 0 |
| web | type scale for headings and body | 0/32 | 32 | 0 |
| web | TypeScript narrowing and unions | 0/32 | 32 | 0 |
| web | unit testing components with a DOM | 0/32 | 32 | 0 |
| web | upgrading a major framework version | 0/32 | 32 | 0 |
| web | URL state for filters and tabs | 0/32 | 32 | 0 |
| web | user feedback widgets | 0/32 | 32 | 0 |
| web | user-generated content moderation UI | 0/32 | 32 | 0 |
| web | using picture element correctly | 0/32 | 32 | 0 |
| web | validation errors linked to fields | 0/32 | 32 | 0 |
| web | versioned API clients | 0/32 | 32 | 0 |
| web | vertical rhythm in long articles | 0/32 | 32 | 0 |
| web | virtual scrolling pitfalls | 0/32 | 32 | 0 |
| web | visual regression testing | 0/32 | 32 | 0 |
| web | web app manifests for installability | 0/32 | 32 | 0 |
| web | web manifest icons | 0/32 | 32 | 0 |
| web | web workers for heavy computation | 0/32 | 32 | 0 |
| web | webhooks with signature verification | 0/32 | 32 | 0 |
| web | zoom to two hundred percent | 0/32 | 32 | 0 |
| app | adding pagination to an API | 2/32 | 30 | 42 |
| app | making an app installable | 2/32 | 30 | 39 |
| app | adding a CSV export | 1/32 | 31 | 20 |
| app | adding an API key screen | 1/32 | 31 | 20 |
| app | adding charts to a dashboard | 1/32 | 31 | 22 |
| app | choosing between sessions and tokens | 1/32 | 31 | 21 |
| app | designing a command palette | 1/32 | 31 | 15 |
| app | designing a file upload flow | 1/32 | 31 | 21 |
| app | designing a responsive app shell | 1/32 | 31 | 28 |
| app | designing an empty state for a new account | 1/32 | 31 | 18 |
| app | designing bulk actions | 1/32 | 31 | 20 |
| app | designing notifications | 1/32 | 31 | 28 |
| app | handling failed payments | 1/32 | 31 | 19 |
| app | handling large data tables | 1/32 | 31 | 10 |
| app | handling plan downgrades | 1/32 | 31 | 24 |
| app | importing data from a CSV | 1/32 | 31 | 18 |
| app | inviting teammates to a workspace | 1/32 | 31 | 22 |
| app | recording an audit log | 1/32 | 31 | 20 |
| app | retrying failed background jobs | 1/32 | 31 | 22 |
| app | scheduling recurring jobs | 1/32 | 31 | 16 |
| app | adding a circuit breaker for a flaky dependency | 0/32 | 32 | 0 |
| app | adding a global search box | 0/32 | 32 | 0 |
| app | adding a print view | 0/32 | 32 | 0 |
| app | adding background jobs | 0/32 | 32 | 0 |
| app | adding comments to a record | 0/32 | 32 | 0 |
| app | adding filters to a list view | 0/32 | 32 | 0 |
| app | adding in-app notifications | 0/32 | 32 | 0 |
| app | adding keyboard shortcuts | 0/32 | 32 | 0 |
| app | adding mentions in comments | 0/32 | 32 | 0 |
| app | adding performance monitoring | 0/32 | 32 | 0 |
| app | adding push notifications to a web app | 0/32 | 32 | 0 |
| app | adding request timeouts | 0/32 | 32 | 0 |
| app | adding retry with backoff | 0/32 | 32 | 0 |
| app | adding saved views | 0/32 | 32 | 0 |
| app | adding two-factor authentication | 0/32 | 32 | 0 |
| app | adding undo for destructive actions | 0/32 | 32 | 0 |
| app | building a developer settings page | 0/32 | 32 | 0 |
| app | building a settings page | 0/32 | 32 | 0 |
| app | building offline support | 0/32 | 32 | 0 |
| app | caching static assets in an app | 0/32 | 32 | 0 |
| app | choosing a state management approach for a web app | 0/32 | 32 | 0 |
| app | creating public share links | 0/32 | 32 | 0 |
| app | designing a 404 screen | 0/32 | 32 | 0 |
| app | designing a confirmation dialog | 0/32 | 32 | 0 |
| app | designing a dark theme | 0/32 | 32 | 0 |
| app | designing a data model before building screens | 0/32 | 32 | 0 |
| app | designing a feature flag system | 0/32 | 32 | 0 |
| app | designing a maintenance screen | 0/32 | 32 | 0 |
| app | designing a mobile web layout | 0/32 | 32 | 0 |
| app | designing a password reset flow | 0/32 | 32 | 0 |
| app | designing a responsive dashboard | 0/32 | 32 | 0 |
| app | designing a sharing flow | 0/32 | 32 | 0 |
| app | designing an accessible data table | 0/32 | 32 | 0 |
| app | designing an accessible modal | 0/32 | 32 | 0 |
| app | designing an activity feed | 0/32 | 32 | 0 |
| app | designing an admin panel | 0/32 | 32 | 0 |
| app | designing an API for a mobile client | 0/32 | 32 | 0 |
| app | designing an invoice history screen | 0/32 | 32 | 0 |
| app | designing an onboarding flow | 0/32 | 32 | 0 |
| app | designing error states | 0/32 | 32 | 0 |
| app | designing multi-tenant data isolation | 0/32 | 32 | 0 |
| app | designing search for an app | 0/32 | 32 | 0 |
| app | designing subscription plans | 0/32 | 32 | 0 |
| app | documenting an app integration | 0/32 | 32 | 0 |
| app | enforcing usage quotas | 0/32 | 32 | 0 |
| app | exporting user data | 0/32 | 32 | 0 |
| app | formatting dates and currencies by locale | 0/32 | 32 | 0 |
| app | generating thumbnails for uploads | 0/32 | 32 | 0 |
| app | handling account deletion | 0/32 | 32 | 0 |
| app | handling an expired session | 0/32 | 32 | 0 |
| app | handling app updates in an open tab | 0/32 | 32 | 0 |
| app | handling authentication in a web app | 0/32 | 32 | 0 |
| app | handling browser back after a modal | 0/32 | 32 | 0 |
| app | handling database migrations in a live app | 0/32 | 32 | 0 |
| app | handling deep links into an app | 0/32 | 32 | 0 |
| app | handling duplicate records | 0/32 | 32 | 0 |
| app | handling email bounce and complaint events | 0/32 | 32 | 0 |
| app | handling focus after route changes | 0/32 | 32 | 0 |
| app | handling notification permissions | 0/32 | 32 | 0 |
| app | handling optimistic updates | 0/32 | 32 | 0 |
| app | handling plan upgrades | 0/32 | 32 | 0 |
| app | handling refunds in an app | 0/32 | 32 | 0 |
| app | handling right-to-left layouts | 0/32 | 32 | 0 |
| app | handling sign-out across tabs | 0/32 | 32 | 0 |
| app | handling slow API responses | 0/32 | 32 | 0 |
| app | handling soft deletes | 0/32 | 32 | 0 |
| app | handling webhooks from a payment provider | 0/32 | 32 | 0 |
| app | handling workspace switching | 0/32 | 32 | 0 |
| app | implementing a trial period | 0/32 | 32 | 0 |
| app | implementing email and password sign-up | 0/32 | 32 | 0 |
| app | implementing magic link sign-in | 0/32 | 32 | 0 |
| app | implementing OAuth sign-in | 0/32 | 32 | 0 |
| app | instrumenting error reporting | 0/32 | 32 | 0 |
| app | invalidating cached data after a mutation | 0/32 | 32 | 0 |
| app | letting users choose notification channels | 0/32 | 32 | 0 |
| app | logging out other devices | 0/32 | 32 | 0 |
| app | making a mutation idempotent | 0/32 | 32 | 0 |
| app | making charts accessible | 0/32 | 32 | 0 |
| app | managing user roles and permissions | 0/32 | 32 | 0 |
| app | measuring activation | 0/32 | 32 | 0 |
| app | measuring onboarding completion | 0/32 | 32 | 0 |
| app | measuring retention | 0/32 | 32 | 0 |
| app | metering usage for billing | 0/32 | 32 | 0 |
| app | monitoring job failures | 0/32 | 32 | 0 |
| app | organizing account settings versus workspace settings | 0/32 | 32 | 0 |
| app | planning database tables for an app | 0/32 | 32 | 0 |
| app | prefetching data for a likely next screen | 0/32 | 32 | 0 |
| app | preserving navigation state | 0/32 | 32 | 0 |
| app | processing webhooks out of order | 0/32 | 32 | 0 |
| app | queuing writes while offline | 0/32 | 32 | 0 |
| app | rate limiting an API endpoint | 0/32 | 32 | 0 |
| app | renewing a session without losing work | 0/32 | 32 | 0 |
| app | resolving sync conflicts | 0/32 | 32 | 0 |
| app | restoring a deleted record | 0/32 | 32 | 0 |
| app | revoking a share link | 0/32 | 32 | 0 |
| app | rolling back a failed mutation | 0/32 | 32 | 0 |
| app | rolling out a feature gradually | 0/32 | 32 | 0 |
| app | rotating an API key | 0/32 | 32 | 0 |
| app | running an A/B test in an app | 0/32 | 32 | 0 |
| app | saving filter state in the URL | 0/32 | 32 | 0 |
| app | scanning uploaded files | 0/32 | 32 | 0 |
| app | sending transactional email | 0/32 | 32 | 0 |
| app | separating server state from client state | 0/32 | 32 | 0 |
| app | serving private files safely | 0/32 | 32 | 0 |
| app | showing a change history | 0/32 | 32 | 0 |
| app | showing active sessions | 0/32 | 32 | 0 |
| app | showing connection status | 0/32 | 32 | 0 |
| app | showing skeleton loading states | 0/32 | 32 | 0 |
| app | storing files in object storage | 0/32 | 32 | 0 |
| app | structuring a web app for a small team | 0/32 | 32 | 0 |
| app | supporting international users | 0/32 | 32 | 0 |
| app | supporting reduced motion | 0/32 | 32 | 0 |
| app | supporting screen readers in a dynamic app | 0/32 | 32 | 0 |
| app | tracking a funnel | 0/32 | 32 | 0 |
| app | translating an app interface | 0/32 | 32 | 0 |
| app | validating file types and sizes | 0/32 | 32 | 0 |
| app | validating imported data | 0/32 | 32 | 0 |
| app | verifying webhook signatures | 0/32 | 32 | 0 |
| app | versioning an app API | 0/32 | 32 | 0 |
| app | virtualizing a long list | 0/32 | 32 | 0 |
| chat | brainstorming ways to make a boring task fun | 2/24 | 22 | 43 |
| chat | fixing a bland soup | 2/24 | 22 | 38 |
| chat | asking a coworker for a status update | 1/24 | 23 | 27 |
| chat | backing up a phone | 1/24 | 23 | 25 |
| chat | brainstorming gift ideas for a parent | 1/24 | 23 | 22 |
| chat | brainstorming ways to celebrate a small win | 1/24 | 23 | 32 |
| chat | brainstorming ways to host a potluck | 1/24 | 23 | 26 |
| chat | brainstorming ways to reduce waste | 1/24 | 23 | 24 |
| chat | choosing a phone | 1/24 | 23 | 32 |
| chat | disagreeing with a colleague respectfully | 1/24 | 23 | 12 |
| chat | ending an engagement well | 1/24 | 23 | 21 |
| chat | explaining a policy change | 1/24 | 23 | 23 |
| chat | explaining a statistic to a non-expert | 1/24 | 23 | 27 |
| chat | explaining how a bill becomes law | 1/24 | 23 | 24 |
| chat | explaining how a microwave works | 1/24 | 23 | 26 |
| chat | explaining how elections work | 1/24 | 23 | 25 |
| chat | explaining what an API is | 1/24 | 23 | 29 |
| chat | explaining what bandwidth means | 1/24 | 23 | 27 |
| chat | handling a difficult coworker | 1/24 | 23 | 27 |
| chat | hanging a picture | 1/24 | 23 | 23 |
| chat | keeping plants alive | 1/24 | 23 | 22 |
| chat | organizing a pantry | 1/24 | 23 | 17 |
| chat | planning a budget for a project | 1/24 | 23 | 24 |
| chat | planning a career change | 1/24 | 23 | 24 |
| chat | planning a debt payoff plan | 1/24 | 23 | 30 |
| chat | planning a gift for a hard-to-shop-for person | 1/24 | 23 | 25 |
| chat | planning a move to a new apartment | 1/24 | 23 | 23 |
| chat | planning a podcast episode | 1/24 | 23 | 32 |
| chat | planning a social media calendar | 1/24 | 23 | 27 |
| chat | planning a trip with a remote work schedule | 1/24 | 23 | 32 |
| chat | screening a resume | 1/24 | 23 | 22 |
| chat | stretching at a desk | 1/24 | 23 | 27 |
| chat | writing a birthday message | 1/24 | 23 | 27 |
| chat | writing a congratulations message | 1/24 | 23 | 16 |
| chat | writing a message to ask for a refund | 1/24 | 23 | 30 |
| chat | writing a message to close a project | 1/24 | 23 | 15 |
| chat | writing a message to confirm an appointment | 1/24 | 23 | 17 |
| chat | writing a message to negotiate a price | 1/24 | 23 | 20 |
| chat | writing a message to report a bug to support | 1/24 | 23 | 20 |
| chat | writing a reference letter | 1/24 | 23 | 29 |
| chat | writing a resume summary | 1/24 | 23 | 24 |
| chat | writing a testimonial request | 1/24 | 23 | 9 |
| chat | writing an interview question | 1/24 | 23 | 24 |
| chat | writing meeting notes | 1/24 | 23 | 21 |
| chat | answering behavioral interview questions | 0/24 | 24 | 0 |
| chat | answering tell me about yourself | 0/24 | 24 | 0 |
| chat | answering what is your greatest weakness | 0/24 | 24 | 0 |
| chat | answering why do you want this job | 0/24 | 24 | 0 |
| chat | apologizing to a customer | 0/24 | 24 | 0 |
| chat | apologizing to a friend | 0/24 | 24 | 0 |
| chat | asking a client to clarify requirements | 0/24 | 24 | 0 |
| chat | asking a customer for feedback | 0/24 | 24 | 0 |
| chat | asking a friend for help | 0/24 | 24 | 0 |
| chat | asking a landlord to fix a problem | 0/24 | 24 | 0 |
| chat | asking a manager for feedback | 0/24 | 24 | 0 |
| chat | asking a neighbor for a favor | 0/24 | 24 | 0 |
| chat | asking a professor for a recommendation | 0/24 | 24 | 0 |
| chat | asking a stakeholder for a decision | 0/24 | 24 | 0 |
| chat | asking a vendor for a quote | 0/24 | 24 | 0 |
| chat | asking for a deadline extension | 0/24 | 24 | 0 |
| chat | asking for a promotion | 0/24 | 24 | 0 |
| chat | asking for a raise | 0/24 | 24 | 0 |
| chat | asking for a referral | 0/24 | 24 | 0 |
| chat | asking for a testimonial | 0/24 | 24 | 0 |
| chat | asking for flexible hours | 0/24 | 24 | 0 |
| chat | asking for remote work | 0/24 | 24 | 0 |
| chat | avoiding cliches in business writing | 0/24 | 24 | 0 |
| chat | being a mentor | 0/24 | 24 | 0 |
| chat | brainstorming app ideas for small businesses | 0/24 | 24 | 0 |
| chat | brainstorming app ideas for students | 0/24 | 24 | 0 |
| chat | brainstorming blog post ideas | 0/24 | 24 | 0 |
| chat | brainstorming campaign ideas | 0/24 | 24 | 0 |
| chat | brainstorming date night ideas | 0/24 | 24 | 0 |
| chat | brainstorming email subject lines | 0/24 | 24 | 0 |
| chat | brainstorming features for a booking app | 0/24 | 24 | 0 |
| chat | brainstorming features for a habit tracker | 0/24 | 24 | 0 |
| chat | brainstorming features for a recipe app | 0/24 | 24 | 0 |
| chat | brainstorming fundraising ideas | 0/24 | 24 | 0 |
| chat | brainstorming gift ideas for a child | 0/24 | 24 | 0 |
| chat | brainstorming icebreaker questions | 0/24 | 24 | 0 |
| chat | brainstorming interview questions | 0/24 | 24 | 0 |
| chat | brainstorming names for a bakery | 0/24 | 24 | 0 |
| chat | brainstorming names for a book club | 0/24 | 24 | 0 |
| chat | brainstorming names for a coffee shop | 0/24 | 24 | 0 |
| chat | brainstorming names for a gym | 0/24 | 24 | 0 |
| chat | brainstorming names for a newsletter | 0/24 | 24 | 0 |
| chat | brainstorming names for a podcast | 0/24 | 24 | 0 |
| chat | brainstorming side hustle ideas | 0/24 | 24 | 0 |
| chat | brainstorming slogans for a local business | 0/24 | 24 | 0 |
| chat | brainstorming social media posts | 0/24 | 24 | 0 |
| chat | brainstorming survey questions | 0/24 | 24 | 0 |
| chat | brainstorming taglines for a product | 0/24 | 24 | 0 |
| chat | brainstorming team-building activities | 0/24 | 24 | 0 |
| chat | brainstorming user research questions | 0/24 | 24 | 0 |
| chat | brainstorming video ideas | 0/24 | 24 | 0 |
| chat | brainstorming ways to apologize | 0/24 | 24 | 0 |
| chat | brainstorming ways to break a bad habit | 0/24 | 24 | 0 |
| chat | brainstorming ways to build a habit | 0/24 | 24 | 0 |
| chat | brainstorming ways to decorate a rental | 0/24 | 24 | 0 |
| chat | brainstorming ways to improve a morning routine | 0/24 | 24 | 0 |
| chat | brainstorming ways to improve focus | 0/24 | 24 | 0 |
| chat | brainstorming ways to keep kids busy on a rainy day | 0/24 | 24 | 0 |
| chat | brainstorming ways to learn a language faster | 0/24 | 24 | 0 |
| chat | brainstorming ways to make a garden low-maintenance | 0/24 | 24 | 0 |
| chat | brainstorming ways to make a long commute useful | 0/24 | 24 | 0 |
| chat | brainstorming ways to make a small apartment feel bigger | 0/24 | 24 | 0 |
| chat | brainstorming ways to organize a closet | 0/24 | 24 | 0 |
| chat | brainstorming ways to plan a family game night | 0/24 | 24 | 0 |
| chat | brainstorming ways to remember names | 0/24 | 24 | 0 |
| chat | brainstorming ways to save money | 0/24 | 24 | 0 |
| chat | brainstorming ways to say thank you | 0/24 | 24 | 0 |
| chat | brainstorming ways to start a difficult conversation | 0/24 | 24 | 0 |
| chat | brainstorming workshop activities | 0/24 | 24 | 0 |
| chat | budgeting for a holiday | 0/24 | 24 | 0 |
| chat | building a portfolio | 0/24 | 24 | 0 |
| chat | building trust with a new client | 0/24 | 24 | 0 |
| chat | calming an angry customer | 0/24 | 24 | 0 |
| chat | caring for a pet | 0/24 | 24 | 0 |
| chat | choosing a color palette for a brand | 0/24 | 24 | 0 |
| chat | choosing a domain name | 0/24 | 24 | 0 |
| chat | choosing a font for a website | 0/24 | 24 | 0 |
| chat | choosing a framework for a small team | 0/24 | 24 | 0 |
| chat | choosing a health insurance plan in general terms | 0/24 | 24 | 0 |
| chat | choosing a laptop for school | 0/24 | 24 | 0 |
| chat | choosing a marketing channel | 0/24 | 24 | 0 |
| chat | choosing a name for a business | 0/24 | 24 | 0 |
| chat | choosing a name for a project | 0/24 | 24 | 0 |
| chat | choosing a phone plan | 0/24 | 24 | 0 |
| chat | choosing a pricing model | 0/24 | 24 | 0 |
| chat | choosing a provider for a small business | 0/24 | 24 | 0 |
| chat | choosing between renting and buying in general terms | 0/24 | 24 | 0 |
| chat | choosing between two job offers | 0/24 | 24 | 0 |
| chat | cleaning a laptop | 0/24 | 24 | 0 |
| chat | comparing prices | 0/24 | 24 | 0 |
| chat | conducting a phone screen | 0/24 | 24 | 0 |
| chat | cooking a simple meal with what is in the fridge | 0/24 | 24 | 0 |
| chat | coordinating a group trip | 0/24 | 24 | 0 |
| chat | dealing with a slow internet connection | 0/24 | 24 | 0 |
| chat | dealing with burnout | 0/24 | 24 | 0 |
| chat | deciding whether to take a course | 0/24 | 24 | 0 |
| chat | declining a meeting invitation politely | 0/24 | 24 | 0 |
| chat | declining an invitation without hurting feelings | 0/24 | 24 | 0 |
| chat | delegating a task | 0/24 | 24 | 0 |
| chat | disputing a charge | 0/24 | 24 | 0 |
| chat | dividing household chores fairly | 0/24 | 24 | 0 |
| chat | documenting a decision | 0/24 | 24 | 0 |
| chat | doing laundry efficiently | 0/24 | 24 | 0 |
| chat | escalating a customer issue | 0/24 | 24 | 0 |
| chat | estimating a task | 0/24 | 24 | 0 |
| chat | explaining a complex idea to a beginner | 0/24 | 24 | 0 |
| chat | explaining a concept with an analogy | 0/24 | 24 | 0 |
| chat | explaining a delay | 0/24 | 24 | 0 |
| chat | explaining a financial term without giving advice | 0/24 | 24 | 0 |
| chat | explaining a legal term in everyday language | 0/24 | 24 | 0 |
| chat | explaining a medical term without giving advice | 0/24 | 24 | 0 |
| chat | explaining a price increase | 0/24 | 24 | 0 |
| chat | explaining a process step by step | 0/24 | 24 | 0 |
| chat | explaining a risk in plain language | 0/24 | 24 | 0 |
| chat | explaining a tradeoff | 0/24 | 24 | 0 |
| chat | explaining how a car engine works | 0/24 | 24 | 0 |
| chat | explaining how a credit card works | 0/24 | 24 | 0 |
| chat | explaining how a mortgage works | 0/24 | 24 | 0 |
| chat | explaining how a neural network learns | 0/24 | 24 | 0 |
| chat | explaining how a refrigerator works | 0/24 | 24 | 0 |
| chat | explaining how a search engine works | 0/24 | 24 | 0 |
| chat | explaining how antibiotics work in general terms | 0/24 | 24 | 0 |
| chat | explaining how electricity reaches a home | 0/24 | 24 | 0 |
| chat | explaining how encryption works | 0/24 | 24 | 0 |
| chat | explaining how evolution works | 0/24 | 24 | 0 |
| chat | explaining how GPS works | 0/24 | 24 | 0 |
| chat | explaining how gravity works | 0/24 | 24 | 0 |
| chat | explaining how insurance works | 0/24 | 24 | 0 |
| chat | explaining how machine learning works | 0/24 | 24 | 0 |
| chat | explaining how photosynthesis works | 0/24 | 24 | 0 |
| chat | explaining how taxes work in general terms | 0/24 | 24 | 0 |
| chat | explaining how the internet works | 0/24 | 24 | 0 |
| chat | explaining how the water cycle works | 0/24 | 24 | 0 |
| chat | explaining how vaccines work in general terms | 0/24 | 24 | 0 |
| chat | explaining the difference between two similar ideas | 0/24 | 24 | 0 |
| chat | explaining what a browser does | 0/24 | 24 | 0 |
| chat | explaining what a bug is | 0/24 | 24 | 0 |
| chat | explaining what a compiler does | 0/24 | 24 | 0 |
| chat | explaining what a cookie is | 0/24 | 24 | 0 |
| chat | explaining what a data structure is | 0/24 | 24 | 0 |
| chat | explaining what a database is | 0/24 | 24 | 0 |
| chat | explaining what a domain name is | 0/24 | 24 | 0 |
| chat | explaining what a product roadmap is | 0/24 | 24 | 0 |
| chat | explaining what a programming language is | 0/24 | 24 | 0 |
| chat | explaining what a server does | 0/24 | 24 | 0 |
| chat | explaining what A/B testing is | 0/24 | 24 | 0 |
| chat | explaining what accessibility means | 0/24 | 24 | 0 |
| chat | explaining what an algorithm is | 0/24 | 24 | 0 |
| chat | explaining what an IP address is | 0/24 | 24 | 0 |
| chat | explaining what an MVP is | 0/24 | 24 | 0 |
| chat | explaining what an operating system does | 0/24 | 24 | 0 |
| chat | explaining what caching means | 0/24 | 24 | 0 |
| chat | explaining what cloud computing is | 0/24 | 24 | 0 |
| chat | explaining what latency means | 0/24 | 24 | 0 |
| chat | explaining what open source means | 0/24 | 24 | 0 |
| chat | explaining what privacy by design means | 0/24 | 24 | 0 |
| chat | explaining what recursion is | 0/24 | 24 | 0 |
| chat | explaining what technical debt is | 0/24 | 24 | 0 |
| chat | explaining what user research is | 0/24 | 24 | 0 |
| chat | explaining what version control is | 0/24 | 24 | 0 |
| chat | explaining why something matters | 0/24 | 24 | 0 |
| chat | extending battery life | 0/24 | 24 | 0 |
| chat | facilitating a brainstorm | 0/24 | 24 | 0 |
| chat | finding a mentor | 0/24 | 24 | 0 |
| chat | fixing a rambling email | 0/24 | 24 | 0 |
| chat | fixing a squeaky door | 0/24 | 24 | 0 |
| chat | following up after a job application | 0/24 | 24 | 0 |
| chat | following up with a quiet lead | 0/24 | 24 | 0 |
| chat | giving a performance review | 0/24 | 24 | 0 |
| chat | giving bad news to a stakeholder | 0/24 | 24 | 0 |
| chat | giving feedback to a manager | 0/24 | 24 | 0 |
| chat | handling a bug report | 0/24 | 24 | 0 |
| chat | handling a cancellation | 0/24 | 24 | 0 |
| chat | handling a difficult conversation with a friend | 0/24 | 24 | 0 |
| chat | handling a disagreement with a partner | 0/24 | 24 | 0 |
| chat | handling a feature request | 0/24 | 24 | 0 |
| chat | handling a flight delay | 0/24 | 24 | 0 |
| chat | handling a group chat that is getting out of hand | 0/24 | 24 | 0 |
| chat | handling a late delivery | 0/24 | 24 | 0 |
| chat | handling a missed deadline | 0/24 | 24 | 0 |
| chat | handling a misunderstanding with a client | 0/24 | 24 | 0 |
| chat | handling a noisy neighbor | 0/24 | 24 | 0 |
| chat | handling a price objection | 0/24 | 24 | 0 |
| chat | handling a refund request | 0/24 | 24 | 0 |
| chat | handling an unhappy stakeholder | 0/24 | 24 | 0 |
| chat | handling questions you do not know the answer to | 0/24 | 24 | 0 |
| chat | handling scope creep | 0/24 | 24 | 0 |
| chat | improving sleep habits | 0/24 | 24 | 0 |
| chat | introducing two people over email | 0/24 | 24 | 0 |
| chat | keeping a house clean with a busy schedule | 0/24 | 24 | 0 |
| chat | making a hiring decision | 0/24 | 24 | 0 |
| chat | making a message more formal | 0/24 | 24 | 0 |
| chat | making a message warmer | 0/24 | 24 | 0 |
| chat | managing screen time | 0/24 | 24 | 0 |
| chat | managing up | 0/24 | 24 | 0 |
| chat | moving furniture safely | 0/24 | 24 | 0 |
| chat | naming files consistently | 0/24 | 24 | 0 |
| chat | negotiating a salary | 0/24 | 24 | 0 |
| chat | negotiating scope with a client | 0/24 | 24 | 0 |
| chat | networking without feeling awkward | 0/24 | 24 | 0 |
| chat | onboarding a contractor | 0/24 | 24 | 0 |
| chat | onboarding into a new team | 0/24 | 24 | 0 |
| chat | organizing digital files | 0/24 | 24 | 0 |
| chat | packing a carry-on bag | 0/24 | 24 | 0 |
| chat | packing for a move | 0/24 | 24 | 0 |
| chat | planning a beach holiday | 0/24 | 24 | 0 |
| chat | planning a birthday party | 0/24 | 24 | 0 |
| chat | planning a camping trip | 0/24 | 24 | 0 |
| chat | planning a conference talk | 0/24 | 24 | 0 |
| chat | planning a content calendar | 0/24 | 24 | 0 |
| chat | planning a dinner party | 0/24 | 24 | 0 |
| chat | planning a family budget conversation | 0/24 | 24 | 0 |
| chat | planning a family reunion | 0/24 | 24 | 0 |
| chat | planning a group gift | 0/24 | 24 | 0 |
| chat | planning a hiking trip | 0/24 | 24 | 0 |
| chat | planning a household budget | 0/24 | 24 | 0 |
| chat | planning a job search | 0/24 | 24 | 0 |
| chat | planning a kitchen renovation | 0/24 | 24 | 0 |
| chat | planning a newsletter | 0/24 | 24 | 0 |
| chat | planning a photoshoot | 0/24 | 24 | 0 |
| chat | planning a product launch | 0/24 | 24 | 0 |
| chat | planning a quarterly roadmap | 0/24 | 24 | 0 |
| chat | planning a revision timetable | 0/24 | 24 | 0 |
| chat | planning a road trip with kids | 0/24 | 24 | 0 |
| chat | planning a savings goal | 0/24 | 24 | 0 |
| chat | planning a side project | 0/24 | 24 | 0 |
| chat | planning a small business launch | 0/24 | 24 | 0 |
| chat | planning a sprint | 0/24 | 24 | 0 |
| chat | planning a study schedule | 0/24 | 24 | 0 |
| chat | planning a surprise party | 0/24 | 24 | 0 |
| chat | planning a team offsite | 0/24 | 24 | 0 |
| chat | planning a three-day trip on a budget | 0/24 | 24 | 0 |
| chat | planning a trip during peak season | 0/24 | 24 | 0 |
| chat | planning a trip for a picky eater | 0/24 | 24 | 0 |
| chat | planning a trip for someone with limited mobility | 0/24 | 24 | 0 |
| chat | planning a trip with a tight connection | 0/24 | 24 | 0 |
| chat | planning a vet visit | 0/24 | 24 | 0 |
| chat | planning a video shoot | 0/24 | 24 | 0 |
| chat | planning a wedding on a small budget | 0/24 | 24 | 0 |
| chat | planning a weekend city break | 0/24 | 24 | 0 |
| chat | planning a weekly meal plan | 0/24 | 24 | 0 |
| chat | planning a workout schedule | 0/24 | 24 | 0 |
| chat | planning a workshop | 0/24 | 24 | 0 |
| chat | planning an emergency fund | 0/24 | 24 | 0 |
| chat | planning for retirement in general terms | 0/24 | 24 | 0 |
| chat | planning meals for a picky family | 0/24 | 24 | 0 |
| chat | preparing for a job interview | 0/24 | 24 | 0 |
| chat | presenting to a non-technical audience | 0/24 | 24 | 0 |
| chat | presenting to executives | 0/24 | 24 | 0 |
| chat | prioritizing a crowded to-do list | 0/24 | 24 | 0 |
| chat | protecting personal data online | 0/24 | 24 | 0 |
| chat | re-engaging a lost customer | 0/24 | 24 | 0 |
| chat | reading a contract before signing | 0/24 | 24 | 0 |
| chat | reading a nutrition label | 0/24 | 24 | 0 |
| chat | receiving critical feedback | 0/24 | 24 | 0 |
| chat | reducing food waste | 0/24 | 24 | 0 |
| chat | remembering passwords | 0/24 | 24 | 0 |
| chat | removing a stain | 0/24 | 24 | 0 |
| chat | removing passive voice from a paragraph | 0/24 | 24 | 0 |
| chat | replacing jargon with plain English | 0/24 | 24 | 0 |
| chat | replying to an angry customer | 0/24 | 24 | 0 |
| chat | rescheduling a meeting at short notice | 0/24 | 24 | 0 |
| chat | rescuing a dry cake | 0/24 | 24 | 0 |
| chat | resolving a conflict between teammates | 0/24 | 24 | 0 |
| chat | resolving a conflict with a roommate | 0/24 | 24 | 0 |
| chat | returning an online purchase | 0/24 | 24 | 0 |
| chat | rewriting a sentence to sound more human | 0/24 | 24 | 0 |
| chat | running a kickoff call | 0/24 | 24 | 0 |
| chat | running a meeting that could have been an email | 0/24 | 24 | 0 |
| chat | running a one-on-one meeting | 0/24 | 24 | 0 |
| chat | running a retro | 0/24 | 24 | 0 |
| chat | running a status call | 0/24 | 24 | 0 |
| chat | saving on energy bills | 0/24 | 24 | 0 |
| chat | saying no to a customer | 0/24 | 24 | 0 |
| chat | saying no to extra work | 0/24 | 24 | 0 |
| chat | setting a boundary with a family member | 0/24 | 24 | 0 |
| chat | setting boundaries at work | 0/24 | 24 | 0 |
| chat | setting expectations with a customer | 0/24 | 24 | 0 |
| chat | setting up two-factor authentication | 0/24 | 24 | 0 |
| chat | shopping for groceries on a budget | 0/24 | 24 | 0 |
| chat | shopping safely online | 0/24 | 24 | 0 |
| chat | shortening a paragraph without losing meaning | 0/24 | 24 | 0 |
| chat | splitting a bill with friends | 0/24 | 24 | 0 |
| chat | spotting a phishing message | 0/24 | 24 | 0 |
| chat | starting a new job | 0/24 | 24 | 0 |
| chat | starting a walking routine | 0/24 | 24 | 0 |
| chat | storing leftovers safely | 0/24 | 24 | 0 |
| chat | structuring a long message with headings | 0/24 | 24 | 0 |
| chat | substituting an ingredient in a recipe | 0/24 | 24 | 0 |
| chat | summarizing a long email thread | 0/24 | 24 | 0 |
| chat | supporting a friend who is struggling | 0/24 | 24 | 0 |
| chat | switching careers | 0/24 | 24 | 0 |
| chat | taking a vacation without guilt | 0/24 | 24 | 0 |
| chat | talking to a child about a mistake | 0/24 | 24 | 0 |
| chat | talking to a teenager about responsibility | 0/24 | 24 | 0 |
| chat | talking to an older parent about care | 0/24 | 24 | 0 |
| chat | traveling with a pet | 0/24 | 24 | 0 |
| chat | turning notes into a polished paragraph | 0/24 | 24 | 0 |
| chat | unclogging a drain | 0/24 | 24 | 0 |
| chat | understanding a lease | 0/24 | 24 | 0 |
| chat | understanding a utility bill | 0/24 | 24 | 0 |
| chat | using bullet points effectively | 0/24 | 24 | 0 |
| chat | welcoming a new neighbor | 0/24 | 24 | 0 |
| chat | winding down before bed | 0/24 | 24 | 0 |
| chat | winning back a churned customer | 0/24 | 24 | 0 |
| chat | writing a best man speech | 0/24 | 24 | 0 |
| chat | writing a bio in first person | 0/24 | 24 | 0 |
| chat | writing a bio in third person | 0/24 | 24 | 0 |
| chat | writing a call to action | 0/24 | 24 | 0 |
| chat | writing a changelog entry | 0/24 | 24 | 0 |
| chat | writing a character reference | 0/24 | 24 | 0 |
| chat | writing a check-in message to a friend | 0/24 | 24 | 0 |
| chat | writing a checklist | 0/24 | 24 | 0 |
| chat | writing a clear subject line | 0/24 | 24 | 0 |
| chat | writing a cold email to a potential client | 0/24 | 24 | 0 |
| chat | writing a compelling opening sentence | 0/24 | 24 | 0 |
| chat | writing a complaint about a delayed delivery | 0/24 | 24 | 0 |
| chat | writing a concise summary of a document | 0/24 | 24 | 0 |
| chat | writing a condolence card | 0/24 | 24 | 0 |
| chat | writing a confirmation message | 0/24 | 24 | 0 |
| chat | writing a cover letter closing | 0/24 | 24 | 0 |
| chat | writing a cover letter opening | 0/24 | 24 | 0 |
| chat | writing a customer survey | 0/24 | 24 | 0 |
| chat | writing a decision log entry | 0/24 | 24 | 0 |
| chat | writing a difficult conversation script | 0/24 | 24 | 0 |
| chat | writing a eulogy | 0/24 | 24 | 0 |
| chat | writing a FAQ answer | 0/24 | 24 | 0 |
| chat | writing a follow-up email after no reply | 0/24 | 24 | 0 |
| chat | writing a get-well message | 0/24 | 24 | 0 |
| chat | writing a goodbye email on your last day | 0/24 | 24 | 0 |
| chat | writing a graduation speech | 0/24 | 24 | 0 |
| chat | writing a handover message before vacation | 0/24 | 24 | 0 |
| chat | writing a help center article | 0/24 | 24 | 0 |
| chat | writing a holiday greeting | 0/24 | 24 | 0 |
| chat | writing a job description | 0/24 | 24 | 0 |
| chat | writing a job posting | 0/24 | 24 | 0 |
| chat | writing a launch announcement | 0/24 | 24 | 0 |
| chat | writing a letter of complaint | 0/24 | 24 | 0 |
| chat | writing a letter to an editor | 0/24 | 24 | 0 |
| chat | writing a love note | 0/24 | 24 | 0 |
| chat | writing a meeting agenda | 0/24 | 24 | 0 |
| chat | writing a message to a neighbor about noise | 0/24 | 24 | 0 |
| chat | writing a message to announce a change in scope | 0/24 | 24 | 0 |
| chat | writing a message to apologize for a misunderstanding | 0/24 | 24 | 0 |
| chat | writing a message to ask about a job opening | 0/24 | 24 | 0 |
| chat | writing a message to ask for a favor | 0/24 | 24 | 0 |
| chat | writing a message to ask for a referral | 0/24 | 24 | 0 |
| chat | writing a message to ask for clarification without sounding annoyed | 0/24 | 24 | 0 |
| chat | writing a message to ask for more time | 0/24 | 24 | 0 |
| chat | writing a message to cancel a subscription | 0/24 | 24 | 0 |
| chat | writing a message to change a booking | 0/24 | 24 | 0 |
| chat | writing a message to confirm a decision | 0/24 | 24 | 0 |
| chat | writing a message to congratulate a colleague | 0/24 | 24 | 0 |
| chat | writing a message to end a contract | 0/24 | 24 | 0 |
| chat | writing a message to express condolences | 0/24 | 24 | 0 |
| chat | writing a message to give critical feedback | 0/24 | 24 | 0 |
| chat | writing a message to give positive feedback | 0/24 | 24 | 0 |
| chat | writing a message to handle a scheduling conflict | 0/24 | 24 | 0 |
| chat | writing a message to introduce a project | 0/24 | 24 | 0 |
| chat | writing a message to onboard a new client | 0/24 | 24 | 0 |
| chat | writing a message to pitch a partnership | 0/24 | 24 | 0 |
| chat | writing a message to reconnect with an old contact | 0/24 | 24 | 0 |
| chat | writing a message to repair trust after a mistake | 0/24 | 24 | 0 |
| chat | writing a message to request a feature | 0/24 | 24 | 0 |
| chat | writing a message to request a meeting | 0/24 | 24 | 0 |
| chat | writing a message to reschedule a doctor appointment | 0/24 | 24 | 0 |
| chat | writing a message to say no without burning a bridge | 0/24 | 24 | 0 |
| chat | writing a message to set a boundary | 0/24 | 24 | 0 |
| chat | writing a message to set expectations | 0/24 | 24 | 0 |
| chat | writing a message to share bad news | 0/24 | 24 | 0 |
| chat | writing a message to summarize a call | 0/24 | 24 | 0 |
| chat | writing a networking message on LinkedIn | 0/24 | 24 | 0 |
| chat | writing a one-page brief | 0/24 | 24 | 0 |
| chat | writing a party invitation | 0/24 | 24 | 0 |
| chat | writing a peer review | 0/24 | 24 | 0 |
| chat | writing a performance review self-assessment | 0/24 | 24 | 0 |
| chat | writing a personal development plan | 0/24 | 24 | 0 |
| chat | writing a policy summary | 0/24 | 24 | 0 |
| chat | writing a privacy notice summary | 0/24 | 24 | 0 |
| chat | writing a product description | 0/24 | 24 | 0 |
| chat | writing a product review | 0/24 | 24 | 0 |
| chat | writing a project proposal | 0/24 | 24 | 0 |
| chat | writing a project update | 0/24 | 24 | 0 |
| chat | writing a rejection email with respect | 0/24 | 24 | 0 |
| chat | writing a reminder about an unpaid invoice | 0/24 | 24 | 0 |
| chat | writing a runbook | 0/24 | 24 | 0 |
| chat | writing a status report | 0/24 | 24 | 0 |
| chat | writing a step-by-step guide | 0/24 | 24 | 0 |
| chat | writing a strong closing sentence | 0/24 | 24 | 0 |
| chat | writing a support macro | 0/24 | 24 | 0 |
| chat | writing a survey question | 0/24 | 24 | 0 |
| chat | writing a tagline for a small business | 0/24 | 24 | 0 |
| chat | writing a terms summary | 0/24 | 24 | 0 |
| chat | writing a thank-you card | 0/24 | 24 | 0 |
| chat | writing a thank-you note after an interview | 0/24 | 24 | 0 |
| chat | writing a tutorial introduction | 0/24 | 24 | 0 |
| chat | writing a warning message | 0/24 | 24 | 0 |
| chat | writing a wedding toast | 0/24 | 24 | 0 |
| chat | writing a welcome email for a new teammate | 0/24 | 24 | 0 |
| chat | writing an about page for a freelancer | 0/24 | 24 | 0 |
| chat | writing an apology email for a missed deadline | 0/24 | 24 | 0 |
| chat | writing an empty state message | 0/24 | 24 | 0 |
| chat | writing an error message that helps | 0/24 | 24 | 0 |
| chat | writing an offer email | 0/24 | 24 | 0 |
| chat | writing for a reader who skims | 0/24 | 24 | 0 |
| chat | writing onboarding copy | 0/24 | 24 | 0 |
