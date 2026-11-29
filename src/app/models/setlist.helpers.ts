import {
  defaultLoopSections,
  defaultPercussionChannels,
  PERCUSSION_STYLE_OPTIONS,
  SERVICE_SECTION_PRESETS,
  type CustomPercussionPattern,
  type DrumLoopSessionPreset,
  type EngineSnapshot,
  type LoopSectionDef,
  type PercussionLockConfig,
  type PercussionStyle,
  type ServiceSectionKind,
  type SetlistBatchPatch,
  type SetlistItemSnapshot,
  type SetlistManifest,
  type SetlistSection,
} from './engine.models';
import { cloneCustomPattern } from './loop-pattern.helpers';

export interface SetlistBucket {
  id: string;
  section: SetlistSection | null;
  items: SetlistItemSnapshot[];
}

export type SetlistStarterTemplate = 'blank' | 'sunday-service';

export const SUNDAY_SERVICE_SECTION_KINDS: ServiceSectionKind[] = [
  'Praise',
  'Worship',
  'Sermonic',
  'Sermon',
  'Ministry',
  'Offering',
];

/** Builds missing standard Sunday service sections (`Praise`, `Worship`, `Sermonic`, `Sermon`, `Ministry`, `Offering`). */
export function buildSundayServiceSections(existing: SetlistSection[] = []): SetlistSection[] {
  const sections = existing.map((s) => ({ ...s }));
  const existingKinds = new Set(sections.map((s) => s.kind));
  for (const kind of SUNDAY_SERVICE_SECTION_KINDS) {
    if (!existingKinds.has(kind)) {
      sections.push(buildNewSection(kind, sections));
      existingKinds.add(kind);
    }
  }
  return sections;
}

/** Computes the canonical 0-based slot index to insert a song into `targetSectionId`. */
export function computeSectionInsertSlot(
  sections: SetlistSection[],
  items: SetlistItemSnapshot[],
  targetSectionId: string | null,
): number {
  if (!targetSectionId) return items.length;
  const targetSecIdx = sections.findIndex((s) => s.id === targetSectionId);
  if (targetSecIdx < 0) return items.length;

  let lastInTarget = -1;
  for (let i = 0; i < items.length; i++) {
    if (items[i].section_id === targetSectionId) {
      lastInTarget = i;
    }
  }
  if (lastInTarget >= 0) {
    return lastInTarget + 1;
  }

  const laterIds = new Set(sections.slice(targetSecIdx + 1).map((s) => s.id));
  const firstLater = items.findIndex((it) => it.section_id && laterIds.has(it.section_id));
  if (firstLater >= 0) {
    return firstLater;
  }
  return items.length;
}

export function buildSetlistBuckets(
  sections: SetlistSection[],
  items: SetlistItemSnapshot[],
): SetlistBucket[] {
  if (sections.length === 0) {
    return items.length > 0 ? [{ id: '__all__', section: null, items }] : [];
  }

  const sectionIds = new Set(sections.map((s) => s.id));
  const buckets: SetlistBucket[] = sections.map((section) => ({
    id: section.id,
    section,
    items: items.filter((item) => item.section_id === section.id),
  }));

  const unsectioned = items.filter(
    (item) => !item.section_id || !sectionIds.has(item.section_id),
  );
  if (unsectioned.length > 0) {
    buckets.push({
      id: '__unsectioned__',
      section: null,
      items: unsectioned,
    });
  }

  return buckets;
}

export function buildNewSection(
  kind: ServiceSectionKind,
  existing: SetlistSection[],
  customName?: string,
): SetlistSection {
  const preset =
    SERVICE_SECTION_PRESETS.find((p) => p.kind === kind) ?? SERVICE_SECTION_PRESETS[0];
  const baseName = customName?.trim() || preset.label;
  const slugBase = baseName
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '') || 'section';
  let id = `sec-${slugBase}`;
  let suffix = 2;
  const taken = new Set(existing.map((s) => s.id));
  while (taken.has(id)) {
    id = `sec-${slugBase}-${suffix++}`;
  }
  return {
    id,
    name: baseName,
    kind,
    color: preset.color,
    collapsed: false,
    note: null,
  };
}

export function toggleMultiSelectSlot(
  current: number[],
  anchor: number | null,
  slot: number,
  shiftKey: boolean,
  orderedSlots: number[],
): { nextSelected: number[]; nextAnchor: number } {
  const selected = new Set(current);
  if (shiftKey && anchor !== null) {
    const startIdx = orderedSlots.indexOf(anchor);
    const endIdx = orderedSlots.indexOf(slot);
    if (startIdx >= 0 && endIdx >= 0) {
      const [lo, hi] = startIdx <= endIdx ? [startIdx, endIdx] : [endIdx, startIdx];
      for (let i = lo; i <= hi; i++) {
        selected.add(orderedSlots[i]);
      }
      return {
        nextSelected: Array.from(selected).sort((a, b) => a - b),
        nextAnchor: slot,
      };
    }
  }

  if (selected.has(slot)) {
    selected.delete(slot);
  } else {
    selected.add(slot);
  }
  return {
    nextSelected: Array.from(selected).sort((a, b) => a - b),
    nextAnchor: slot,
  };
}

