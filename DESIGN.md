---
name: Phonomill
description: A local workspace for checking speech against its words
colors:
  paper: "#efeeeb"
  card: "#ffffff"
  chassis: "#c4c2be"
  chassis-rule: "#aba9a4"
  status-bg: "#7c7a77"
  status-border: "#63615e"
  status-ink: "#f4f3f0"
  menu-bg: "#787673"
  menu-border: "#5e5c59"
  menu-ink: "#ffffff"
  btn-bg: "#dcdad5"
  btn-border: "#b8b6b0"
  edit-bg: "#fafaf8"
  edit-border: "#787a7f"
  ink: "#18181a"
  graphite: "#55575c"
  rule: "#787a7f"
  tape: "#1e1f22"
  tape-soft: "#dcdad5"
  on-tape: "#ffffff"
  signal: "#f23800"
  on-signal: "#f4f3f0"
  ok: "#d93800"
  speaker-1: "#00b4e6"
  speaker-2: "#ff5b14"
  speaker-3: "#ff1e6b"
  speaker-4: "#22c55e"
  speaker-5: "#facc15"
  speaker-6: "#a855f7"
  paper-dark: "#121315"
  card-dark: "#1a1b1e"
  chassis-dark: "#18191c"
  chassis-rule-dark: "#2c2e33"
  status-bg-dark: "#242529"
  status-border-dark: "#36383e"
  status-ink-dark: "#f1f2f4"
  menu-bg-dark: "#3a3c42"
  menu-border-dark: "#4e5058"
  menu-ink-dark: "#f4f3f0"
  btn-bg-dark: "#2a2b2f"
  btn-border-dark: "#3d3f46"
  edit-bg-dark: "#1a1b1e"
  edit-border-dark: "#2c2e33"
  ink-dark: "#f1f2f4"
  graphite-dark: "#9a9da6"
  rule-dark: "#2c2e33"
  tape-dark: "#eaeae8"
  tape-soft-dark: "#2a2b2f"
  on-tape-dark: "#141517"
  signal-dark: "#ff4d1a"
  on-signal-dark: "#f4f3f0"
  ok-dark: "#ff571a"
  speaker-1-dark: "#00b4e6"
  speaker-2-dark: "#ff5b14"
  speaker-3-dark: "#ff1e6b"
  speaker-4-dark: "#22c55e"
  speaker-5-dark: "#facc15"
  speaker-6-dark: "#a855f7"
typography:
  display:
    fontFamily: "Recursive, ui-sans-serif, system-ui, sans-serif"
    fontSize: "28px"
    fontWeight: 750
    lineHeight: 1.25
    letterSpacing: "-0.015em"
    fontVariation: "'CASL' 0.6"
  active-subtitle:
    fontFamily: "Recursive, ui-sans-serif, system-ui, sans-serif"
    fontSize: "26px"
    fontWeight: 400
    lineHeight: 1.4
  transcript:
    fontFamily: "Recursive, ui-sans-serif, system-ui, sans-serif"
    fontSize: "20px"
    fontWeight: 400
    lineHeight: 1.45
  title:
    fontFamily: "Recursive, ui-sans-serif, system-ui, sans-serif"
    fontSize: "17px"
    fontWeight: 650
    lineHeight: 1.35
  body:
    fontFamily: "Recursive, ui-sans-serif, system-ui, sans-serif"
    fontSize: "15px"
    fontWeight: 400
    lineHeight: 1.5
  label:
    fontFamily: "Recursive, ui-sans-serif, system-ui, sans-serif"
    fontSize: "13px"
    fontWeight: 400
    lineHeight: 1.5
rounded:
  word: "3px"
  control: "8px"
  card: "10px"
spacing:
  xs: "6px"
  sm: "10px"
  md: "16px"
  lg: "20px"
  page: "32px"
