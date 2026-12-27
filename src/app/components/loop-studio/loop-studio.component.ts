import { DecimalPipe } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  EventEmitter,
  HostListener,
  OnDestroy,
  OnInit,
  Output,
  computed,
  effect,
  inject,
  input,
  signal,
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import { HlmBadgeImports } from '@spartan-ng/helm/badge';
import { HlmButtonImports } from '@spartan-ng/helm/button';
import { HlmCardImports } from '@spartan-ng/helm/card';
import { HlmSliderImports } from '@spartan-ng/helm/slider';
import { HlmSwitchImports } from '@spartan-ng/helm/switch';
import {
  INSTRUMENT_CATEGORIES,
  PERCUSSION_INSTRUMENT_META,
  PERCUSSION_STYLE_OPTIONS,
  defaultInstrumentSoundShaper,
  defaultLoopSections,
  type CustomPatternHit,
  type CustomPercussionPattern,
  type DrumLoopSessionPreset,
  type GrooveIntensity,
  type HitVariant,
  type InstrumentCategory,
  type InstrumentSoundShaper,
  type LoopSectionDef,
  type PercussionInstrument,
  type PercussionInstrumentMeta,
  type PercussionLockConfig,
  type PercussionMode,
  type PercussionStyle,
  type SavedInstrumentSound,
  type SetlistItemSnapshot,
  type SoundLayerSpec,
  type StudioKitProfile,
} from '../../models/engine.models';
import { buildPercussionLockFromSession } from '../../models/setlist.helpers';
import {
  LOOP_TIME_SIGNATURE_OPTIONS,
  applyBarGrooveQuickFill,
  applyTurnaroundFillToBar,
  changePatternTimeSignature,
  clearBarHits,
  cloneCustomPattern,
  copyBarHits,
  expandPatternBars,
  formatTimeSignature,
  getBeatColumnMeta,
  getDefaultGridOptionForTimeSignature,
  getGridOptionsForTimeSignature,
  normalizePattern,
  parseTimeSignature,
  rescalePatternGrid,
  resolvePatternTimeSignature,
  sanitizeLoopId,
  type BarQuickPreset,
  type GridSubdivisionOption,
  type TimeSignatureTuple,
} from '../../models/loop-pattern.helpers';
import { CHROMATIC_KEYS, PsalmStageService } from '../../services/psalm-stage.service';

export type BarViewScope = 'all' | 0 | 1 | 2 | 3;

export interface VisibleStepColumn {
  bar: number;
  localStep: number;
  globalStep: number;
  beatStart: boolean;
  majorBeatStart: boolean;
  beatNumber: number | null;
  barStart: boolean;
  beatGroupIndex: number;
}

export interface VisibleBarColumnGroup {
  bar: number;
  columns: VisibleStepColumn[];
}
export type LoopAttachTab = 'songs' | 'setlist' | 'new-slot';
export type LoopAttachMode = 'smart' | 'Layer' | 'PercussionOnly';

export interface UnifiedSavedLoopItem {
  id: string;
  name: string;
  kind: 'session' | 'legacy';
  bpm: number | null;
  timeSignature: string;
  badge: string;
  hitCount: number;
  session?: DrumLoopSessionPreset;
  legacy?: CustomPercussionPattern;
}

const DEFAULT_STARTER_RACK: PercussionInstrument[] = [
  'Kick',
  'Snare',
  'HiHat',
  'HandDrums',
  'Tambourine',
  'Shaker',
  'Claps',
];

function intensityAllows(minReq: GrooveIntensity, active: GrooveIntensity): boolean {
  if (minReq === 'Low') return true;
  if (minReq === 'Medium') return active === 'Medium' || active === 'High';
  return active === 'High';
}

function buildSectionPatternsFromBase(
  base: CustomPercussionPattern,
  sections: LoopSectionDef[],
): LoopSectionDef[] {
  return sections.map((sec) => {
    const muted = new Set(sec.muted_instruments ?? []);
    const filteredHits = base.hits
      .filter((h) => intensityAllows(h.min_intensity, sec.intensity) && !muted.has(h.instrument))
      .map((h) => ({ ...h, min_intensity: 'Low' as GrooveIntensity }));
    return {
      ...sec,
      muted_instruments: [],
      custom_pattern: normalizePattern({
        ...base,
        id: `${base.id}-${sec.id}`,
        name: `${base.name} - ${sec.name}`,
        hits: filteredHits,
      }),
    };
  });
}

function deriveDynamicSectionsFromGroove(
  base: CustomPercussionPattern,
  existingSections: LoopSectionDef[],
): LoopSectionDef[] {
  const norm = normalizePattern(base);
  const quietInstruments = new Set<PercussionInstrument>([
    'Kick',
    'Shaker',
    'Sekere',
    'Maracas',
    'HiHat',
    'Clave',
    'HandDrums',
  ]);
  const buildInstruments = new Set<PercussionInstrument>([
    'Kick',
    'Snare',
    'HiHat',
    'HandDrums',
    'Djembe',
    'Gangan',
    'Shaker',
    'Sekere',
    'Tambourine',
    'Claps',
    'Toms',
    'Clave',
  ]);
  const template = existingSections.length >= 4 ? existingSections : defaultLoopSections();
  return template.map((sec) => {
    let hits: CustomPatternHit[];
    if (sec.id === 'quiet' || sec.intensity === 'Low') {
      hits = norm.hits
        .filter((h) => quietInstruments.has(h.instrument))
        .map((h) => ({ ...h, velocity: Math.max(0.35, Math.min(0.8, h.velocity * 0.85)) }));
    } else if (sec.id === 'build') {
      hits = norm.hits.filter((h) => buildInstruments.has(h.instrument)).map((h) => ({ ...h }));
    } else if (sec.id === 'full' || sec.intensity === 'High') {
      hits = norm.hits.map((h) => ({ ...h, velocity: Math.min(1.0, h.velocity * 1.05) }));
    } else {
      hits = norm.hits.map((h) => ({ ...h }));
    }
    return {
      ...sec,
      muted_instruments: [],
      custom_pattern: normalizePattern({
        ...cloneCustomPattern(norm),
        id: `${sanitizeLoopId(norm.name)}-${sec.id}`,
        hits,
      }),
    };
  });
}