export function computeCrossBucketMove(
  fromSlot: number,
  targetBucket: SetlistBucket,
  targetLocalIndex: number,
  allItems: SetlistItemSnapshot[],
  allSections?: SetlistSection[],
): { toSlot: number; sectionId: string | null } {
  const targetSectionId = targetBucket.section?.id ?? null;
  const otherItems = targetBucket.items.filter((it) => it.slot !== fromSlot);
  if (otherItems.length === 0) {
    if (allSections && targetSectionId) {
      const remaining = allItems.filter((it) => it.slot !== fromSlot);
      const insertAt = computeSectionInsertSlot(allSections, remaining, targetSectionId);
      const maxSlot = Math.max(0, allItems.length - 1);
      return {
        toSlot: Math.max(0, Math.min(maxSlot, insertAt)),
        sectionId: targetSectionId,
      };
    }
    return { toSlot: fromSlot, sectionId: targetSectionId };
  }
  const clampedIdx = Math.max(0, Math.min(otherItems.length, targetLocalIndex));
  let desiredGlobalSlot: number;
  if (clampedIdx < otherItems.length) {
    const anchorSlot = otherItems[clampedIdx].slot;
    desiredGlobalSlot = fromSlot < anchorSlot ? anchorSlot - 1 : anchorSlot;
  } else {
    const lastAnchor = otherItems[otherItems.length - 1].slot;
    desiredGlobalSlot = fromSlot < lastAnchor ? lastAnchor : lastAnchor + 1;
  }
  const maxSlot = Math.max(0, allItems.length - 1);
  return {
    toSlot: Math.max(0, Math.min(maxSlot, desiredGlobalSlot)),
    sectionId: targetSectionId,
  };
}

export function resolveBatchTargetSlots(
  selectedSlots: number[],
  editedSlot: number,
  itemCount: number,
): number[] | null {
  if (selectedSlots.length <= 1 || !selectedSlots.includes(editedSlot)) {
    return null;
  }
  const valid = selectedSlots.filter((s) => s >= 0 && s < itemCount);
  return valid.length > 1 ? valid : null;
}

export function parseBatchBpmInput(
  raw: string | number | null | undefined,
): { kind: 'bpm'; value: number } | { kind: 'reset' } | null {
  const s = String(raw ?? '').trim();
  if (!s) return null;
  if (s.toLowerCase() === 'reset') return { kind: 'reset' };
  const val = Number(s);
  if (!Number.isFinite(val) || val < 30 || val > 260) return null;
  return { kind: 'bpm', value: Math.round(val * 10) / 10 };
}

export function parseBatchCrossfadeInput(raw: string | number | null | undefined): number | null {
  const s = String(raw ?? '').trim();
  if (!s) return null;
  const val = Number(s);
  if (!Number.isFinite(val) || val < 0 || val > 10) return null;
  return val;
}

export function serializeSetlistManifest(cur: EngineSnapshot): SetlistManifest {
  return {
    id: cur.setlist_name.toLowerCase().replace(/[^a-z0-9]+/g, '-') || 'sunday-set',
    name: cur.setlist_name,
    sections: cur.setlist_sections.map((s) => ({ ...s })),
    mixer: {
      master_gain: cur.master_gain,
      backing_gain: cur.backing_gain,
      click_gain: cur.click_gain,
      click_muted: cur.click_muted && cur.click_mode !== 'Off' ? true : false,
    },
    items: cur.setlist_items.map((item) => {
      const liveStems =
        item.slot === cur.active_setlist_slot && cur.stems.length > 0
          ? cur.stems.map((s) => ({ name: s.name, gain: s.gain, muted: s.muted }))
          : (item.stem_mix ?? []).map((s) => ({ ...s }));
      return {
        song_id: item.song_id,
        song_dir: item.song_dir,
        title: item.title,
        original_key: item.original_key,
        base_bpm: item.base_bpm,
        key_shift_semitones: item.key_shift_semitones,
        bpm_override: item.bpm_override,
        transition_mode: item.transition_mode,
        crossfade_sec: item.crossfade_sec,
        ambient_pad_enabled: item.ambient_pad_enabled,
        pad_key_override: item.pad_key_override,
        pad_lock: item.pad_lock ?? null,
        click_mode: item.click_mode,
        section_id: item.section_id ?? null,
        slot_kind: item.slot_kind ?? 'SongBundle',
        time_signature: item.time_signature ?? null,
        percussion_lock: item.percussion_lock ?? null,
        ...(liveStems.length > 0 ? { stem_mix: liveStems } : {}),
      };
    }),
  };
}

