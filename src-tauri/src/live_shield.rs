use std::fs;
use std::path::{Path, PathBuf};
use std::process::Child;
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};

pub const LIVE_SHIELD_CONFIG_FILENAME: &str = "live-shield-config.json";

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct LiveShieldOptions {
    pub fullscreen: bool,
    pub isolate_foh_audio: bool,
    pub exclusive_device_lock: bool,
    pub mute_system_alerts: bool,
    pub suppress_notifications: bool,
    pub macos_dnd_on_shortcut: Option<String>,
    pub macos_dnd_off_shortcut: Option<String>,
}

impl Default for LiveShieldOptions {
    fn default() -> Self {
        Self {
            fullscreen: true,
            isolate_foh_audio: true,
            exclusive_device_lock: true,
            mute_system_alerts: true,
            suppress_notifications: true,
            macos_dnd_on_shortcut: None,
            macos_dnd_off_shortcut: None,
        }
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct LiveShieldStatus {
    pub active: bool,
    pub screen_awake: bool,
    pub fullscreen_active: bool,
    pub exclusive_foh_lock: bool,
    pub system_audio_diverted: bool,
    pub diverted_to_device: Option<String>,
    pub system_alerts_muted: bool,
    pub notifications_suppressed: bool,
    pub summary: Vec<String>,
    pub warnings: Vec<String>,
}

pub fn load_live_shield_config(path: &Path) -> LiveShieldOptions {
    let Ok(raw) = fs::read_to_string(path) else {
        return LiveShieldOptions::default();
    };
    serde_json::from_str(&raw).unwrap_or_else(|err| {
        log::warn!("Ignoring malformed live shield config at {:?}: {err}", path);
        LiveShieldOptions::default()
    })
}

pub fn save_live_shield_config_atomic(
    path: &Path,
    config: &LiveShieldOptions,
) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("Failed to create config dir: {e}"))?;
    }
    let json = serde_json::to_string_pretty(config)
        .map_err(|e| format!("Failed to serialize live shield config: {e}"))?;
    let tmp = path.with_extension("json.tmp");
    fs::write(&tmp, json).map_err(|e| format!("Failed to write live shield config: {e}"))?;
    fs::rename(&tmp, path).map_err(|e| format!("Failed to commit live shield config: {e}"))?;
    Ok(())
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct OutputDeviceCandidate {
    pub id: u32,
    pub name: String,
    pub is_builtin: bool,
}

/// Picks the safest non-FoH output device to absorb stray macOS system/browser audio.
/// Priority: built-in speakers -> virtual/null sink -> any other non-FoH output device.
pub(crate) fn pick_fallback_device<'a>(
    candidates: &'a [OutputDeviceCandidate],
    foh_device_id: u32,
) -> Option<&'a OutputDeviceCandidate> {
    let eligible: Vec<&OutputDeviceCandidate> = candidates
        .iter()
        .filter(|d| d.id != foh_device_id)
        .collect();
    if eligible.is_empty() {
        return None;
    }
    if let Some(dev) = eligible.iter().find(|d| d.is_builtin) {
        return Some(*dev);
    }
    if let Some(dev) = eligible.iter().find(|d| {
        let lower = d.name.to_lowercase();
        lower.contains("blackhole")
            || lower.contains("soundflower")
            || lower.contains("background music")
            || lower.contains("virtual")
            || lower.contains("null")
    }) {
        return Some(*dev);
    }
    eligible.into_iter().next()
}

#[derive(Debug, Default)]
struct SavedMuteState {
    device_id: u32,
    element_mutes: Vec<(u32, u32)>,
    element_volumes: Vec<(u32, f32)>,
}

#[derive(Debug, Default)]
struct ShieldRuntimeState {
    active: bool,
    keep_awake_child: Option<Child>,
    changed_fullscreen: bool,
    prev_fullscreen: bool,
    status: LiveShieldStatus,
    #[cfg(target_os = "macos")]
    macos: MacOsSavedState,
    #[cfg(target_os = "linux")]
    linux: LinuxSavedState,
}

#[cfg(target_os = "macos")]
#[derive(Debug, Default)]
struct MacOsSavedState {
    hogged_device_id: Option<u32>,
    prev_default_output: Option<u32>,
    prev_system_output: Option<u32>,
    prev_fallback_mute: Option<SavedMuteState>,
    prev_alert_volume: Option<i32>,
    dnd_on_triggered: bool,
    dnd_off_shortcut: Option<String>,
}

#[cfg(target_os = "linux")]
#[derive(Debug, Default)]
struct LinuxSavedState {
    muted_sink_inputs: Vec<String>,
    prev_gnome_show_banners: Option<String>,
    prev_dunst_paused: Option<bool>,
}

pub struct LiveShield {
    pub config_path: PathBuf,
    config: Mutex<LiveShieldOptions>,
    state: Mutex<ShieldRuntimeState>,
}

impl LiveShield {
    pub fn new(config_dir: &Path) -> Self {
        let config_path = config_dir.join(LIVE_SHIELD_CONFIG_FILENAME);
        let loaded = load_live_shield_config(&config_path);
        Self {
            config_path,
            config: Mutex::new(loaded),
            state: Mutex::new(ShieldRuntimeState::default()),
        }
    }

    pub fn get_config(&self) -> LiveShieldOptions {
        self.config
            .lock()
            .map(|g| g.clone())
            .unwrap_or_default()
    }

    pub fn save_config(&self, options: LiveShieldOptions) -> Result<LiveShieldOptions, String> {
        let normalized = LiveShieldOptions {
            macos_dnd_on_shortcut: normalize_optional_string(options.macos_dnd_on_shortcut),
            macos_dnd_off_shortcut: normalize_optional_string(options.macos_dnd_off_shortcut),
            ..options
        };
        save_live_shield_config_atomic(&self.config_path, &normalized)?;
        if let Ok(mut guard) = self.config.lock() {
            *guard = normalized.clone();
        }
        Ok(normalized)
    }

    pub fn get_status(&self) -> LiveShieldStatus {
        self.state
            .lock()
            .map(|g| g.status.clone())
            .unwrap_or_default()
    }

    pub fn set_keep_awake_only(&self, enabled: bool) -> Result<bool, String> {
        let mut guard = self
            .state
            .lock()
            .map_err(|_| "Live Shield state lock poisoned".to_string())?;
        let active = apply_os_keep_awake(&mut guard.keep_awake_child, enabled)?;
        guard.status.screen_awake = active;
        Ok(active)
    }

