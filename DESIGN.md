---
name: Earforge
description: A local workspace for checking speech against its words
colors:
  paper: "#f1f2f4"
  card: "#ffffff"
  ink: "#202326"
  graphite: "#5f6670"
  rule: "#d9dce1"
  tape: "#2b59c3"
  tape-soft: "#e4ebf8"
  on-tape: "#ffffff"
  signal: "#d33a2c"
  on-signal: "#ffffff"
  ok: "#15803d"
  speaker-1: "#2b59c3"
  speaker-2: "#b45309"
  speaker-3: "#0f766e"
  speaker-4: "#7c3aed"
  speaker-5: "#be185d"
  speaker-6: "#4d7c0f"
  paper-dark: "#121417"
  card-dark: "#1a1d21"
  ink-dark: "#e8eaed"
  graphite-dark: "#9aa1ab"
  rule-dark: "#2c3036"
  tape-dark: "#7fa2f0"
  tape-soft-dark: "#1f2a40"
  on-tape-dark: "#0d1424"
  signal-dark: "#f0675a"
  on-signal-dark: "#1d0b08"
  ok-dark: "#63c58a"
  speaker-1-dark: "#7fa2f0"
  speaker-2-dark: "#f0a350"
  speaker-3-dark: "#4fc4b4"
  speaker-4-dark: "#b69cf5"
  speaker-5-dark: "#f07fb4"
  speaker-6-dark: "#a3c95a"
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

# Design System: Earforge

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
