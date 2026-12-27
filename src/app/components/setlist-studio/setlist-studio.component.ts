import {
  CdkDrag,
  CdkDragDrop,
  CdkDragHandle,
  CdkDropList,
  CdkDropListGroup,
} from '@angular/cdk/drag-drop';
import { DecimalPipe } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  EventEmitter,
  HostListener,
  Output,
  computed,
  inject,
  signal,
  viewChild,
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import { HlmBadgeImports } from '@spartan-ng/helm/badge';
import { HlmButtonImports } from '@spartan-ng/helm/button';
import { HlmCardImports } from '@spartan-ng/helm/card';
import {
  defaultLoopSections,
  defaultPercussionChannels,
  PERCUSSION_STYLE_OPTIONS,
  SERVICE_SECTION_PRESETS,
  type ClickMode,
  type CustomPercussionPattern,
  type DrumLoopSessionPreset,
  type LibraryEntryStatus,
  type LibrarySongEntry,
  type LoopSectionDef,
  type PercussionLockConfig,
  type PercussionMode,
  type PercussionStyle,
  type ServiceSectionKind,
  type SetlistBatchPatch,
  type SetlistItemSnapshot,
  type SetlistSection,
  type SetlistSlotKind,
  type SetlistSummary,
  type TransitionMode,
} from '../../models/engine.models';
import {
  LOOP_TIME_SIGNATURE_OPTIONS,
  cloneCustomPattern,
  formatTimeSignature,
  parseTimeSignature,
  resolvePatternTimeSignature,
} from '../../models/loop-pattern.helpers';
import {
  SUNDAY_SERVICE_SECTION_KINDS,
  buildNewSection,
  buildPercussionLockFromCustomLoop,
  buildPercussionLockFromSession,
  buildPercussionLockFromStyle,
  buildSetlistBuckets,
  buildSundayServiceSections,
  computeCrossBucketMove,
  computeSectionInsertSlot,
  describeAttachedLoop,
  parseBatchBpmInput,
  parseBatchCrossfadeInput,
  resolveBatchGroovePatch,
  resolveBatchTargetSlots,
  resolveLoopSelectionValue,
  toggleMultiSelectSlot,
  type SetlistBucket,
  type SetlistStarterTemplate,
} from '../../models/setlist.helpers';
import {
  CHROMATIC_KEYS,
  SONG_KEY_OPTIONS,
  PsalmStageService,
  computeKeySemitoneShift,
  transposeKeyName,
} from '../../services/psalm-stage.service';

export interface HarmonicTransitionInfo {
  label: string;
  tone: 'smooth' | 'lift' | 'contrast';
  padBridge: string;
}

export function computeHarmonicTransition(
  current: SetlistItemSnapshot,
  next: SetlistItemSnapshot,
): HarmonicTransitionInfo {
  const alias: Record<string, string> = {
    Db: 'C#',
    'D#': 'Eb',
    Gb: 'F#',
    'G#': 'Ab',
    'A#': 'Bb',
  };
  const stripMinor = (k: string) => k.replace(/m$/, '').trim();
  const keys = CHROMATIC_KEYS as readonly string[];
  const idxA = keys.indexOf(alias[stripMinor(current.effective_key)] ?? stripMinor(current.effective_key));
  const idxB = keys.indexOf(alias[stripMinor(next.effective_key)] ?? stripMinor(next.effective_key));

  let label = `${current.effective_key} → ${next.effective_key}`;
  let tone: 'smooth' | 'lift' | 'contrast' = 'contrast';

  if (current.effective_key === 'Unknown' || next.effective_key === 'Unknown') {
    label = `${current.effective_key} → ${next.effective_key} (Key unverified)`;
    tone = 'contrast';
  } else if (idxA >= 0 && idxB >= 0) {
    const diff = (((idxB - idxA) % 12) + 12) % 12;
    const intervalNames: Record<number, { name: string; tone: 'smooth' | 'lift' | 'contrast' }> = {
      0: { name: 'Same Key', tone: 'smooth' },
      1: { name: '+1 Half-Step Lift', tone: 'lift' },
      2: { name: '+2 Whole-Step Lift', tone: 'lift' },
      5: { name: '4th / Subdominant', tone: 'smooth' },
      7: { name: '5th / Dominant', tone: 'smooth' },
      10: { name: '-2 Whole-Step Down', tone: 'smooth' },
    };
    const match = intervalNames[diff];
    if (match) {
      label = `${current.effective_key} → ${next.effective_key} (${match.name})`;
      tone = match.tone;
    } else {
      label = `${current.effective_key} → ${next.effective_key} (+${diff} st)`;
      tone = 'contrast';
    }
  }

  const padKey = next.pad_key_override ?? next.effective_key;
  const padBridge = next.ambient_pad_enabled
    ? padKey === 'Unknown'
      ? 'Pad bridge needs manual key'
      : `Pad bridge in ${padKey}`
    : 'No pad bridge';

  return { label, tone, padBridge };
}