    pub fn set_live_lock_mode(
        &self,
        enabled: bool,
        options_override: Option<LiveShieldOptions>,
        active_output_device: Option<&str>,
        app: &AppHandle,
    ) -> Result<LiveShieldStatus, String> {
        if !enabled {
            return Ok(self.deactivate(Some(app)));
        }

        let options = if let Some(opts) = options_override {
            let normalized = LiveShieldOptions {
                macos_dnd_on_shortcut: normalize_optional_string(opts.macos_dnd_on_shortcut),
                macos_dnd_off_shortcut: normalize_optional_string(opts.macos_dnd_off_shortcut),
                ..opts
            };
            let _ = save_live_shield_config_atomic(&self.config_path, &normalized);
            if let Ok(mut cfg) = self.config.lock() {
                *cfg = normalized.clone();
            }
            normalized
        } else {
            self.get_config()
        };

        let mut guard = self
            .state
            .lock()
            .map_err(|_| "Live Shield state lock poisoned".to_string())?;

        // Ensure clean transition if re-enabled while already active.
        if guard.active {
            restore_platform_shields(&mut guard);
        }

        let mut status = LiveShieldStatus {
            active: true,
            ..Default::default()
        };

        // 1. Keep screen awake
        match apply_os_keep_awake(&mut guard.keep_awake_child, true) {
            Ok(awake) => {
                status.screen_awake = awake;
                if awake {
                    status.summary.push("Screen kept awake".to_string());
                }
            }
            Err(err) => {
                status.warnings.push(err);
            }
        }

        // 2. Full screen window
        if options.fullscreen {
            if let Some(window) = app.get_webview_window("main") {
                if !guard.active {
                    guard.prev_fullscreen = window.is_fullscreen().unwrap_or(false);
                }
                match window.set_fullscreen(true) {
                    Ok(()) => {
                        guard.changed_fullscreen = !guard.prev_fullscreen;
                        status.fullscreen_active = true;
                        status.summary.push("Full screen active".to_string());
                    }
                    Err(err) => {
                        status
                            .warnings
                            .push(format!("Could not enter full screen: {err}"));
                    }
                }
            } else {
                status
                    .warnings
                    .push("Main window unavailable for full screen".to_string());
            }
        }

        // 3. OS-specific FoH audio isolation and notification suppression
        #[cfg(target_os = "macos")]
        {
            macos::activate(
                &options,
                active_output_device,
                &mut guard.macos,
                &mut status,
            );
        }

        #[cfg(target_os = "linux")]
        {
            let _ = active_output_device;
            linux::activate(&options, &mut guard.linux, &mut status);
        }

        #[cfg(target_os = "windows")]
        {
            let _ = active_output_device;
            if options.suppress_notifications && status.fullscreen_active {
                status.notifications_suppressed = true;
                status.summary.push(
                    "Full screen active (Windows Do Not Disturb engages when enabled in Settings)"
                        .to_string(),
                );
            }
            if options.isolate_foh_audio {
                status.summary.push(
                    "Windows per-app audio muting is not yet active; mute other apps before service"
                        .to_string(),
                );
            }
        }

        #[cfg(not(any(target_os = "macos", target_os = "linux", target_os = "windows")))]
        {
            let _ = active_output_device;
        }

        guard.active = true;
        guard.status = status.clone();
        Ok(status)
    }

    pub fn deactivate(&self, app: Option<&AppHandle>) -> LiveShieldStatus {
        let mut guard = match self.state.lock() {
            Ok(g) => g,
            Err(poisoned) => poisoned.into_inner(),
        };

        // 1. Restore platform audio/alert/notification shields first.
        restore_platform_shields(&mut guard);

        // 2. Restore fullscreen if Live Lock entered it.
        if guard.changed_fullscreen && !guard.prev_fullscreen {
            if let Some(app_handle) = app {
                if let Some(window) = app_handle.get_webview_window("main") {
                    if let Err(err) = window.set_fullscreen(false) {
                        log::warn!("Failed to exit full screen on Live Lock release: {err}");
                    }
                }
            }
        }
        guard.changed_fullscreen = false;
        guard.prev_fullscreen = false;

        // 3. Release keep-awake assertion.
        if let Err(err) = apply_os_keep_awake(&mut guard.keep_awake_child, false) {
            log::warn!("Failed to release keep-awake on Live Lock release: {err}");
        }

        guard.active = false;
        guard.status = LiveShieldStatus::default();
        guard.status.clone()
    }

    pub fn deactivate_all(&self) {
        let _ = self.deactivate(None);
    }
}

impl Drop for LiveShield {
    fn drop(&mut self) {
        self.deactivate_all();
    }
}

fn normalize_optional_string(value: Option<String>) -> Option<String> {
    value.and_then(|s| {
        let trimmed = s.trim();
        if trimmed.is_empty() {
            None
        } else {
            Some(trimmed.to_string())
        }
    })
}

fn restore_platform_shields(guard: &mut ShieldRuntimeState) {
    #[cfg(target_os = "macos")]
    {
        macos::deactivate(&mut guard.macos);
    }
    #[cfg(target_os = "linux")]
    {
        linux::deactivate(&mut guard.linux);
    }
    #[cfg(not(any(target_os = "macos", target_os = "linux")))]
    {
        let _ = guard;
    }
}

fn apply_os_keep_awake(child_slot: &mut Option<Child>, enabled: bool) -> Result<bool, String> {
    #[cfg(target_os = "macos")]
    {
        use std::process::Command;
        if enabled {
            if let Some(child) = child_slot.as_mut() {
                if matches!(child.try_wait(), Ok(None)) {
                    return Ok(true);
                }
            }
            let pid = std::process::id().to_string();
            let child = Command::new("caffeinate")
                .args(["-d", "-i", "-w", &pid])
                .spawn()
                .map_err(|e| format!("Failed to start caffeinate keep-awake: {e}"))?;
            *child_slot = Some(child);
            return Ok(true);
        } else if let Some(mut child) = child_slot.take() {
            let _ = child.kill();
            let _ = child.wait();
        }
        return Ok(false);
    }

    #[cfg(target_os = "windows")]
    {
        let _ = child_slot;
        const ES_CONTINUOUS: u32 = 0x8000_0000;
        const ES_SYSTEM_REQUIRED: u32 = 0x0000_0001;
        const ES_DISPLAY_REQUIRED: u32 = 0x0000_0002;
        unsafe extern "system" {
            fn SetThreadExecutionState(es_flags: u32) -> u32;
        }
        let flags = if enabled {
            ES_CONTINUOUS | ES_DISPLAY_REQUIRED | ES_SYSTEM_REQUIRED
        } else {
            ES_CONTINUOUS
        };
        unsafe {
            SetThreadExecutionState(flags);
        }
        return Ok(enabled);
    }

    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        let _ = child_slot;
        Ok(enabled)
    }
}

