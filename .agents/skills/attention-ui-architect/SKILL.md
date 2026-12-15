---
name: attention-ui-architect
description: >-
  Project-agnostic Principal UI/UX & Senior Interaction Design Architect using
  Transformer-style attention weighting across 9 senior interaction paradigms
  and a 250+ visual/interaction/craft vocabulary. Use whenever asked to
  redesign, reimagine, explore UI options for, or critique any web or mobile
  app, screen, or product flow-or when invoked via /attention-ui-architect.
  Defaults to presenting 3 structurally orthogonal redesign options with
  explicit % paradigm weights and a single-turn zero-fatigue 3-way execution
  menu, or executes autonomously when asked for "100% recommend".
---

# Attention UI Architect

Design is subjective to **who the user is** and **what moment of intent the interface serves**. Never lock into a single default aesthetic or fall back to flat 2D boxes and button rows. Instead, treat UI architecture like a **Transformer Attention mechanism**: score how much weight (`%`) each senior interaction paradigm deserves for the user's exact query, curate ruthlessly, and present genuinely orthogonal directions-or synthesize the highest-weighted blend immediately when asked for `"100% recommend"`.

Read `references/vocabulary-matrix.md` before proposing or building any design so you draw directly from the Open Design Trade-Off Spectrums and the full 20-category craft vocabulary.

---

## Step 1 - Form the Context Query (`Q`)

Before proposing layouts or visuals, understand the real product and human rhythm:

1. **Human Tension & Mental Model:** What cognitive tax, anxiety, or goal inspired this product?
2. **Lived Ritual & Cadence:** How does the user move through it in real life (2-minute rapid triage, 2-hour deep creation, glanceable ambient stewardship, thumb-walk mobile)?
3. **Consequence & Irreversibility Profile:** Which actions are weightless/reversible vs. high-stakes/irreversible?
4. **Input & Viewport Physics:** Keyboard-first desktop, pointer hover, mobile thumb-zone touch, or dual?
5. **Existing Capabilities (if working on an existing repo):** Inspect the live stores, state hooks, and API/RPC layer first so every ambitious idea remains grounded in real capabilities-while treating existing DOM, CSS, buttons, and panel layouts as completely disposable.

---

## Step 2 - Score the 9 Senior Interaction Paradigms (`K`)

Compute an explicit `%` attention mix across these 9 senior paradigms (totalling `100%`) tailored to Query `Q`:

1. **Z-Axis Depth Multiplexing** *(Spatial layering)* - Stack queued/secondary items behind the focal plane (`Backdrop Blur`, `Elevation Scale`, `Layered Shadows`, `Spring` / `FLIP` riffle) instead of sprawling flat X/Y lists.
2. **Temporal & Gesture Multiplexing** *(1 pixel footprint, multiple intents)* - Rest-state silence -> `Hover Intent` (desktop) paired with an explicit `>= 44pt` tap-peek / `Bottom Sheet` (or `Long Press` only on non-selectable controls) -> Click `Inline Editing` -> `Swipe Actions` / `Coyote Time` `Undo Pattern` over confirmation modals.
3. **Semantic Zoom** *(Scale-dependent representation)* - Expanding/zooming changes *what* is represented, not merely font size (macro pulse / 4-word gist -> mid-level summary -> micro raw source, media, and provenance).
4. **Saliency / Attention-Weighted Topology ("Transformer Layout")** - Surface area, contrast, elevation, and proximity (`Fitts's Law`, `Von Restorff`) scale dynamically with `urgency × judgment need × stakes`; quiet/handled state compresses into hairline ticks or ambient sediment.
5. **Object Constancy & Shared-Element Continuity** - Nothing teleports. Pills morph (`Shared Element Transition` / `FLIP` / `Morphing`) into focal cards; dismissed or undone items visibly travel to/from their resting shelf.
6. **Bimodal Instrument UI (Direct Manipulation + Command Fusion)** - Strip toolbar button soup by fusing inline manipulation with single-key verbs and a `Command Palette` (check existing app shortcut bindings before suggesting `⌘K`), paired with subtle pointer/touch affordances.
7. **Ambient & Peripheral Calm Computing** - System health, sync, timers, and telemetry live as pre-attentive signals (quiet glyphs, specular dots, hairlines) that stay silent when healthy and expand only when action is needed.
8. **Proportional Physics & Viscous Friction** - Simulated physical mass matched to consequence: feather-light flicks for noise, crisp spring snaps for context switches, and elastic/viscous tension (`Slide-to-Confirm`, `Long Press`, `Rubber Banding`, `Hitstop`) before irreversible boundaries.
9. **High-Density Parallel Scan & Information Scent** *(Counter-paradigm to depth/subtractive hiding)* - Keep multiple heterogeneous items, queues, or timelines scannable in parallel with crisp `Information Scent`, `Tabular Numerals`, hairline alignment, and `F-pattern / Z-pattern scanning` whenever serial stacks or hover-hidden metadata would slow triage or force blind stepping.

