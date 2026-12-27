mod live_shield;
mod midi_manager;
mod workbench;

use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::thread;
use std::time::{Duration, Instant};

use psalm_audio_core::analysis::AudioAnalysisResult;
use psalm_audio_core::engine::{AudioEngine, EngineCommand, EngineSnapshot};
use psalm_audio_core::library::{default_library_root, LibraryConfig, LibrarySongEntry, SetlistSummary};
use psalm_audio_core::loader::{
    duplicate_song_bundle as core_duplicate_song_bundle,
    inspect_song_folder as core_inspect_song_folder, load_setlist_manifest, save_setlist_manifest,
    save_song_manifest as core_save_song_manifest, InspectedSongBundle,
};
use psalm_audio_core::manifest::{SetlistManifest, SongManifest};
use psalm_audio_core::midi::{list_input_ports, MidiBinding, MidiPortInfo};
use psalm_audio_core::pad_presets::{
    delete_user_pad_preset as core_delete_user_pad_preset,
    list_all_pad_presets as core_list_all_pad_presets,
    save_user_pad_preset as core_save_user_pad_preset, PadPreset,
};
use psalm_audio_core::percussion::DrumLoopSessionPreset;
use psalm_audio_core::percussion_kit::{
    default_custom_instruments_root, default_loop_sessions_root, default_percussion_kits_root,
    default_percussion_loops_root, delete_drum_loop_session as core_delete_drum_loop_session,
    delete_percussion_loop as core_delete_percussion_loop,
    delete_saved_instrument_sound as core_delete_saved_instrument_sound,
    export_percussion_loop_bundle as core_export_percussion_loop_bundle,
    export_sound_pack as core_export_sound_pack,
    generate_studio_percussion_kit as core_generate_studio_percussion_kit,
    import_percussion_sample_pack as core_import_percussion_sample_pack,
    import_sound_pack as core_import_sound_pack,
    install_sound_into_kit as core_install_sound_into_kit,
    list_drum_loop_sessions as core_list_drum_loop_sessions,
    list_percussion_kits as core_list_percussion_kits,
    list_percussion_loops as core_list_percussion_loops,
    list_saved_instrument_sounds as core_list_saved_instrument_sounds,
    render_layered_preview_wav as core_render_layered_preview_wav,
    save_drum_loop_session as core_save_drum_loop_session,
    save_instrument_sound as core_save_instrument_sound,
    save_percussion_loop as core_save_percussion_loop, ExportLoopBundleRequest,
    ExportLoopBundleResult, PercussionKitInfo, SavedInstrumentSound, SoundPackImportResult,
    SoundPackSummary, StudioKitProfile,
};
use psalm_audio_core::percussion_patterns::{
    CustomPercussionPattern, HitVariant, PercussionInstrument, PercussionStyle,
};
use psalm_audio_core::routing::{list_output_devices, AudioDeviceInfo};
use psalm_audio_core::session::{
    load_stage_session, save_stage_session_atomic, StageSessionState, STAGE_SESSION_FILENAME,
};
use tauri::{AppHandle, Emitter, Manager, RunEvent, State};

use crate::live_shield::{LiveShield, LiveShieldOptions, LiveShieldStatus};
use crate::midi_manager::MidiManager;
use crate::workbench::{
    analyze_waveform_with_timing, build_ai_harness_info, compute_workspace_watch_fingerprint,
    core_save_managed_setlist, generate_section_cues_for_song,
    install_cli_symlink as install_bundled_cli_symlink, start_tauri_import_job, AiHarnessInfo,
    GeneratedSectionCues, ImportJobRequest, SectionCueOptions, SectionCueTimingOverride,
    ToolchainStatus, WorkbenchConfig, WorkbenchManager, YouTubeMetadata, YouTubeSearchCandidate,
};

pub struct AppState {
    pub engine: Arc<AudioEngine>,
    pub midi: Arc<MidiManager>,
    pub workbench: Arc<WorkbenchManager>,
    pub config_dir: PathBuf,
    pub live_shield: Arc<LiveShield>,
    pub pending_open_files: std::sync::Mutex<Vec<String>>,
}