#[cfg(target_os = "macos")]
mod macos {
    use std::ffi::{c_void, CStr};
    use std::mem;
    use std::os::raw::c_char;
    use std::process::Command;
    use std::ptr;
    use std::thread;

    use super::{
        pick_fallback_device, LiveShieldOptions, LiveShieldStatus, MacOsSavedState,
        OutputDeviceCandidate, SavedMuteState,
    };

    type AudioObjectID = u32;
    type AudioObjectPropertySelector = u32;
    type AudioObjectPropertyScope = u32;
    type AudioObjectPropertyElement = u32;
    type OSStatus = i32;
    type CFStringRef = *const c_void;
    type CFStringEncoding = u32;

    const K_AUDIO_HARDWARE_NO_ERROR: OSStatus = 0;
    const K_AUDIO_OBJECT_UNKNOWN: AudioObjectID = 0;
    const K_AUDIO_OBJECT_SYSTEM_OBJECT: AudioObjectID = 1;

    const K_AUDIO_OBJECT_PROPERTY_SCOPE_GLOBAL: AudioObjectPropertyScope =
        u32::from_be_bytes(*b"glob");
    const K_AUDIO_OBJECT_PROPERTY_SCOPE_OUTPUT: AudioObjectPropertyScope =
        u32::from_be_bytes(*b"outp");
    const K_AUDIO_OBJECT_PROPERTY_ELEMENT_MAIN: AudioObjectPropertyElement = 0;

    const K_AUDIO_HARDWARE_PROPERTY_DEVICES: AudioObjectPropertySelector =
        u32::from_be_bytes(*b"dev#");
    const K_AUDIO_HARDWARE_PROPERTY_DEFAULT_OUTPUT_DEVICE: AudioObjectPropertySelector =
        u32::from_be_bytes(*b"dOut");
    const K_AUDIO_HARDWARE_PROPERTY_DEFAULT_SYSTEM_OUTPUT_DEVICE: AudioObjectPropertySelector =
        u32::from_be_bytes(*b"sOut");

    const K_AUDIO_OBJECT_PROPERTY_NAME: AudioObjectPropertySelector =
        u32::from_be_bytes(*b"lnam");
    const K_AUDIO_DEVICE_PROPERTY_STREAM_CONFIGURATION: AudioObjectPropertySelector =
        u32::from_be_bytes(*b"slay");
    const K_AUDIO_DEVICE_PROPERTY_HOG_MODE: AudioObjectPropertySelector =
        u32::from_be_bytes(*b"oink");
    const K_AUDIO_DEVICE_PROPERTY_MUTE: AudioObjectPropertySelector =
        u32::from_be_bytes(*b"mute");
    const K_AUDIO_DEVICE_PROPERTY_VOLUME_SCALAR: AudioObjectPropertySelector =
        u32::from_be_bytes(*b"volm");
    const K_AUDIO_DEVICE_PROPERTY_TRANSPORT_TYPE: AudioObjectPropertySelector =
        u32::from_be_bytes(*b"tran");
    const K_AUDIO_DEVICE_TRANSPORT_TYPE_BUILT_IN: u32 = u32::from_be_bytes(*b"bltn");

    const K_CF_STRING_ENCODING_UTF8: CFStringEncoding = 0x0800_0100;

    #[repr(C)]
    #[derive(Clone, Copy)]
    struct AudioObjectPropertyAddress {
        m_selector: AudioObjectPropertySelector,
        m_scope: AudioObjectPropertyScope,
        m_element: AudioObjectPropertyElement,
    }

    #[repr(C)]
    struct AudioBuffer {
        m_number_channels: u32,
        m_data_byte_size: u32,
        m_data: *mut c_void,
    }

    #[repr(C)]
    struct AudioBufferList {
        m_number_buffers: u32,
        m_buffers: [AudioBuffer; 1],
    }

    #[link(name = "CoreAudio", kind = "framework")]
    unsafe extern "C" {
        fn AudioObjectHasProperty(
            in_object_id: AudioObjectID,
            in_address: *const AudioObjectPropertyAddress,
        ) -> u8;

        fn AudioObjectIsPropertySettable(
            in_object_id: AudioObjectID,
            in_address: *const AudioObjectPropertyAddress,
            out_is_settable: *mut u8,
        ) -> OSStatus;

        fn AudioObjectGetPropertyDataSize(
            in_object_id: AudioObjectID,
            in_address: *const AudioObjectPropertyAddress,
            in_qualifier_data_size: u32,
            in_qualifier_data: *const c_void,
            out_data_size: *mut u32,
        ) -> OSStatus;

        fn AudioObjectGetPropertyData(
            in_object_id: AudioObjectID,
            in_address: *const AudioObjectPropertyAddress,
            in_qualifier_data_size: u32,
            in_qualifier_data: *const c_void,
            io_data_size: *mut u32,
            out_data: *mut c_void,
        ) -> OSStatus;

        fn AudioObjectSetPropertyData(
            in_object_id: AudioObjectID,
            in_address: *const AudioObjectPropertyAddress,
            in_qualifier_data_size: u32,
            in_qualifier_data: *const c_void,
            in_data_size: u32,
            in_data: *const c_void,
        ) -> OSStatus;
    }

    #[link(name = "CoreFoundation", kind = "framework")]
    unsafe extern "C" {
        fn CFStringGetCString(
            the_string: CFStringRef,
            buffer: *mut c_char,
            buffer_size: isize,
            encoding: CFStringEncoding,
        ) -> u8;
        fn CFRelease(cf: *const c_void);
    }

    fn prop_addr(
        selector: AudioObjectPropertySelector,
        scope: AudioObjectPropertyScope,
        element: AudioObjectPropertyElement,
    ) -> AudioObjectPropertyAddress {
        AudioObjectPropertyAddress {
            m_selector: selector,
            m_scope: scope,
            m_element: element,
        }
    }