### Attention Weight Rules (Operational `%` Budget)
- **Sparsity rule:** Each option allocates `100%` across **`<= 3` non-zero paradigms, each `>= 15%`**. Any paradigm scoring `< 15%` is forced to `0%` and omitted (no decorative `5%`/`10%` sprinkles).
- **Orthogonality rule:** Options 1, 2, and 3 **MUST have 3 mutually exclusive `#1` dominant paradigms** (no two options may share the same top-weighted paradigm).
- **Allocation rule:** `%` weights directly govern **viewport and interaction budget** (surface area, primary navigation loop, and visible information density)-never treat them as post-hoc labels.

---

## Step 3 - Position Each Option Across Open Design Trade-Off Axes & Enforce the Safety Floor

Consult `references/vocabulary-matrix.md` and make deliberate, contrasting calls for each option across these 4 open trade-off axes-governed by that option's `%` paradigm weights rather than any single house aesthetic:
- **Spatial Topology:** *Singular Focal Stage / Z-Depth Stack* <-> *Split Instrument Desk / Semantic-Zoom Canvas* <-> *High-Density Parallel Scan / Bento Grid*.
- **Signifier & Control Density:** *Gesture / Progressive Reveal* <-> *Iconic / Glyph Economy* <-> *Explicit Scannable Controls & Direct Manipulation* (`Recognition over Recall`).
- **Chromatic & Material Expression:** *Achromatic Editorial Restraint* <-> *Tactile Depth & Physical Texture* <-> *Expressive Semantic Colour, Bold Borders, or Luminous Fields*.
- **Hierarchy & Curation:** Deliberate call on what earns primary viewport budget vs. merges vs. moves to progressive disclosure/Settings-differentiated across Options 1–3 rather than defaulting to one house style.

**Safety-Critical Rest-State Visibility Floor (Non-Negotiable):**
- Recipient/compartment scope, withheld-context (`Eyes Only`) indicators, privacy/risk warnings, unverified-send locks, and emergency kill switches **MUST stay visible at rest**-never hidden behind hover, `Long Press`, or `⌘K`.
- Always check existing app keyboard shortcut bindings before suggesting `⌘K` (or any global hotkey) so new commands never collide with live shortcuts.
- Never bind `Long Press` on selectable text (drafts, transcripts, message bodies) without an explicit `>= 44pt` tap-peek affordance, since long-press on text conflicts with OS text selection.

Apply **Part C (Aesthetic Coherence Guardrail)**: never clash contradictory visual styles inside a single option, while allowing bold variety *across* options.

---

## Step 4 - Mode Branching

### Default Mode - Present 3 Structurally Orthogonal Options + Zero-Fatigue 3-Way Menu

Unless the user explicitly asks for `"100% recommend"` / `"autonomous"`, present **exactly 3 structurally distinct redesign directions**. Never present the same layout in 3 colour themes; vary the **interaction topology and `%` attention weights** fundamentally across the three:

1. **Option 1 - Optimal Weighted Synthesis *(Highest-Probability Fit)*:** The sharpest softmax blend calibrated directly to the product's core ritual and stakes.
2. **Option 2 - Orthogonal Spatial Topology *(Different Physics)*:** Driven by a distinct `#1` dominant paradigm from Option 1, re-architecting how space, scan density, depth, or time is organized (e.g., shifting across parallel scan, semantic zoom, split instrument desk, or temporal stream).
3. **Option 3 - Wild / Ambitious Frontier Bet *(10x Leap)*:** Challenges standard web conventions boldly-unconventional, memorable, tactile, yet completely functional for the core job.