fn is_psalm_stage_file(path: &Path) -> bool {
    path.is_file()
        && path
            .extension()
            .and_then(|e| e.to_str())
            .is_some_and(|e| {
                e.eq_ignore_ascii_case("pspack")
                    || e.eq_ignore_ascii_case("psset")
                    || e.eq_ignore_ascii_case("psloop")
            })
}

#[tauri::command]
fn take_pending_open_files(state: State<'_, AppState>) -> Vec<String> {
    let Ok(mut guard) = state.pending_open_files.lock() else {
        return Vec::new();
    };
    std::mem::take(&mut *guard)
}

#[tauri::command]
fn set_live_keep_awake(enabled: bool, state: State<'_, AppState>) -> Result<bool, String> {
    state.live_shield.set_keep_awake_only(enabled)
}

#[tauri::command]
fn get_live_shield_config(state: State<'_, AppState>) -> LiveShieldOptions {
    state.live_shield.get_config()
}

#[tauri::command]
fn save_live_shield_config(
    config: LiveShieldOptions,
    state: State<'_, AppState>,
) -> Result<LiveShieldOptions, String> {
    state.live_shield.save_config(config)
}

#[tauri::command]
fn get_live_shield_status(state: State<'_, AppState>) -> LiveShieldStatus {
    state.live_shield.get_status()
}