    fn has_settable_property(
        object_id: AudioObjectID,
        addr: &AudioObjectPropertyAddress,
    ) -> bool {
        unsafe {
            if AudioObjectHasProperty(object_id, addr) == 0 {
                return false;
            }
            let mut settable: u8 = 0;
            let status = AudioObjectIsPropertySettable(object_id, addr, &mut settable);
            status == K_AUDIO_HARDWARE_NO_ERROR && settable != 0
        }
    }

    fn get_u32_property(
        object_id: AudioObjectID,
        addr: &AudioObjectPropertyAddress,
    ) -> Option<u32> {
        let mut value: u32 = 0;
        let mut size = mem::size_of::<u32>() as u32;
        let status = unsafe {
            AudioObjectGetPropertyData(
                object_id,
                addr,
                0,
                ptr::null(),
                &mut size,
                (&mut value as *mut u32).cast(),
            )
        };
        if status == K_AUDIO_HARDWARE_NO_ERROR && size == mem::size_of::<u32>() as u32 {
            Some(value)
        } else {
            None
        }
    }

    fn set_u32_property(
        object_id: AudioObjectID,
        addr: &AudioObjectPropertyAddress,
        value: u32,
    ) -> Result<(), OSStatus> {
        let status = unsafe {
            AudioObjectSetPropertyData(
                object_id,
                addr,
                0,
                ptr::null(),
                mem::size_of::<u32>() as u32,
                (&value as *const u32).cast(),
            )
        };
        if status == K_AUDIO_HARDWARE_NO_ERROR {
            Ok(())
        } else {
            Err(status)
        }
    }

    fn get_f32_property(
        object_id: AudioObjectID,
        addr: &AudioObjectPropertyAddress,
    ) -> Option<f32> {
        let mut value: f32 = 0.0;
        let mut size = mem::size_of::<f32>() as u32;
        let status = unsafe {
            AudioObjectGetPropertyData(
                object_id,
                addr,
                0,
                ptr::null(),
                &mut size,
                (&mut value as *mut f32).cast(),
            )
        };
        if status == K_AUDIO_HARDWARE_NO_ERROR && size == mem::size_of::<f32>() as u32 {
            Some(value)
        } else {
            None
        }
    }

    fn set_f32_property(
        object_id: AudioObjectID,
        addr: &AudioObjectPropertyAddress,
        value: f32,
    ) -> Result<(), OSStatus> {
        let status = unsafe {
            AudioObjectSetPropertyData(
                object_id,
                addr,
                0,
                ptr::null(),
                mem::size_of::<f32>() as u32,
                (&value as *const f32).cast(),
            )
        };
        if status == K_AUDIO_HARDWARE_NO_ERROR {
            Ok(())
        } else {
            Err(status)
        }
    }

    fn get_device_name(device_id: AudioObjectID) -> Option<String> {
        let addr = prop_addr(
            K_AUDIO_OBJECT_PROPERTY_NAME,
            K_AUDIO_OBJECT_PROPERTY_SCOPE_GLOBAL,
            K_AUDIO_OBJECT_PROPERTY_ELEMENT_MAIN,
        );
        let mut name_ref: CFStringRef = ptr::null();
        let mut size = mem::size_of::<CFStringRef>() as u32;
        let status = unsafe {
            AudioObjectGetPropertyData(
                device_id,
                &addr,
                0,
                ptr::null(),
                &mut size,
                (&mut name_ref as *mut CFStringRef).cast(),
            )
        };
        if status != K_AUDIO_HARDWARE_NO_ERROR || name_ref.is_null() {
            return None;
        }
        let mut buf = [0 as c_char; 512];
        let ok = unsafe {
            CFStringGetCString(
                name_ref,
                buf.as_mut_ptr(),
                buf.len() as isize,
                K_CF_STRING_ENCODING_UTF8,
            )
        };
        unsafe {
            CFRelease(name_ref);
        }
        if ok == 0 {
            return None;
        }
        let name = unsafe { CStr::from_ptr(buf.as_ptr()) }
            .to_string_lossy()
            .into_owned();
        Some(name)
    }

    fn get_output_channel_count(device_id: AudioObjectID) -> u32 {
        let addr = prop_addr(
            K_AUDIO_DEVICE_PROPERTY_STREAM_CONFIGURATION,
            K_AUDIO_OBJECT_PROPERTY_SCOPE_OUTPUT,
            K_AUDIO_OBJECT_PROPERTY_ELEMENT_MAIN,
        );
        let mut size: u32 = 0;
        let status = unsafe {
            AudioObjectGetPropertyDataSize(device_id, &addr, 0, ptr::null(), &mut size)
        };
        if status != K_AUDIO_HARDWARE_NO_ERROR || size < mem::size_of::<u32>() as u32 {
            return 0;
        }
        let mut raw = vec![0u8; size as usize];
        let status = unsafe {
            AudioObjectGetPropertyData(
                device_id,
                &addr,
                0,
                ptr::null(),
                &mut size,
                raw.as_mut_ptr().cast(),
            )
        };
        if status != K_AUDIO_HARDWARE_NO_ERROR {
            return 0;
        }
        let buffer_list = raw.as_ptr().cast::<AudioBufferList>();
        let num_buffers = unsafe { (*buffer_list).m_number_buffers as usize };
        if num_buffers == 0 {
            return 0;
        }
        let buffers_ptr = unsafe { (*buffer_list).m_buffers.as_ptr() };
        let mut total = 0u32;
        for i in 0..num_buffers {
            let needed = mem::size_of::<u32>() + (i + 1) * mem::size_of::<AudioBuffer>();
            if needed > raw.len() {
                break;
            }
            total += unsafe { (*buffers_ptr.add(i)).m_number_channels };
        }
        total
    }