@Component({
  selector: 'app-loop-studio',
  standalone: true,
  imports: [
    DecimalPipe,
    FormsModule,
    HlmButtonImports,
    HlmBadgeImports,
    HlmCardImports,
    HlmSliderImports,
    HlmSwitchImports,
  ],
  templateUrl: './loop-studio.component.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class LoopStudioComponent implements OnInit, OnDestroy {
  readonly targetSetlistSlot = input<number | null>(null);
  @Output() readonly goToStage = new EventEmitter<void>();
  @Output() readonly returnToSetlistStudio = new EventEmitter<void>();

  protected readonly stage = inject(PsalmStageService);
  protected readonly snap = this.stage.snapshot;
  protected readonly chromaticKeys = CHROMATIC_KEYS;
  protected readonly targetSlotItem = computed<SetlistItemSnapshot | null>(() => {
    const slot = this.targetSetlistSlot();
    if (slot === null) return null;
    return this.snap().setlist_items[slot] ?? null;
  });
  protected readonly syncSlotTempoOnAttach = signal<boolean>(true);

  protected readonly instrumentMeta = PERCUSSION_INSTRUMENT_META;
  protected readonly instrumentCategories = INSTRUMENT_CATEGORIES;
  protected readonly allInstrumentsByCategory = INSTRUMENT_CATEGORIES.map((cat) => ({
    ...cat,
    items: PERCUSSION_INSTRUMENT_META.filter((m) => m.category === cat.id),
  }));
  protected readonly styleOptions = PERCUSSION_STYLE_OPTIONS;
  protected readonly timeSignatureOptions = LOOP_TIME_SIGNATURE_OPTIONS;

  // Sidebar Library state
  protected readonly librarySidebarOpen = signal<boolean>(true);
  private sidebarAutoCollapsedForAllBars = false;
  protected readonly libraryTab = signal<'my' | 'starters'>('my');
  protected readonly librarySearch = signal<string>('');
  protected readonly confirmDeleteLoopKey = signal<string | null>(null);

  // Progressive disclosure drawers
  protected readonly soundMixOpen = signal<boolean>(false);
  protected readonly exportDrawerOpen = signal<boolean>(false);
  protected readonly quickToolsOpen = signal<boolean>(false);
  protected readonly expandedTrackInstrument = signal<PercussionInstrument | null>(null);

  // Instrument Sound Editor state
  protected readonly instSoundName = signal<string>('');
  protected readonly instSoundDefault = signal<boolean>(false);
  protected readonly instSoundSavedDigest = signal<string>('');
  protected readonly instSoundSaveAsOpen = signal<boolean>(false);
  protected readonly instSoundSaveAsName = signal<string>('');
  protected readonly instSoundConfirmDelete = signal<boolean>(false);
  protected readonly instSoundStatus = signal<string | null>(null);
  protected readonly instSoundLayers = signal<SoundLayerSpec[]>([]);
  protected readonly instSoundKitVariant = signal<HitVariant>('Standard');

  // Sound Packs Drawer state
  protected readonly soundPacksOpen = signal<boolean>(false);
  protected readonly soundPacksTab = signal<'export' | 'import'>('export');
  protected readonly soundPackName = signal<string>('My Worship Sound Pack');
  protected readonly soundPackAuthor = signal<string>('');
  protected readonly soundPackDescription = signal<string>('');
  protected readonly soundPackSelectedIds = signal<string[]>([]);
  protected readonly soundPackImportCreateKit = signal<boolean>(true);
  protected readonly soundPackStatus = signal<string | null>(null);

  // Save As & Attach to Setlist panels
  protected readonly saveAsOpen = signal<boolean>(false);
  protected readonly saveAsName = signal<string>('');
  protected readonly saveAsError = signal<string | null>(null);

  protected readonly attachPanelOpen = signal<boolean>(false);
  protected readonly attachTab = signal<LoopAttachTab>('songs');
  protected readonly attachSelectedSlots = signal<number[]>([]);
  protected readonly attachMode = signal<LoopAttachMode>('smart');
  protected readonly attachSyncTempoMeter = signal<boolean>(false);
  protected readonly attachNewSlotTitle = signal<string>('');
  protected readonly attachNewSlotKey = signal<string>('G');
  protected readonly attachNewSlotSectionId = signal<string>('');

  // Create New Loop from Scratch drawer state
  protected readonly newLoopDrawerOpen = signal<boolean>(false);
  protected readonly newLoopName = signal<string>('');
  protected readonly newLoopStarter = signal<string>('blank');
  protected readonly newLoopTimeSig = signal<string>('4/4');
  protected readonly newLoopBpm = signal<string>('120');
  protected readonly newLoopBars = signal<1 | 2 | 4>(2);
  protected readonly newLoopNameError = signal<string | null>(null);
  protected readonly rackAddInstrumentSelection = signal<string>('');

  // Unified saved loop identity & dirty tracking
  protected readonly loadedLoopId = signal<string | null>(null);
  protected readonly loadedLegacyLoopId = signal<string | null>(null);
  protected readonly savedLoopDigest = signal<string>('');

  // Loop Studio Undo / Redo history (Cmd/Ctrl+Z & Cmd/Ctrl+Shift+Z)
  private readonly loopUndoStack = signal<
    Array<{
      draft: CustomPercussionPattern;
      sessionSections: LoopSectionDef[];
      activeSectionId: string;
      rackInstruments: PercussionInstrument[];
      auditionBpm: number;
    }>
  >([]);
  private readonly loopRedoStack = signal<
    Array<{
      draft: CustomPercussionPattern;
      sessionSections: LoopSectionDef[];
      activeSectionId: string;
      rackInstruments: PercussionInstrument[];
      auditionBpm: number;
    }>
  >([]);
  private suppressLoopUndo = false;
  protected readonly canUndoLoop = computed<boolean>(() => this.loopUndoStack().length > 0);
  protected readonly canRedoLoop = computed<boolean>(() => this.loopRedoStack().length > 0);

  protected readonly draft = signal<CustomPercussionPattern>({
    id: 'sunday-multi-bar-groove',
    name: 'Sunday Multi-Bar Groove',
    steps_per_bar: 16,
    bars_in_cycle: 2,
    swing: 0.04,
    is_compound: false,
    time_signature: [4, 4],
    hits: [],
  });

  protected readonly draftTimeSignature = computed<TimeSignatureTuple>(() =>
    resolvePatternTimeSignature(this.draft()),
  );
  protected readonly draftTimeSignatureKey = computed<string>(() =>
    formatTimeSignature(this.draftTimeSignature()),
  );
  protected readonly gridSubdivisionOptions = computed<GridSubdivisionOption[]>(() => {
    const base = getGridOptionsForTimeSignature(this.draftTimeSignature());
    const spb = this.draft().steps_per_bar;
    if (base.some((o) => o.stepsPerBar === spb)) {
      return base;
    }
    const beats = Math.max(1, this.draftTimeSignature()[0]);
    return [
      ...base,
      {
        stepsPerBar: spb,
        label: `Custom (${spb} Steps)`,
        shortLabel: `Custom (${spb})`,
        stepsPerBeat: Math.max(1, Math.round(spb / beats)),
        isCompound: this.draft().is_compound,
        subdivisionKind: 'sixteenth',
      },
    ];
  });
  protected readonly contextTimeSignature = computed<TimeSignatureTuple>(() => {
    const s = this.snap();
    const slotItem =
      this.targetSlotItem() ??
      (s.active_setlist_slot !== null ? s.setlist_items[s.active_setlist_slot] ?? null : null);
    if (slotItem?.time_signature) {
      return [slotItem.time_signature[0], slotItem.time_signature[1]];
    }
    const beats = Math.max(2, Math.min(16, Math.round(s.beats_per_bar || 4)));
    return [beats, 4];
  });
  protected readonly contextTimeSignatureLabel = computed<string>(() =>
    formatTimeSignature(this.contextTimeSignature()),
  );
  protected readonly canSyncContextTimeSig = computed<boolean>(
    () => this.contextTimeSignatureLabel() !== this.draftTimeSignatureKey(),
  );

  // Multi-Section Drum Loop state
  protected readonly sessionSections = signal<LoopSectionDef[]>(defaultLoopSections());
  protected readonly activeSectionId = signal<string>('groove');
  protected readonly sectionModeEnabled = signal<boolean>(true);
  protected readonly activeSessionId = signal<string>('');
  protected readonly lastClearedSection = signal<{
    sectionId: string;
    sectionName: string;
    hits: CustomPatternHit[];
  } | null>(null);
  protected readonly lastClearedBar = signal<{
    sectionId: string;
    barScope: BarViewScope;
    label: string;
    prevHits: CustomPatternHit[];
  } | null>(null);

  // Dynamic Extensible Instrument Rack & Palette Drawer
  protected readonly rackInstruments = signal<PercussionInstrument[]>([...DEFAULT_STARTER_RACK]);
  protected readonly paletteDrawerOpen = signal<boolean>(false);
  protected readonly paletteCategoryFilter = signal<'All' | InstrumentCategory>('All');
  protected readonly paletteSearch = signal<string>('');

  protected readonly barScope = signal<BarViewScope>(0);
  protected readonly followSetlistBpm = signal<boolean>(true);
  protected readonly auditionBpm = signal<number>(120);
  protected readonly selectedStylePreset = signal<PercussionStyle>('AlujoPraise');
  protected readonly paintIntensity = signal<GrooveIntensity>('Low');
  protected readonly paintVariant = signal<HitVariant>('Standard');
  protected readonly paintVelocity = signal<number>(0.86);

  protected readonly soloedInstruments = signal<PercussionInstrument[]>([]);
  private preSoloEnabled: Partial<Record<PercussionInstrument, boolean>> | null = null;

  protected readonly kitBusy = signal<boolean>(false);
  protected readonly saveStatus = signal<string | null>(null);
  protected readonly exportTitle = signal<string>('Sunday Worship Groove');
  protected readonly exportBars = signal<number>(16);
  protected readonly exportDynamic = signal<boolean>(true);
  protected readonly exportBusy = signal<boolean>(false);
  protected readonly exportStatus = signal<string | null>(null);

  private tapTimestamps: number[] = [];
  private initializedFromEngine = false;
  private loadedTargetSlot: number | null = null;
  private originalTargetSlotLock: PercussionLockConfig | null | undefined = undefined;
  private targetSlotInitialLoopDigest: string | null = null;
  private loadedSessionDefaultBpm: number | null = null;

  protected readonly mySavedLoops = computed<UnifiedSavedLoopItem[]>(() => {
    const q = this.librarySearch().trim().toLowerCase();
    const sessions = this.stage.drumLoopSessions();
    const sessionIds = new Set(sessions.map((s) => s.id));
    const items: UnifiedSavedLoopItem[] = [];

    for (const sess of sessions) {
      const ts = formatTimeSignature(sess.time_signature ?? [4, 4]);
      const hitCount = sess.sections.reduce(
        (sum, sec) => sum + (sec.custom_pattern?.hits.length ?? 0),
        0,
      );
      items.push({
        id: sess.id,
        name: sess.name,
        kind: 'session',
        bpm: Math.round(sess.bpm || 120),
        timeSignature: ts,
        badge: `${sess.sections.length} sec`,
        hitCount,
        session: sess,
      });
    }

    for (const lp of this.stage.percussionLoops()) {
      if (sessionIds.has(lp.id)) continue;
      items.push({
        id: lp.id,
        name: lp.name,
        kind: 'legacy',
        bpm: null,
        timeSignature: formatTimeSignature(resolvePatternTimeSignature(lp)),
        badge: `${lp.bars_in_cycle}B`,
        hitCount: lp.hits.length,
        legacy: lp,
      });
    }

    return items
      .filter(
        (item) =>
          !q ||
          item.name.toLowerCase().includes(q) ||
          item.timeSignature.includes(q) ||
          (item.bpm !== null && String(item.bpm).includes(q)),
      )
      .sort((a, b) => a.name.localeCompare(b.name));
  });

  protected readonly filteredStarterStyles = computed(() => {
    const q = this.librarySearch().trim().toLowerCase();
    return this.styleOptions.filter(
      (opt) =>
        !q ||
        opt.label.toLowerCase().includes(q) ||
        opt.group.toLowerCase().includes(q),
    );
  });

  protected readonly hasSavedLoopLoaded = computed<boolean>(
    () => Boolean(this.loadedLoopId() || this.loadedLegacyLoopId()),
  );

  protected readonly loopDirty = computed<boolean>(() => {
    const baseline = this.savedLoopDigest();
    const curDigest = this.computeLoopDigest();
    if (!baseline) {
      return this.draft().hits.length > 0;
    }
    return curDigest !== baseline;
  });

  constructor() {
    this.stage.loopStudioTransport.set({
      togglePlay: () => this.onToggleAuditionPlay(),
      setBpm: (bpm: number) => this.onBpmChange(bpm),
      adjustBpm: (delta: number) => this.onBpmChange(this.auditionBpm() + delta),
    });

    effect(() => {
      this.stage.loopStudioBpm.set(this.auditionBpm());
    });

    effect(() => {
      this.stage.loopStudioDirty.set(this.loopDirty());
    });

    effect(() => {
      const targetSlot = this.targetSetlistSlot();
      const s = this.snap();
      if (targetSlot !== null && this.loadedTargetSlot !== targetSlot) {
        const item = s.setlist_items[targetSlot];
        if (item) {
          this.loadedTargetSlot = targetSlot;
          this.initializedFromEngine = true;
          this.attachSelectedSlots.set([targetSlot]);
          void this.loadFromTargetSlot(item);
          return;
        }
      }
      if (targetSlot === null && this.loadedTargetSlot !== null) {
        this.loadedTargetSlot = null;
        this.originalTargetSlotLock = undefined;
      }
      if (!this.initializedFromEngine) {
        this.initializedFromEngine = true;
        this.selectedStylePreset.set(s.percussion_style);
        const existingSections = s.loop_sections;
        const hasCustomSectionPatterns = existingSections.some((sec) => Boolean(sec.custom_pattern));
        if (hasCustomSectionPatterns) {
          const clonedSecs = existingSections.map((sec) => ({
            ...sec,
            muted_instruments: [...(sec.muted_instruments ?? [])],
            custom_pattern: sec.custom_pattern
              ? normalizePattern(cloneCustomPattern(sec.custom_pattern))
              : null,
          }));
          this.sessionSections.set(clonedSecs);
          const activeId = s.active_loop_section_id ?? clonedSecs[0]?.id ?? 'groove';
          this.activeSectionId.set(activeId);
          const activeSec = clonedSecs.find((sec) => sec.id === activeId) ?? clonedSecs[0];
          const activeSlotLock =
            s.active_setlist_slot !== null
              ? s.setlist_items[s.active_setlist_slot]?.percussion_lock ?? null
              : null;
          const resolvedId = this.resolveExistingSessionId(
            s.active_loop_session_id ?? activeSlotLock?.loop_session_id,
            s.active_loop_session_name ??
              activeSlotLock?.loop_session_name ??
              activeSec?.custom_pattern?.name,
          );
          const matchedSession = resolvedId
            ? this.stage.drumLoopSessions().find((ds) => ds.id === resolvedId) ?? null
            : null;
          this.loadedLoopId.set(resolvedId);
          this.loadedLegacyLoopId.set(null);
          this.activeSessionId.set(resolvedId ?? '');
          if (matchedSession) {
            this.loadedSessionDefaultBpm = matchedSession.bpm;
            this.followSetlistBpm.set(false);
            this.auditionBpm.set(
              Math.max(40, Math.min(240, Math.round(matchedSession.bpm || 120))),
            );
          }
          if (activeSec?.custom_pattern) {
            const nextName =
              matchedSession?.name ??
              s.active_loop_session_name ??
              activeSlotLock?.loop_session_name ??
              activeSec.custom_pattern.name;
            this.draft.set(
              normalizePattern({
                ...cloneCustomPattern(activeSec.custom_pattern),
                id: resolvedId ?? activeSec.custom_pattern.id,
                name: nextName,
              }),
            );
          }
          this.syncRackFromSections(clonedSecs);
          this.markLoopSaved();
        } else if (s.percussion_custom_pattern) {
          const pat = normalizePattern(cloneCustomPattern(s.percussion_custom_pattern));
          this.draft.set(pat);
          const seeded = buildSectionPatternsFromBase(pat, defaultLoopSections());
          this.sessionSections.set(seeded);
          this.syncRackFromSections(seeded, pat);
          const matchedLegacy = this.stage.percussionLoops().find((l) => l.id === pat.id);
          if (matchedLegacy) {
            this.loadedLegacyLoopId.set(matchedLegacy.id);
          }
          this.markLoopSaved();
        } else {
          void this.onLoadStylePreset(s.percussion_style, 2, false, true);
        }
      }
      if (this.followSetlistBpm()) {
        const setlistBpm = Math.max(40, Math.min(240, Math.round(s.current_bpm || 120)));
        if (this.auditionBpm() !== setlistBpm) {
          this.auditionBpm.set(setlistBpm);
        }
      }
    });
  }

  ngOnInit(): void {
    void this.stage.sendCommand({ type: 'SetStudioStereoMonitor', payload: true });
  }

  ngOnDestroy(): void {
    void this.stage.sendCommand({ type: 'SetStudioStereoMonitor', payload: false });
    this.stage.loopStudioTransport.set(null);
    this.stage.loopStudioDirty.set(false);
  }

  @HostListener('window:keydown', ['$event'])
  protected onLoopStudioKeydown(ev: KeyboardEvent): void {
    // 1. Escape dismisses any open drawer/dialog even while focused inside an input
    if (ev.key === 'Escape') {
      if (this.newLoopDrawerOpen()) {
        ev.preventDefault();
        this.dismissNewLoopDrawer();
        return;
      }
      if (this.instSoundSaveAsOpen()) {
        ev.preventDefault();
        this.instSoundSaveAsOpen.set(false);
        return;
      }
      if (this.instSoundConfirmDelete()) {
        ev.preventDefault();
        this.instSoundConfirmDelete.set(false);
        return;
      }
      if (this.saveAsOpen()) {
        ev.preventDefault();
        this.saveAsOpen.set(false);
        return;
      }
      if (this.soundPacksOpen()) {
        ev.preventDefault();
        this.soundPacksOpen.set(false);
        return;
      }
      if (this.attachPanelOpen()) {
        ev.preventDefault();
        this.attachPanelOpen.set(false);
        return;
      }
      if (this.paletteDrawerOpen()) {
        ev.preventDefault();
        this.paletteDrawerOpen.set(false);
        return;
      }
    }

    if ((ev.metaKey || ev.ctrlKey) && ev.key.toLowerCase() === 's') {
      ev.preventDefault();
      void this.onSaveChanges();
      return;
    }

    // 2. Undo / Redo (do not hijack native undo inside text inputs)
    const targetEl = ev.target as HTMLElement | null;
    const isTextField =
      targetEl?.tagName === 'INPUT' ||
      targetEl?.tagName === 'TEXTAREA' ||
      Boolean(targetEl?.isContentEditable);
    if (!isTextField && (ev.metaKey || ev.ctrlKey)) {
      const k = ev.key.toLowerCase();
      if (k === 'z' && !ev.shiftKey) {
        ev.preventDefault();
        this.onUndoLoop();
        return;
      }
      if ((k === 'z' && ev.shiftKey) || (ev.ctrlKey && k === 'y')) {
        ev.preventDefault();
        this.onRedoLoop();
        return;
      }
    }
  }

  @HostListener('document:mousedown', ['$event'])
  protected onLoopStudioOutsideClick(ev: MouseEvent): void {
    const target = ev.target;
    if (!(target instanceof Element)) return;
    if (
      this.newLoopDrawerOpen() &&
      !target.closest('#loop-studio-new-loop-drawer') &&
      !target.closest('[data-testid="loop-new-blank-btn"]')
    ) {
      this.dismissNewLoopDrawer();
    }
    if (
      this.saveAsOpen() &&
      !target.closest('[data-testid="loop-save-as-drawer"]') &&
      !target.closest('[data-testid="loop-studio-save-as-btn"]')
    ) {
      this.saveAsOpen.set(false);
    }
    if (
      this.soundPacksOpen() &&
      !target.closest('[data-testid="loop-sound-packs-drawer"]') &&
      !target.closest('[data-testid="loop-studio-sound-packs-btn"]')
    ) {
      this.soundPacksOpen.set(false);
    }
    if (
      this.attachPanelOpen() &&
      !target.closest('[data-testid="loop-attach-panel"]') &&
      !target.closest('[data-testid="loop-attach-menu-btn"]')
    ) {
      this.attachPanelOpen.set(false);
    }
  }

  private captureLoopSnapshot() {
    return {
      draft: cloneCustomPattern(this.draft()),
      sessionSections: this.sessionSections().map((sec) => ({
        ...sec,
        muted_instruments: [...(sec.muted_instruments ?? [])],
        custom_pattern: sec.custom_pattern ? cloneCustomPattern(sec.custom_pattern) : null,
      })),
      activeSectionId: this.activeSectionId(),
      rackInstruments: [...this.rackInstruments()],
      auditionBpm: this.auditionBpm(),
    };
  }

  private pushLoopUndo(): void {
    if (this.suppressLoopUndo || !this.initializedFromEngine) return;
    const snap = this.captureLoopSnapshot();
    this.loopUndoStack.update((s) => [...s.slice(-39), snap]);
    this.loopRedoStack.set([]);
  }

  private clearLoopHistory(): void {
    this.loopUndoStack.set([]);
    this.loopRedoStack.set([]);
  }

  private restoreLoopSnapshot(snap: {
    draft: CustomPercussionPattern;
    sessionSections: LoopSectionDef[];
    activeSectionId: string;
    rackInstruments: PercussionInstrument[];
    auditionBpm: number;
  }): void {
    this.suppressLoopUndo = true;
    try {
      const normalized = normalizePattern(cloneCustomPattern(snap.draft));
      this.draft.set(normalized);
      this.sessionSections.set(
        snap.sessionSections.map((sec) => ({
          ...sec,
          muted_instruments: [...(sec.muted_instruments ?? [])],
          custom_pattern: sec.custom_pattern ? cloneCustomPattern(sec.custom_pattern) : null,
        })),
      );
      this.activeSectionId.set(snap.activeSectionId);
      this.rackInstruments.set([...snap.rackInstruments]);
      this.auditionBpm.set(snap.auditionBpm);
      this.lastClearedSection.set(null);
      this.lastClearedBar.set(null);
      void this.stage.sendCommand({ type: 'SetCustomPercussionPattern', payload: normalized });
      if (this.sectionModeEnabled()) {
        this.syncSessionSectionsToEngine();
      }
    } finally {
      this.suppressLoopUndo = false;
    }
  }

  protected onUndoLoop(): void {
    const stack = this.loopUndoStack();
    if (stack.length === 0) return;
    const prev = stack[stack.length - 1];
    const cur = this.captureLoopSnapshot();
    this.loopUndoStack.set(stack.slice(0, -1));
    this.loopRedoStack.update((r) => [...r.slice(-39), cur]);
    this.restoreLoopSnapshot(prev);
    this.saveStatus.set('Undid loop change.');
  }

  protected onRedoLoop(): void {
    const stack = this.loopRedoStack();
    if (stack.length === 0) return;
    const next = stack[stack.length - 1];
    const cur = this.captureLoopSnapshot();
    this.loopRedoStack.set(stack.slice(0, -1));
    this.loopUndoStack.update((u) => [...u.slice(-39), cur]);
    this.restoreLoopSnapshot(next);
    this.saveStatus.set('Redid loop change.');
  }

  protected readonly activeSection = computed<LoopSectionDef | null>(() => {
    const id = this.activeSectionId();
    return this.sessionSections().find((s) => s.id === id) ?? this.sessionSections()[0] ?? null;
  });

  protected readonly rackInstrumentMetas = computed<PercussionInstrumentMeta[]>(() => {
    const active = this.rackInstruments();
    return active
      .map((inst) => PERCUSSION_INSTRUMENT_META.find((m) => m.instrument === inst))
      .filter((m): m is PercussionInstrumentMeta => Boolean(m));
  });

  protected readonly availableInstrumentsByCategory = computed(() => {
    const inRack = new Set(this.rackInstruments());
    return this.allInstrumentsByCategory
      .map((group) => ({
        ...group,
        items: group.items.filter((m) => !inRack.has(m.instrument)),
      }))
      .filter((group) => group.items.length > 0);
  });

  protected readonly filteredPaletteMetas = computed<PercussionInstrumentMeta[]>(() => {
    const cat = this.paletteCategoryFilter();
    const q = this.paletteSearch().trim().toLowerCase();
    return PERCUSSION_INSTRUMENT_META.filter((m) => {
      if (cat !== 'All' && m.category !== cat) return false;
      if (!q) return true;
      return (
        m.label.toLowerCase().includes(q) ||
        m.shortLabel.toLowerCase().includes(q) ||
        m.description.toLowerCase().includes(q)
      );
    });
  });

  protected readonly visibleBars = computed<number[]>(() => {
    const bars = this.draft().bars_in_cycle;
    const scope = this.barScope();
    if (scope === 'all') {
      return Array.from({ length: bars }, (_, i) => i);
    }
    return [Math.min(scope, Math.max(0, bars - 1))];
  });

  protected readonly barIndices = computed<number[]>(() =>
    Array.from({ length: this.draft().bars_in_cycle }, (_, i) => i),
  );

  protected readonly activeFocusedBar = computed<number>(() => {
    const scope = this.barScope();
    if (scope === 'all') return 0;
    return Math.min(scope, Math.max(0, this.draft().bars_in_cycle - 1));
  });

  protected readonly focusedBarHitCount = computed<number>(() => {
    const cur = this.draft();
    if (this.barScope() === 'all') {
      return cur.hits.length;
    }
    const targetBar = this.activeFocusedBar();
    const start = targetBar * cur.steps_per_bar;
    const end = start + cur.steps_per_bar;
    return cur.hits.filter((h) => h.step >= start && h.step < end).length;
  });

  protected readonly playingBarIndex = computed<number | null>(() => {
    const step = this.snap().percussion_current_step;
    if (step === null) return null;
    return Math.floor(step / Math.max(1, this.draft().steps_per_bar));
  });

  protected readonly visibleStepColumns = computed<VisibleStepColumn[]>(() => {
    const d = this.draft();
    const spb = d.steps_per_bar;
    const ts = this.draftTimeSignature();
    const cols: VisibleStepColumn[] = [];
    for (const bar of this.visibleBars()) {
      let beatGroupIndex = 0;
      for (let local = 0; local < spb; local++) {
        const beatMeta = getBeatColumnMeta(ts, spb, local);
        if (local > 0 && beatMeta.beatStart) {
          beatGroupIndex++;
        }
        cols.push({
          bar,
          localStep: local,
          globalStep: bar * spb + local,
          beatStart: beatMeta.beatStart,
          majorBeatStart: beatMeta.majorBeatStart,
          beatNumber: beatMeta.beatNumber,
          barStart: local === 0,
          beatGroupIndex,
        });
      }
    }
    return cols;
  });

  protected readonly visibleBarGroups = computed<VisibleBarColumnGroup[]>(() => {
    const cols = this.visibleStepColumns();
    const byBar = new Map<number, VisibleStepColumn[]>();
    for (const col of cols) {
      let list = byBar.get(col.bar);
      if (!list) {
        list = [];
        byBar.set(col.bar, list);
      }
      list.push(col);
    }
    return this.visibleBars()
      .filter((bar) => byBar.has(bar))
      .map((bar) => ({ bar, columns: byBar.get(bar)! }));
  });

  protected readonly isMultiBarView = computed<boolean>(
    () => this.barScope() === 'all' && this.visibleBars().length > 1,
  );

  protected readonly isCompactMultiBarView = computed<boolean>(
    () => this.barScope() === 'all' && this.visibleStepColumns().length >= 32,
  );

  protected readonly isUltraCompactSteps = computed<boolean>(
    () => this.barScope() === 'all' && this.visibleStepColumns().length >= 48,
  );

  protected readonly requiresHorizontalScrollFloor = computed<boolean>(
    () => this.visibleStepColumns().length > 64,
  );

  protected onSetBarScope(scope: BarViewScope): void {
    this.barScope.set(scope);
    if (scope === 'all' && this.draft().bars_in_cycle >= 3) {
      if (this.librarySidebarOpen()) {
        this.librarySidebarOpen.set(false);
        this.sidebarAutoCollapsedForAllBars = true;
      }
    } else if (scope !== 'all' && this.sidebarAutoCollapsedForAllBars) {
      this.librarySidebarOpen.set(true);
      this.sidebarAutoCollapsedForAllBars = false;
    }
  }

  protected onToggleLibrarySidebar(): void {
    this.sidebarAutoCollapsedForAllBars = false;
    this.librarySidebarOpen.set(!this.librarySidebarOpen());
  }

  private restoreAutoCollapsedSidebar(): void {
    if (this.sidebarAutoCollapsedForAllBars) {
      this.librarySidebarOpen.set(true);
      this.sidebarAutoCollapsedForAllBars = false;
    }
  }

  protected readonly totalHitsCount = computed<number>(() => this.draft().hits.length);

  protected readonly hitLookup = computed<Map<string, CustomPatternHit>>(() => {
    const map = new Map<string, CustomPatternHit>();
    for (const h of this.draft().hits) {
      map.set(`${h.instrument}:${h.step}`, h);
    }
    return map;
  });

  protected getHit(instrument: PercussionInstrument, step: number): CustomPatternHit | undefined {
    return this.hitLookup().get(`${instrument}:${step}`);
  }

  protected isInRack(instrument: PercussionInstrument): boolean {
    return this.rackInstruments().includes(instrument);
  }

  protected isLoopItemActive(item: UnifiedSavedLoopItem): boolean {
    if (item.kind === 'session') {
      return this.loadedLoopId() === item.id;
    }
    return this.loadedLegacyLoopId() === item.id;
  }

  protected getChannelConfig(instrument: PercussionInstrument) {
    const meta = PERCUSSION_INSTRUMENT_META.find((m) => m.instrument === instrument);
    return (
      this.snap().percussion_channels.find((c) => c.instrument === instrument) ?? {
        instrument,
        enabled: true,
        gain: meta?.defaultGain ?? 0.85,
        pan: meta?.defaultPan ?? 0,
        tune_semitones: 0,
        follow_song_key: Boolean(meta?.defaultFollowSongKey),
        sample_path: null,
        shaper: defaultInstrumentSoundShaper(),
        sound_preset_id: null,
        sound_preset_name: null,
      }
    );
  }

  protected getChannelShaper(instrument: PercussionInstrument): InstrumentSoundShaper {
    const ch = this.getChannelConfig(instrument);
    return {
      ...defaultInstrumentSoundShaper(),
      ...(ch.shaper ?? {}),
    };
  }

  protected sampleFileBasename(path: string | null | undefined): string {
    if (!path) return '';
    const parts = path.split(/[/\\]/);
    return parts[parts.length - 1] || path;
  }

  protected isSoloed(instrument: PercussionInstrument): boolean {
    return this.soloedInstruments().includes(instrument);
  }

  protected isChannelSoundCustomized(instrument: PercussionInstrument): boolean {
    const ch = this.getChannelConfig(instrument);
    if (ch.sample_path || ch.sound_preset_id || (ch.tune_semitones ?? 0) !== 0) {
      return true;
    }
    const sh = this.getChannelShaper(instrument);
    return (
      Math.abs(sh.decay - 1.0) > 0.01 ||
      Math.abs(sh.tone) > 0.01 ||
      Math.abs(sh.punch - 0.5) > 0.01 ||
      sh.drive > 0.01 ||
      sh.trim_start > 0.005 ||
      Math.abs(sh.trim_end - 1.0) > 0.005 ||
      Math.abs((sh.stereo_width ?? 1.0) - 1.0) > 0.01
    );
  }

  protected savedSoundsForInstrument(instrument: PercussionInstrument): SavedInstrumentSound[] {
    return this.stage
      .savedInstrumentSounds()
      .filter((s) => s.instrument === instrument)
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  private computeInstrumentSoundDigest(instrument: PercussionInstrument): string {
    const ch = this.getChannelConfig(instrument);
    const sh = this.getChannelShaper(instrument);
    return JSON.stringify({
      sample_path: ch.sample_path ?? null,
      tune: Math.round((ch.tune_semitones ?? 0) * 10) / 10,
      follow: Boolean(ch.follow_song_key),
      pan: Math.round((ch.pan ?? 0) * 100) / 100,
      decay: Math.round(sh.decay * 100) / 100,
      tone: Math.round(sh.tone * 100) / 100,
      punch: Math.round(sh.punch * 100) / 100,
      drive: Math.round(sh.drive * 100) / 100,
      trim_start: Math.round(sh.trim_start * 100) / 100,
      trim_end: Math.round(sh.trim_end * 100) / 100,
      stereo_width: Math.round((sh.stereo_width ?? 1.0) * 100) / 100,
      name: this.instSoundName().trim(),
      isDefault: this.instSoundDefault(),
      kitVariant: this.instSoundKitVariant(),
      layers: this.instSoundLayers().map((l) => ({
        sample_path: l.sample_path,
        gain: Math.round(l.gain * 100) / 100,
        pan: Math.round(l.pan * 100) / 100,
        delay_ms: Math.round(l.delay_ms * 10) / 10,
        tune_semitones: Math.round(l.tune_semitones * 10) / 10,
      })),
    });
  }

  protected isInstrumentSoundDirty(instrument: PercussionInstrument): boolean {
    if (this.expandedTrackInstrument() !== instrument) return false;
    const baseline = this.instSoundSavedDigest();
    if (!baseline) return this.isChannelSoundCustomized(instrument);
    return this.computeInstrumentSoundDigest(instrument) !== baseline;
  }

  protected toggleTrackSettings(instrument: PercussionInstrument): void {
    const next = this.expandedTrackInstrument() === instrument ? null : instrument;
    this.expandedTrackInstrument.set(next);
    this.instSoundSaveAsOpen.set(false);
    this.instSoundConfirmDelete.set(false);
    this.instSoundStatus.set(null);
    if (next) {
      this.syncSoundEditorFromChannel(next);
    }
  }

  private syncSoundEditorFromChannel(instrument: PercussionInstrument): void {
    const ch = this.getChannelConfig(instrument);
    const meta = PERCUSSION_INSTRUMENT_META.find((m) => m.instrument === instrument);
    const savedPreset = ch.sound_preset_id
      ? this.stage.savedInstrumentSounds().find((s) => s.id === ch.sound_preset_id)
      : undefined;
    this.instSoundName.set(
      savedPreset?.name ?? ch.sound_preset_name ?? `Custom ${meta?.shortLabel ?? instrument}`,
    );
    this.instSoundDefault.set(Boolean(savedPreset?.is_default_for_instrument));
    this.instSoundKitVariant.set(savedPreset?.target_variant ?? 'Standard');
    this.instSoundLayers.set(
      (savedPreset?.layers ?? []).map((l) => ({
        ...l,
        shaper: { ...defaultInstrumentSoundShaper(), ...(l.shaper ?? {}) },
      })),
    );
    this.instSoundSavedDigest.set(this.computeInstrumentSoundDigest(instrument));
  }

  protected onAuditionInstrumentVariant(
    instrument: PercussionInstrument,
    variant: HitVariant,
  ): void {
    void this.stage.sendCommand({
      type: 'TriggerPercussionPreview',
      payload: {
        instrument,
        variant,
        velocity: variant === 'Soft' ? 0.68 : variant === 'Accent' ? 0.96 : 0.9,
      },
    });
  }

  protected onUpdateInstrumentShaper(
    instrument: PercussionInstrument,
    patch: Partial<InstrumentSoundShaper>,
  ): void {
    const nextShaper: InstrumentSoundShaper = {
      ...this.getChannelShaper(instrument),
      ...patch,
    };
    if (nextShaper.trim_end < nextShaper.trim_start + 0.05) {
      nextShaper.trim_end = Math.min(1.0, nextShaper.trim_start + 0.05);
    }
    void this.stage.sendCommand({
      type: 'SetPercussionChannel',
      payload: { instrument, shaper: nextShaper },
    });
    this.onAuditionInstrument(instrument);
  }

  protected onUpdateInstrumentPan(instrument: PercussionInstrument, values: number[]): void {
    if (values.length === 0) return;
    void this.stage.sendCommand({
      type: 'SetPercussionChannel',
      payload: { instrument, pan: Math.max(-1, Math.min(1, values[0])) },
    });
  }

  protected onUpdateInstrumentTuneSlider(
    instrument: PercussionInstrument,
    values: number[],
  ): void {
    if (values.length === 0) return;
    void this.stage.sendCommand({
      type: 'SetPercussionChannel',
      payload: { instrument, tune_semitones: Math.round(values[0]) },
    });
  }

  protected async onSelectInstrumentSoundPreset(
    instrument: PercussionInstrument,
    presetId: string,
  ): Promise<void> {
    this.instSoundConfirmDelete.set(false);
    this.instSoundSaveAsOpen.set(false);
    this.instSoundStatus.set(null);
    if (!presetId) {
      await this.onResetInstrumentSound(instrument);
      return;
    }
    const found = this.stage
      .savedInstrumentSounds()
      .find((s) => s.id === presetId && s.instrument === instrument);
    if (!found) return;
    await this.stage.applySavedInstrumentSound(found);
    this.syncSoundEditorFromChannel(instrument);
    this.onAuditionInstrument(instrument);
    this.instSoundStatus.set(`Loaded "${found.name}".`);
  }

  protected async onResetInstrumentSound(instrument: PercussionInstrument): Promise<void> {
    const meta = PERCUSSION_INSTRUMENT_META.find((m) => m.instrument === instrument);
    await this.stage.sendCommand({
      type: 'LoadPercussionInstrumentSample',
      payload: { instrument, path: null },
    });
    await this.stage.sendCommand({
      type: 'SetPercussionChannel',
      payload: {
        instrument,
        pan: meta?.defaultPan ?? 0,
        tune_semitones: 0,
        follow_song_key: Boolean(meta?.defaultFollowSongKey),
        shaper: defaultInstrumentSoundShaper(),
        sound_preset_id: null,
        sound_preset_name: null,
      },
    });
    this.syncSoundEditorFromChannel(instrument);
    this.onAuditionInstrument(instrument);
    this.instSoundStatus.set(`Reset ${meta?.shortLabel ?? instrument} to factory DSP.`);
  }

  private generateUniqueSoundId(baseName: string, excludeId?: string | null): string {
    const base = sanitizeLoopId(baseName);
    const existing = new Set<string>();
    for (const s of this.stage.savedInstrumentSounds()) {
      if (s.id !== excludeId) existing.add(s.id);
    }
    let candidate = base;
    let suffix = 2;
    while (existing.has(candidate)) {
      candidate = `${base}-${suffix++}`;
    }
    return candidate;
  }

  protected async onSaveInstrumentSound(
    instrument: PercussionInstrument,
    saveAsName?: string,
  ): Promise<void> {
    const ch = this.getChannelConfig(instrument);
    const meta = PERCUSSION_INSTRUMENT_META.find((m) => m.instrument === instrument);
    const cleanName =
      (saveAsName ?? this.instSoundName()).trim() || `Custom ${meta?.shortLabel ?? instrument}`;
    const isDuplicate = saveAsName !== undefined;
    const id =
      !isDuplicate && ch.sound_preset_id
        ? ch.sound_preset_id
        : this.generateUniqueSoundId(cleanName, isDuplicate ? null : ch.sound_preset_id);

    const sound: SavedInstrumentSound = {
      id,
      name: cleanName,
      instrument,
      source_sample_path: ch.sample_path ?? null,
      rendered_wav_path: '',
      tune_semitones: ch.tune_semitones ?? 0,
      follow_song_key: Boolean(ch.follow_song_key),
      gain: ch.gain,
      pan: ch.pan,
      shaper: this.getChannelShaper(instrument),
      is_default_for_instrument: isDuplicate ? false : this.instSoundDefault(),
      layers: this.instSoundLayers().length > 0 ? this.instSoundLayers().map((l) => ({ ...l, shaper: { ...l.shaper } })) : undefined,
      target_variant: this.instSoundKitVariant(),
    };

    const nextList = await this.stage.saveInstrumentSound(sound);
    const savedRecord = nextList.find((s) => s.id === id);
    await this.stage.sendCommand({
      type: 'SetPercussionChannel',
      payload: {
        instrument,
        sound_preset_id: id,
        sound_preset_name: cleanName,
      },
    });
    if (savedRecord?.source_sample_path && this.instSoundLayers().length > 0) {
      await this.stage.sendCommand({
        type: 'LoadPercussionInstrumentSample',
        payload: { instrument, path: savedRecord.source_sample_path },
      });
    }
    this.instSoundName.set(cleanName);
    if (isDuplicate) {
      this.instSoundDefault.set(false);
    }
    this.instSoundSaveAsOpen.set(false);
    this.instSoundConfirmDelete.set(false);
    this.instSoundSavedDigest.set(this.computeInstrumentSoundDigest(instrument));
    const defaultNote = sound.is_default_for_instrument
      ? ` (default for new loops)`
      : '';
    this.instSoundStatus.set(`Saved "${cleanName}"${defaultNote}.`);
  }

  protected onOpenInstSoundSaveAs(instrument: PercussionInstrument): void {
    const meta = PERCUSSION_INSTRUMENT_META.find((m) => m.instrument === instrument);
    const base = this.instSoundName().trim() || `Custom ${meta?.shortLabel ?? instrument}`;
    this.instSoundSaveAsName.set(`${base} Copy`);
    this.instSoundSaveAsOpen.set(true);
    this.instSoundConfirmDelete.set(false);
  }

  protected async onConfirmDeleteInstrumentSound(instrument: PercussionInstrument): Promise<void> {
    const ch = this.getChannelConfig(instrument);
    const presetId = ch.sound_preset_id;
    if (!presetId) return;
    const presetName = ch.sound_preset_name ?? presetId;
    await this.stage.deleteInstrumentSound(presetId);
    await this.stage.sendCommand({
      type: 'SetPercussionChannel',
      payload: {
        instrument,
        sound_preset_id: null,
        sound_preset_name: null,
      },
    });
    this.instSoundConfirmDelete.set(false);
    this.syncSoundEditorFromChannel(instrument);
    this.instSoundStatus.set(`Deleted saved sound "${presetName}".`);
  }

  private async applyDefaultInstrumentSounds(): Promise<void> {
    const defaults = this.stage
      .savedInstrumentSounds()
      .filter((s) => s.is_default_for_instrument);
    for (const snd of defaults) {
      await this.stage.applySavedInstrumentSound(snd);
    }
  }

  // --- Stereo Monitor, Multi-Layer Sound Blender, Kit Install & Sound Packs ---

  protected onToggleStereoMonitor(): void {
    const next = !Boolean(this.snap().studio_stereo_monitor);
    void this.stage.sendCommand({ type: 'SetStudioStereoMonitor', payload: next });
  }

  protected onAddSoundLayer(instrument: PercussionInstrument): void {
    const cur = this.instSoundLayers();
    if (cur.length >= 4) return;
    const savedForInst = this.savedSoundsForInstrument(instrument);
    const allSaved = this.stage.savedInstrumentSounds();
    const first = savedForInst[cur.length] ?? savedForInst[0] ?? allSaved[0];
    const ch = this.getChannelConfig(instrument);
    const samplePath =
      first?.source_sample_path || first?.rendered_wav_path || ch.sample_path || '';
    const label = first?.name || (samplePath ? this.sampleFileBasename(samplePath) : `Layer ${cur.length + 1}`);
    this.instSoundLayers.set([
      ...cur,
      {
        sample_path: samplePath,
        label,
        gain: 0.9,
        pan: cur.length === 0 ? -0.15 : cur.length === 1 ? 0.15 : 0.0,
        delay_ms: cur.length * 4,
        tune_semitones: 0,
        shaper: defaultInstrumentSoundShaper(),
      },
    ]);
  }

  protected onRemoveSoundLayer(index: number): void {
    this.instSoundLayers.update((list) => list.filter((_, i) => i !== index));
  }

  protected onUpdateSoundLayer(index: number, patch: Partial<SoundLayerSpec>): void {
    this.instSoundLayers.update((list) =>
      list.map((layer, i) => (i === index ? { ...layer, ...patch } : layer)),
    );
  }

  protected onSelectLayerSavedSound(index: number, soundId: string): void {
    const found = this.stage.savedInstrumentSounds().find((s) => s.id === soundId);
    if (!found) return;
    const path = found.source_sample_path || found.rendered_wav_path;
    this.onUpdateSoundLayer(index, {
      sample_path: path,
      label: found.name,
    });
  }

  protected async onBrowseLayerWav(index: number): Promise<void> {
    const path = await this.stage.browseAudioSampleFile();
    if (!path) return;
    this.onUpdateSoundLayer(index, {
      sample_path: path,
      label: this.sampleFileBasename(path),
    });
  }

  protected async onAuditionLayeredSound(instrument: PercussionInstrument): Promise<void> {
    const layers = this.instSoundLayers().filter((l) => Boolean(l.sample_path?.trim()));
    if (layers.length === 0) {
      this.instSoundStatus.set('Add at least one layer with an audio sample to audition.');
      return;
    }
    const ch = this.getChannelConfig(instrument);
    const preview: SavedInstrumentSound = {
      id: ch.sound_preset_id || 'preview-blend',
      name: this.instSoundName().trim() || `Custom ${instrument}`,
      instrument,
      source_sample_path: null,
      rendered_wav_path: '',
      tune_semitones: ch.tune_semitones ?? 0,
      follow_song_key: Boolean(ch.follow_song_key),
      gain: ch.gain,
      pan: ch.pan,
      shaper: this.getChannelShaper(instrument),
      is_default_for_instrument: false,
      layers,
      target_variant: this.instSoundKitVariant(),
    };
    await this.stage.auditionLayeredInstrumentSound(preview);
    this.instSoundStatus.set(`Auditioning ${layers.length}-layer stereo blend.`);
  }

  protected async onInstallSoundToKit(instrument: PercussionInstrument): Promise<void> {
    const variant = this.instSoundKitVariant();
    const ch = this.getChannelConfig(instrument);
    // Ensure a baked stereo WAV exists before installing into the active kit.
    if (!ch.sound_preset_id || this.isInstrumentSoundDirty(instrument) || this.instSoundLayers().length > 0) {
      await this.onSaveInstrumentSound(instrument);
    }
    const updatedCh = this.getChannelConfig(instrument);
    const savedPreset = updatedCh.sound_preset_id
      ? this.stage.savedInstrumentSounds().find((s) => s.id === updatedCh.sound_preset_id)
      : undefined;
    const sourceWav =
      savedPreset?.rendered_wav_path || savedPreset?.source_sample_path || updatedCh.sample_path || '';
    if (!sourceWav) {
      this.instSoundStatus.set('Save the sound first to generate a WAV file for the kit.');
      return;
    }
    const kitDir =
      this.snap().percussion_kit_dir ?? this.stage.percussionKits()[0]?.dir ?? '';
    if (!kitDir) {
      this.instSoundStatus.set('No active Percussion Kit found. Generate or select a kit first.');
      return;
    }
    const info = await this.stage.installSoundIntoKit(kitDir, instrument, variant, sourceWav);
    const vLabel = variant === 'Standard' ? 'Normal' : variant;
    if (info) {
      this.instSoundStatus.set(
        `Installed "${this.instSoundName().trim() || instrument}" to ${info.name} (${vLabel}).`,
      );
    }
  }

  protected onToggleSoundPacksDrawer(): void {
    const next = !this.soundPacksOpen();
    this.soundPacksOpen.set(next);
    this.soundPackStatus.set(null);
    if (next && this.soundPackSelectedIds().length === 0) {
      this.soundPackSelectedIds.set(this.stage.savedInstrumentSounds().map((s) => s.id));
    }
  }

  protected onToggleSoundPackSelection(id: string): void {
    this.soundPackSelectedIds.update((list) =>
      list.includes(id) ? list.filter((x) => x !== id) : [...list, id],
    );
  }

  protected onSelectAllSoundPackSounds(): void {
    this.soundPackSelectedIds.set(this.stage.savedInstrumentSounds().map((s) => s.id));
  }

  protected onSelectClapSoundPackSounds(): void {
    this.soundPackSelectedIds.set(
      this.stage
        .savedInstrumentSounds()
        .filter((s) => s.instrument === 'Claps')
        .map((s) => s.id),
    );
  }

  protected async onExportSoundPack(): Promise<void> {
    const ids = this.soundPackSelectedIds();
    if (ids.length === 0) {
      this.soundPackStatus.set('Select at least one saved sound to export.');
      return;
    }
    const summary = await this.stage.exportSoundPack(
      ids,
      this.soundPackName().trim() || 'Psalm Stage Sound Pack',
      this.soundPackAuthor().trim(),
      this.soundPackDescription().trim(),
    );
    if (summary) {
      this.soundPackStatus.set(
        `Exported "${summary.name}" (${summary.sound_count} sounds) to ${this.sampleFileBasename(summary.path)}.`,
      );
    }
  }

  protected async onImportSoundPack(): Promise<void> {
    const result = await this.stage.importSoundPack(this.soundPackImportCreateKit());
    if (result) {
      const kitNote = result.created_kit
        ? ` and created kit "${result.created_kit.name}"`
        : '';
      this.soundPackStatus.set(
        `Imported "${result.pack_name}" (${result.imported_sounds.length} sounds)${kitNote}.`,
      );
    }
  }

  // --- Dirty Digest Helpers ---

  private computeLoopDigest(includeBpm = true): string {
    const cur = this.draft();
    const curId = this.activeSectionId();
    const normCur = normalizePattern(cur);
    const sections = this.sessionSections().map((sec) => {
      const pat =
        sec.id === curId
          ? {
              ...cloneCustomPattern(normCur),
              id: `${sanitizeLoopId(normCur.name)}-${sec.id}`,
            }
          : sec.custom_pattern
            ? normalizePattern(sec.custom_pattern)
            : null;
      return {
        id: sec.id,
        name: sec.name,
        intensity: sec.intensity,
        gain_scale: sec.gain_scale,
        hits: (pat?.hits ?? []).map((h) => [h.step, h.instrument, h.variant, h.velocity, h.min_intensity]),
        steps_per_bar: pat?.steps_per_bar ?? normCur.steps_per_bar,
        bars_in_cycle: pat?.bars_in_cycle ?? normCur.bars_in_cycle,
        swing: pat?.swing ?? normCur.swing,
      };
    });
    const s = this.snap();
    return JSON.stringify({
      name: cur.name.trim(),
      ...(includeBpm ? { bpm: Math.round(this.auditionBpm()) } : {}),
      ts: resolvePatternTimeSignature(cur),
      rack: this.rackInstruments(),
      kit_dir: s.percussion_kit_dir ?? null,
      room_mix: Math.round((s.percussion_room_mix ?? 0) * 1000) / 1000,
      channels: s.percussion_channels
        .filter((c) => this.rackInstruments().includes(c.instrument))
        .map((c) => [
          c.instrument,
          c.enabled,
          Math.round(c.gain * 100) / 100,
          c.tune_semitones ?? 0,
          Boolean(c.follow_song_key),
          c.sample_path ?? null,
        ]),
      sections,
    });
  }

  private resolveExistingSessionId(
    preferredId?: string | null,
    preferredName?: string | null,
  ): string | null {
    const sessions = this.stage.drumLoopSessions();
    const cleanId = preferredId?.trim();
    if (cleanId && sessions.some((ds) => ds.id === cleanId)) {
      return cleanId;
    }
    const cleanName = preferredName?.trim().toLowerCase();
    if (cleanName) {
      const byName = sessions.find((ds) => ds.name.trim().toLowerCase() === cleanName);
      if (byName) return byName.id;
    }
    if (cleanId) {
      return cleanId;
    }
    return null;
  }

  private markLoopSaved(): void {
    this.savedLoopDigest.set(this.computeLoopDigest());
  }

  private generateUniqueLoopId(baseName: string, excludeId?: string | null): string {
    const base = sanitizeLoopId(baseName);
    const existing = new Set<string>();
    for (const s of this.stage.drumLoopSessions()) {
      if (s.id !== excludeId) existing.add(s.id);
    }
    for (const l of this.stage.percussionLoops()) {
      if (l.id !== excludeId) existing.add(l.id);
    }
    let candidate = base;
    let suffix = 2;
    while (existing.has(candidate)) {
      candidate = `${base}-${suffix++}`;
    }
    return candidate;
  }

  // --- Extensible Instrument Rack & Palette Actions ---

  protected onAddInstrumentToRack(instrument: PercussionInstrument): void {
    if (!this.rackInstruments().includes(instrument)) {
      this.pushLoopUndo();
    }
    this.rackInstruments.update((list) => (list.includes(instrument) ? list : [...list, instrument]));
    this.onAuditionInstrument(instrument);
  }

  protected onAddSelectedRackInstrument(raw?: string): void {
    const chosen = (raw ?? this.rackAddInstrumentSelection()).trim() as PercussionInstrument;
    if (!chosen) return;
    if (!PERCUSSION_INSTRUMENT_META.some((m) => m.instrument === chosen)) return;
    this.onAddInstrumentToRack(chosen);
    this.rackAddInstrumentSelection.set('');
  }

  protected onSwapRackInstrument(oldInst: PercussionInstrument, nextInstRaw: string): void {
    const nextInst = nextInstRaw as PercussionInstrument;
    if (!nextInst || nextInst === oldInst) return;
    if (!PERCUSSION_INSTRUMENT_META.some((m) => m.instrument === nextInst)) return;
    const curRack = this.rackInstruments();
    if (curRack.includes(nextInst)) return;

    this.pushLoopUndo();
    this.commitDraftIntoActiveSection();
    this.rackInstruments.set(curRack.map((inst) => (inst === oldInst ? nextInst : inst)));
    if (this.expandedTrackInstrument() === oldInst) {
      this.expandedTrackInstrument.set(nextInst);
    }

    const remapPattern = (pat: CustomPercussionPattern): CustomPercussionPattern =>
      normalizePattern({
        ...pat,
        hits: pat.hits.map((h) => (h.instrument === oldInst ? { ...h, instrument: nextInst } : h)),
      });

    const updatedSections = this.sessionSections().map((sec) =>
      sec.custom_pattern ? { ...sec, custom_pattern: remapPattern(sec.custom_pattern) } : sec,
    );
    this.sessionSections.set(updatedSections);

    const updatedDraft = remapPattern(this.draft());
    this.draft.set(updatedDraft);
    void this.stage.sendCommand({ type: 'SetCustomPercussionPattern', payload: updatedDraft });
    if (this.sectionModeEnabled()) {
      this.syncSessionSectionsToEngine();
    }
    this.onAuditionInstrument(nextInst);
  }

  protected onAddCategoryToRack(cat: InstrumentCategory): void {
    const toAdd = PERCUSSION_INSTRUMENT_META.filter((m) => m.category === cat).map(
      (m) => m.instrument,
    );
    this.rackInstruments.update((list) => {
      const set = new Set(list);
      for (const inst of toAdd) set.add(inst);
      return Array.from(set);
    });
  }

  protected onRemoveInstrumentFromRack(instrument: PercussionInstrument): void {
    if (this.rackInstruments().length <= 1) return;
    this.pushLoopUndo();
    this.rackInstruments.update((list) => {
      if (list.length <= 1) return list;
      return list.filter((x) => x !== instrument);
    });
    if (this.expandedTrackInstrument() === instrument) {
      this.expandedTrackInstrument.set(null);
    }
  }

  protected onAdjustInstrumentTune(instrument: PercussionInstrument, delta: number): void {
    const ch = this.getChannelConfig(instrument);
    const next = Math.max(-12, Math.min(12, Math.round((ch.tune_semitones ?? 0) + delta)));
    void this.stage.sendCommand({
      type: 'SetPercussionChannel',
      payload: { instrument, tune_semitones: next },
    });
    this.onAuditionInstrument(instrument);
  }

  protected onToggleInstrumentKeyFollow(instrument: PercussionInstrument): void {
    const ch = this.getChannelConfig(instrument);
    void this.stage.sendCommand({
      type: 'SetPercussionChannel',
      payload: { instrument, follow_song_key: !ch.follow_song_key },
    });
    this.onAuditionInstrument(instrument);
  }

  protected async onPickInstrumentSample(instrument: PercussionInstrument): Promise<void> {
    const path = await this.stage.browseAudioSampleFile();
    if (!path) return;
    await this.stage.sendCommand({
      type: 'LoadPercussionInstrumentSample',
      payload: { instrument, path },
    });
    this.onAuditionInstrument(instrument);
    this.saveStatus.set(`Loaded custom WAV for ${instrument}: ${this.sampleFileBasename(path)}`);
  }

  protected async onClearInstrumentSample(instrument: PercussionInstrument): Promise<void> {
    await this.stage.sendCommand({
      type: 'LoadPercussionInstrumentSample',
      payload: { instrument, path: null },
    });
  }

  // --- Multi-Section Drum Loop Authoring ---

  protected onSelectSectionTab(sectionId: string): void {
    const target = this.sessionSections().find((s) => s.id === sectionId);
    if (!target) return;
    this.lastClearedSection.set(null);
    this.lastClearedBar.set(null);
    this.commitDraftIntoActiveSection();
    this.activeSectionId.set(sectionId);
    const updatedTarget = this.sessionSections().find((s) => s.id === sectionId);
    if (updatedTarget?.custom_pattern) {
      const pat = normalizePattern({
        ...cloneCustomPattern(updatedTarget.custom_pattern),
        name: this.draft().name,
        id: this.draft().id,
      });
      this.draft.set(pat);
      this.ensureRackIncludesPattern(pat);
    }
    if (this.sectionModeEnabled()) {
      void this.stage.sendCommand({ type: 'SetLoopSessionActive', payload: true });
      void this.stage.sendCommand({ type: 'SetLoopSections', payload: this.sessionSections() });
      void this.stage.sendCommand({ type: 'SelectLoopSectionById', payload: sectionId });
    }
  }

  protected onAutoBuildSections(): void {
    this.pushLoopUndo();
    const derived = deriveDynamicSectionsFromGroove(this.draft(), this.sessionSections());
    this.sessionSections.set(derived);
    const curSec = derived.find((s) => s.id === this.activeSectionId()) ?? derived[0];
    if (curSec?.custom_pattern) {
      this.draft.set(
        normalizePattern({
          ...cloneCustomPattern(curSec.custom_pattern),
          id: this.draft().id,
          name: this.draft().name,
        }),
      );
    }
    this.syncSessionSectionsToEngine();
    this.saveStatus.set('Built dynamic Quiet / Groove / Build / Full variations from current pattern');
  }

  protected onCopySectionIntoActive(sourceSectionId: string): void {
    if (!sourceSectionId || sourceSectionId === this.activeSectionId()) return;
    const src = this.sessionSections().find((s) => s.id === sourceSectionId);
    if (!src?.custom_pattern) return;
    const activeSec = this.activeSection();
    if (!activeSec) return;
    const copied = normalizePattern({
      ...cloneCustomPattern(src.custom_pattern),
      id: `${sanitizeLoopId(this.draft().name)}-${activeSec.id}`,
      name: this.draft().name,
    });
    this.applyDraft(copied);
    this.saveStatus.set(`Copied "${src.name}" pattern into "${activeSec.name}"`);
  }

  protected onClearActiveSection(): void {
    const cur = this.draft();
    const activeSec = this.activeSection();
    if (!activeSec || cur.hits.length === 0) return;
    const prevHits = cur.hits.map((h) => ({ ...h }));
    this.applyDraft({ ...cur, hits: [] });
    this.lastClearedSection.set({
      sectionId: activeSec.id,
      sectionName: activeSec.name,
      hits: prevHits,
    });
    this.saveStatus.set(`Cleared all hits in "${activeSec.name}".`);
  }

  protected onUndoClearSection(): void {
    const saved = this.lastClearedSection();
    if (!saved || saved.sectionId !== this.activeSectionId()) return;
    this.applyDraft({
      ...this.draft(),
      hits: saved.hits.map((h) => ({ ...h })),
    });
    this.saveStatus.set(`Restored "${saved.sectionName}" pattern.`);
  }

  protected onUpdateActiveSectionGainScale(pctRaw: number | string): void {
    const pct = Number(pctRaw);
    if (!Number.isFinite(pct)) return;
    const scale = Math.max(0.35, Math.min(1.25, pct / 100));
    const curId = this.activeSectionId();
    this.sessionSections.update((list) =>
      list.map((s) => (s.id === curId ? { ...s, gain_scale: scale } : s)),
    );
    this.syncSessionSectionsToEngine();
  }

  protected onAddSessionSection(): void {
    if (this.sessionSections().length >= 9) return;
    this.pushLoopUndo();
    this.commitDraftIntoActiveSection();
    const curList = this.sessionSections();
    if (curList.length >= 9) return;
    const nextNum = curList.length + 1;
    const newId = `section-${nextNum}-${Date.now().toString().slice(-3)}`;
    const curDraft = this.draft();
    const newSec: LoopSectionDef = {
      id: newId,
      name: `Breakdown ${nextNum}`,
      color: 'violet',
      intensity: 'Low',
      gain_scale: 0.75,
      muted_instruments: [],
      custom_pattern: normalizePattern({
        ...cloneCustomPattern(curDraft),
        id: `${curDraft.id}-${newId}`,
        hits: curDraft.hits.filter(
          (h) => h.instrument === 'Kick' || h.instrument === 'Shaker' || h.instrument === 'Sekere',
        ),
      }),
    };
    this.sessionSections.set([...curList, newSec]);
    this.onSelectSectionTab(newId);
  }

  protected onRemoveSessionSection(sectionId: string): void {
    const curList = this.sessionSections();
    if (curList.length <= 1) return;
    this.pushLoopUndo();
    this.lastClearedSection.set(null);
    this.lastClearedBar.set(null);
    const filtered = curList.filter((s) => s.id !== sectionId);
    this.sessionSections.set(filtered);
    if (this.activeSectionId() === sectionId) {
      this.activeSectionId.set(filtered[0].id);
      if (filtered[0].custom_pattern) {
        this.draft.set(
          normalizePattern({
            ...cloneCustomPattern(filtered[0].custom_pattern),
            name: this.draft().name,
            id: this.draft().id,
          }),
        );
      }
    }
    this.syncSessionSectionsToEngine();
  }

  // --- Unified Build, Save Changes (Overwrite), Save As (Duplicate), Delete ---

  protected buildCurrentSessionPreset(
    idOverride?: string,
    nameOverride?: string,
    bpmOverride?: number,
  ): DrumLoopSessionPreset {
    this.commitDraftIntoActiveSection();
    const s = this.snap();
    const cur = this.draft();
    const cleanName = (nameOverride ?? cur.name).trim() || 'Custom Worship Loop';
    const existingId =
      this.loadedLoopId() ?? this.resolveExistingSessionId(null, cleanName);
    const id = idOverride ?? existingId ?? this.generateUniqueLoopId(cleanName);
    const ts = resolvePatternTimeSignature(cur);
    return {
      id,
      name: cleanName,
      style: this.selectedStylePreset(),
      bpm: bpmOverride ?? this.auditionBpm(),
      time_signature: ts,
      active_instruments: [...this.rackInstruments()],
      kit_dir: s.percussion_kit_dir,
      kit_name: s.percussion_kit_name,
      room_mix: s.percussion_room_mix,
      loop_switch_timing: s.loop_switch_timing,
      loop_transition_accent: s.loop_transition_accent,
      channels: s.percussion_channels.map((c) => ({ ...c })),
      sections: this.sessionSections().map((sec) => ({
        ...sec,
        muted_instruments: [...(sec.muted_instruments ?? [])],
        custom_pattern: sec.custom_pattern ? normalizePattern(sec.custom_pattern) : null,
      })),
    };
  }

  protected async onSaveChanges(bpmOverride?: number): Promise<DrumLoopSessionPreset> {
    const legacyIdToRemove = this.loadedLegacyLoopId();
    const cleanName = this.draft().name.trim() || 'Custom Worship Loop';
    const existingId =
      this.loadedLoopId() ??
      legacyIdToRemove ??
      this.resolveExistingSessionId(null, cleanName) ??
      undefined;
    const preset = this.buildCurrentSessionPreset(existingId, undefined, bpmOverride);
    this.draft.update((d) => ({ ...d, id: preset.id, name: preset.name }));
    await this.stage.saveDrumLoopSession(preset);

    if (legacyIdToRemove) {
      await this.stage.deletePercussionLoop(legacyIdToRemove);
      this.loadedLegacyLoopId.set(null);
    }

    this.loadedLoopId.set(preset.id);
    this.activeSessionId.set(preset.id);

    const updatedSlots = await this.propagateLoopToSetlist(preset, legacyIdToRemove);
    await this.stage.sendCommand({ type: 'ApplyDrumLoopSession', payload: preset });

    this.markLoopSaved();
    const slotSuffix =
      updatedSlots > 0
        ? ` and updated ${updatedSlots} song${updatedSlots === 1 ? '' : 's'} in your setlist`
        : '';
    this.saveStatus.set(`Saved "${preset.name}"${slotSuffix}.`);
    return preset;
  }

  protected onOpenSaveAs(): void {
    const curName = this.draft().name.trim() || 'Custom Worship Loop';
    this.saveAsName.set(`${curName} Copy`);
    this.saveAsError.set(null);
    this.saveAsOpen.set(true);
    this.attachPanelOpen.set(false);
    this.confirmDeleteLoopKey.set(null);
  }

  protected async onConfirmSaveAs(): Promise<void> {
    const cleanName = this.saveAsName().trim();
    if (!cleanName) {
      this.saveAsError.set('Enter a name for the duplicate loop.');
      return;
    }
    const newId = this.generateUniqueLoopId(cleanName);
    const preset = this.buildCurrentSessionPreset(newId, cleanName);
    await this.stage.saveDrumLoopSession(preset);

    this.draft.update((d) => ({ ...d, id: preset.id, name: preset.name }));
    this.exportTitle.set(preset.name);
    this.loadedLoopId.set(preset.id);
    this.loadedLegacyLoopId.set(null);
    this.activeSessionId.set(preset.id);
    this.saveAsOpen.set(false);
    this.saveAsError.set(null);
    this.markLoopSaved();
    this.saveStatus.set(`Saved duplicate loop as "${preset.name}".`);
  }

  private async propagateLoopToSetlist(
    preset: DrumLoopSessionPreset,
    legacyId?: string | null,
  ): Promise<number> {
    const items = this.snap().setlist_items;
    let updatedCount = 0;
    for (const item of items) {
      const lock = item.percussion_lock;
      const matches =
        lock?.loop_session_id === preset.id ||
        lock?.custom_pattern?.id === preset.id ||
        (legacyId ? lock?.custom_pattern?.id === legacyId : false);
      if (!matches || !lock) continue;

      const built = buildPercussionLockFromSession(preset, lock.active_loop_section_id, {
        gain: lock.gain,
        iem_send: lock.iem_send,
        follow_sections: lock.follow_sections,
      });
      await this.stage.sendCommand({
        type: 'UpdateSetlistSlotConfig',
        payload: {
          slot: item.slot,
          percussion_lock: {
            ...built,
            mode: lock.mode === 'Off' ? 'PercussionOnly' : lock.mode,
          },
        },
      });
      updatedCount++;
    }
    return updatedCount;
  }

  protected onLoadUnifiedLoop(item: UnifiedSavedLoopItem): void {
    this.confirmDeleteLoopKey.set(null);
    this.saveAsOpen.set(false);
    this.lastClearedSection.set(null);
    this.lastClearedBar.set(null);
    if (item.kind === 'session' && item.session) {
      void this.onLoadSavedSession(item.session.id);
      return;
    }
    if (item.kind === 'legacy' && item.legacy) {
      this.onLoadSavedLoop(item.legacy.id);
    }
  }

  protected async onDuplicateUnifiedLoop(item: UnifiedSavedLoopItem): Promise<void> {
    this.confirmDeleteLoopKey.set(null);
    if (item.kind === 'session' && item.session) {
      const copyName = `${item.session.name} Copy`;
      const newId = this.generateUniqueLoopId(copyName);
      const copyPreset: DrumLoopSessionPreset = {
        ...item.session,
        id: newId,
        name: copyName,
        active_instruments: [...item.session.active_instruments],
        channels: item.session.channels.map((c) => ({ ...c })),
        sections: item.session.sections.map((sec) => ({
          ...sec,
          muted_instruments: [...(sec.muted_instruments ?? [])],
          custom_pattern: sec.custom_pattern ? cloneCustomPattern(sec.custom_pattern) : null,
        })),
      };
      await this.stage.saveDrumLoopSession(copyPreset);
      await this.onLoadSavedSession(newId);
      this.saveStatus.set(`Duplicated "${item.session.name}" as "${copyName}".`);
      return;
    }
    if (item.kind === 'legacy' && item.legacy) {
      this.onLoadSavedLoop(item.legacy.id);
      this.draft.update((d) => ({ ...d, name: `${item.legacy!.name} Copy` }));
      this.loadedLoopId.set(null);
      this.loadedLegacyLoopId.set(null);
      await this.onSaveChanges();
    }
  }

  protected requestDeleteLoop(key: string): void {
    this.confirmDeleteLoopKey.update((cur) => (cur === key ? null : key));
  }

  protected cancelDeleteLoop(): void {
    this.confirmDeleteLoopKey.set(null);
  }

  protected async onConfirmDeleteLoop(item: UnifiedSavedLoopItem): Promise<void> {
    this.confirmDeleteLoopKey.set(null);
    const wasActive = this.isLoopItemActive(item);
    if (item.kind === 'session') {
      await this.stage.deleteDrumLoopSession(item.id);
    } else {
      await this.stage.deletePercussionLoop(item.id);
      if (this.snap().percussion_custom_pattern?.id === item.id) {
        await this.stage.sendCommand({ type: 'SetCustomPercussionPattern', payload: null });
      }
    }

    if (wasActive) {
      this.resetToFreshBlankDraft('New Loop');
    }
    this.saveStatus.set(`Deleted loop "${item.name}".`);
  }

  protected async onConfirmDeleteActiveLoop(): Promise<void> {
    const sessId = this.loadedLoopId();
    const legId = this.loadedLegacyLoopId();
    const name = this.draft().name || 'Loop';
    this.confirmDeleteLoopKey.set(null);
    if (sessId) {
      await this.stage.deleteDrumLoopSession(sessId);
    } else if (legId) {
      await this.stage.deletePercussionLoop(legId);
      if (this.snap().percussion_custom_pattern?.id === legId) {
        await this.stage.sendCommand({ type: 'SetCustomPercussionPattern', payload: null });
      }
    }
    this.resetToFreshBlankDraft('New Loop');
    this.saveStatus.set(`Deleted loop "${name}".`);
  }

  private resetToFreshBlankDraft(name: string): void {
    const cur = this.draft();
    const ts = resolvePatternTimeSignature(cur);
    const blank = normalizePattern({
      id: sanitizeLoopId(name),
      name,
      steps_per_bar: cur.steps_per_bar,
      bars_in_cycle: 2,
      swing: 0,
      is_compound: cur.is_compound,
      time_signature: ts,
      hits: [],
    });
    const blankSections = defaultLoopSections().map((sec) => ({
      ...sec,
      custom_pattern: { ...cloneCustomPattern(blank), id: `${blank.id}-${sec.id}` },
    }));
    this.loadedLoopId.set(null);
    this.loadedLegacyLoopId.set(null);
    this.activeSessionId.set('');
    this.sessionSections.set(blankSections);
    this.activeSectionId.set('groove');
    this.onSetBarScope(0);
    this.draft.set(blank);
    this.exportTitle.set(name);
    this.markLoopSaved();
  }

  protected async onLoadSavedSession(sessionId: string): Promise<void> {
    const found = this.stage.drumLoopSessions().find((s) => s.id === sessionId);
    if (!found) return;
    this.loadedLoopId.set(found.id);
    this.loadedLegacyLoopId.set(null);
    this.activeSessionId.set(found.id);
    this.selectedStylePreset.set(found.style);
    this.followSetlistBpm.set(false);
    this.auditionBpm.set(Math.max(40, Math.min(240, Math.round(found.bpm || 120))));
    const clonedSections = found.sections.map((sec) => ({
      ...sec,
      muted_instruments: [...(sec.muted_instruments ?? [])],
      custom_pattern: sec.custom_pattern
        ? normalizePattern({
            ...cloneCustomPattern(sec.custom_pattern),
            time_signature: sec.custom_pattern.time_signature ?? found.time_signature,
          })
        : null,
    }));
    this.sessionSections.set(clonedSections);
    const first = clonedSections[0];
    if (first) {
      this.activeSectionId.set(first.id);
      if (first.custom_pattern) {
        this.draft.set(
          normalizePattern({
            ...cloneCustomPattern(first.custom_pattern),
            name: found.name,
            id: found.id,
            time_signature: first.custom_pattern.time_signature ?? found.time_signature,
          }),
        );
      }
    }
    if (found.active_instruments.length > 0) {
      this.rackInstruments.set([...found.active_instruments]);
    } else {
      this.syncRackFromSections(clonedSections);
    }
    this.exportTitle.set(found.name);
    await this.stage.sendCommand({ type: 'ApplyDrumLoopSession', payload: found });
    this.clearLoopHistory();
    this.markLoopSaved();
    this.saveStatus.set(`Loaded "${found.name}"`);
  }

  protected onLoadSavedLoop(loopId: string): void {
    const found = this.stage.percussionLoops().find((l) => l.id === loopId);
    if (!found) return;
    this.onSetBarScope(0);
    this.exportTitle.set(found.name);
    const cloned = normalizePattern(cloneCustomPattern(found));
    this.loadedLoopId.set(null);
    this.loadedLegacyLoopId.set(found.id);
    this.activeSessionId.set('');
    const seeded = buildSectionPatternsFromBase(cloned, defaultLoopSections());
    this.sessionSections.set(seeded);
    this.activeSectionId.set('groove');
    this.ensureRackIncludesPattern(cloned);
    this.draft.set(cloned);
    void this.stage.sendCommand({ type: 'SetCustomPercussionPattern', payload: cloned });
    this.clearLoopHistory();
    this.markLoopSaved();
    this.saveStatus.set(`Loaded "${found.name}"`);
  }

  // --- Attach to Specific Song(s), Entire Setlist, or New Loop Song ---

  protected onToggleAttachPanel(): void {
    const next = !this.attachPanelOpen();
    this.attachPanelOpen.set(next);
    if (next) {
      this.saveAsOpen.set(false);
      this.confirmDeleteLoopKey.set(null);
      const curName = this.draft().name.trim() || 'Custom Worship Loop';
      this.attachNewSlotTitle.set(curName);
      this.attachNewSlotKey.set(this.snap().current_key || 'G');
      const targetSlot = this.targetSetlistSlot();
      if (targetSlot !== null && this.snap().setlist_items[targetSlot]) {
        this.attachSelectedSlots.set([targetSlot]);
        this.attachTab.set('songs');
      } else if (this.snap().setlist_items.length === 0) {
        this.attachTab.set('new-slot');
      } else if (this.attachSelectedSlots().length === 0 && this.snap().active_setlist_slot !== null) {
        this.attachSelectedSlots.set([this.snap().active_setlist_slot!]);
      }
    }
  }

  protected isAttachSlotChecked(slot: number): boolean {
    return this.attachSelectedSlots().includes(slot);
  }

  protected toggleAttachSlot(slot: number): void {
    this.attachSelectedSlots.update((list) =>
      list.includes(slot) ? list.filter((s) => s !== slot) : [...list, slot].sort((a, b) => a - b),
    );
  }

  protected selectAllAttachSlots(): void {
    this.attachSelectedSlots.set(this.snap().setlist_items.map((it) => it.slot));
  }

  protected clearAttachSlots(): void {
    this.attachSelectedSlots.set([]);
  }

  private resolveAttachModeForItem(item: SetlistItemSnapshot, mode: LoopAttachMode): PercussionMode {
    if (mode !== 'smart') return mode;
    return (item.slot_kind ?? 'SongBundle') === 'PercussionGroove' ? 'PercussionOnly' : 'Layer';
  }

  protected async onAttachToSelectedSongs(): Promise<void> {
    const selected = this.attachSelectedSlots().filter(
      (slot) => slot >= 0 && slot < this.snap().setlist_items.length,
    );
    if (selected.length === 0) return;

    const preset = await this.onSaveChanges();
    const s = this.snap();
    const modeChoice = this.attachMode();
    const syncTempo = this.attachSyncTempoMeter();

    for (const slot of selected) {
      const item = s.setlist_items[slot];
      if (!item) continue;
      const effectiveMode = this.resolveAttachModeForItem(item, modeChoice);
      const lock = buildPercussionLockFromSession(preset, this.activeSectionId(), {
        gain: item.percussion_lock?.gain ?? s.percussion_gain,
        iem_send: item.percussion_lock?.iem_send ?? s.percussion_iem_send,
        follow_sections: item.percussion_lock?.follow_sections ?? s.percussion_follow_sections,
      });
      const nextBpm = Math.round(preset.bpm);
      const bpmOverride = Math.abs(nextBpm - item.base_bpm) < 0.05 ? null : nextBpm;
      await this.stage.sendCommand({
        type: 'UpdateSetlistSlotConfig',
        payload: {
          slot: item.slot,
          percussion_lock: { ...lock, mode: effectiveMode },
          ...(syncTempo ? { time_signature: preset.time_signature, bpm_override: bpmOverride } : {}),
        },
      });
    }

    this.attachPanelOpen.set(false);
    this.saveStatus.set(
      `Attached "${preset.name}" to ${selected.length} song${selected.length === 1 ? '' : 's'} in your setlist.`,
    );
  }

  protected async onAttachToEntireSetlist(): Promise<void> {
    const items = this.snap().setlist_items;
    if (items.length === 0) return;

    const preset = await this.onSaveChanges();
    const modeChoice = this.attachMode();

    if (modeChoice === 'smart') {
      const songSlots = items
        .filter((it) => (it.slot_kind ?? 'SongBundle') !== 'PercussionGroove')
        .map((it) => it.slot);
      const loopSlots = items
        .filter((it) => (it.slot_kind ?? 'SongBundle') === 'PercussionGroove')
        .map((it) => it.slot);
      if (songSlots.length > 0) {
        await this.stage.sendCommand({
          type: 'BatchUpdateSetlistSlots',
          payload: {
            slots: songSlots,
            percussion_mode: 'Layer',
            percussion_drum_session: preset,
          },
        });
      }
      if (loopSlots.length > 0) {
        await this.stage.sendCommand({
          type: 'BatchUpdateSetlistSlots',
          payload: {
            slots: loopSlots,
            percussion_mode: 'PercussionOnly',
            percussion_drum_session: preset,
          },
        });
      }
    } else {
      await this.stage.sendCommand({
        type: 'BatchUpdateSetlistSlots',
        payload: {
          slots: items.map((it) => it.slot),
          percussion_mode: modeChoice,
          percussion_drum_session: preset,
        },
      });
    }

    this.attachPanelOpen.set(false);
    this.saveStatus.set(
      `Attached "${preset.name}" to all ${items.length} song${items.length === 1 ? '' : 's'} in "${this.snap().setlist_name}".`,
    );
  }

  protected async onAddSessionToSetlist(): Promise<void> {
    const preset = await this.onSaveChanges();
    const s = this.snap();
    const title = this.attachNewSlotTitle().trim() || preset.name;
    const key = this.attachNewSlotKey() || s.current_key || 'G';
    const sectionId = this.attachNewSlotSectionId() || null;
    const lock = buildPercussionLockFromSession(preset, preset.sections[0]?.id ?? 'quiet', {
      gain: s.percussion_gain,
      iem_send: s.percussion_iem_send,
      follow_sections: s.percussion_follow_sections,
    });
    const nextSlotIdx = s.setlist_items.length;
    await this.stage.sendCommand({
      type: 'AddStandaloneSetlistSlot',
      payload: {
        title,
        slot_kind: 'PercussionGroove',
        key,
        bpm: preset.bpm,
        time_signature: preset.time_signature,
        section_id: sectionId,
        insert_at: null,
        percussion_style: preset.style,
        starting_loop_section_id: preset.sections[0]?.id ?? 'quiet',
        ambient_pad_enabled: false,
        percussion_lock: lock,
      },
    });
    await this.stage.sendCommand({ type: 'SelectSetlistSlot', payload: nextSlotIdx });
    await this.stage.sendCommand({ type: 'ApplyDrumLoopSession', payload: preset });
    await this.stage.sendCommand({ type: 'StopPercussionAudition' });
    this.attachPanelOpen.set(false);
    this.goToStage.emit();
  }

  protected async onSaveAndAttachToTargetSlot(): Promise<void> {
    const item = this.targetSlotItem();
    if (!item) return;
    await this.stage.sendCommand({ type: 'StopPercussionAudition' });
    if (!this.draft().name.trim()) {
      this.draft.update((d) => ({ ...d, name: `${item.title} Loop` }));
    }

    const existingId =
      this.loadedLoopId() ??
      this.resolveExistingSessionId(
        item.percussion_lock?.loop_session_id,
        item.percussion_lock?.loop_session_name ?? this.draft().name,
      );
    const existingSession = existingId
      ? this.stage.drumLoopSessions().find((ds) => ds.id === existingId) ?? null
      : null;
    const loopContentEdited =
      this.targetSlotInitialLoopDigest === null ||
      this.computeLoopDigest(false) !== this.targetSlotInitialLoopDigest;

    // If only the setlist song's tempo changed (not the loop itself), reuse the shared loop
    // without creating a duplicate or overwriting the shared loop's default tempo.
    let preset: DrumLoopSessionPreset;
    if (!loopContentEdited && existingSession) {
      preset = existingSession;
    } else {
      const keepDefaultBpm =
        existingSession !== null ? (this.loadedSessionDefaultBpm ?? existingSession.bpm) : undefined;
      preset = await this.onSaveChanges(keepDefaultBpm);
    }

    const s = this.snap();
    const lock = buildPercussionLockFromSession(preset, this.activeSectionId(), {
      gain: item.percussion_lock?.gain ?? s.percussion_gain,
      iem_send: item.percussion_lock?.iem_send ?? s.percussion_iem_send,
      follow_sections: item.percussion_lock?.follow_sections ?? s.percussion_follow_sections,
    });
    const nextBpm = Math.round(this.auditionBpm());
    const slotBpm = Math.round(item.effective_bpm || item.base_bpm || 120);
    const shouldUpdateBpm = this.syncSlotTempoOnAttach() && nextBpm !== slotBpm;
    const bpmOverride = Math.abs(nextBpm - item.base_bpm) < 0.05 ? null : nextBpm;
    const mode =
      item.percussion_lock?.mode && item.percussion_lock.mode !== 'Off'
        ? item.percussion_lock.mode
        : (item.slot_kind ?? 'SongBundle') === 'PercussionGroove'
          ? 'PercussionOnly'
          : 'Layer';
    await this.stage.sendCommand({
      type: 'UpdateSetlistSlotConfig',
      payload: {
        slot: item.slot,
        percussion_lock: { ...lock, mode },
        time_signature: preset.time_signature,
        ...(shouldUpdateBpm ? { bpm_override: bpmOverride } : {}),
      },
    });
    this.originalTargetSlotLock = undefined;
    this.targetSlotInitialLoopDigest = null;
    this.loadedSessionDefaultBpm = null;
    this.loadedTargetSlot = null;
    this.returnToSetlistStudio.emit();
  }

  protected async onCancelAttachToTargetSlot(): Promise<void> {
    const item = this.targetSlotItem();
    await this.stage.sendCommand({ type: 'StopPercussionAudition' });
    if (item && this.originalTargetSlotLock !== undefined) {
      await this.stage.sendCommand({
        type: 'UpdateSetlistSlotConfig',
        payload: {
          slot: item.slot,
          percussion_lock: this.originalTargetSlotLock,
        },
      });
    }
    this.originalTargetSlotLock = undefined;
    this.loadedTargetSlot = null;
    this.returnToSetlistStudio.emit();
  }

  private cloneLockSnapshot(lock: PercussionLockConfig | null | undefined): PercussionLockConfig | null {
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

  private async loadFromTargetSlot(item: SetlistItemSnapshot): Promise<void> {
    this.originalTargetSlotLock = this.cloneLockSnapshot(item.percussion_lock);
    this.syncSlotTempoOnAttach.set(true);
    this.followSetlistBpm.set(false);
    const slotBpm = Math.max(40, Math.min(240, Math.round(item.effective_bpm || item.base_bpm || 120)));
    this.auditionBpm.set(slotBpm);

    const lock = item.percussion_lock;
    const defaultLoopTitle = `${item.title} Loop`;
    if (lock?.loop_sections && lock.loop_sections.some((sec) => Boolean(sec.custom_pattern))) {
      const resolvedId = this.resolveExistingSessionId(
        lock.loop_session_id,
        lock.loop_session_name,
      );
      const matchedSession = resolvedId
        ? this.stage.drumLoopSessions().find((ds) => ds.id === resolvedId) ?? null
        : null;
      this.loadedLoopId.set(resolvedId);
      this.loadedLegacyLoopId.set(null);
      this.activeSessionId.set(resolvedId ?? '');
      this.loadedSessionDefaultBpm = matchedSession?.bpm ?? null;
      this.selectedStylePreset.set(lock.style);
      const clonedSecs = lock.loop_sections.map((sec) => ({
        ...sec,
        muted_instruments: [...(sec.muted_instruments ?? [])],
        custom_pattern: sec.custom_pattern
          ? normalizePattern({
              ...cloneCustomPattern(sec.custom_pattern),
              time_signature: sec.custom_pattern.time_signature ?? item.time_signature ?? undefined,
            })
          : null,
      }));
      this.sessionSections.set(clonedSecs);
      const activeId =
        (lock.active_loop_section_id &&
        clonedSecs.some((sec) => sec.id === lock.active_loop_section_id)
          ? lock.active_loop_section_id
          : clonedSecs[0]?.id) ?? 'groove';
      this.activeSectionId.set(activeId);
      const activeSec = clonedSecs.find((sec) => sec.id === activeId) ?? clonedSecs[0];
      if (activeSec?.custom_pattern) {
        const sessionTitle = matchedSession?.name ?? lock.loop_session_name ?? defaultLoopTitle;
        this.draft.set(
          normalizePattern({
            ...cloneCustomPattern(activeSec.custom_pattern),
            id: resolvedId || sanitizeLoopId(sessionTitle),
            name: sessionTitle,
            time_signature:
              activeSec.custom_pattern.time_signature ?? item.time_signature ?? undefined,
          }),
        );
      }
      this.syncRackFromSections(clonedSecs);
      this.markLoopSaved();
      this.targetSlotInitialLoopDigest = this.computeLoopDigest(false);
      return;
    }

    if (lock?.custom_pattern) {
      this.loadedLoopId.set(null);
      this.loadedLegacyLoopId.set(lock.custom_pattern.id);
      this.activeSessionId.set('');
      this.selectedStylePreset.set(lock.style);
      const pat = normalizePattern({
        ...cloneCustomPattern(lock.custom_pattern),
        time_signature: lock.custom_pattern.time_signature ?? item.time_signature ?? undefined,
      });
      this.draft.set(pat);
      const baseSecs =
        lock.loop_sections && lock.loop_sections.length > 0
          ? lock.loop_sections.map((sec) => ({
              ...sec,
              muted_instruments: [...(sec.muted_instruments ?? [])],
              custom_pattern: null,
            }))
          : defaultLoopSections();
      const seeded = buildSectionPatternsFromBase(pat, baseSecs);
      this.sessionSections.set(seeded);
      const activeId =
        (lock.active_loop_section_id && seeded.some((sec) => sec.id === lock.active_loop_section_id)
          ? lock.active_loop_section_id
          : seeded[1]?.id ?? seeded[0]?.id) ?? 'groove';
      this.activeSectionId.set(activeId);
      this.syncRackFromSections(seeded, pat);
      this.markLoopSaved();
      return;
    }

    this.loadedLoopId.set(null);
    this.loadedLegacyLoopId.set(null);
    this.activeSessionId.set('');
    const slotTs = item.time_signature ?? null;
    const style: PercussionStyle =
      lock?.style ??
      (slotTs?.[0] === 12 ? 'Woro' : slotTs?.[0] === 6 && slotTs?.[1] === 8 ? 'Worship68' : 'Worship44');
    await this.onLoadStylePreset(style, 2, false, false);
    this.draft.update((d) => ({
      ...d,
      id: sanitizeLoopId(defaultLoopTitle),
      name: defaultLoopTitle,
    }));
    if (slotTs && formatTimeSignature(slotTs) !== this.draftTimeSignatureKey()) {
      this.onSetTimeSignature(formatTimeSignature(slotTs));
    }
    this.exportTitle.set(defaultLoopTitle);
    this.markLoopSaved();
  }

  // --- Transport, Tempo & Style Preset Actions ---

  protected onToggleAuditionPlay(): void {
    const s = this.snap();
    if (s.percussion_audition_playing) {
      void this.stage.sendCommand({ type: 'StopPercussionAudition' });
      return;
    }
    this.commitDraftIntoActiveSection();
    const pat = normalizePattern(this.draft());
    this.draft.set(pat);
    if (this.sectionModeEnabled()) {
      void this.stage.sendCommand({ type: 'SetLoopSessionActive', payload: true });
      void this.stage.sendCommand({ type: 'SetLoopSections', payload: this.sessionSections() });
      void this.stage.sendCommand({
        type: 'SelectLoopSectionById',
        payload: this.activeSectionId(),
      });
    } else {
      void this.stage.sendCommand({ type: 'SetLoopSessionActive', payload: false });
      void this.stage.sendCommand({ type: 'SetCustomPercussionPattern', payload: pat });
    }
    const bpm = this.followSetlistBpm()
      ? Math.max(40, Math.min(240, s.current_bpm || this.auditionBpm()))
      : this.auditionBpm();
    const beatsPerBar = Math.max(2, this.draftTimeSignature()[0] || 4);
    void this.stage.sendCommand({
      type: 'StartPercussionAudition',
      payload: {
        bpm,
        beats_per_bar: beatsPerBar,
        with_click: true,
      },
    });
  }

  protected onSyncToSetlistBpm(): void {
    this.followSetlistBpm.set(true);
    const setlistBpm = Math.max(40, Math.min(240, Math.round(this.snap().current_bpm || 120)));
    this.auditionBpm.set(setlistBpm);
    if (this.snap().percussion_audition_playing) {
      void this.stage.sendCommand({ type: 'SetPercussionAuditionBpm', payload: setlistBpm });
    }
  }

  protected onBpmChange(nextBpm: number): void {
    const clamped = Math.max(40, Math.min(240, Math.round(Number(nextBpm) || 120)));
    const stageBpm = Math.max(40, Math.min(240, Math.round(this.snap().current_bpm || 120)));
    this.followSetlistBpm.set(clamped === stageBpm);
    this.auditionBpm.set(clamped);
    if (this.snap().percussion_audition_playing) {
      void this.stage.sendCommand({ type: 'SetPercussionAuditionBpm', payload: clamped });
    }
  }

  protected onTapTempo(): void {
    const now = performance.now();
    if (this.tapTimestamps.length > 0 && now - this.tapTimestamps[this.tapTimestamps.length - 1] > 2000) {
      this.tapTimestamps = [];
    }
    this.tapTimestamps.push(now);
    if (this.tapTimestamps.length > 6) {
      this.tapTimestamps.shift();
    }
    if (this.tapTimestamps.length >= 2) {
      const diffs: number[] = [];
      for (let i = 1; i < this.tapTimestamps.length; i++) {
        diffs.push(this.tapTimestamps[i] - this.tapTimestamps[i - 1]);
      }
      const avgMs = diffs.reduce((a, b) => a + b, 0) / diffs.length;
      if (avgMs > 200 && avgMs < 1500) {
        this.onBpmChange(Math.round(60000 / avgMs));
      }
    }
  }

  protected onSetTimeSignature(tsKey: string): void {
    const nextTs = parseTimeSignature(tsKey);
    this.commitDraftIntoActiveSection();
    const curDraft = this.draft();
    const activeId = this.activeSectionId();

    const updatedSections = this.sessionSections().map((sec) =>
      sec.custom_pattern
        ? {
            ...sec,
            custom_pattern: changePatternTimeSignature(sec.custom_pattern, nextTs),
          }
        : sec,
    );
    this.sessionSections.set(updatedSections);

    const activeSec = updatedSections.find((sec) => sec.id === activeId);
    const reMeteredDraft = activeSec?.custom_pattern
      ? normalizePattern({
          ...cloneCustomPattern(activeSec.custom_pattern),
          id: curDraft.id,
          name: curDraft.name,
        })
      : changePatternTimeSignature(curDraft, nextTs);

    this.draft.set(reMeteredDraft);
    void this.stage.sendCommand({ type: 'SetCustomPercussionPattern', payload: reMeteredDraft });
    if (this.sectionModeEnabled()) {
      this.syncSessionSectionsToEngine();
    }
    if (this.snap().percussion_audition_playing) {
      void this.stage.sendCommand({
        type: 'StartPercussionAudition',
        payload: {
          bpm: this.auditionBpm(),
          beats_per_bar: nextTs[0],
          with_click: true,
        },
      });
    }
  }

  protected onSyncToContextTimeSig(): void {
    this.onSetTimeSignature(this.contextTimeSignatureLabel());
  }

  protected onSetBarsInCycle(targetBars: 1 | 2 | 4): void {
    const next = expandPatternBars(this.draft(), targetBars);
    this.applyDraft(next);
    const scope = this.barScope();
    if (scope !== 'all' && scope >= targetBars) {
      this.onSetBarScope(0);
    } else if (scope === 'all' && targetBars >= 3 && this.librarySidebarOpen()) {
      this.librarySidebarOpen.set(false);
      this.sidebarAutoCollapsedForAllBars = true;
    } else if (targetBars < 3 && this.sidebarAutoCollapsedForAllBars) {
      this.restoreAutoCollapsedSidebar();
    }
  }

  protected onSetSubdivision(stepsPerBar: number): void {
    const next = rescalePatternGrid(this.draft(), stepsPerBar);
    this.applyDraft(next);
  }

  protected onSetIntensity(level: GrooveIntensity): void {
    void this.stage.sendCommand({ type: 'SetPercussionIntensity', payload: level });
  }

  protected onSwingSlider(values: number[]): void {
    if (values.length === 0) return;
    const next = normalizePattern({ ...this.draft(), swing: values[0] });
    this.applyDraft(next);
  }

  protected onRoomSlider(values: number[]): void {
    if (values.length === 0) return;
    void this.stage.sendCommand({ type: 'SetPercussionRoom', payload: values[0] });
  }

  protected onMasterGainSlider(values: number[]): void {
    if (values.length === 0) return;
    void this.stage.sendCommand({ type: 'SetPercussionGain', payload: values[0] });
  }

  protected onSelectKitDir(dir: string): void {
    const clean = dir.trim();
    void this.stage.sendCommand({
      type: 'LoadPercussionKitDir',
      payload: clean.length > 0 ? clean : null,
    });
  }

  protected async onGenerateStudioKits(): Promise<void> {
    if (this.kitBusy()) return;
    this.kitBusy.set(true);
    try {
      const profiles: StudioKitProfile[] = [
        'StudioPraise',
        'LagosAfricanLive',
        'MakossaLive',
        'AcousticCajon',
        'IslandPraise',
      ];
      let preferredDir: string | null = null;
      for (const p of profiles) {
        const res = await this.stage.generateStudioPercussionKit(p);
        if (p === 'LagosAfricanLive' && res) preferredDir = res.dir;
      }
      if (preferredDir) {
        await this.stage.sendCommand({ type: 'LoadPercussionKitDir', payload: preferredDir });
      }
      this.saveStatus.set('Generated 5 multi-instrument WAV kits (20 instruments each)');
    } finally {
      this.kitBusy.set(false);
    }
  }

  protected async onImportSamplePackFolder(): Promise<void> {
    if (this.kitBusy()) return;
    const folder = await this.stage.browseSamplePackFolder();
    if (!folder) return;
    this.kitBusy.set(true);
    try {
      const fallbackName = folder.split(/[/\\]/).filter(Boolean).pop() || 'Imported Sample Pack';
      const info = await this.stage.importPercussionSamplePack(folder, fallbackName);
      if (info) {
        await this.stage.sendCommand({ type: 'LoadPercussionKitDir', payload: info.dir });
        this.saveStatus.set(
          `Imported "${info.name}" (${info.sample_count} samples across ${info.instruments_covered.length} instruments)`,
        );
      }
    } finally {
      this.kitBusy.set(false);
    }
  }

  protected async onLoadStylePreset(
    style: PercussionStyle,
    targetBars?: 1 | 2 | 4,
    applyChannelStyle = true,
    markClean = false,
  ): Promise<void> {
    this.lastClearedSection.set(null);
    this.lastClearedBar.set(null);
    this.selectedStylePreset.set(style);
    if (!markClean) {
      this.loadedLoopId.set(null);
      this.loadedLegacyLoopId.set(null);
      this.activeSessionId.set('');
    }
    if (applyChannelStyle) {
      void this.stage.sendCommand({ type: 'SetPercussionStyle', payload: style });
    }
    const label = PERCUSSION_STYLE_OPTIONS.find((o) => o.value === style)?.label ?? String(style);
    const bars = targetBars ?? (Math.max(1, Math.min(4, this.draft().bars_in_cycle)) as 1 | 2 | 4);
    const cloned = await this.stage.cloneStyleToCustomPattern(
      style,
      `custom-${style.toLowerCase()}-${bars}bar`,
      `${label}`,
    );
    const expanded = expandPatternBars(cloned, bars);
    const seededSections = buildSectionPatternsFromBase(expanded, defaultLoopSections());
    this.sessionSections.set(seededSections);
    const activeSec =
      seededSections.find((s) => s.id === this.activeSectionId()) ??
      seededSections[1] ??
      seededSections[0];
    this.activeSectionId.set(activeSec.id);
    this.syncRackFromSections(seededSections, expanded);
    this.applyDraft(expanded);
    this.exportTitle.set(expanded.name);
    if (!markClean) {
      await this.applyDefaultInstrumentSounds();
    }
    if (markClean) {
      this.markLoopSaved();
    } else {
      this.saveStatus.set(`Loaded "${label}" starter. Edit hits and click Save Changes to keep it.`);
    }
  }

  protected dismissNewLoopDrawer(): void {
    this.newLoopDrawerOpen.set(false);
    this.newLoopName.set('');
    this.newLoopNameError.set(null);
  }

  protected onToggleNewLoopDrawer(): void {
    const next = !this.newLoopDrawerOpen();
    if (!next) {
      this.dismissNewLoopDrawer();
      return;
    }
    this.saveAsOpen.set(false);
    this.soundPacksOpen.set(false);
    this.attachPanelOpen.set(false);
    this.newLoopDrawerOpen.set(true);
    this.newLoopName.set('');
    this.newLoopStarter.set('blank');
    this.newLoopNameError.set(null);
    this.newLoopTimeSig.set(this.draftTimeSignatureKey());
    this.newLoopBpm.set(String(Math.round(this.auditionBpm() || 120)));
    const curBars = this.draft().bars_in_cycle;
    this.newLoopBars.set(curBars === 1 || curBars === 4 ? curBars : 2);
    queueMicrotask(() => {
      document.getElementById('loop-new-name-input')?.focus();
    });
  }

  protected onNewLoopNameInput(val: string): void {
    this.newLoopName.set(val);
    if (this.newLoopNameError() && val.trim().length > 0) {
      this.newLoopNameError.set(null);
    }
  }

  protected async onCreateNewLoopFromScratch(): Promise<void> {
    const cleanName = this.newLoopName().trim();
    if (!cleanName) {
      this.newLoopNameError.set('Enter a name for your new loop.');
      return;
    }
    const ts = parseTimeSignature(this.newLoopTimeSig());
    const gridOpt = getDefaultGridOptionForTimeSignature(ts);
    const bars = this.newLoopBars();
    const parsedBpm = Number(this.newLoopBpm());
    if (Number.isFinite(parsedBpm) && parsedBpm >= 40 && parsedBpm <= 240) {
      this.followSetlistBpm.set(false);
      this.auditionBpm.set(Math.round(parsedBpm));
      if (this.snap().percussion_audition_playing) {
        void this.stage.sendCommand({
          type: 'StartPercussionAudition',
          payload: {
            bpm: Math.round(parsedBpm),
            beats_per_bar: ts[0],
            with_click: true,
          },
        });
      }
    }

    this.loadedLoopId.set(null);
    this.loadedLegacyLoopId.set(null);
    this.activeSessionId.set('');
    this.lastClearedSection.set(null);
    this.lastClearedBar.set(null);
    this.onSetBarScope(0);
    this.exportTitle.set(cleanName);
    this.newLoopDrawerOpen.set(false);
    this.newLoopNameError.set(null);

    const starter = this.newLoopStarter();
    if (starter !== 'blank') {
      const style = starter as PercussionStyle;
      const cloned = await this.stage.cloneStyleToCustomPattern(
        style,
        sanitizeLoopId(cleanName),
        cleanName,
      );
      const reMetered = changePatternTimeSignature(expandPatternBars(cloned, bars), ts);
      const seeded = buildSectionPatternsFromBase(reMetered, defaultLoopSections());
      this.selectedStylePreset.set(style);
      this.sessionSections.set(seeded);
      this.activeSectionId.set('groove');
      this.syncRackFromSections(seeded, reMetered);
      this.applyDraft(reMetered);
    } else {
      const blank: CustomPercussionPattern = normalizePattern({
        id: sanitizeLoopId(cleanName),
        name: cleanName,
        steps_per_bar: gridOpt.stepsPerBar,
        bars_in_cycle: bars,
        swing: 0,
        is_compound: gridOpt.isCompound,
        time_signature: ts,
        hits: [],
      });
      const blankSections = defaultLoopSections().map((sec) => ({
        ...sec,
        custom_pattern: { ...cloneCustomPattern(blank), id: `${blank.id}-${sec.id}` },
      }));
      this.sessionSections.set(blankSections);
      this.activeSectionId.set('groove');
      this.applyDraft(blank);
    }

    // New unsaved loop should immediately show Unsaved changes so Save Changes is highlighted.
    await this.applyDefaultInstrumentSounds();
    this.savedLoopDigest.set('__new_unsaved__');
    this.saveStatus.set(
      `Created "${cleanName}" (${formatTimeSignature(ts)}, ${bars}B). Paint hits and click Save Changes.`,
    );
  }

  protected onDraftNameChange(name: string): void {
    this.draft.update((d) => ({ ...d, name }));
  }

  protected onCopyBarAction(actionRaw: string): void {
    if (!actionRaw) return;
    const cur = normalizePattern(this.draft());
    if (actionRaw.startsWith('bar:')) {
      const fromBar = Number(actionRaw.slice(4));
      const toBar = this.activeFocusedBar();
      if (
        Number.isInteger(fromBar) &&
        fromBar >= 0 &&
        fromBar < cur.bars_in_cycle &&
        fromBar !== toBar
      ) {
        this.applyDraft(copyBarHits(cur, fromBar, toBar));
        this.saveStatus.set(`Copied Bar ${fromBar + 1} into Bar ${toBar + 1}.`);
      }
      return;
    }
    if (actionRaw.startsWith('all:')) {
      const fromBar = Number(actionRaw.slice(4));
      if (Number.isInteger(fromBar) && fromBar >= 0 && fromBar < cur.bars_in_cycle) {
        let next = cur;
        for (let dst = 0; dst < next.bars_in_cycle; dst++) {
          if (dst !== fromBar) {
            next = copyBarHits(next, fromBar, dst);
          }
        }
        this.applyDraft(next);
        this.saveStatus.set(`Copied Bar ${fromBar + 1} across all ${next.bars_in_cycle} bars.`);
      }
    }
  }

  protected onAddTurnaroundFill(): void {
    const target = this.activeFocusedBar();
    this.applyDraft(applyTurnaroundFillToBar(this.draft(), target));
  }

  protected onClearFocusedBar(): void {
    const cur = this.draft();
    const scope = this.barScope();
    if (this.focusedBarHitCount() === 0) return;
    const prevHits = cur.hits.map((h) => ({ ...h }));
    let label: string;
    if (scope === 'all') {
      this.applyDraft({ ...cur, hits: [] });
      label = `All ${cur.bars_in_cycle} Bars`;
    } else {
      const target = this.activeFocusedBar();
      this.applyDraft(clearBarHits(cur, target));
      label = `Bar ${target + 1}`;
    }
    this.lastClearedBar.set({
      sectionId: this.activeSectionId(),
      barScope: scope,
      label,
      prevHits,
    });
    this.saveStatus.set(`Cleared ${label}.`);
  }

  protected onUndoClearBar(): void {
    const saved = this.lastClearedBar();
    if (
      !saved ||
      saved.sectionId !== this.activeSectionId() ||
      saved.barScope !== this.barScope()
    ) {
      return;
    }
    this.applyDraft({
      ...this.draft(),
      hits: saved.prevHits.map((h) => ({ ...h })),
    });
    this.saveStatus.set(`Restored ${saved.label}.`);
  }

  protected onQuickBarLayer(preset: BarQuickPreset): void {
    const target = this.activeFocusedBar();
    const updated = applyBarGrooveQuickFill(this.draft(), target, preset);
    this.ensureRackIncludesPattern(updated);
    this.applyDraft(updated);
  }

  protected onToggleStep(instrument: PercussionInstrument, step: number): void {
    const paintIntensity = this.paintIntensity();
    const paintVariant = this.paintVariant();
    const paintVel = this.paintVelocity();
    let added = false;

    const cur = this.draft();
    const existing = cur.hits.find((h) => h.instrument === instrument && h.step === step);
    let nextHits: CustomPatternHit[];
    if (
      existing &&
      existing.min_intensity === paintIntensity &&
      existing.variant === paintVariant
    ) {
      nextHits = cur.hits.filter((h) => !(h.instrument === instrument && h.step === step));
    } else {
      added = true;
      const newHit: CustomPatternHit = {
        step,
        instrument,
        velocity:
          paintVariant === 'Soft'
            ? Math.min(0.68, paintVel)
            : paintVariant === 'Accent'
              ? Math.max(0.92, paintVel)
              : paintVel,
        variant: paintVariant,
        min_intensity: paintIntensity,
      };
      nextHits = [
        ...cur.hits.filter((h) => !(h.instrument === instrument && h.step === step)),
        newHit,
      ];
    }

    this.applyDraft(normalizePattern({ ...cur, hits: nextHits }));

    if (added) {
      void this.stage.sendCommand({
        type: 'TriggerPercussionPreview',
        payload: {
          instrument,
          variant: paintVariant,
          velocity: paintVel,
        },
      });
    }
  }

  protected onAuditionInstrument(instrument: PercussionInstrument): void {
    void this.stage.sendCommand({
      type: 'TriggerPercussionPreview',
      payload: {
        instrument,
        variant:
          instrument === 'HandDrums'
            ? 'Special'
            : instrument === 'Cymbals'
              ? 'Accent'
              : 'Standard',
        velocity: 0.9,
      },
    });
  }

  protected onToggleMute(instrument: PercussionInstrument): void {
    const ch = this.getChannelConfig(instrument);
    void this.stage.sendCommand({
      type: 'SetPercussionChannel',
      payload: { instrument, enabled: !ch.enabled },
    });
  }

  protected onToggleSolo(instrument: PercussionInstrument): void {
    const current = this.soloedInstruments();
    const channels = this.snap().percussion_channels;

    if (current.length === 0) {
      const saved: Partial<Record<PercussionInstrument, boolean>> = {};
      for (const ch of channels) saved[ch.instrument] = ch.enabled;
      this.preSoloEnabled = saved;
    }

    const next = current.includes(instrument)
      ? current.filter((x) => x !== instrument)
      : [...current, instrument];
    this.soloedInstruments.set(next);

    if (next.length === 0) {
      const restore = this.preSoloEnabled;
      this.preSoloEnabled = null;
      for (const meta of this.instrumentMeta) {
        void this.stage.sendCommand({
          type: 'SetPercussionChannel',
          payload: {
            instrument: meta.instrument,
            enabled: restore?.[meta.instrument] ?? true,
          },
        });
      }
      return;
    }

    for (const meta of this.instrumentMeta) {
      void this.stage.sendCommand({
        type: 'SetPercussionChannel',
        payload: {
          instrument: meta.instrument,
          enabled: next.includes(meta.instrument),
        },
      });
    }
  }

  protected onChannelGainSlider(instrument: PercussionInstrument, values: number[]): void {
    if (values.length === 0) return;
    void this.stage.sendCommand({
      type: 'SetPercussionChannel',
      payload: { instrument, gain: values[0] },
    });
  }

  protected onResetMix(): void {
    this.soloedInstruments.set([]);
    this.preSoloEnabled = null;
    void this.stage.sendCommand({ type: 'ResetPercussionMix' });
  }

  protected async onUseOnLiveStage(): Promise<void> {
    this.commitDraftIntoActiveSection();
    const pat = normalizePattern(this.draft());
    this.draft.set(pat);
    const cmds: Promise<void>[] = [
      this.stage.sendCommand({ type: 'StopPercussionAudition' }),
      this.stage.sendCommand({ type: 'SetCustomPercussionPattern', payload: pat }),
      this.stage.sendCommand({ type: 'SetLoopSections', payload: this.sessionSections() }),
    ];
    if (this.snap().percussion_mode === 'Off') {
      cmds.push(this.stage.sendCommand({ type: 'SetPercussionMode', payload: 'PercussionOnly' }));
    }
    this.goToStage.emit();
    await Promise.all(cmds);
  }

  protected async onExportSongBundle(): Promise<void> {
    if (this.exportBusy()) return;
    this.exportBusy.set(true);
    this.exportStatus.set(null);
    try {
      const s = this.snap();
      const pat = normalizePattern(this.draft());
      const ts = resolvePatternTimeSignature(pat);
      const title = this.exportTitle().trim() || pat.name || 'Sunday Percussion Groove';
      const res = await this.stage.exportPercussionLoopBundle({
        title,
        bpm: this.auditionBpm(),
        time_signature: ts,
        bars: this.exportBars(),
        dynamic_arrangement: this.exportDynamic(),
        intensity: s.percussion_intensity,
        room_mix: s.percussion_room_mix,
        style: s.percussion_style,
        custom_pattern: pat,
        kit_dir: s.percussion_kit_dir,
      });
      if (res) {
        this.exportStatus.set(
          `Exported "${res.title}" (${res.stem_files.length} isolated WAV stems) to ${res.song_dir}`,
        );
      }
    } finally {
      this.exportBusy.set(false);
    }
  }

  protected stepPadClasses(
    hit: CustomPatternHit | undefined,
    isCurrentPlayhead: boolean,
    beatStart: boolean,
    majorBeatStart = beatStart,
    beatGroupIndex = 0,
    compact = false,
  ): string {
    const borderClass = compact
      ? majorBeatStart && beatGroupIndex > 0
        ? 'border-l border-l-zinc-500/80 '
        : beatStart && beatGroupIndex > 0
          ? 'border-l border-l-zinc-700/70 '
          : ''
      : majorBeatStart
        ? 'border-l-2 border-l-zinc-500/80 '
        : beatStart
          ? 'border-l border-l-zinc-700/70 '
          : '';
    const ringClass = isCurrentPlayhead
      ? compact
        ? 'ring-1 ring-white/95 z-10 '
        : 'ring-2 ring-white/90 z-10 '
      : '';

    if (!hit) {
      const emptyBg = beatGroupIndex % 2 === 0 ? 'bg-zinc-900/90' : 'bg-zinc-950/95';
      return `${borderClass}${ringClass}border border-zinc-800/80 ${emptyBg} hover:bg-zinc-800/80 hover:border-zinc-600`;
    }

    if (hit.variant === 'Accent') {
      return `${borderClass}${ringClass}border border-amber-300 bg-amber-500/90 text-zinc-950 shadow-sm`;
    }
    if (hit.variant === 'Special') {
      return `${borderClass}${ringClass}border border-cyan-300 bg-cyan-500/85 text-zinc-950 shadow-sm`;
    }
    if (hit.variant === 'Soft') {
      return `${borderClass}${ringClass}border border-emerald-500/50 bg-emerald-500/35 text-emerald-100`;
    }
    if (hit.min_intensity === 'High') {
      return `${borderClass}${ringClass}border border-rose-400 bg-rose-500/75 text-white`;
    }
    if (hit.min_intensity === 'Medium') {
      return `${borderClass}${ringClass}border border-sky-400 bg-sky-500/75 text-zinc-950`;
    }
    return `${borderClass}${ringClass}border border-emerald-400 bg-emerald-500/80 text-zinc-950`;
  }

  protected sectionHitCount(sec: LoopSectionDef): number {
    if (sec.id === this.activeSectionId()) {
      return this.draft().hits.length;
    }
    return sec.custom_pattern?.hits.length ?? 0;
  }

  private commitDraftIntoActiveSection(): void {
    const curId = this.activeSectionId();
    const normalized = normalizePattern(this.draft());
    this.sessionSections.update((list) =>
      list.map((sec) =>
        sec.id === curId
          ? {
              ...sec,
              custom_pattern: {
                ...cloneCustomPattern(normalized),
                id: `${sanitizeLoopId(normalized.name)}-${sec.id}`,
              },
            }
          : sec,
      ),
    );
  }

  private syncSessionSectionsToEngine(): void {
    void this.stage.sendCommand({ type: 'SetLoopSections', payload: this.sessionSections() });
  }

  private syncRackFromSections(
    sections: LoopSectionDef[],
    extraPattern?: CustomPercussionPattern,
  ): void {
    const found = new Set<PercussionInstrument>();
    for (const sec of sections) {
      for (const h of sec.custom_pattern?.hits ?? []) {
        found.add(h.instrument);
      }
    }
    for (const h of extraPattern?.hits ?? []) {
      found.add(h.instrument);
    }
    if (found.size === 0) {
      this.rackInstruments.set([...DEFAULT_STARTER_RACK]);
      return;
    }
    const ordered = PERCUSSION_INSTRUMENT_META.map((m) => m.instrument).filter((inst) =>
      found.has(inst),
    );
    this.rackInstruments.set(ordered);
  }

  private ensureRackIncludesPattern(pattern: CustomPercussionPattern): void {
    const cur = new Set(this.rackInstruments());
    let changed = false;
    for (const h of pattern.hits) {
      if (!cur.has(h.instrument)) {
        cur.add(h.instrument);
        changed = true;
      }
    }
    if (changed) {
      this.rackInstruments.set(
        PERCUSSION_INSTRUMENT_META.map((m) => m.instrument).filter((inst) => cur.has(inst)),
      );
    }
  }

  private applyDraft(next: CustomPercussionPattern): void {
    this.pushLoopUndo();
    this.lastClearedSection.set(null);
    this.lastClearedBar.set(null);
    const normalized = normalizePattern(next);
    this.draft.set(normalized);
    this.commitDraftIntoActiveSection();
    void this.stage.sendCommand({ type: 'SetCustomPercussionPattern', payload: normalized });
    if (this.sectionModeEnabled()) {
      this.syncSessionSectionsToEngine();
    }
  }
}
