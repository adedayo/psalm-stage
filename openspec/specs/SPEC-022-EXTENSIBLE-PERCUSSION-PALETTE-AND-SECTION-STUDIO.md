# SPEC-022: Extensible 20-Instrument Percussion Palette, Multi-Sample WAV Engine & Per-Section Loop Studio

| Metadata | Value |
| :--- | :--- |
| **Spec ID** | `SPEC-022` |
| **Title** | Extensible 20-Instrument Percussion Palette, Multi-Sample WAV Engine & Per-Section Loop Studio |
| **Module** | `crates/psalm-audio-core/src/percussion_patterns.rs`, `percussion.rs`, `percussion_kit.rs`, `engine.rs`, `src-tauri/src/lib.rs`, `src/app/components/loop-studio/` |
| **Status** | Implemented |
| **Priority** | P1 (High) |
| **Extends** | [SPEC-020: Dynamic Percussion Loop Studio](./SPEC-020-DYNAMIC-PERCUSSION-LOOP-STUDIO.md), [SPEC-021: Drum Loop Sessions](./SPEC-021-DRUM-LOOP-SESSIONS.md) |

---

## 1. Overview & Motivation

To make Psalm Stage self-sufficient for deep worship and African/global praise drum loop authoring without relying on external DAWs, this specification expands the Percussion Engine and Loop Studio with:

1. **Extensive 20-Instrument Modular Palette (4 Categories)**:
   - **Acoustic Drum Kit (6)**: `Kick`, `Snare` (with cross-stick rimshot), `HiHat`, `Toms` (High/Mid/Floor/Flam), `Cymbals` (Ride/Crash/Bell/Splash), `SubBoom` (808/worship sub drop).
   - **African & Traditional (7)**: `Gangan` (Yoruba hourglass talking drum pitch glides), `Djembe` (open tone, crisp slap, deep goblet bass), `Sekere` (beaded calabash gourd), `Bata`, `Omele`, `HandDrums` (Conga/Cajon/Log), `Bell` (double Agogo/Cowbell).
   - **Groove & Ensemble (4)**: `Claps` (upgraded 10-layer stereo human handclap ensemble), `Tambourine`, `Shaker`, `Clave`.
   - **Melodic & World (3)**: `SteelDrum` (key-synced Caribbean steelpan auto-tuned to active song key Major/Minor: Root / 5th / Octave / 3rd), `Timbales`, `Maracas`.
2. **Dynamic Active Rack + `+ Add Instrument` Palette Drawer**:
   - Loop Studio renders only the instruments active in the current loop, with a searchable, categorized **Instrument Palette Drawer** where musicians can audition and drop as many instruments as they want into their rack.
3. **Hybrid Round-Robin WAV Engine + Per-Instrument Sample Dropper & Tuning**:
   - Up to 4 round-robin WAVs per `(instrument, variant)` eliminate machine-gun repetition.
   - Per-channel **Tune (`±12` semitones)**, **Key-Follow** (auto-enabled on `SteelDrum`), and single-file **WAV override** per channel.
   - **Import Sample Pack Folder** auto-maps arbitrary folders of WAV/FLAC/MP3 recordings into `~/Music/PsalmStage/PercussionKits/`, alongside 5 expanded offline studio kit profiles (`StudioPraise`, `LagosAfricanLive`, `MakossaLive`, `AcousticCajon`, `IslandPraise`).
4. **Per-Section Drum Loop Session Authoring in Loop Studio (`Quiet` / `Groove` / `Build` / `Full`)**:
   - Dedicated section tabs right above the step matrix so musicians can paint distinct beats for `Quiet`, `Groove`, `Build`, `Full` (or up to 9 custom sections), audition seamless phase-locked switching live while playing, copy sections across, save reusable **`DrumLoopSessionPreset`** files (`~/Music/PsalmStage/LoopSessions/`), and drop them straight into the Sunday Setlist.
5. **Expanded Style Presets (15 Total)**:
   - Adds **`AlujoPraise`** (Gangan + Sekere + Djembe + Omele + Bata + Agogo + Rich Claps), **`IslandCalypso`** (Key-Synced Steel Drum + Maracas + Timbales + Clave), and **`WorshipBuildBallad`** (Quiet Rim → Floor Tom Build → Open Ride/Crash + SubBoom Chorus).