    pub(crate) fn enumerate_output_devices() -> Vec<OutputDeviceCandidate> {
        let addr = prop_addr(
            K_AUDIO_HARDWARE_PROPERTY_DEVICES,
            K_AUDIO_OBJECT_PROPERTY_SCOPE_GLOBAL,
            K_AUDIO_OBJECT_PROPERTY_ELEMENT_MAIN,
        );
        let mut size: u32 = 0;
        let status = unsafe {
            AudioObjectGetPropertyDataSize(
                K_AUDIO_OBJECT_SYSTEM_OBJECT,
                &addr,
                0,
                ptr::null(),
                &mut size,
            )
        };
        if status != K_AUDIO_HARDWARE_NO_ERROR || size == 0 {
            return Vec::new();
        }
        let count = size as usize / mem::size_of::<AudioObjectID>();
        let mut ids = vec![0u32; count];
        let status = unsafe {
            AudioObjectGetPropertyData(
                K_AUDIO_OBJECT_SYSTEM_OBJECT,
                &addr,
                0,
                ptr::null(),
                &mut size,
                ids.as_mut_ptr().cast(),
            )
        };
        if status != K_AUDIO_HARDWARE_NO_ERROR {
            return Vec::new();
        }

        let transport_addr = prop_addr(
            K_AUDIO_DEVICE_PROPERTY_TRANSPORT_TYPE,
            K_AUDIO_OBJECT_PROPERTY_SCOPE_GLOBAL,
            K_AUDIO_OBJECT_PROPERTY_ELEMENT_MAIN,
        );

        let mut out = Vec::new();
        for id in ids {
            if get_output_channel_count(id) == 0 {
                continue;
            }
            let Some(name) = get_device_name(id) else {
                continue;
            };
            let is_builtin = get_u32_property(id, &transport_addr)
                == Some(K_AUDIO_DEVICE_TRANSPORT_TYPE_BUILT_IN);
            out.push(OutputDeviceCandidate {
                id,
                name,
                is_builtin,
            });
        }
        out
    }

    fn get_default_output_id(selector: AudioObjectPropertySelector) -> Option<AudioObjectID> {
        let addr = prop_addr(
            selector,
            K_AUDIO_OBJECT_PROPERTY_SCOPE_GLOBAL,
            K_AUDIO_OBJECT_PROPERTY_ELEMENT_MAIN,
        );
        let id = get_u32_property(K_AUDIO_OBJECT_SYSTEM_OBJECT, &addr)?;
        if id == K_AUDIO_OBJECT_UNKNOWN {
            None
        } else {
            Some(id)
        }
    }

    fn set_default_output_id(
        selector: AudioObjectPropertySelector,
        device_id: AudioObjectID,
    ) -> Result<(), OSStatus> {
        let addr = prop_addr(
            selector,
            K_AUDIO_OBJECT_PROPERTY_SCOPE_GLOBAL,
            K_AUDIO_OBJECT_PROPERTY_ELEMENT_MAIN,
        );
        set_u32_property(K_AUDIO_OBJECT_SYSTEM_OBJECT, &addr, device_id)
    }

    fn save_and_mute_device(device_id: AudioObjectID) -> Option<SavedMuteState> {
        let mut saved = SavedMuteState {
            device_id,
            element_mutes: Vec::new(),
            element_volumes: Vec::new(),
        };

        // Prefer device-level mute on main element 0.
        let main_mute = prop_addr(
            K_AUDIO_DEVICE_PROPERTY_MUTE,
            K_AUDIO_OBJECT_PROPERTY_SCOPE_OUTPUT,
            0,
        );
        if has_settable_property(device_id, &main_mute) {
            if let Some(prev) = get_u32_property(device_id, &main_mute) {
                saved.element_mutes.push((0, prev));
                let _ = set_u32_property(device_id, &main_mute, 1);
                return Some(saved);
            }
        }

        // Fall back to stereo channel elements 1 and 2 mute.
        for el in [1u32, 2u32] {
            let ch_mute = prop_addr(
                K_AUDIO_DEVICE_PROPERTY_MUTE,
                K_AUDIO_OBJECT_PROPERTY_SCOPE_OUTPUT,
                el,
            );
            if has_settable_property(device_id, &ch_mute) {
                if let Some(prev) = get_u32_property(device_id, &ch_mute) {
                    saved.element_mutes.push((el, prev));
                    let _ = set_u32_property(device_id, &ch_mute, 1);
                }
            }
        }
        if !saved.element_mutes.is_empty() {
            return Some(saved);
        }

        // Fall back to volume scalar 0.0 when mute controls are absent.
        for el in [0u32, 1u32, 2u32] {
            let vol = prop_addr(
                K_AUDIO_DEVICE_PROPERTY_VOLUME_SCALAR,
                K_AUDIO_OBJECT_PROPERTY_SCOPE_OUTPUT,
                el,
            );
            if has_settable_property(device_id, &vol) {
                if let Some(prev) = get_f32_property(device_id, &vol) {
                    saved.element_volumes.push((el, prev));
                    let _ = set_f32_property(device_id, &vol, 0.0);
                    if el == 0 {
                        break;
                    }
                }
            }
        }

        if saved.element_volumes.is_empty() {
            None
        } else {
            Some(saved)
        }
    }

    fn restore_device_mute(saved: &SavedMuteState) {
        for &(el, prev_mute) in &saved.element_mutes {
            let addr = prop_addr(
                K_AUDIO_DEVICE_PROPERTY_MUTE,
                K_AUDIO_OBJECT_PROPERTY_SCOPE_OUTPUT,
                el,
            );
            if let Err(status) = set_u32_property(saved.device_id, &addr, prev_mute) {
                log::warn!("Failed to restore mute on CoreAudio device {}: OSStatus {status}", saved.device_id);
            }
        }
        for &(el, prev_vol) in &saved.element_volumes {
            let addr = prop_addr(
                K_AUDIO_DEVICE_PROPERTY_VOLUME_SCALAR,
                K_AUDIO_OBJECT_PROPERTY_SCOPE_OUTPUT,
                el,
            );
            if let Err(status) = set_f32_property(saved.device_id, &addr, prev_vol) {
                log::warn!("Failed to restore volume on CoreAudio device {}: OSStatus {status}", saved.device_id);
            }
        }
    }

    pub(crate) fn get_hog_mode_pid(device_id: AudioObjectID) -> Option<i32> {
        let addr = prop_addr(
            K_AUDIO_DEVICE_PROPERTY_HOG_MODE,
            K_AUDIO_OBJECT_PROPERTY_SCOPE_GLOBAL,
            K_AUDIO_OBJECT_PROPERTY_ELEMENT_MAIN,
        );
        unsafe {
            if AudioObjectHasProperty(device_id, &addr) == 0 {
                return None;
            }
        }
        let mut pid: i32 = -1;
        let mut size = mem::size_of::<i32>() as u32;
        let status = unsafe {
            AudioObjectGetPropertyData(
                device_id,
                &addr,
                0,
                ptr::null(),
                &mut size,
                (&mut pid as *mut i32).cast(),
            )
        };
        if status == K_AUDIO_HARDWARE_NO_ERROR && size == mem::size_of::<i32>() as u32 {
            Some(pid)
        } else {
            None
        }
    }

