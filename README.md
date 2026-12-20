# MIDI Beat Mapper Studio

**MIDI Beat Mapper Studio** is a 100% client-side, browser-based web application for visualizing, beat-mapping, and re-exporting MIDI files without any server-side processing or external API dependencies.

---

## Purpose

When musicians record free-form performances (_rubato_, expressive timing, or recordings made without a metronome), the resulting MIDI notes accurately capture the human feel in absolute time (seconds), but they do not align with a rigid DAW grid of bars and beats.

**MIDI Beat Mapper Studio** solves this problem directly in the browser by letting you:

1. Keep the **exact human timing** (in seconds) of every note untouched.
2. Manually place and adjust **beats** and **bar lines** (downbeats) over a visual Piano Roll.
3. Generate a recalculated **Tempo Map** (`SetTempo` and `TimeSignature` MIDI meta-events) so the exported `.mid` file snaps cleanly to the grid in any Digital Audio Workstation (Ableton Live, Logic Pro, Cubase, Reaper, etc.).

---

## Key Features

### 1. 100% Client-Side Processing (Zero Server Dependency)

- **Local File Handling:** Drag and drop `.mid` or `.midi` files directly onto the browser window, or load them via the file picker. All binary parsing and encoding happen locally in memory.
- **Custom SMF Codec (Format 1):** Includes a built-in Standard MIDI File (SMF Format 1) binary parser and encoder that constructs a dedicated _Conductor_ track with dynamic tempo and time-signature changes while recalculating note tick positions.
- **Built-in Rubato Demo:** Launches with a preloaded rubato waltz demo so you can immediately test beat mapping and metronome alignment.

### 2. High-Resolution Piano Roll & Web Audio Engine

- **HTML5 Canvas Piano Roll:** Displays MIDI notes, an interactive lateral keyboard, a time ruler, and vertical grid lines for bar starts and intermediate beats.
- **Fit MIDI View:** Click **Tout voir** to automatically zoom and center all notes in the timeline and MIDI pitch range (0–127) in the piano roll.
- **Vertical Zoom:** Adjust note height up to 30 pixels per note for closer inspection.
- **Polyphonic Synthesizer & Smart Metronome:** Uses the native **Web Audio API** to play back MIDI notes alongside a synchronized metronome that distinguishes between bar downbeats (high click) and regular beats (mid click) based on your custom markers.

### 3. Interactive Beat & Bar Mapping Tools

- **Beat Marker Tool (`[2]`):** Click anywhere on the Piano Roll to place individual beat markers, or tap beats live during playback using the **`T`** key.
- **Bar Start Tool (`[3]`):** Define or redefine measure downbeats by clicking on the grid or tapping live during playback using the **`M`** key. Click an existing beat marker to promote it to a bar start without moving it; use the Beat Marker tool (`[2]`) on a bar start to downgrade it in place.
- **Note Snapping (Magnetic Snap):** Toggle automatic snapping to align new markers precisely with note attacks.
- **Selection & Group Editing (`[1]`):** Drag across an empty area of the piano roll to select beats and bar markers by time. Drag the left edge to translate only the selected group, the right edge to stretch the group and translate markers after it, or the interior to stretch/squeeze around the moving mouse position while keeping both group edges fixed.
- **Marker Deletion:** Remove markers via right-click or the **`Delete`** (`Suppr`) key.

### 4. Quantization, Undo, and Notation