components:
  button:
    backgroundColor: "{colors.card}"
    textColor: "{colors.ink}"
    rounded: "{rounded.control}"
    padding: "6px 13px"
    height: "36px"
  button-primary:
    backgroundColor: "{colors.tape}"
    textColor: "{colors.on-tape}"
    rounded: "{rounded.control}"
    padding: "6px 13px"
    height: "36px"
  button-stop:
    backgroundColor: "{colors.signal}"
    textColor: "{colors.on-signal}"
    rounded: "{rounded.control}"
    padding: "6px 13px"
    height: "36px"
  card:
    backgroundColor: "{colors.card}"
    rounded: "{rounded.card}"
    padding: "16px 20px"
  nav-item-current:
    backgroundColor: "{colors.tape-soft}"
    textColor: "{colors.tape}"
    rounded: "{rounded.control}"
  speaker-chip:
    backgroundColor: "{colors.card}"
    textColor: "{colors.speaker-1}"
    rounded: "{rounded.card}"
    padding: "3px 8px"
  word-playing:
    backgroundColor: "{colors.tape}"
    textColor: "{colors.on-tape}"
    rounded: "{rounded.word}"
---

# Design System: Phonomill

The [prototype](docs/design/prototype/index.html) applies this system to every view in card 006. It extends the identity of the current [WebUI](index.html).

## Overview

**Creative North Star: "The Tape and the Page"**

Sound runs along a tape and words sit on a page. Both share one playhead, so a person can hear, see and correct the same moment. The interface stays quiet around them: gray paper, white cards, thin rules and familiar controls.

Technical state belongs in view at a small size. The status bar always tells which model runs, where, and how much memory it uses. Color is kept for what needs to be told apart: the current word, who speaks, and what went wrong.

**Key Characteristics:**

- One family, Recursive, for the interface, words and measurements
- Speech in larger type than the controls around it
- One playhead across video, tape and transcript views
- Equal support for light and dark

## Colors

Cool neutrals with one blue, one red and a separate set of speaker colors. Dark values use the same names with a `-dark` suffix and follow the system preference.

### Primary

- **Tape Blue** (`tape`): the playing word, the main action, links, focus and progress. Use **Soft Tape** (`tape-soft`) for selected tabs, navigation and rows.

### Secondary

- **Signal Red** (`signal`): live recording, **Stop** and errors.
- **Confirmed Green** (`ok`): a running model or service, finished work and input level.

### Tertiary

- **Speaker colors** (`speaker-1` to `speaker-6`): chips, waveforms and tracks. Speaker 1 shares its blue with the tape.

### Neutral

- **Paper**, **Card**, **Ink**, **Graphite** and **Rule**: page, surfaces, text, secondary text and borders. Tentative words are Graphite until confirmed.

### Named Rules

**The Red Means Now or Wrong Rule.** Red marks a recording in progress or an error. The playhead is Ink.

**The Named Color Rule.** Color never carries meaning alone. Speakers have a label, states have a word.

## Typography

**Font:** Recursive, bundled with the app, with system sans-serif fallbacks. Its casual axis (`CASL` 0.6) warms the product name and page titles. Its monospace axis (`MONO` 1) is for code and addresses. Numbers are tabular.

### Hierarchy

- **Display:** page titles. Project names use the same style at 20px.
- **Active subtitle:** the line being checked, up to 46 characters wide.
- **Transcript:** reading and correcting, up to 75 characters wide.
- **Title:** card headings.
- **Body:** controls, lists and settings.
- **Label:** hints, times, table headings and the status bar. Speaker chips and time scales go down to 12px.

### Named Rules

**The Speech Is Larger Rule.** Words that were spoken are larger than the controls that act on them.

## Layout

A 98px side bar, the current area and a 36px status bar fill the window. Lists and settings stay within 1060px. The Editor uses the full width and stacks project name, video with active subtitle, tape, playback and the selected view. The transcript scrolls inside its card.

At 860px or less, the side bar becomes a menu, columns stack, tables become lists and controls grow to 44px. Timeline and Tracks scroll sideways at their own width. Parts of the status bar without a problem to report are hidden.

Keep related controls 10px apart, cards 16px apart, and sections inside the Editor 10px apart.

## Elevation & Depth

Surfaces are flat. Card on Paper and a Rule border separate them.

### Shadow Vocabulary

- **Floating** (`0 8px 28px rgb(0 0 0 / .14)`, `.5` opacity in dark): menus, details, dialogs and the floating video.

## Shapes

