# Changelog

All notable changes to **Psalm Stage** are documented in this file.
Releases and version bumps are automated using [Release Please](https://github.com/googleapis/release-please) and [Conventional Commits](https://www.conventionalcommits.org/).

## [0.5.0](https://github.com/adedayo/psalm-stage/compare/v0.4.0...v0.5.0) (2026-12-27)


### Features

* add Live Lock Stage Shield, stereo Sound Designer, Fit-All-4-Bars sequencer, .pspack/.psset/.psloop file associations, and Undo/Redo ([7276114](https://github.com/adedayo/psalm-stage/commit/7276114c71ede7035be4966520f15f115dbf8623))

## [0.4.0](https://github.com/adedayo/psalm-stage/compare/v0.3.0...v0.4.0) (2026-12-24)


### Features

* redesign Loop Studio, add reusable instrument sounds, unify transport, and add global Save Changes ([f3685cc](https://github.com/adedayo/psalm-stage/commit/f3685cc7527233c622ff6f8fafa7e3deb4d6a754))

## [0.3.0](https://github.com/adedayo/psalm-stage/compare/v0.2.0...v0.3.0) (2026-11-29)


### Features

* add drum loop sessions, loop songs, loop studio meter/rack controls, and Sunday starter setlists ([715fc86](https://github.com/adedayo/psalm-stage/commit/715fc8670c65bade70812f0b9c0ea4d237fe21b1))

## [0.2.0](https://github.com/adedayo/psalm-stage/compare/v0.1.0...v0.2.0) (2026-11-16)


### Features

* add Key/BPM rotary dials, inline MIDI unassign, IEM section cues, independent stage mixer, and expanded MCP tools ([33a5f24](https://github.com/adedayo/psalm-stage/commit/33a5f24df6bc0dac0ada904b18512978c7902a58))

## [0.1.0](https://github.com/adedayo/psalm-stage/releases/tag/v0.1.0) (2026-11-15)

### Features
* **Zero-Latency Rust Audio Engine (`psalm-audio-core`)**: Sample-accurate multitrack playback, Signalsmith Stretch real-time tempo/key transposition, and latency-compensated synthesized metronome click (`ClickSynth`).
* **Universal Stage Audio & MIDI Control**: 2-channel Split L/R and multi-bus output matrix, Omni USB/DIN MIDI auto-connect with hotplug detection, one-click MIDI Learn, and Live Lock mode.
* **Live Stage, Setlist Studio & Tonic Pad Player**: Quantized section jumping, seamless infinite looping, harmonic crossfade transitions, multi-layer ambient drone pads, and screen keep-awake during live sets.
* **Dynamic Percussion & Loop Studio**: Built-in groove engine (Worship, Afrobeat, Makossa, Woro, Funk), 9-instrument mixer, custom pattern authoring, and multi-stem loop bundle export.
* **Import Workbench & AI Automation (`psalm-stage-cli`)**: Song library scanner, YouTube & local audio ingest, optional UVR/Demucs stem separation, waveform beat/section annotation, and headless stdio MCP server for AI setlist planning.
* **Cross-Platform Desktop Packaging**: Tauri v2 installers for macOS (Apple Silicon & Intel `.dmg`/`.pkg`), Windows (`.exe`/`.msi`), and Linux (`.AppImage`/`.deb`), plus in-app release detection.