    /// Acquires exclusive CoreAudio Hog Mode ownership on `device_id`.
    /// IMPORTANT: Apple's `kAudioDevicePropertyHogMode` ignores the passed value and TOGGLES
    /// between -1 (free) and getpid() (owned). Always read current owner first.
    pub(crate) fn acquire_hog_mode(device_id: AudioObjectID) -> Result<bool, String> {
        let addr = prop_addr(
            K_AUDIO_DEVICE_PROPERTY_HOG_MODE,
            K_AUDIO_OBJECT_PROPERTY_SCOPE_GLOBAL,
            K_AUDIO_OBJECT_PROPERTY_ELEMENT_MAIN,
        );
        if !has_settable_property(device_id, &addr) {
            return Ok(false);
        }
        let my_pid = std::process::id() as i32;
        let current_pid = get_hog_mode_pid(device_id).unwrap_or(-1);
        if current_pid == my_pid {
            return Ok(true);
        }
        if current_pid > 0 && current_pid != my_pid {
            return Err(format!(
                "Another process (PID {current_pid}) holds exclusive access to this audio device"
            ));
        }
        let mut pid_arg: i32 = my_pid;
        let status = unsafe {
            AudioObjectSetPropertyData(
                device_id,
                &addr,
                0,
                ptr::null(),
                mem::size_of::<i32>() as u32,
                (&mut pid_arg as *mut i32).cast(),
            )
        };
        if status != K_AUDIO_HARDWARE_NO_ERROR {
            return Err(format!("CoreAudio Hog Mode failed (OSStatus {status})"));
        }
        let confirmed = get_hog_mode_pid(device_id).unwrap_or(pid_arg);
        Ok(confirmed == my_pid)
    }

    /// Releases CoreAudio Hog Mode ownership only if this process currently owns it.
    pub(crate) fn release_hog_mode(device_id: AudioObjectID) {
        let my_pid = std::process::id() as i32;
        if get_hog_mode_pid(device_id) != Some(my_pid) {
            return;
        }
        let addr = prop_addr(
            K_AUDIO_DEVICE_PROPERTY_HOG_MODE,
            K_AUDIO_OBJECT_PROPERTY_SCOPE_GLOBAL,
            K_AUDIO_OBJECT_PROPERTY_ELEMENT_MAIN,
        );
        let mut pid_arg: i32 = -1;
        let status = unsafe {
            AudioObjectSetPropertyData(
                device_id,
                &addr,
                0,
                ptr::null(),
                mem::size_of::<i32>() as u32,
                (&mut pid_arg as *mut i32).cast(),
            )
        };
        if status != K_AUDIO_HARDWARE_NO_ERROR {
            log::warn!("Failed to release CoreAudio Hog Mode on device {device_id}: OSStatus {status}");
        }
    }

    fn read_alert_volume() -> Option<i32> {
        let output = Command::new("osascript")
            .args(["-e", "alert volume of (get volume settings)"])
            .output()
            .ok()?;
        if !output.status.success() {
            return None;
        }
        let text = String::from_utf8_lossy(&output.stdout);
        text.trim().parse::<i32>().ok()
    }

    fn set_alert_volume(volume: i32) -> Result<(), String> {
        let clamped = volume.clamp(0, 100);
        let script = format!("set volume alert volume {clamped}");
        let status = Command::new("osascript")
            .args(["-e", &script])
            .status()
            .map_err(|e| format!("osascript failed: {e}"))?;
        if status.success() {
            Ok(())
        } else {
            Err("osascript returned non-zero status while setting alert volume".to_string())
        }
    }

    fn trigger_shortcut_async(name: &str) {
        let shortcut_name = name.to_string();
        let _ = thread::Builder::new()
            .name("psalm-macos-shortcut".into())
            .spawn(move || {
                if let Err(err) = Command::new("shortcuts")
                    .args(["run", &shortcut_name])
                    .status()
                {
                    log::warn!("Failed to run macOS Shortcut '{shortcut_name}': {err}");
                }
            });
    }