function cloneLoopSections(
  sections: LoopSectionDef[] | null | undefined,
  clearCustomPatterns = false,
): LoopSectionDef[] {
  const source = sections && sections.length > 0 ? sections.slice(0, 9) : defaultLoopSections();
  return source.map((sec) => ({
    ...sec,
    muted_instruments: [...(sec.muted_instruments ?? [])],
    custom_pattern:
      !clearCustomPatterns && sec.custom_pattern ? cloneCustomPattern(sec.custom_pattern) : null,
  }));
}

function resolveStartLoopSectionId(
  sections: LoopSectionDef[],
  preferredId?: string | null,
  fallbackStyle?: PercussionStyle,
): string | null {
  if (preferredId && sections.some((s) => s.id === preferredId)) {
    return preferredId;
  }
  const styleDefault =
    fallbackStyle === 'Worship44' ||
    fallbackStyle === 'Worship68' ||
    fallbackStyle === 'AcousticCajon'
      ? 'quiet'
      : 'groove';
  if (sections.some((s) => s.id === styleDefault)) {
    return styleDefault;
  }
  return sections[0]?.id ?? null;
}

/**
 * Builds a complete `PercussionLockConfig` from a saved multi-section `DrumLoopSessionPreset`.
 */
export function buildPercussionLockFromSession(
  session: DrumLoopSessionPreset,
  startingSectionId?: string | null,
  defaults?: { gain?: number; iem_send?: number; follow_sections?: boolean },
): PercussionLockConfig {
  const sections = cloneLoopSections(session.sections, false);
  const startId = resolveStartLoopSectionId(sections, startingSectionId, session.style);
  const startSection = sections.find((s) => s.id === startId) ?? sections[0];
  return {
    mode: 'PercussionOnly',
    style: session.style,
    intensity: startSection?.intensity ?? 'Medium',
    gain: defaults?.gain ?? 0.9,
    iem_send: defaults?.iem_send ?? 0.0,
    follow_sections: defaults?.follow_sections ?? true,
    room_mix: session.room_mix,
    kit_name: session.kit_name ?? null,
    kit_dir: session.kit_dir ?? null,
    custom_pattern: null,
    channels:
      session.channels && session.channels.length > 0
        ? session.channels.map((c) => ({ ...c }))
        : defaultPercussionChannels(),
    loop_sections: sections,
    active_loop_section_id: startId,
    loop_switch_timing: session.loop_switch_timing ?? 'Instant',
    loop_transition_accent: session.loop_transition_accent ?? true,
    loop_session_id: session.id,
    loop_session_name: session.name,
  };
}

/**
 * Builds a `PercussionLockConfig` for a single-pattern custom loop, clearing any stale
 * per-section patterns or Drum Loop Session association.
 */
export function buildPercussionLockFromCustomLoop(
  loop: CustomPercussionPattern,
  startingSectionId?: string | null,
  baseLock?: PercussionLockConfig | null,
): PercussionLockConfig {
  const sections = cloneLoopSections(baseLock?.loop_sections, true);
  const startId = resolveStartLoopSectionId(
    sections,
    startingSectionId ?? baseLock?.active_loop_section_id,
    baseLock?.style ?? 'Worship44',
  );
  const startSection = sections.find((s) => s.id === startId) ?? sections[0];
  return {
    mode: !baseLock || baseLock.mode === 'Off' ? 'PercussionOnly' : baseLock.mode,
    style: baseLock?.style ?? 'Worship44',
    intensity: startSection?.intensity ?? baseLock?.intensity ?? 'Medium',
    gain: baseLock?.gain ?? 0.9,
    iem_send: baseLock?.iem_send ?? 0.0,
    follow_sections: baseLock?.follow_sections ?? true,
    room_mix: baseLock?.room_mix ?? 0.24,
    kit_name: baseLock?.kit_name ?? null,
    kit_dir: baseLock?.kit_dir ?? null,
    custom_pattern: cloneCustomPattern(loop),
    channels:
      baseLock?.channels && baseLock.channels.length > 0
        ? baseLock.channels.map((c) => ({ ...c }))
        : defaultPercussionChannels(),
    loop_sections: sections,
    active_loop_section_id: startId,
    loop_switch_timing: baseLock?.loop_switch_timing ?? 'Instant',
    loop_transition_accent: baseLock?.loop_transition_accent ?? true,
    loop_session_id: null,
    loop_session_name: null,
  };
}