Gently rounded corners: 8px for controls, 10px for cards and chips, 3px for words. Borders are 1px. The two actions on Home have a 1.5px Ink border so that both stand out equally. Icons are drawn on a 24px grid with a 1.7px rounded stroke.

## Components

### Buttons

Plain and consistent. White with a Rule border by default. The border turns Graphite on hover and the fill turns Soft Tape when pressed. Focus shows a 2px Tape Blue outline, offset by 2px. Disabled controls drop to 45% opacity. Use one primary button per view at most. **Record** has a red dot. It becomes a red **Stop** in the same place and at the same width.

### Navigation

An icon above its name. The current area has a Soft Tape background. Editor is disabled until something is open. A small line below Batch reports the queue. While recording, a red dot pulses over the Editor icon and its label stays the same. Screen readers announce the recording.

### Status bar

Model, device and memory at all times, then speed and CPU load while working. Hover or keyboard focus reveals the details.

### Tape

The whole recording in one strip with a time scale. Each stretch uses its speaker's color. Audio that is not transcribed yet is Graphite.

### Script, Timeline and Tracks

A segmented control switches between them. The playing word has a solid Tape Blue background. Track clips have a speaker-colored border, and the selected one has a Soft Tape background.

### Cards, lists and settings

Cards hold one subject with a 17px title. Settings show a name and a one-line effect on the left and the control on the right. Lists use rows with a Rule between them. Rows that can be reordered start with a grip that works by dragging or with the up and down arrows.

### Dialogs

Up to 620px wide. The content scrolls and the actions stay visible. Escape closes the dialog without stopping a download.

### Messages

A card above the tape says what happened, what is safe and what to do next. Errors have a Signal Red border and title.

## Do's and Don'ts

### Do:

- **Do** keep the model, device and memory visible in every area.
- **Do** keep the text and playback in view while work runs or fails.
- **Do** use verbs on buttons and say what each choice changes.
- **Do** limit motion to 150ms color changes and the recording dot, a 1.6s pulse. Keep the dot still with reduced motion.

### Don't:

- **Don't** use Signal Red for decoration, the playhead or ordinary removal.
- **Don't** put a card inside a card, except for a message in a dialog.
- **Don't** hide an action behind hover or a right click alone.
- **Don't** use monospace for ordinary labels.


## Tactile Hardware Language (K.O. II System)

Phonomill's visual identity draws from tactile audio hardware (inspired by the Teenage Engineering EP-133 K.O. II): anodized neutral surfaces, matte keycaps, recessed faders, and a high-contrast black LED display for audio waveforms.

### Brand Icon
- Circular black LED display (`#101012`) with four luminous segmented LED quadrants (`#FF3318` red-orange, `#FF1E6B` magenta, `#00B4E6` cyan, `#FF5B14` warm orange) separated by a crisp dark cross and dark center ring (`assets/phonomill.svg`, `assets/phonomill.ico`, `frontend/public/favicon.*`).

### Surfaces & Layout
- **Navigation rail (`.rail`)**: Warm anodized chassis gray (`--chassis: #c4c2be`, border `--chassis-rule: #aba9a4`). Inactive items sit flat on the chassis; hovering an inactive item reveals a light stone keycap (`--btn-bg`); the active route (`.current`) is a matte black keycap (`--tape: #1e1f22`, text `--on-tape: #ffffff`) that stays dark on hover.
- **Status bar (`.status`)**: Darker metallic speaker-grille gray (`--status-bg: #7c7a77`, border `--status-border: #63615e`, text `--status-ink: #f4f3f0`) to separate it from the rail and main canvas. Clickable status items (`Nano on the CPU`, `RAM ...`) render as explicit dark-gray `USB`-style keycaps (`#605e5b`, border `#4c4a47`, white text), distinct from passive labels (`VRAM`, `CPU`).
- **Transcript area (`.card.views`)**: Matte off-white (`--edit-bg: #fafaf8`, matching modal surfaces) separated from `--paper` by crisp dark-gray technical dividers (`--rule: #787a7f`).
- **Segmented switches (`.seg`, e.g. `Script | Timeline | Tracks`)**: Mechanical interlocking push-button feel — unselected tabs sit raised in `--btn-bg` with a top highlight, while the active tab (`[aria-selected='true']`) sits physically recessed with an inner shadow (`inset 0 2px 4px`), conveying that pressing one pops the previous one up.
- **Waveform tape (`app-tape`)**: Emulates a black LED display (`#101113`, rounded `9px` corners, recessed inner shadow). Default waveform bars render in LED white (`#f1f3f5`), time scale in `#a0a4ad`, playhead in LED orange (`var(--signal)`), and identified speakers in K.O. II LED colors (`--spk0..5`: `#00b4e6`, `#ff5b14`, `#ff1e6b`, `#22c55e`, `#facc15`, `#a855f7`).

