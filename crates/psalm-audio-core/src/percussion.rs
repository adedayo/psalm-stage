use std::collections::HashMap;
use std::f32::consts::{FRAC_PI_4, TAU};
use std::sync::Arc;

use serde::{Deserialize, Serialize};

use crate::pad::{parse_pad_key, PadKeyQuality};
use crate::percussion_patterns::{
    intensity_allows, CustomPercussionPattern, GrooveIntensity, HitVariant, PercussionInstrument,
    PercussionMode, PercussionStyle, ALL_PERCUSSION_INSTRUMENTS,
};

pub const DEFAULT_PERCUSSION_ROOM_MIX: f32 = 0.24;
pub const MAX_ROUND_ROBIN_SAMPLES: usize = 4;

fn default_shaper_decay() -> f32 {
    1.0
}

fn default_shaper_punch() -> f32 {
    0.5
}

fn default_shaper_trim_end() -> f32 {
    1.0
}

fn default_shaper_stereo_width() -> f32 {
    1.0
}

/// Real-time per-instrument sound shaper applied zero-alloc inside `PercVoice`.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct InstrumentSoundShaper {
    /// Duration/envelope decay multiplier (`0.2..=1.8`, default `1.0`).
    #[serde(default = "default_shaper_decay")]
    pub decay: f32,
    /// Tilt filter (`-1.0..=1.0`, default `0.0`: negative = warm LP rolloff, positive = crisp HP presence).
    #[serde(default)]
    pub tone: f32,
    /// Attack transient shaping (`0.0..=1.0`, default `0.5`: `<0.5` softens, `>0.5` boosts initial snap).
    #[serde(default = "default_shaper_punch")]
    pub punch: f32,
    /// Warm analog soft saturation (`0.0..=1.0`, default `0.0`).
    #[serde(default)]
    pub drive: f32,
    /// Sample start trim ratio (`0.0..=0.5`, default `0.0`).
    #[serde(default)]
    pub trim_start: f32,
    /// Sample end trim ratio (`0.1..=1.0`, default `1.0`).
    #[serde(default = "default_shaper_trim_end")]
    pub trim_end: f32,
    /// M/S stereo width multiplier (`0.0` = mono, `1.0` = natural, `1.5` = wide).
    #[serde(default = "default_shaper_stereo_width")]
    pub stereo_width: f32,
}

impl Default for InstrumentSoundShaper {
    fn default() -> Self {
        Self {
            decay: 1.0,
            tone: 0.0,
            punch: 0.5,
            drive: 0.0,
            trim_start: 0.0,
            trim_end: 1.0,
            stereo_width: 1.0,
        }
    }
}

impl InstrumentSoundShaper {
    pub fn clamped(mut self) -> Self {
        self.decay = if self.decay.is_finite() {
            self.decay.clamp(0.2, 1.8)
        } else {
            1.0
        };
        self.tone = if self.tone.is_finite() {
            self.tone.clamp(-1.0, 1.0)
        } else {
            0.0
        };
        self.punch = if self.punch.is_finite() {
            self.punch.clamp(0.0, 1.0)
        } else {
            0.5
        };
        self.drive = if self.drive.is_finite() {
            self.drive.clamp(0.0, 1.0)
        } else {
            0.0
        };
        self.trim_start = if self.trim_start.is_finite() {
            self.trim_start.clamp(0.0, 0.5)
        } else {
            0.0
        };
        self.trim_end = if self.trim_end.is_finite() {
            self.trim_end.clamp((self.trim_start + 0.05).max(0.1), 1.0)
        } else {
            1.0
        };
        self.stereo_width = if self.stereo_width.is_finite() {
            self.stereo_width.clamp(0.0, 1.5)
        } else {
            1.0
        };
        self
    }

    pub fn is_neutral(&self) -> bool {
        (self.decay - 1.0).abs() < 0.01
            && self.tone.abs() < 0.01
            && (self.punch - 0.5).abs() < 0.01
            && self.drive < 0.01
            && self.trim_start < 0.005
            && (self.trim_end - 1.0).abs() < 0.005
            && (self.stereo_width - 1.0).abs() < 0.01
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct PercussionChannelConfig {
    pub instrument: PercussionInstrument,
    pub enabled: bool,
    /// Channel mix level: 0.0..=1.5
    pub gain: f32,
    /// Stereo pan: -1.0..=1.0
    pub pan: f32,
    /// Per-channel pitch tuning in semitones (`-12.0..=12.0`), useful for Gangan, Djembe, Toms, and custom WAVs.
    #[serde(default)]
    pub tune_semitones: f32,
    /// When true (default for `SteelDrum`), automatically tunes pitch to the active song key.
    #[serde(default)]
    pub follow_song_key: bool,
    /// Optional single-file WAV/FLAC/MP3 override path for this individual instrument channel.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sample_path: Option<String>,
    /// Per-channel real-time sound sculpting parameters.
    #[serde(default)]
    pub shaper: InstrumentSoundShaper,
    /// Optional linked saved custom instrument sound preset id.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sound_preset_id: Option<String>,
    /// Optional display name for the linked saved custom instrument sound preset.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sound_preset_name: Option<String>,
}

impl PercussionChannelConfig {
    pub fn default_for(instrument: PercussionInstrument) -> Self {
        Self {
            instrument,
            enabled: true,
            gain: instrument.default_gain(),
            pan: instrument.default_pan(),
            tune_semitones: 0.0,
            follow_song_key: instrument.is_key_pitched_by_default(),
            sample_path: None,
            shaper: InstrumentSoundShaper::default(),
            sound_preset_id: None,
            sound_preset_name: None,
        }
    }

    pub fn clamped(mut self) -> Self {
        self.gain = if self.gain.is_finite() {
            self.gain.clamp(0.0, 1.5)
        } else {
            self.instrument.default_gain()
        };
        self.pan = if self.pan.is_finite() {
            self.pan.clamp(-1.0, 1.0)
        } else {
            self.instrument.default_pan()
        };
        self.tune_semitones = if self.tune_semitones.is_finite() {
            self.tune_semitones.clamp(-12.0, 12.0)
        } else {
            0.0
        };
        self.shaper = self.shaper.clamped();
        self
    }
}

pub fn default_percussion_channels() -> Vec<PercussionChannelConfig> {
    ALL_PERCUSSION_INSTRUMENTS
        .iter()
        .copied()
        .map(PercussionChannelConfig::default_for)
        .collect()
}

/// Decoded stereo percussion one-shot stored in pre-loaded sample kit memory.
#[derive(Debug, Clone)]
pub struct LoadedPercSample {
    pub sample_rate: u32,
    pub left: Vec<f32>,
    pub right: Vec<f32>,
}

/// Multi-instrument (20 instruments x 4 variants) round-robin sample bank swapped atomically on command.
#[derive(Debug, Clone)]
pub struct PercussionSampleKitData {
    pub kit_name: String,
    /// Indexed by `instrument.index() * 4 + variant.index()`. Holds up to 4 round-robin variations.
    pub slots: Vec<Vec<Arc<LoadedPercSample>>>,
}

impl PercussionSampleKitData {
    pub fn empty(kit_name: impl Into<String>) -> Self {
        Self {
            kit_name: kit_name.into(),
            slots: vec![Vec::new(); ALL_PERCUSSION_INSTRUMENTS.len() * HitVariant::ALL.len()],
        }
    }

    pub fn set_slot(
        &mut self,
        instrument: PercussionInstrument,
        variant: HitVariant,
        sample: Arc<LoadedPercSample>,
    ) {
        let idx = instrument.index() * 4 + variant.index();
        if let Some(bucket) = self.slots.get_mut(idx) {
            bucket.clear();
            bucket.push(sample);
        }
    }

    pub fn push_round_robin(
        &mut self,
        instrument: PercussionInstrument,
        variant: HitVariant,
        sample: Arc<LoadedPercSample>,
    ) {
        let idx = instrument.index() * 4 + variant.index();
        if let Some(bucket) = self.slots.get_mut(idx) {
            if bucket.len() < MAX_ROUND_ROBIN_SAMPLES {
                bucket.push(sample);
            }
        }
    }

    pub fn resolve(
        &self,
        instrument: PercussionInstrument,
        variant: HitVariant,
        rr_index: usize,
    ) -> Option<&Arc<LoadedPercSample>> {
        let base = instrument.index() * 4;
        let exact = base + variant.index();
        if let Some(bucket) = self.slots.get(exact) {
            if !bucket.is_empty() {
                return Some(&bucket[rr_index % bucket.len()]);
            }
        }
        // Fallback to Standard sample if specific variant is absent
        if let Some(bucket) = self.slots.get(base) {
            if !bucket.is_empty() {
                return Some(&bucket[rr_index % bucket.len()]);
            }
        }
        None
    }
}

/// Complete reusable multi-section Drum Loop Session preset authored in Loop Studio.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct DrumLoopSessionPreset {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub style: PercussionStyle,
    #[serde(default = "default_session_bpm")]
    pub bpm: f64,
    #[serde(default = "default_session_ts")]
    pub time_signature: [u8; 2],
    #[serde(default)]
    pub active_instruments: Vec<PercussionInstrument>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub kit_dir: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub kit_name: Option<String>,
    #[serde(default = "default_room_mix")]
    pub room_mix: f32,
    #[serde(default)]
    pub loop_switch_timing: LoopSwitchTiming,
    #[serde(default = "default_true")]
    pub loop_transition_accent: bool,
    #[serde(default)]
    pub channels: Vec<PercussionChannelConfig>,
    #[serde(default)]
    pub sections: Vec<LoopSectionDef>,
}

fn default_session_bpm() -> f64 {
    120.0
}

fn default_session_ts() -> [u8; 2] {
    [4, 4]
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
pub enum LoopSwitchTiming {
    /// Switch loop section immediately at the exact current beat/bar phase (zero metronome break).
    #[default]
    Instant,
    /// Arm the target loop section and switch cleanly on Beat 1 of the next bar.
    NextBar,
}

/// A playable section inside a Drum Loop Session (e.g., Quiet, Groove, Build, Full).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct LoopSectionDef {
    pub id: String,
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub color: Option<String>,
    #[serde(default)]
    pub intensity: GrooveIntensity,
    /// Relative energy trim (`0.35..=1.25`), smoothly ramped (~25 ms) on section transitions.
    #[serde(default = "default_one")]
    pub gain_scale: f32,
    /// Instruments temporarily muted while this section is active (without altering user channel strips).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub muted_instruments: Vec<PercussionInstrument>,
    /// Optional dedicated pattern override for this loop section (phase-locked to the master beat clock).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub custom_pattern: Option<CustomPercussionPattern>,
}

impl LoopSectionDef {
    pub fn clamped(mut self, fallback_idx: usize) -> Self {
        self.id = self.id.trim().to_string();
        if self.id.is_empty() {
            self.id = format!("loop-sec-{}", fallback_idx + 1);
        }
        self.name = self.name.trim().to_string();
        if self.name.is_empty() {
            self.name = format!("Section {}", fallback_idx + 1);
        }
        self.gain_scale = if self.gain_scale.is_finite() {
            self.gain_scale.clamp(0.35, 1.25)
        } else {
            1.0
        };
        let mut deduped = Vec::with_capacity(self.muted_instruments.len());
        for inst in self.muted_instruments {
            if !deduped.contains(&inst) {
                deduped.push(inst);
            }
        }
        self.muted_instruments = deduped;
        self.custom_pattern = self.custom_pattern.map(|p| p.clamped_and_sorted());
        self
    }