    pub(super) fn activate(
        options: &LiveShieldOptions,
        active_output_device: Option<&str>,
        saved: &mut MacOsSavedState,
        status: &mut LiveShieldStatus,
    ) {
        // Layer 1: Silence macOS system alert volume.
        if options.mute_system_alerts {
            if let Some(prev) = read_alert_volume() {
                if set_alert_volume(0).is_ok() {
                    saved.prev_alert_volume = Some(prev);
                    status.system_alerts_muted = true;
                    status.summary.push("System alerts muted".to_string());
                } else {
                    status
                        .warnings
                        .push("Could not mute macOS system alert volume".to_string());
                }
            }
        }

        // Layer 2 & 3: Divert macOS default/system outputs + exclusive CoreAudio Hog Mode lock.
        if options.isolate_foh_audio {
            let devices = enumerate_output_devices();
            let current_default =
                get_default_output_id(K_AUDIO_HARDWARE_PROPERTY_DEFAULT_OUTPUT_DEVICE);
            let foh_device_id = active_output_device
                .and_then(|target| {
                    let trimmed = target.trim();
                    if trimmed.is_empty() {
                        None
                    } else {
                        devices
                            .iter()
                            .find(|d| d.name == trimmed)
                            .map(|d| d.id)
                    }
                })
                .or(current_default);

            if let Some(foh_id) = foh_device_id {
                // Layer 2: Divert system & browser default outputs to muted fallback device.
                if let Some(fallback) = pick_fallback_device(&devices, foh_id) {
                    let prev_default = current_default;
                    let prev_system =
                        get_default_output_id(K_AUDIO_HARDWARE_PROPERTY_DEFAULT_SYSTEM_OUTPUT_DEVICE);
                    // Mute fallback FIRST so zero audio can leak during the switch.
                    let saved_mute = save_and_mute_device(fallback.id);
                    let default_ok = set_default_output_id(
                        K_AUDIO_HARDWARE_PROPERTY_DEFAULT_OUTPUT_DEVICE,
                        fallback.id,
                    )
                    .is_ok();
                    let system_ok = set_default_output_id(
                        K_AUDIO_HARDWARE_PROPERTY_DEFAULT_SYSTEM_OUTPUT_DEVICE,
                        fallback.id,
                    )
                    .is_ok();

                    if default_ok || system_ok {
                        if default_ok {
                            saved.prev_default_output = prev_default;
                        }
                        if system_ok {
                            saved.prev_system_output = prev_system;
                        }
                        saved.prev_fallback_mute = saved_mute;
                        status.system_audio_diverted = true;
                        status.diverted_to_device = Some(fallback.name.clone());
                        status.summary.push(format!(
                            "System audio diverted to muted {}",
                            fallback.name
                        ));
                    } else if let Some(m) = saved_mute {
                        restore_device_mute(&m);
                    }
                }

                // Layer 3: CoreAudio exclusive hardware lock (Hog Mode) on FoH interface.
                if options.exclusive_device_lock {
                    match acquire_hog_mode(foh_id) {
                        Ok(true) => {
                            saved.hogged_device_id = Some(foh_id);
                            status.exclusive_foh_lock = true;
                            status
                                .summary
                                .push("Exclusive CoreAudio FoH lock active".to_string());
                        }
                        Ok(false) => {
                            // Device driver does not expose settable Hog Mode.
                        }
                        Err(err) => {
                            status.warnings.push(err);
                        }
                    }
                }
            }

            if !status.exclusive_foh_lock && !status.system_audio_diverted {
                status.warnings.push(
                    "Connect a dedicated audio interface (or install a virtual sink like BlackHole) for full FoH isolation from browser and notification audio.".to_string(),
                );
            }
        }

        // Layer 4: Notification / Focus suppression.
        if options.suppress_notifications {
            if let Some(ref on_shortcut) = options.macos_dnd_on_shortcut {
                saved.dnd_on_triggered = true;
                saved.dnd_off_shortcut = options.macos_dnd_off_shortcut.clone();
                trigger_shortcut_async(on_shortcut);
                status.notifications_suppressed = true;
                status
                    .summary
                    .push(format!("Focus shortcut triggered: {on_shortcut}"));
            } else if status.fullscreen_active {
                status.notifications_suppressed = true;
                status.summary.push(
                    "Full screen active (tip: link Do Not Disturb to Psalm Stage in System Settings -> Focus)"
                        .to_string(),
                );
            }
        }
    }

    pub(super) fn deactivate(saved: &mut MacOsSavedState) {
        // Release exclusive FoH lock first.
        if let Some(hogged_id) = saved.hogged_device_id.take() {
            release_hog_mode(hogged_id);
        }

        // Restore macOS default & system outputs BEFORE unmuting fallback device.
        if let Some(prev_default) = saved.prev_default_output.take() {
            if let Err(status) = set_default_output_id(
                K_AUDIO_HARDWARE_PROPERTY_DEFAULT_OUTPUT_DEVICE,
                prev_default,
            ) {
                log::warn!("Failed to restore default output device {prev_default}: OSStatus {status}");
            }
        }
        if let Some(prev_system) = saved.prev_system_output.take() {
            if let Err(status) = set_default_output_id(
                K_AUDIO_HARDWARE_PROPERTY_DEFAULT_SYSTEM_OUTPUT_DEVICE,
                prev_system,
            ) {
                log::warn!("Failed to restore default system output device {prev_system}: OSStatus {status}");
            }
        }
        if let Some(mute_state) = saved.prev_fallback_mute.take() {
            restore_device_mute(&mute_state);
        }

        // Restore macOS system alert volume.
        if let Some(prev_vol) = saved.prev_alert_volume.take() {
            if let Err(err) = set_alert_volume(prev_vol) {
                log::warn!("Failed to restore macOS alert volume to {prev_vol}: {err}");
            }
        }

        // Trigger Focus off shortcut if configured and we ran the on shortcut.
        if saved.dnd_on_triggered {
            saved.dnd_on_triggered = false;
            if let Some(off_shortcut) = saved.dnd_off_shortcut.take() {
                trigger_shortcut_async(&off_shortcut);
            }
        } else {
            saved.dnd_off_shortcut = None;
        }
    }
}

#[cfg(target_os = "linux")]
mod linux {
    use std::process::Command;

    use super::{LinuxSavedState, LiveShieldOptions, LiveShieldStatus};

    pub(super) fn activate(
        options: &LiveShieldOptions,
        saved: &mut LinuxSavedState,
        status: &mut LiveShieldStatus,
    ) {
        if options.isolate_foh_audio {
            let my_pid = std::process::id().to_string();
            if let Ok(output) = Command::new("pactl").args(["list", "sink-inputs"]).output() {
                if output.status.success() {
                    let stdout = String::from_utf8_lossy(&output.stdout);
                    let mut current_id: Option<String> = None;
                    let mut current_muted = false;
                    let mut current_pid: Option<String> = None;

                    let flush = |id: &Option<String>,
                                 muted: bool,
                                 pid: &Option<String>,
                                 saved: &mut LinuxSavedState| {
                        if let Some(sink_id) = id {
                            if !muted && pid.as_deref() != Some(my_pid.as_str()) {
                                let ok = Command::new("pactl")
                                    .args(["set-sink-input-mute", sink_id, "1"])
                                    .status()
                                    .map(|s| s.success())
                                    .unwrap_or(false);
                                if ok {
                                    saved.muted_sink_inputs.push(sink_id.clone());
                                }
                            }
                        }
                    };

                    for line in stdout.lines() {
                        let trimmed = line.trim();
                        if let Some(rest) = trimmed.strip_prefix("Sink Input #") {
                            flush(&current_id, current_muted, &current_pid, saved);
                            current_id = Some(rest.trim().to_string());
                            current_muted = false;
                            current_pid = None;
                        } else if let Some(rest) = trimmed.strip_prefix("Mute:") {
                            current_muted = rest.trim().eq_ignore_ascii_case("yes");
                        } else if let Some(rest) = trimmed.strip_prefix("application.process.id =") {
                            current_pid = Some(rest.trim().trim_matches('"').to_string());
                        }
                    }
                    flush(&current_id, current_muted, &current_pid, saved);

                    if !saved.muted_sink_inputs.is_empty() {
                        status.system_audio_diverted = true;
                        status.summary.push(format!(
                            "Muted {} background audio stream(s)",
                            saved.muted_sink_inputs.len()
                        ));
                    }
                }
            }
        }

        if options.suppress_notifications {
            if let Ok(output) = Command::new("gsettings")
                .args(["get", "org.gnome.desktop.notifications", "show-banners"])
                .output()
            {
                if output.status.success() {
                    let prev = String::from_utf8_lossy(&output.stdout).trim().to_string();
                    let ok = Command::new("gsettings")
                        .args([
                            "set",
                            "org.gnome.desktop.notifications",
                            "show-banners",
                            "false",
                        ])
                        .status()
                        .map(|s| s.success())
                        .unwrap_or(false);
                    if ok {
                        saved.prev_gnome_show_banners = Some(prev);
                        status.notifications_suppressed = true;
                        status
                            .summary
                            .push("GNOME notification banners paused".to_string());
                        return;
                    }
                }
            }
            if let Ok(output) = Command::new("dunstctl").args(["is-paused"]).output() {
                if output.status.success() {
                    let was_paused = String::from_utf8_lossy(&output.stdout)
                        .trim()
                        .eq_ignore_ascii_case("true");
                    let ok = Command::new("dunstctl")
                        .args(["set-paused", "true"])
                        .status()
                        .map(|s| s.success())
                        .unwrap_or(false);
                    if ok {
                        saved.prev_dunst_paused = Some(was_paused);
                        status.notifications_suppressed = true;
                        status.summary.push("dunst notifications paused".to_string());
                    }
                }
            }
        }
    }

