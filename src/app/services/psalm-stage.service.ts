import { Injectable, OnDestroy, computed, signal } from '@angular/core';
import { invoke } from '@tauri-apps/api/core';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';
import { open, save } from '@tauri-apps/plugin-dialog';
import {
  type AiHarnessInfo,
  type AppUpdateInfo,
  type AudioAnalysisResult,
  type AudioDeviceInfo,
  type CustomPercussionPattern,
  defaultLoopSections,
  defaultPercussionChannels,
  type DrumLoopSessionPreset,
  type EngineCommand,
  type EngineSnapshot,
  type ExportLoopBundleRequest,
  type ExportLoopBundleResult,
  type GeneratedSectionCues,
  type GrooveIntensity,
  type HitVariant,
  type ImportJobRequest,
  type ImportProvenance,
  type InspectedSongBundle,
  type LibraryConfig,
  type LibrarySongEntry,
  type LoopSectionDef,
  type MidiBinding,
  type MidiPortInfo,
  type MidiTarget,
  type MidiTriggerBehavior,
  type PadLayerConfig,
  type PadLockConfig,
  type PadPreset,
  type PercussionInstrument,
  type PercussionKitInfo,
  type PercussionLockConfig,
  type PercussionMode,
  type PercussionStyle,
  type RawMidiEvent,
  type SavedInstrumentSound,
  type SectionCueOptions,
  type SectionCuePlacement,
  type SectionCueTimingOverride,
  type SetlistManifest,
  type SetlistSection,
  type SetlistSummary,
  type SongManifest,
  type SoundPackImportResult,
  type SoundPackSummary,
  type StudioKitProfile,
  type ToolchainStatus,
  type WorkbenchConfig,
  type WorkbenchJobProgress,
  type YouTubeMetadata,
} from '../models/engine.models';
import {
  buildPercussionLockFromSession,
  serializeSetlistManifest,
} from '../models/setlist.helpers';

export interface LoopStudioTransportBridge {
  togglePlay: () => void;
  setBpm: (bpm: number) => void;
  adjustBpm: (delta: number) => void;
}

interface SetlistHistoryEntry {
  manifest: SetlistManifest;
  activeSlot: number | null;
  commandType: string;
  timestamp: number;
}

const SETLIST_UNDOABLE_COMMANDS = new Set<string>([
  'AddSetlistSong',
  'AddStandaloneSetlistSlot',
  'RemoveSetlistSlot',
  'MoveSetlistSlot',
  'UpdateSetlistSlotConfig',
  'BatchUpdateSetlistSlots',
  'UpsertSetlistSection',
  'RemoveSetlistSection',
  'MoveSetlistSection',
  'SetSetlistName',
  'ClearSetlist',
  'LockCurrentPercussionToSlot',
  'ClearSlotPercussionLock',
  'LockCurrentPadToSlot',
  'ClearSlotPadLock',
]);
const MAX_SETLIST_HISTORY = 30;

export interface LiveShieldOptions {
  fullscreen: boolean;
  isolate_foh_audio: boolean;
  exclusive_device_lock: boolean;
  mute_system_alerts: boolean;
  suppress_notifications: boolean;
  macos_dnd_on_shortcut: string | null;
  macos_dnd_off_shortcut: string | null;
}

export interface LiveShieldStatus {
  active: boolean;
  screen_awake: boolean;
  fullscreen_active: boolean;
  exclusive_foh_lock: boolean;
  system_audio_diverted: boolean;
  diverted_to_device: string | null;
  system_alerts_muted: boolean;
  notifications_suppressed: boolean;
  summary: string[];
  warnings: string[];
}

export const DEFAULT_LIVE_SHIELD_OPTIONS: LiveShieldOptions = {
  fullscreen: true,
  isolate_foh_audio: true,
  exclusive_device_lock: true,
  mute_system_alerts: true,
  suppress_notifications: true,
  macos_dnd_on_shortcut: null,
  macos_dnd_off_shortcut: null,
};

export const EMPTY_LIVE_SHIELD_STATUS: LiveShieldStatus = {
  active: false,
  screen_awake: false,
  fullscreen_active: false,
  exclusive_foh_lock: false,
  system_audio_diverted: false,
  diverted_to_device: null,
  system_alerts_muted: false,
  notifications_suppressed: false,
  summary: [],
  warnings: [],
};

const LIVE_SHIELD_STORAGE_KEY = 'psalm-stage:live-shield-config';

function loadPreviewLiveShieldConfig(): LiveShieldOptions {
  try {
    if (typeof localStorage === 'undefined') return { ...DEFAULT_LIVE_SHIELD_OPTIONS };
    const raw = localStorage.getItem(LIVE_SHIELD_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_LIVE_SHIELD_OPTIONS };
    const parsed = JSON.parse(raw) as Partial<LiveShieldOptions>;
    return { ...DEFAULT_LIVE_SHIELD_OPTIONS, ...parsed };
  } catch {
    return { ...DEFAULT_LIVE_SHIELD_OPTIONS };
  }
}

export function canonicalizeSourceRef(kind: 'youtube' | 'local_file', raw: string): string {
  const trimmed = raw.trim();
  if (kind === 'youtube') {
    const vMatch = /[?&]v=([A-Za-z0-9_-]+)/.exec(trimmed);
    if (vMatch?.[1]) return `youtube:${vMatch[1]}`;
    const shortMatch = /(?:youtu\.be\/|\/shorts\/|\/embed\/|\/live\/)([A-Za-z0-9_-]+)/i.exec(trimmed);
    if (shortMatch?.[1]) return `youtube:${shortMatch[1]}`;
    return `youtube:${trimmed.replace(/\/+$/, '').toLowerCase()}`;
  }
  return `file:${trimmed}`;
}

export const CHROMATIC_KEYS = [
  'C',
  'C#',
  'D',
  'Eb',
  'E',
  'F',
  'F#',
  'G',
  'Ab',
  'A',
  'Bb',
  'B',
] as const;

export const SONG_KEY_OPTIONS = [
  'Unknown',
  ...CHROMATIC_KEYS,
  ...CHROMATIC_KEYS.map((k) => `${k}m`),
] as const;

export function transposeKeyName(baseKey: string, semitones: number): string {
  const trimmed = baseKey.trim();
  if (!trimmed || trimmed.toLowerCase() === 'unknown') {
    const label = trimmed || 'Unknown';
    if (semitones === 0) return label;
    return `${label} (${semitones > 0 ? `+${semitones}` : semitones})`;
  }
  const isMinor = trimmed.endsWith('m') && !trimmed.toLowerCase().endsWith('maj');
  const rootRaw = (isMinor ? trimmed.slice(0, -1) : trimmed).trim();
  const alias: Record<string, string> = {
    Db: 'C#',
    'D#': 'Eb',
    Gb: 'F#',
    'G#': 'Ab',
    'A#': 'Bb',
  };
  const norm = alias[rootRaw] ?? rootRaw;
  const idx = CHROMATIC_KEYS.indexOf(norm as (typeof CHROMATIC_KEYS)[number]);
  if (idx < 0) return trimmed;
  const shifted = (((idx + semitones) % 12) + 12) % 12;
  return isMinor ? `${CHROMATIC_KEYS[shifted]}m` : CHROMATIC_KEYS[shifted];
}

export function computeKeySemitoneShift(originalKey: string, targetKey: string): number | null {
  const normRoot = (raw: string): number => {
    const trimmed = raw.trim();
    if (!trimmed || trimmed.toLowerCase() === 'unknown') return -1;
    const isMinor = trimmed.endsWith('m') && !trimmed.toLowerCase().endsWith('maj');
    const rootRaw = (isMinor ? trimmed.slice(0, -1) : trimmed).trim();
    const alias: Record<string, string> = {
      Db: 'C#',
      'D#': 'Eb',
      Gb: 'F#',
      'G#': 'Ab',
      'A#': 'Bb',
    };
    const norm = alias[rootRaw] ?? rootRaw;
    return CHROMATIC_KEYS.indexOf(norm as (typeof CHROMATIC_KEYS)[number]);
  };
  const origIdx = normRoot(originalKey);
  const targetIdx = normRoot(targetKey);
  if (origIdx < 0 || targetIdx < 0) return null;
  let diff = targetIdx - origIdx;
  if (diff > 6) diff -= 12;
  if (diff < -6) diff += 12;
  return diff;
}

const PREVIEW_LIBRARY_ENTRIES: LibrarySongEntry[] = [
  {
    dir: '/library/Goodness of God',
    status: 'Ready',
    song_id: 'goodness-of-god',
    title: 'Goodness of God',
    artist: 'Bethel Music',
    original_key: 'Ab',
    bpm: 63,
    time_signature: [4, 4],
    estimated_duration_sec: 294,
    section_names: ['Intro', 'Verse 1', 'Chorus', 'Verse 2', 'Bridge', 'Outro'],
    stem_names: ['drums', 'bass', 'keys', 'eg', 'vocals', 'cues'],
    has_cues: true,
    missing_files: [],
  },
  {
    dir: '/library/Gratitude',
    status: 'Ready',
    song_id: 'gratitude',
    title: 'Gratitude',
    artist: 'Brandon Lake',
    original_key: 'B',
    bpm: 78,
    time_signature: [4, 4],
    estimated_duration_sec: 312,
    section_names: ['Intro', 'Verse 1', 'Chorus', 'Bridge', 'Tag', 'Outro'],
    stem_names: ['drums', 'bass', 'keys', 'ag', 'cues'],
    has_cues: true,
    missing_files: [],
  },
  {
    dir: '/library/Living Hope',
    status: 'Ready',
    song_id: 'living-hope',
    title: 'Living Hope',
    artist: 'Phil Wickham',
    original_key: 'Eb',
    bpm: 72,
    time_signature: [4, 4],
    estimated_duration_sec: 280,
    section_names: ['Intro', 'Verse 1', 'Pre-Chorus', 'Chorus', 'Bridge', 'Outro'],
    stem_names: ['drums', 'bass', 'piano', 'eg', 'cues'],
    has_cues: true,
    missing_files: [],
  },
  {
    dir: '/library/Praise',
    status: 'Ready',
    song_id: 'praise',
    title: 'Praise',
    artist: 'Elevation Worship',
    original_key: 'A',
    bpm: 127,
    time_signature: [4, 4],
    estimated_duration_sec: 262,
    section_names: ['Intro', 'Verse 1', 'Chorus', 'Bridge', 'Outro'],
    stem_names: ['drums', 'bass', 'synths', 'eg', 'cues'],
    has_cues: true,
    missing_files: [],
  },
  {
    dir: '/library/New YouTube Import',
    status: 'NeedsSetup',
    song_id: 'new-youtube-import',
    title: 'New YouTube Import',
    artist: '',
    original_key: 'C',
    bpm: 120,
    time_signature: [4, 4],
    estimated_duration_sec: 245,
    section_names: [],
    stem_names: ['drums', 'bass', 'vocals', 'music'],
    has_cues: false,
    missing_files: [],
  },
];

const PREVIEW_TOOLCHAIN: ToolchainStatus = {
  platform: 'macos',
  ffmpeg: {
    id: 'ffmpeg',
    name: 'FFmpeg',
    available: true,
    resolved_path: '/opt/homebrew/bin/ffmpeg',
    version: 'ffmpeg 7.1 (Preview)',
    install_hint: 'brew install ffmpeg',
    purpose: 'Audio decoding, format conversion, and YouTube audio extraction',
  },
  yt_dlp: {
    id: 'yt_dlp',
    name: 'yt-dlp',
    available: true,
    resolved_path: '/opt/homebrew/bin/yt-dlp',
    version: '2025.02.19 (Preview)',
    install_hint: 'brew install yt-dlp',
    purpose: 'Downloads audio from YouTube links into the Workbench',
  },
  audio_separator: {
    id: 'audio_separator',
    name: 'UVR (audio-separator)',
    available: false,
    resolved_path: null,
    version: null,
    install_hint: 'pipx install "audio-separator[cpu]"',
    purpose: 'Local UVR neural stem separation (MDX-Net, Roformer, Demucs)',
  },
  demucs: {
    id: 'demucs',
    name: 'Demucs',
    available: false,
    resolved_path: null,
    version: null,
    install_hint: 'pipx install demucs',
    purpose: 'Alternative local 4-stem / 6-stem AI separator',
  },
};

export const DEFAULT_PAD_LAYERS: PadLayerConfig[] = [
  { enabled: true, archetype: 'WarmAnalog', register: 'Mid', tonality: 'Auto', gain: 0.85 },
  { enabled: false, archetype: 'WarmAnalog', register: 'Mid', tonality: 'Auto', gain: 0.75 },
  { enabled: false, archetype: 'WarmAnalog', register: 'Mid', tonality: 'Auto', gain: 0.75 },
  { enabled: false, archetype: 'WarmAnalog', register: 'Mid', tonality: 'Auto', gain: 0.75 },
];

export const PREVIEW_FACTORY_PAD_PRESETS: PadPreset[] = [
  {
    id: 'classic-foundation',
    name: 'Classic Foundation',
    category: 'Classic',
    is_factory: true,
    layers: [{ enabled: true, archetype: 'WarmAnalog', register: 'Mid', tonality: 'Auto', gain: 0.85 }],
    brightness: 0.55,
    shimmer: 0.2,
    pan: 0,
  },
  {
    id: 'classic-bright',
    name: 'Classic Bright',
    category: 'Classic',
    is_factory: true,
    layers: [
      { enabled: true, archetype: 'BrightSynth', register: 'Mid', tonality: 'Auto', gain: 0.8 },
      { enabled: true, archetype: 'AiryChoir', register: 'High', tonality: 'OpenFifth', gain: 0.4 },
    ],
    brightness: 0.82,
    shimmer: 0.45,
    pan: 0,
  },
  {
    id: 'classic-warm',
    name: 'Classic Warm',
    category: 'Classic',
    is_factory: true,
    layers: [
      { enabled: true, archetype: 'WarmAnalog', register: 'Low', tonality: 'OpenFifth', gain: 0.65 },
      { enabled: true, archetype: 'WarmAnalog', register: 'Mid', tonality: 'Auto', gain: 0.8 },
    ],
    brightness: 0.36,
    shimmer: 0.12,
    pan: 0,
  },
  {
    id: 'reverse-piano',
    name: 'Reverse Piano',
    category: 'Motion',
    is_factory: true,
    layers: [
      { enabled: true, archetype: 'ReversePiano', register: 'Mid', tonality: 'Auto', gain: 0.85 },
      { enabled: true, archetype: 'ReversePiano', register: 'High', tonality: 'Melodic', gain: 0.45 },
      { enabled: true, archetype: 'WarmAnalog', register: 'Mid', tonality: 'OpenFifth', gain: 0.45 },
    ],
    brightness: 0.68,
    shimmer: 0.52,
    pan: 0,
  },
  {
    id: 'minor-lament',
    name: 'Minor Lament',
    category: 'Minor',
    is_factory: true,
    layers: [
      { enabled: true, archetype: 'StringsCello', register: 'Mid', tonality: 'Minor', gain: 0.8 },
      { enabled: true, archetype: 'WarmAnalog', register: 'Low', tonality: 'OpenFifth', gain: 0.65 },
      { enabled: true, archetype: 'AiryChoir', register: 'High', tonality: 'Minor', gain: 0.45 },
    ],
    brightness: 0.44,
    shimmer: 0.36,
    pan: 0,
  },
];

const DEMO_FALLBACK_SNAPSHOT: EngineSnapshot = {
  song_id: 'demo-praise',
  active_song_dir: null,
  song_title: 'Psalm 23 Demo (Browser Preview)',
  original_key: 'G',
  current_key: 'G',
  is_playing: false,
  current_bar: 1,
  current_beat: 1,
  beats_per_bar: 4,
  current_position_sec: 0,
  total_duration_sec: 106.7,
  active_section_id: 'intro',
  armed_section_id: null,
  loop_enabled: false,
  continue_until_stopped: false,
  quantize_mode: 'NextBar',
  key_shift_semitones: 0,
  base_bpm: 72,
  current_bpm: 72,
  master_gain: 1.0,
  backing_gain: 1.0,
  click_gain: 0.85,
  click_muted: false,
  click_mode: 'AlwaysOn',
  click_intro_end_bar: 5,
  pad_enabled: false,
  pad_muted: false,
  pad_gain: 0.45,
  pad_key: 'G',
  pad_is_minor: false,
  pad_follow_song_key: true,
  pad_preset_id: 'classic-foundation',
  pad_preset_name: 'Classic Foundation',
  pad_layers: DEFAULT_PAD_LAYERS.map((l) => ({ ...l })),
  pad_brightness: 0.55,
  pad_shimmer: 0.2,
  pad_pan: 0,
  pad_crossfade_sec: 4.0,
  setlist_name: 'Sunday Morning Set',
  setlist_sections: [],
  setlist_items: [],
  active_setlist_slot: null,
  song_crossfade_progress: null,
  crossfading_from_title: null,
  percussion_mode: 'Off',
  percussion_style: 'Worship44',
  percussion_intensity: 'Medium',
  percussion_follow_sections: true,
  percussion_gain: 0.9,
  percussion_iem_send: 0.0,
  percussion_room_mix: 0.24,
  percussion_kit_name: null,
  percussion_kit_dir: null,
  percussion_custom_pattern: null,
  percussion_current_step: null,
  percussion_audition_playing: false,
  percussion_audition_bpm: 120,
  percussion_audition_bpb: 4,
  percussion_channels: defaultPercussionChannels(),
  active_slot_kind: 'SongBundle',
  loop_sections: defaultLoopSections(),
  active_loop_section_id: 'groove',
  armed_loop_section_id: null,
  active_loop_session_id: null,
  active_loop_session_name: null,
  loop_switch_timing: 'Instant',
  loop_transition_accent: true,
  routing_mode: 'SplitLeftRight',
  studio_stereo_monitor: false,
  device_name: 'Browser Preview (Run via Tauri for native audio)',
  device_sample_rate: 48000,
  device_channels: 2,
  sections: [
    { id: 'intro', name: 'Intro', start_bar: 1, end_bar: 5, color: 'slate' },
    { id: 'verse', name: 'Verse 1', start_bar: 5, end_bar: 13, color: 'sky' },
    { id: 'chorus', name: 'Chorus', start_bar: 13, end_bar: 21, color: 'emerald' },
    { id: 'bridge', name: 'Bridge', start_bar: 21, end_bar: 29, color: 'amber' },
    { id: 'outro', name: 'Outro', start_bar: 29, end_bar: 33, color: 'violet' },
  ],
  stems: [
    { name: 'drums', pitched: false, is_cues: false, gain: 0.9, muted: false },
    { name: 'bass', pitched: true, is_cues: false, gain: 0.9, muted: false },
    { name: 'music', pitched: true, is_cues: false, gain: 0.9, muted: false },
  ],
};

export const PREVIEW_SESSION_STORAGE_KEY = 'psalm-stage.preview-session.v1';

function loadInitialPreviewSnapshot(): EngineSnapshot {
  if (
    typeof window === 'undefined' ||
    '__TAURI_INTERNALS__' in window ||
    !window.localStorage
  ) {
    return DEMO_FALLBACK_SNAPSHOT;
  }
  try {
    const raw = window.localStorage.getItem(PREVIEW_SESSION_STORAGE_KEY);
    if (!raw) return DEMO_FALLBACK_SNAPSHOT;
    const parsed = JSON.parse(raw) as Partial<EngineSnapshot> | null;
    if (!parsed || typeof parsed !== 'object') return DEMO_FALLBACK_SNAPSHOT;
    return {
      ...DEMO_FALLBACK_SNAPSHOT,
      ...parsed,
      setlist_sections: Array.isArray(parsed.setlist_sections)
        ? parsed.setlist_sections
        : DEMO_FALLBACK_SNAPSHOT.setlist_sections,
      setlist_items: Array.isArray(parsed.setlist_items)
        ? parsed.setlist_items
        : DEMO_FALLBACK_SNAPSHOT.setlist_items,
      pad_layers: Array.isArray(parsed.pad_layers)
        ? parsed.pad_layers
        : DEMO_FALLBACK_SNAPSHOT.pad_layers,
      percussion_channels: Array.isArray(parsed.percussion_channels)
        ? parsed.percussion_channels
        : DEMO_FALLBACK_SNAPSHOT.percussion_channels,
      sections: Array.isArray(parsed.sections)
        ? parsed.sections
        : DEMO_FALLBACK_SNAPSHOT.sections,
      stems: Array.isArray(parsed.stems) ? parsed.stems : DEMO_FALLBACK_SNAPSHOT.stems,
      // Always boot stopped & pad disengaged for safety on reload
      is_playing: false,
      percussion_audition_playing: false,
      pad_enabled: false,
      armed_section_id: null,
      song_crossfade_progress: null,
      crossfading_from_title: null,
    };
  } catch {
    return DEMO_FALLBACK_SNAPSHOT;
  }
}