### Button Families & Universal Tactile States
Every interactive button follows the same physical-keycap state grammar:
- **Rest**: Crisp border, subtle top highlight (`inset 0 1px 0`), minimal bottom shadow.
- **Hover**: Subtle lightening (`color-mix` ~12% toward white) and firmer border — never switches color family or overrides `.current`.
- **Active (pressed)**: Tactile press (`translateY(1px)` + inner shadow + ~10% darkening).
- **Focus (`:focus-visible`)**: Uniform `2px solid var(--signal)` (K.O. II orange) with `2px` offset.
- **Disabled**: `opacity: 0.42`, no shadow or hover.

Families:
1. **Normal keycap (`.btn`, `select` — `ERASE` style)**: Light warm stone (`--btn-bg: #dcdad5`, border `#b8b6b0`, dark ink `#18181a`). Used for standard actions and comboboxes (`Language`, `Style`, `Speed`).
2. **Primary / Highlighted keycap (`.btn.primary`, active nav — `SOUND` style)**: Matte charcoal-black (`--tape: #1e1f22`, white text). Also used for the `Open file` icon and status emphasis.
3. **Dark control / Menu keycap (`.btn.menu`, `summary.btn`, `.btn.play`, status buttons — `USB` / `PLAY` style)**: Medium-dark gray (`--menu-bg: #787673`, white text). In `.btn.menu` (e.g. `Options`), the label is **Bold (`700`)** and the parameter summary (`.quiet`) is **Thin (`300`)**, both in white.
4. **Record / Signal keycap (`.btn.record`, `.btn.stop` — `RECORD` style)**: Vivid K.O. II orange-red (`--signal: #f23800`, text `#f4f3f0`). Replaces classic red across recording controls and icons.

### Toggles, Sliders & LED Indicators
- **Unified toggles (`.switch`, `.toggle`)**: Single global fader-knob style across Settings, API, and Watch folders — narrow `8px` recessed black slot (`#101113`) with a `22px` overhanging circular gray knob (`#b6b8bc → #6d6f73`), illuminating the left slot with `var(--signal)` orange when active.
- **Sliders (`input[type='range']`)**: Same recessed rounded black slot (`border-radius: 999px`) and `22px` circular gray knob, framed by three subtle `#9a9ca0` vertical guide ticks (left extreme at `11px`, center at `50%`, right extreme at `calc(100% - 11px)`). Speaker sensitivity changes debounce `regroupSpeakers` by `1000 ms` while updating the displayed value immediately.
- **Recessed LED indicators (`.led`, `.led.on`, status-bar `.dot`)**: `8px` circular recessed wells (`#3d3e42` off, glowing K.O. II orange `#ff3b00` radial gradient with `0 0 6px` glow when on). Placed above nav buttons with native `title` tooltips:
  - **Editor** (2 LEDs): transcription in progress, recording in progress.
  - **Online** (1 LED): download in progress.
  - **Batch** (1 LED): batch transcription in progress.
  - **Watch folders** (2 LEDs): watching folders, brief `2.5 s` pulse when a new file is detected for batch.
  - **API** (2 LEDs): API service exposed, serving an active external client.
- **Status text & action alignment**: Positive/loaded status text (`--ok`) uses K.O. II orange (`#d93800` / `#ff571a`) for contrast; `Recent projects` action buttons right-align cleanly (`.grid td.row:last-child { justify-content: flex-end; }`); Online shows **Paste** when the query input is empty and **Search** when populated.