    /// Approximate musical energy rank used to detect upward energy lifts for transition accents.
    pub fn energy_rank(&self) -> f32 {
        let base = match self.intensity {
            GrooveIntensity::Low => 1.0,
            GrooveIntensity::Medium => 2.0,
            GrooveIntensity::High => 3.0,
        };
        let mute_penalty = (self.muted_instruments.len() as f32) * 0.08;
        (base + (self.gain_scale - 0.9) * 1.2 - mute_penalty).max(0.0)
    }
}

/// Default 4-section worship/praise progression (`Quiet`, `Groove`, `Build`, `Full`).
pub fn default_loop_sections() -> Vec<LoopSectionDef> {
    vec![
        LoopSectionDef {
            id: "quiet".to_string(),
            name: "Quiet".to_string(),
            color: Some("cyan".to_string()),
            intensity: GrooveIntensity::Low,
            gain_scale: 0.78,
            muted_instruments: Vec::new(),
            custom_pattern: None,
        },
        LoopSectionDef {
            id: "groove".to_string(),
            name: "Groove".to_string(),
            color: Some("emerald".to_string()),
            intensity: GrooveIntensity::Medium,
            gain_scale: 0.90,
            muted_instruments: Vec::new(),
            custom_pattern: None,
        },
        LoopSectionDef {
            id: "build".to_string(),
            name: "Build".to_string(),
            color: Some("amber".to_string()),
            intensity: GrooveIntensity::High,
            gain_scale: 0.95,
            muted_instruments: vec![PercussionInstrument::Bell],
            custom_pattern: None,
        },
        LoopSectionDef {
            id: "full".to_string(),
            name: "Full".to_string(),
            color: Some("rose".to_string()),
            intensity: GrooveIntensity::High,
            gain_scale: 1.05,
            muted_instruments: Vec::new(),
            custom_pattern: None,
        },
    ]
}

pub fn normalize_loop_sections(sections: Vec<LoopSectionDef>) -> Vec<LoopSectionDef> {
    if sections.is_empty() {
        return default_loop_sections();
    }
    sections
        .into_iter()
        .take(9)
        .enumerate()
        .map(|(idx, s)| s.clamped(idx))
        .collect()
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct PercussionLockConfig {
    #[serde(default)]
    pub mode: PercussionMode,
    #[serde(default)]
    pub style: PercussionStyle,
    #[serde(default)]
    pub intensity: GrooveIntensity,
    #[serde(default = "default_one")]
    pub gain: f32,
    #[serde(default)]
    pub iem_send: f32,
    #[serde(default = "default_true")]
    pub follow_sections: bool,
    #[serde(default = "default_room_mix")]
    pub room_mix: f32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub kit_name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub kit_dir: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub custom_pattern: Option<CustomPercussionPattern>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub channels: Vec<PercussionChannelConfig>,
    /// Playable sections for Drum Loop Sessions (`Quiet`, `Groove`, `Build`, `Full`, etc.).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub loop_sections: Vec<LoopSectionDef>,
    /// Starting / active loop section ID when this slot is selected.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub active_loop_section_id: Option<String>,
    /// Whether section changes switch immediately (phase-locked) or on the next bar's Beat 1.
    #[serde(default)]
    pub loop_switch_timing: LoopSwitchTiming,
    /// Optional Beat-1 crash/swell accent when stepping up to a higher-energy loop section.
    #[serde(default = "default_true")]
    pub loop_transition_accent: bool,
    /// Optional ID of the saved `DrumLoopSessionPreset` attached to this slot.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub loop_session_id: Option<String>,
    /// Optional display name of the saved `DrumLoopSessionPreset` attached to this slot.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub loop_session_name: Option<String>,
}

fn default_one() -> f32 {
    1.0
}

fn default_true() -> bool {
    true
}

fn default_room_mix() -> f32 {
    DEFAULT_PERCUSSION_ROOM_MIX
}

impl Default for PercussionLockConfig {
    fn default() -> Self {
        Self {
            mode: PercussionMode::Off,
            style: PercussionStyle::Worship44,
            intensity: GrooveIntensity::Medium,
            gain: 0.9,
            iem_send: 0.0,
            follow_sections: true,
            room_mix: DEFAULT_PERCUSSION_ROOM_MIX,
            kit_name: None,
            kit_dir: None,
            custom_pattern: None,
            channels: default_percussion_channels(),
            loop_sections: Vec::new(),
            active_loop_section_id: None,
            loop_switch_timing: LoopSwitchTiming::Instant,
            loop_transition_accent: true,
            loop_session_id: None,
            loop_session_name: None,
        }
    }
}

/// Maps a song section name (e.g., "Verse 1", "Chorus", "Bridge", "Praise Break")
/// to an appropriate groove intensity.
pub fn section_intensity_from_name(name: &str) -> GrooveIntensity {
    let lower = name.to_ascii_lowercase();
    if lower.contains("bridge")
        || lower.contains("vamp")
        || lower.contains("praise")
        || lower.contains("shout")
        || lower.contains("solo")
        || lower.contains("build")
        || lower.contains("climax")
    {
        GrooveIntensity::High
    } else if lower.contains("chorus")
        || lower.contains("pre-chorus")
        || lower.contains("prechorus")
        || lower.contains("turnaround")
        || lower.contains("hook")
        || lower.contains("refrain")
    {
        GrooveIntensity::Medium
    } else {
        // Intro, Verse, Tag, Prayer, Outro, Interlude, Sermon
        GrooveIntensity::Low
    }
}

/// Pre-allocated stereo delay buffer matching stretcher group delay when layering percussion on stems.
#[derive(Debug, Clone)]
pub struct PercussionDelayBuffer {
    buffer_l: Vec<f32>,
    buffer_r: Vec<f32>,
    write_pos: usize,
}

impl PercussionDelayBuffer {
    pub fn new(capacity: usize) -> Self {
        let cap = capacity.max(64);
        Self {
            buffer_l: vec![0.0; cap],
            buffer_r: vec![0.0; cap],
            write_pos: 0,
        }
    }

    pub fn clear(&mut self) {
        self.buffer_l.fill(0.0);
        self.buffer_r.fill(0.0);
        self.write_pos = 0;
    }

    #[inline]
    pub fn process_stereo(&mut self, l: f32, r: f32, delay_samples: usize) -> (f32, f32) {
        if delay_samples == 0 {
            return (l, r);
        }
        let cap = self.buffer_l.len();
        let delay = delay_samples.min(cap - 1);
        let read_pos = (self.write_pos + cap - delay) % cap;
        let out_l = self.buffer_l[read_pos];
        let out_r = self.buffer_r[read_pos];
        self.buffer_l[self.write_pos] = l;
        self.buffer_r[self.write_pos] = r;
        self.write_pos = (self.write_pos + 1) % cap;
        (out_l, out_r)
    }
}

/// Lightweight zero-alloc stereo studio room ambience for percussion glue.
#[derive(Debug, Clone)]
struct PercRoomReverb {
    comb_l1: Vec<f32>,
    comb_l2: Vec<f32>,
    comb_r1: Vec<f32>,
    comb_r2: Vec<f32>,
    idx_l1: usize,
    idx_l2: usize,
    idx_r1: usize,
    idx_r2: usize,
    damp_l: f32,
    damp_r: f32,
    hp_l: f32,
    hp_r: f32,
}

impl PercRoomReverb {
    fn new(sample_rate: u32) -> Self {
        let scale = (sample_rate.max(8000) as f32 / 44_100.0).max(0.25);
        let len = |base: usize| ((base as f32 * scale) as usize).max(32);
        Self {
            comb_l1: vec![0.0; len(1117)],
            comb_l2: vec![0.0; len(1499)],
            comb_r1: vec![0.0; len(1181)],
            comb_r2: vec![0.0; len(1553)],
            idx_l1: 0,
            idx_l2: 0,
            idx_r1: 0,
            idx_r2: 0,
            damp_l: 0.0,
            damp_r: 0.0,
            hp_l: 0.0,
            hp_r: 0.0,
        }
    }

    fn clear(&mut self) {
        self.comb_l1.fill(0.0);
        self.comb_l2.fill(0.0);
        self.comb_r1.fill(0.0);
        self.comb_r2.fill(0.0);
        self.idx_l1 = 0;
        self.idx_l2 = 0;
        self.idx_r1 = 0;
        self.idx_r2 = 0;
        self.damp_l = 0.0;
        self.damp_r = 0.0;
        self.hp_l = 0.0;
        self.hp_r = 0.0;
    }

    #[inline]
    fn process_stereo(&mut self, in_l: f32, in_r: f32) -> (f32, f32) {
        // High-pass input to room so sub-kick energy never muddies the stereo tail
        let clean_l = in_l - self.hp_l;
        self.hp_l = self.hp_l * 0.96 + in_l * 0.04;
        let clean_r = in_r - self.hp_r;
        self.hp_r = self.hp_r * 0.96 + in_r * 0.04;

        let fb = 0.56_f32;
        let dl1 = self.comb_l1[self.idx_l1];
        let dl2 = self.comb_l2[self.idx_l2];
        let dr1 = self.comb_r1[self.idx_r1];
        let dr2 = self.comb_r2[self.idx_r2];

        self.damp_l = self.damp_l * 0.42 + (dl1 + dl2) * 0.29;
        self.damp_r = self.damp_r * 0.42 + (dr1 + dr2) * 0.29;

        // Slight cross-channel injection for natural studio stereo bloom
        self.comb_l1[self.idx_l1] = clean_l + (dl1 + dr2 * 0.14) * fb;
        self.comb_l2[self.idx_l2] = clean_l * 0.85 + (self.damp_l) * fb;
        self.comb_r1[self.idx_r1] = clean_r + (dr1 + dl2 * 0.14) * fb;
        self.comb_r2[self.idx_r2] = clean_r * 0.85 + (self.damp_r) * fb;

        self.idx_l1 = (self.idx_l1 + 1) % self.comb_l1.len();
        self.idx_l2 = (self.idx_l2 + 1) % self.comb_l2.len();
        self.idx_r1 = (self.idx_r1 + 1) % self.comb_r1.len();
        self.idx_r2 = (self.idx_r2 + 1) % self.comb_r2.len();

        ((dl1 + dl2) * 0.42, (dr1 + dr2) * 0.42)
    }
}

#[inline]
fn instrument_room_send(inst: PercussionInstrument) -> f32 {
    match inst {
        PercussionInstrument::Kick => 0.10,
        PercussionInstrument::SubBoom => 0.04,
        PercussionInstrument::Snare => 0.44,
        PercussionInstrument::HiHat => 0.22,
        PercussionInstrument::Toms => 0.48,
        PercussionInstrument::Cymbals => 0.56,
        PercussionInstrument::Gangan => 0.40,
        PercussionInstrument::Djembe => 0.38,
        PercussionInstrument::Sekere => 0.30,
        PercussionInstrument::Bata => 0.36,
        PercussionInstrument::Omele => 0.34,
        PercussionInstrument::HandDrums => 0.36,
        PercussionInstrument::Tambourine => 0.48,
        PercussionInstrument::Shaker => 0.24,
        PercussionInstrument::Claps => 0.62,
        PercussionInstrument::Clave => 0.28,
        PercussionInstrument::Bell => 0.34,
        PercussionInstrument::SteelDrum => 0.52,
        PercussionInstrument::Timbales => 0.42,
        PercussionInstrument::Maracas => 0.26,
    }
}

/// Fixed-capacity voice slot for hybrid sample + multi-layer acoustic DSP synthesis.
#[derive(Debug, Clone)]
struct PercVoice {
    active: bool,
    instrument: PercussionInstrument,
    variant: HitVariant,
    style: PercussionStyle,
    age_sec: f32,
    duration_sec: f32,
    velocity: f32,
    pitch_mul: f32,
    key_pc: usize,
    key_minor: bool,
    phase_a: f32,
    phase_b: f32,
    phase_c: f32,
    phase_d: f32,
    phase_e: f32,
    phase_f: f32,
    bp_z1: f32,
    bp_z2: f32,
    hp_z1: f32,
    hp_z2: f32,
    rng_state: u32,
    sample_ref: Option<Arc<LoadedPercSample>>,
    sample_pos: f64,
    sample_step: f64,
    sample_end_frame: usize,
    shaper: InstrumentSoundShaper,
    tone_lp_l: f32,
    tone_lp_r: f32,
    flam_delay_frames: u32,
}

impl Default for PercVoice {
    fn default() -> Self {
        Self {
            active: false,
            instrument: PercussionInstrument::Kick,
            variant: HitVariant::Standard,
            style: PercussionStyle::Worship44,
            age_sec: 0.0,
            duration_sec: 0.1,
            velocity: 0.0,
            pitch_mul: 1.0,
            key_pc: 0,
            key_minor: false,
            phase_a: 0.0,
            phase_b: 0.0,
            phase_c: 0.0,
            phase_d: 0.0,
            phase_e: 0.0,
            phase_f: 0.0,
            bp_z1: 0.0,
            bp_z2: 0.0,
            hp_z1: 0.0,
            hp_z2: 0.0,
            rng_state: 0x9E37_79B9,
            sample_ref: None,
            sample_pos: 0.0,
            sample_step: 1.0,
            sample_end_frame: 0,
            shaper: InstrumentSoundShaper::default(),
            tone_lp_l: 0.0,
            tone_lp_r: 0.0,
            flam_delay_frames: 0,
        }
    }
}

impl PercVoice {
    #[inline]
    fn next_noise(&mut self) -> f32 {
        let mut x = self.rng_state;
        x ^= x << 13;
        x ^= x >> 17;
        x ^= x << 5;
        self.rng_state = x.max(1);
        ((x as i32) as f32) / (i32::MAX as f32)
    }

    #[allow(clippy::too_many_arguments)]
    fn trigger(
        &mut self,
        instrument: PercussionInstrument,
        variant: HitVariant,
        style: PercussionStyle,
        velocity: f32,
        tune_semitones: f32,
        follow_song_key: bool,
        song_key_pc: usize,
        song_key_minor: bool,
        seed: u32,
        engine_sample_rate: u32,
        sample_opt: Option<Arc<LoadedPercSample>>,
        shaper: InstrumentSoundShaper,
    ) {
        self.active = true;
        self.instrument = instrument;
        self.variant = variant;
        self.style = style;
        self.age_sec = 0.0;
        self.velocity = velocity.clamp(0.05, 1.0);
        self.key_pc = if follow_song_key { song_key_pc % 12 } else { 0 };
        self.key_minor = follow_song_key && song_key_minor;
        // Subtle organic round-robin pitch variation (±0.8%, reduced to ±0.15% for melodic SteelDrum)
        let jitter_amt = if instrument == PercussionInstrument::SteelDrum {
            0.003
        } else {
            0.016
        };
        let pitch_jitter = (((seed >> 16) & 0xFF) as f32 / 255.0 - 0.5) * jitter_amt;
        let tune_ratio = 2.0_f32.powf(tune_semitones.clamp(-12.0, 12.0) / 12.0);
        self.pitch_mul = (1.0 + pitch_jitter) * tune_ratio;
        self.phase_a = 0.0;
        self.phase_b = 0.0;
        self.phase_c = 0.0;
        self.phase_d = 0.0;
        self.phase_e = 0.0;
        self.phase_f = 0.0;
        self.bp_z1 = 0.0;
        self.bp_z2 = 0.0;
        self.hp_z1 = 0.0;
        self.hp_z2 = 0.0;
        self.rng_state = seed.max(1);
        self.shaper = shaper.clamped();
        self.tone_lp_l = 0.0;
        self.tone_lp_r = 0.0;
        self.flam_delay_frames = 0;

        if let Some(samp) = sample_opt {
            let key_ratio = if follow_song_key && instrument == PercussionInstrument::SteelDrum {
                let variant_semi = match variant {
                    HitVariant::Standard => 0.0,
                    HitVariant::Accent => 7.0,
                    HitVariant::Soft => 12.0,
                    HitVariant::Special => if song_key_minor { 3.0 } else { 4.0 },
                };
                2.0_f64.powf(((song_key_pc % 12) as f64 + variant_semi) / 12.0)
            } else {
                1.0
            };
            self.sample_step =
                (samp.sample_rate.max(8000) as f64 / engine_sample_rate.max(8000) as f64)
                    * (self.pitch_mul as f64)
                    * key_ratio;
            let total_len = samp.left.len();
            let start_frame = ((total_len as f32 * self.shaper.trim_start) as usize)
                .min(total_len.saturating_sub(1));
            let end_frame = ((total_len as f32 * self.shaper.trim_end) as usize)
                .max((start_frame + 64).min(total_len))
                .min(total_len);
            self.sample_pos = start_frame as f64;
            self.sample_end_frame = end_frame;
            let trimmed_frames = end_frame.saturating_sub(start_frame);
            let raw_dur =
                (trimmed_frames as f32 / samp.sample_rate.max(8000) as f32).max(0.02);
            self.duration_sec = (raw_dur * self.shaper.decay.min(1.0)).max(0.02);
            self.sample_ref = Some(samp);
            return;
        }

        self.sample_ref = None;
        self.sample_pos = 0.0;
        self.sample_step = 1.0;
        self.sample_end_frame = 0;
        let base_dur = match instrument {
            PercussionInstrument::Kick => 0.28,
            PercussionInstrument::Snare => match (style, variant) {
                (PercussionStyle::AcousticCajon, _) => 0.18,
                (_, HitVariant::Soft) => 0.10,
                _ => 0.22,
            },
            PercussionInstrument::HiHat => match variant {
                HitVariant::Accent => 0.26,
                _ => 0.065,
            },
            PercussionInstrument::Toms => match variant {
                HitVariant::Soft => 0.42, // Deep floor tom sustain
                HitVariant::Accent => 0.28,
                _ => 0.34,
            },
            PercussionInstrument::Cymbals => match variant {
                HitVariant::Accent => 1.25, // Crash swell
                HitVariant::Special => 0.42, // Splash
                _ => 0.55, // Ride ping / bell
            },
            PercussionInstrument::SubBoom => 0.85,
            PercussionInstrument::Gangan => 0.38,
            PercussionInstrument::Djembe => match variant {
                HitVariant::Soft => 0.34, // Deep goblet bass
                _ => 0.24,
            },
            PercussionInstrument::Sekere => match variant {
                HitVariant::Special => 0.24,
                HitVariant::Accent => 0.18,
                _ => 0.13,
            },
            PercussionInstrument::Bata => 0.24,
            PercussionInstrument::Omele => 0.16,
            PercussionInstrument::HandDrums => match (style, variant) {
                (PercussionStyle::Amapiano, HitVariant::Special) => 0.36,
                (_, HitVariant::Special) => 0.32,
                _ => 0.26,
            },
            PercussionInstrument::Tambourine => match variant {
                HitVariant::Accent => 0.22,
                _ => 0.11,
            },
            PercussionInstrument::Shaker => match variant {
                HitVariant::Accent => 0.085,
                _ => 0.058,
            },
            PercussionInstrument::Claps => 0.28,
            PercussionInstrument::Clave => 0.065,
            PercussionInstrument::Bell => 0.21,
            PercussionInstrument::SteelDrum => 0.52,
            PercussionInstrument::Timbales => 0.26,
            PercussionInstrument::Maracas => 0.11,
        };
        self.duration_sec = (base_dur * self.shaper.decay).clamp(0.03, 2.5);
    }

    #[inline]
    fn apply_shaper(&mut self, mut l: f32, mut r: f32, t: f32) -> (f32, f32) {
        let sh = self.shaper;
        // Attack punch shaping (first ~15 ms)
        if (sh.punch - 0.5).abs() > 0.01 && t < 0.02 {
            let p_gain = if sh.punch < 0.5 {
                let attack_sec = 0.001 + (0.5 - sh.punch) * 0.028;
                (t / attack_sec).clamp(0.0, 1.0)
            } else {
                let boost = (sh.punch - 0.5) * 1.45;
                1.0 + boost * (-t * 140.0).exp()
            };
            l *= p_gain;
            r *= p_gain;
        }

        // One-pole tilt tone filter (negative = warm LP, positive = crisp high presence)
        if sh.tone.abs() > 0.01 {
            let alpha = if sh.tone < 0.0 {
                (0.55 + sh.tone * 0.48).clamp(0.06, 0.55)
            } else {
                0.18
            };
            self.tone_lp_l += alpha * (l - self.tone_lp_l);
            self.tone_lp_r += alpha * (r - self.tone_lp_r);
            if sh.tone < 0.0 {
                let amt = (-sh.tone).clamp(0.0, 1.0);
                l = l * (1.0 - amt) + self.tone_lp_l * amt;
                r = r * (1.0 - amt) + self.tone_lp_r * amt;
            } else {
                let amt = sh.tone * 0.95;
                l += (l - self.tone_lp_l) * amt;
                r += (r - self.tone_lp_r) * amt;
            }
        }

        // Warm analog saturation with gain compensation
        if sh.drive > 0.01 {
            let k = 1.0 + sh.drive * 2.5;
            let norm = (1.0 + sh.drive * 0.9).tanh().max(0.2);
            l = (l * k).tanh() / norm;
            r = (r * k).tanh() / norm;
        }

        // M/S stereo width shaping (0.0 = mono, 1.0 = natural, 1.5 = wide)
        if (sh.stereo_width - 1.0).abs() > 0.01 {
            let mid = (l + r) * 0.5;
            let side = (l - r) * 0.5 * sh.stereo_width;
            l = (mid + side).clamp(-1.5, 1.5);
            r = (mid - side).clamp(-1.5, 1.5);
        }

        // Decay envelope shaping for shorter/tighter tails (and gentle fade-out at end)
        let norm_t = (t / self.duration_sec.max(0.02)).clamp(0.0, 1.0);
        if sh.decay < 0.99 {
            let env = (1.0 - norm_t).powf(0.45 + (1.0 - sh.decay) * 1.4);
            l *= env;
            r *= env;
        } else if norm_t > 0.92 {
            let fade = ((1.0 - norm_t) / 0.08).clamp(0.0, 1.0);
            l *= fade;
            r *= fade;
        }

        (l, r)
    }

    #[inline]
    fn next_sample_stereo(&mut self, inv_sr: f32) -> (f32, f32) {
        if !self.active {
            return (0.0, 0.0);
        }

        if self.flam_delay_frames > 0 {
            self.flam_delay_frames -= 1;
            return (0.0, 0.0);
        }

        let t = self.age_sec;
        self.age_sec += inv_sr;

        if let Some(ref samp) = self.sample_ref {
            let idx = self.sample_pos as usize;
            let end_idx = self.sample_end_frame.min(samp.left.len());
            if idx >= end_idx || t >= self.duration_sec {
                self.active = false;
                return (0.0, 0.0);
            }
            let frac = (self.sample_pos - idx as f64) as f32;
            let next_idx = (idx + 1).min(end_idx.saturating_sub(1));
            let mut l = samp.left[idx] * (1.0 - frac) + samp.left[next_idx] * frac;
            let mut r = samp.right[idx] * (1.0 - frac) + samp.right[next_idx] * frac;
            self.sample_pos += self.sample_step;
            let frames_left = end_idx.saturating_sub(idx);
            let fade_frames = (samp.sample_rate as usize / 333).max(16);
            if frames_left < fade_frames {
                let fade = frames_left as f32 / fade_frames as f32;
                l *= fade;
                r *= fade;
            }
            let (sl, sr) = self.apply_shaper(l, r, t);
            return (sl * self.velocity, sr * self.velocity);
        }

        if t >= self.duration_sec {
            self.active = false;
            return (0.0, 0.0);
        }

        let pm = self.pitch_mul;
        let (raw_l, raw_r) = match self.instrument {
            PercussionInstrument::Kick => {
                // 3-layer acoustic kick: sub sweep + resonant shell thump + beater click
                let pitch_env = (-t * 44.0).exp();
                let start_hz = if self.variant == HitVariant::Soft {
                    118.0
                } else {
                    165.0
                } * pm;
                let end_hz = if self.style == PercussionStyle::Amapiano {
                    44.0
                } else {
                    48.5
                } * pm;
                let freq = end_hz + (start_hz - end_hz) * pitch_env;
                self.phase_a = (self.phase_a + freq * inv_sr).fract();
                self.phase_b = (self.phase_b + (112.0 * pm) * inv_sr).fract();
                self.phase_c = (self.phase_c + (1650.0 * pm) * inv_sr).fract();

                let sub = (self.phase_a * TAU).sin() * (-t * 12.5).exp();
                let chest = (self.phase_b * TAU).sin() * (-t * 28.0).exp() * 0.34;
                let n = self.next_noise();
                self.bp_z1 = self.bp_z1 * 0.65 + n * 0.35;
                let beater =
                    ((self.phase_c * TAU).sin() * 0.65 + self.bp_z1 * 0.45) * (-t * 240.0).exp();
                let click_amt = if self.variant == HitVariant::Soft {
                    0.18
                } else {
                    0.34
                };
                let mono = ((sub + chest) * 1.12 + beater * click_amt).tanh() * 0.94;
                (mono, mono)
            }
            PercussionInstrument::Snare => {
                let is_cajon = self.style == PercussionStyle::AcousticCajon;
                let is_rim = self.variant == HitVariant::Soft && !is_cajon;
                if is_rim {
                    // Warm wooden cross-stick
                    self.phase_a = (self.phase_a + 885.0 * pm * inv_sr).fract();
                    self.phase_b = (self.phase_b + 1620.0 * pm * inv_sr).fract();
                    let env = (-t * 64.0).exp();
                    let mono = ((self.phase_a * TAU).sin() * 0.66
                        + (self.phase_b * TAU).sin() * 0.34)
                        * env
                        * 0.80;
                    (mono, mono * 0.96)
                } else if is_cajon {
                    // Acoustic wooden cajon bass/slap
                    let f1 = (152.0 + 98.0 * (-t * 52.0).exp()) * pm;
                    self.phase_a = (self.phase_a + f1 * inv_sr).fract();
                    let body = (self.phase_a * TAU).sin() * (-t * 22.0).exp() * 0.72;
                    let n = self.next_noise();
                    self.bp_z1 = self.bp_z1 * 0.72 + n * 0.28;
                    let slap = (n - self.bp_z1) * (-t * 34.0).exp() * 0.58;
                    let mono = (body + slap).tanh() * 0.88;
                    (mono, mono * 0.98)
                } else {
                    // Acoustic snare: dual shell modes + dual-band snare wire shimmer + rim accent
                    let f1 = (192.0 + 75.0 * (-t * 78.0).exp()) * pm;
                    let f2 = 326.0 * pm;
                    self.phase_a = (self.phase_a + f1 * inv_sr).fract();
                    self.phase_b = (self.phase_b + f2 * inv_sr).fract();
                    let shell = ((self.phase_a * TAU).sin() * 0.64
                        + (self.phase_b * TAU).sin() * 0.36)
                        * (-t * 26.0).exp();
                    let n = self.next_noise();
                    let hp1 = n - self.hp_z1 * 0.84;
                    self.hp_z1 = n;
                    self.bp_z1 = self.bp_z1 * 0.62 + hp1 * 0.38;
                    let wire_body = hp1 - self.bp_z1 * 0.35;
                    let wire_env = (-t * 19.5).exp();
                    let rim = if self.variant == HitVariant::Accent {
                        self.phase_c = (self.phase_c + 1240.0 * pm * inv_sr).fract();
                        (self.phase_c * TAU).sin() * (-t * 54.0).exp() * 0.32
                    } else {
                        0.0
                    };
                    let l = (shell * 0.56 + rim + wire_body * wire_env * 0.66).tanh() * 0.88;
                    let r = (shell * 0.56 + rim + (wire_body * 0.92 + hp1 * 0.08) * wire_env * 0.66)
                        .tanh()
                        * 0.88;
                    (l, r)
                }
            }
            PercussionInstrument::HiHat => {
                // 6 inharmonic metallic partials + 2nd-order HPF + crisp stick tip transient
                let freqs = [205.0, 304.0, 370.0, 523.0, 540.0, 800.0];
                self.phase_a = (self.phase_a + freqs[0] * pm * inv_sr).fract();
                self.phase_b = (self.phase_b + freqs[1] * pm * inv_sr).fract();
                self.phase_c = (self.phase_c + freqs[2] * pm * inv_sr).fract();
                self.phase_d = (self.phase_d + freqs[3] * pm * inv_sr).fract();
                self.phase_e = (self.phase_e + freqs[4] * pm * inv_sr).fract();
                self.phase_f = (self.phase_f + freqs[5] * pm * inv_sr).fract();
                let sq = |p: f32| if p < 0.5 { 1.0 } else { -1.0 };
                let metal = (sq(self.phase_a)
                    + sq(self.phase_b)
                    + sq(self.phase_c)
                    + sq(self.phase_d)
                    + sq(self.phase_e)
                    + sq(self.phase_f))
                    * 0.14
                    + self.next_noise() * 0.42;
                let hp1 = metal - self.hp_z1 * 0.90;
                self.hp_z1 = metal;
                let hp2 = hp1 - self.hp_z2 * 0.86;
                self.hp_z2 = hp1;
                let decay = if self.variant == HitVariant::Accent {
                    13.5
                } else {
                    58.0
                };
                let tip = (-t * 220.0).exp() * 0.35;
                let mono = (hp2 + hp1 * tip) * (-t * decay).exp() * 0.58;
                (mono, mono * 0.96)
            }
            PercussionInstrument::HandDrums => {
                if self.style == PercussionStyle::Amapiano && self.variant == HitVariant::Special {
                    // Iconic Amapiano Log Drum: woody resonant pitch drop + soft FM growl
                    let f_sweep = (60.0 + 62.0 * (-t * 34.0).exp()) * pm;
                    self.phase_a = (self.phase_a + f_sweep * inv_sr).fract();
                    self.phase_b = (self.phase_b + (f_sweep * 2.01) * inv_sr).fract();
                    let mod_sig = (self.phase_b * TAU).sin() * 0.78 * (-t * 20.0).exp();
                    let carrier = ((self.phase_a * TAU) + mod_sig).sin();
                    let knock = (-t * 145.0).exp() * (self.phase_b * TAU).sin() * 0.28;
                    let mono = (carrier * (-t * 9.0).exp() * 0.94 + knock).tanh() * 0.95;
                    (mono, mono)
                } else if self.variant == HitVariant::Special {
                    // Expressive African Talking Drum (upward scoop + warm overtone + light skin attack)
                    let glide = 1.0 - (-t * 16.5).exp();
                    let freq = (146.0 + 142.0 * glide) * pm;
                    self.phase_a = (self.phase_a + freq * inv_sr).fract();
                    self.phase_b = (self.phase_b + freq * 1.56 * inv_sr).fract();
                    self.phase_c = (self.phase_c + freq * 2.13 * inv_sr).fract();
                    let skin = self.next_noise() * (-t * 110.0).exp() * 0.22;
                    let body = (self.phase_a * TAU).sin() * 0.72
                        + (self.phase_b * TAU).sin() * 0.24
                        + (self.phase_c * TAU).sin() * 0.10;
                    let mono = (body * (-t * 10.5).exp() + skin).tanh() * 0.88;
                    (mono, mono * 0.96)
                } else {
                    // Circular membrane conga / djembe (fundamental + 1.56 + 2.13 modal ratios)
                    let base = if self.variant == HitVariant::Accent {
                        268.0
                    } else if self.variant == HitVariant::Soft {
                        162.0
                    } else {
                        212.0
                    } * pm;
                    let freq = base + 92.0 * (-t * 68.0).exp();
                    self.phase_a = (self.phase_a + freq * inv_sr).fract();
                    self.phase_b = (self.phase_b + freq * 1.56 * inv_sr).fract();
                    self.phase_c = (self.phase_c + freq * 2.13 * inv_sr).fract();
                    let tone = ((self.phase_a * TAU).sin() * 0.72
                        + (self.phase_b * TAU).sin() * 0.22
                        + (self.phase_c * TAU).sin() * 0.12)
                        * (-t * 14.0).exp();
                    let slap_noise = if self.variant == HitVariant::Accent {
                        let n = self.next_noise();
                        let hp = n - self.hp_z1 * 0.74;
                        self.hp_z1 = n;
                        hp * (-t * 58.0).exp() * 0.42
                    } else {
                        0.0
                    };
                    let mono = (tone * 0.82 + slap_noise).tanh() * 0.88;
                    (mono, mono)
                }
            }
            PercussionInstrument::Tambourine => {
                // Multi-zill brass jingle pairs + realistic double-bounce micro-shimmer
                self.phase_a = (self.phase_a + 4920.0 * pm * inv_sr).fract();
                self.phase_b = (self.phase_b + 6280.0 * pm * inv_sr).fract();
                self.phase_c = (self.phase_c + 7840.0 * pm * inv_sr).fract();
                self.phase_d = (self.phase_d + 9320.0 * pm * inv_sr).fract();
                let zills = (self.phase_a * TAU).sin() * 0.30
                    + (self.phase_b * TAU).sin() * 0.30
                    + (self.phase_c * TAU).sin() * 0.24
                    + (self.phase_d * TAU).sin() * 0.18;
                let n = self.next_noise();
                let hp = n - self.hp_z1 * 0.92;
                self.hp_z1 = n;

                let bounce = |dt: f32, rate: f32| -> f32 {
                    if dt < 0.0 {
                        0.0
                    } else {
                        (-dt * rate).exp()
                    }
                };
                let env = if self.variant == HitVariant::Accent {
                    (bounce(t, 28.0) + bounce(t - 0.017, 26.0) * 0.72 + bounce(t - 0.036, 18.0) * 0.58)
                        .min(1.2)
                } else {
                    (bounce(t, 44.0) + bounce(t - 0.015, 38.0) * 0.55).min(1.1)
                };
                let attack = (t / 0.003).min(1.0);
                let l = (zills * 0.46 + hp * 0.54) * attack * env * 0.70;
                let r = ((zills * 0.50 + hp * 0.50) * 0.96) * attack * env * 0.70;
                (l, r)
            }
            PercussionInstrument::Shaker => {
                // Dual-grain cabasa/maraca bead envelope with resonant high-band shaping
                let n = self.next_noise();
                self.bp_z1 = self.bp_z1 * 0.54 + n * 0.46;
                let hp = self.bp_z1 - self.hp_z1 * 0.87;
                self.hp_z1 = self.bp_z1;
                let attack_sec = if self.variant == HitVariant::Accent {
                    0.006
                } else {
                    0.015
                };
                let attack = (t / attack_sec).min(1.0);
                let decay = if self.variant == HitVariant::Accent {
                    34.0
                } else {
                    48.0
                };
                let grain_tail = if t > 0.018 {
                    (-(t - 0.018) * 55.0).exp() * 0.25
                } else {
                    0.0
                };
                let mono = hp * (attack * (-t * decay).exp() + grain_tail) * 0.85;
                (mono, mono * 0.94)
            }
            PercussionInstrument::Claps => {
                // Upgraded 10-layer stereo human handclap ensemble (organic choir/congregation feel)
                let burst_env = |dt: f32, rate: f32| -> f32 {
                    if dt < 0.0 {
                        0.0
                    } else {
                        (-dt * rate).exp()
                    }
                };
                let spread = match self.variant {
                    HitVariant::Soft => 0.55,
                    HitVariant::Accent => 1.25,
                    HitVariant::Special => 1.55,
                    HitVariant::Standard => 1.0,
                };
                // 10+ staggered human hands distributed across the stereo field (0..44 ms)
                let taps_l = [
                    (0.000, 1.00, 175.0),
                    (0.004 * spread, 0.86, 165.0),
                    (0.009 * spread, 0.92, 160.0),
                    (0.015 * spread, 0.80, 155.0),
                    (0.022 * spread, 0.88, 150.0),
                    (0.031 * spread, 0.72, 145.0),
                ];
                let taps_r = [
                    (0.002 * spread, 0.90, 170.0),
                    (0.007 * spread, 0.94, 165.0),
                    (0.013 * spread, 0.84, 160.0),
                    (0.019 * spread, 0.92, 155.0),
                    (0.027 * spread, 0.78, 148.0),
                    (0.036 * spread, 0.68, 140.0),
                ];
                let mut env_l = 0.0_f32;
                for (delay, gain, rate) in taps_l {
                    env_l += burst_env(t - delay, rate) * gain;
                }
                let mut env_r = 0.0_f32;
                for (delay, gain, rate) in taps_r {
                    env_r += burst_env(t - delay, rate) * gain;
                }
                let tail_l = burst_env(t - 0.034 * spread, 17.5) * 0.88;
                let tail_r = burst_env(t - 0.037 * spread, 16.5) * 0.90;
                env_l = (env_l * 0.46 + tail_l).min(1.55);
                env_r = (env_r * 0.46 + tail_r).min(1.55);

                let n_l = self.next_noise();
                let n_r = self.next_noise();
                self.bp_z1 = self.bp_z1 * 0.72 + n_l * 0.28;
                let bp_l = self.bp_z1 - self.hp_z1 * 0.78;
                self.hp_z1 = self.bp_z1;

                self.bp_z2 = self.bp_z2 * 0.74 + n_r * 0.26;
                let bp_r = self.bp_z2 - self.hp_z2 * 0.76;
                self.hp_z2 = self.bp_z2;

                let warmth = (self.phase_a * TAU).sin() * (-t * 42.0).exp() * 0.14;
                self.phase_a = (self.phase_a + (290.0 * pm) * inv_sr).fract();

                let l = ((bp_l * 0.92 + bp_r * 0.24 + warmth) * env_l * 1.48).tanh() * 0.88;
                let r = ((bp_r * 0.92 + bp_l * 0.24 + warmth) * env_r * 1.48).tanh() * 0.88;
                (l, r)
            }
            PercussionInstrument::Toms => {
                // Resonant acoustic maple toms: High (Accent), Mid (Standard), Floor (Soft), Flam (Special)
                let (f_end, f_start, decay) = match self.variant {
                    HitVariant::Accent => (148.0 * pm, 235.0 * pm, 9.2),
                    HitVariant::Soft => (76.0 * pm, 128.0 * pm, 6.4),
                    HitVariant::Special => (108.0 * pm, 184.0 * pm, 7.6),
                    HitVariant::Standard => (112.0 * pm, 186.0 * pm, 7.8),
                };
                let f = f_end + (f_start - f_end) * (-t * 28.0).exp();
                self.phase_a = (self.phase_a + f * inv_sr).fract();
                self.phase_b = (self.phase_b + (f * 1.58) * inv_sr).fract();
                self.phase_c = (self.phase_c + (f * 2.18) * inv_sr).fract();
                let stick = self.next_noise() * (-t * 210.0).exp() * 0.34;
                let body = (self.phase_a * TAU).sin() * 0.78 * (-t * decay).exp()
                    + (self.phase_b * TAU).sin() * 0.24 * (-t * (decay * 1.7)).exp()
                    + (self.phase_c * TAU).sin() * 0.10 * (-t * (decay * 2.5)).exp();
                let flam = if self.variant == HitVariant::Special && t >= 0.018 {
                    let dt = t - 0.018;
                    (self.phase_a * TAU).sin() * 0.48 * (-dt * (decay * 1.2)).exp()
                } else {
                    0.0
                };
                let mono = ((body + stick + flam) * 1.28).tanh() * 0.88;
                (mono, mono * 0.96)
            }
            PercussionInstrument::Cymbals => {
                // Ride ping (Standard), Crash swell (Accent), Ride bell (Soft), Splash (Special)
                let (decay_rate, bell_mix, noise_mix) = match self.variant {
                    HitVariant::Accent => (2.4, 0.22, 0.56),
                    HitVariant::Soft => (5.2, 0.68, 0.22),
                    HitVariant::Special => (6.8, 0.30, 0.58),
                    HitVariant::Standard => (4.6, 0.42, 0.36),
                };
                const F: [f32; 6] = [342.0, 514.0, 761.0, 1138.0, 1692.0, 2531.0];
                let phases = [
                    &mut self.phase_a,
                    &mut self.phase_b,
                    &mut self.phase_c,
                    &mut self.phase_d,
                    &mut self.phase_e,
                    &mut self.phase_f,
                ];
                let mut metal_l = 0.0_f32;
                let mut metal_r = 0.0_f32;
                for (i, p) in phases.into_iter().enumerate() {
                    *p = (*p + F[i] * pm * inv_sr).fract();
                    let s = if *p < 0.5 { 1.0 } else { -1.0 };
                    if (i & 1) == 0 {
                        metal_l += s;
                        metal_r += s * 0.76;
                    } else {
                        metal_l += s * 0.76;
                        metal_r += s;
                    }
                }
                let n = self.next_noise();
                let hp = n - self.hp_z1 * 0.88;
                self.hp_z1 = n;
                let bell_ping = (self.phase_d * TAU).sin() * (-t * 11.0).exp() * bell_mix;
                let attack = (t / 0.005).min(1.0);
                let env = attack * (-t * decay_rate).exp();
                let raw_l = (metal_l * 0.11 + hp * noise_mix + bell_ping) * env * 0.78;
                let raw_r = (metal_r * 0.11 + hp * noise_mix * 0.94 + bell_ping) * env * 0.78;
                (raw_l, raw_r)
            }
            PercussionInstrument::SubBoom => {
                // Deep worship sub drop / 808 chorus boom
                let f_start = if self.variant == HitVariant::Accent { 96.0 } else { 82.0 } * pm;
                let f_end = if self.variant == HitVariant::Soft { 36.0 } else { 42.0 } * pm;
                let f = f_end + (f_start - f_end) * (-t * 14.0).exp();
                self.phase_a = (self.phase_a + f * inv_sr).fract();
                self.phase_b = (self.phase_b + (f * 2.0) * inv_sr).fract();
                let attack = (t / 0.004).min(1.0);
                let env = attack * (-t * 3.2).exp();
                let sig = ((self.phase_a * TAU).sin() * 0.90 + (self.phase_b * TAU).sin() * 0.16) * env;
                let mono = (sig * 1.35).tanh() * 0.92;
                (mono, mono)
            }
            PercussionInstrument::Gangan => {
                // Authentic Yoruba Gangan (Hourglass Talking Drum) with leather-cord squeeze pitch bends
                let f = match self.variant {
                    HitVariant::Standard => (148.0 + 112.0 * (1.0 - (-t * 14.5).exp())) * pm,
                    HitVariant::Accent => (228.0 + 106.0 * (1.0 - (-t * 18.0).exp())) * pm,
                    HitVariant::Soft => (142.0 - 26.0 * (1.0 - (-t * 12.0).exp())) * pm,
                    HitVariant::Special => {
                        let rise = (1.0 - (-t * 22.0).exp()) * 128.0;
                        let dip = if t > 0.085 {
                            ((t - 0.085) * 420.0).min(88.0)
                        } else {
                            0.0
                        };
                        (155.0 + rise - dip).max(110.0) * pm
                    }
                };
                self.phase_a = (self.phase_a + f * inv_sr).fract();
                self.phase_b = (self.phase_b + (f * 1.62) * inv_sr).fract();
                self.phase_c = (self.phase_c + (f * 2.38) * inv_sr).fract();
                let n = self.next_noise();
                self.bp_z1 = self.bp_z1 * 0.58 + n * 0.42;
                let stick = self.bp_z1 * (-t * 195.0).exp() * 0.38;
                let skin = (self.phase_a * TAU).sin() * 0.80 * (-t * 7.8).exp()
                    + (self.phase_b * TAU).sin() * 0.26 * (-t * 13.5).exp()
                    + (self.phase_c * TAU).sin() * 0.12 * (-t * 22.0).exp();
                let mono = ((skin + stick) * 1.32).tanh() * 0.90;
                (mono, mono * 0.97)
            }
            PercussionInstrument::Djembe => {
                // West African Djembe: Helmholtz goblet bass (Soft), open tone (Standard), dry slap (Accent), flam (Special)
                let (f_base, f_peak, slap_amt, decay) = match self.variant {
                    HitVariant::Soft => (88.0 * pm, 134.0 * pm, 0.16, 8.2),
                    HitVariant::Accent => (285.0 * pm, 430.0 * pm, 0.68, 18.0),
                    HitVariant::Special => (210.0 * pm, 340.0 * pm, 0.48, 14.0),
                    HitVariant::Standard => (195.0 * pm, 275.0 * pm, 0.30, 12.0),
                };
                let f = f_base + (f_peak - f_base) * (-t * 36.0).exp();
                self.phase_a = (self.phase_a + f * inv_sr).fract();
                self.phase_b = (self.phase_b + (f * 1.74) * inv_sr).fract();
                let n = self.next_noise();
                let hp = n - self.hp_z1 * 0.72;
                self.hp_z1 = n;
                let slap = hp * (-t * 165.0).exp() * slap_amt;
                let body = (self.phase_a * TAU).sin() * 0.78 * (-t * decay).exp()
                    + (self.phase_b * TAU).sin() * 0.28 * (-t * (decay * 1.8)).exp();
                let mono = ((body + slap) * 1.26).tanh() * 0.88;
                (mono, mono)
            }
            PercussionInstrument::Sekere => {
                // Authentic Beaded Calabash Gourd: woody bottom-palm thump + coarse beaded net cascade
                let n1 = self.next_noise();
                let n2 = self.next_noise();
                self.bp_z1 = self.bp_z1 * 0.48 + n1 * 0.52;
                let beads_l = self.bp_z1 - self.hp_z1 * 0.74;
                self.hp_z1 = self.bp_z1;
                self.bp_z2 = self.bp_z2 * 0.48 + n2 * 0.52;
                let beads_r = self.bp_z2 - self.hp_z2 * 0.74;
                self.hp_z2 = self.bp_z2;

                self.phase_b = (self.phase_b + (92.0 * pm) * inv_sr).fract();
                let grain = 0.68 + 0.32 * (self.phase_b * TAU).sin().abs();

                let (bead_env, gourd_amt) = match self.variant {
                    HitVariant::Accent => ((t / 0.006).min(1.0) * (-t * 21.0).exp(), 0.58),
                    HitVariant::Soft => ((t / 0.018).min(1.0) * (-t * 32.0).exp() * 0.65, 0.0),
                    HitVariant::Special => ((t / 0.032).min(1.0) * (-t * 14.0).exp(), 0.25),
                    HitVariant::Standard => ((t / 0.011).min(1.0) * (-t * 26.0).exp(), 0.16),
                };

                let f_gourd = (315.0 + 45.0 * (-t * 60.0).exp()) * pm;
                self.phase_a = (self.phase_a + f_gourd * inv_sr).fract();
                let gourd = (self.phase_a * TAU).sin() * (-t * 36.0).exp() * gourd_amt;

                let l = (beads_l * grain * bead_env * 1.12 + gourd).clamp(-1.0, 1.0) * 0.84;
                let r = (beads_r * grain * bead_env * 1.12 + gourd).clamp(-1.0, 1.0) * 0.84;
                (l, r)
            }
            PercussionInstrument::Bata => {
                // Double-headed Yoruba Bata drum
                let (f_end, f_start, decay) = match self.variant {
                    HitVariant::Soft => (124.0 * pm, 178.0 * pm, 9.5),
                    HitVariant::Accent => (360.0 * pm, 540.0 * pm, 21.0),
                    _ => (255.0 * pm, 390.0 * pm, 16.5),
                };
                let f = f_end + (f_start - f_end) * (-t * 48.0).exp();
                self.phase_a = (self.phase_a + f * inv_sr).fract();
                self.phase_b = (self.phase_b + (f * 2.04) * inv_sr).fract();
                let snap = self.next_noise() * (-t * 230.0).exp() * 0.42;
                let body = (self.phase_a * TAU).sin() * 0.75 * (-t * decay).exp()
                    + (self.phase_b * TAU).sin() * 0.25 * (-t * (decay * 1.9)).exp();
                let mono = ((body + snap) * 1.25).tanh() * 0.84;
                (mono, mono)
            }
            PercussionInstrument::Omele => {
                // High taut Yoruba Omele rhythmic chatter drum
                let f = match self.variant {
                    HitVariant::Accent => 440.0 * pm,
                    HitVariant::Soft => 315.0 * pm,
                    _ => 382.0 * pm,
                } * (1.0 + 0.16 * (-t * 52.0).exp());
                self.phase_a = (self.phase_a + f * inv_sr).fract();
                self.phase_b = (self.phase_b + (f * 1.56) * inv_sr).fract();
                let stick = self.next_noise() * (-t * 260.0).exp() * 0.34;
                let osc = (self.phase_a * TAU).sin() * 0.74 + (self.phase_b * TAU).sin() * 0.26;
                let mono = (osc * (-t * 26.0).exp() + stick) * 0.80;
                (mono, mono)
            }
            PercussionInstrument::SteelDrum => {
                // Key-Synced Caribbean Steelpan! Tunes automatically to active Song Key (Major/Minor)
                let interval_semi = match self.variant {
                    HitVariant::Standard => 0.0,
                    HitVariant::Accent => 7.0,
                    HitVariant::Soft => 12.0,
                    HitVariant::Special => if self.key_minor { 3.0 } else { 4.0 },
                };
                let midi_semi = (self.key_pc as f32) + interval_semi;
                let f1 = 261.6256 * 2.0_f32.powf(midi_semi / 12.0) * pm;
                let f2 = f1 * 2.0;
                let f3 = f1 * 2.998;
                self.phase_a = (self.phase_a + f1 * inv_sr).fract();
                self.phase_b = (self.phase_b + f2 * inv_sr).fract();
                self.phase_c = (self.phase_c + f3 * inv_sr).fract();
                let attack = (t / 0.004).min(1.0);
                let mallet = self.next_noise() * (-t * 280.0).exp() * 0.14;
                let p1 = (self.phase_a * TAU).sin() * 0.62 * (-t * 5.6).exp();
                let p2 = (self.phase_b * TAU).sin() * 0.36 * (-t * 8.4).exp();
                let p3 = (self.phase_c * TAU).sin() * 0.14 * (-t * 14.0).exp();
                let sig = (p1 + p2 + p3 + mallet) * attack * 0.84;
                let pan_mod = 0.94 + 0.06 * (self.phase_c * TAU).sin();
                (sig, sig * pan_mod)
            }
            PercussionInstrument::Timbales => {
                // Bright metallic-shell Latin/Praise Timbales (High/Low/Rimshot/Cascara)
                let (f, decay, rim) = match self.variant {
                    HitVariant::Accent => (335.0 * pm, 11.5, 0.52),
                    HitVariant::Soft => (225.0 * pm, 9.5, 0.18),
                    HitVariant::Special => (1480.0 * pm, 32.0, 0.40),
                    HitVariant::Standard => (295.0 * pm, 11.0, 0.28),
                };
                self.phase_a = (self.phase_a + f * inv_sr).fract();
                self.phase_b = (self.phase_b + (f * 1.54) * inv_sr).fract();
                let click = self.next_noise() * (-t * 220.0).exp() * rim;
                let shell = ((self.phase_a * TAU).sin() * 0.72 + (self.phase_b * TAU).sin() * 0.32)
                    * (-t * decay).exp();
                let mono = ((shell + click) * 1.2).tanh() * 0.82;
                (mono, mono)
            }
            PercussionInstrument::Maracas => {
                // Crisp dual-gourd stereo maracas
                let n_l = self.next_noise();
                let n_r = self.next_noise();
                let hp_l = n_l - self.hp_z1 * 0.84;
                self.hp_z1 = n_l;
                let hp_r = n_r - self.hp_z2 * 0.84;
                self.hp_z2 = n_r;
                let rise = if self.variant == HitVariant::Accent { 0.007 } else { 0.014 };
                let decay = if self.variant == HitVariant::Accent { 38.0 } else { 48.0 };
                let env = (t / rise).min(1.0) * (-t * decay).exp();
                (hp_l * env * 0.68, hp_r * env * 0.68)
            }
            PercussionInstrument::Clave => {
                // Rosewood dual-mode body resonance + wood click
                let pitch_drop = 1.0 + 0.020 * (-t * 150.0).exp();
                let f1 = if self.variant == HitVariant::Soft {
                    2140.0
                } else {
                    2480.0
                } * pm
                    * pitch_drop;
                let f2 = f1 * 1.52;
                self.phase_a = (self.phase_a + f1 * inv_sr).fract();
                self.phase_b = (self.phase_b + f2 * inv_sr).fract();
                let click = self.next_noise() * (-t * 320.0).exp() * 0.25;
                let osc = (self.phase_a * TAU).sin() * 0.76 + (self.phase_b * TAU).sin() * 0.28;
                let mono = (osc * (-t * 82.0).exp() + click) * 0.78;
                (mono, mono)
            }
            PercussionInstrument::Bell => {
                // African High/Low Agogo or Funk/Gospel damped cowbell
                let is_agogo = matches!(
                    self.style,
                    PercussionStyle::Afrobeat
                        | PercussionStyle::HighlifePraise
                        | PercussionStyle::AlujoPraise
                        | PercussionStyle::Woro
                        | PercussionStyle::Makossa
                );
                let (f1, f2, f3) = if is_agogo {
                    if self.variant == HitVariant::Soft {
                        (665.0 * pm, 998.0 * pm, 1680.0 * pm)
                    } else {
                        (935.0 * pm, 1408.0 * pm, 2345.0 * pm)
                    }
                } else {
                    (562.0 * pm, 845.0 * pm, 1390.0 * pm)
                };
                self.phase_a = (self.phase_a + f1 * inv_sr).fract();
                self.phase_b = (self.phase_b + f2 * inv_sr).fract();
                self.phase_c = (self.phase_c + f3 * inv_sr).fract();
                let sq = |p: f32| if p < 0.5 { 1.0 } else { -1.0 };
                let raw_bell = sq(self.phase_a) * 0.36
                    + (self.phase_b * TAU).sin() * 0.48
                    + (self.phase_c * TAU).sin() * 0.16 * (-t * 48.0).exp();
                self.bp_z1 = self.bp_z1 * 0.68 + raw_bell * 0.32;
                let mono = self.bp_z1 * (-t * 22.0).exp() * 0.68;
                (mono, mono)
            }
        };

        let (sl, sr) = self.apply_shaper(raw_l, raw_r, t);
        (sl * self.velocity, sr * self.velocity)
    }
}

const MAX_PERC_VOICES: usize = 40;

/// Lightweight zero-alloc stereo cymbal swell/crash voice for Beat-1 Loop Section energy lifts.
#[derive(Debug, Clone)]
struct TransitionCrashVoice {
    active: bool,
    elapsed_sec: f32,
    velocity: f32,
    phases: [f32; 6],
    hp_l: f32,
    hp_prev_l: f32,
    hp_r: f32,
    hp_prev_r: f32,
    lp_l: f32,
    lp_r: f32,
    seed: u32,
}

impl Default for TransitionCrashVoice {
    fn default() -> Self {
        Self {
            active: false,
            elapsed_sec: 0.0,
            velocity: 0.0,
            phases: [0.0; 6],
            hp_l: 0.0,
            hp_prev_l: 0.0,
            hp_r: 0.0,
            hp_prev_r: 0.0,
            lp_l: 0.0,
            lp_r: 0.0,
            seed: 0xC4A5_9123,
        }
    }
}

impl TransitionCrashVoice {
    fn trigger(&mut self, velocity: f32) {
        self.active = true;
        self.elapsed_sec = 0.0;
        self.velocity = velocity.clamp(0.15, 0.85);
        self.phases = [0.0; 6];
    }

    fn reset(&mut self) {
        self.active = false;
        self.elapsed_sec = 0.0;
        self.hp_l = 0.0;
        self.hp_prev_l = 0.0;
        self.hp_r = 0.0;
        self.hp_prev_r = 0.0;
        self.lp_l = 0.0;
        self.lp_r = 0.0;
    }

    #[inline]
    fn next_stereo(&mut self, inv_sr: f32) -> (f32, f32) {
        if !self.active {
            return (0.0, 0.0);
        }
        let t = self.elapsed_sec;
        self.elapsed_sec += inv_sr;
        if t > 1.35 {
            self.active = false;
            return (0.0, 0.0);
        }

        // Smooth attack (8 ms) + warm musical exponential shimmer decay
        let attack = (t / 0.008).min(1.0);
        let decay = (-t * 2.85).exp();
        let env = attack * decay * self.velocity * 0.24;

        // 6 inharmonic metallic bronze cymbal partials
        const FREQS: [f32; 6] = [312.0, 467.0, 691.0, 1024.0, 1511.0, 2287.0];
        let mut metal_l = 0.0_f32;
        let mut metal_r = 0.0_f32;
        for (i, &freq) in FREQS.iter().enumerate() {
            self.phases[i] = (self.phases[i] + freq * inv_sr).fract();
            let s = if self.phases[i] < 0.5 { 1.0 } else { -1.0 };
            if (i & 1) == 0 {
                metal_l += s;
                metal_r += s * 0.72;
            } else {
                metal_l += s * 0.72;
                metal_r += s;
            }
        }

        // Decorrelated stereo shimmer noise
        self.seed = self.seed.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
        let n_l = (((self.seed >> 16) as f32) / 32768.0) - 1.0;
        self.seed = self.seed.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
        let n_r = (((self.seed >> 16) as f32) / 32768.0) - 1.0;

        let raw_l = metal_l * 0.085 + n_l * 0.45;
        let raw_r = metal_r * 0.085 + n_r * 0.45;

        // Gentle high-pass (~3.2 kHz) then soft low-pass (~10 kHz) to keep it silky, never harsh
        let hp_coeff = 0.72;
        self.hp_l = hp_coeff * (self.hp_l + raw_l - self.hp_prev_l);
        self.hp_prev_l = raw_l;
        self.hp_r = hp_coeff * (self.hp_r + raw_r - self.hp_prev_r);
        self.hp_prev_r = raw_r;

        self.lp_l = self.lp_l * 0.42 + self.hp_l * 0.58;
        self.lp_r = self.lp_r * 0.42 + self.hp_r * 0.58;

        (self.lp_l * env, self.lp_r * env)
    }
}

#[derive(Debug, Clone)]
pub struct PercussionEngine {
    pub mode: PercussionMode,
    pub style: PercussionStyle,
    pub intensity: GrooveIntensity,
    pub follow_sections: bool,
    pub gain: f32,
    pub iem_send: f32,
    pub room_mix: f32,
    pub active_kit_name: Option<String>,
    pub active_kit_dir: Option<String>,
    pub custom_pattern: Option<CustomPercussionPattern>,
    pub current_step_in_cycle: Option<u8>,
    pub channels: Vec<PercussionChannelConfig>,
    /// True when the active setlist slot is a Drum Loop Session (`PercussionGroove`).
    pub loop_session_active: bool,
    /// Playable Drum Loop Sections (`Quiet`, `Groove`, `Build`, `Full`, or user-customized).
    pub loop_sections: Vec<LoopSectionDef>,
    /// Currently active index in `loop_sections`.
    pub active_loop_section_idx: usize,
    /// Armed target index in `loop_sections` when `loop_switch_timing == NextBar`.
    pub armed_loop_section_idx: Option<usize>,
    /// Controls whether section transitions happen immediately (phase-locked) or on next Beat 1.
    pub loop_switch_timing: LoopSwitchTiming,
    /// Optional subtle Beat-1 cymbal swell/accent when lifting to a higher-energy section.
    pub loop_transition_accent: bool,
    /// Optional ID of the active saved `DrumLoopSessionPreset`.
    pub active_loop_session_id: Option<String>,
    /// Optional display name of the active saved `DrumLoopSessionPreset`.
    pub active_loop_session_name: Option<String>,
    sample_rate: u32,
    voices: Vec<PercVoice>,
    next_voice_idx: usize,
    last_step_index: Option<i64>,
    last_steps_per_bar: u8,
    delay_buffer: PercussionDelayBuffer,
    room_reverb: PercRoomReverb,
    sample_kit: Option<Arc<PercussionSampleKitData>>,
    /// Per-instrument single-WAV overrides dropped onto individual channels in Loop Studio.
    instrument_overrides: HashMap<PercussionInstrument, Arc<LoadedPercSample>>,
    song_key_pc: usize,
    song_key_minor: bool,
    rr_counter: usize,
    step_seed: u32,
    section_gain_current: f32,
    section_gain_target: f32,
    pending_transition_accent: Option<f32>,
    crash_voice: TransitionCrashVoice,
}

impl PercussionEngine {
    pub fn new(sample_rate: u32) -> Self {
        let sr = sample_rate.max(8000);
        let cap = (sr as usize / 2).max(32768);
        let loop_sections = default_loop_sections();
        Self {
            mode: PercussionMode::Off,
            style: PercussionStyle::Worship44,
            intensity: GrooveIntensity::Medium,
            follow_sections: true,
            gain: 0.9,
            iem_send: 0.0,
            room_mix: DEFAULT_PERCUSSION_ROOM_MIX,
            active_kit_name: None,
            active_kit_dir: None,
            custom_pattern: None,
            current_step_in_cycle: None,
            channels: default_percussion_channels(),
            loop_session_active: false,
            loop_sections,
            active_loop_section_idx: 1, // Groove
            armed_loop_section_idx: None,
            loop_switch_timing: LoopSwitchTiming::Instant,
            loop_transition_accent: true,
            active_loop_session_id: None,
            active_loop_session_name: None,
            sample_rate: sr,
            voices: vec![PercVoice::default(); MAX_PERC_VOICES],
            next_voice_idx: 0,
            last_step_index: None,
            last_steps_per_bar: 16,
            delay_buffer: PercussionDelayBuffer::new(cap),
            room_reverb: PercRoomReverb::new(sr),
            sample_kit: None,
            instrument_overrides: HashMap::new(),
            song_key_pc: 0,
            song_key_minor: false,
            rr_counter: 0,
            step_seed: 0x1357_9BDF,
            section_gain_current: 1.0,
            section_gain_target: 1.0,
            pending_transition_accent: None,
            crash_voice: TransitionCrashVoice::default(),
        }
    }

    pub fn set_song_key(&mut self, key_raw: &str) {
        if let Some((pc, quality)) = parse_pad_key(key_raw) {
            self.song_key_pc = pc % 12;
            self.song_key_minor = quality == PadKeyQuality::Minor;
        }
    }

    pub fn set_instrument_sample(
        &mut self,
        instrument: PercussionInstrument,
        sample: Option<Arc<LoadedPercSample>>,
        sample_path: Option<String>,
    ) {
        if let Some(s) = sample {
            self.instrument_overrides.insert(instrument, s);
        } else {
            self.instrument_overrides.remove(&instrument);
        }
        if let Some(ch) = self.channels.iter_mut().find(|c| c.instrument == instrument) {
            ch.sample_path = sample_path;
        }
    }

    pub fn set_sample_rate(&mut self, sample_rate: u32) {
        let sr = sample_rate.max(8000);
        self.sample_rate = sr;
        let cap = (sr as usize / 2).max(32768);
        self.delay_buffer = PercussionDelayBuffer::new(cap);
        self.room_reverb = PercRoomReverb::new(sr);
        self.reset_transport();
    }

    pub fn set_sample_kit(&mut self, kit: Option<PercussionSampleKitData>, kit_dir: Option<String>) {
        if let Some(k) = kit {
            self.active_kit_name = Some(k.kit_name.clone());
            self.active_kit_dir = kit_dir;
            self.sample_kit = Some(Arc::new(k));
        } else {
            self.active_kit_name = None;
            self.active_kit_dir = None;
            self.sample_kit = None;
        }
    }

    pub fn set_custom_pattern(&mut self, pattern: Option<CustomPercussionPattern>) {
        let prev_spb = self.active_steps_per_bar().max(1);
        self.custom_pattern = pattern.map(|p| p.clamped_and_sorted());
        let next_spb = self.active_steps_per_bar().max(1);
        self.remap_step_cursor_for_resolution(prev_spb, next_spb);
    }

    /// Keeps `last_step_index` phase-locked when changing patterns/sections mid-bar so
    /// already-triggered subdivisions never double-fire (zero flam).
    fn remap_step_cursor_for_resolution(&mut self, prev_spb: u8, next_spb: u8) {
        if let Some(prev_step) = self.last_step_index {
            if prev_spb != next_spb && prev_spb > 0 {
                let scaled = ((prev_step as f64) * (next_spb as f64) / (prev_spb as f64)).floor() as i64;
                self.last_step_index = Some(scaled);
            }
        }
        self.last_steps_per_bar = next_spb.max(1);
    }

    pub fn reset_transport(&mut self) {
        self.last_step_index = None;
        self.current_step_in_cycle = None;
        self.armed_loop_section_idx = None;
        self.pending_transition_accent = None;
        self.crash_voice.reset();
        self.delay_buffer.clear();
        self.room_reverb.clear();
        for v in &mut self.voices {
            v.active = false;
        }
        self.sync_section_gain_target(true);
    }

    pub fn reset_step_cursor(&mut self) {
        self.last_step_index = None;
        self.current_step_in_cycle = None;
    }

    pub fn is_enabled(&self) -> bool {
        self.mode != PercussionMode::Off
    }

    pub fn is_active(&self) -> bool {
        self.is_enabled()
            || self.crash_voice.active
            || self.voices.iter().any(|v| v.active)
    }

    pub fn reset_mix(&mut self) {
        self.channels = default_percussion_channels();
        self.gain = 0.9;
        self.room_mix = DEFAULT_PERCUSSION_ROOM_MIX;
    }

    pub fn active_loop_section(&self) -> Option<&LoopSectionDef> {
        self.loop_sections.get(self.active_loop_section_idx)
    }

    pub fn armed_loop_section(&self) -> Option<&LoopSectionDef> {
        self.armed_loop_section_idx
            .and_then(|idx| self.loop_sections.get(idx))
    }

    pub fn active_loop_section_id(&self) -> Option<String> {
        self.active_loop_section().map(|s| s.id.clone())
    }

    pub fn armed_loop_section_id(&self) -> Option<String> {
        self.armed_loop_section().map(|s| s.id.clone())
    }

    pub fn set_loop_session_active(&mut self, active: bool) {
        let prev_spb = self.active_steps_per_bar().max(1);
        self.loop_session_active = active;
        if !active {
            self.armed_loop_section_idx = None;
            self.pending_transition_accent = None;
        }
        let next_spb = self.active_steps_per_bar().max(1);
        self.remap_step_cursor_for_resolution(prev_spb, next_spb);
        self.sync_section_gain_target(!active);
    }

    pub fn clear_loop_section_patterns(&mut self) {
        let prev_spb = self.active_steps_per_bar().max(1);
        for sec in &mut self.loop_sections {
            sec.custom_pattern = None;
        }
        self.active_loop_session_id = None;
        self.active_loop_session_name = None;
        let next_spb = self.active_steps_per_bar().max(1);
        self.remap_step_cursor_for_resolution(prev_spb, next_spb);
    }

    pub fn set_loop_sections(&mut self, sections: Vec<LoopSectionDef>) {
        let prev_spb = self.active_steps_per_bar().max(1);
        let prev_id = self.active_loop_section_id();
        self.loop_sections = normalize_loop_sections(sections);
        if let Some(id) = prev_id {
            if let Some(pos) = self.loop_sections.iter().position(|s| s.id == id) {
                self.active_loop_section_idx = pos;
            } else {
                self.active_loop_section_idx = self
                    .active_loop_section_idx
                    .min(self.loop_sections.len().saturating_sub(1));
            }
        } else {
            self.active_loop_section_idx = self
                .active_loop_section_idx
                .min(self.loop_sections.len().saturating_sub(1));
        }
        if let Some(armed) = self.armed_loop_section_idx {
            if armed >= self.loop_sections.len() {
                self.armed_loop_section_idx = None;
            }
        }
        if let Some(sec) = self.active_loop_section().cloned() {
            if self.loop_session_active {
                self.intensity = sec.intensity;
            }
        }
        let next_spb = self.active_steps_per_bar().max(1);
        self.remap_step_cursor_for_resolution(prev_spb, next_spb);
        self.sync_section_gain_target(false);
    }

    fn sync_section_gain_target(&mut self, snap_immediately: bool) {
        let target = if self.loop_session_active {
            self.active_loop_section()
                .map(|s| s.gain_scale.clamp(0.35, 1.25))
                .unwrap_or(1.0)
        } else {
            1.0
        };
        self.section_gain_target = target;
        if snap_immediately {
            self.section_gain_current = target;
        }
    }

    /// Commits a Loop Section switch immediately (phase-locked, zero voice cut, smooth gain ramp).
    fn commit_loop_section_now(
        &mut self,
        target_idx: usize,
        is_playing: bool,
        fire_accent_immediately: bool,
    ) {
        if target_idx >= self.loop_sections.len() {
            return;
        }
        let prev_rank = self
            .active_loop_section()
            .map(|s| s.energy_rank())
            .unwrap_or(0.0);
        let prev_spb = self.active_steps_per_bar().max(1);

        let changed = self.active_loop_section_idx != target_idx;
        self.active_loop_section_idx = target_idx;
        self.armed_loop_section_idx = None;

        let (next_intensity, next_rank) = self
            .loop_sections
            .get(target_idx)
            .map(|s| (s.intensity, s.energy_rank()))
            .unwrap_or((self.intensity, prev_rank));
        self.intensity = next_intensity;

        let next_spb = self.active_steps_per_bar().max(1);
        self.remap_step_cursor_for_resolution(prev_spb, next_spb);
        self.sync_section_gain_target(!is_playing);

        if is_playing && changed && self.loop_transition_accent && next_rank > prev_rank + 0.05 {
            let lift = ((next_rank - prev_rank) * 0.35 + 0.38).clamp(0.35, 0.78);
            if fire_accent_immediately {
                self.crash_voice.trigger(lift);
                self.pending_transition_accent = None;
            } else {
                // Schedule subtle Beat-1 crash on the upcoming bar downbeat (or immediate if already on Beat 1)
                let on_downbeat = self
                    .current_step_in_cycle
                    .map(|s| (s % next_spb.max(1)) == 0)
                    .unwrap_or(false);
                if on_downbeat {
                    self.crash_voice.trigger(lift);
                    self.pending_transition_accent = None;
                } else {
                    self.pending_transition_accent = Some(lift);
                }
            }
        } else if next_rank <= prev_rank {
            self.pending_transition_accent = None;
        }
    }

    /// Selects a Loop Section by 0-based index, obeying `loop_switch_timing` when playing.
    pub fn select_loop_section_by_idx(&mut self, idx: usize, is_playing: bool) -> bool {
        if idx >= self.loop_sections.len() {
            return false;
        }
        if is_playing && self.loop_switch_timing == LoopSwitchTiming::NextBar {
            if self.active_loop_section_idx == idx {
                self.armed_loop_section_idx = None;
            } else {
                self.armed_loop_section_idx = Some(idx);
            }
            return true;
        }
        self.commit_loop_section_now(idx, is_playing, false);
        true
    }

    pub fn select_loop_section_by_id(&mut self, id: &str, is_playing: bool) -> bool {
        let Some(idx) = self.loop_sections.iter().position(|s| s.id == id) else {
            return false;
        };
        self.select_loop_section_by_idx(idx, is_playing)
    }

    pub fn select_loop_section_by_name(&mut self, name: &str, is_playing: bool) -> bool {
        let needle = name.trim().to_ascii_lowercase();
        if needle.is_empty() {
            return false;
        }
        let exact = self
            .loop_sections
            .iter()
            .position(|s| s.name.to_ascii_lowercase() == needle);
        let idx = exact.or_else(|| {
            self.loop_sections
                .iter()
                .position(|s| s.name.to_ascii_lowercase().contains(&needle))
        });
        if let Some(i) = idx {
            self.select_loop_section_by_idx(i, is_playing)
        } else {
            false
        }
    }

    pub fn step_loop_section(&mut self, delta: i32, is_playing: bool) -> bool {
        if self.loop_sections.is_empty() {
            return false;
        }
        let base = self
            .armed_loop_section_idx
            .unwrap_or(self.active_loop_section_idx) as i32;
        let next = (base + delta).clamp(0, (self.loop_sections.len() - 1) as i32) as usize;
        self.select_loop_section_by_idx(next, is_playing)
    }

    /// Syncs `active_loop_section_idx` to the best-matching section when intensity is toggled manually.
    pub fn sync_loop_section_to_intensity(&mut self, intensity: GrooveIntensity, is_playing: bool) {
        if !self.loop_session_active || self.loop_sections.is_empty() {
            return;
        }
        if self
            .active_loop_section()
            .map(|s| s.intensity == intensity)
            .unwrap_or(false)
        {
            return;
        }
        let matched = match intensity {
            GrooveIntensity::High => self
                .loop_sections
                .iter()
                .rposition(|s| s.intensity == GrooveIntensity::High),
            _ => self
                .loop_sections
                .iter()
                .position(|s| s.intensity == intensity),
        };
        if let Some(idx) = matched {
            self.commit_loop_section_now(idx, is_playing, false);
        }
    }

    pub fn active_steps_per_bar(&self) -> u8 {
        if self.loop_session_active {
            if let Some(sec_pat) = self
                .active_loop_section()
                .and_then(|s| s.custom_pattern.as_ref())
            {
                return sec_pat.steps_per_bar;
            }
        }
        if let Some(ref custom) = self.custom_pattern {
            custom.steps_per_bar
        } else {
            self.style.pattern().steps_per_bar
        }
    }

    pub fn set_channel(
        &mut self,
        instrument: PercussionInstrument,
        enabled: Option<bool>,
        gain: Option<f32>,
        pan: Option<f32>,
        tune_semitones: Option<f32>,
        follow_song_key: Option<bool>,
        shaper: Option<InstrumentSoundShaper>,
        sound_preset_id: Option<Option<String>>,
        sound_preset_name: Option<Option<String>>,
    ) {
        if let Some(ch) = self.channels.iter_mut().find(|c| c.instrument == instrument) {
            if let Some(en) = enabled {
                ch.enabled = en;
            }
            if let Some(g) = gain {
                ch.gain = if g.is_finite() { g.clamp(0.0, 1.5) } else { ch.gain };
            }
            if let Some(p) = pan {
                ch.pan = if p.is_finite() { p.clamp(-1.0, 1.0) } else { ch.pan };
            }
            if let Some(t) = tune_semitones {
                ch.tune_semitones = if t.is_finite() {
                    t.clamp(-12.0, 12.0)
                } else {
                    ch.tune_semitones
                };
            }
            if let Some(fk) = follow_song_key {
                ch.follow_song_key = fk;
            }
            if let Some(sh) = shaper {
                ch.shaper = sh.clamped();
            }
            if let Some(pid) = sound_preset_id {
                ch.sound_preset_id = pid;
            }
            if let Some(pname) = sound_preset_name {
                ch.sound_preset_name = pname;
            }
        }
    }

    pub fn apply_lock(&mut self, lock: &PercussionLockConfig) {
        let prev_spb = self.active_steps_per_bar().max(1);
        self.mode = lock.mode;
        self.style = lock.style;
        self.intensity = lock.intensity;
        self.gain = lock.gain.clamp(0.0, 1.5);
        self.iem_send = lock.iem_send.clamp(0.0, 1.0);
        self.follow_sections = lock.follow_sections;
        self.room_mix = lock.room_mix.clamp(0.0, 1.0);
        self.custom_pattern = lock
            .custom_pattern
            .as_ref()
            .map(|p| p.clone().clamped_and_sorted());
        if lock.kit_name.is_some() {
            self.active_kit_name = lock.kit_name.clone();
        }
        if lock.channels.len() == ALL_PERCUSSION_INSTRUMENTS.len() {
            self.channels = lock.channels.iter().cloned().map(|c| c.clamped()).collect();
        } else {
            self.channels = default_percussion_channels();
            for incoming in &lock.channels {
                self.set_channel(
                    incoming.instrument,
                    Some(incoming.enabled),
                    Some(incoming.gain),
                    Some(incoming.pan),
                    Some(incoming.tune_semitones),
                    Some(incoming.follow_song_key),
                    Some(incoming.shaper),
                    Some(incoming.sound_preset_id.clone()),
                    Some(incoming.sound_preset_name.clone()),
                );
                if let Some(ch) = self
                    .channels
                    .iter_mut()
                    .find(|c| c.instrument == incoming.instrument)
                {
                    ch.sample_path = incoming.sample_path.clone();
                }
            }
        }
        self.loop_sections = normalize_loop_sections(lock.loop_sections.clone());
        self.loop_switch_timing = lock.loop_switch_timing;
        self.loop_transition_accent = lock.loop_transition_accent;
        self.active_loop_session_id = lock.loop_session_id.clone();
        self.active_loop_session_name = lock.loop_session_name.clone();
        self.armed_loop_section_idx = None;
        self.pending_transition_accent = None;
        if let Some(ref sec_id) = lock.active_loop_section_id {
            if let Some(pos) = self.loop_sections.iter().position(|s| s.id == *sec_id) {
                self.active_loop_section_idx = pos;
                if self.loop_session_active {
                    self.intensity = self.loop_sections[pos].intensity;
                }
            } else {
                self.active_loop_section_idx = self
                    .active_loop_section_idx
                    .min(self.loop_sections.len().saturating_sub(1));
            }
        } else {
            let matched = match lock.intensity {
                GrooveIntensity::Low => 0,
                GrooveIntensity::Medium => 1.min(self.loop_sections.len().saturating_sub(1)),
                GrooveIntensity::High => self.loop_sections.len().saturating_sub(1),
            };
            self.active_loop_section_idx = matched;
        }
        let next_spb = self.active_steps_per_bar().max(1);
        self.remap_step_cursor_for_resolution(prev_spb, next_spb);
        self.sync_section_gain_target(false);
    }

    /// Auditions an instrument hit immediately (for interactive step painting & pad testing).
    pub fn trigger_preview(
        &mut self,
        instrument: PercussionInstrument,
        variant: HitVariant,
        velocity: f32,
    ) {
        self.trigger_instrument_internal(instrument, variant, velocity.clamp(0.1, 1.0), false);
    }

    /// Auditions a pre-decoded one-shot sample immediately without overwriting the channel's sound.
    pub fn trigger_temporary_preview_sample(
        &mut self,
        instrument: PercussionInstrument,
        sample: Arc<LoadedPercSample>,
        velocity: f32,
        shaper: InstrumentSoundShaper,
    ) {
        self.step_seed = self
            .step_seed
            .wrapping_mul(1_664_525)
            .wrapping_add(1_013_904_223);
        let idx = self.next_voice_idx % MAX_PERC_VOICES;
        self.next_voice_idx = (idx + 1) % MAX_PERC_VOICES;
        self.voices[idx].trigger(
            instrument,
            HitVariant::Standard,
            self.style,
            velocity.clamp(0.05, 1.0),
            0.0,
            false,
            self.song_key_pc,
            self.song_key_minor,
            self.step_seed,
            self.sample_rate,
            Some(sample),
            shaper.clamped(),
        );
    }

    /// Evaluates continuous beat position (`beat_float >= 0.0`) and triggers any newly entered step.
    pub fn advance_and_trigger_step(&mut self, continuous_beat: f64, beats_per_bar: u32) {
        self.advance_and_trigger_step_forced(continuous_beat, beats_per_bar, false);
    }

    /// Evaluates continuous beat position and triggers newly entered steps (optionally bypassing `mode == Off` for Loop Studio audition).
    pub fn advance_and_trigger_step_forced(
        &mut self,
        continuous_beat: f64,
        beats_per_bar: u32,
        force_enable: bool,
    ) {
        if (!force_enable && !self.is_enabled()) || !continuous_beat.is_finite() || continuous_beat < 0.0 {
            return;
        }

        // First compute step timing using the currently active pattern resolution
        let (mut steps_per_bar, mut bars_in_cycle, mut swing) = self.resolve_active_grid_timing();

        let bpb = beats_per_bar.max(1) as f64;
        let bar_pos = continuous_beat / bpb;
        let raw_step = bar_pos * (steps_per_bar as f64);

        let step_floor = raw_step.floor();
        let step_frac = raw_step - step_floor;
        let step_int = step_floor as i64;
        let steps_per_beat = (steps_per_bar.max(1)
            / beats_per_bar.max(1).min(steps_per_bar as u32) as u8)
            .max(1) as i64;
        let step_in_bar = step_int.rem_euclid(steps_per_bar.max(1) as i64);
        let is_on_beat = (step_in_bar % steps_per_beat) == 0;
        let adjusted_step = if swing > 0.0 && !is_on_beat && (step_int & 1) == 1 {
            if step_frac < swing as f64 {
                step_int - 1
            } else {
                step_int
            }
        } else {
            step_int
        };

        if adjusted_step < 0 {
            return;
        }
        if self.last_step_index == Some(adjusted_step) {
            return;
        }
        self.last_step_index = Some(adjusted_step);

        let entered_step_in_bar = adjusted_step.rem_euclid(steps_per_bar.max(1) as i64);

        // On Beat 1 downbeat (step 0 of a bar), commit any armed NextBar Loop Section
        // and fire any scheduled Beat-1 transition accent BEFORE triggering step 0's hits.
        if self.loop_session_active && entered_step_in_bar == 0 {
            if let Some(armed_idx) = self.armed_loop_section_idx {
                self.commit_loop_section_now(armed_idx, true, true);
                let grid = self.resolve_active_grid_timing();
                steps_per_bar = grid.0;
                bars_in_cycle = grid.1;
                swing = grid.2;
                let _ = swing;
                // Re-align step index if section changed steps_per_bar
                let recomputed = ((bar_pos * (steps_per_bar as f64)).floor() as i64).max(0);
                self.last_step_index = Some(recomputed);
            } else if let Some(accent_vel) = self.pending_transition_accent.take() {
                self.crash_voice.trigger(accent_vel);
            }
        }

        let cycle_len = (steps_per_bar as i64) * (bars_in_cycle as i64);
        let step_in_cycle = self
            .last_step_index
            .unwrap_or(adjusted_step)
            .rem_euclid(cycle_len.max(1)) as u8;
        self.current_step_in_cycle = Some(step_in_cycle);

        let effective_intensity = if self.loop_session_active {
            self.active_loop_section()
                .map(|s| s.intensity)
                .unwrap_or(self.intensity)
        } else {
            self.intensity
        };

        // Zero-alloc evaluation: temporarily take per-section custom pattern if present
        let section_custom_pat = if self.loop_session_active {
            self.loop_sections
                .get_mut(self.active_loop_section_idx)
                .and_then(|s| s.custom_pattern.take())
        } else {
            None
        };

        if let Some(sec_pat) = section_custom_pat {
            for hit in &sec_pat.hits {
                if hit.step == step_in_cycle
                    && intensity_allows(hit.min_intensity, effective_intensity)
                    && !self.is_instrument_muted_by_loop_section(hit.instrument)
                {
                    self.trigger_instrument_internal(
                        hit.instrument,
                        hit.variant,
                        hit.velocity,
                        true,
                    );
                }
            }
            if let Some(sec) = self.loop_sections.get_mut(self.active_loop_section_idx) {
                sec.custom_pattern = Some(sec_pat);
            }
        } else if let Some(custom) = self.custom_pattern.take() {
            for hit in &custom.hits {
                if hit.step == step_in_cycle
                    && intensity_allows(hit.min_intensity, effective_intensity)
                    && !self.is_instrument_muted_by_loop_section(hit.instrument)
                {
                    self.trigger_instrument_internal(
                        hit.instrument,
                        hit.variant,
                        hit.velocity,
                        true,
                    );
                }
            }
            self.custom_pattern = Some(custom);
        } else {
            let spec = self.style.pattern();
            for hit in spec.hits {
                if hit.step == step_in_cycle
                    && intensity_allows(hit.min_intensity, effective_intensity)
                    && !self.is_instrument_muted_by_loop_section(hit.instrument)
                {
                    self.trigger_instrument_internal(
                        hit.instrument,
                        hit.variant,
                        hit.velocity,
                        true,
                    );
                }
            }
        }
    }

    fn resolve_active_grid_timing(&self) -> (u8, u8, f32) {
        if self.loop_session_active {
            if let Some(sec_pat) = self
                .active_loop_section()
                .and_then(|s| s.custom_pattern.as_ref())
            {
                return (sec_pat.steps_per_bar, sec_pat.bars_in_cycle, sec_pat.swing);
            }
        }
        if let Some(ref custom) = self.custom_pattern {
            (custom.steps_per_bar, custom.bars_in_cycle, custom.swing)
        } else {
            let spec = self.style.pattern();
            (spec.steps_per_bar, spec.bars_in_cycle, spec.swing)
        }
    }

    fn is_instrument_muted_by_loop_section(&self, instrument: PercussionInstrument) -> bool {
        if !self.loop_session_active {
            return false;
        }
        self.active_loop_section()
            .map(|s| s.muted_instruments.contains(&instrument))
            .unwrap_or(false)
    }

    fn trigger_instrument_internal(
        &mut self,
        instrument: PercussionInstrument,
        variant: HitVariant,
        velocity: f32,
        respect_mute: bool,
    ) {
        let (ch_enabled, tune_semi, follow_key, shaper) = self
            .channels
            .iter()
            .find(|c| c.instrument == instrument)
            .map(|c| (c.enabled, c.tune_semitones, c.follow_song_key, c.shaper))
            .unwrap_or((
                true,
                0.0,
                instrument.is_key_pitched_by_default(),
                InstrumentSoundShaper::default(),
            ));
        if respect_mute && !ch_enabled {
            return;
        }

        // Deterministic micro-humanization on velocity (±5%)
        self.step_seed = self
            .step_seed
            .wrapping_mul(1_664_525)
            .wrapping_add(1_013_904_223);
        let jitter = (((self.step_seed >> 24) as f32) / 255.0 - 0.5) * 0.10;
        let vel = (velocity * (1.0 + jitter)).clamp(0.05, 1.0);

        // Choke closed HiHat when a new HiHat triggers
        if instrument == PercussionInstrument::HiHat {
            for v in &mut self.voices {
                if v.active && v.instrument == PercussionInstrument::HiHat {
                    v.active = false;
                }
            }
        }

        let rr = self.rr_counter;
        self.rr_counter = self.rr_counter.wrapping_add(1);
        let override_sample = self.instrument_overrides.get(&instrument).cloned();
        let is_single_sample_override = override_sample.is_some();
        let sample_opt = override_sample.or_else(|| {
            self.sample_kit
                .as_ref()
                .and_then(|kit| kit.resolve(instrument, variant, rr).cloned())
        });

        let mut eff_tune = tune_semi;
        let mut eff_vel = vel;
        let mut eff_shaper = shaper.clamped();
        let mut spawn_flam = false;
        if is_single_sample_override && instrument != PercussionInstrument::SteelDrum {
            match variant {
                HitVariant::Standard => {}
                HitVariant::Accent => {
                    eff_tune = (eff_tune + 0.6).clamp(-12.0, 12.0);
                    eff_shaper.tone = (eff_shaper.tone + 0.28).clamp(-1.0, 1.0);
                    eff_shaper.punch = (eff_shaper.punch + 0.22).clamp(0.0, 1.0);
                    eff_shaper.drive = (eff_shaper.drive + 0.16).clamp(0.0, 1.0);
                    eff_vel = (eff_vel * 1.12).clamp(0.05, 1.0);
                }
                HitVariant::Soft => {
                    eff_tune = (eff_tune - 0.8).clamp(-12.0, 12.0);
                    eff_shaper.tone = (eff_shaper.tone - 0.35).clamp(-1.0, 1.0);
                    eff_shaper.decay = (eff_shaper.decay * 0.68).clamp(0.2, 1.8);
                    eff_shaper.punch = (eff_shaper.punch - 0.18).clamp(0.0, 1.0);
                    eff_vel = (eff_vel * 0.76).clamp(0.05, 1.0);
                }
                HitVariant::Special => {
                    eff_tune = (eff_tune + 0.3).clamp(-12.0, 12.0);
                    eff_shaper.tone = (eff_shaper.tone + 0.18).clamp(-1.0, 1.0);
                    eff_shaper.stereo_width = (eff_shaper.stereo_width * 1.25).clamp(0.0, 1.5);
                    spawn_flam = true;
                }
            }
        }

        let idx = self.next_voice_idx % MAX_PERC_VOICES;
        self.next_voice_idx = (idx + 1) % MAX_PERC_VOICES;
        self.voices[idx].trigger(
            instrument,
            variant,
            self.style,
            eff_vel,
            eff_tune,
            follow_key,
            self.song_key_pc,
            self.song_key_minor,
            self.step_seed,
            self.sample_rate,
            sample_opt.clone(),
            eff_shaper,
        );

        if spawn_flam {
            let flam_idx = self.next_voice_idx % MAX_PERC_VOICES;
            self.next_voice_idx = (flam_idx + 1) % MAX_PERC_VOICES;
            self.voices[flam_idx].trigger(
                instrument,
                HitVariant::Standard,
                self.style,
                (vel * 0.72).clamp(0.05, 1.0),
                (tune_semi + 1.1).clamp(-12.0, 12.0),
                follow_key,
                self.song_key_pc,
                self.song_key_minor,
                self.step_seed.wrapping_add(7919),
                self.sample_rate,
                sample_opt,
                eff_shaper,
            );
            self.voices[flam_idx].flam_delay_frames = (self.sample_rate * 22) / 1000;
        }
    }

    /// Renders one stereo sample `(l, r)` with studio room ambience and optional latency delay.
    #[inline]
    pub fn next_stereo_sample(&mut self, latency_delay_samples: usize) -> (f32, f32) {
        let inv_sr = 1.0 / (self.sample_rate as f32);
        let mut dry_l = 0.0_f32;
        let mut dry_r = 0.0_f32;
        let mut wet_in_l = 0.0_f32;
        let mut wet_in_r = 0.0_f32;

        for voice in &mut self.voices {
            if !voice.active {
                continue;
            }
            let (sl, sr) = voice.next_sample_stereo(inv_sr);
            if sl == 0.0 && sr == 0.0 {
                continue;
            }
            let (ch_gain, ch_pan) = self
                .channels
                .iter()
                .find(|c| c.instrument == voice.instrument)
                .map(|c| (if c.enabled { c.gain } else { 0.0 }, c.pan))
                .unwrap_or((1.0, 0.0));
            if ch_gain == 0.0 {
                continue;
            }
            let theta = (ch_pan.clamp(-1.0, 1.0) + 1.0) * FRAC_PI_4;
            let pan_l = sl * ch_gain * theta.cos();
            let pan_r = sr * ch_gain * theta.sin();
            dry_l += pan_l;
            dry_r += pan_r;
            let room_send = instrument_room_send(voice.instrument);
            wet_in_l += pan_l * room_send;
            wet_in_r += pan_r * room_send;
        }

        if self.crash_voice.active {
            let (cl, cr) = self.crash_voice.next_stereo(inv_sr);
            dry_l += cl;
            dry_r += cr;
            wet_in_l += cl * 0.55;
            wet_in_r += cr * 0.55;
        }

        // Smooth ~25 ms one-pole ramp for Loop Section energy scaling (zero clicks/pops)
        let ramp_coeff = (inv_sr / 0.025).min(1.0);
        self.section_gain_current +=
            (self.section_gain_target - self.section_gain_current) * ramp_coeff;

        let room_amt = self.room_mix.clamp(0.0, 1.0);
        let (sum_l, sum_r) = if room_amt > 0.001 {
            let (rev_l, rev_r) = self.room_reverb.process_stereo(wet_in_l, wet_in_r);
            (dry_l + rev_l * room_amt, dry_r + rev_r * room_amt)
        } else {
            (dry_l, dry_r)
        };

        let master = self.gain.clamp(0.0, 1.5) * self.section_gain_current.clamp(0.35, 1.25);
        let out_l = (sum_l * master).tanh();
        let out_r = (sum_r * master).tanh();

        self.delay_buffer
            .process_stereo(out_l, out_r, latency_delay_samples)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::percussion_patterns::CustomPatternHit;

    #[test]
    fn test_percussion_all_styles_produce_bounded_audio() {
        for sr in [44_100u32, 48_000, 96_000] {
            for &style in PercussionStyle::all() {
                for intensity in [
                    GrooveIntensity::Low,
                    GrooveIntensity::Medium,
                    GrooveIntensity::High,
                ] {
                    let mut engine = PercussionEngine::new(sr);
                    engine.mode = PercussionMode::PercussionOnly;
                    engine.style = style;
                    engine.intensity = intensity;

                    let bpm = 112.0;
                    let spb = 60.0 / bpm;
                    let bpb = if matches!(
                        style,
                        PercussionStyle::Woro | PercussionStyle::Worship68
                    ) {
                        6
                    } else {
                        4
                    };
                    let total_frames = ((spb * (bpb as f64) * 2.0) * sr as f64) as usize;
                    let mut peak = 0.0_f32;
                    let mut energy = 0.0_f64;

                    for frame in 0..total_frames {
                        let beat = (frame as f64 / sr as f64) / spb;
                        engine.advance_and_trigger_step(beat, bpb);
                        let (l, r) = engine.next_stereo_sample(0);
                        assert!(l.is_finite() && r.is_finite(), "NaN/Inf in {style:?}");
                        peak = peak.max(l.abs()).max(r.abs());
                        energy += (l as f64 * l as f64) + (r as f64 * r as f64);
                    }
                    let rms = (energy / (total_frames as f64 * 2.0)).sqrt();
                    assert!(
                        rms > 0.005,
                        "Expected audible RMS for {style:?} {intensity:?} @ {sr}Hz, got {rms}"
                    );
                    assert!(
                        peak <= 1.0,
                        "Expected bounded peak <= 1.0 for {style:?} {intensity:?}, got {peak}"
                    );
                }
            }
        }
    }

    #[test]
    fn test_percussion_channel_mute_and_solo_isolation() {
        let mut engine = PercussionEngine::new(48_000);
        engine.mode = PercussionMode::PercussionOnly;
        engine.style = PercussionStyle::Afrobeat;
        engine.intensity = GrooveIntensity::High;

        // Mute every instrument except Clave
        for ch in &mut engine.channels {
            ch.enabled = ch.instrument == PercussionInstrument::Clave;
        }
        let mut clave_energy = 0.0_f64;
        for f in 0..24_000 {
            let beat = (f as f64 / 48_000.0) * 2.0;
            engine.advance_and_trigger_step(beat, 4);
            let (l, r) = engine.next_stereo_sample(0);
            clave_energy += (l as f64).powi(2) + (r as f64).powi(2);
        }
        assert!(clave_energy > 0.1, "Clave-only mix should produce energy");

        // Now mute all instruments -> silence (also clear room reverb tail from prior hits)
        engine.reset_transport();
        for ch in &mut engine.channels {
            ch.enabled = false;
        }
        let mut muted_peak = 0.0_f32;
        for f in 0..24_000 {
            let beat = (f as f64 / 48_000.0) * 2.0;
            engine.advance_and_trigger_step(beat, 4);
            let (l, r) = engine.next_stereo_sample(0);
            muted_peak = muted_peak.max(l.abs()).max(r.abs());
        }
        assert_eq!(muted_peak, 0.0, "Muting all channels must produce silence");
    }

    #[test]
    fn test_percussion_delay_buffer_matches_stretcher_latency() {
        let mut engine = PercussionEngine::new(48_000);
        engine.mode = PercussionMode::Layer;
        engine.style = PercussionStyle::Worship44;
        let latency = 5760usize;

        engine.advance_and_trigger_step(0.0, 4);
        let mut first_nonzero_frame = None;
        for f in 0..(latency + 200) {
            let (l, r) = engine.next_stereo_sample(latency);
            if first_nonzero_frame.is_none() && (l.abs() > 1e-6 || r.abs() > 1e-6) {
                first_nonzero_frame = Some(f);
            }
        }
        assert_eq!(
            first_nonzero_frame,
            Some(latency),
            "Delayed percussion onset must match stretcher latency sample-for-sample"
        );
    }

    #[test]
    fn test_custom_pattern_and_sample_kit_playback() {
        let mut engine = PercussionEngine::new(48_000);
        engine.mode = PercussionMode::PercussionOnly;
        engine.room_mix = 0.0;

        let mut kit = PercussionSampleKitData::empty("UnitKit");
        kit.set_slot(
            PercussionInstrument::Kick,
            HitVariant::Standard,
            Arc::new(LoadedPercSample {
                sample_rate: 48_000,
                left: vec![0.6; 400],
                right: vec![0.6; 400],
            }),
        );
        engine.set_sample_kit(Some(kit), None);
        engine.set_custom_pattern(Some(CustomPercussionPattern {
            id: "test-loop".into(),
            name: "Test Loop".into(),
            steps_per_bar: 16,
            bars_in_cycle: 1,
            swing: 0.0,
            is_compound: false,
            time_signature: None,
            hits: vec![CustomPatternHit {
                step: 0,
                instrument: PercussionInstrument::Kick,
                velocity: 1.0,
                variant: HitVariant::Standard,
                min_intensity: GrooveIntensity::Low,
            }],
        }));

        engine.advance_and_trigger_step(0.0, 4);
        let (l, r) = engine.next_stereo_sample(0);
        assert!(
            l > 0.2 && r > 0.2,
            "Sample kit kick should play back sample buffer on step 0, got ({l}, {r})"
        );
        assert_eq!(engine.current_step_in_cycle, Some(0));
    }

    #[test]
    fn test_compound_twelve_step_swing_keeps_beats_aligned_to_click() {
        let mut engine = PercussionEngine::new(48_000);
        engine.mode = PercussionMode::PercussionOnly;
        engine.set_custom_pattern(Some(CustomPercussionPattern {
            id: "swung-12".into(),
            name: "Swung 12/8".into(),
            steps_per_bar: 12,
            bars_in_cycle: 1,
            swing: 0.15,
            is_compound: true,
            time_signature: None,
            hits: vec![
                CustomPatternHit {
                    step: 0,
                    instrument: PercussionInstrument::Kick,
                    velocity: 0.9,
                    variant: HitVariant::Standard,
                    min_intensity: GrooveIntensity::Low,
                },
                CustomPatternHit {
                    step: 3, // Beat 2 of 4/4 dotted-quarter bar (odd step index!)
                    instrument: PercussionInstrument::Snare,
                    velocity: 0.9,
                    variant: HitVariant::Standard,
                    min_intensity: GrooveIntensity::Low,
                },
            ],
        }));

        // Exactly on Beat 2 (continuous_beat = 1.0 of 4 beats): step 3 must fire immediately, not swing!
        engine.advance_and_trigger_step(1.0, 4);
        assert_eq!(
            engine.current_step_in_cycle,
            Some(3),
            "Beat 2 step 3 in a 12-step bar must fire exactly on beat 1.0 even with swing > 0"
        );
    }

    #[test]
    fn test_loop_section_instant_switch_preserves_phase_and_energy() {
        let sr = 48_000u32;
        let mut engine = PercussionEngine::new(sr);
        engine.mode = PercussionMode::PercussionOnly;
        engine.style = PercussionStyle::Worship44;
        engine.set_loop_session_active(true);
        engine.loop_switch_timing = LoopSwitchTiming::Instant;
        engine.loop_transition_accent = true;

        assert!(engine.select_loop_section_by_id("quiet", false));
        assert_eq!(engine.active_loop_section_id().as_deref(), Some("quiet"));

        // Render Bar 1 beats 0..2 in Quiet
        let bpm = 120.0;
        let spb = 60.0 / bpm;
        let half_bar_frames = (spb * 2.0 * sr as f64) as usize;
        let mut quiet_energy = 0.0_f64;
        for f in 0..half_bar_frames {
            let beat = (f as f64 / sr as f64) / spb;
            engine.advance_and_trigger_step(beat, 4);
            let (l, r) = engine.next_stereo_sample(0);
            assert!(l.is_finite() && r.is_finite());
            quiet_energy += (l as f64).powi(2) + (r as f64).powi(2);
        }
        let step_before_switch = engine.last_step_index;

        // Switch immediately mid-bar (at Beat 2) from Quiet -> Full
        assert!(engine.select_loop_section_by_id("full", true));
        assert_eq!(engine.active_loop_section_id().as_deref(), Some("full"));
        assert_eq!(
            engine.last_step_index, step_before_switch,
            "Instant switch must preserve step phase with zero double-trigger"
        );
        assert!(
            engine.pending_transition_accent.is_some(),
            "Lifting mid-bar with transition_accent enabled should schedule Beat-1 accent"
        );

        // Render next full bar (Beat 2..6), crossing Beat 4 (Bar 2 Beat 1)
        let mut full_energy = 0.0_f64;
        for f in half_bar_frames..(half_bar_frames * 3) {
            let beat = (f as f64 / sr as f64) / spb;
            engine.advance_and_trigger_step(beat, 4);
            let (l, r) = engine.next_stereo_sample(0);
            assert!(l.is_finite() && r.is_finite());
            full_energy += (l as f64).powi(2) + (r as f64).powi(2);
        }
        assert!(
            engine.pending_transition_accent.is_none(),
            "Scheduled Beat-1 transition accent must have fired cleanly on Bar 2 Beat 1"
        );
        let quiet_rms = (quiet_energy / (half_bar_frames as f64 * 2.0)).sqrt();
        let full_rms = (full_energy / ((half_bar_frames * 2) as f64 * 2.0)).sqrt();
        assert!(
            full_rms > quiet_rms * 1.15,
            "Full section RMS ({full_rms}) should be noticeably higher than Quiet ({quiet_rms})"
        );

        // Stepping back down to Quiet should NOT schedule a crash accent
        assert!(engine.select_loop_section_by_id("quiet", true));
        assert!(engine.pending_transition_accent.is_none());
    }

    #[test]
    fn test_loop_section_next_bar_quantized_switch_commits_on_beat_one() {
        let sr = 48_000u32;
        let mut engine = PercussionEngine::new(sr);
        engine.mode = PercussionMode::PercussionOnly;
        engine.style = PercussionStyle::HighlifePraise;
        engine.set_loop_session_active(true);
        engine.loop_switch_timing = LoopSwitchTiming::NextBar;
        engine.loop_transition_accent = true;
        engine.select_loop_section_by_id("quiet", false);

        // Advance into Beat 2 of Bar 1
        engine.advance_and_trigger_step(0.0, 4);
        engine.advance_and_trigger_step(1.5, 4);

        // Arm Full mid-bar
        assert!(engine.select_loop_section_by_id("full", true));
        assert_eq!(engine.active_loop_section_id().as_deref(), Some("quiet"));
        assert_eq!(engine.armed_loop_section_id().as_deref(), Some("full"));

        // Beats 2.5 and 3.75 remain in Quiet
        engine.advance_and_trigger_step(2.5, 4);
        engine.advance_and_trigger_step(3.75, 4);
        assert_eq!(engine.active_loop_section_id().as_deref(), Some("quiet"));
        assert_eq!(engine.armed_loop_section_id().as_deref(), Some("full"));

        // Crossing Beat 4.0 (Bar 2, Beat 1) commits Full atomically and fires crash accent
        engine.advance_and_trigger_step(4.0, 4);
        assert_eq!(engine.active_loop_section_id().as_deref(), Some("full"));
        assert_eq!(engine.armed_loop_section_id(), None);
        assert!(
            engine.crash_voice.active,
            "NextBar energy lift should trigger transition crash right on Beat 1"
        );
    }

    #[test]
    fn test_all_twenty_instruments_produce_bounded_audio_and_steel_drum_tracks_key() {
        let sr = 48_000u32;
        let mut engine = PercussionEngine::new(sr);
        engine.mode = PercussionMode::PercussionOnly;
        engine.room_mix = 0.0;

        for &inst in &ALL_PERCUSSION_INSTRUMENTS {
            engine.reset_transport();
            engine.trigger_preview(inst, HitVariant::Standard, 0.9);
            let mut peak = 0.0_f32;
            let mut energy = 0.0_f64;
            for _ in 0..4800 {
                let (l, r) = engine.next_stereo_sample(0);
                assert!(l.is_finite() && r.is_finite(), "NaN/Inf in {inst:?}");
                peak = peak.max(l.abs()).max(r.abs());
                energy += (l as f64).powi(2) + (r as f64).powi(2);
            }
            assert!(
                energy > 0.05 && peak <= 1.0,
                "Expected audible bounded preview for {inst:?}, energy={energy}, peak={peak}"
            );
        }

        // Verify SteelDrum auto-tracks Song Key (C vs G produces distinct waveform frequency)
        engine.reset_transport();
        engine.set_song_key("C");
        engine.trigger_preview(PercussionInstrument::SteelDrum, HitVariant::Standard, 0.9);
        let mut buf_c = Vec::with_capacity(2048);
        for _ in 0..2048 {
            buf_c.push(engine.next_stereo_sample(0).0);
        }

        engine.reset_transport();
        engine.set_song_key("G");
        engine.trigger_preview(PercussionInstrument::SteelDrum, HitVariant::Standard, 0.9);
        let mut diff_energy = 0.0_f64;
        for s_c in buf_c {
            let s_g = engine.next_stereo_sample(0).0;
            diff_energy += ((s_c - s_g) as f64).powi(2);
        }
        assert!(
            diff_energy > 1.0,
            "SteelDrum must shift pitch cleanly when song key changes from C to G (diff={diff_energy})"
        );
    }

    #[test]
    fn test_single_sample_override_variants_are_distinct_and_special_adds_flam() {
        let sr = 44_100u32;
        let len = (sr as usize * 12) / 100; // 120 ms crisp impulse burst
        let mut left = vec![0.0_f32; len];
        let mut right = vec![0.0_f32; len];
        for i in 0..len {
            let t = i as f32 / sr as f32;
            let env = (-t * 48.0).exp();
            left[i] = (t * 980.0 * TAU).sin() * env * 0.8;
            right[i] = (t * 1120.0 * TAU).sin() * env * 0.8;
        }
        let sample = Arc::new(LoadedPercSample {
            sample_rate: sr,
            left,
            right,
        });

        let render = |variant: HitVariant| -> Vec<(f32, f32)> {
            let mut eng = PercussionEngine::new(sr);
            eng.mode = PercussionMode::PercussionOnly;
            eng.room_mix = 0.0;
            eng.set_instrument_sample(
                PercussionInstrument::Claps,
                Some(Arc::clone(&sample)),
                Some("/tmp/clap.wav".into()),
            );
            eng.trigger_preview(PercussionInstrument::Claps, variant, 0.9);
            (0..((sr as usize * 18) / 100))
                .map(|_| eng.next_stereo_sample(0))
                .collect()
        };

        let std_buf = render(HitVariant::Standard);
        let acc_buf = render(HitVariant::Accent);
        let soft_buf = render(HitVariant::Soft);
        let spc_buf = render(HitVariant::Special);

        let energy = |buf: &[(f32, f32)], from: usize| -> f64 {
            buf.iter()
                .skip(from)
                .map(|(l, r)| (*l as f64).powi(2) + (*r as f64).powi(2))
                .sum()
        };

        let e_std = energy(&std_buf, 0);
        let e_acc = energy(&acc_buf, 0);
        let e_soft = energy(&soft_buf, 0);
        assert!(e_acc > e_std, "Accent energy ({e_acc}) should exceed Standard ({e_std})");
        assert!(e_soft < e_std, "Soft energy ({e_soft}) should be lower than Standard ({e_std})");

        // Special spawns a 22 ms flam hit, producing noticeably more energy after 25 ms
        let after_25ms = (sr as usize * 25) / 1000;
        let e_std_tail = energy(&std_buf, after_25ms);
        let e_spc_tail = energy(&spc_buf, after_25ms);
        assert!(
            e_spc_tail > e_std_tail * 1.15,
            "Special flam tail ({e_spc_tail}) should exceed Standard ({e_std_tail})"
        );
    }

    #[test]
    fn test_stereo_width_shaper_mono_and_wide() {
        let sr = 44_100u32;
        let len = 4096;
        let mut left = vec![0.0_f32; len];
        let mut right = vec![0.0_f32; len];
        for i in 0..len {
            let t = i as f32 / sr as f32;
            left[i] = (t * 600.0 * TAU).sin() * 0.7;
            right[i] = (t * 900.0 * TAU).sin() * 0.3;
        }
        let sample = Arc::new(LoadedPercSample {
            sample_rate: sr,
            left,
            right,
        });

        let measure_side = |width: f32| -> f64 {
            let mut eng = PercussionEngine::new(sr);
            eng.mode = PercussionMode::PercussionOnly;
            eng.room_mix = 0.0;
            eng.set_channel(
                PercussionInstrument::Claps,
                Some(true),
                Some(1.0),
                Some(0.0),
                Some(0.0),
                Some(false),
                Some(InstrumentSoundShaper {
                    stereo_width: width,
                    ..InstrumentSoundShaper::default()
                }),
                None,
                None,
            );
            eng.trigger_temporary_preview_sample(
                PercussionInstrument::Claps,
                Arc::clone(&sample),
                0.9,
                InstrumentSoundShaper {
                    stereo_width: width,
                    ..InstrumentSoundShaper::default()
                },
            );
            (0..1024)
                .map(|_| {
                    let (l, r) = eng.next_stereo_sample(0);
                    (l - r).abs() as f64
                })
                .sum()
        };

        let side_mono = measure_side(0.0);
        let side_norm = measure_side(1.0);
        let side_wide = measure_side(1.5);
        assert!(side_mono < 1e-3, "width=0.0 must collapse stereo to mono (side={side_mono})");
        assert!(
            side_wide > side_norm * 1.35,
            "width=1.5 ({side_wide}) must widen stereo beyond width=1.0 ({side_norm})"
        );
    }
}
