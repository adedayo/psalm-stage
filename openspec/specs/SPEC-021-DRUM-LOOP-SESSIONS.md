# SPEC-021: Drum Loop Sessions & Seamless Phase-Locked Loop Sections

| Metadata | Value |
| :--- | :--- |
| **Spec ID** | `SPEC-021` |
| **Title** | Drum Loop Sessions & Seamless Phase-Locked Loop Sections |
| **Module** | `crates/psalm-audio-core/src/percussion.rs`, `midi.rs`, `engine.rs`, `src-tauri/src/midi_manager.rs`, `src/app/` |
| **Status** | Implemented (Phase 1) • Planned (Phase 2 Expanded Instrument Palette) |
| **Priority** | P1 (High) |
| **Extends** | [SPEC-017: Live Stage Setlist UX & Sections](./SPEC-017-LIVE-STAGE-SETLIST-UX-AND-SECTIONS.md), [SPEC-019: Built-In Percussion Track](./SPEC-019-PERCUSSION-TRACK-GROOVE-ENGINE.md), [SPEC-020: Dynamic Percussion Loop Studio](./SPEC-020-DYNAMIC-PERCUSSION-LOOP-STUDIO.md) |

---

## 1. Overview & Motivation

Worship teams frequently lead extended **Praise** medleys (3–4 high-tempo songs sharing one driving groove style) followed by **Worship** moments that move fluidly between quiet, intimate dynamics and full chorus builds—all backed purely by a drum/percussion loop and optional ambient pad.

Previously, standalone `PercussionGroove` slots only exposed a single dummy `"Groove"` section in the Live Stage section deck while burying `Low / Medium / High` buttons inside the Percussion Track card without per-section MIDI buttons, section-level instrument muting, or Beat-1 transition polish.

This specification upgrades `PercussionGroove` into a first-class **Drum Loop Session** with:
1. **Default 4-Section Progression (`Quiet`, `Groove`, `Build`, `Full`)**: Ready out-of-the-box for all 12 built-in groove styles and custom Loop Studio patterns, plus inline customization (up to 9 sections with per-section names, colors, intensity, level scaling, instrument mutes, or dedicated patterns).
2. **Zero-Break Seamless Switching (`Instant` & `NextBar`)**:
   - **`Instant` (default)**: Switches immediately at the exact current bar/beat phase without resetting the master beat clock (`continuous_beat`), metronome (`click_synth`), or `last_step_index` (zero flams, zero voice cuts, ~25 ms smooth gain ramp).
   - **`NextBar`**: Arms the target section and commits atomically on Beat 1 of the next bar before step 0 triggers.
3. **Optional Transition Polish (`loop_transition_accent`)**: A zero-alloc synthesized stereo cymbal swell/crash accent that fires cleanly on Beat 1 whenever stepping up to a higher-energy section (`Quiet → Full`, `Groove → Full`, `Build → Full`), while staying silent when stepping back down.
4. **Clutter-Free Contextual Stage Deck**: The top-left `Dynamic Song Sections` card automatically morphs into **Drum Loop Sections** when a Drum Loop Session slot is active—zero extra cards on stage.
5. **Portable MIDI Control**: Direct MIDI-Learn on every loop section pad (`LoopSectionBySlot(0..8)`), plus automatic routing of existing `SectionBySlot`, `NextSection`, `PrevSection`, and keyboard keys `1–9` so a single 4-button pedalboard controls both Praise and Worship sessions identically.

---

## 2. Data Model & Audio-Thread Invariants

- **`LoopSwitchTiming`**: `Instant` (default) | `NextBar`.
- **`LoopSectionDef`**:
  - `id: String`, `name: String`, `color: Option<String>`
  - `intensity: GrooveIntensity` (`Low` | `Medium` | `High`)
  - `gain_scale: f32` (`0.35..=1.25`, smoothed over `~25 ms` on the audio thread)
  - `muted_instruments: Vec<PercussionInstrument>` (temporary per-section instrument mutes without mutating user channel strips)
  - `custom_pattern: Option<CustomPercussionPattern>` (optional dedicated pattern per section)
- **Backward Compatibility**: All new fields on `PercussionLockConfig` and `AddStandaloneSetlistSlot` use `#[serde(default)]`, so existing `setlist.json` files load seamlessly.
- **Zero Heap Allocations on Audio Callback**: Per-section custom patterns use `Option::take()` + restore, and `TransitionCrashVoice` uses fixed scalar/array state inside `PercussionEngine`.

---

## 3. Phase 2 Roadmap: Rich Acoustic & African Percussion Building Blocks

To make Psalm Stage self-sufficient for deep, authentic drum loop authoring across global worship traditions, Phase 2 will expand the percussion instrument & sample-kit architecture:
- **Expanded Traditional & Acoustic Instrument Channels**: Dedicated voices and WAV sample-kit slots for **Gangan / Talking Drum** (expressive pitch-bend glides), **Djembe** (bass/tone/slap), **Sekere** (beaded gourd throw/shake), **Steel Drums / Steelpan** (harmonic pitched Caribbean resonance), **Rich Ensemble Claps** (multi-mic stereo handclap groups), plus acoustic rimshots, toms, and brushed snares.
- **Curated Multi-Velocity Acoustic & African Sample Packs**: Built-in sample-pack loader & browser supporting multi-velocity WAV layers and easy drag-and-drop user sample packs (`~/Music/PsalmStage/PercussionKits/`).
- **Per-Section Pattern Authoring in Loop Studio**: Direct tabs inside Loop Studio to paint/audition distinct patterns for `Quiet`, `Groove`, `Build`, and `Full` within a single Drum Loop Session preset.