/**
 * Builds a `PercussionLockConfig` for a built-in groove style, clearing any stale
 * single custom loop, per-section patterns, and Drum Loop Session association.
 */
export function buildPercussionLockFromStyle(
  style: PercussionStyle,
  startingSectionId?: string | null,
  baseLock?: PercussionLockConfig | null,
): PercussionLockConfig {
  const sections = cloneLoopSections(baseLock?.loop_sections, true);
  const startId = resolveStartLoopSectionId(
    sections,
    startingSectionId ?? baseLock?.active_loop_section_id,
    style,
  );
  const startSection = sections.find((s) => s.id === startId) ?? sections[0];
  return {
    mode: !baseLock || baseLock.mode === 'Off' ? 'PercussionOnly' : baseLock.mode,
    style,
    intensity: startSection?.intensity ?? baseLock?.intensity ?? 'Medium',
    gain: baseLock?.gain ?? 0.9,
    iem_send: baseLock?.iem_send ?? 0.0,
    follow_sections: baseLock?.follow_sections ?? true,
    room_mix: baseLock?.room_mix ?? 0.24,
    kit_name: baseLock?.kit_name ?? null,
    kit_dir: baseLock?.kit_dir ?? null,
    custom_pattern: null,
    channels:
      baseLock?.channels && baseLock.channels.length > 0
        ? baseLock.channels.map((c) => ({ ...c }))
        : defaultPercussionChannels(),
    loop_sections: sections,
    active_loop_section_id: startId,
    loop_switch_timing: baseLock?.loop_switch_timing ?? 'Instant',
    loop_transition_accent: baseLock?.loop_transition_accent ?? true,
    loop_session_id: null,
    loop_session_name: null,
  };
}

/**
 * Returns the canonical selector value (`session:<id>`, `custom:<id>`, or `style:<Style>`)
 * representing the loop currently attached to a slot's `PercussionLockConfig`.
 */
export function resolveLoopSelectionValue(
  lock: PercussionLockConfig | null | undefined,
  fallbackStyle: PercussionStyle,
): string {
  if (lock?.loop_session_id) {
    return `session:${lock.loop_session_id}`;
  }
  if (lock?.custom_pattern) {
    return `custom:${lock.custom_pattern.id}`;
  }
  return `style:${lock?.style ?? fallbackStyle}`;
}

/**
 * Returns a concise display label for a slot's attached Drum Loop Session, Custom Loop, or Style.
 */
export function describeAttachedLoop(
  lock: PercussionLockConfig | null | undefined,
  fallbackStyle: PercussionStyle,
): string {
  if (lock?.loop_session_name) {
    const secCount = lock.loop_sections?.length ?? 0;
    return secCount > 0 ? `★ ${lock.loop_session_name} (${secCount} sec)` : `★ ${lock.loop_session_name}`;
  }
  if (lock?.custom_pattern) {
    return `★ ${lock.custom_pattern.name} (${lock.custom_pattern.bars_in_cycle}B)`;
  }
  const style = lock?.style ?? fallbackStyle;
  return PERCUSSION_STYLE_OPTIONS.find((opt) => opt.value === style)?.label ?? style;
}

/**
 * Resolves a Style / Custom Loop / Drum Loop Session dropdown selection (`session:<id>`,
 * `custom:<id>`, `style:<Style>`, or bare `PercussionStyle`) into fields for `BatchUpdateSetlistSlots`.
 */
export function resolveBatchGroovePatch(
  selected: string,
  savedLoops: CustomPercussionPattern[],
  activeCustom?: CustomPercussionPattern | null,
  savedSessions: DrumLoopSessionPreset[] = [],
): Omit<SetlistBatchPatch, 'slots'> | null {
  if (!selected) return null;
  if (selected.startsWith('session:')) {
    const id = selected.slice('session:'.length);
    const session = savedSessions.find((s) => s.id === id);
    if (!session) return null;
    return {
      percussion_drum_session: {
        ...session,
        active_instruments: [...session.active_instruments],
        channels: session.channels.map((c) => ({ ...c })),
        sections: cloneLoopSections(session.sections, false),
      },
    };
  }
  if (selected.startsWith('custom:')) {
    const id = selected.slice('custom:'.length);
    const found =
      savedLoops.find((l) => l.id === id) ??
      (activeCustom && activeCustom.id === id ? activeCustom : null);
    if (!found) return null;
    return {
      percussion_custom_pattern: cloneCustomPattern(found),
    };
  }
  const styleVal = (
    selected.startsWith('style:') ? selected.slice('style:'.length) : selected
  ) as PercussionStyle;
  if (!styleVal) return null;
  return {
    percussion_style: styleVal,
    percussion_custom_pattern: null,
  };
}