#[tauri::command]
fn set_live_lock_mode(
    enabled: bool,
    options: Option<LiveShieldOptions>,
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<LiveShieldStatus, String> {
    let active_output = state.engine.snapshot().device_name;
    let output_opt = if active_output.trim().is_empty() {
        None
    } else {
        Some(active_output.as_str())
    };
    state
        .live_shield
        .set_live_lock_mode(enabled, options, output_opt, &app)
}

#[tauri::command]
fn list_audio_devices() -> Result<Vec<AudioDeviceInfo>, String> {
    list_output_devices().map_err(|e| e.to_string())
}

#[tauri::command]
fn list_midi_ports() -> Result<Vec<MidiPortInfo>, String> {
    list_input_ports().map_err(|e| e.to_string())
}

#[tauri::command]
fn connect_midi_port(
    port_index: i32,
    state: State<'_, AppState>,
    app: AppHandle,
) -> Result<String, String> {
    if port_index < 0 {
        state
            .midi
            .connect_all(Arc::clone(&state.engine), app)
            .map_err(|e| e.to_string())
    } else {
        state
            .midi
            .connect_port(port_index as usize, Arc::clone(&state.engine), app)
            .map_err(|e| e.to_string())
    }
}

#[tauri::command]
fn connect_all_midi(state: State<'_, AppState>, app: AppHandle) -> Result<String, String> {
    state
        .midi
        .connect_all(Arc::clone(&state.engine), app)
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn disconnect_midi_port(state: State<'_, AppState>, app: AppHandle) {
    state.midi.disconnect(Some(&app));
}

#[tauri::command]
fn connected_midi_port(state: State<'_, AppState>) -> Option<String> {
    state.midi.connected_port_name()
}

#[tauri::command]
fn get_snapshot(state: State<'_, AppState>) -> EngineSnapshot {
    state.engine.snapshot()
}

#[tauri::command]
fn send_command(command: EngineCommand, state: State<'_, AppState>) -> Result<(), String> {
    state.engine.send(command).map_err(|e| e.to_string())
}

#[tauri::command]
fn list_pad_presets(state: State<'_, AppState>) -> Vec<PadPreset> {
    core_list_all_pad_presets(&state.config_dir)
}

#[tauri::command]
fn save_user_pad_preset(preset: PadPreset, state: State<'_, AppState>) -> Result<Vec<PadPreset>, String> {
    core_save_user_pad_preset(&state.config_dir, preset).map_err(|e| e.to_string())
}

#[tauri::command]
fn delete_user_pad_preset(id: String, state: State<'_, AppState>) -> Result<Vec<PadPreset>, String> {
    core_delete_user_pad_preset(&state.config_dir, &id).map_err(|e| e.to_string())
}

#[tauri::command]
fn list_percussion_kits() -> Vec<PercussionKitInfo> {
    core_list_percussion_kits(&default_percussion_kits_root())
}

#[tauri::command]
async fn generate_studio_percussion_kit(
    profile: StudioKitProfile,
) -> Result<PercussionKitInfo, String> {
    tauri::async_runtime::spawn_blocking(move || {
        core_generate_studio_percussion_kit(&default_percussion_kits_root(), profile)
            .map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| format!("Kit generation task failed: {e}"))?
}

#[tauri::command]
async fn import_percussion_sample_pack(
    source_dir: String,
    kit_name: String,
) -> Result<PercussionKitInfo, String> {
    tauri::async_runtime::spawn_blocking(move || {
        core_import_percussion_sample_pack(
            Path::new(&source_dir),
            &kit_name,
            &default_percussion_kits_root(),
        )
        .map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| format!("Sample pack import task failed: {e}"))?
}

#[tauri::command]
fn list_drum_loop_sessions() -> Vec<DrumLoopSessionPreset> {
    core_list_drum_loop_sessions(&default_loop_sessions_root())
}

#[tauri::command]
fn save_drum_loop_session(
    session: DrumLoopSessionPreset,
) -> Result<Vec<DrumLoopSessionPreset>, String> {
    core_save_drum_loop_session(&default_loop_sessions_root(), session).map_err(|e| e.to_string())
}

#[tauri::command]
fn delete_drum_loop_session(id: String) -> Result<Vec<DrumLoopSessionPreset>, String> {
    core_delete_drum_loop_session(&default_loop_sessions_root(), &id).map_err(|e| e.to_string())
}

#[tauri::command]
fn list_percussion_loops() -> Vec<CustomPercussionPattern> {
    core_list_percussion_loops(&default_percussion_loops_root())
}

#[tauri::command]
fn save_percussion_loop(
    pattern: CustomPercussionPattern,
) -> Result<Vec<CustomPercussionPattern>, String> {
    core_save_percussion_loop(&default_percussion_loops_root(), pattern)
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn delete_percussion_loop(id: String) -> Result<Vec<CustomPercussionPattern>, String> {
    core_delete_percussion_loop(&default_percussion_loops_root(), &id)
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn list_instrument_sounds() -> Vec<SavedInstrumentSound> {
    core_list_saved_instrument_sounds(&default_custom_instruments_root())
}

#[tauri::command]
async fn save_instrument_sound(
    sound: SavedInstrumentSound,
) -> Result<Vec<SavedInstrumentSound>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        core_save_instrument_sound(&default_custom_instruments_root(), sound)
            .map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| format!("Save instrument sound task failed: {e}"))?
}

#[tauri::command]
fn delete_instrument_sound(id: String) -> Result<Vec<SavedInstrumentSound>, String> {
    core_delete_saved_instrument_sound(&default_custom_instruments_root(), &id)
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn audition_layered_instrument_sound(
    sound: SavedInstrumentSound,
    state: State<'_, AppState>,
) -> Result<(), String> {
    let instrument = sound.instrument;
    let preview_path = tauri::async_runtime::spawn_blocking(move || {
        core_render_layered_preview_wav(&default_custom_instruments_root(), &sound)
            .map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| format!("Preview layered sound task failed: {e}"))??;
    state
        .engine
        .send(EngineCommand::PreviewPercussionWav {
            instrument,
            wav_path: preview_path,
            velocity: 0.94,
        })
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn install_sound_into_kit(
    kit_dir: String,
    instrument: PercussionInstrument,
    variant: HitVariant,
    source_wav_path: String,
    state: State<'_, AppState>,
) -> Result<PercussionKitInfo, String> {
    let kit_dir_clone = kit_dir.clone();
    let info = tauri::async_runtime::spawn_blocking(move || {
        core_install_sound_into_kit(
            Path::new(&kit_dir_clone),
            instrument,
            variant,
            Path::new(&source_wav_path),
        )
        .map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| format!("Install sound into kit task failed: {e}"))??;

    // Hot-reload kit immediately if it is currently active in the engine.
    let active_kit = state.engine.snapshot().percussion_kit_dir;
    if active_kit.as_deref() == Some(kit_dir.as_str()) {
        let _ = state
            .engine
            .send(EngineCommand::LoadPercussionKitDir(Some(kit_dir)));
    }
    Ok(info)
}

#[tauri::command]
async fn export_sound_pack(
    sound_ids: Vec<String>,
    pack_name: String,
    author: String,
    description: String,
    dest_path: String,
) -> Result<SoundPackSummary, String> {
    tauri::async_runtime::spawn_blocking(move || {
        core_export_sound_pack(
            &default_custom_instruments_root(),
            &sound_ids,
            &pack_name,
            &author,
            &description,
            Path::new(&dest_path),
        )
        .map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| format!("Export sound pack task failed: {e}"))?
}

#[tauri::command]
async fn import_sound_pack(
    pack_path: String,
    also_create_kit: bool,
) -> Result<SoundPackImportResult, String> {
    tauri::async_runtime::spawn_blocking(move || {
        core_import_sound_pack(
            Path::new(&pack_path),
            &default_custom_instruments_root(),
            &default_percussion_kits_root(),
            also_create_kit,
        )
        .map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| format!("Import sound pack task failed: {e}"))?
}

#[tauri::command]
fn clone_style_to_custom_pattern(
    style: PercussionStyle,
    id: String,
    name: String,
) -> CustomPercussionPattern {
    style.to_custom_pattern(&id, &name)
}

#[tauri::command]
async fn export_percussion_loop_bundle(
    request: ExportLoopBundleRequest,
    state: State<'_, AppState>,
) -> Result<ExportLoopBundleResult, String> {
    let lib_root = PathBuf::from(state.workbench.get_library_config().library_root);
    tauri::async_runtime::spawn_blocking(move || {
        core_export_percussion_loop_bundle(&lib_root, request).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| format!("Loop bundle export task failed: {e}"))?
}

#[tauri::command]
fn get_midi_bindings(state: State<'_, AppState>) -> Vec<MidiBinding> {
    state.midi.get_bindings()
}

#[tauri::command]
fn save_midi_binding(
    binding: MidiBinding,
    state: State<'_, AppState>,
) -> Result<Vec<MidiBinding>, String> {
    state
        .midi
        .upsert_binding(binding)
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn delete_midi_binding(
    id: String,
    state: State<'_, AppState>,
) -> Result<Vec<MidiBinding>, String> {
    state.midi.remove_binding(&id).map_err(|e| e.to_string())
}

#[tauri::command]
fn set_midi_learn_mode(enabled: bool, state: State<'_, AppState>) {
    state.midi.set_learn_mode(enabled);
}

#[tauri::command]
async fn inspect_song_folder(dir: String) -> Result<InspectedSongBundle, String> {
    tauri::async_runtime::spawn_blocking(move || {
        core_inspect_song_folder(Path::new(&dir)).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| format!("Inspect task failed: {e}"))?
}

#[tauri::command]
async fn save_song_manifest(
    dir: String,
    manifest: SongManifest,
    reload_if_active: bool,
    state: State<'_, AppState>,
) -> Result<(), String> {
    let engine = Arc::clone(&state.engine);
    tauri::async_runtime::spawn_blocking(move || {
        core_save_song_manifest(Path::new(&dir), &manifest).map_err(|e| e.to_string())?;
        if reload_if_active {
            let _ = engine.send(EngineCommand::LoadSongDir(dir));
        }
        Ok(())
    })
    .await
    .map_err(|e| format!("Save manifest task failed: {e}"))?
}

#[tauri::command]
async fn duplicate_song_bundle(
    source_dir: String,
    new_title: String,
    manifest: SongManifest,
    state: State<'_, AppState>,
) -> Result<String, String> {
    let wb = Arc::clone(&state.workbench);
    tauri::async_runtime::spawn_blocking(move || {
        let raw_root = wb.get_library_config().library_root;
        let trimmed = raw_root.trim();
        let lib_root = if trimmed.is_empty() {
            default_library_root()
        } else if let Some(rest) = trimmed.strip_prefix("~/") {
            std::env::var_os("HOME")
                .or_else(|| std::env::var_os("USERPROFILE"))
                .map(|home| PathBuf::from(home).join(rest))
                .unwrap_or_else(|| default_library_root())
        } else {
            PathBuf::from(trimmed)
        };
        core_duplicate_song_bundle(Path::new(&source_dir), &lib_root, &new_title, &manifest)
            .map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| format!("Duplicate song bundle task failed: {e}"))?
}

#[tauri::command]
async fn generate_section_cues(
    dir: String,
    timing_override: Option<SectionCueTimingOverride>,
    options: Option<SectionCueOptions>,
    reload_if_active: bool,
    state: State<'_, AppState>,
) -> Result<GeneratedSectionCues, String> {
    let engine = Arc::clone(&state.engine);
    tauri::async_runtime::spawn_blocking(move || {
        let opts = options.unwrap_or_default();
        let res = generate_section_cues_for_song(Path::new(&dir), timing_override, &opts)?;
        if reload_if_active {
            let _ = engine.send(EngineCommand::LoadSongDir(dir));
        }
        Ok(res)
    })
    .await
    .map_err(|e| format!("Generate section cues task failed: {e}"))?
}

#[tauri::command]
async fn save_setlist_file(path: String, setlist: SetlistManifest) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        save_setlist_manifest(Path::new(&path), &setlist).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| format!("Save setlist task failed: {e}"))?
}

#[tauri::command]
async fn save_managed_setlist(
    setlist: SetlistManifest,
    path: Option<String>,
    state: State<'_, AppState>,
) -> Result<String, String> {
    let wb = Arc::clone(&state.workbench);
    let config_dir = state.config_dir.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let lib_cfg = wb.get_library_config();
        let explicit = path
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(Path::new);
        core_save_managed_setlist(&setlist, explicit, &lib_cfg, Some(&config_dir))
    })
    .await
    .map_err(|e| format!("Save managed setlist task failed: {e}"))?
}

#[tauri::command]
async fn load_setlist_file(path: String) -> Result<SetlistManifest, String> {
    tauri::async_runtime::spawn_blocking(move || {
        load_setlist_manifest(Path::new(&path)).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| format!("Load setlist task failed: {e}"))?
}

#[tauri::command]
fn get_library_config(state: State<'_, AppState>) -> LibraryConfig {
    state.workbench.get_library_config()
}

#[tauri::command]
async fn save_library_config(
    config: LibraryConfig,
    state: State<'_, AppState>,
) -> Result<LibraryConfig, String> {
    let wb = Arc::clone(&state.workbench);
    tauri::async_runtime::spawn_blocking(move || wb.save_library_config(config))
        .await
        .map_err(|e| format!("Save library config task failed: {e}"))?
}

#[tauri::command]
async fn ensure_library_root(state: State<'_, AppState>) -> Result<String, String> {
    let wb = Arc::clone(&state.workbench);
    tauri::async_runtime::spawn_blocking(move || wb.ensure_library_root())
        .await
        .map_err(|e| format!("Ensure library root task failed: {e}"))?
}

#[tauri::command]
async fn scan_song_library(state: State<'_, AppState>) -> Result<Vec<LibrarySongEntry>, String> {
    let wb = Arc::clone(&state.workbench);
    tauri::async_runtime::spawn_blocking(move || wb.scan_library())
        .await
        .map_err(|e| format!("Library scan task failed: {e}"))
}

#[tauri::command]
async fn list_managed_setlists(state: State<'_, AppState>) -> Result<Vec<SetlistSummary>, String> {
    let wb = Arc::clone(&state.workbench);
    tauri::async_runtime::spawn_blocking(move || wb.list_setlists())
        .await
        .map_err(|e| format!("Managed setlists scan task failed: {e}"))
}

#[tauri::command]
fn get_workbench_config(state: State<'_, AppState>) -> WorkbenchConfig {
    state.workbench.get_workbench_config()
}

#[tauri::command]
async fn save_workbench_config(
    config: WorkbenchConfig,
    state: State<'_, AppState>,
) -> Result<WorkbenchConfig, String> {
    let wb = Arc::clone(&state.workbench);
    tauri::async_runtime::spawn_blocking(move || wb.save_workbench_config(config))
        .await
        .map_err(|e| format!("Save workbench config task failed: {e}"))?
}

#[tauri::command]
async fn detect_workbench_tools(state: State<'_, AppState>) -> Result<ToolchainStatus, String> {
    let wb = Arc::clone(&state.workbench);
    tauri::async_runtime::spawn_blocking(move || wb.detect_tools())
        .await
        .map_err(|e| format!("Detect tools task failed: {e}"))
}

#[tauri::command]
async fn probe_youtube_url(url: String, state: State<'_, AppState>) -> Result<YouTubeMetadata, String> {
    let wb = Arc::clone(&state.workbench);
    tauri::async_runtime::spawn_blocking(move || wb.probe_youtube(&url))
        .await
        .map_err(|e| format!("YouTube probe task failed: {e}"))?
}

#[tauri::command]
async fn search_youtube_tracks(
    query: String,
    limit: Option<usize>,
    state: State<'_, AppState>,
) -> Result<Vec<YouTubeSearchCandidate>, String> {
    let wb = Arc::clone(&state.workbench);
    tauri::async_runtime::spawn_blocking(move || wb.search_youtube(&query, limit.unwrap_or(5)))
        .await
        .map_err(|e| format!("YouTube search task failed: {e}"))?
}

#[tauri::command]
fn get_ai_harness_info() -> AiHarnessInfo {
    build_ai_harness_info()
}

#[tauri::command]
fn install_cli_symlink() -> Result<AiHarnessInfo, String> {
    install_bundled_cli_symlink()
}

#[tauri::command]
fn start_import_job(
    request: ImportJobRequest,
    state: State<'_, AppState>,
    app: AppHandle,
) -> Result<String, String> {
    start_tauri_import_job(&state.workbench, request, app)
}

#[tauri::command]
fn cancel_import_job(state: State<'_, AppState>) -> Result<(), String> {
    state.workbench.cancel_active_job()
}

#[tauri::command]
async fn analyze_audio_waveform(
    path: String,
    is_dir: bool,
    num_buckets: Option<usize>,
    hint_bpm: Option<f64>,
    beats_per_bar: Option<u8>,
    force_refresh: Option<bool>,
) -> Result<AudioAnalysisResult, String> {
    tauri::async_runtime::spawn_blocking(move || {
        analyze_waveform_with_timing(
            Path::new(&path),
            is_dir,
            num_buckets.unwrap_or(640),
            hint_bpm,
            beats_per_bar,
            force_refresh.unwrap_or(false),
        )
    })
    .await
    .map_err(|e| format!("Waveform analysis task failed: {e}"))?
}

#[tauri::command]
fn open_in_browser(url: String) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .arg(&url)
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    #[cfg(target_os = "windows")]
    {
        std::process::Command::new("cmd")
            .args(["/c", "start", "", &url])
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    #[cfg(all(not(target_os = "macos"), not(target_os = "windows")))]
    {
        std::process::Command::new("xdg-open")
            .arg(&url)
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            if cfg!(debug_assertions) {
                app.handle().plugin(
                    tauri_plugin_log::Builder::default()
                        .level(log::LevelFilter::Info)
                        .build(),
                )?;
            }

            let config_dir = std::env::var_os("PSALM_STAGE_CONFIG_DIR")
                .map(std::path::PathBuf::from)
                .filter(|p| !p.as_os_str().is_empty())
                .unwrap_or_else(|| {
                    app.path()
                        .app_config_dir()
                        .unwrap_or_else(|_| std::env::temp_dir().join("psalm-stage"))
                });

            let session_path = config_dir.join(STAGE_SESSION_FILENAME);
            let initial_session = load_stage_session(&session_path);
            let preferred_device = initial_session.as_ref().and_then(|s| s.device_name.as_deref());

            let engine = Arc::new(
                AudioEngine::start(preferred_device)
                    .expect("failed to initialize Psalm Stage audio engine"),
            );
            let had_initial_session = initial_session.is_some();
            if let Some(session) = initial_session {
                let _ = engine.send(EngineCommand::RestoreSession(session));
            }
            let midi = Arc::new(MidiManager::new(config_dir.clone()));
            let workbench = Arc::new(WorkbenchManager::new(config_dir.clone()));

            // Background watcher for externally added songs/setlists (e.g. from AI CLI/MCP)
            let wb_watch = Arc::clone(&workbench);
            let app_watch = app.handle().clone();
            thread::Builder::new()
                .name("psalm-library-watch".into())
                .spawn(move || {
                    let mut last_fp = compute_workspace_watch_fingerprint(&wb_watch);
                    loop {
                        thread::sleep(Duration::from_millis(2500));
                        let next_fp = compute_workspace_watch_fingerprint(&wb_watch);
                        if next_fp != last_fp {
                            last_fp = next_fp;
                            let _ = app_watch.emit("library:external-update", ());
                        }
                    }
                })
                .expect("failed to spawn library watcher thread");

            // Automatically connect to all detected MIDI inputs on startup (Omni mode)
            let _ = midi.connect_all(Arc::clone(&engine), app.handle().clone());

            // Push ~30fps live engine snapshots (Bar, Beat, Armed/Active section) to Angular,
            // and debounced-save persistent stage configuration + setlist state to disk.
            let engine_for_ui = Arc::clone(&engine);
            let app_handle = app.handle().clone();
            let session_path_emitter = session_path.clone();
            thread::Builder::new()
                .name("psalm-ui-emitter".into())
                .spawn(move || {
                    let startup_time = Instant::now();
                    let settle_duration = if had_initial_session {
                        Duration::from_millis(1200)
                    } else {
                        Duration::from_millis(0)
                    };
                    let mut last_saved: Option<StageSessionState> = None;
                    let mut pending_dirty: Option<(StageSessionState, Instant)> = None;

                    loop {
                        let snap = engine_for_ui.snapshot();
                        let _ = app_handle.emit("engine:snapshot", &snap);

                        // Wait for initial session preload commands to finish settling before
                        // recording a baseline, so startup never overwrites saved data early.
                        if startup_time.elapsed() >= settle_duration {
                            let current = StageSessionState::from_snapshot(&snap);
                            match &last_saved {
                                None => {
                                    last_saved = Some(current.clone());
                                    if !had_initial_session {
                                        let _ = save_stage_session_atomic(
                                            &session_path_emitter,
                                            &current,
                                        );
                                    }
                                }
                                Some(saved) if *saved != current => {
                                    let needs_update = pending_dirty
                                        .as_ref()
                                        .map_or(true, |(prev, _)| *prev != current);
                                    if needs_update {
                                        pending_dirty = Some((current, Instant::now()));
                                    } else if let Some((to_save, changed_at)) = &pending_dirty {
                                        if changed_at.elapsed() >= Duration::from_millis(400) {
                                            if save_stage_session_atomic(
                                                &session_path_emitter,
                                                to_save,
                                            )
                                            .is_ok()
                                            {
                                                last_saved = Some(to_save.clone());
                                            }
                                            pending_dirty = None;
                                        }
                                    }
                                }
                                Some(_) => {
                                    pending_dirty = None;
                                }
                            }
                        }

                        thread::sleep(Duration::from_millis(33));
                    }
                })
                .expect("failed to spawn UI emitter thread");

            // Background thread to continuously detect hotplugged / unplugged audio outputs and MIDI hardware
            let midi_hotplug = Arc::clone(&midi);
            let engine_hotplug = Arc::clone(&engine);
            let app_hotplug = app.handle().clone();
            thread::Builder::new()
                .name("psalm-hardware-hotplug".into())
                .spawn(move || {
                    let mut prev_ports: Vec<String> = list_input_ports()
                        .map(|list| list.into_iter().map(|p| p.name).collect())
                        .unwrap_or_default();
                    let mut prev_audio_devices: Vec<AudioDeviceInfo> =
                        list_output_devices().unwrap_or_default();
                    loop {
                        thread::sleep(Duration::from_millis(1500));
                        if let Ok(current_ports) = list_input_ports() {
                            let current_names: Vec<String> =
                                current_ports.iter().map(|p| p.name.clone()).collect();
                            if current_names != prev_ports {
                                prev_ports = current_names;
                                let _ = app_hotplug.emit("midi:ports", &current_ports);
                                if midi_hotplug.is_omni_or_empty() {
                                    let _ = midi_hotplug.connect_all(
                                        Arc::clone(&engine_hotplug),
                                        app_hotplug.clone(),
                                    );
                                }
                            }
                        }
                        if let Ok(current_audio) = list_output_devices() {
                            if current_audio != prev_audio_devices {
                                prev_audio_devices = current_audio.clone();
                                let _ = app_hotplug.emit("audio:devices", &current_audio);
                            }
                        }
                    }
                })
                .expect("failed to spawn hardware hotplug thread");

            let live_shield = Arc::new(LiveShield::new(&config_dir));
            let initial_open_files: Vec<String> = std::env::args()
                .skip(1)
                .filter(|arg| is_psalm_stage_file(Path::new(arg)))
                .collect();
            app.manage(AppState {
                engine,
                midi,
                workbench,
                config_dir,
                live_shield,
                pending_open_files: std::sync::Mutex::new(initial_open_files),
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            list_audio_devices,
            list_midi_ports,
            connect_midi_port,
            connect_all_midi,
            disconnect_midi_port,
            connected_midi_port,
            get_snapshot,
            send_command,
            list_pad_presets,
            save_user_pad_preset,
            delete_user_pad_preset,
            list_percussion_kits,
            generate_studio_percussion_kit,
            import_percussion_sample_pack,
            list_drum_loop_sessions,
            save_drum_loop_session,
            delete_drum_loop_session,
            list_percussion_loops,
            save_percussion_loop,
            delete_percussion_loop,
            list_instrument_sounds,
            save_instrument_sound,
            delete_instrument_sound,
            audition_layered_instrument_sound,
            install_sound_into_kit,
            export_sound_pack,
            import_sound_pack,
            clone_style_to_custom_pattern,
            export_percussion_loop_bundle,
            get_midi_bindings,
            save_midi_binding,
            delete_midi_binding,
            set_midi_learn_mode,
            inspect_song_folder,
            save_song_manifest,
            duplicate_song_bundle,
            generate_section_cues,
            save_setlist_file,
            save_managed_setlist,
            load_setlist_file,
            get_library_config,
            save_library_config,
            ensure_library_root,
            scan_song_library,
            list_managed_setlists,
            get_workbench_config,
            save_workbench_config,
            detect_workbench_tools,
            probe_youtube_url,
            search_youtube_tracks,
            get_ai_harness_info,
            install_cli_symlink,
            start_import_job,
            cancel_import_job,
            analyze_audio_waveform,
            open_in_browser,
            set_live_keep_awake,
            get_live_shield_config,
            save_live_shield_config,
            get_live_shield_status,
            set_live_lock_mode,
            take_pending_open_files,
        ])
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(|app_handle, event| {
            #[cfg(any(target_os = "macos", target_os = "ios"))]
            if let RunEvent::Opened { urls } = &event {
                for url in urls {
                    if let Ok(path) = url.to_file_path() {
                        if is_psalm_stage_file(&path) {
                            let path_str = path.to_string_lossy().to_string();
                            if let Some(state) = app_handle.try_state::<AppState>() {
                                if let Ok(mut guard) = state.pending_open_files.lock() {
                                    guard.push(path_str.clone());
                                }
                            }
                            let _ = app_handle.emit("psalm-stage:open-file", &path_str);
                        }
                    }
                }
            }
            if matches!(event, RunEvent::Exit | RunEvent::ExitRequested { .. }) {
                if let Some(state) = app_handle.try_state::<AppState>() {
                    state.live_shield.deactivate_all();
                    let session_path = state.config_dir.join(STAGE_SESSION_FILENAME);
                    let snap = state.engine.snapshot();
                    let session = StageSessionState::from_snapshot(&snap);
                    let _ = save_stage_session_atomic(&session_path, &session);
                }
            }
        });
}