@Component({
  selector: 'app-setlist-studio',
  standalone: true,
  imports: [
    DecimalPipe,
    FormsModule,
    CdkDropListGroup,
    CdkDropList,
    CdkDrag,
    CdkDragHandle,
    HlmButtonImports,
    HlmBadgeImports,
    HlmCardImports,
  ],
  templateUrl: './setlist-studio.component.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class SetlistStudioComponent {
  protected readonly stage = inject(PsalmStageService);
  protected readonly snap = this.stage.snapshot;
  protected readonly chromaticKeys = CHROMATIC_KEYS;
  protected readonly songKeyOptions = SONG_KEY_OPTIONS;

  @Output() readonly openInWorkbench = new EventEmitter<string>();
  @Output() readonly openInLoopStudio = new EventEmitter<number | null>();
  @Output() readonly goLive = new EventEmitter<void>();
  @Output() readonly newInWorkbench = new EventEmitter<void>();

  private readonly songsTabBtn = viewChild<ElementRef<HTMLButtonElement>>('songsTabBtn');
  private readonly loopsTabBtn = viewChild<ElementRef<HTMLButtonElement>>('loopsTabBtn');
  private readonly standaloneTitleInput =
    viewChild<ElementRef<HTMLInputElement>>('standaloneTitleInput');
  private readonly standaloneBpmInput =
    viewChild<ElementRef<HTMLInputElement>>('standaloneBpmInput');

  readonly leftPaneTab = signal<'songs' | 'loops'>('songs');
  readonly loopSearchQuery = signal('');
  readonly loopLibraryFilter = signal<'all' | 'saved' | 'builtin'>('all');
  readonly searchQuery = signal('');
  readonly statusFilter = signal<'All' | LibraryEntryStatus>('All');
  readonly keyFilter = signal<string>('All');
  readonly sortBy = signal<'title' | 'bpm' | 'key'>('title');
  readonly linkFolderInput = signal('');
  readonly showLibrarySettings = signal(false);
  readonly showSavedSetlists = signal(false);
  readonly showAiSetup = signal(false);
  readonly copiedAiLabel = signal<string | null>(null);
  readonly selectedStudioSlot = signal<number | null>(null);
  readonly sectionPresetOptions = SERVICE_SECTION_PRESETS;
  readonly percussionStyleOptions = PERCUSSION_STYLE_OPTIONS;
  readonly timeSignatureOptions = LOOP_TIME_SIGNATURE_OPTIONS;
  readonly newSectionKind = signal<ServiceSectionKind>('Praise');
  readonly newSectionName = signal<string>('');
  readonly addStandaloneOpen = signal<boolean>(false);
  readonly newSetlistOpen = signal<boolean>(false);
  readonly newSetlistName = signal<string>('');
  readonly newSetlistStarter = signal<SetlistStarterTemplate>('sunday-service');
  readonly newSetlistSaveCurrent = signal<boolean>(true);
  readonly newSetlistBusy = signal<boolean>(false);
  readonly saveAsOpen = signal<boolean>(false);
  readonly saveAsName = signal<string>('');
  readonly activeTargetSectionId = signal<string | null>(null);
  readonly emptyDropBucket: SetlistBucket = { id: '__empty__', section: null, items: [] };
  readonly newStandaloneKind = signal<SetlistSlotKind>('PercussionGroove');
  readonly newStandaloneTitle = signal<string>('');
  readonly newStandaloneKey = signal<string>('G');
  readonly newStandaloneBpm = signal<string>('120');
  readonly newStandaloneTimeSig = signal<string>('4/4');
  readonly newStandaloneSectionId = signal<string>('');
  readonly newStandaloneStyle = signal<PercussionStyle>('Worship44');
  readonly newStandaloneLoopSource = signal<string>('style:Worship44');
  readonly newStandaloneStartSection = signal<string>('quiet');
  readonly newStandaloneAmbientPad = signal<boolean>(false);
  readonly standaloneBpmTouched = signal<boolean>(false);
  readonly standaloneTitleTouched = signal<boolean>(false);
  readonly standaloneSubmitAttempted = signal<boolean>(false);
  readonly standaloneTitleError = signal<string | null>(null);
  readonly standaloneBpmError = signal<string | null>(null);
  readonly editingTitleSlot = signal<number | null>(null);
  readonly editingTitleDraft = signal<string>('');
  readonly selectedStudioSlots = signal<number[]>([]);
  readonly selectionAnchorSlot = signal<number | null>(null);
  readonly batchTargetKey = signal<string>('');
  readonly batchBpm = signal<string>('');
  readonly batchClickMode = signal<string>('');
  readonly batchPadEnabled = signal<string>('');
  readonly batchCrossfadeSec = signal<string>('');
  readonly batchSectionId = signal<string>('');
  readonly batchPercussionMode = signal<string>('');
  readonly batchPercussionStyle = signal<string>('');

  readonly totalLoopLibraryCount = computed(
    () =>
      this.stage.drumLoopSessions().length +
      this.stage.percussionLoops().length +
      this.percussionStyleOptions.length,
  );

  readonly studioBuckets = computed<SetlistBucket[]>(() =>
    buildSetlistBuckets(this.snap().setlist_sections, this.snap().setlist_items),
  );

  readonly studioDropListIds = computed<string[]>(() => {
    const buckets = this.studioBuckets();
    return buckets.length === 0
      ? ['studio-empty-drop']
      : buckets.map((b) => `studio-bucket-${b.id}`);
  });

  readonly activeTargetSection = computed<SetlistSection | null>(() => {
    const id = this.activeTargetSectionId();
    if (!id) return null;
    return this.snap().setlist_sections.find((s) => s.id === id) ?? null;
  });

  readonly hasMissingSundaySections = computed<boolean>(() => {
    const existing = new Set(this.snap().setlist_sections.map((s) => s.kind));
    return SUNDAY_SERVICE_SECTION_KINDS.some((k) => !existing.has(k));
  });

  readonly filteredDrumSessions = computed<DrumLoopSessionPreset[]>(() => {
    if (this.loopLibraryFilter() === 'builtin') return [];
    const q = this.loopSearchQuery().trim().toLowerCase();
    return [...this.stage.drumLoopSessions()]
      .filter((sess) => {
        if (!q) return true;
        const styleLabel =
          this.percussionStyleOptions.find((o) => o.value === sess.style)?.label ?? sess.style;
        return (
          sess.name.toLowerCase().includes(q) ||
          styleLabel.toLowerCase().includes(q) ||
          sess.sections.some((sec) => sec.name.toLowerCase().includes(q))
        );
      })
      .sort((a, b) => a.name.localeCompare(b.name));
  });

  readonly filteredCustomLoops = computed<CustomPercussionPattern[]>(() => {
    if (this.loopLibraryFilter() === 'builtin') return [];
    const q = this.loopSearchQuery().trim().toLowerCase();
    return [...this.stage.percussionLoops()]
      .filter((lp) => !q || lp.name.toLowerCase().includes(q))
      .sort((a, b) => a.name.localeCompare(b.name));
  });

  readonly filteredBuiltInStyles = computed(() => {
    if (this.loopLibraryFilter() === 'saved') return [];
    const q = this.loopSearchQuery().trim().toLowerCase();
    return this.percussionStyleOptions.filter(
      (opt) =>
        !q || opt.label.toLowerCase().includes(q) || opt.group.toLowerCase().includes(q),
    );
  });

  readonly standaloneStartSectionOptions = computed<LoopSectionDef[]>(() => {
    const src = this.newStandaloneLoopSource();
    if (src.startsWith('session:')) {
      const id = src.slice('session:'.length);
      const sess = this.stage.drumLoopSessions().find((s) => s.id === id);
      if (sess && sess.sections.length > 0) {
        return sess.sections;
      }
    }
    return defaultLoopSections();
  });

  readonly filteredLibrary = computed(() => {
    const q = this.searchQuery().trim().toLowerCase();
    const st = this.statusFilter();
    const key = this.keyFilter();
    const sort = this.sortBy();

    const filtered = this.stage.libraryEntries().filter((entry) => {
      if (st !== 'All' && entry.status !== st) return false;
      if (key !== 'All' && entry.original_key !== key) return false;
      if (!q) return true;
      return (
        entry.title.toLowerCase().includes(q) ||
        entry.artist.toLowerCase().includes(q) ||
        entry.original_key.toLowerCase().includes(q) ||
        entry.stem_names.some((s) => s.toLowerCase().includes(q))
      );
    });

    return [...filtered].sort((a, b) => {
      if (sort === 'bpm') return a.bpm - b.bpm;
      if (sort === 'key') return a.original_key.localeCompare(b.original_key);
      return a.title.localeCompare(b.title);
    });
  });

  readonly totalSetlistDurationSec = computed(() => {
    const entries = this.stage.libraryEntries();
    return this.snap().setlist_items.reduce((sum, item) => {
      const libMatch = entries.find((e) => e.dir === item.song_dir || e.song_id === item.song_id);
      const baseDur = libMatch?.estimated_duration_sec ?? 240;
      const ratio = item.effective_bpm > 0 ? item.base_bpm / item.effective_bpm : 1;
      return sum + baseDur * ratio;
    }, 0);
  });

  readonly selectedSlotDetail = computed(() => {
    const slot = this.selectedStudioSlot();
    const items = this.snap().setlist_items;
    if (slot === null || slot < 0 || slot >= items.length) {
      return items[0] ?? null;
    }
    return items[slot];
  });

  readonly selectedSlotLibraryEntry = computed(() => {
    const detail = this.selectedSlotDetail();
    if (!detail) return null;
    return this.libraryEntryForSlot(detail);
  });

  selectLeftPaneTab(tab: 'songs' | 'loops', focusTab = false): void {
    this.leftPaneTab.set(tab);
    if (focusTab) {
      queueMicrotask(() => {
        const el =
          tab === 'songs'
            ? this.songsTabBtn()?.nativeElement
            : this.loopsTabBtn()?.nativeElement;
        el?.focus();
      });
    }
  }

  onLibraryTabKeydown(event: KeyboardEvent): void {
    const key = event.key;
    if (key === 'ArrowRight' || key === 'ArrowLeft' || key === 'Home' || key === 'End') {
      event.preventDefault();
      if (key === 'Home') {
        this.selectLeftPaneTab('songs', true);
      } else if (key === 'End') {
        this.selectLeftPaneTab('loops', true);
      } else {
        this.selectLeftPaneTab(this.leftPaneTab() === 'songs' ? 'loops' : 'songs', true);
      }
    }
  }

  formatDuration(seconds: number): string {
    if (!Number.isFinite(seconds) || seconds <= 0) return '0:00';
    const total = Math.round(seconds);
    const mins = Math.floor(total / 60);
    const secs = total % 60;
    return `${mins}:${secs.toString().padStart(2, '0')}`;
  }

  transitionBetween(index: number): HarmonicTransitionInfo | null {
    const items = this.snap().setlist_items;
    if (index < 0 || index >= items.length - 1) return null;
    return computeHarmonicTransition(items[index], items[index + 1]);
  }

  async addSongToSetlist(
    entry: LibrarySongEntry,
    insertAt?: number,
    explicitSectionId?: string | null,
  ): Promise<void> {
    const targetSectionId =
      explicitSectionId !== undefined
        ? explicitSectionId
        : (this.activeTargetSection()?.id ?? null);
    const resolvedInsertAt =
      insertAt !== undefined
        ? insertAt
        : targetSectionId
          ? computeSectionInsertSlot(
              this.snap().setlist_sections,
              this.snap().setlist_items,
              targetSectionId,
            )
          : null;
    await this.stage.sendCommand({
      type: 'AddSetlistSong',
      payload: { dir: entry.dir, insert_at: resolvedInsertAt },
    });
    const newLen = this.snap().setlist_items.length;
    const newSlot = resolvedInsertAt !== null ? resolvedInsertAt : Math.max(0, newLen - 1);
    if (targetSectionId && newSlot < newLen) {
      await this.stage.sendCommand({
        type: 'UpdateSetlistSlotConfig',
        payload: { slot: newSlot, section_id: targetSectionId },
      });
    }
    this.selectedStudioSlot.set(newSlot);
  }

  async duplicateSlot(item: SetlistItemSnapshot): Promise<void> {
    if (item.song_dir && (item.slot_kind ?? 'SongBundle') === 'SongBundle') {
      await this.stage.sendCommand({
        type: 'AddSetlistSong',
        payload: { dir: item.song_dir, insert_at: item.slot + 1 },
      });
      await this.stage.sendCommand({
        type: 'UpdateSetlistSlotConfig',
        payload: {
          slot: item.slot + 1,
          key_shift_semitones: item.key_shift_semitones,
          bpm_override: item.bpm_override,
          transition_mode: item.transition_mode,
          crossfade_sec: item.crossfade_sec,
          ambient_pad_enabled: item.ambient_pad_enabled,
          pad_key_override: item.pad_key_override,
          pad_lock: item.pad_lock ?? null,
          click_mode: item.click_mode,
          section_id: item.section_id ?? null,
          percussion_lock: this.clonePercussionLock(item.percussion_lock),
        },
      });
      this.selectedStudioSlot.set(item.slot + 1);
      return;
    }

    const clonedLock = this.clonePercussionLock(item.percussion_lock);
    await this.stage.sendCommand({
      type: 'AddStandaloneSetlistSlot',
      payload: {
        title: item.title,
        slot_kind: item.slot_kind ?? 'PercussionGroove',
        key: item.effective_key,
        bpm: item.effective_bpm,
        time_signature: item.time_signature ?? [4, 4],
        section_id: item.section_id ?? null,
        insert_at: item.slot + 1,
        percussion_style: clonedLock?.style ?? null,
        starting_loop_section_id: clonedLock?.active_loop_section_id ?? null,
        ambient_pad_enabled: item.ambient_pad_enabled,
        percussion_lock: clonedLock,
      },
    });
    await this.stage.sendCommand({
      type: 'UpdateSetlistSlotConfig',
      payload: {
        slot: item.slot + 1,
        transition_mode: item.transition_mode,
        crossfade_sec: item.crossfade_sec,
        click_mode: item.click_mode,
        pad_key_override: item.pad_key_override,
        pad_lock: item.pad_lock ?? null,
      },
    });
    this.selectedStudioSlot.set(item.slot + 1);
  }

  async onDropOnBucket(event: CdkDragDrop<SetlistBucket>): Promise<void> {
    if (event.previousContainer.id === 'studio-library-list') {
      const draggedEntry = event.item.data as LibrarySongEntry | undefined;
      if (!draggedEntry) return;
      const targetBucket = event.container.data;
      const targetSectionId = targetBucket?.section?.id ?? null;
      let insertAt: number | undefined;
      if (targetBucket && targetBucket.items.length > 0) {
        insertAt =
          event.currentIndex < targetBucket.items.length
            ? targetBucket.items[event.currentIndex].slot
            : targetBucket.items[targetBucket.items.length - 1].slot + 1;
      } else if (targetSectionId) {
        insertAt = computeSectionInsertSlot(
          this.snap().setlist_sections,
          this.snap().setlist_items,
          targetSectionId,
        );
      } else {
        insertAt = event.currentIndex;
      }
      await this.addSongToSetlist(draggedEntry, insertAt, targetSectionId);
      return;
    }

    const item = event.item.data as SetlistItemSnapshot | undefined;
    const targetBucket = event.container.data;
    if (!item || !targetBucket) return;

    const { toSlot, sectionId } = computeCrossBucketMove(
      item.slot,
      targetBucket,
      event.currentIndex,
      this.snap().setlist_items,
      this.snap().setlist_sections,
    );
    const prevSectionId = item.section_id ?? null;
    if (sectionId !== prevSectionId) {
      await this.stage.sendCommand({
        type: 'UpdateSetlistSlotConfig',
        payload: { slot: item.slot, section_id: sectionId },
      });
    }
    if (item.slot !== toSlot) {
      await this.stage.sendCommand({
        type: 'MoveSetlistSlot',
        payload: { from: item.slot, to: toSlot },
      });
    }
    this.selectedStudioSlot.set(toSlot);
  }

  async adjustSlotKey(item: SetlistItemSnapshot, delta: number): Promise<void> {
    const nextShift = Math.max(-12, Math.min(12, item.key_shift_semitones + delta));
    await this.stage.sendCommand({
      type: 'UpdateSetlistSlotConfig',
      payload: {
        slot: item.slot,
        key_shift_semitones: nextShift,
      },
    });
  }

  async setSlotTargetKey(item: SetlistItemSnapshot, targetKey: string): Promise<void> {
    const batchSlots = resolveBatchTargetSlots(
      this.selectedStudioSlots(),
      item.slot,
      this.snap().setlist_items.length,
    );
    if (batchSlots) {
      await this.stage.sendCommand({
        type: 'BatchUpdateSetlistSlots',
        payload: { slots: batchSlots, target_key: targetKey },
      });
      return;
    }
    if (item.slot_kind && item.slot_kind !== 'SongBundle') {
      await this.stage.sendCommand({
        type: 'UpdateSetlistSlotConfig',
        payload: {
          slot: item.slot,
          original_key: targetKey,
          key_shift_semitones: 0,
        },
      });
      return;
    }
    const diff = computeKeySemitoneShift(item.original_key, targetKey);
    if (diff === null) return;
    await this.stage.sendCommand({
      type: 'UpdateSetlistSlotConfig',
      payload: {
        slot: item.slot,
        key_shift_semitones: diff,
      },
    });
  }

  slotTimeSignatureValue(item: SetlistItemSnapshot): string {
    const ts = item.time_signature;
    return ts && ts.length === 2 ? formatTimeSignature(ts) : '4/4';
  }

  formatLoopTimeSig(lp: CustomPercussionPattern): string {
    return formatTimeSignature(resolvePatternTimeSignature(lp));
  }

  async setSlotTimeSignature(item: SetlistItemSnapshot, timeSigRaw: string): Promise<void> {
    const [num, den] = parseTimeSignature(timeSigRaw);
    await this.stage.sendCommand({
      type: 'UpdateSetlistSlotConfig',
      payload: {
        slot: item.slot,
        time_signature: [num, den],
      },
    });
  }

  startRenameSlot(item: SetlistItemSnapshot, event?: Event): void {
    event?.stopPropagation();
    this.editingTitleSlot.set(item.slot);
    this.editingTitleDraft.set(item.title);
  }

  async commitRenameSlot(item: SetlistItemSnapshot): Promise<void> {
    if (this.editingTitleSlot() !== item.slot) return;
    const clean = this.editingTitleDraft().trim();
    this.editingTitleSlot.set(null);
    if (!clean || clean === item.title) return;
    await this.stage.sendCommand({
      type: 'UpdateSetlistSlotConfig',
      payload: {
        slot: item.slot,
        title: clean,
      },
    });
  }

  cancelRenameSlot(): void {
    this.editingTitleSlot.set(null);
  }

  async setSlotCrossfadeSec(item: SetlistItemSnapshot, secRaw: number | string): Promise<void> {
    const val = Number(secRaw);
    if (!Number.isFinite(val)) return;
    const clamped = Math.max(0, Math.min(10, val));
    const batchSlots = resolveBatchTargetSlots(
      this.selectedStudioSlots(),
      item.slot,
      this.snap().setlist_items.length,
    );
    if (batchSlots) {
      await this.stage.sendCommand({
        type: 'BatchUpdateSetlistSlots',
        payload: { slots: batchSlots, crossfade_sec: clamped },
      });
      return;
    }
    await this.stage.sendCommand({
      type: 'UpdateSetlistSlotConfig',
      payload: {
        slot: item.slot,
        crossfade_sec: clamped,
      },
    });
  }

  async setSlotSection(item: SetlistItemSnapshot, sectionId: string): Promise<void> {
    const nextSection = sectionId || null;
    const batchSlots = resolveBatchTargetSlots(
      this.selectedStudioSlots(),
      item.slot,
      this.snap().setlist_items.length,
    );
    if (batchSlots) {
      await this.stage.sendCommand({
        type: 'BatchUpdateSetlistSlots',
        payload: { slots: batchSlots, section_id: nextSection },
      });
      return;
    }
    await this.stage.sendCommand({
      type: 'UpdateSetlistSlotConfig',
      payload: {
        slot: item.slot,
        section_id: nextSection,
      },
    });
  }

  async setSlotPercussionMode(item: SetlistItemSnapshot, mode: PercussionMode): Promise<void> {
    const batchSlots = resolveBatchTargetSlots(
      this.selectedStudioSlots(),
      item.slot,
      this.snap().setlist_items.length,
    );
    if (batchSlots) {
      await this.stage.sendCommand({
        type: 'BatchUpdateSetlistSlots',
        payload: { slots: batchSlots, percussion_mode: mode },
      });
      return;
    }
    const s = this.snap();
    const nextLock: PercussionLockConfig = item.percussion_lock
      ? { ...item.percussion_lock, mode }
      : {
          mode,
          style: s.percussion_style,
          intensity: s.percussion_intensity,
          gain: s.percussion_gain,
          iem_send: s.percussion_iem_send,
          follow_sections: s.percussion_follow_sections,
          room_mix: s.percussion_room_mix,
          kit_name: s.percussion_kit_name,
          kit_dir: s.percussion_kit_dir,
          custom_pattern: s.percussion_custom_pattern ?? null,
          channels: s.percussion_channels.length
            ? s.percussion_channels.map((c) => ({ ...c }))
            : defaultPercussionChannels(),
        };
    await this.stage.sendCommand({
      type: 'UpdateSetlistSlotConfig',
      payload: {
        slot: item.slot,
        percussion_lock: mode === 'Off' && !item.percussion_lock ? null : nextLock,
      },
    });
  }

  private clonePercussionLock(
    lock: PercussionLockConfig | null | undefined,
  ): PercussionLockConfig | null {
    if (!lock) return null;
    return {
      ...lock,
      custom_pattern: lock.custom_pattern ? cloneCustomPattern(lock.custom_pattern) : null,
      channels: lock.channels.map((c) => ({ ...c })),
      loop_sections: (lock.loop_sections ?? []).map((sec) => ({
        ...sec,
        muted_instruments: [...(sec.muted_instruments ?? [])],
        custom_pattern: sec.custom_pattern ? cloneCustomPattern(sec.custom_pattern) : null,
      })),
    };
  }

  slotPercussionGrooveValue(item: SetlistItemSnapshot): string {
    return resolveLoopSelectionValue(item.percussion_lock, this.snap().percussion_style);
  }

  describeSlotLoop(item: SetlistItemSnapshot): string {
    return describeAttachedLoop(item.percussion_lock, this.snap().percussion_style);
  }

  slotLoopSections(item: SetlistItemSnapshot): LoopSectionDef[] {
    return item.percussion_lock?.loop_sections && item.percussion_lock.loop_sections.length > 0
      ? item.percussion_lock.loop_sections
      : defaultLoopSections();
  }

  hasSavedSession(id: string | null | undefined): boolean {
    return Boolean(id && this.stage.drumLoopSessions().some((s) => s.id === id));
  }

  hasSavedLoop(id: string | null | undefined): boolean {
    return Boolean(id && this.stage.percussionLoops().some((l) => l.id === id));
  }

  async attachLoopSourceToSlot(item: SetlistItemSnapshot, loopSource: string): Promise<void> {
    await this.setSlotPercussionGroove(item, loopSource);
    this.selectedStudioSlot.set(item.slot);
  }

  async setSlotPercussionGroove(item: SetlistItemSnapshot, selected: string): Promise<void> {
    const batchSlots = resolveBatchTargetSlots(
      this.selectedStudioSlots(),
      item.slot,
      this.snap().setlist_items.length,
    );
    if (batchSlots) {
      const groovePatch = resolveBatchGroovePatch(
        selected,
        this.stage.percussionLoops(),
        this.snap().percussion_custom_pattern ?? item.percussion_lock?.custom_pattern ?? null,
        this.stage.drumLoopSessions(),
      );
      if (groovePatch) {
        await this.stage.sendCommand({
          type: 'BatchUpdateSetlistSlots',
          payload: { slots: batchSlots, ...groovePatch },
        });
      }
      return;
    }
    const s = this.snap();
    const baseLock: PercussionLockConfig = item.percussion_lock
      ? {
          ...item.percussion_lock,
          channels: item.percussion_lock.channels.map((c) => ({ ...c })),
        }
      : {
          mode: 'PercussionOnly',
          style: s.percussion_style,
          intensity: s.percussion_intensity,
          gain: s.percussion_gain,
          iem_send: s.percussion_iem_send,
          follow_sections: s.percussion_follow_sections,
          room_mix: s.percussion_room_mix,
          kit_name: s.percussion_kit_name,
          kit_dir: s.percussion_kit_dir,
          custom_pattern: null,
          channels: s.percussion_channels.length
            ? s.percussion_channels.map((c) => ({ ...c }))
            : defaultPercussionChannels(),
        };

    if (selected.startsWith('session:')) {
      const id = selected.slice('session:'.length);
      const found = this.stage.drumLoopSessions().find((sess) => sess.id === id);
      if (!found) return;
      const built = buildPercussionLockFromSession(
        found,
        item.percussion_lock?.active_loop_section_id ?? null,
        {
          gain: baseLock.gain,
          iem_send: baseLock.iem_send,
          follow_sections: baseLock.follow_sections,
        },
      );
      const nextLock: PercussionLockConfig = {
        ...built,
        mode: baseLock.mode === 'Off' ? 'PercussionOnly' : baseLock.mode,
      };
      await this.stage.sendCommand({
        type: 'UpdateSetlistSlotConfig',
        payload: { slot: item.slot, percussion_lock: nextLock },
      });
      return;
    }

    if (selected.startsWith('custom:')) {
      const id = selected.slice('custom:'.length);
      const found =
        this.stage.percussionLoops().find((l) => l.id === id) ??
        (this.snap().percussion_custom_pattern?.id === id
          ? this.snap().percussion_custom_pattern
          : null) ??
        item.percussion_lock?.custom_pattern;
      if (!found) return;
      const nextLock = buildPercussionLockFromCustomLoop(
        found,
        item.percussion_lock?.active_loop_section_id ?? null,
        baseLock,
      );
      await this.stage.sendCommand({
        type: 'UpdateSetlistSlotConfig',
        payload: { slot: item.slot, percussion_lock: nextLock },
      });
      return;
    }

    if (selected.startsWith('style:')) {
      const style = selected.slice('style:'.length) as PercussionStyle;
      const nextLock = buildPercussionLockFromStyle(
        style,
        item.percussion_lock?.active_loop_section_id ?? null,
        baseLock,
      );
      await this.stage.sendCommand({
        type: 'UpdateSetlistSlotConfig',
        payload: { slot: item.slot, percussion_lock: nextLock },
      });
    }
  }

  sectionForSlot(item: SetlistItemSnapshot): SetlistSection | null {
    if (!item.section_id) return null;
    return this.snap().setlist_sections.find((s) => s.id === item.section_id) ?? null;
  }

  isSectionBoundary(index: number): SetlistSection | null {
    const items = this.snap().setlist_items;
    const item = items[index];
    if (!item?.section_id) return null;
    if (index === 0 || items[index - 1]?.section_id !== item.section_id) {
      return this.sectionForSlot(item);
    }
    return null;
  }

  async addServiceSection(): Promise<void> {
    const section = buildNewSection(
      this.newSectionKind(),
      this.snap().setlist_sections,
      this.newSectionName(),
    );
    await this.stage.sendCommand({ type: 'UpsertSetlistSection', payload: section });
    this.newSectionName.set('');
  }

  async removeServiceSection(id: string): Promise<void> {
    await this.stage.sendCommand({ type: 'RemoveSetlistSection', payload: id });
    if (this.activeTargetSectionId() === id) {
      this.activeTargetSectionId.set(null);
    }
  }

  toggleTargetSection(sectionId: string): void {
    this.activeTargetSectionId.update((cur) => (cur === sectionId ? null : sectionId));
  }

  async addSundayServiceSections(): Promise<void> {
    const existing = this.snap().setlist_sections;
    const existingIds = new Set(existing.map((s) => s.id));
    const nextSections = buildSundayServiceSections(existing);
    const toAdd = nextSections.filter((sec) => !existingIds.has(sec.id));
    await Promise.all(
      toAdd.map((sec) => this.stage.sendCommand({ type: 'UpsertSetlistSection', payload: sec })),
    );
    if (!this.activeTargetSectionId() && nextSections.length > 0) {
      this.activeTargetSectionId.set(nextSections[0].id);
    }
  }

  async startSundayStarterSetlist(): Promise<void> {
    await this.addSundayServiceSections();
    const firstPraise =
      this.snap().setlist_sections.find((s) => s.kind === 'Praise') ??
      this.snap().setlist_sections[0];
    if (firstPraise) {
      this.activeTargetSectionId.set(firstPraise.id);
    }
  }

  openAddLoopSongDrawer(prefill?: {
    loopSource?: string;
    title?: string;
    bpm?: number;
    timeSig?: string;
    kind?: SetlistSlotKind;
    sectionId?: string | null;
  }): void {
    this.addStandaloneOpen.set(true);
    this.standaloneTitleTouched.set(false);
    this.standaloneBpmTouched.set(false);
    this.standaloneSubmitAttempted.set(false);
    this.standaloneTitleError.set(null);
    this.standaloneBpmError.set(null);

    const kind = prefill?.kind ?? 'PercussionGroove';
    this.newStandaloneKind.set(kind);
    this.newStandaloneAmbientPad.set(kind === 'PadOnly');
    this.newStandaloneTitle.set(prefill?.title ?? '');
    const targetSecId =
      prefill?.sectionId !== undefined
        ? (prefill.sectionId ?? '')
        : (this.activeTargetSection()?.id ?? '');
    this.newStandaloneSectionId.set(targetSecId);
    if (prefill?.bpm != null && Number.isFinite(prefill.bpm)) {
      this.newStandaloneBpm.set(String(Math.round(prefill.bpm)));
      this.standaloneBpmTouched.set(true);
    } else if (!this.newStandaloneBpm().trim()) {
      this.newStandaloneBpm.set('120');
    }
    if (prefill?.timeSig) {
      this.newStandaloneTimeSig.set(prefill.timeSig);
    }
    if (prefill?.loopSource) {
      this.onStandaloneLoopSourceChange(prefill.loopSource);
    }
    queueMicrotask(() => {
      this.standaloneTitleInput()?.nativeElement?.focus();
    });
  }

  onStandaloneKindChange(kind: SetlistSlotKind): void {
    this.newStandaloneKind.set(kind);
    this.newStandaloneAmbientPad.set(kind === 'PadOnly');
    if (kind === 'PadOnly') {
      this.standaloneTitleError.set(null);
    }
  }

  onStandaloneStyleChange(style: PercussionStyle): void {
    this.newStandaloneStyle.set(style);
    if (style === 'Worship68' || style === 'Woro') {
      this.newStandaloneTimeSig.set('6/8');
    } else if (this.newStandaloneTimeSig() === '6/8' || this.newStandaloneTimeSig() === '12/8') {
      this.newStandaloneTimeSig.set('4/4');
    }
    this.newStandaloneStartSection.set(
      style === 'Worship44' || style === 'Worship68' || style === 'AcousticCajon'
        ? 'quiet'
        : 'groove',
    );
  }

  onStandaloneLoopSourceChange(source: string): void {
    this.newStandaloneLoopSource.set(source);
    if (source.startsWith('session:')) {
      const id = source.slice('session:'.length);
      const sess = this.stage.drumLoopSessions().find((s) => s.id === id);
      if (sess) {
        this.newStandaloneStyle.set(sess.style);
        const tsStr = formatTimeSignature(sess.time_signature ?? [4, 4]);
        if (this.timeSignatureOptions.some((o) => o.value === tsStr)) {
          this.newStandaloneTimeSig.set(tsStr);
        }
        this.newStandaloneStartSection.set(sess.sections[0]?.id ?? 'quiet');
        if (!this.standaloneBpmTouched()) {
          this.newStandaloneBpm.set(String(Math.round(sess.bpm || 120)));
        }
      }
      return;
    }
    if (source.startsWith('custom:')) {
      const id = source.slice('custom:'.length);
      const lp = this.stage.percussionLoops().find((l) => l.id === id);
      if (lp) {
        const tsStr = formatTimeSignature(resolvePatternTimeSignature(lp));
        this.newStandaloneTimeSig.set(tsStr);
      }
      this.newStandaloneStartSection.set('groove');
      return;
    }
    if (source.startsWith('style:')) {
      const style = source.slice('style:'.length) as PercussionStyle;
      this.onStandaloneStyleChange(style);
    }
  }

  onStandaloneTitleInput(val: string): void {
    this.newStandaloneTitle.set(val);
    if (this.standaloneTitleError() && val.trim().length > 0) {
      this.standaloneTitleError.set(null);
    }
  }

  onStandaloneTitleBlur(): void {
    this.standaloneTitleTouched.set(true);
    this.validateStandaloneTitle(false);
  }

  onStandaloneBpmInput(val: string): void {
    this.standaloneBpmTouched.set(true);
    this.newStandaloneBpm.set(val);
    if (this.standaloneBpmError() && this.parseStandaloneBpm(val) !== null) {
      this.standaloneBpmError.set(null);
    }
  }

  onStandaloneBpmBlur(): void {
    this.validateStandaloneBpm(false);
  }

  private parseStandaloneBpm(raw: string): number | null {
    const trimmed = raw.trim();
    if (!trimmed) return null;
    const val = Number(trimmed);
    if (!Number.isFinite(val) || val < 30 || val > 260) return null;
    return Math.round(val * 10) / 10;
  }

  private validateStandaloneTitle(forceShow: boolean): boolean {
    if (this.newStandaloneKind() !== 'PercussionGroove') {
      this.standaloneTitleError.set(null);
      return true;
    }
    const valid = this.newStandaloneTitle().trim().length > 0;
    if (!valid && (forceShow || this.standaloneTitleTouched() || this.standaloneSubmitAttempted())) {
      this.standaloneTitleError.set('Enter a song title (for example, "Way Maker" or "Praise Medley").');
    } else if (valid) {
      this.standaloneTitleError.set(null);
    }
    return valid;
  }

  private validateStandaloneBpm(forceShow: boolean): boolean {
    const valid = this.parseStandaloneBpm(this.newStandaloneBpm()) !== null;
    if (!valid && (forceShow || this.standaloneBpmTouched() || this.standaloneSubmitAttempted())) {
      this.standaloneBpmError.set('Enter a tempo between 30 and 260 BPM.');
    } else if (valid) {
      this.standaloneBpmError.set(null);
    }
    return valid;
  }

  private validateStandaloneForm(): boolean {
    this.standaloneSubmitAttempted.set(true);
    const titleOk = this.validateStandaloneTitle(true);
    const bpmOk = this.validateStandaloneBpm(true);
    if (!titleOk) {
      this.standaloneTitleInput()?.nativeElement?.focus();
    } else if (!bpmOk) {
      this.standaloneBpmInput()?.nativeElement?.focus();
    }
    return titleOk && bpmOk;
  }

  private resolveLockForStandaloneSource(
    source: string,
    startSectionId: string,
  ): { style: PercussionStyle | null; lock: PercussionLockConfig | null } {
    const s = this.snap();
    const defaults = {
      gain: s.percussion_gain,
      iem_send: s.percussion_iem_send,
      follow_sections: true,
    };
    if (source.startsWith('session:')) {
      const id = source.slice('session:'.length);
      const found = this.stage.drumLoopSessions().find((sess) => sess.id === id);
      if (found) {
        return {
          style: found.style,
          lock: buildPercussionLockFromSession(found, startSectionId, defaults),
        };
      }
    }
    if (source.startsWith('custom:')) {
      const id = source.slice('custom:'.length);
      const found =
        this.stage.percussionLoops().find((lp) => lp.id === id) ??
        (s.percussion_custom_pattern?.id === id ? s.percussion_custom_pattern : null);
      if (found) {
        return {
          style: this.newStandaloneStyle(),
          lock: buildPercussionLockFromCustomLoop(found, startSectionId, {
            mode: 'PercussionOnly',
            style: this.newStandaloneStyle(),
            intensity: 'Medium',
            gain: defaults.gain,
            iem_send: defaults.iem_send,
            follow_sections: true,
            room_mix: s.percussion_room_mix,
            kit_name: s.percussion_kit_name,
            kit_dir: s.percussion_kit_dir,
            channels: s.percussion_channels.length
              ? s.percussion_channels.map((c) => ({ ...c }))
              : defaultPercussionChannels(),
          }),
        };
      }
    }
    const style = (
      source.startsWith('style:') ? source.slice('style:'.length) : this.newStandaloneStyle()
    ) as PercussionStyle;
    return {
      style,
      lock: buildPercussionLockFromStyle(style, startSectionId, {
        mode: 'PercussionOnly',
        style,
        intensity: 'Medium',
        gain: defaults.gain,
        iem_send: defaults.iem_send,
        follow_sections: true,
        room_mix: s.percussion_room_mix,
        kit_name: s.percussion_kit_name,
        kit_dir: s.percussion_kit_dir,
        channels: s.percussion_channels.length
          ? s.percussion_channels.map((c) => ({ ...c }))
          : defaultPercussionChannels(),
      }),
    };
  }

  async createStandaloneSlot(andOpenLoopStudio = false): Promise<void> {
    if (!this.validateStandaloneForm()) return;
    const [numTs, denTs] = parseTimeSignature(this.newStandaloneTimeSig());
    const kind = this.newStandaloneKind();
    const bpm = this.parseStandaloneBpm(this.newStandaloneBpm()) ?? 120;
    const cleanTitle = this.newStandaloneTitle().trim() || 'Pad Underscore';
    const resolved =
      kind === 'PercussionGroove'
        ? this.resolveLockForStandaloneSource(
            this.newStandaloneLoopSource(),
            this.newStandaloneStartSection(),
          )
        : { style: null, lock: null };
    const targetSecId = this.newStandaloneSectionId() || null;
    const insertIdx = targetSecId
      ? computeSectionInsertSlot(
          this.snap().setlist_sections,
          this.snap().setlist_items,
          targetSecId,
        )
      : null;

    await this.stage.sendCommand({
      type: 'AddStandaloneSetlistSlot',
      payload: {
        title: cleanTitle,
        slot_kind: kind,
        key: this.newStandaloneKey() || 'G',
        bpm,
        time_signature: [numTs, denTs],
        section_id: targetSecId,
        insert_at: insertIdx,
        percussion_style: resolved.style,
        starting_loop_section_id:
          kind === 'PercussionGroove' ? this.newStandaloneStartSection() : null,
        ambient_pad_enabled: this.newStandaloneAmbientPad(),
        percussion_lock: resolved.lock,
      },
    });
    const newLen = this.snap().setlist_items.length;
    const createdSlot =
      insertIdx !== null
        ? Math.max(0, Math.min(newLen - 1, insertIdx))
        : Math.max(0, newLen - 1);
    this.selectedStudioSlot.set(createdSlot);
    this.addStandaloneOpen.set(false);
    if (andOpenLoopStudio && kind === 'PercussionGroove') {
      this.openInLoopStudio.emit(createdSlot);
    }
  }

  isStudioSlotChecked(slot: number): boolean {
    return this.selectedStudioSlots().includes(slot);
  }

  onToggleStudioMultiSelect(slot: number, event?: MouseEvent): void {
    event?.stopPropagation();
    const orderedSlots = this.snap().setlist_items.map((it) => it.slot);
    const { nextSelected, nextAnchor } = toggleMultiSelectSlot(
      this.selectedStudioSlots(),
      this.selectionAnchorSlot(),
      slot,
      Boolean(event?.shiftKey),
      orderedSlots,
    );
    this.selectedStudioSlots.set(nextSelected);
    this.selectionAnchorSlot.set(nextAnchor);
  }

  async applyStudioBatchEdit(): Promise<void> {
    const slots = this.selectedStudioSlots().filter(
      (s) => s >= 0 && s < this.snap().setlist_items.length,
    );
    if (slots.length === 0) return;

    const patch: SetlistBatchPatch = { slots };
    let changed = false;
    if (this.batchTargetKey()) {
      patch.target_key = this.batchTargetKey();
      changed = true;
    }
    const parsedBpm = parseBatchBpmInput(this.batchBpm());
    if (parsedBpm?.kind === 'reset') {
      patch.bpm_override = null;
      changed = true;
    } else if (parsedBpm?.kind === 'bpm') {
      patch.bpm_override = parsedBpm.value;
      changed = true;
    }
    if (this.batchClickMode() === 'reset') {
      patch.click_mode = null;
      changed = true;
    } else if (this.batchClickMode()) {
      patch.click_mode = this.batchClickMode() as ClickMode;
      changed = true;
    }
    if (this.batchPadEnabled() === 'on') {
      patch.ambient_pad_enabled = true;
      changed = true;
    } else if (this.batchPadEnabled() === 'off') {
      patch.ambient_pad_enabled = false;
      changed = true;
    }
    const parsedXf = parseBatchCrossfadeInput(this.batchCrossfadeSec());
    if (parsedXf !== null) {
      patch.crossfade_sec = parsedXf;
      changed = true;
    }
    if (this.batchSectionId() === '__none__') {
      patch.section_id = null;
      changed = true;
    } else if (this.batchSectionId()) {
      patch.section_id = this.batchSectionId();
      changed = true;
    }
    if (this.batchPercussionMode()) {
      patch.percussion_mode = this.batchPercussionMode() as PercussionMode;
      changed = true;
    }
    const groovePatch = resolveBatchGroovePatch(
      this.batchPercussionStyle(),
      this.stage.percussionLoops(),
      this.snap().percussion_custom_pattern,
      this.stage.drumLoopSessions(),
    );
    if (groovePatch) {
      Object.assign(patch, groovePatch);
      changed = true;
    }
    if (!changed) return;
    await this.stage.sendCommand({ type: 'BatchUpdateSetlistSlots', payload: patch });
  }

  async setSlotBpm(item: SetlistItemSnapshot, bpmStr: string | number): Promise<void> {
    const val = Number(bpmStr);
    if (!Number.isFinite(val) || val < 30 || val > 260) return;
    const rounded = Math.round(val * 10) / 10;
    const batchSlots = resolveBatchTargetSlots(
      this.selectedStudioSlots(),
      item.slot,
      this.snap().setlist_items.length,
    );
    if (batchSlots) {
      await this.stage.sendCommand({
        type: 'BatchUpdateSetlistSlots',
        payload: { slots: batchSlots, bpm_override: rounded },
      });
      return;
    }
    const override = Math.abs(rounded - item.base_bpm) < 0.05 ? null : rounded;
    await this.stage.sendCommand({
      type: 'UpdateSetlistSlotConfig',
      payload: {
        slot: item.slot,
        bpm_override: override,
      },
    });
  }

  async setSlotTransitionMode(item: SetlistItemSnapshot, mode: TransitionMode): Promise<void> {
    const batchSlots = resolveBatchTargetSlots(
      this.selectedStudioSlots(),
      item.slot,
      this.snap().setlist_items.length,
    );
    if (batchSlots) {
      await this.stage.sendCommand({
        type: 'BatchUpdateSetlistSlots',
        payload: { slots: batchSlots, transition_mode: mode },
      });
      return;
    }
    await this.stage.sendCommand({
      type: 'UpdateSetlistSlotConfig',
      payload: {
        slot: item.slot,
        transition_mode: mode,
      },
    });
  }

  async setSlotClickMode(item: SetlistItemSnapshot, mode: ClickMode): Promise<void> {
    const batchSlots = resolveBatchTargetSlots(
      this.selectedStudioSlots(),
      item.slot,
      this.snap().setlist_items.length,
    );
    if (batchSlots) {
      await this.stage.sendCommand({
        type: 'BatchUpdateSetlistSlots',
        payload: { slots: batchSlots, click_mode: mode },
      });
      return;
    }
    await this.stage.sendCommand({
      type: 'UpdateSetlistSlotConfig',
      payload: {
        slot: item.slot,
        click_mode: mode,
      },
    });
  }

  async toggleSlotPad(item: SetlistItemSnapshot): Promise<void> {
    const nextPad = !item.ambient_pad_enabled;
    const batchSlots = resolveBatchTargetSlots(
      this.selectedStudioSlots(),
      item.slot,
      this.snap().setlist_items.length,
    );
    if (batchSlots) {
      await this.stage.sendCommand({
        type: 'BatchUpdateSetlistSlots',
        payload: { slots: batchSlots, ambient_pad_enabled: nextPad },
      });
      return;
    }
    await this.stage.sendCommand({
      type: 'UpdateSetlistSlotConfig',
      payload: {
        slot: item.slot,
        ambient_pad_enabled: nextPad,
      },
    });
  }

  private async dispatchStudioBatchFields(fields: Omit<SetlistBatchPatch, 'slots'>): Promise<void> {
    const slots = this.selectedStudioSlots().filter(
      (s) => s >= 0 && s < this.snap().setlist_items.length,
    );
    if (slots.length === 0) return;
    await this.stage.sendCommand({
      type: 'BatchUpdateSetlistSlots',
      payload: { slots, ...fields },
    });
  }

  onStudioBatchKeyChange(val: string): void {
    this.batchTargetKey.set(val);
    if (val) void this.dispatchStudioBatchFields({ target_key: val });
  }

  onStudioBatchClickChange(val: string): void {
    this.batchClickMode.set(val);
    if (val === 'reset') void this.dispatchStudioBatchFields({ click_mode: null });
    else if (val) void this.dispatchStudioBatchFields({ click_mode: val as ClickMode });
  }

  onStudioBatchPadChange(val: string): void {
    this.batchPadEnabled.set(val);
    if (val === 'on') void this.dispatchStudioBatchFields({ ambient_pad_enabled: true });
    else if (val === 'off') void this.dispatchStudioBatchFields({ ambient_pad_enabled: false });
  }

  onStudioBatchSectionChange(val: string): void {
    this.batchSectionId.set(val);
    if (val === '__none__') void this.dispatchStudioBatchFields({ section_id: null });
    else if (val) void this.dispatchStudioBatchFields({ section_id: val });
  }

  onStudioBatchPercChange(val: string): void {
    this.batchPercussionMode.set(val);
    if (val) void this.dispatchStudioBatchFields({ percussion_mode: val as PercussionMode });
  }

  onStudioBatchPercStyleChange(val: string): void {
    this.batchPercussionStyle.set(val);
    const groovePatch = resolveBatchGroovePatch(
      val,
      this.stage.percussionLoops(),
      this.snap().percussion_custom_pattern,
      this.stage.drumLoopSessions(),
    );
    if (groovePatch) {
      void this.dispatchStudioBatchFields(groovePatch);
    }
  }

  unsavedCustomLoopPattern() {
    const custom = this.snap().percussion_custom_pattern;
    if (!custom) return null;
    return this.stage.percussionLoops().some((l) => l.id === custom.id) ? null : custom;
  }

  onStudioBatchBpmChange(val: string | number): void {
    const nextStr = String(val ?? '');
    this.batchBpm.set(nextStr);
    const parsed = parseBatchBpmInput(nextStr);
    if (parsed?.kind === 'reset') {
      void this.dispatchStudioBatchFields({ bpm_override: null });
    } else if (parsed?.kind === 'bpm') {
      void this.dispatchStudioBatchFields({ bpm_override: parsed.value });
    }
  }

  onStudioBatchCrossfadeChange(val: string | number): void {
    const nextStr = String(val ?? '');
    this.batchCrossfadeSec.set(nextStr);
    const xf = parseBatchCrossfadeInput(nextStr);
    if (xf !== null) {
      void this.dispatchStudioBatchFields({ crossfade_sec: xf });
    }
  }

  async clearSlotPadLock(item: SetlistItemSnapshot): Promise<void> {
    await this.stage.sendCommand({ type: 'ClearSlotPadLock', payload: item.slot });
  }

  async moveSlot(from: number, to: number): Promise<void> {
    if (to < 0 || to >= this.snap().setlist_items.length) return;
    await this.stage.sendCommand({
      type: 'MoveSetlistSlot',
      payload: { from, to },
    });
    this.selectedStudioSlot.set(to);
  }

  async removeSlot(slot: number): Promise<void> {
    await this.stage.sendCommand({ type: 'RemoveSetlistSlot', payload: slot });
  }

  async clearSetlist(): Promise<void> {
    await this.stage.sendCommand({ type: 'ClearSetlist' });
    this.stage.activeSetlistPath.set(null);
    this.selectedStudioSlot.set(null);
    this.selectedStudioSlots.set([]);
    this.activeTargetSectionId.set(null);
  }

  hasCurrentSetlistContent(): boolean {
    const cur = this.snap();
    return cur.setlist_items.length > 0 || cur.setlist_sections.length > 0;
  }

  toggleNewSetlist(): void {
    const next = !this.newSetlistOpen();
    this.newSetlistOpen.set(next);
    if (next) {
      this.newSetlistStarter.set('sunday-service');
      this.newSetlistSaveCurrent.set(true);
      this.newSetlistName.set('');
    }
  }

  async createNewSetlist(saveAsCustomPath = false): Promise<void> {
    if (this.newSetlistBusy()) return;
    this.newSetlistBusy.set(true);
    try {
      const sections =
        this.newSetlistStarter() === 'sunday-service' ? buildSundayServiceSections() : [];
      const ok = await this.stage.createNewSetlist({
        name: this.newSetlistName(),
        saveCurrent: this.newSetlistSaveCurrent(),
        saveAsCustomPath,
        sections,
      });
      if (ok) {
        this.selectedStudioSlot.set(null);
        this.selectedStudioSlots.set([]);
        this.selectionAnchorSlot.set(null);
        this.activeTargetSectionId.set(sections[0]?.id ?? null);
        this.newSetlistName.set('');
        this.newSetlistOpen.set(false);
      }
    } finally {
      this.newSetlistBusy.set(false);
    }
  }

  async linkNewFolderViaPicker(): Promise<void> {
    const picked = await this.stage.pickSongFolder();
    if (picked) {
      await this.stage.linkLibraryFolder(picked);
    }
  }

  async linkFolderFromInput(): Promise<void> {
    const raw = this.linkFolderInput().trim();
    if (!raw) return;
    await this.stage.linkLibraryFolder(raw);
    this.linkFolderInput.set('');
  }

  async changeLibraryRootViaPicker(): Promise<void> {
    const picked = await this.stage.pickSongFolder();
    if (picked) {
      await this.stage.saveLibraryConfig({
        ...this.stage.libraryConfig(),
        library_root: picked,
      });
    }
  }

  async changeSetlistsRootViaPicker(): Promise<void> {
    const picked = await this.stage.pickSongFolder();
    if (picked) {
      await this.stage.saveLibraryConfig({
        ...this.stage.libraryConfig(),
        setlists_root: picked,
      });
    }
  }

  toggleAiSetup(): void {
    const next = !this.showAiSetup();
    this.showAiSetup.set(next);
    if (next) {
      void this.stage.loadAiHarnessInfo();
    }
  }

  copyAiText(label: string, text: string): void {
    if (typeof navigator !== 'undefined' && navigator.clipboard) {
      void navigator.clipboard.writeText(text);
    }
    this.copiedAiLabel.set(label);
    setTimeout(() => {
      if (this.copiedAiLabel() === label) {
        this.copiedAiLabel.set(null);
      }
    }, 2000);
  }

  libraryEntryForSlot(item: SetlistItemSnapshot): LibrarySongEntry | null {
    if (!item.song_dir || (item.slot_kind ?? 'SongBundle') !== 'SongBundle') {
      return null;
    }
    return (
      this.stage
        .libraryEntries()
        .find((e) => e.dir === item.song_dir || e.song_id === item.song_id) ?? null
    );
  }

  slotNeedsReview(item: SetlistItemSnapshot): boolean {
    return Boolean(this.libraryEntryForSlot(item)?.provenance?.needs_review);
  }

  @HostListener('window:keydown', ['$event'])
  protected onStudioKeydown(ev: KeyboardEvent): void {
    if (ev.key === 'Escape') {
      if (this.saveAsOpen()) {
        ev.preventDefault();
        this.saveAsOpen.set(false);
        return;
      }
      if (this.newSetlistOpen()) {
        ev.preventDefault();
        this.newSetlistOpen.set(false);
        return;
      }
      if (this.addStandaloneOpen()) {
        ev.preventDefault();
        this.addStandaloneOpen.set(false);
        return;
      }
    }
    if ((ev.metaKey || ev.ctrlKey) && ev.key.toLowerCase() === 's') {
      ev.preventDefault();
      void this.saveSetlistChanges();
      return;
    }
    const targetEl = ev.target as HTMLElement | null;
    const isTextField =
      targetEl?.tagName === 'INPUT' ||
      targetEl?.tagName === 'TEXTAREA' ||
      Boolean(targetEl?.isContentEditable);
    if (!isTextField && (ev.metaKey || ev.ctrlKey)) {
      const k = ev.key.toLowerCase();
      if (k === 'z' && !ev.shiftKey) {
        ev.preventDefault();
        void this.stage.undoSetlist();
        return;
      }
      if ((k === 'z' && ev.shiftKey) || (ev.ctrlKey && k === 'y')) {
        ev.preventDefault();
        void this.stage.redoSetlist();
        return;
      }
    }
  }

  async loadManagedSetlist(summary: SetlistSummary): Promise<void> {
    const loaded = await this.stage.loadSetlistFromDisk(summary.path);
    if (loaded) {
      await this.stage.sendCommand({ type: 'LoadSetlist', payload: loaded });
      this.stage.markSetlistSaved();
      this.stage.dismissExternalSyncNotice();
      this.showSavedSetlists.set(false);
    }
  }

  async openSetlistFile(): Promise<void> {
    const file = await this.stage.pickOpenSetlistFile();
    if (!file) return;
    const loaded = await this.stage.loadSetlistFromDisk(file);
    if (loaded) {
      await this.stage.sendCommand({ type: 'LoadSetlist', payload: loaded });
      this.stage.markSetlistSaved();
    }
  }

  async saveSetlistChanges(): Promise<void> {
    await this.stage.saveCurrentSetlistChanges();
  }

  openSaveAsDrawer(): void {
    const next = !this.saveAsOpen();
    this.saveAsOpen.set(next);
    if (next) {
      this.saveAsName.set(`${this.snap().setlist_name} Copy`);
      this.newSetlistOpen.set(false);
    }
  }

  async saveSetlistAsManaged(): Promise<void> {
    const ok = await this.stage.saveCurrentSetlistAsManaged(this.saveAsName());
    if (ok) {
      this.saveAsOpen.set(false);
    }
  }

  async saveSetlistAsFile(): Promise<void> {
    const ok = await this.stage.saveCurrentSetlistAsFile(this.saveAsName());
    if (ok) {
      this.saveAsOpen.set(false);
    }
  }
}