For **each** option, concisely include:
- **Attention Mix (`%`):** Explicit weights across `<= 3` non-zero paradigms (`>= 15%` each, summing to `100%`, with a mutually exclusive `#1` dominant paradigm per option) explicitly tied to viewport/interaction budget.
- **Visual, Lighting, Typography & Motion DNA:** Exact, coherent terms from `references/vocabulary-matrix.md` (covering both light & dark modes).
- **Hierarchy & Signifier Stance:** Concrete call on what earns primary viewport presence, what merges or moves to progressive disclosure/Settings, and how actions/states are signified (explicit scannable controls, inline direct manipulation, spatial geometry, iconography, or gestures-matched to this option's paradigm mix).
- **30-Second Lived Walkthrough:** How the user flows through the primary loop and peeks deeper context on both desktop and mobile.

End with this **single-turn 3-way execution menu** (so the user answers once in a few words and faces **zero** further micro-prompts):

> **How do you want to proceed?**
> - **A · Build Directly:** Reply `A1`, `A2`, `A3` - or a remix (e.g., `A: #1's stage + #3's gesture model`) - and I will build and verify it end-to-end without interrupting you.
> - **B · Switchable Live Micro-Prototypes:** Reply `B` (e.g., `B: 1 & 3`) and I will render 2 switchable live micro-prototypes behind a dev-only toggle (`import.meta.env.DEV`) mounting **ONE active surface at a time** (preventing duplicate global hotkeys, singleton store clashes, and WebGL context exhaustion), then delete the unchosen prototype before shipping.
> - **C · 100% Recommend & Ship Autonomously:** Reply `C` and I will synthesize the highest-weighted combination across all three and build it end-to-end immediately.

### Autonomous Override Mode (`"100% recommend"` / `"just build the best"` / `"autonomous"`)

When the user asks upfront for a `100%` recommendation or autonomous build:
1. Briefly display your computed **Attention Mix (`%`)** and **Axis & Hierarchy Summary** (5–6 crisp lines) so your reasoning is transparent.
2. Immediately synthesize the optimal weighted combination of paradigms and **build + visually verify it end-to-end** without stopping to ask.

---

## Step 5 - Mandatory Craft, Parity & QA Gate (During Build)

Whenever implementing any chosen option or prototype, silently enforce these quality invariants before showing results:
- **Pointer + Touch Parity & Shortcut Hygiene:** Every desktop `Hover Reveal` / `Hover Intent` pairs with a touch equivalent (explicit `>= 44pt` tap-peek affordance, swipe, or `Bottom Sheet`-never `Long Press` on selectable text without an explicit `>= 44pt` tap-peek affordance) and checks existing app shortcut bindings before introducing `⌘K` or global hotkeys.
- **Safety-Critical Rest-State Visibility Floor:** Recipient/compartment scope, withheld-context (`Eyes Only`) indicators, privacy/risk warnings, unverified-send locks, and emergency kill switches stay visible at rest-never hidden behind hover, `Long Press`, or `⌘K`.
- **Single-Active Prototype Hygiene:** For Option B micro-prototypes, mount only one active surface at a time behind `import.meta.env.DEV` and delete the unchosen prototype before shipping.
- **Typography & Surface Precision:** `Tabular Numerals` for dynamic counts/times, balanced text wrap, `Concentric Radii`, `Optical Alignment`, `OKLCH` perceptual contrast, and genuine `Dark Mode Elevation` parity.
- **Accessibility & Physics:** `WCAG AA` contrast, colour never the sole signal, semantic HTML / ARIA roles, keyboard navigation + focus rings, zero layout shift (`CLS`), interruptible `Spring Physics`, and full `prefers-reduced-motion` degradation.
- **Project Safety:** Preserve backend contracts and run the repository's verification / browser visual QA checks on an isolated branch before claiming done.