export const PREVIEW_LOOPS_STORAGE_KEY = 'psalm-stage.preview-loops.v1';
export const PREVIEW_SESSIONS_STORAGE_KEY = 'psalm-stage.preview-sessions.v1';
export const PREVIEW_INSTRUMENT_SOUNDS_STORAGE_KEY = 'psalm-stage.preview-instrument-sounds.v1';

function loadPreviewInstrumentSounds(): SavedInstrumentSound[] {
  if (
    typeof window === 'undefined' ||
    '__TAURI_INTERNALS__' in window ||
    !window.localStorage
  ) {
    return [];
  }
  try {
    const raw = window.localStorage.getItem(PREVIEW_INSTRUMENT_SOUNDS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as SavedInstrumentSound[]) : [];
  } catch {
    return [];
  }
}

function persistPreviewInstrumentSounds(sounds: SavedInstrumentSound[]): void {
  if (typeof window === 'undefined' || !window.localStorage) return;
  try {
    window.localStorage.setItem(PREVIEW_INSTRUMENT_SOUNDS_STORAGE_KEY, JSON.stringify(sounds));
  } catch {
    // Ignore quota errors gracefully.
  }
}

function loadPreviewCustomLoops(): CustomPercussionPattern[] {
  if (
    typeof window === 'undefined' ||
    '__TAURI_INTERNALS__' in window ||
    !window.localStorage
  ) {
    return [];
  }
  try {
    const raw = window.localStorage.getItem(PREVIEW_LOOPS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as CustomPercussionPattern[]) : [];
  } catch {
    return [];
  }
}

function persistPreviewCustomLoops(loops: CustomPercussionPattern[]): void {
  if (typeof window === 'undefined' || !window.localStorage) return;
  try {
    window.localStorage.setItem(PREVIEW_LOOPS_STORAGE_KEY, JSON.stringify(loops));
  } catch {
    // Ignore quota errors gracefully.
  }
}

function loadPreviewDrumLoopSessions(): DrumLoopSessionPreset[] {
  if (
    typeof window === 'undefined' ||
    '__TAURI_INTERNALS__' in window ||
    !window.localStorage
  ) {
    return [];
  }
  try {
    const raw = window.localStorage.getItem(PREVIEW_SESSIONS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as DrumLoopSessionPreset[]) : [];
  } catch {
    return [];
  }
}

function persistPreviewDrumLoopSessions(sessions: DrumLoopSessionPreset[]): void {
  if (typeof window === 'undefined' || !window.localStorage) return;
  try {
    window.localStorage.setItem(PREVIEW_SESSIONS_STORAGE_KEY, JSON.stringify(sessions));
  } catch {
    // Ignore quota errors gracefully.
  }
}

function persistPreviewSnapshot(snap: EngineSnapshot): void {
  if (typeof window === 'undefined' || !window.localStorage) return;
  try {
    window.localStorage.setItem(PREVIEW_SESSION_STORAGE_KEY, JSON.stringify(snap));
  } catch {
    // Ignore storage quota / private mode failures gracefully.
  }
}

@Injectable({ providedIn: 'root' })
export class PsalmStageService implements OnDestroy {
  readonly isTauriRuntime = signal<boolean>(
    typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window,
  );

  readonly snapshot = signal<EngineSnapshot>(loadInitialPreviewSnapshot());
  readonly audioDevices = signal<AudioDeviceInfo[]>([]);
  readonly scanningOutputs = signal<boolean>(false);
  readonly newlyDetectedOutput = signal<AudioDeviceInfo | null>(null);
  readonly midiPorts = signal<MidiPortInfo[]>([]);
  readonly connectedMidiPort = signal<string | null>(null);
  readonly midiBindings = signal<MidiBinding[]>([]);
  readonly lastRawMidi = signal<RawMidiEvent | null>(null);
  readonly midiAssignMode = signal<boolean>(false);
  readonly listeningTarget = signal<{
    target: MidiTarget;
    label: string;
    behavior: MidiTriggerBehavior;
  } | null>(null);
  readonly statusMessage = signal<string | null>(null);
  readonly APP_VERSION = '0.5.0'; // x-release-please-version
  readonly availableUpdate = signal<AppUpdateInfo | null>(null);
  readonly isCheckingUpdate = signal<boolean>(false);
  readonly updateDismissed = signal<boolean>(false);

  // Song Library & Studio state
  readonly libraryConfig = signal<LibraryConfig>({
    library_root: '~/Music/PsalmStage/Library',
    setlists_root: '~/Music/PsalmStage/Setlists',
    linked_folders: [],
    recent_setlists: [],
  });
  readonly libraryEntries = signal<LibrarySongEntry[]>(
    typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window
      ? []
      : PREVIEW_LIBRARY_ENTRIES,
  );
  readonly libraryScanning = signal<boolean>(false);
  readonly managedSetlists = signal<SetlistSummary[]>([]);
  readonly activeSetlistPath = signal<string | null>(null);
  readonly savedSetlistDigest = signal<string>('');
  private readonly setlistUndoStack = signal<SetlistHistoryEntry[]>([]);
  private readonly setlistRedoStack = signal<SetlistHistoryEntry[]>([]);
  private suppressSetlistHistory = false;
  readonly canUndoSetlist = computed<boolean>(() => this.setlistUndoStack().length > 0);
  readonly canRedoSetlist = computed<boolean>(() => this.setlistRedoStack().length > 0);
  readonly loopStudioDirty = signal<boolean>(false);
  readonly loopStudioBpm = signal<number>(120);
  readonly loopStudioTransport = signal<LoopStudioTransportBridge | null>(null);
  readonly workbenchDirty = signal<boolean>(false);
  readonly setlistDirty = computed<boolean>(() => {
    const cur = this.snapshot();
    const digest = this.computeSetlistDigest(cur);
    const baseline = this.savedSetlistDigest();
    if (!baseline) {
      return cur.setlist_items.length > 0 || cur.setlist_sections.length > 0;
    }
    return digest !== baseline;
  });
  readonly aiHarnessInfo = signal<AiHarnessInfo | null>(
    typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window
      ? null
      : {
          cli_path: 'psalm-stage-cli',
          cli_available: true,
          mcp_config_json: JSON.stringify(
            {
              mcpServers: {
                'psalm-stage': {
                  command: 'psalm-stage-cli',
                  args: ['mcp'],
                },
              },
            },
            null,
            2,
          ),
          skill_markdown: '# Psalm Stage Sunday Setlist Workflow\nRun plan_sunday_setlist first.',
          symlink_supported: true,
          symlink_path: '~/.local/bin/psalm-stage-cli',
          symlink_installed: false,
        },
  );
  readonly externalSyncNotice = signal<string | null>(null);
  readonly liveLockActive = signal<boolean>(false);
  readonly screenWakeLockActive = signal<boolean>(false);
  readonly liveShieldConfig = signal<LiveShieldOptions>(loadPreviewLiveShieldConfig());
  readonly liveShieldStatus = signal<LiveShieldStatus>({ ...EMPTY_LIVE_SHIELD_STATUS });
  readonly padPresets = signal<PadPreset[]>(PREVIEW_FACTORY_PAD_PRESETS);
  readonly percussionKits = signal<PercussionKitInfo[]>([]);
  readonly percussionLoops = signal<CustomPercussionPattern[]>(loadPreviewCustomLoops());
  readonly drumLoopSessions = signal<DrumLoopSessionPreset[]>(loadPreviewDrumLoopSessions());
  readonly savedInstrumentSounds = signal<SavedInstrumentSound[]>(loadPreviewInstrumentSounds());

  // Optional Import & Stem Separation Workbench state
  readonly workbenchConfig = signal<WorkbenchConfig>({
    yt_dlp_path: null,
    ffmpeg_path: null,
    audio_separator_path: null,
    demucs_path: null,
    default_separation_engine: 'None',
    default_stem_preset: 'FourStems',
    custom_uvr_model: 'htdemucs_ft.yaml',
  });
  readonly toolchainStatus = signal<ToolchainStatus | null>(
    typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window ? null : PREVIEW_TOOLCHAIN,
  );
  readonly workbenchJob = signal<WorkbenchJobProgress | null>(null);
  readonly workbenchLogs = signal<string[]>([]);

  private unlistenFns: UnlistenFn[] = [];
  private wakeLockSentinel: { release: () => Promise<void> } | null = null;
  private visibilityListener: (() => void) | null = null;
  private wakeLockEpoch = 0;
  private lastKnownOutputNames = new Set<string>();
  private outputInventoryInitialized = false;