    pub(super) fn deactivate(saved: &mut LinuxSavedState) {
        for sink_id in saved.muted_sink_inputs.drain(..) {
            let _ = Command::new("pactl")
                .args(["set-sink-input-mute", &sink_id, "0"])
                .status();
        }
        if let Some(prev) = saved.prev_gnome_show_banners.take() {
            let _ = Command::new("gsettings")
                .args([
                    "set",
                    "org.gnome.desktop.notifications",
                    "show-banners",
                    &prev,
                ])
                .status();
        }
        if let Some(was_paused) = saved.prev_dunst_paused.take() {
            let val = if was_paused { "true" } else { "false" };
            let _ = Command::new("dunstctl").args(["set-paused", val]).status();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_live_shield_config_default_and_roundtrip() {
        let defaults = LiveShieldOptions::default();
        assert!(defaults.fullscreen);
        assert!(defaults.isolate_foh_audio);
        assert!(defaults.exclusive_device_lock);
        assert!(defaults.mute_system_alerts);
        assert!(defaults.suppress_notifications);
        assert_eq!(defaults.macos_dnd_on_shortcut, None);
        assert_eq!(defaults.macos_dnd_off_shortcut, None);

        let dir = std::env::temp_dir().join(format!(
            "psalm_stage_live_shield_test_{}_{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let path = dir.join(LIVE_SHIELD_CONFIG_FILENAME);

        let custom = LiveShieldOptions {
            fullscreen: true,
            isolate_foh_audio: true,
            exclusive_device_lock: false,
            mute_system_alerts: true,
            suppress_notifications: true,
            macos_dnd_on_shortcut: Some("Stage DND On".to_string()),
            macos_dnd_off_shortcut: Some("Stage DND Off".to_string()),
        };

        save_live_shield_config_atomic(&path, &custom).expect("save live shield config");
        let loaded = load_live_shield_config(&path);
        assert_eq!(loaded, custom);

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_pick_fallback_device_priority() {
        let foh = OutputDeviceCandidate {
            id: 1,
            name: "Focusrite Scarlett 4i4 USB".to_string(),
            is_builtin: false,
        };
        let other = OutputDeviceCandidate {
            id: 2,
            name: "HDMI Display".to_string(),
            is_builtin: false,
        };
        let virtual_sink = OutputDeviceCandidate {
            id: 3,
            name: "BlackHole 2ch".to_string(),
            is_builtin: false,
        };
        let builtin = OutputDeviceCandidate {
            id: 4,
            name: "MacBook Pro Speakers".to_string(),
            is_builtin: true,
        };

        assert_eq!(pick_fallback_device(&[foh.clone()], 1), None);
        assert_eq!(
            pick_fallback_device(&[foh.clone(), other.clone(), virtual_sink.clone(), builtin.clone()], 1),
            Some(&builtin)
        );
        assert_eq!(
            pick_fallback_device(&[foh.clone(), other.clone(), virtual_sink.clone()], 1),
            Some(&virtual_sink)
        );
        assert_eq!(
            pick_fallback_device(&[foh, other.clone()], 1),
            Some(&other)
        );
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn test_macos_enumerate_and_hog_mode_with_cpal_stream() {
        use std::sync::atomic::{AtomicUsize, Ordering};
        use std::sync::Arc;
        use std::time::Duration;

        use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};

        let devices = macos::enumerate_output_devices();
        // Should never panic even on headless CI with zero audio devices.
        let Some(first) = devices.first() else {
            return;
        };
        let initial_pid = macos::get_hog_mode_pid(first.id);
        if initial_pid != Some(-1) {
            return;
        }

        // Start a live silent cpal output stream on the same device if available.
        let host = cpal::default_host();
        let callback_hits = Arc::new(AtomicUsize::new(0));
        let _stream = host.output_devices().ok().and_then(|mut devs| {
            let dev = devs.find(|d| d.name().ok().as_deref() == Some(first.name.as_str()))?;
            let cfg = dev.default_output_config().ok()?;
            let hits = Arc::clone(&callback_hits);
            let stream = dev
                .build_output_stream(
                    &cfg.into(),
                    move |data: &mut [f32], _| {
                        hits.fetch_add(1, Ordering::Relaxed);
                        for sample in data.iter_mut() {
                            *sample = 0.0;
                        }
                    },
                    |_err| {},
                    None,
                )
                .ok()?;
            stream.play().ok()?;
            Some(stream)
        });

        let acquired = macos::acquire_hog_mode(first.id).expect("acquire hog mode");
        if acquired {
            let my_pid = std::process::id() as i32;
            assert_eq!(macos::get_hog_mode_pid(first.id), Some(my_pid));

            if _stream.is_some() {
                let before = callback_hits.load(Ordering::Relaxed);
                std::thread::sleep(Duration::from_millis(120));
                let after = callback_hits.load(Ordering::Relaxed);
                assert!(
                    after > before,
                    "cpal output callback should continue running while our PID holds hog mode (before={before}, after={after})"
                );
            }

            macos::release_hog_mode(first.id);
            assert_eq!(macos::get_hog_mode_pid(first.id), Some(-1));
        }
    }
}