- **Undo (`Ctrl+Z` / `Cmd+Z`):** Revert the latest note-quantize or beat/bar marker edit. Marker drags are grouped as one edit, and up to 100 undo steps are retained. Loading another MIDI or the demo starts a fresh history.
- **Quantize:** Align note attacks to the current beat/bar map at quarter, eighth, sixteenth, or thirty-second-note resolution, including eighth-, sixteenth-, and thirty-second-note triplets. Note durations and other MIDI attributes are preserved. Quantizing requires at least two distinct beat markers.
- **Rhythm-aware Piano Preview:** Hover over the piano roll to see the measure under the pointer and the following measure on a VexFlow-rendered piano grand staff. The numerator is inferred from beat markers; choose the denominator (2, 4, 8, 16, or 32) in the preview. The selected Quantize resolution subdivides each marker-defined beat, and the denominator determines the written note values; rests, chords, triplets, and ties across measures are display-only and never change the MIDI. The key signature is inferred from notes in the preview window and shared by treble and bass staves.
- **Slow Playback:** Choose normal, half-speed, or quarter-speed playback. Notes and the metronome slow together; note data and MIDI export remain unchanged.

---

## How It Works (Technical Overview)

1. **Separation of Absolute Time and Musical Grid:**
   - Imported notes retain their real-world timestamps in **seconds** ($t$).
   - User-placed markers map real timestamps ($t_i$) to musical positions ($b_i$).
2. **Dynamic Tempo Calculation:**
   - Between any two consecutive markers $(t_1, b_1)$ and $(t_2, b_2)$, local tempo is computed dynamically:
     $$\text{BPM} = \frac{\Delta b}{\Delta t} \times 60$$
   - Whenever a marker is designated as a bar start, the engine evaluates the beat count up to the next bar start and emits the corresponding `TimeSignature` event.
3. **DAW-Ready MIDI Export:**
   - Clicking **Export MIDI** writes a Standard MIDI File (Format 1) containing the generated _Conductor_ track (`SetTempo` + `TimeSignature`) and converts all note timestamps into exact MIDI ticks relative to the new tempo map, triggering an instant browser download.
4. **Quantization and Undo:**
   - Quantization maps note onsets through the current beat-marker tempo map, snaps them to the selected straight or triplet subdivision, then maps them back to seconds. `Ctrl+Z` / `Cmd+Z` restores note timing or marker state.
5. **Notation Preview:**
   - VexFlow engraves the two measures nearest the pointer as a piano grand staff. Beat-marker intervals determine the numerator, the preview selector supplies the denominator, and the Quantize grid controls display-only rhythm without changing MIDI data.

---

## Keyboard Shortcuts

| Key / Action                 | Function                                             |
| :--------------------------- | :--------------------------------------------------- |
| **`Space`**                  | Play / Pause audio playback                          |
| **`1`**                      | Select / Drag markers tool                           |
| **`2`**                      | Place Beat marker tool                               |
| **`3`**                      | Place Bar Start (downbeat) tool                      |
| **`T`**                      | Tap Beat in real time during playback                |
| **`M`**                      | Tap Measure (Bar Start) in real time during playback |
| **`Ctrl+Z` / `Cmd+Z`**       | Undo the latest note or marker edit                  |
| **`Delete` / `Right-Click`** | Delete selected or hovered marker                    |

---

## Browser Requirements

- Any modern desktop web browser with support for **HTML5 Canvas**, **File/Blob APIs**, and the **Web Audio API** (Chrome, Firefox, Edge, Safari).
- MIDI processing is client-side and requires no backend or database. Google Fonts is requested externally; system font fallbacks are used if it is unavailable.

## Development and Build

The browser application is written in TypeScript and bundled with Vite. Install [Node.js 22.18 or later](https://nodejs.org/) and then run:

```sh
npm install
npm run dev
```

Vite serves the development page locally and reloads changes as you edit the files under `src/`. ESLint applies strict, type-aware TypeScript rules to the application source. Run the checks and create a production build with:

```sh
npm run lint
npm test
npm run typecheck
npm run build
```

The production build writes a single `dist/index.html` with the application JavaScript and locally generated Tailwind CSS inlined. The Google Fonts stylesheet remains an external request. In Google Sites, insert the built HTML through **Embed > Embed code**; if the full page is not accepted, use a full-page embed. Check file import/export and audio inside the published site, since its embed frame may restrict browser features.