  async saveLiveShieldConfig(config: LiveShieldOptions): Promise<void> {
    const normalized: LiveShieldOptions = {
      ...config,
      macos_dnd_on_shortcut: config.macos_dnd_on_shortcut?.trim() || null,
      macos_dnd_off_shortcut: config.macos_dnd_off_shortcut?.trim() || null,
    };
    this.liveShieldConfig.set(normalized);
    if (this.isTauriRuntime()) {
      try {
        const saved = await invoke<LiveShieldOptions>('save_live_shield_config', {
          config: normalized,
        });
        this.liveShieldConfig.set(saved);
      } catch (err) {
        this.statusMessage.set(`Failed to save Live Lock settings: ${String(err)}`);
      }
      return;
    }
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem(LIVE_SHIELD_STORAGE_KEY, JSON.stringify(normalized));
      }
    } catch {
      // Ignore storage quota errors in preview mode
    }
  }

  async setLiveLockMode(enabled: boolean): Promise<LiveShieldStatus> {
    const options = this.liveShieldConfig();
    if (this.isTauriRuntime()) {
      const epoch = ++this.wakeLockEpoch;
      try {
        const status = await invoke<LiveShieldStatus>('set_live_lock_mode', {
          enabled,
          options,
        });
        if (epoch !== this.wakeLockEpoch) {
          return this.liveShieldStatus();
        }
        this.liveShieldStatus.set(status);
        this.screenWakeLockActive.set(enabled && status.screen_awake);
        return status;
      } catch (err) {
        this.statusMessage.set(`Live Lock shield warning: ${String(err)}`);
        const fallback: LiveShieldStatus = {
          ...EMPTY_LIVE_SHIELD_STATUS,
          active: enabled,
          warnings: [String(err)],
        };
        this.liveShieldStatus.set(fallback);
        return fallback;
      }
    }

    // Browser preview / unit test fallback: trigger Web Wake Lock first with zero extra awaits
    // so existing microtask timing expectations remain exact.
    const wakePromise = this.setLiveKeepAwake(enabled);
    if (enabled && options.fullscreen && typeof document !== 'undefined') {
      const docEl = document.documentElement as HTMLElement & {
        requestFullscreen?: () => Promise<void>;
      };
      if (docEl?.requestFullscreen && !document.fullscreenElement) {
        void docEl.requestFullscreen().catch(() => undefined);
      }
    } else if (!enabled && typeof document !== 'undefined' && document.fullscreenElement) {
      const doc = document as Document & { exitFullscreen?: () => Promise<void> };
      if (doc.exitFullscreen) {
        void doc.exitFullscreen().catch(() => undefined);
      }
    }

    await wakePromise;

    if (!enabled) {
      const offStatus: LiveShieldStatus = { ...EMPTY_LIVE_SHIELD_STATUS };
      this.liveShieldStatus.set(offStatus);
      return offStatus;
    }

    const summary: string[] = [];
    if (this.screenWakeLockActive()) summary.push('Screen kept awake');
    if (options.fullscreen) summary.push('Full screen requested (preview)');
    const previewStatus: LiveShieldStatus = {
      active: true,
      screen_awake: this.screenWakeLockActive(),
      fullscreen_active: options.fullscreen,
      exclusive_foh_lock: false,
      system_audio_diverted: false,
      diverted_to_device: null,
      system_alerts_muted: false,
      notifications_suppressed: false,
      summary,
      warnings: [],
    };
    this.liveShieldStatus.set(previewStatus);
    return previewStatus;
  }

  async setLiveKeepAwake(enabled: boolean): Promise<void> {
    const epoch = ++this.wakeLockEpoch;
    if (enabled) {
      let active = false;
      if (this.isTauriRuntime()) {
        try {
          active = await invoke<boolean>('set_live_keep_awake', { enabled: true });
        } catch {
          active = false;
        }
      }
      if (epoch !== this.wakeLockEpoch) {
        if (this.isTauriRuntime()) {
          await invoke<boolean>('set_live_keep_awake', { enabled: false }).catch(() => false);
        }
        return;
      }
      if (typeof navigator !== 'undefined' && 'wakeLock' in navigator) {
        try {
          const sentinel = await (
            navigator as unknown as {
              wakeLock: { request: (type: 'screen') => Promise<{ release: () => Promise<void> }> };
            }
          ).wakeLock.request('screen');
          if (epoch !== this.wakeLockEpoch) {
            await sentinel.release().catch(() => undefined);
            return;
          }
          this.wakeLockSentinel = sentinel;
          active = true;
        } catch {
          // Web WakeLock unsupported or denied in background tab
        }
      }
      if (typeof document !== 'undefined' && !this.visibilityListener) {
        this.visibilityListener = () => {
          if (document.visibilityState === 'visible' && this.liveLockActive()) {
            void this.reacquireWebWakeLock();
          }
        };
        document.addEventListener('visibilitychange', this.visibilityListener);
      }
      this.screenWakeLockActive.set(active || this.isTauriRuntime());
      return;
    }

    this.screenWakeLockActive.set(false);
    if (typeof document !== 'undefined' && this.visibilityListener) {
      document.removeEventListener('visibilitychange', this.visibilityListener);
      this.visibilityListener = null;
    }
    if (this.wakeLockSentinel) {
      const sentinel = this.wakeLockSentinel;
      this.wakeLockSentinel = null;
      await sentinel.release().catch(() => undefined);
    }
    if (this.isTauriRuntime()) {
      await invoke<boolean>('set_live_keep_awake', { enabled: false }).catch(() => false);
    }
  }

  private async reacquireWebWakeLock(): Promise<void> {
    if (typeof navigator === 'undefined' || !('wakeLock' in navigator) || this.wakeLockSentinel) {
      return;
    }
    try {
      const sentinel = await (
        navigator as unknown as {
          wakeLock: { request: (type: 'screen') => Promise<{ release: () => Promise<void> }> };
        }
      ).wakeLock.request('screen');
      this.wakeLockSentinel = sentinel;
    } catch {
      // Ignore transient visibility error
    }
  }

  constructor() {
    this.markSetlistSaved();
    if (this.isTauriRuntime()) {
      void this.initTauriBridge();
    }
    // Check for new releases in the background (non-blocking)
    setTimeout(() => {
      void this.checkForUpdates();
    }, 2500);
  }

  computeSetlistDigest(snap: EngineSnapshot): string {
    return JSON.stringify(serializeSetlistManifest(snap));
  }

  markSetlistSaved(snapOverride?: EngineSnapshot): void {
    this.savedSetlistDigest.set(this.computeSetlistDigest(snapOverride ?? this.snapshot()));
  }

  isNewerVersion(current: string, target: string): boolean {
    const parse = (v: string) =>
      v
        .replace(/^v/i, '')
        .split('.')
        .map((part) => parseInt(part, 10) || 0);

    const [curMaj = 0, curMin = 0, curPatch = 0] = parse(current);
    const [tarMaj = 0, tarMin = 0, tarPatch = 0] = parse(target);

    if (tarMaj > curMaj) return true;
    if (tarMaj < curMaj) return false;
    if (tarMin > curMin) return true;
    if (tarMin < curMin) return false;
    return tarPatch > curPatch;
  }

  async checkForUpdates(): Promise<AppUpdateInfo | null> {
    this.isCheckingUpdate.set(true);
    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 4000);
      const res = await fetch('https://api.github.com/repos/adedayo/psalm-stage/releases/latest', {
        signal: controller.signal,
        headers: { Accept: 'application/vnd.github.v3+json' },
      });
      clearTimeout(timeout);
      if (!res.ok) return null;
      const data = (await res.json()) as {
        tag_name?: string;
        name?: string;
        html_url?: string;
        body?: string;
        published_at?: string;
      };
      if (data.tag_name && this.isNewerVersion(this.APP_VERSION, data.tag_name)) {
        const update: AppUpdateInfo = {
          currentVersion: this.APP_VERSION,
          latestVersion: data.tag_name.replace(/^v/i, ''),
          name: data.name ?? data.tag_name,
          url: data.html_url ?? 'https://github.com/adedayo/psalm-stage/releases',
          notes: (data.body ?? '').slice(0, 300),
          publishedAt: data.published_at ?? new Date().toISOString(),
        };
        this.availableUpdate.set(update);
        return update;
      }
      return null;
    } catch {
      // Gracefully ignore network errors on stage
      return null;
    } finally {
      this.isCheckingUpdate.set(false);
    }
  }

  async openInBrowser(url: string): Promise<void> {
    if (this.isTauriRuntime()) {
      try {
        await invoke('open_in_browser', { url });
        return;
      } catch {
        // Fallback to window.open
      }
    }
    if (typeof window !== 'undefined') {
      window.open(url, '_blank', 'noopener,noreferrer');
    }
  }

  dismissUpdate(): void {
    this.updateDismissed.set(true);
  }

  private async initTauriBridge(): Promise<void> {
    try {
      const [snap, devices, ports, connected, bindings, shieldCfg] = await Promise.all([
        invoke<EngineSnapshot>('get_snapshot'),
        invoke<AudioDeviceInfo[]>('list_audio_devices'),
        invoke<MidiPortInfo[]>('list_midi_ports'),
        invoke<string | null>('connected_midi_port'),
        invoke<MidiBinding[]>('get_midi_bindings'),
        invoke<LiveShieldOptions>('get_live_shield_config').catch(() => null),
      ]);

      this.snapshot.set(snap);
      this.markSetlistSaved(snap);
      this.applyAudioDevices(devices, false);
      this.midiPorts.set(ports);
      this.connectedMidiPort.set(connected);
      this.midiBindings.set(bindings);
      if (shieldCfg) {
        this.liveShieldConfig.set(shieldCfg);
      }

      const unlistenSnap = await listen<EngineSnapshot>('engine:snapshot', (event) => {
        this.snapshot.set(event.payload);
      });

      const unlistenAudio = await listen<AudioDeviceInfo[]>('audio:devices', (event) => {
        this.applyAudioDevices(event.payload, false);
      });

      const unlistenMidi = await listen<RawMidiEvent>('midi:raw', (event) => {
        this.lastRawMidi.set(event.payload);
        const pending = this.listeningTarget();
        if (pending && this.midiAssignMode()) {
          void this.completeMidiLearn(event.payload, pending.target, pending.behavior);
        }
      });

      const unlistenPorts = await listen<MidiPortInfo[]>('midi:ports', (event) => {
        this.midiPorts.set(event.payload);
      });

      const unlistenConnected = await listen<string | null>('midi:connected-port', (event) => {
        this.connectedMidiPort.set(event.payload);
      });

      const unlistenJob = await listen<WorkbenchJobProgress>('workbench:job-progress', (event) => {
        const progress = event.payload;
        this.workbenchJob.set(progress);
        if (progress.log_line) {
          this.workbenchLogs.update((logs) => [...logs.slice(-49), progress.log_line!]);
        }
        if (progress.status === 'Completed') {
          void this.refreshLibrary();
        }
      });

      const unlistenExternal = await listen('library:external-update', () => {
        if (!this.liveLockActive()) {
          void this.refreshLibrary(true);
        }
      });

      const unlistenOpenFile = await listen<string>('psalm-stage:open-file', (event) => {
        if (event.payload) {
          void this.handleExternalOpenFile(event.payload);
        }
      });

      this.unlistenFns.push(
        unlistenSnap,
        unlistenAudio,
        unlistenMidi,
        unlistenPorts,
        unlistenConnected,
        unlistenJob,
        unlistenExternal,
        unlistenOpenFile,
      );
      void this.refreshLibrary();
      void this.loadWorkbenchState();
      void this.loadAiHarnessInfo();
      void this.loadPadPresets();
      void this.loadPercussionKits();
      void this.loadPercussionLoops();
      void this.loadDrumLoopSessions();
      void this.loadInstrumentSounds().then((sounds) => {
        for (const snd of sounds) {
          if (snd.is_default_for_instrument) {
            void this.applySavedInstrumentSound(snd);
          }
        }
      });
      void invoke<string[]>('take_pending_open_files')
        .then((files) => {
          for (const f of files ?? []) {
            void this.handleExternalOpenFile(f);
          }
        })
        .catch(() => {});
    } catch (err) {
      this.statusMessage.set(`Audio bridge error: ${String(err)}`);
    }
  }

  formatMidiEvent(raw: RawMidiEvent | null): string {
    if (!raw) return '';
    const ch = `Ch${raw.channel}`;
    if (raw.kind === 'Note') {
      const noteNames = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
      const oct = Math.floor(raw.number / 12) - 1;
      const noteName = `${noteNames[raw.number % 12]}${oct}`;
      return `${ch} • Note ${noteName} (${raw.number}) • Vel ${raw.value}`;
    }
    if (raw.kind === 'ControlChange') {
      return `${ch} • CC ${raw.number} • Val ${raw.value}`;
    }
    if (raw.kind === 'PitchBend') {
      return `${ch} • Pitch Bend • ${raw.value}`;
    }
    return `${ch} • Prog Change ${raw.number}`;
  }

  async sendCommand(command: EngineCommand): Promise<void> {
    if (!this.suppressSetlistHistory && SETLIST_UNDOABLE_COMMANDS.has(command.type)) {
      const now = Date.now();
      const stack = this.setlistUndoStack();
      const last = stack[stack.length - 1];
      const coalesceRename =
        command.type === 'SetSetlistName' &&
        last?.commandType === 'SetSetlistName' &&
        now - last.timestamp < 700;
      if (!coalesceRename) {
        const snap = this.snapshot();
        const entry: SetlistHistoryEntry = {
          manifest: structuredClone(serializeSetlistManifest(snap)),
          activeSlot: snap.active_setlist_slot,
          commandType: command.type,
          timestamp: now,
        };
        this.setlistUndoStack.set([...stack.slice(-(MAX_SETLIST_HISTORY - 1)), entry]);
        this.setlistRedoStack.set([]);
      }
    }
    if (!this.isTauriRuntime()) {
      this.applyPreviewCommand(command);
      return;
    }
    try {
      await invoke('send_command', { command });
    } catch (err) {
      this.statusMessage.set(String(err));
    }
  }

  clearSetlistHistory(): void {
    this.setlistUndoStack.set([]);
    this.setlistRedoStack.set([]);
  }

  async undoSetlist(): Promise<boolean> {
    const stack = this.setlistUndoStack();
    if (stack.length === 0) return false;
    const prev = stack[stack.length - 1];
    const curSnap = this.snapshot();
    const curEntry: SetlistHistoryEntry = {
      manifest: structuredClone(serializeSetlistManifest(curSnap)),
      activeSlot: curSnap.active_setlist_slot,
      commandType: prev.commandType,
      timestamp: Date.now(),
    };
    this.setlistUndoStack.set(stack.slice(0, -1));
    this.setlistRedoStack.update((r) => [...r.slice(-(MAX_SETLIST_HISTORY - 1)), curEntry]);
    this.suppressSetlistHistory = true;
    try {
      await this.sendCommand({ type: 'LoadSetlist', payload: structuredClone(prev.manifest) });
      if (prev.activeSlot !== null && prev.activeSlot < prev.manifest.items.length) {
        await this.sendCommand({ type: 'SelectSetlistSlot', payload: prev.activeSlot });
      }
      this.statusMessage.set('Undid setlist change.');
      return true;
    } finally {
      this.suppressSetlistHistory = false;
    }
  }

  async redoSetlist(): Promise<boolean> {
    const stack = this.setlistRedoStack();
    if (stack.length === 0) return false;
    const next = stack[stack.length - 1];
    const curSnap = this.snapshot();
    const curEntry: SetlistHistoryEntry = {
      manifest: structuredClone(serializeSetlistManifest(curSnap)),
      activeSlot: curSnap.active_setlist_slot,
      commandType: next.commandType,
      timestamp: Date.now(),
    };
    this.setlistRedoStack.set(stack.slice(0, -1));
    this.setlistUndoStack.update((u) => [...u.slice(-(MAX_SETLIST_HISTORY - 1)), curEntry]);
    this.suppressSetlistHistory = true;
    try {
      await this.sendCommand({ type: 'LoadSetlist', payload: structuredClone(next.manifest) });
      if (next.activeSlot !== null && next.activeSlot < next.manifest.items.length) {
        await this.sendCommand({ type: 'SelectSetlistSlot', payload: next.activeSlot });
      }
      this.statusMessage.set('Redid setlist change.');
      return true;
    } finally {
      this.suppressSetlistHistory = false;
    }
  }

  async pickSongFolder(): Promise<string | null> {
    if (!this.isTauriRuntime()) return null;
    try {
      const selected = await open({
        directory: true,
        multiple: false,
        title: 'Select Song Stem Folder',
      });
      return typeof selected === 'string' ? selected : null;
    } catch (err) {
      this.statusMessage.set(`Folder picker error: ${String(err)}`);
      return null;
    }
  }

  async handleExternalOpenFile(path: string): Promise<void> {
    const lower = path.toLowerCase();
    if (lower.endsWith('.pspack')) {
      const res = await this.importSoundPack(true, path);
      if (res) {
        const kitNote = res.created_kit ? ` and created kit "${res.created_kit.name}"` : '';
        this.statusMessage.set(
          `Imported sound pack "${res.pack_name}" (${res.imported_sounds.length} sounds)${kitNote}.`,
        );
      }
      return;
    }
    if (lower.endsWith('.psset')) {
      const loaded = await this.loadSetlistFromDisk(path);
      if (loaded) {
        await this.sendCommand({ type: 'LoadSetlist', payload: loaded });
        this.markSetlistSaved();
        this.statusMessage.set(`Opened setlist "${loaded.name}".`);
      }
      return;
    }
    if (lower.endsWith('.psloop')) {
      this.statusMessage.set(`Opened loop file: ${path}`);
    }
  }

  async pickOpenSetlistFile(): Promise<string | null> {
    if (!this.isTauriRuntime()) return null;
    try {
      const selected = await open({
        multiple: false,
        title: 'Open Psalm Stage Setlist',
        filters: [{ name: 'Psalm Stage Setlist', extensions: ['psset', 'json'] }],
      });
      return typeof selected === 'string' ? selected : null;
    } catch (err) {
      this.statusMessage.set(`Open setlist error: ${String(err)}`);
      return null;
    }
  }

  async pickSaveSetlistFile(defaultName = 'sunday-setlist.psset'): Promise<string | null> {
    if (!this.isTauriRuntime()) return null;
    try {
      const selected = await save({
        title: 'Save Psalm Stage Setlist',
        defaultPath: defaultName,
        filters: [{ name: 'Psalm Stage Setlist', extensions: ['psset', 'json'] }],
      });
      return typeof selected === 'string' ? selected : null;
    } catch (err) {
      this.statusMessage.set(`Save setlist error: ${String(err)}`);
      return null;
    }
  }

  async inspectSongFolder(dir: string): Promise<InspectedSongBundle | null> {
    if (!this.isTauriRuntime()) {
      const name = dir.split(/[/\\]/).filter(Boolean).pop() ?? 'Preview Song';
      return {
        dir,
        has_existing_manifest: false,
        estimated_duration_sec: 192,
        available_files: ['drums.wav', 'bass.wav', 'keys.wav', 'cues.wav'],
        manifest: {
          id: name.toLowerCase().replace(/[^a-z0-9]+/g, '-'),
          title: name,
          artist: '',
          bpm: 74,
          time_signature: [4, 4],
          first_downbeat_sec: 0,
          original_key: 'G',
          click_mode: 'AlwaysOn',
          sections: [
            { id: 'intro', name: 'Intro', start_bar: 1, end_bar: 5, color: 'slate' },
            { id: 'verse-1', name: 'Verse 1', start_bar: 5, end_bar: 13, color: 'sky' },
          ],
          stems: {
            drums: { file: 'drums.wav', pitched: false, is_cues: false, default_gain: 0.95 },
            bass: { file: 'bass.wav', pitched: true, is_cues: false, default_gain: 0.9 },
            keys: { file: 'keys.wav', pitched: true, is_cues: false, default_gain: 0.85 },
            cues: { file: 'cues.wav', pitched: false, is_cues: true, default_gain: 0.85 },
          },
        },
      };
    }
    try {
      return await invoke<InspectedSongBundle>('inspect_song_folder', { dir });
    } catch (err) {
      this.statusMessage.set(`Inspect error: ${String(err)}`);
      return null;
    }
  }

  async saveSongManifest(
    dir: string,
    manifest: SongManifest,
    reloadIfActive: boolean,
  ): Promise<boolean> {
    if (!this.isTauriRuntime()) {
      this.libraryEntries.update((entries) =>
        entries.map((entry) =>
          entry.dir === dir
            ? {
                ...entry,
                status: 'Ready',
                song_id: manifest.id,
                title: manifest.title,
                artist: manifest.artist,
                original_key: manifest.original_key,
                bpm: manifest.bpm,
                time_signature: [...manifest.time_signature] as [number, number],
                section_names: manifest.sections.map((s) => s.name),
                stem_names: Object.keys(manifest.stems),
              }
            : entry,
        ),
      );
      this.statusMessage.set(`Preview saved manifest for ${manifest.title}`);
      return true;
    }
    try {
      await invoke('save_song_manifest', { dir, manifest, reloadIfActive });
      this.statusMessage.set(`Saved manifest.json for "${manifest.title}"`);
      return true;
    } catch (err) {
      this.statusMessage.set(`Save manifest error: ${String(err)}`);
      return false;
    }
  }

  async duplicateSongBundle(
    sourceDir: string,
    newTitle: string,
    manifest: SongManifest,
  ): Promise<string | null> {
    const trimmedTitle = newTitle.trim();
    if (!trimmedTitle) {
      this.statusMessage.set('Enter a title for the duplicated song arrangement.');
      return null;
    }
    if (!this.isTauriRuntime()) {
      const baseSlug =
        trimmedTitle
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, '-')
          .replace(/^-+|-+$/g, '') || 'song-arrangement';
      const existingDirs = new Set(this.libraryEntries().map((e) => e.dir));
      let uniqueSlug = baseSlug;
      let destDir = `/library/${uniqueSlug}`;
      let suffix = 2;
      while (existingDirs.has(destDir)) {
        uniqueSlug = `${baseSlug}-${suffix++}`;
        destDir = `/library/${uniqueSlug}`;
      }
      const sourceEntry = this.libraryEntries().find((e) => e.dir === sourceDir);
      const newEntry: LibrarySongEntry = {
        dir: destDir,
        status: 'Ready',
        song_id: uniqueSlug,
        title: trimmedTitle,
        artist: manifest.artist,
        original_key: manifest.original_key,
        bpm: manifest.bpm,
        time_signature: [...manifest.time_signature] as [number, number],
        estimated_duration_sec: sourceEntry?.estimated_duration_sec ?? 240,
        section_names: manifest.sections.map((s) => s.name),
        stem_names: Object.keys(manifest.stems),
        has_cues: Object.keys(manifest.stems).some((k) => k.toLowerCase().includes('cue')),
        missing_files: [],
      };
      this.libraryEntries.update((list) => [...list, newEntry]);
      this.statusMessage.set(`Duplicated arrangement as "${trimmedTitle}"`);
      return destDir;
    }
    try {
      const newDir = await invoke<string>('duplicate_song_bundle', {
        sourceDir,
        newTitle: trimmedTitle,
        manifest,
      });
      await this.refreshLibrary();
      this.statusMessage.set(`Duplicated arrangement as "${trimmedTitle}"`);
      return newDir;
    } catch (err) {
      this.statusMessage.set(`Duplicate song error: ${String(err)}`);
      return null;
    }
  }

  async generateSectionCues(
    dir: string,
    timingOverride: SectionCueTimingOverride | null,
    options: Partial<SectionCueOptions> = {},
    reloadIfActive = true,
    currentManifest?: SongManifest | null,
  ): Promise<GeneratedSectionCues | null> {
    const resolvedOpts: SectionCueOptions = {
      lead_in_beats: options.lead_in_beats ?? 2,
      include_chime: options.include_chime ?? true,
      sample_rate: options.sample_rate ?? null,
      use_os_tts: options.use_os_tts ?? null,
    };
    if (!this.isTauriRuntime()) {
      const bpm = Math.max(30, Math.min(260, timingOverride?.bpm ?? currentManifest?.bpm ?? 120));
      const bpb = Math.max(
        1,
        Math.min(12, timingOverride?.beats_per_bar ?? currentManifest?.time_signature?.[0] ?? 4),
      );
      const firstDownbeat =
        timingOverride?.first_downbeat_sec ?? currentManifest?.first_downbeat_sec ?? 0;
      const sections = timingOverride?.sections ?? currentManifest?.sections ?? [];
      const beatSec = 60 / bpm;
      const leadInSec = Math.max(0, Math.min(8, resolvedOpts.lead_in_beats)) * beatSec;
      const secPerBar = beatSec * bpb;
      const placements: SectionCuePlacement[] = sections.map((sec) => {
        const secStart =
          sec.start_sec != null
            ? Math.max(0, sec.start_sec)
            : Math.max(0, firstDownbeat + (sec.start_bar - 1) * secPerBar);
        return {
          section_id: sec.id,
          section_name: sec.name,
          phrase: sec.name.trim() || 'Section',
          section_start_sec: secStart,
          cue_start_sec: Math.max(0, secStart - leadInSec),
        };
      });
      const existingCues = currentManifest?.stems?.['cues'];
      const existingFile =
        typeof existingCues === 'string' ? existingCues : existingCues?.file;
      const stemKey =
        existingFile && existingFile !== 'section-cues.wav' ? 'section_cues' : 'cues';
      const baseManifest: SongManifest = currentManifest
        ? {
            ...currentManifest,
            bpm,
            first_downbeat_sec: firstDownbeat,
            time_signature: [bpb, currentManifest.time_signature?.[1] ?? 4],
            sections: sections.map((s) => ({ ...s })),
            stems: {
              ...currentManifest.stems,
              [stemKey]: {
                file: 'section-cues.wav',
                pitched: false,
                is_cues: true,
                default_gain: 0.9,
                muted: false,
              },
            },
          }
        : {
            id: 'preview-song',
            title: 'Preview Song',
            artist: '',
            bpm,
            time_signature: [bpb, 4],
            first_downbeat_sec: firstDownbeat,
            original_key: 'G',
            click_mode: 'AlwaysOn',
            sections: sections.map((s) => ({ ...s })),
            stems: {
              [stemKey]: {
                file: 'section-cues.wav',
                pitched: false,
                is_cues: true,
                default_gain: 0.9,
                muted: false,
              },
            },
          };
      if (reloadIfActive) {
        this.snapshot.update((cur) => {
          const without = cur.stems.filter((s) => s.name !== stemKey);
          return {
            ...cur,
            stems: [
              ...without,
              { name: stemKey, pitched: false, is_cues: true, gain: 0.9, muted: false },
            ],
          };
        });
        persistPreviewSnapshot(this.snapshot());
      }
      const lastCue = placements[placements.length - 1]?.cue_start_sec ?? 0;
      return {
        stem_key: stemKey,
        file_name: 'section-cues.wav',
        used_os_tts: false,
        placements,
        duration_sec: lastCue + 1.0,
        manifest: baseManifest,
      };
    }

    try {
      const res = await invoke<GeneratedSectionCues>('generate_section_cues', {
        dir,
        timingOverride,
        options: resolvedOpts,
        reloadIfActive,
      });
      if (reloadIfActive) {
        const snap = await invoke<EngineSnapshot>('get_snapshot');
        this.snapshot.set(snap);
      }
      return res;
    } catch (err) {
      this.statusMessage.set(`Generate cues error: ${String(err)}`);
      return null;
    }
  }

  async saveSetlistToDisk(path: string, setlist: SetlistManifest): Promise<boolean> {
    if (!this.isTauriRuntime()) {
      this.activeSetlistPath.set(path);
      this.markSetlistSaved();
      this.statusMessage.set(`Saved setlist "${setlist.name}"`);
      return true;
    }
    try {
      await invoke('save_setlist_file', { path, setlist });
      this.activeSetlistPath.set(path);
      this.markSetlistSaved();
      this.statusMessage.set(`Saved setlist "${setlist.name}"`);
      void this.refreshManagedSetlists();
      return true;
    } catch (err) {
      this.statusMessage.set(`Save setlist error: ${String(err)}`);
      return false;
    }
  }

  async saveManagedSetlist(
    setlist: SetlistManifest,
    targetPath?: string | null,
  ): Promise<string | null> {
    if (!this.isTauriRuntime()) {
      const root = this.libraryConfig().setlists_root || '~/Music/PsalmStage/Setlists';
      const slug =
        setlist.name
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, '-')
          .replace(/^-+|-+$/g, '') || 'sunday-set';
      const resolvedPath =
        targetPath && targetPath.trim().length > 0 ? targetPath : `${root}/${slug}.json`;
      const summary: SetlistSummary = {
        id: setlist.id || slug,
        name: setlist.name,
        path: resolvedPath,
        song_count: setlist.items.length,
        total_estimated_sec: setlist.items.length * 240,
        modified_ms: Date.now(),
        song_titles: setlist.items.map((it) => it.title || it.song_id).filter(Boolean),
      };
      this.managedSetlists.update((list) => [
        summary,
        ...list.filter((s) => s.path !== resolvedPath),
      ]);
      this.activeSetlistPath.set(resolvedPath);
      this.markSetlistSaved();
      this.statusMessage.set(`Saved setlist "${setlist.name}"`);
      return resolvedPath;
    }
    try {
      const savedPath = await invoke<string>('save_managed_setlist', {
        setlist,
        path: targetPath ?? null,
      });
      this.activeSetlistPath.set(savedPath);
      this.markSetlistSaved();
      this.statusMessage.set(`Saved setlist "${setlist.name}"`);
      await this.refreshManagedSetlists();
      return savedPath;
    } catch (err) {
      this.statusMessage.set(`Save setlist error: ${String(err)}`);
      return null;
    }
  }

  /**
   * Saves the active setlist in place with zero dialog popups.
   * Overwrites `activeSetlistPath` if it exists; otherwise saves directly to Managed Setlists.
   */
  async saveCurrentSetlistChanges(): Promise<boolean> {
    const manifest = serializeSetlistManifest(this.snapshot());
    const existingPath = this.activeSetlistPath();
    if (existingPath) {
      return this.saveSetlistToDisk(existingPath, manifest);
    }
    const savedPath = await this.saveManagedSetlist(manifest, null);
    return Boolean(savedPath);
  }

  /**
   * Saves a duplicate copy of the active setlist under a new name in Managed Setlists
   * without overwriting the previously active file.
   */
  async saveCurrentSetlistAsManaged(newName: string): Promise<boolean> {
    const cleanName = newName.trim();
    if (!cleanName) {
      this.statusMessage.set('Enter a name for the setlist copy.');
      return false;
    }
    const slug =
      cleanName
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '') || 'sunday-set';
    await this.sendCommand({ type: 'SetSetlistName', payload: cleanName });
    const manifest: SetlistManifest = {
      ...serializeSetlistManifest(this.snapshot()),
      id: slug,
      name: cleanName,
    };
    if (this.isTauriRuntime()) {
      const savedPath = await this.saveManagedSetlist(manifest, null);
      return Boolean(savedPath);
    }
    const root = this.libraryConfig().setlists_root || '~/Music/PsalmStage/Setlists';
    let targetPath = `${root}/${slug}.json`;
    const taken = new Set(this.managedSetlists().map((s) => s.path));
    if (taken.has(targetPath)) {
      let suffix = 2;
      while (taken.has(`${root}/${slug}-${suffix}.json`)) suffix++;
      targetPath = `${root}/${slug}-${suffix}.json`;
    }
    const savedPath = await this.saveManagedSetlist(manifest, targetPath);
    return Boolean(savedPath);
  }

  /**
   * Opens the native OS Save dialog to save a duplicate setlist JSON to any chosen location.
   */
  async saveCurrentSetlistAsFile(newName?: string): Promise<boolean> {
    const cleanName = newName?.trim();
    if (cleanName) {
      await this.sendCommand({ type: 'SetSetlistName', payload: cleanName });
    }
    const manifest = serializeSetlistManifest(this.snapshot());
    const picked = await this.pickSaveSetlistFile(`${manifest.id}.psset`);
    if (!picked) return false;
    return this.saveSetlistToDisk(picked, manifest);
  }

  async createNewSetlist(options: {
    name: string;
    saveCurrent: boolean;
    saveAsCustomPath?: boolean;
    sections?: SetlistSection[];
  }): Promise<boolean> {
    if (this.liveLockActive()) {
      this.statusMessage.set('Unlock Live Lock before creating a new setlist.');
      return false;
    }
    const cur = this.snapshot();
    const hasContent = cur.setlist_items.length > 0 || cur.setlist_sections.length > 0;
    let savedLocation: string | null = null;

    if (options.saveCurrent && hasContent) {
      const currentManifest = serializeSetlistManifest(cur);
      if (options.saveAsCustomPath) {
        const picked = await this.pickSaveSetlistFile(`${currentManifest.id}.psset`);
        if (!picked) {
          return false;
        }
        const ok = await this.saveSetlistToDisk(picked, currentManifest);
        if (!ok) return false;
        savedLocation = picked;
      } else {
        const path = await this.saveManagedSetlist(currentManifest, this.activeSetlistPath());
        if (!path) return false;
        savedLocation = path;
      }
    }

    const nextName = options.name.trim() || 'New Sunday Set';
    const nextId =
      nextName
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '') || 'sunday-set';
    const starterSections = (options.sections ?? []).map((s) => ({ ...s }));
    const freshManifest: SetlistManifest = {
      id: nextId,
      name: nextName,
      sections: starterSections,
      items: [],
    };
    await this.sendCommand({ type: 'LoadSetlist', payload: freshManifest });
    this.activeSetlistPath.set(null);
    this.markSetlistSaved();
    this.dismissExternalSyncNotice();
    const sectionNote =
      starterSections.length > 0 ? ` with ${starterSections.length} service sections` : '';
    this.statusMessage.set(
      savedLocation
        ? `Saved "${cur.setlist_name}" and started fresh setlist "${nextName}"${sectionNote}.`
        : `Started fresh setlist "${nextName}"${sectionNote}.`,
    );
    return true;
  }

  async loadSetlistFromDisk(path: string): Promise<SetlistManifest | null> {
    if (!this.isTauriRuntime()) return null;
    try {
      const loaded = await invoke<SetlistManifest>('load_setlist_file', { path });
      this.activeSetlistPath.set(path);
      this.clearSetlistHistory();
      return loaded;
    } catch (err) {
      this.statusMessage.set(`Load setlist error: ${String(err)}`);
      return null;
    }
  }

  async refreshLibrary(fromExternalWatch = false): Promise<void> {
    if (!this.isTauriRuntime()) {
      return;
    }
    this.libraryScanning.set(true);
    try {
      const prevSetlists = new Set(this.managedSetlists().map((s) => `${s.path}:${s.modified_ms}`));
      const [cfg, entries, setlists] = await Promise.all([
        invoke<LibraryConfig>('get_library_config'),
        invoke<LibrarySongEntry[]>('scan_song_library'),
        invoke<SetlistSummary[]>('list_managed_setlists'),
      ]);
      this.libraryConfig.set(cfg);
      this.libraryEntries.set(entries);
      this.managedSetlists.set(setlists);
      if (fromExternalWatch && !this.liveLockActive()) {
        const newest = setlists.find((s) => !prevSetlists.has(`${s.path}:${s.modified_ms}`));
        if (newest) {
          this.externalSyncNotice.set(
            `Setlist "${newest.name}" (${newest.song_count} songs) updated on disk — ready to load.`,
          );
        } else {
          this.externalSyncNotice.set('Song Library updated from external tool.');
        }
      }
    } catch (err) {
      this.statusMessage.set(`Library scan error: ${String(err)}`);
    } finally {
      this.libraryScanning.set(false);
    }
  }

  async refreshManagedSetlists(): Promise<void> {
    if (!this.isTauriRuntime()) return;
    try {
      const setlists = await invoke<SetlistSummary[]>('list_managed_setlists');
      this.managedSetlists.set(setlists);
    } catch (err) {
      this.statusMessage.set(`Managed setlists error: ${String(err)}`);
    }
  }

  async loadAiHarnessInfo(): Promise<AiHarnessInfo | null> {
    if (!this.isTauriRuntime()) {
      return this.aiHarnessInfo();
    }
    try {
      const info = await invoke<AiHarnessInfo>('get_ai_harness_info');
      this.aiHarnessInfo.set(info);
      return info;
    } catch (err) {
      this.statusMessage.set(`AI harness info error: ${String(err)}`);
      return null;
    }
  }

  async installCliSymlink(): Promise<AiHarnessInfo | null> {
    if (!this.isTauriRuntime()) {
      const cur = this.aiHarnessInfo();
      if (cur) {
        const next = { ...cur, symlink_installed: true };
        this.aiHarnessInfo.set(next);
        return next;
      }
      return null;
    }
    try {
      const info = await invoke<AiHarnessInfo>('install_cli_symlink');
      this.aiHarnessInfo.set(info);
      this.statusMessage.set(`Installed CLI symlink at ${info.symlink_path ?? '~/.local/bin/psalm-stage-cli'}`);
      return info;
    } catch (err) {
      this.statusMessage.set(`CLI symlink error: ${String(err)}`);
      return null;
    }
  }

  dismissExternalSyncNotice(): void {
    this.externalSyncNotice.set(null);
  }

  async loadPadPresets(): Promise<PadPreset[]> {
    if (!this.isTauriRuntime()) {
      return this.padPresets();
    }
    try {
      const presets = await invoke<PadPreset[]>('list_pad_presets');
      this.padPresets.set(presets);
      return presets;
    } catch (err) {
      this.statusMessage.set(`Load pad presets error: ${String(err)}`);
      return this.padPresets();
    }
  }

  async saveUserPadPreset(preset: PadPreset): Promise<PadPreset[]> {
    if (!this.isTauriRuntime()) {
      const id =
        preset.id.trim() ||
        `user-${preset.name
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, '-')
          .replace(/^-|-$/g, '')}-${Date.now().toString().slice(-4)}`;
      const saved: PadPreset = { ...preset, id, is_factory: false };
      this.padPresets.update((list) => [...list.filter((p) => p.id !== id), saved]);
      return this.padPresets();
    }
    try {
      const next = await invoke<PadPreset[]>('save_user_pad_preset', { preset });
      this.padPresets.set(next);
      return next;
    } catch (err) {
      this.statusMessage.set(`Save pad preset error: ${String(err)}`);
      return this.padPresets();
    }
  }

  async deleteUserPadPreset(id: string): Promise<PadPreset[]> {
    if (!this.isTauriRuntime()) {
      this.padPresets.update((list) => list.filter((p) => p.id !== id || p.is_factory));
      return this.padPresets();
    }
    try {
      const next = await invoke<PadPreset[]>('delete_user_pad_preset', { id });
      this.padPresets.set(next);
      return next;
    } catch (err) {
      this.statusMessage.set(`Delete pad preset error: ${String(err)}`);
      return this.padPresets();
    }
  }

  async loadPercussionKits(): Promise<PercussionKitInfo[]> {
    if (!this.isTauriRuntime()) {
      return this.percussionKits();
    }
    try {
      const kits = await invoke<PercussionKitInfo[]>('list_percussion_kits');
      this.percussionKits.set(kits);
      return kits;
    } catch (err) {
      this.statusMessage.set(`Load percussion kits error: ${String(err)}`);
      return this.percussionKits();
    }
  }

  async generateStudioPercussionKit(
    profile: StudioKitProfile,
  ): Promise<PercussionKitInfo | null> {
    if (!this.isTauriRuntime()) {
      const profileMeta: Record<StudioKitProfile, { id: string; name: string }> = {
        StudioPraise: { id: 'studio-praise-kit', name: 'Studio Praise Kit' },
        MakossaLive: { id: 'makossa-live-kit', name: 'Makossa African Live Kit' },
        LagosAfricanLive: {
          id: 'lagos-african-live-kit',
          name: 'Lagos African Live Kit (Gangan/Djembe/Sekere)',
        },
        AcousticCajon: { id: 'acoustic-cajon-kit', name: 'Acoustic Cajon & Worship Kit' },
        IslandPraise: {
          id: 'island-praise-kit',
          name: 'Island Praise Kit (Steelpan & Timbales)',
        },
      };
      const meta = profileMeta[profile] ?? profileMeta.StudioPraise;
      const mockKit: PercussionKitInfo = {
        id: meta.id,
        name: meta.name,
        dir: `~/Music/PsalmStage/PercussionKits/${meta.id}`,
        sample_count: 61,
        instruments_covered: defaultPercussionChannels().map((c) => c.instrument),
      };
      this.percussionKits.update((list) => [
        ...list.filter((k) => k.id !== mockKit.id),
        mockKit,
      ]);
      return mockKit;
    }
    try {
      const info = await invoke<PercussionKitInfo>('generate_studio_percussion_kit', { profile });
      await this.loadPercussionKits();
      this.statusMessage.set(`Generated ${info.name} (${info.sample_count} WAV samples)`);
      return info;
    } catch (err) {
      this.statusMessage.set(`Generate percussion kit error: ${String(err)}`);
      return null;
    }
  }

  async browseAudioSampleFile(): Promise<string | null> {
    if (!this.isTauriRuntime()) {
      return '/samples/custom_gangan_hit.wav';
    }
    try {
      const selected = await open({
        directory: false,
        multiple: false,
        title: 'Select Percussion One-Shot Sample (WAV / FLAC / MP3)',
        filters: [{ name: 'Audio', extensions: ['wav', 'flac', 'mp3', 'ogg'] }],
      });
      return typeof selected === 'string' ? selected : null;
    } catch (err) {
      this.statusMessage.set(`Browse sample error: ${String(err)}`);
      return null;
    }
  }

  async browseSamplePackFolder(): Promise<string | null> {
    if (!this.isTauriRuntime()) {
      return '/samples/lagos-percussion-pack';
    }
    try {
      const selected = await open({
        directory: true,
        multiple: false,
        title: 'Select Folder of Percussion WAV Samples to Import',
      });
      return typeof selected === 'string' ? selected : null;
    } catch (err) {
      this.statusMessage.set(`Browse sample pack error: ${String(err)}`);
      return null;
    }
  }

  async importPercussionSamplePack(
    sourceDir: string,
    kitName: string,
  ): Promise<PercussionKitInfo | null> {
    if (!this.isTauriRuntime()) {
      const cleanName = kitName.trim() || 'Imported Sample Pack';
      const id = cleanName.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'imported-pack';
      const mockKit: PercussionKitInfo = {
        id,
        name: cleanName,
        dir: `~/Music/PsalmStage/PercussionKits/${id}`,
        sample_count: 16,
        instruments_covered: ['Kick', 'Snare', 'Gangan', 'Djembe', 'Sekere', 'Claps', 'SteelDrum'],
      };
      this.percussionKits.update((list) => [...list.filter((k) => k.id !== id), mockKit]);
      this.statusMessage.set(`Imported ${mockKit.name} (${mockKit.sample_count} samples)`);
      return mockKit;
    }
    try {
      const info = await invoke<PercussionKitInfo>('import_percussion_sample_pack', {
        sourceDir,
        kitName,
      });
      await this.loadPercussionKits();
      this.statusMessage.set(`Imported ${info.name} (${info.sample_count} samples)`);
      return info;
    } catch (err) {
      this.statusMessage.set(`Import sample pack error: ${String(err)}`);
      return null;
    }
  }

  async loadDrumLoopSessions(): Promise<DrumLoopSessionPreset[]> {
    if (!this.isTauriRuntime()) {
      return this.drumLoopSessions();
    }
    try {
      const sessions = await invoke<DrumLoopSessionPreset[]>('list_drum_loop_sessions');
      this.drumLoopSessions.set(sessions);
      return sessions;
    } catch (err) {
      this.statusMessage.set(`Load drum loop sessions error: ${String(err)}`);
      return this.drumLoopSessions();
    }
  }

  async saveDrumLoopSession(
    session: DrumLoopSessionPreset,
  ): Promise<DrumLoopSessionPreset[]> {
    if (!this.isTauriRuntime()) {
      const id =
        session.id.trim() ||
        session.name
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, '-')
          .replace(/^-|-$/g, '') ||
        `session-${Date.now().toString().slice(-4)}`;
      const saved: DrumLoopSessionPreset = { ...session, id };
      this.drumLoopSessions.update((list) => {
        const next = [...list.filter((s) => s.id !== id), saved];
        persistPreviewDrumLoopSessions(next);
        return next;
      });
      return this.drumLoopSessions();
    }
    try {
      const next = await invoke<DrumLoopSessionPreset[]>('save_drum_loop_session', { session });
      this.drumLoopSessions.set(next);
      return next;
    } catch (err) {
      this.statusMessage.set(`Save drum loop session error: ${String(err)}`);
      return this.drumLoopSessions();
    }
  }

  async deleteDrumLoopSession(id: string): Promise<DrumLoopSessionPreset[]> {
    if (!this.isTauriRuntime()) {
      this.drumLoopSessions.update((list) => {
        const next = list.filter((s) => s.id !== id);
        persistPreviewDrumLoopSessions(next);
        return next;
      });
      return this.drumLoopSessions();
    }
    try {
      const next = await invoke<DrumLoopSessionPreset[]>('delete_drum_loop_session', { id });
      this.drumLoopSessions.set(next);
      return next;
    } catch (err) {
      this.statusMessage.set(`Delete drum loop session error: ${String(err)}`);
      return this.drumLoopSessions();
    }
  }

  async loadPercussionLoops(): Promise<CustomPercussionPattern[]> {
    if (!this.isTauriRuntime()) {
      return this.percussionLoops();
    }
    try {
      const loops = await invoke<CustomPercussionPattern[]>('list_percussion_loops');
      this.percussionLoops.set(loops);
      return loops;
    } catch (err) {
      this.statusMessage.set(`Load percussion loops error: ${String(err)}`);
      return this.percussionLoops();
    }
  }

  async savePercussionLoop(
    pattern: CustomPercussionPattern,
  ): Promise<CustomPercussionPattern[]> {
    if (!this.isTauriRuntime()) {
      const id =
        pattern.id.trim() ||
        pattern.name
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, '-')
          .replace(/^-|-$/g, '') ||
        `loop-${Date.now().toString().slice(-4)}`;
      const saved: CustomPercussionPattern = { ...pattern, id };
      this.percussionLoops.update((list) => {
        const next = [...list.filter((l) => l.id !== id), saved];
        persistPreviewCustomLoops(next);
        return next;
      });
      return this.percussionLoops();
    }
    try {
      const next = await invoke<CustomPercussionPattern[]>('save_percussion_loop', { pattern });
      this.percussionLoops.set(next);
      return next;
    } catch (err) {
      this.statusMessage.set(`Save percussion loop error: ${String(err)}`);
      return this.percussionLoops();
    }
  }

  async deletePercussionLoop(id: string): Promise<CustomPercussionPattern[]> {
    if (!this.isTauriRuntime()) {
      this.percussionLoops.update((list) => {
        const next = list.filter((l) => l.id !== id);
        persistPreviewCustomLoops(next);
        return next;
      });
      return this.percussionLoops();
    }
    try {
      const next = await invoke<CustomPercussionPattern[]>('delete_percussion_loop', { id });
      this.percussionLoops.set(next);
      return next;
    } catch (err) {
      this.statusMessage.set(`Delete percussion loop error: ${String(err)}`);
      return this.percussionLoops();
    }
  }

  async loadInstrumentSounds(): Promise<SavedInstrumentSound[]> {
    if (!this.isTauriRuntime()) {
      return this.savedInstrumentSounds();
    }
    try {
      const sounds = await invoke<SavedInstrumentSound[]>('list_instrument_sounds');
      this.savedInstrumentSounds.set(sounds);
      return sounds;
    } catch (err) {
      this.statusMessage.set(`Load instrument sounds error: ${String(err)}`);
      return this.savedInstrumentSounds();
    }
  }

  async saveInstrumentSound(sound: SavedInstrumentSound): Promise<SavedInstrumentSound[]> {
    if (!this.isTauriRuntime()) {
      const id =
        sound.id.trim() ||
        sound.name
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, '-')
          .replace(/^-+|-+$/g, '') ||
        'custom-sound';
      const saved: SavedInstrumentSound = {
        ...sound,
        id,
        rendered_wav_path:
          sound.rendered_wav_path || `~/Music/PsalmStage/CustomInstruments/${id}.wav`,
        shaper: { ...sound.shaper },
      };
      this.savedInstrumentSounds.update((list) => {
        const updated = list
          .filter((item) => item.id !== id)
          .map((item) =>
            saved.is_default_for_instrument && item.instrument === saved.instrument
              ? { ...item, is_default_for_instrument: false }
              : item,
          );
        const next = [...updated, saved].sort((a, b) => a.name.localeCompare(b.name));
        persistPreviewInstrumentSounds(next);
        return next;
      });
      return this.savedInstrumentSounds();
    }
    try {
      const next = await invoke<SavedInstrumentSound[]>('save_instrument_sound', { sound });
      this.savedInstrumentSounds.set(next);
      return next;
    } catch (err) {
      this.statusMessage.set(`Save instrument sound error: ${String(err)}`);
      return this.savedInstrumentSounds();
    }
  }

  async deleteInstrumentSound(id: string): Promise<SavedInstrumentSound[]> {
    if (!this.isTauriRuntime()) {
      this.savedInstrumentSounds.update((list) => {
        const next = list.filter((s) => s.id !== id);
        persistPreviewInstrumentSounds(next);
        return next;
      });
      return this.savedInstrumentSounds();
    }
    try {
      const next = await invoke<SavedInstrumentSound[]>('delete_instrument_sound', { id });
      this.savedInstrumentSounds.set(next);
      return next;
    } catch (err) {
      this.statusMessage.set(`Delete instrument sound error: ${String(err)}`);
      return this.savedInstrumentSounds();
    }
  }

  async applySavedInstrumentSound(sound: SavedInstrumentSound): Promise<void> {
    await this.sendCommand({
      type: 'LoadPercussionInstrumentSample',
      payload: {
        instrument: sound.instrument,
        path: sound.source_sample_path ?? null,
      },
    });
    await this.sendCommand({
      type: 'SetPercussionChannel',
      payload: {
        instrument: sound.instrument,
        pan: sound.pan,
        tune_semitones: sound.tune_semitones,
        follow_song_key: sound.follow_song_key,
        shaper: { ...sound.shaper },
        sound_preset_id: sound.id,
        sound_preset_name: sound.name,
      },
    });
  }

  async auditionLayeredInstrumentSound(sound: SavedInstrumentSound): Promise<void> {
    if (!this.isTauriRuntime()) {
      await this.sendCommand({
        type: 'TriggerPercussionPreview',
        payload: {
          instrument: sound.instrument,
          variant: 'Accent',
          velocity: 0.94,
        },
      });
      return;
    }
    try {
      await invoke('audition_layered_instrument_sound', { sound });
    } catch (err) {
      this.statusMessage.set(`Audition layered sound error: ${String(err)}`);
    }
  }

  async installSoundIntoKit(
    kitDir: string,
    instrument: PercussionInstrument,
    variant: HitVariant,
    sourceWavPath: string,
  ): Promise<PercussionKitInfo | null> {
    if (!this.isTauriRuntime()) {
      const found = this.percussionKits().find((k) => k.dir === kitDir) ?? null;
      this.statusMessage.set(`Installed ${instrument} (${variant}) into kit.`);
      return found;
    }
    try {
      const info = await invoke<PercussionKitInfo>('install_sound_into_kit', {
        kitDir,
        instrument,
        variant,
        sourceWavPath,
      });
      await this.loadPercussionKits();
      return info;
    } catch (err) {
      this.statusMessage.set(`Install sound into kit error: ${String(err)}`);
      return null;
    }
  }

  async exportSoundPack(
    soundIds: string[],
    packName: string,
    author: string,
    description: string,
    destPath?: string,
  ): Promise<SoundPackSummary | null> {
    if (!this.isTauriRuntime()) {
      const slug =
        packName
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, '-')
          .replace(/^-+|-+$/g, '') || 'sound-pack';
      return {
        path: destPath || `~/Music/PsalmStage/SoundPacks/${slug}.pspack`,
        id: slug,
        name: packName.trim() || 'Psalm Stage Sound Pack',
        sound_count: soundIds.length || this.savedInstrumentSounds().length,
        size_bytes: 0,
      };
    }
    let resolvedDest = destPath;
    if (!resolvedDest) {
      const selected = await save({
        title: 'Export Psalm Stage Sound Pack',
        defaultPath: `${packName.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-') || 'sound-pack'}.pspack`,
        filters: [{ name: 'Psalm Stage Sound Pack', extensions: ['pspack', 'json'] }],
      });
      if (!selected) return null;
      resolvedDest = selected;
    }
    try {
      return await invoke<SoundPackSummary>('export_sound_pack', {
        soundIds,
        packName,
        author,
        description,
        destPath: resolvedDest,
      });
    } catch (err) {
      this.statusMessage.set(`Export sound pack error: ${String(err)}`);
      return null;
    }
  }

  async importSoundPack(
    alsoCreateKit: boolean,
    packPath?: string,
  ): Promise<SoundPackImportResult | null> {
    if (!this.isTauriRuntime()) {
      return {
        pack_name: 'Imported Sound Pack',
        author: 'Preview',
        imported_sounds: [],
        created_kit: null,
      };
    }
    let resolvedPack = packPath;
    if (!resolvedPack) {
      const selected = await open({
        title: 'Import Psalm Stage Sound Pack',
        multiple: false,
        filters: [{ name: 'Psalm Stage Sound Pack', extensions: ['pspack', 'json'] }],
      });
      if (!selected || typeof selected !== 'string') return null;
      resolvedPack = selected;
    }
    try {
      const res = await invoke<SoundPackImportResult>('import_sound_pack', {
        packPath: resolvedPack,
        alsoCreateKit,
      });
      await this.loadInstrumentSounds();
      if (alsoCreateKit) {
        await this.loadPercussionKits();
      }
      return res;
    } catch (err) {
      this.statusMessage.set(`Import sound pack error: ${String(err)}`);
      return null;
    }
  }

  async cloneStyleToCustomPattern(
    style: PercussionStyle,
    id: string,
    name: string,
  ): Promise<CustomPercussionPattern> {
    if (!this.isTauriRuntime()) {
      const isCompound = style === 'Woro' || style === 'Worship68';
      if (style === 'AlujoPraise') {
        return {
          id,
          name,
          steps_per_bar: 16,
          bars_in_cycle: 1,
          swing: 0.05,
          is_compound: false,
          time_signature: [4, 4],
          hits: [
            { step: 0, instrument: 'Kick', velocity: 0.9, variant: 'Standard', min_intensity: 'Low' },
            { step: 8, instrument: 'Kick', velocity: 0.86, variant: 'Standard', min_intensity: 'Low' },
            { step: 0, instrument: 'Sekere', velocity: 0.84, variant: 'Accent', min_intensity: 'Low' },
            { step: 4, instrument: 'Sekere', velocity: 0.78, variant: 'Accent', min_intensity: 'Low' },
            { step: 8, instrument: 'Sekere', velocity: 0.84, variant: 'Accent', min_intensity: 'Low' },
            { step: 12, instrument: 'Sekere', velocity: 0.78, variant: 'Accent', min_intensity: 'Low' },
            { step: 0, instrument: 'Gangan', velocity: 0.86, variant: 'Standard', min_intensity: 'Medium' },
            { step: 3, instrument: 'Gangan', velocity: 0.8, variant: 'Accent', min_intensity: 'Medium' },
            { step: 10, instrument: 'Gangan', velocity: 0.84, variant: 'Special', min_intensity: 'Medium' },
            { step: 4, instrument: 'Djembe', velocity: 0.84, variant: 'Accent', min_intensity: 'Medium' },
            { step: 12, instrument: 'Djembe', velocity: 0.86, variant: 'Accent', min_intensity: 'Medium' },
            { step: 4, instrument: 'Claps', velocity: 0.88, variant: 'Standard', min_intensity: 'Medium' },
            { step: 12, instrument: 'Claps', velocity: 0.9, variant: 'Accent', min_intensity: 'Medium' },
            { step: 0, instrument: 'Bell', velocity: 0.82, variant: 'Accent', min_intensity: 'High' },
            { step: 6, instrument: 'Bell', velocity: 0.8, variant: 'Accent', min_intensity: 'High' },
            { step: 12, instrument: 'Bell', velocity: 0.82, variant: 'Accent', min_intensity: 'High' },
          ],
        };
      }
      if (style === 'IslandCalypso') {
        return {
          id,
          name,
          steps_per_bar: 16,
          bars_in_cycle: 1,
          swing: 0.04,
          is_compound: false,
          time_signature: [4, 4],
          hits: [
            { step: 0, instrument: 'Kick', velocity: 0.86, variant: 'Standard', min_intensity: 'Low' },
            { step: 6, instrument: 'Kick', velocity: 0.74, variant: 'Soft', min_intensity: 'Low' },
            { step: 8, instrument: 'Kick', velocity: 0.84, variant: 'Standard', min_intensity: 'Low' },
            { step: 0, instrument: 'SteelDrum', velocity: 0.84, variant: 'Standard', min_intensity: 'Medium' },
            { step: 3, instrument: 'SteelDrum', velocity: 0.78, variant: 'Accent', min_intensity: 'Medium' },
            { step: 6, instrument: 'SteelDrum', velocity: 0.8, variant: 'Special', min_intensity: 'Medium' },
            { step: 12, instrument: 'SteelDrum', velocity: 0.82, variant: 'Soft', min_intensity: 'Medium' },
            { step: 0, instrument: 'Maracas', velocity: 0.68, variant: 'Accent', min_intensity: 'Low' },
            { step: 4, instrument: 'Maracas', velocity: 0.66, variant: 'Accent', min_intensity: 'Low' },
            { step: 8, instrument: 'Maracas', velocity: 0.68, variant: 'Accent', min_intensity: 'Low' },
            { step: 12, instrument: 'Maracas', velocity: 0.66, variant: 'Accent', min_intensity: 'Low' },
            { step: 14, instrument: 'Timbales', velocity: 0.82, variant: 'Accent', min_intensity: 'High' },
          ],
        };
      }
      if (style === 'WorshipBuildBallad') {
        return {
          id,
          name,
          steps_per_bar: 16,
          bars_in_cycle: 1,
          swing: 0.0,
          is_compound: false,
          time_signature: [4, 4],
          hits: [
            { step: 0, instrument: 'Kick', velocity: 0.8, variant: 'Soft', min_intensity: 'Low' },
            { step: 8, instrument: 'Kick', velocity: 0.76, variant: 'Soft', min_intensity: 'Low' },
            { step: 4, instrument: 'Snare', velocity: 0.72, variant: 'Soft', min_intensity: 'Low' },
            { step: 12, instrument: 'Snare', velocity: 0.76, variant: 'Soft', min_intensity: 'Low' },
            { step: 0, instrument: 'Toms', velocity: 0.78, variant: 'Soft', min_intensity: 'Medium' },
            { step: 4, instrument: 'Toms', velocity: 0.72, variant: 'Soft', min_intensity: 'Medium' },
            { step: 8, instrument: 'Toms', velocity: 0.78, variant: 'Soft', min_intensity: 'Medium' },
            { step: 12, instrument: 'Toms', velocity: 0.74, variant: 'Standard', min_intensity: 'Medium' },
            { step: 0, instrument: 'SubBoom', velocity: 0.86, variant: 'Standard', min_intensity: 'High' },
            { step: 0, instrument: 'Cymbals', velocity: 0.74, variant: 'Accent', min_intensity: 'High' },
            { step: 4, instrument: 'Cymbals', velocity: 0.6, variant: 'Standard', min_intensity: 'High' },
            { step: 8, instrument: 'Cymbals', velocity: 0.62, variant: 'Standard', min_intensity: 'High' },
            { step: 12, instrument: 'Cymbals', velocity: 0.6, variant: 'Standard', min_intensity: 'High' },
          ],
        };
      }
      return {
        id,
        name,
        steps_per_bar: style === 'Woro' ? 24 : style === 'Worship68' ? 12 : 16,
        bars_in_cycle: 1,
        swing: style === 'Makossa' ? 0.03 : 0.0,
        is_compound: isCompound,
        time_signature: style === 'Woro' ? [12, 8] : style === 'Worship68' ? [6, 8] : [4, 4],
        hits: [
          { step: 0, instrument: 'Kick', velocity: 0.92, variant: 'Standard', min_intensity: 'Low' },
          { step: 4, instrument: 'Snare', velocity: 0.85, variant: 'Standard', min_intensity: 'Medium' },
          { step: 4, instrument: 'Claps', velocity: 0.82, variant: 'Standard', min_intensity: 'Medium' },
          { step: 8, instrument: 'Kick', velocity: 0.88, variant: 'Standard', min_intensity: 'Low' },
          { step: 12, instrument: 'Snare', velocity: 0.85, variant: 'Standard', min_intensity: 'Medium' },
          { step: 12, instrument: 'Claps', velocity: 0.84, variant: 'Standard', min_intensity: 'Medium' },
          { step: 2, instrument: 'Tambourine', velocity: 0.72, variant: 'Accent', min_intensity: 'High' },
          { step: 10, instrument: 'Tambourine', velocity: 0.72, variant: 'Accent', min_intensity: 'High' },
        ],
      };
    }
    return invoke<CustomPercussionPattern>('clone_style_to_custom_pattern', { style, id, name });
  }

  async exportPercussionLoopBundle(
    request: ExportLoopBundleRequest,
  ): Promise<ExportLoopBundleResult | null> {
    if (!this.isTauriRuntime()) {
      const mockRes: ExportLoopBundleResult = {
        song_dir: `${this.libraryConfig().library_root}/${request.title.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`,
        title: request.title,
        bpm: request.bpm,
        duration_sec: (request.bars * request.time_signature[0] * 60) / request.bpm,
        stem_files: [
          'kick.wav',
          'snare.wav',
          'hihat.wav',
          'hand_drums.wav',
          'tambourine.wav',
          'shaker.wav',
          'claps.wav',
          'clave.wav',
          'bell.wav',
        ],
      };
      this.statusMessage.set(
        `Exported 9-stem loop bundle "${mockRes.title}" (${mockRes.stem_files.length} WAV stems)`,
      );
      return mockRes;
    }
    try {
      const res = await invoke<ExportLoopBundleResult>('export_percussion_loop_bundle', {
        request,
      });
      await this.refreshLibrary();
      this.statusMessage.set(
        `Exported ${res.stem_files.length}-stem loop "${res.title}" to Library`,
      );
      return res;
    } catch (err) {
      this.statusMessage.set(`Export loop bundle error: ${String(err)}`);
      return null;
    }
  }

  async ensureLibraryRoot(): Promise<string | null> {
    if (!this.isTauriRuntime()) {
      return this.libraryConfig().library_root;
    }
    try {
      const root = await invoke<string>('ensure_library_root');
      await this.refreshLibrary();
      return root;
    } catch (err) {
      this.statusMessage.set(`Library root error: ${String(err)}`);
      return null;
    }
  }

  async saveLibraryConfig(config: LibraryConfig): Promise<void> {
    if (!this.isTauriRuntime()) {
      this.libraryConfig.set(config);
      return;
    }
    try {
      const saved = await invoke<LibraryConfig>('save_library_config', { config });
      this.libraryConfig.set(saved);
      await this.refreshLibrary();
    } catch (err) {
      this.statusMessage.set(`Save library config error: ${String(err)}`);
    }
  }

  async linkLibraryFolder(folder: string): Promise<void> {
    const trimmed = folder.trim();
    if (!trimmed) return;
    const cur = this.libraryConfig();
    if (cur.linked_folders.includes(trimmed) || cur.library_root === trimmed) return;
    await this.saveLibraryConfig({
      ...cur,
      linked_folders: [...cur.linked_folders, trimmed],
    });
  }

  async unlinkLibraryFolder(folder: string): Promise<void> {
    const cur = this.libraryConfig();
    await this.saveLibraryConfig({
      ...cur,
      linked_folders: cur.linked_folders.filter((f) => f !== folder),
    });
  }

  async loadWorkbenchState(): Promise<void> {
    if (!this.isTauriRuntime()) return;
    try {
      const [cfg, tools] = await Promise.all([
        invoke<WorkbenchConfig>('get_workbench_config'),
        invoke<ToolchainStatus>('detect_workbench_tools'),
      ]);
      this.workbenchConfig.set(cfg);
      this.toolchainStatus.set(tools);
    } catch (err) {
      this.statusMessage.set(`Workbench init error: ${String(err)}`);
    }
  }

  async saveWorkbenchConfig(config: WorkbenchConfig): Promise<void> {
    if (!this.isTauriRuntime()) {
      this.workbenchConfig.set(config);
      return;
    }
    try {
      const saved = await invoke<WorkbenchConfig>('save_workbench_config', { config });
      this.workbenchConfig.set(saved);
      await this.detectWorkbenchTools();
    } catch (err) {
      this.statusMessage.set(`Save workbench config error: ${String(err)}`);
    }
  }

  async detectWorkbenchTools(): Promise<ToolchainStatus | null> {
    if (!this.isTauriRuntime()) {
      return this.toolchainStatus();
    }
    try {
      const status = await invoke<ToolchainStatus>('detect_workbench_tools');
      this.toolchainStatus.set(status);
      return status;
    } catch (err) {
      this.statusMessage.set(`Tool detection error: ${String(err)}`);
      return null;
    }
  }

  async pickAudioFile(): Promise<string | null> {
    if (!this.isTauriRuntime()) return null;
    try {
      const selected = await open({
        multiple: false,
        title: 'Select Audio File (WAV, MP3, FLAC, OGG, M4A)',
        filters: [
          {
            name: 'Audio Files',
            extensions: ['wav', 'mp3', 'flac', 'ogg', 'm4a', 'aac'],
          },
        ],
      });
      return typeof selected === 'string' ? selected : null;
    } catch (err) {
      this.statusMessage.set(`Audio picker error: ${String(err)}`);
      return null;
    }
  }

  async pickExecutableFile(toolLabel: string): Promise<string | null> {
    if (!this.isTauriRuntime()) return null;
    try {
      const selected = await open({
        multiple: false,
        title: `Locate ${toolLabel} Executable`,
      });
      return typeof selected === 'string' ? selected : null;
    } catch (err) {
      this.statusMessage.set(`File picker error: ${String(err)}`);
      return null;
    }
  }

  async probeYouTubeUrl(url: string): Promise<{ meta: YouTubeMetadata | null; error: string | null }> {
    if (!this.isTauriRuntime()) {
      return {
        meta: {
          title: 'YouTube Worship Track (Preview)',
          uploader: 'Worship Channel',
          duration_sec: 264,
          webpage_url: url,
        },
        error: null,
      };
    }
    try {
      const meta = await invoke<YouTubeMetadata>('probe_youtube_url', { url });
      return { meta, error: null };
    } catch (err) {
      const msg = String(err);
      this.statusMessage.set(`YouTube lookup error: ${msg}`);
      return { meta: null, error: msg };
    }
  }

  async startImportJob(request: ImportJobRequest): Promise<string | null> {
    this.workbenchLogs.set([]);
    if (!this.isTauriRuntime()) {
      const sourceKind = request.source.kind === 'YouTubeUrl' ? 'youtube' : 'local_file';
      const sourceRef = canonicalizeSourceRef(sourceKind, request.source.value);
      const cachedMatch = !request.force_reextract
        ? this.libraryEntries().find(
            (e) => e.status === 'Ready' && e.provenance?.source_ref === sourceRef,
          )
        : undefined;

      const jobId = `preview-job-${Date.now()}`;
      if (cachedMatch) {
        this.workbenchJob.set({
          job_id: jobId,
          status: 'Completed',
          stage: 'Loaded from Library Cache',
          progress_pct: 100,
          message: `Reused existing stems for "${cachedMatch.title}" from Library (skipped re-extraction).`,
          log_line: cachedMatch.dir,
          output_dir: cachedMatch.dir,
        });
        return jobId;
      }

      const previewTitle =
        request.song_title?.trim() ||
        (request.source.kind === 'LocalFile'
          ? request.source.value.split(/[/\\]/).pop()?.replace(/\.[^.]+$/, '') || 'Imported Track'
          : 'YouTube Worship Track');
      const dir = `/library/${previewTitle}`;
      const provenance: ImportProvenance = {
        source_kind: sourceKind,
        source_ref: sourceRef,
        original_source: request.source.value,
        separation_engine: request.separation_engine,
        stem_preset: request.stem_preset,
        custom_model: request.custom_model,
      };
      const stemNames =
        request.separation_engine === 'None'
          ? ['music']
          : request.stem_preset === 'TwoStems'
            ? ['vocals', 'instrumental']
            : request.stem_preset === 'SixStems'
              ? ['drums', 'bass', 'vocals', 'guitar', 'piano', 'other']
              : ['drums', 'bass', 'vocals', 'music'];

      this.workbenchJob.set({
        job_id: jobId,
        status: 'Completed',
        stage: 'Available in Library',
        progress_pct: 100,
        message: `Preview imported "${previewTitle}" and added to Library`,
        log_line: dir,
        output_dir: dir,
      });

      const nextEntry: LibrarySongEntry = {
        dir,
        status: 'Ready',
        song_id: previewTitle.toLowerCase().replace(/[^a-z0-9]+/g, '-'),
        title: previewTitle,
        artist: '',
        original_key: 'G',
        bpm: 76,
        time_signature: [4, 4],
        estimated_duration_sec: 240,
        section_names: ['Intro', 'Verse 1', 'Chorus'],
        stem_names: stemNames,
        has_cues: false,
        missing_files: [],
        provenance,
      };
      this.libraryEntries.update((list) => {
        const filtered = list.filter((e) => e.dir !== dir);
        return [nextEntry, ...filtered];
      });
      return jobId;
    }
    try {
      this.workbenchJob.set({
        job_id: 'pending',
        status: 'Running',
        stage: 'Starting',
        progress_pct: 2,
        message: 'Launching import pipeline...',
        log_line: null,
        output_dir: null,
      });
      return await invoke<string>('start_import_job', { request });
    } catch (err) {
      this.workbenchJob.set({
        job_id: 'failed',
        status: 'Failed',
        stage: 'Error',
        progress_pct: 0,
        message: String(err),
        log_line: String(err),
        output_dir: null,
      });
      return null;
    }
  }

  async cancelImportJob(): Promise<void> {
    if (!this.isTauriRuntime()) return;
    try {
      await invoke('cancel_import_job');
    } catch (err) {
      this.statusMessage.set(`Cancel job error: ${String(err)}`);
    }
  }

  async analyzeWaveform(
    path: string,
    isDir: boolean,
    numBuckets = 640,
    hintBpm?: number,
    beatsPerBar?: number,
    forceRefresh?: boolean,
  ): Promise<AudioAnalysisResult | null> {
    if (!this.isTauriRuntime()) {
      const peaks: [number, number][] = Array.from({ length: numBuckets }, (_, i) => {
        const env = 0.25 + 0.55 * Math.abs(Math.sin(i * 0.08)) * (0.6 + 0.4 * Math.cos(i * 0.023));
        return [-env, env] as [number, number];
      });
      return {
        source_file: path.split(/[/\\]/).pop() ?? 'audio.wav',
        duration_sec: 240,
        sample_rate: 48000,
        channels: 2,
        estimated_bpm: hintBpm ?? 76,
        estimated_first_downbeat_sec: 0.4,
        estimated_key: null,
        key_confidence: 0,
        key_candidates: [],
        peaks,
      };
    }
    try {
      return await invoke<AudioAnalysisResult>('analyze_audio_waveform', {
        path,
        isDir,
        numBuckets,
        hintBpm: hintBpm ?? null,
        beatsPerBar: beatsPerBar ?? null,
        forceRefresh: forceRefresh ?? null,
      });
    } catch (err) {
      this.statusMessage.set(`Waveform analysis error: ${String(err)}`);
      return null;
    }
  }

  applyAudioDevices(devices: AudioDeviceInfo[], fromManualScan = false): void {
    this.audioDevices.set(devices);
    const activeName = this.snapshot().device_name;
    const nextNames = new Set(devices.map((d) => d.name));

    if (!this.outputInventoryInitialized) {
      this.lastKnownOutputNames = nextNames;
      this.outputInventoryInitialized = true;
      if (fromManualScan) {
        this.statusMessage.set(`Scanned ${devices.length} audio output(s)`);
      }
      return;
    }

    const newlyAdded = devices.filter(
      (d) => !this.lastKnownOutputNames.has(d.name) && d.name !== activeName,
    );
    this.lastKnownOutputNames = nextNames;

    if (newlyAdded.length > 0) {
      const detected = newlyAdded[0];
      this.newlyDetectedOutput.set(detected);
      this.statusMessage.set(
        `New audio output detected: ${detected.name} (${detected.max_channels} ch)`,
      );
      return;
    }

    const currentDetected = this.newlyDetectedOutput();
    if (
      currentDetected &&
      (!nextNames.has(currentDetected.name) || currentDetected.name === activeName)
    ) {
      this.newlyDetectedOutput.set(null);
    }

    if (fromManualScan) {
      this.statusMessage.set(`Scanned ${devices.length} audio output(s)`);
    }
  }

  async scanAudioOutputs(): Promise<AudioDeviceInfo[]> {
    this.scanningOutputs.set(true);
    try {
      if (!this.isTauriRuntime()) {
        const current = this.audioDevices();
        this.applyAudioDevices(current, true);
        return current;
      }
      const devices = await invoke<AudioDeviceInfo[]>('list_audio_devices');
      this.applyAudioDevices(devices, true);
      return devices;
    } catch (err) {
      this.statusMessage.set(`Output scan error: ${String(err)}`);
      return this.audioDevices();
    } finally {
      this.scanningOutputs.set(false);
    }
  }

  async useDetectedOutput(deviceName?: string): Promise<void> {
    const target = deviceName ?? this.newlyDetectedOutput()?.name;
    if (!target) return;
    this.newlyDetectedOutput.set(null);
    await this.sendCommand({ type: 'SelectOutputDevice', payload: target });
    this.statusMessage.set(`Switched audio output to ${target}`);
  }

  dismissDetectedOutput(): void {
    this.newlyDetectedOutput.set(null);
  }

  async refreshHardware(): Promise<void> {
    if (!this.isTauriRuntime()) {
      await this.scanAudioOutputs();
      return;
    }
    try {
      const [, ports, connected] = await Promise.all([
        this.scanAudioOutputs(),
        invoke<MidiPortInfo[]>('list_midi_ports'),
        invoke<string | null>('connected_midi_port'),
      ]);
      this.midiPorts.set(ports);
      this.connectedMidiPort.set(connected);
    } catch (err) {
      this.statusMessage.set(`Hardware scan error: ${String(err)}`);
    }
  }

  async connectMidiPort(portIndex: number): Promise<void> {
    if (!this.isTauriRuntime()) return;
    try {
      const name = await invoke<string>('connect_midi_port', { portIndex });
      this.connectedMidiPort.set(name);
      this.statusMessage.set(`MIDI Connected: ${name}`);
    } catch (err) {
      this.statusMessage.set(`MIDI Connection Error: ${String(err)}`);
    }
  }

  async connectAllMidi(): Promise<void> {
    if (!this.isTauriRuntime()) return;
    try {
      const name = await invoke<string>('connect_all_midi');
      this.connectedMidiPort.set(name);
      this.statusMessage.set(`MIDI Connected: ${name}`);
    } catch (err) {
      this.statusMessage.set(`MIDI Omni Error: ${String(err)}`);
    }
  }

  async disconnectMidiPort(): Promise<void> {
    if (!this.isTauriRuntime()) return;
    await invoke('disconnect_midi_port');
    this.connectedMidiPort.set(null);
  }

  async toggleMidiAssignMode(enabled: boolean): Promise<void> {
    this.midiAssignMode.set(enabled);
    if (!enabled) {
      this.listeningTarget.set(null);
    }
    if (this.isTauriRuntime()) {
      await invoke('set_midi_learn_mode', { enabled });
    }
  }

  startListeningForTarget(
    target: MidiTarget,
    label: string,
    behavior: MidiTriggerBehavior = 'Momentary',
  ): void {
    if (!this.midiAssignMode()) return;
    this.listeningTarget.set({ target, label, behavior });
  }

  cancelListening(): void {
    this.listeningTarget.set(null);
  }

  async deleteMidiBinding(id: string): Promise<void> {
    if (!this.isTauriRuntime()) {
      this.midiBindings.update((list) => list.filter((b) => b.id !== id));
      return;
    }
    const updated = await invoke<MidiBinding[]>('delete_midi_binding', { id });
    this.midiBindings.set(updated);
  }

  bindingsFor(target: MidiTarget): MidiBinding[] {
    const key = JSON.stringify(target);
    return this.midiBindings().filter((b) => JSON.stringify(b.target) === key);
  }

  async unassignMidiTarget(target: MidiTarget): Promise<void> {
    const key = JSON.stringify(target);
    const matches = this.midiBindings().filter((b) => JSON.stringify(b.target) === key);
    if (this.listeningTarget() && JSON.stringify(this.listeningTarget()!.target) === key) {
      this.listeningTarget.set(null);
    }
    for (const binding of matches) {
      await this.deleteMidiBinding(binding.id);
    }
  }

  bindingLabelFor(target: MidiTarget): string | null {
    const match = this.midiBindings().find(
      (b) => JSON.stringify(b.target) === JSON.stringify(target),
    );
    if (!match) return null;
    const ch = match.channel ? `Ch${match.channel}` : 'Any';
    const kind =
      match.kind === 'Note'
        ? `Note ${match.number}`
        : match.kind === 'ControlChange'
          ? `CC ${match.number}`
          : match.kind === 'PitchBend'
            ? 'PitchBend'
            : `PC ${match.number}`;
    return `${ch} • ${kind}`;
  }

  private async completeMidiLearn(
    raw: RawMidiEvent,
    target: MidiTarget,
    behavior: MidiTriggerBehavior,
  ): Promise<void> {
    const id = `${JSON.stringify(target)}::${raw.channel}::${raw.kind}::${raw.number}`;
    const binding: MidiBinding = {
      id,
      device_name: raw.device_name,
      channel: raw.channel,
      kind: raw.kind,
      number: raw.number,
      behavior: raw.kind === 'ControlChange' && behavior === 'Continuous' ? 'Continuous' : behavior,
      target,
      invert: false,
    };
    this.listeningTarget.set(null);
    if (this.isTauriRuntime()) {
      const updated = await invoke<MidiBinding[]>('save_midi_binding', { binding });
      this.midiBindings.set(updated);
    } else {
      this.midiBindings.update((list) => [...list.filter((b) => b.id !== id), binding]);
    }
  }

  private applyPreviewCommand(command: EngineCommand): void {
    this.snapshot.update((cur) => {
      switch (command.type) {
        case 'PlayStop':
          return {
            ...cur,
            is_playing: !cur.is_playing,
            pad_enabled: cur.is_playing ? false : cur.pad_enabled,
            percussion_audition_playing: !cur.is_playing ? false : cur.percussion_audition_playing,
          };
        case 'Play':
          return { ...cur, is_playing: true, percussion_audition_playing: false };
        case 'Stop':
          return {
            ...cur,
            is_playing: false,
            pad_enabled: false,
            armed_section_id: null,
            current_position_sec: 0,
          };
        case 'SeekSec': {
          const clamped = Math.max(0, Math.min(cur.total_duration_sec, command.payload));
          const spb = (60 / Math.max(30, cur.current_bpm)) * Math.max(1, cur.beats_per_bar);
          const bar = Math.max(1, Math.floor(clamped / spb) + 1);
          const matchedSection = cur.sections.find((s) =>
            s.start_sec != null && s.end_sec != null
              ? clamped >= s.start_sec && clamped < s.end_sec
              : bar >= s.start_bar && bar < s.end_bar,
          );
          return {
            ...cur,
            current_position_sec: clamped,
            current_bar: bar,
            active_section_id: matchedSection?.id ?? cur.active_section_id,
          };
        }
        case 'ToggleLoop':
          return { ...cur, loop_enabled: !cur.loop_enabled };
        case 'SetLoop':
          return { ...cur, loop_enabled: command.payload };
        case 'ToggleContinueTrack':
          return { ...cur, continue_until_stopped: !cur.continue_until_stopped };
        case 'SetContinueTrack':
          return { ...cur, continue_until_stopped: command.payload };
        case 'SetQuantizeMode':
          return { ...cur, quantize_mode: command.payload };
        case 'QueueSectionById': {
          if (cur.active_slot_kind === 'PercussionGroove') {
            return this.applyPreviewLoopSectionSelect(cur, (s) => s.id === command.payload);
          }
          return cur.is_playing
            ? { ...cur, armed_section_id: command.payload }
            : { ...cur, active_section_id: command.payload };
        }
        case 'QueueSectionBySlot': {
          if (cur.active_slot_kind === 'PercussionGroove') {
            return this.applyPreviewLoopSectionSelect(cur, (_s, idx) => idx === command.payload);
          }
          const sec = cur.sections[command.payload];
          if (!sec) return cur;
          return cur.is_playing
            ? { ...cur, armed_section_id: sec.id }
            : { ...cur, active_section_id: sec.id };
        }
        case 'SelectLoopSectionById':
          return this.applyPreviewLoopSectionSelect(cur, (s) => s.id === command.payload);
        case 'SelectLoopSectionBySlot':
          return this.applyPreviewLoopSectionSelect(cur, (_s, idx) => idx === command.payload);
        case 'SelectLoopSectionByName': {
          const needle = command.payload.trim().toLowerCase();
          return this.applyPreviewLoopSectionSelect(cur, (s) =>
            s.name.toLowerCase().includes(needle),
          );
        }
        case 'NextLoopSection':
        case 'PrevLoopSection': {
          const delta = command.type === 'NextLoopSection' ? 1 : -1;
          const baseId = cur.armed_loop_section_id ?? cur.active_loop_section_id;
          const curIdx = Math.max(
            0,
            cur.loop_sections.findIndex((s) => s.id === baseId),
          );
          const nextIdx = Math.max(
            0,
            Math.min(cur.loop_sections.length - 1, curIdx + delta),
          );
          return this.applyPreviewLoopSectionSelect(cur, (_s, idx) => idx === nextIdx);
        }
        case 'SetLoopSwitchTiming': {
          const timing = command.payload;
          if (timing === 'Instant' && cur.armed_loop_section_id) {
            const target = cur.loop_sections.find((s) => s.id === cur.armed_loop_section_id);
            return {
              ...cur,
              loop_switch_timing: timing,
              active_loop_section_id: cur.armed_loop_section_id,
              armed_loop_section_id: null,
              percussion_intensity: target?.intensity ?? cur.percussion_intensity,
            };
          }
          return { ...cur, loop_switch_timing: timing };
        }
        case 'SetLoopTransitionAccent':
          return { ...cur, loop_transition_accent: command.payload };
        case 'SetLoopSections': {
          const nextSections =
            command.payload.length > 0 ? command.payload.slice(0, 9) : defaultLoopSections();
          const activeStillExists = nextSections.some((s) => s.id === cur.active_loop_section_id);
          const nextActive = activeStillExists
            ? cur.active_loop_section_id
            : (nextSections[0]?.id ?? null);
          return {
            ...cur,
            loop_sections: nextSections,
            active_loop_section_id: nextActive,
            armed_loop_section_id: nextSections.some((s) => s.id === cur.armed_loop_section_id)
              ? cur.armed_loop_section_id
              : null,
          };
        }
        case 'AdjustKeyShift':
          return {
            ...cur,
            key_shift_semitones: Math.max(-12, Math.min(12, cur.key_shift_semitones + command.payload)),
          };
        case 'SetBpm': {
          const bpm = Math.max(30, Math.min(260, command.payload));
          return {
            ...cur,
            current_bpm: bpm,
            percussion_audition_bpm: Math.max(40, Math.min(240, bpm)),
          };
        }
        case 'AdjustBpm': {
          const bpm = Math.max(30, Math.min(260, cur.current_bpm + command.payload));
          return {
            ...cur,
            current_bpm: bpm,
            percussion_audition_bpm: Math.max(40, Math.min(240, bpm)),
          };
        }
        case 'SetSongTiming': {
          const nextMode = command.payload.click_mode ?? cur.click_mode;
          const activeOverride =
            cur.active_setlist_slot !== null
              ? cur.setlist_items[cur.active_setlist_slot]?.click_mode ?? null
              : null;
          const effectiveMode = activeOverride ?? nextMode;
          const nextSections =
            command.payload.sections && command.payload.sections.length > 0
              ? command.payload.sections
                  .filter((s) => {
                    const hasTimes = s.start_sec != null && s.end_sec != null;
                    const validBounds = hasTimes
                      ? Number.isFinite(s.start_sec) &&
                        Number.isFinite(s.end_sec) &&
                        (s.start_sec ?? 0) >= 0 &&
                        (s.end_sec ?? 0) > (s.start_sec ?? 0) + 0.01
                      : s.start_bar >= 1 && s.end_bar > s.start_bar;
                    return validBounds && s.name.trim().length > 0;
                  })
                  .map((s) => ({
                    id: s.id,
                    name: s.name,
                    start_bar: s.start_bar,
                    end_bar: s.end_bar,
                    start_sec: s.start_sec ?? null,
                    end_sec: s.end_sec ?? null,
                    color: s.color ?? null,
                  }))
              : cur.sections;
          const introSec = nextSections.find((s) => s.name.toLowerCase().includes('intro'));
          const introEndBar = introSec
            ? introSec.end_bar
            : nextSections.length > 1 && nextSections[0].start_bar === 1
              ? nextSections[0].end_bar
              : 5;
          const activeSec =
            nextSections.find((s) =>
              s.start_sec != null && s.end_sec != null
                ? cur.current_position_sec >= s.start_sec && cur.current_position_sec < s.end_sec
                : cur.current_bar >= s.start_bar && cur.current_bar < s.end_bar,
            )?.id ??
            nextSections[0]?.id ??
            cur.active_section_id;
          const armedStillValid = cur.armed_section_id
            ? nextSections.some((s) => s.id === cur.armed_section_id)
            : false;
          return {
            ...cur,
            base_bpm: command.payload.bpm,
            current_bpm: command.payload.bpm,
            percussion_audition_bpm: Math.max(40, Math.min(240, command.payload.bpm)),
            beats_per_bar: Math.max(1, Math.min(12, Math.round(command.payload.beats_per_bar))),
            sections: nextSections,
            active_section_id: activeSec,
            armed_section_id: armedStillValid ? cur.armed_section_id : null,
            click_intro_end_bar: introEndBar,
            click_mode: effectiveMode,
            click_muted:
              effectiveMode === 'Off'
                ? true
                : effectiveMode === 'AlwaysOn'
                  ? false
                  : cur.current_bar >= introEndBar,
          };
        }
        case 'SetRoutingMode':
          return { ...cur, routing_mode: command.payload };
        case 'SetStudioStereoMonitor':
          return { ...cur, studio_stereo_monitor: command.payload };
        case 'SelectOutputDevice': {
          const matched = this.audioDevices().find((d) => d.name === command.payload);
          if (this.newlyDetectedOutput()?.name === command.payload) {
            this.newlyDetectedOutput.set(null);
          }
          return {
            ...cur,
            device_name: command.payload,
            device_channels: matched?.max_channels ?? cur.device_channels,
            device_sample_rate: matched?.default_sample_rate ?? cur.device_sample_rate,
          };
        }
        case 'SetMasterGain':
          return { ...cur, master_gain: command.payload };
        case 'SetBackingGain':
          return { ...cur, backing_gain: command.payload };
        case 'SetClickGain':
          return { ...cur, click_gain: command.payload };
        case 'SetClickMuted':
          return { ...cur, click_muted: command.payload };
        case 'ToggleClickMuted':
          return { ...cur, click_muted: !cur.click_muted };
        case 'SetClickMode': {
          const mode = command.payload;
          const clickMuted =
            mode === 'Off'
              ? true
              : mode === 'AlwaysOn'
                ? false
                : cur.current_bar >= cur.click_intro_end_bar;
          return {
            ...cur,
            click_mode: mode,
            click_muted: clickMuted,
            setlist_items: cur.setlist_items.map((item, idx) =>
              idx === cur.active_setlist_slot
                ? { ...item, click_mode: mode, effective_click_mode: mode }
                : item,
            ),
          };
        }
        case 'SetStemGain':
        case 'SetStemMuted': {
          const stems = cur.stems.map((s) => {
            if (s.name !== command.payload.name) return s;
            return command.type === 'SetStemGain'
              ? { ...s, gain: command.payload.gain }
              : { ...s, muted: command.payload.muted };
          });
          const stemMix = stems.map((s) => ({ name: s.name, gain: s.gain, muted: s.muted }));
          return {
            ...cur,
            stems,
            setlist_items:
              cur.active_setlist_slot !== null
                ? cur.setlist_items.map((item, idx) =>
                    idx === cur.active_setlist_slot ? { ...item, stem_mix: stemMix } : item,
                  )
                : cur.setlist_items,
          };
        }
        case 'SetPadEnabled':
          return { ...cur, pad_enabled: command.payload };
        case 'SetPadMuted':
          return { ...cur, pad_muted: command.payload };
        case 'TogglePad':
          return {
            ...cur,
            pad_enabled: !cur.pad_enabled,
            pad_muted: !cur.pad_enabled ? false : cur.pad_muted,
          };
        case 'SetPadGain':
          return { ...cur, pad_gain: Math.max(0, Math.min(1.5, command.payload)) };
        case 'SetPadKey': {
          const k = command.payload;
          return {
            ...cur,
            pad_key: k,
            pad_is_minor: k.toLowerCase().endsWith('m') && !k.toLowerCase().endsWith('maj'),
            pad_follow_song_key: false,
          };
        }
        case 'AdjustPadKey': {
          const next = transposeKeyName(cur.pad_key, command.payload);
          return {
            ...cur,
            pad_key: next,
            pad_is_minor: next.toLowerCase().endsWith('m') && !next.toLowerCase().endsWith('maj'),
            pad_follow_song_key: false,
          };
        }
        case 'SetPadFollowSongKey': {
          const nextKey = command.payload ? cur.current_key : cur.pad_key;
          return {
            ...cur,
            pad_follow_song_key: command.payload,
            pad_key: nextKey,
            pad_is_minor:
              nextKey.toLowerCase().endsWith('m') && !nextKey.toLowerCase().endsWith('maj'),
          };
        }
        case 'SetPadCrossfadeSec':
          return { ...cur, pad_crossfade_sec: Math.max(0.5, Math.min(12, command.payload)) };
        case 'SetPadPatch': {
          const layers = [...DEFAULT_PAD_LAYERS.map((l) => ({ ...l, enabled: false }))];
          command.payload.layers.slice(0, 4).forEach((l, i) => {
            layers[i] = { ...l };
          });
          return {
            ...cur,
            pad_preset_id: command.payload.preset_id ?? null,
            pad_preset_name: command.payload.preset_name || 'Custom Pad',
            pad_layers: layers,
            pad_brightness: Math.max(0, Math.min(1, command.payload.brightness)),
            pad_shimmer: Math.max(0, Math.min(1, command.payload.shimmer)),
            pad_pan: Math.max(-1, Math.min(1, command.payload.pan)),
            pad_crossfade_sec:
              command.payload.crossfade_sec !== undefined && command.payload.crossfade_sec !== null
                ? Math.max(0.5, Math.min(12, command.payload.crossfade_sec))
                : cur.pad_crossfade_sec,
          };
        }
        case 'SetPadLayer': {
          const nextLayers = cur.pad_layers.map((l, i) =>
            i === command.payload.index
              ? (command.payload.layer ?? {
                  enabled: false,
                  archetype: 'WarmAnalog' as const,
                  register: 'Mid' as const,
                  tonality: 'Auto' as const,
                  gain: 0.75,
                })
              : l,
          );
          return {
            ...cur,
            pad_preset_id: null,
            pad_preset_name: 'Custom Mix',
            pad_layers: nextLayers,
          };
        }
        case 'SetPadLayerGain':
          return {
            ...cur,
            pad_layers: cur.pad_layers.map((l, i) =>
              i === command.payload.index
                ? { ...l, gain: Math.max(0, Math.min(1, command.payload.gain)) }
                : l,
            ),
          };
        case 'SetPadBrightness':
          return { ...cur, pad_brightness: Math.max(0, Math.min(1, command.payload)) };
        case 'SetPadShimmer':
          return { ...cur, pad_shimmer: Math.max(0, Math.min(1, command.payload)) };
        case 'SetPadPan':
          return { ...cur, pad_pan: Math.max(-1, Math.min(1, command.payload)) };
        case 'LockCurrentPadToSlot': {
          const lock: PadLockConfig = {
            enabled: cur.pad_enabled && !cur.pad_muted,
            gain: cur.pad_gain,
            preset_id: cur.pad_preset_id,
            preset_name: cur.pad_preset_name,
            layers: cur.pad_layers.map((l) => ({ ...l })),
            brightness: cur.pad_brightness,
            shimmer: cur.pad_shimmer,
            pan: cur.pad_pan,
          };
          return {
            ...cur,
            setlist_items: cur.setlist_items.map((it, idx) =>
              idx === command.payload
                ? { ...it, ambient_pad_enabled: lock.enabled, pad_lock: lock }
                : it,
            ),
          };
        }
        case 'ClearSlotPadLock':
          return {
            ...cur,
            setlist_items: cur.setlist_items.map((it, idx) =>
              idx === command.payload ? { ...it, pad_lock: null } : it,
            ),
          };
        case 'SetSetlistName':
          return { ...cur, setlist_name: command.payload };
        case 'AddSetlistSong': {
          const libMatch = this.libraryEntries().find((e) => e.dir === command.payload.dir);
          const title =
            libMatch?.title ?? (command.payload.dir.split(/[/\\]/).filter(Boolean).pop() ?? 'Song');
          const origKey = libMatch?.original_key ?? 'G';
          const baseBpm = libMatch?.bpm ?? 72;
          const newItem = {
            slot: cur.setlist_items.length,
            song_id: libMatch?.song_id ?? title.toLowerCase().replace(/[^a-z0-9]+/g, '-'),
            song_dir: command.payload.dir,
            title,
            original_key: origKey,
            effective_key: origKey,
            base_bpm: baseBpm,
            effective_bpm: baseBpm,
            key_shift_semitones: 0,
            bpm_override: null,
            transition_mode: 'AutoPause' as const,
            crossfade_sec: 2.0,
            ambient_pad_enabled: true,
            pad_key_override: null,
            click_mode: null,
            effective_click_mode: 'AlwaysOn' as const,
            preload_state: { status: 'Ready' as const },
          };
          const nextItems = [...cur.setlist_items];
          const insertAt = command.payload.insert_at;
          if (insertAt !== null && insertAt !== undefined && insertAt >= 0 && insertAt <= nextItems.length) {
            nextItems.splice(insertAt, 0, newItem);
          } else {
            nextItems.push(newItem);
          }
          const indexedItems = nextItems.map((it, idx) => ({ ...it, slot: idx }));
          if (cur.active_setlist_slot === null && indexedItems.length === 1) {
            return this.applyPreviewSlotTransition(
              { ...cur, setlist_items: indexedItems },
              0,
              indexedItems[0],
            );
          }
          return {
            ...cur,
            setlist_items: indexedItems,
            active_setlist_slot: cur.active_setlist_slot ?? 0,
          };
        }
        case 'SelectSetlistSlot': {
          const nextSlot =
            command.payload < cur.setlist_items.length ? command.payload : cur.active_setlist_slot;
          const slotItem = nextSlot !== null ? cur.setlist_items[nextSlot] : undefined;
          return this.applyPreviewSlotTransition(cur, nextSlot, slotItem);
        }
        case 'NextSong': {
          if (cur.setlist_items.length === 0) return cur;
          const next =
            cur.active_setlist_slot === null
              ? 0
              : Math.min(cur.active_setlist_slot + 1, cur.setlist_items.length - 1);
          return this.applyPreviewSlotTransition(cur, next, cur.setlist_items[next]);
        }
        case 'PrevSong': {
          if (cur.setlist_items.length === 0) return cur;
          const prev = Math.max((cur.active_setlist_slot ?? 0) - 1, 0);
          return this.applyPreviewSlotTransition(cur, prev, cur.setlist_items[prev]);
        }
        case 'RemoveSetlistSlot': {
          const filtered = cur.setlist_items
            .filter((_, i) => i !== command.payload)
            .map((item, i) => ({ ...item, slot: i }));
          return {
            ...cur,
            setlist_items: filtered,
            active_setlist_slot:
              filtered.length === 0
                ? null
                : Math.min(cur.active_setlist_slot ?? 0, filtered.length - 1),
          };
        }
        case 'MoveSetlistSlot': {
          const { from, to } = command.payload;
          if (
            from < 0 ||
            to < 0 ||
            from >= cur.setlist_items.length ||
            to >= cur.setlist_items.length ||
            from === to
          ) {
            return cur;
          }
          const copy = [...cur.setlist_items];
          const [moved] = copy.splice(from, 1);
          copy.splice(to, 0, moved);
          let nextActive = cur.active_setlist_slot;
          if (nextActive === from) {
            nextActive = to;
          } else if (nextActive !== null) {
            if (from < nextActive && to >= nextActive) nextActive -= 1;
            else if (from > nextActive && to <= nextActive) nextActive += 1;
          }
          return {
            ...cur,
            setlist_items: copy.map((item, i) => ({ ...item, slot: i })),
            active_setlist_slot: nextActive,
          };
        }
        case 'UpdateSetlistSlotConfig': {
          const p = command.payload;
          const nextItems = cur.setlist_items.map((item, i) => {
            if (i !== p.slot) return item;
            const nextTitle =
              p.title !== undefined && p.title !== null && p.title.trim()
                ? p.title.trim()
                : item.title;
            const origKeyInput =
              p.original_key !== undefined && p.original_key !== null && p.original_key.trim()
                ? p.original_key.trim()
                : null;
            const nextOrigKey = origKeyInput ?? item.original_key;
            const nextShift =
              p.key_shift_semitones !== undefined && p.key_shift_semitones !== null
                ? Math.max(-12, Math.min(12, p.key_shift_semitones))
                : origKeyInput
                  ? 0
                  : item.key_shift_semitones;
            const nextBpmOverride =
              p.bpm_override !== undefined ? p.bpm_override : item.bpm_override;
            const nextClickMode = p.click_mode !== undefined ? p.click_mode : item.click_mode;
            const nextSectionId =
              p.section_id !== undefined ? p.section_id : (item.section_id ?? null);
            const nextTimeSig =
              p.time_signature !== undefined && p.time_signature !== null
                ? ([
                    Math.max(1, Math.min(16, p.time_signature[0])),
                    Math.max(1, Math.min(16, p.time_signature[1])),
                  ] as [number, number])
                : (item.time_signature ?? null);
            const nextPercLock =
              p.percussion_lock !== undefined ? p.percussion_lock : (item.percussion_lock ?? null);
            const nextAmbientPad =
              typeof p.ambient_pad_enabled === 'boolean'
                ? p.ambient_pad_enabled
                : p.pad_lock !== undefined && p.pad_lock
                  ? p.pad_lock.enabled
                  : item.ambient_pad_enabled;
            const nextPadLock =
              p.pad_lock !== undefined
                ? p.pad_lock
                  ? {
                      ...p.pad_lock,
                      enabled:
                        typeof p.ambient_pad_enabled === 'boolean'
                          ? p.ambient_pad_enabled
                          : p.pad_lock.enabled,
                    }
                  : null
                : typeof p.ambient_pad_enabled === 'boolean' && item.pad_lock
                  ? { ...item.pad_lock, enabled: p.ambient_pad_enabled }
                  : item.pad_lock;
            return {
              ...item,
              title: nextTitle,
              original_key: nextOrigKey,
              key_shift_semitones: nextShift,
              effective_key: transposeKeyName(nextOrigKey, nextShift),
              bpm_override: nextBpmOverride,
              effective_bpm: nextBpmOverride ?? item.base_bpm,
              transition_mode: p.transition_mode ?? item.transition_mode,
              crossfade_sec: p.crossfade_sec ?? item.crossfade_sec,
              ambient_pad_enabled: nextAmbientPad,
              pad_key_override:
                p.pad_key_override !== undefined ? p.pad_key_override : item.pad_key_override,
              pad_lock: nextPadLock,
              click_mode: nextClickMode,
              effective_click_mode: nextClickMode ?? 'AlwaysOn',
              section_id: nextSectionId,
              time_signature: nextTimeSig,
              percussion_lock: nextPercLock,
            };
          });
          const activeUpdated =
            cur.active_setlist_slot === p.slot ? nextItems[p.slot] : undefined;
          const nextClickMode = activeUpdated?.effective_click_mode ?? cur.click_mode;
          const nextBpm = activeUpdated?.effective_bpm ?? cur.current_bpm;
          const activePerc = activeUpdated?.percussion_lock;
          const nextKey = activeUpdated?.effective_key ?? cur.current_key;
          const nextPadKey =
            activeUpdated && cur.pad_follow_song_key && !activeUpdated.pad_key_override
              ? nextKey
              : cur.pad_key;
          const nextPadIsMinor =
            nextPadKey.toLowerCase().endsWith('m') && !nextPadKey.toLowerCase().endsWith('maj');
          const nextLoopSections =
            activeUpdated !== undefined && activePerc?.loop_sections && activePerc.loop_sections.length > 0
              ? activePerc.loop_sections.map((s) => ({
                  ...s,
                  muted_instruments: [...(s.muted_instruments ?? [])],
                }))
              : cur.loop_sections;
          const nextActiveLoopSectionId =
            activeUpdated !== undefined && activePerc
              ? activePerc.active_loop_section_id &&
                nextLoopSections.some((s) => s.id === activePerc.active_loop_section_id)
                ? activePerc.active_loop_section_id
                : (nextLoopSections[0]?.id ?? cur.active_loop_section_id)
              : cur.active_loop_section_id;
          return {
            ...cur,
            setlist_items: nextItems,
            ...(activeUpdated
              ? {
                  song_title: activeUpdated.title,
                  original_key: activeUpdated.original_key,
                  current_key: nextKey,
                  pad_key: nextPadKey,
                  pad_is_minor: nextPadIsMinor,
                  beats_per_bar: activeUpdated.time_signature?.[0] ?? cur.beats_per_bar,
                  ...(typeof p.ambient_pad_enabled === 'boolean'
                    ? {
                        pad_enabled: activeUpdated.ambient_pad_enabled,
                        pad_muted: activeUpdated.ambient_pad_enabled ? false : cur.pad_muted,
                      }
                    : {}),
                }
              : {}),
            current_bpm: nextBpm,
            percussion_audition_bpm: Math.max(40, Math.min(240, nextBpm)),
            click_mode: nextClickMode,
            click_muted:
              activeUpdated !== undefined ? nextClickMode === 'Off' : cur.click_muted,
            ...(activeUpdated !== undefined && activePerc
              ? {
                  percussion_mode: activePerc.mode,
                  percussion_style: activePerc.style,
                  percussion_intensity: activePerc.intensity,
                  percussion_room_mix: activePerc.room_mix ?? cur.percussion_room_mix,
                  percussion_kit_name: activePerc.kit_name ?? null,
                  percussion_kit_dir: activePerc.kit_dir ?? null,
                  percussion_custom_pattern: activePerc.custom_pattern ?? null,
                  percussion_channels:
                    activePerc.channels?.length > 0
                      ? activePerc.channels.map((c) => ({ ...c }))
                      : cur.percussion_channels,
                  loop_sections: nextLoopSections,
                  active_loop_section_id: nextActiveLoopSectionId,
                  armed_loop_section_id: null,
                  loop_switch_timing: activePerc.loop_switch_timing ?? cur.loop_switch_timing,
                  loop_transition_accent:
                    activePerc.loop_transition_accent ?? cur.loop_transition_accent,
                }
              : {}),
          };
        }
        case 'BatchUpdateSetlistSlots': {
          const p = command.payload;
          const slotSet = new Set(p.slots);
          const nextItems = cur.setlist_items.map((item, i) => {
            if (!slotSet.has(i)) return item;
            let nextShift = item.key_shift_semitones;
            if (p.target_key) {
              const computed = computeKeySemitoneShift(item.original_key, p.target_key);
              if (computed !== null) nextShift = computed;
            } else if (p.key_shift_semitones !== undefined) {
              nextShift = Math.max(-12, Math.min(12, p.key_shift_semitones));
            }
            const nextBpmOverride = p.bpm_override !== undefined ? p.bpm_override : item.bpm_override;
            const nextClickMode = p.click_mode !== undefined ? p.click_mode : item.click_mode;
            let nextPercLock: PercussionLockConfig | null | undefined = item.percussion_lock ?? null;
            if (p.percussion_drum_session) {
              const built = buildPercussionLockFromSession(
                p.percussion_drum_session,
                nextPercLock?.active_loop_section_id ?? null,
                {
                  gain: nextPercLock?.gain ?? cur.percussion_gain,
                  iem_send: nextPercLock?.iem_send ?? cur.percussion_iem_send,
                  follow_sections: nextPercLock?.follow_sections ?? cur.percussion_follow_sections,
                },
              );
              nextPercLock = {
                ...built,
                mode:
                  p.percussion_mode ??
                  (nextPercLock && nextPercLock.mode !== 'Off'
                    ? nextPercLock.mode
                    : 'PercussionOnly'),
                intensity: p.percussion_intensity ?? built.intensity,
              };
            } else if (
              p.percussion_mode !== undefined ||
              p.percussion_style !== undefined ||
              p.percussion_intensity !== undefined ||
              p.percussion_custom_pattern !== undefined
            ) {
              const base: PercussionLockConfig = nextPercLock ?? {
                mode: cur.percussion_mode,
                style: cur.percussion_style,
                intensity: cur.percussion_intensity,
                gain: cur.percussion_gain,
                iem_send: cur.percussion_iem_send,
                follow_sections: cur.percussion_follow_sections,
                channels: cur.percussion_channels.map((c) => ({ ...c })),
              };
              const nextCustom =
                p.percussion_custom_pattern !== undefined
                  ? p.percussion_custom_pattern
                    ? {
                        ...p.percussion_custom_pattern,
                        hits: p.percussion_custom_pattern.hits.map((h) => ({ ...h })),
                      }
                    : null
                  : base.custom_pattern ?? null;
              let nextMode = p.percussion_mode ?? base.mode;
              if (
                p.percussion_custom_pattern !== undefined &&
                p.percussion_custom_pattern !== null &&
                p.percussion_mode === undefined &&
                nextMode === 'Off'
              ) {
                nextMode = 'PercussionOnly';
              }
              const clearSession =
                p.percussion_style !== undefined || p.percussion_custom_pattern !== undefined;
              const nextLoopSections = clearSession
                ? (base.loop_sections ?? []).map((sec) => ({ ...sec, custom_pattern: null }))
                : base.loop_sections;
              nextPercLock = {
                ...base,
                mode: nextMode,
                style: p.percussion_style ?? base.style,
                intensity: p.percussion_intensity ?? base.intensity,
                custom_pattern: nextCustom,
                ...(nextLoopSections ? { loop_sections: nextLoopSections } : {}),
                ...(clearSession ? { loop_session_id: null, loop_session_name: null } : {}),
              };
            }
            const nextBatchPad =
              typeof p.ambient_pad_enabled === 'boolean'
                ? p.ambient_pad_enabled
                : p.pad_lock !== undefined && p.pad_lock
                  ? p.pad_lock.enabled
                  : item.ambient_pad_enabled;
            const nextBatchLock =
              p.pad_lock !== undefined
                ? p.pad_lock
                  ? {
                      ...p.pad_lock,
                      enabled:
                        typeof p.ambient_pad_enabled === 'boolean'
                          ? p.ambient_pad_enabled
                          : p.pad_lock.enabled,
                    }
                  : null
                : typeof p.ambient_pad_enabled === 'boolean' && item.pad_lock
                  ? { ...item.pad_lock, enabled: p.ambient_pad_enabled }
                  : item.pad_lock;
            return {
              ...item,
              key_shift_semitones: nextShift,
              effective_key: transposeKeyName(item.original_key, nextShift),
              bpm_override: nextBpmOverride,
              effective_bpm: nextBpmOverride ?? item.base_bpm,
              click_mode: nextClickMode,
              effective_click_mode: nextClickMode ?? 'AlwaysOn',
              transition_mode: p.transition_mode ?? item.transition_mode,
              crossfade_sec: p.crossfade_sec ?? item.crossfade_sec,
              ambient_pad_enabled: nextBatchPad,
              pad_lock: nextBatchLock,
              section_id: p.section_id !== undefined ? p.section_id : (item.section_id ?? null),
              percussion_lock: nextPercLock,
            };
          });
          const activeItem =
            cur.active_setlist_slot !== null ? nextItems[cur.active_setlist_slot] : undefined;
          return {
            ...cur,
            setlist_items: nextItems,
            ...(activeItem && cur.active_setlist_slot !== null && slotSet.has(cur.active_setlist_slot)
              ? {
                  current_key: activeItem.effective_key,
                  current_bpm: activeItem.effective_bpm,
                  percussion_audition_bpm: Math.max(40, Math.min(240, activeItem.effective_bpm)),
                  click_mode: activeItem.effective_click_mode,
                  click_muted: activeItem.effective_click_mode === 'Off',
                  pad_enabled: activeItem.ambient_pad_enabled,
                  ...(activeItem.percussion_lock
                    ? {
                        percussion_mode: activeItem.percussion_lock.mode,
                        percussion_style: activeItem.percussion_lock.style,
                        percussion_intensity: activeItem.percussion_lock.intensity,
                        percussion_room_mix:
                          activeItem.percussion_lock.room_mix ?? cur.percussion_room_mix,
                        percussion_kit_name: activeItem.percussion_lock.kit_name ?? null,
                        percussion_kit_dir: activeItem.percussion_lock.kit_dir ?? null,
                        percussion_custom_pattern:
                          activeItem.percussion_lock.custom_pattern ?? null,
                        percussion_channels:
                          activeItem.percussion_lock.channels?.length > 0
                            ? activeItem.percussion_lock.channels.map((c) => ({ ...c }))
                            : cur.percussion_channels,
                        loop_sections:
                          activeItem.percussion_lock.loop_sections?.length
                            ? activeItem.percussion_lock.loop_sections
                            : cur.loop_sections,
                        active_loop_section_id:
                          activeItem.percussion_lock.active_loop_section_id ??
                          cur.active_loop_section_id,
                        loop_switch_timing:
                          activeItem.percussion_lock.loop_switch_timing ?? cur.loop_switch_timing,
                        loop_transition_accent:
                          activeItem.percussion_lock.loop_transition_accent ??
                          cur.loop_transition_accent,
                      }
                    : {}),
                }
              : {}),
          };
        }
        case 'UpsertSetlistSection': {
          const sec: SetlistSection = { ...command.payload };
          const idx = cur.setlist_sections.findIndex((s) => s.id === sec.id);
          const nextSections =
            idx >= 0
              ? cur.setlist_sections.map((s, i) => (i === idx ? sec : s))
              : [...cur.setlist_sections, sec];
          return { ...cur, setlist_sections: nextSections };
        }
        case 'RemoveSetlistSection': {
          const secId = command.payload;
          return {
            ...cur,
            setlist_sections: cur.setlist_sections.filter((s) => s.id !== secId),
            setlist_items: cur.setlist_items.map((it) =>
              it.section_id === secId ? { ...it, section_id: null } : it,
            ),
          };
        }
        case 'MoveSetlistSection': {
          const from = cur.setlist_sections.findIndex((s) => s.id === command.payload.id);
          if (from < 0) return cur;
          const to = Math.max(0, Math.min(cur.setlist_sections.length - 1, command.payload.to_index));
          if (from === to) return cur;
          const copy = [...cur.setlist_sections];
          const [moved] = copy.splice(from, 1);
          copy.splice(to, 0, moved);
          return { ...cur, setlist_sections: copy };
        }
        case 'ToggleSetlistSectionCollapsed':
          return {
            ...cur,
            setlist_sections: cur.setlist_sections.map((s) =>
              s.id === command.payload.id ? { ...s, collapsed: command.payload.collapsed } : s,
            ),
          };
        case 'AddStandaloneSetlistSlot': {
          const p = command.payload;
          const cleanTitle =
            p.title.trim() || (p.slot_kind === 'PadOnly' ? 'Pad Underscore' : 'Drum Loop Session');
          let percLock: PercussionLockConfig | null = null;
          if (p.slot_kind === 'PercussionGroove') {
            if (p.percussion_lock) {
              const sections =
                p.percussion_lock.loop_sections && p.percussion_lock.loop_sections.length > 0
                  ? p.percussion_lock.loop_sections.map((s) => ({
                      ...s,
                      muted_instruments: [...(s.muted_instruments ?? [])],
                      custom_pattern: s.custom_pattern
                        ? {
                            ...s.custom_pattern,
                            hits: s.custom_pattern.hits.map((h) => ({ ...h })),
                          }
                        : null,
                    }))
                  : defaultLoopSections();
              const startId =
                p.starting_loop_section_id &&
                sections.some((s) => s.id === p.starting_loop_section_id)
                  ? p.starting_loop_section_id
                  : p.percussion_lock.active_loop_section_id &&
                      sections.some((s) => s.id === p.percussion_lock!.active_loop_section_id)
                    ? p.percussion_lock.active_loop_section_id
                    : (sections[0]?.id ?? null);
              const startIntensity: GrooveIntensity =
                sections.find((s) => s.id === startId)?.intensity ??
                p.percussion_lock.intensity ??
                'Medium';
              percLock = {
                ...p.percussion_lock,
                mode:
                  p.percussion_lock.mode === 'Off' ? 'PercussionOnly' : p.percussion_lock.mode,
                intensity: startIntensity,
                channels:
                  p.percussion_lock.channels && p.percussion_lock.channels.length > 0
                    ? p.percussion_lock.channels.map((c) => ({ ...c }))
                    : defaultPercussionChannels(),
                loop_sections: sections,
                active_loop_section_id: startId,
              };
            } else {
              const defaultStyle: PercussionStyle =
                p.percussion_style ??
                (p.time_signature[0] === 6 || p.time_signature[0] === 12
                  ? 'Worship68'
                  : 'Worship44');
              const sections = defaultLoopSections();
              const startId =
                p.starting_loop_section_id &&
                sections.some((s) => s.id === p.starting_loop_section_id)
                  ? p.starting_loop_section_id
                  : defaultStyle === 'Worship44' ||
                      defaultStyle === 'Worship68' ||
                      defaultStyle === 'AcousticCajon'
                    ? 'quiet'
                    : 'groove';
              const startIntensity: GrooveIntensity =
                sections.find((s) => s.id === startId)?.intensity ?? 'Medium';
              percLock = {
                mode: 'PercussionOnly',
                style: defaultStyle,
                intensity: startIntensity,
                gain: cur.percussion_gain,
                iem_send: cur.percussion_iem_send,
                follow_sections: true,
                channels: defaultPercussionChannels(),
                loop_sections: sections,
                active_loop_section_id: startId,
                loop_switch_timing: 'Instant',
                loop_transition_accent: true,
              };
            }
          }
          const newItem = {
            slot: cur.setlist_items.length,
            song_id: `slot-${Date.now()}`,
            song_dir: null,
            title: cleanTitle,
            original_key: p.key || 'C',
            effective_key: p.key || 'C',
            base_bpm: p.bpm || 80,
            effective_bpm: p.bpm || 80,
            key_shift_semitones: 0,
            bpm_override: null,
            transition_mode: 'Manual' as const,
            crossfade_sec: 2.0,
            ambient_pad_enabled: p.ambient_pad_enabled ?? p.slot_kind === 'PadOnly',
            pad_key_override: null,
            pad_lock: null,
            click_mode: p.slot_kind === 'PadOnly' ? ('Off' as const) : null,
            effective_click_mode:
              p.slot_kind === 'PadOnly' ? ('Off' as const) : ('AlwaysOn' as const),
            section_id: p.section_id ?? null,
            slot_kind: p.slot_kind,
            time_signature: p.time_signature,
            percussion_lock: percLock,
            preload_state: { status: 'Ready' as const },
          };
          const nextItems = [...cur.setlist_items];
          const insertAt = p.insert_at;
          if (insertAt !== null && insertAt !== undefined && insertAt >= 0 && insertAt <= nextItems.length) {
            nextItems.splice(insertAt, 0, newItem);
          } else {
            nextItems.push(newItem);
          }
          const indexedItems = nextItems.map((it, idx) => ({ ...it, slot: idx }));
          if (cur.active_setlist_slot === null && indexedItems.length === 1) {
            return this.applyPreviewSlotTransition(
              { ...cur, setlist_items: indexedItems },
              0,
              indexedItems[0],
            );
          }
          return {
            ...cur,
            setlist_items: indexedItems,
            active_setlist_slot: cur.active_setlist_slot ?? 0,
          };
        }
        case 'SetPercussionMode':
          return { ...cur, percussion_mode: command.payload };
        case 'SetPercussionStyle': {
          const clearedLoopSections = cur.loop_sections.map((sec) => ({
            ...sec,
            custom_pattern: null,
          }));
          const activeSlot = cur.active_setlist_slot;
          const nextItems =
            activeSlot !== null
              ? cur.setlist_items.map((it, idx) =>
                  idx === activeSlot && it.percussion_lock
                    ? {
                        ...it,
                        percussion_lock: {
                          ...it.percussion_lock,
                          style: command.payload,
                          custom_pattern: null,
                          loop_sections: clearedLoopSections,
            active_loop_session_id: null,
            active_loop_session_name: null,
                          loop_session_id: null,
                          loop_session_name: null,
                        },
                      }
                    : it,
                )
              : cur.setlist_items;
          return {
            ...cur,
            setlist_items: nextItems,
            percussion_style: command.payload,
            percussion_custom_pattern: null,
            loop_sections: clearedLoopSections,
            active_loop_session_id: null,
            active_loop_session_name: null,
          };
        }
        case 'SetPercussionIntensity': {
          const lvl = command.payload;
          let nextLoopSecId = cur.active_loop_section_id;
          if (cur.active_slot_kind === 'PercussionGroove') {
            const matched =
              lvl === 'High'
                ? [...cur.loop_sections].reverse().find((s) => s.intensity === 'High')
                : cur.loop_sections.find((s) => s.intensity === lvl);
            if (matched) nextLoopSecId = matched.id;
          }
          return {
            ...cur,
            percussion_intensity: lvl,
            active_loop_section_id: nextLoopSecId,
          };
        }
        case 'SetPercussionFollowSections':
          return { ...cur, percussion_follow_sections: command.payload };
        case 'SetPercussionGain':
          return { ...cur, percussion_gain: Math.max(0, Math.min(1.5, command.payload)) };
        case 'SetPercussionIemSend':
          return { ...cur, percussion_iem_send: Math.max(0, Math.min(1, command.payload)) };
        case 'SetPercussionRoom':
          return { ...cur, percussion_room_mix: Math.max(0, Math.min(1, command.payload)) };
        case 'SetCustomPercussionPattern':
          return { ...cur, percussion_custom_pattern: command.payload };
        case 'LoadPercussionKitDir': {
          const kitDir = command.payload;
          const kit = kitDir ? this.percussionKits().find((k) => k.dir === kitDir) : null;
          return {
            ...cur,
            percussion_kit_dir: kitDir,
            percussion_kit_name: kit?.name ?? (kitDir ? 'Custom Kit' : null),
          };
        }
        case 'SetLoopSessionActive':
          return cur;
        case 'ApplyDrumLoopSession': {
          const s = command.payload;
          const nextSections = s.sections.length > 0 ? s.sections.slice(0, 9) : defaultLoopSections();
          const appliedLock = buildPercussionLockFromSession(s, nextSections[0]?.id ?? null, {
            gain: cur.percussion_gain,
            iem_send: cur.percussion_iem_send,
            follow_sections: cur.percussion_follow_sections,
          });
          const activeSlot = cur.active_setlist_slot;
          const nextItems =
            activeSlot !== null
              ? cur.setlist_items.map((it, idx) =>
                  idx === activeSlot ? { ...it, percussion_lock: appliedLock } : it,
                )
              : cur.setlist_items;
          return {
            ...cur,
            setlist_items: nextItems,
            percussion_mode: cur.percussion_mode === 'Off' ? 'PercussionOnly' : cur.percussion_mode,
            percussion_style: s.style,
            percussion_custom_pattern: null,
            percussion_room_mix: s.room_mix,
            percussion_kit_dir: s.kit_dir ?? null,
            percussion_kit_name: s.kit_name ?? null,
            percussion_channels:
              s.channels.length > 0 ? s.channels.map((c) => ({ ...c })) : cur.percussion_channels,
            loop_sections: nextSections,
            active_loop_section_id: nextSections[0]?.id ?? null,
            armed_loop_section_id: null,
            active_loop_session_id: s.id,
            active_loop_session_name: s.name,
            loop_switch_timing: s.loop_switch_timing,
            loop_transition_accent: s.loop_transition_accent,
          };
        }
        case 'LoadPercussionInstrumentSample': {
          const { instrument, path } = command.payload;
          return {
            ...cur,
            percussion_channels: cur.percussion_channels.map((ch) =>
              ch.instrument === instrument ? { ...ch, sample_path: path } : ch,
            ),
          };
        }
        case 'TriggerPercussionPreview':
          return cur;
        case 'SetPercussionChannel':
          return {
            ...cur,
            percussion_channels: cur.percussion_channels.map((ch) =>
              ch.instrument === command.payload.instrument
                ? {
                    ...ch,
                    enabled:
                      command.payload.enabled !== undefined && command.payload.enabled !== null
                        ? command.payload.enabled
                        : ch.enabled,
                    gain:
                      command.payload.gain !== undefined && command.payload.gain !== null
                        ? Math.max(0, Math.min(1.5, command.payload.gain))
                        : ch.gain,
                    pan:
                      command.payload.pan !== undefined && command.payload.pan !== null
                        ? Math.max(-1, Math.min(1, command.payload.pan))
                        : ch.pan,
                    tune_semitones:
                      command.payload.tune_semitones !== undefined &&
                      command.payload.tune_semitones !== null
                        ? Math.max(-12, Math.min(12, command.payload.tune_semitones))
                        : (ch.tune_semitones ?? 0),
                    follow_song_key:
                      command.payload.follow_song_key !== undefined &&
                      command.payload.follow_song_key !== null
                        ? command.payload.follow_song_key
                        : Boolean(ch.follow_song_key),
                    shaper:
                      command.payload.shaper !== undefined && command.payload.shaper !== null
                        ? { ...command.payload.shaper }
                        : ch.shaper,
                    sound_preset_id:
                      command.payload.sound_preset_id !== undefined
                        ? command.payload.sound_preset_id
                        : ch.sound_preset_id,
                    sound_preset_name:
                      command.payload.sound_preset_name !== undefined
                        ? command.payload.sound_preset_name
                        : ch.sound_preset_name,
                  }
                : ch,
            ),
          };
        case 'ResetPercussionMix':
          return { ...cur, percussion_channels: defaultPercussionChannels() };
        case 'LockCurrentPercussionToSlot': {
          const lock: PercussionLockConfig = {
            mode: cur.percussion_mode,
            style: cur.percussion_style,
            intensity: cur.percussion_intensity,
            gain: cur.percussion_gain,
            iem_send: cur.percussion_iem_send,
            follow_sections: cur.percussion_follow_sections,
            room_mix: cur.percussion_room_mix,
            kit_name: cur.percussion_kit_name,
            kit_dir: cur.percussion_kit_dir,
            custom_pattern: cur.percussion_custom_pattern,
            channels: cur.percussion_channels.map((c) => ({ ...c })),
          };
          return {
            ...cur,
            setlist_items: cur.setlist_items.map((it, idx) =>
              idx === command.payload ? { ...it, percussion_lock: lock } : it,
            ),
          };
        }
        case 'ClearSlotPercussionLock':
          return {
            ...cur,
            setlist_items: cur.setlist_items.map((it, idx) =>
              idx === command.payload ? { ...it, percussion_lock: null } : it,
            ),
          };
        case 'StartPercussionAudition': {
          const audBpb = Math.max(
            2,
            Math.min(16, Math.round(command.payload.beats_per_bar || 4)),
          );
          return {
            ...cur,
            is_playing: false,
            percussion_audition_playing: true,
            percussion_audition_bpm: Math.max(40, Math.min(240, command.payload.bpm)),
            percussion_audition_bpb: audBpb,
            current_bar: 1,
            current_beat: 1,
            beats_per_bar: audBpb,
            percussion_current_step: 0,
          };
        }
        case 'StopPercussionAudition':
          return {
            ...cur,
            percussion_audition_playing: false,
            percussion_current_step: null,
          };
        case 'SetPercussionAuditionBpm':
          return {
            ...cur,
            percussion_audition_bpm: Math.max(40, Math.min(240, command.payload)),
          };
        case 'LoadSetlist': {
          const items = command.payload.items.map((it, idx) => {
            const origKey = it.original_key ?? 'G';
            const baseBpm = it.base_bpm ?? 72;
            const baseClickMode = it.base_click_mode ?? 'AlwaysOn';
            return {
              slot: idx,
              song_id: it.song_id,
              song_dir: it.song_dir ?? null,
              title: it.title ?? it.song_id,
              original_key: origKey,
              effective_key: transposeKeyName(origKey, it.key_shift_semitones),
              base_bpm: baseBpm,
              effective_bpm: it.bpm_override ?? baseBpm,
              key_shift_semitones: it.key_shift_semitones,
              bpm_override: it.bpm_override ?? null,
              transition_mode: it.transition_mode,
              crossfade_sec: it.crossfade_sec,
              ambient_pad_enabled: it.ambient_pad_enabled,
              pad_key_override: it.pad_key_override ?? null,
              pad_lock: it.pad_lock ?? null,
              click_mode: it.click_mode ?? null,
              effective_click_mode: it.click_mode ?? baseClickMode,
              section_id: it.section_id ?? null,
              slot_kind: it.slot_kind ?? ('SongBundle' as const),
              time_signature: it.time_signature ?? null,
              percussion_lock: it.percussion_lock ?? null,
              stem_mix: (it.stem_mix ?? []).map((s) => ({ ...s })),
              preload_state: { status: 'Ready' as const },
            };
          });
          const firstClickMode = items[0]?.effective_click_mode ?? cur.click_mode;
          const firstBpm = items[0]?.effective_bpm ?? cur.current_bpm;
          const mixer = command.payload.mixer;
          const firstStems = this.applyPreviewStemMix(cur.stems, items[0]?.stem_mix);
          const firstItem = items[0];
          const baseSnap: EngineSnapshot = {
            ...cur,
            setlist_name: command.payload.name,
            setlist_sections: (command.payload.sections ?? []).map((s) => ({ ...s })),
            setlist_items: items,
            active_setlist_slot: items.length > 0 ? 0 : null,
            current_bpm: firstBpm,
            percussion_audition_bpm: Math.max(40, Math.min(240, firstBpm)),
            click_mode: firstClickMode,
            master_gain: mixer ? Math.max(0, Math.min(1.5, mixer.master_gain)) : cur.master_gain,
            backing_gain:
              mixer?.backing_gain != null
                ? Math.max(0, Math.min(1.5, mixer.backing_gain))
                : cur.backing_gain,
            click_gain: mixer ? Math.max(0, Math.min(1.5, mixer.click_gain)) : cur.click_gain,
            click_muted:
              items.length > 0
                ? firstClickMode === 'Off' || Boolean(mixer?.click_muted)
                : (mixer?.click_muted ?? cur.click_muted),
            stems: firstStems,
          };
          if (!firstItem) {
            return baseSnap;
          }
          const transitioned = this.applyPreviewSlotTransition(baseSnap, 0, firstItem);
          return {
            ...transitioned,
            click_muted: firstClickMode === 'Off' || Boolean(mixer?.click_muted),
          };
        }
        case 'ClearSetlist':
          return {
            ...cur,
            setlist_sections: [],
            setlist_items: [],
            active_setlist_slot: null,
          };
        default:
          return cur;
      }
    });
    persistPreviewSnapshot(this.snapshot());
  }

  private applyPreviewStemMix(
    stems: EngineSnapshot['stems'],
    stemMix: EngineSnapshot['setlist_items'][number]['stem_mix'],
  ): EngineSnapshot['stems'] {
    if (!stemMix || stemMix.length === 0) return stems;
    return stems.map((s) => {
      const ov = stemMix.find((m) => m.name === s.name);
      if (!ov) return s;
      return {
        ...s,
        gain: Math.max(0, Math.min(1.5, ov.gain)),
        muted: ov.muted,
      };
    });
  }

  private applyPreviewLoopSectionSelect(
    cur: EngineSnapshot,
    matcher: (s: LoopSectionDef, idx: number) => boolean,
  ): EngineSnapshot {
    const target = cur.loop_sections.find(matcher);
    if (!target) return cur;
    if (cur.is_playing && cur.loop_switch_timing === 'NextBar') {
      return {
        ...cur,
        armed_loop_section_id: cur.active_loop_section_id === target.id ? null : target.id,
      };
    }
    return {
      ...cur,
      active_loop_section_id: target.id,
      armed_loop_section_id: null,
      percussion_intensity: target.intensity,
    };
  }

  private applyPreviewSlotTransition(
    cur: EngineSnapshot,
    nextSlot: number | null,
    slotItem: EngineSnapshot['setlist_items'][number] | undefined,
  ): EngineSnapshot {
    const nextClickMode = slotItem?.effective_click_mode ?? cur.click_mode;
    const nextKey = slotItem?.effective_key ?? cur.current_key;
    const padKey = slotItem?.pad_key_override ?? (cur.pad_follow_song_key ? nextKey : cur.pad_key);
    const padIsMinor = padKey.toLowerCase().endsWith('m') && !padKey.toLowerCase().endsWith('maj');
    const lock = slotItem?.pad_lock;

    let padLayers = cur.pad_layers;
    if (lock) {
      const padded = DEFAULT_PAD_LAYERS.map((l) => ({ ...l, enabled: false }));
      lock.layers.slice(0, 4).forEach((l, idx) => {
        padded[idx] = { ...l };
      });
      padLayers = padded;
    }

    const percLock = slotItem?.percussion_lock;
    const prevSlotItem =
      cur.active_setlist_slot !== null ? cur.setlist_items[cur.active_setlist_slot] : undefined;
    const prevSectionId = prevSlotItem?.section_id ?? null;
    const sameSection = Boolean(prevSectionId && slotItem?.section_id === prevSectionId);
    const shouldStopStyle =
      !percLock &&
      slotItem?.slot_kind !== 'PercussionGroove' &&
      !sameSection &&
      (prevSectionId !== null || cur.percussion_mode === 'PercussionOnly');

    const nextSlotKind = slotItem?.slot_kind ?? 'SongBundle';
    const nextLoopSections =
      percLock?.loop_sections && percLock.loop_sections.length > 0
        ? percLock.loop_sections.map((s) => ({
            ...s,
            muted_instruments: [...(s.muted_instruments ?? [])],
            custom_pattern: s.custom_pattern
              ? {
                  ...s.custom_pattern,
                  hits: s.custom_pattern.hits.map((h) => ({ ...h })),
                }
              : null,
          }))
        : defaultLoopSections();
    const nextActiveLoopSectionId =
      percLock?.active_loop_section_id &&
      nextLoopSections.some((s) => s.id === percLock.active_loop_section_id)
        ? percLock.active_loop_section_id
        : (nextLoopSections[1]?.id ?? nextLoopSections[0]?.id ?? null);

    const nextBpm = slotItem?.effective_bpm ?? cur.current_bpm;
    const effectivePadEnabled = Boolean(
      slotItem?.ambient_pad_enabled && (lock ? lock.enabled : true),
    );
    return {
      ...cur,
      active_setlist_slot: nextSlot,
      active_slot_kind: nextSlotKind,
      loop_sections: nextLoopSections,
      active_loop_section_id: nextActiveLoopSectionId,
      armed_loop_section_id: null,
      active_loop_session_id: percLock ? (percLock.loop_session_id ?? null) : null,
      active_loop_session_name: percLock ? (percLock.loop_session_name ?? null) : null,
      loop_switch_timing: percLock?.loop_switch_timing ?? cur.loop_switch_timing,
      loop_transition_accent: percLock?.loop_transition_accent ?? cur.loop_transition_accent,
      song_title: slotItem?.title ?? cur.song_title,
      original_key: slotItem?.original_key ?? cur.original_key,
      current_key: nextKey,
      current_bpm: nextBpm,
      beats_per_bar: slotItem?.time_signature?.[0] ?? cur.beats_per_bar,
      percussion_audition_bpm: Math.max(40, Math.min(240, nextBpm)),
      click_mode: nextClickMode,
      click_muted: nextClickMode === 'Off',
      stems: this.applyPreviewStemMix(cur.stems, slotItem?.stem_mix),
      pad_key: padKey,
      pad_is_minor: padIsMinor,
      pad_follow_song_key: slotItem?.pad_key_override ? false : cur.pad_follow_song_key,
      ...(lock
        ? {
            pad_enabled: effectivePadEnabled,
            pad_muted: effectivePadEnabled ? false : cur.pad_muted,
            pad_gain: lock.gain,
            pad_preset_id: lock.preset_id ?? null,
            pad_preset_name: lock.preset_name ?? 'Locked Pad',
            pad_layers: padLayers,
            pad_brightness: lock.brightness,
            pad_shimmer: lock.shimmer,
            pad_pan: lock.pan,
          }
        : slotItem && !slotItem.ambient_pad_enabled
          ? { pad_enabled: false }
          : {}),
      ...(percLock
        ? {
            percussion_mode: percLock.mode,
            percussion_style: percLock.style,
            percussion_intensity: percLock.intensity,
            percussion_gain: percLock.gain,
            percussion_iem_send: percLock.iem_send,
            percussion_follow_sections: percLock.follow_sections,
            percussion_room_mix: percLock.room_mix ?? cur.percussion_room_mix,
            percussion_kit_name: percLock.kit_name ?? null,
            percussion_kit_dir: percLock.kit_dir ?? null,
            percussion_custom_pattern: percLock.custom_pattern ?? null,
            percussion_channels: percLock.channels.map((c) => ({ ...c })),
          }
        : shouldStopStyle
          ? { percussion_mode: 'Off' as const }
          : {}),
    };
  }

  ngOnDestroy(): void {
    void this.setLiveKeepAwake(false);
    for (const unlisten of this.unlistenFns) {
      unlisten();
    }
  }
}
