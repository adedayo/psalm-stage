import { DecimalPipe } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  EventEmitter,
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
  defaultLoopSections,
  type CustomPatternHit,
  type CustomPercussionPattern,
  type DrumLoopSessionPreset,
  type GrooveIntensity,
  type HitVariant,
  type InstrumentCategory,
  type LoopSectionDef,
  type PercussionInstrument,
  type PercussionInstrumentMeta,
  type PercussionLockConfig,
  type PercussionStyle,
  type SetlistItemSnapshot,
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
  copyBarOneToAllBars,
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
import { PsalmStageService } from '../../services/psalm-stage.service';
import { RotaryDialComponent } from '../rotary-dial/rotary-dial.component';

export type BarViewScope = 'all' | 0 | 1 | 2 | 3;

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
        name: `${base.name} • ${sec.name}`,
        hits: filteredHits,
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
    RotaryDialComponent,
  ],
  templateUrl: './loop-studio.component.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class LoopStudioComponent {
  readonly targetSetlistSlot = input<number | null>(null);
  @Output() readonly goToStage = new EventEmitter<void>();
  @Output() readonly returnToSetlistStudio = new EventEmitter<void>();

  protected readonly stage = inject(PsalmStageService);
  protected readonly snap = this.stage.snapshot;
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

  // Create New Loop from Scratch drawer state
  protected readonly newLoopDrawerOpen = signal<boolean>(false);
  protected readonly newLoopName = signal<string>('');
  protected readonly newLoopTimeSig = signal<string>('4/4');
  protected readonly newLoopBpm = signal<string>('120');
  protected readonly newLoopBars = signal<1 | 2 | 4>(2);
  protected readonly newLoopNameError = signal<string | null>(null);
  protected readonly rackAddInstrumentSelection = signal<string>('');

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

  // Phase 2: Multi-Section Drum Loop Session authoring state
  protected readonly sessionSections = signal<LoopSectionDef[]>(defaultLoopSections());
  protected readonly activeSectionId = signal<string>('groove');
  protected readonly sectionModeEnabled = signal<boolean>(true);
  protected readonly activeSessionId = signal<string>('');

  // Phase 2: Dynamic Extensible Instrument Rack & Palette Drawer
  protected readonly rackInstruments = signal<PercussionInstrument[]>([...DEFAULT_STARTER_RACK]);
  protected readonly paletteDrawerOpen = signal<boolean>(false);
  protected readonly paletteCategoryFilter = signal<'All' | InstrumentCategory>('All');
  protected readonly paletteSearch = signal<string>('');

  protected readonly barScope = signal<BarViewScope>(0);
  protected readonly followSetlistBpm = signal<boolean>(true);
  protected readonly auditionBpm = signal<number>(120);
  protected readonly auditionClick = signal<boolean>(false);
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

  constructor() {
    effect(() => {
      const targetSlot = this.targetSetlistSlot();
      const s = this.snap();
      if (targetSlot !== null && this.loadedTargetSlot !== targetSlot) {
        const item = s.setlist_items[targetSlot];
        if (item) {
          this.loadedTargetSlot = targetSlot;
          this.initializedFromEngine = true;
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
          if (activeSec?.custom_pattern) {
            this.draft.set(normalizePattern(cloneCustomPattern(activeSec.custom_pattern)));
          }
          this.syncRackFromSections(clonedSecs);
        } else if (s.percussion_custom_pattern) {
          const pat = normalizePattern(cloneCustomPattern(s.percussion_custom_pattern));
          this.draft.set(pat);
          const seeded = buildSectionPatternsFromBase(pat, defaultLoopSections());
          this.sessionSections.set(seeded);
          this.syncRackFromSections(seeded, pat);
        } else {
          void this.onLoadStylePreset(s.percussion_style, 2, false);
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

  protected readonly playingBarIndex = computed<number | null>(() => {
    const step = this.snap().percussion_current_step;
    if (step === null) return null;
    return Math.floor(step / Math.max(1, this.draft().steps_per_bar));
  });

  protected readonly visibleStepColumns = computed<
    {
      bar: number;
      localStep: number;
      globalStep: number;
      beatStart: boolean;
      majorBeatStart: boolean;
      beatNumber: number | null;
      barStart: boolean;
    }[]
  >(() => {
    const d = this.draft();
    const spb = d.steps_per_bar;
    const ts = this.draftTimeSignature();
    const cols: {
      bar: number;
      localStep: number;
      globalStep: number;
      beatStart: boolean;
      majorBeatStart: boolean;
      beatNumber: number | null;
      barStart: boolean;
    }[] = [];
    for (const bar of this.visibleBars()) {
      for (let local = 0; local < spb; local++) {
        const beatMeta = getBeatColumnMeta(ts, spb, local);
        cols.push({
          bar,
          localStep: local,
          globalStep: bar * spb + local,
          beatStart: beatMeta.beatStart,
          majorBeatStart: beatMeta.majorBeatStart,
          beatNumber: beatMeta.beatNumber,
          barStart: local === 0,
        });
      }
    }
    return cols;
  });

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
      }
    );
  }

  protected sampleFileBasename(path: string | null | undefined): string {
    if (!path) return '';
    const parts = path.split(/[/\\]/);
    return parts[parts.length - 1] || path;
  }

  protected isSoloed(instrument: PercussionInstrument): boolean {
    return this.soloedInstruments().includes(instrument);
  }

  // --- Phase 2: Extensible Instrument Rack & Palette Actions ---

  protected onAddInstrumentToRack(instrument: PercussionInstrument): void {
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

    this.commitDraftIntoActiveSection();
    this.rackInstruments.set(curRack.map((inst) => (inst === oldInst ? nextInst : inst)));

    const remapPattern = (pat: CustomPercussionPattern): CustomPercussionPattern =>
      normalizePattern({
        ...pat,
        hits: pat.hits.map((h) => (h.instrument === oldInst ? { ...h, instrument: nextInst } : h)),
      });

    const updatedSections = this.sessionSections().map((sec) =>
      sec.custom_pattern
        ? { ...sec, custom_pattern: remapPattern(sec.custom_pattern) }
        : sec,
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
    this.rackInstruments.update((list) => {
      if (list.length <= 1) return list;
      return list.filter((x) => x !== instrument);
    });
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

  // --- Phase 2: Multi-Section Drum Loop Session Authoring ---

  protected onSelectSectionTab(sectionId: string): void {
    const target = this.sessionSections().find((s) => s.id === sectionId);
    if (!target) return;
    // Persist current draft into the previously active section before switching
    this.commitDraftIntoActiveSection();
    this.activeSectionId.set(sectionId);
    const updatedTarget = this.sessionSections().find((s) => s.id === sectionId);
    if (updatedTarget?.custom_pattern) {
      const pat = cloneCustomPattern(updatedTarget.custom_pattern);
      this.draft.set(pat);
      this.ensureRackIncludesPattern(pat);
    }
    if (this.sectionModeEnabled()) {
      void this.stage.sendCommand({ type: 'SetLoopSessionActive', payload: true });
      void this.stage.sendCommand({ type: 'SetLoopSections', payload: this.sessionSections() });
      void this.stage.sendCommand({ type: 'SelectLoopSectionById', payload: sectionId });
    }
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
        hits: curDraft.hits.filter((h) => h.instrument === 'Kick' || h.instrument === 'Shaker' || h.instrument === 'Sekere'),
      }),
    };
    this.sessionSections.set([...curList, newSec]);
    this.onSelectSectionTab(newId);
  }

  protected onRemoveSessionSection(sectionId: string): void {
    const curList = this.sessionSections();
    if (curList.length <= 1) return;
    const filtered = curList.filter((s) => s.id !== sectionId);
    this.sessionSections.set(filtered);
    if (this.activeSectionId() === sectionId) {
      this.activeSectionId.set(filtered[0].id);
      if (filtered[0].custom_pattern) {
        this.draft.set(cloneCustomPattern(filtered[0].custom_pattern));
      }
    }
    this.syncSessionSectionsToEngine();
  }

  protected buildCurrentSessionPreset(): DrumLoopSessionPreset {
    this.commitDraftIntoActiveSection();
    const s = this.snap();
    const cur = this.draft();
    const cleanName = cur.name.trim() || 'Custom Drum Loop Session';
    const id = sanitizeLoopId(cleanName);
    const ts = resolvePatternTimeSignature(cur);
    return {
      id,
      name: cleanName,
      style: this.selectedStylePreset(),
      bpm: this.auditionBpm(),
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

  protected async onSaveSessionPreset(): Promise<void> {
    const preset = this.buildCurrentSessionPreset();
    await this.stage.saveDrumLoopSession(preset);
    this.activeSessionId.set(preset.id);
    await this.stage.sendCommand({ type: 'ApplyDrumLoopSession', payload: preset });
    this.saveStatus.set(
      `Saved ${preset.sections.length}-section Drum Loop Session "${preset.name}"`,
    );
  }

  protected async onLoadSavedSession(sessionId: string): Promise<void> {
    const found = this.stage.drumLoopSessions().find((s) => s.id === sessionId);
    if (!found) return;
    this.activeSessionId.set(found.id);
    this.selectedStylePreset.set(found.style);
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
    await this.stage.sendCommand({ type: 'ApplyDrumLoopSession', payload: found });
    this.saveStatus.set(`Loaded Drum Loop Session "${found.name}"`);
  }

  protected async onDeleteSavedSession(sessionId: string): Promise<void> {
    if (!sessionId) return;
    await this.stage.deleteDrumLoopSession(sessionId);
    if (this.activeSessionId() === sessionId) {
      this.activeSessionId.set('');
    }
    this.saveStatus.set('Deleted saved Drum Loop Session');
  }

  protected async onAddSessionToSetlist(): Promise<void> {
    const preset = this.buildCurrentSessionPreset();
    await this.stage.saveDrumLoopSession(preset);
    const s = this.snap();
    const lock = buildPercussionLockFromSession(preset, preset.sections[0]?.id ?? 'quiet', {
      gain: s.percussion_gain,
      iem_send: s.percussion_iem_send,
      follow_sections: s.percussion_follow_sections,
    });
    const nextSlotIdx = s.setlist_items.length;
    await this.stage.sendCommand({
      type: 'AddStandaloneSetlistSlot',
      payload: {
        title: preset.name,
        slot_kind: 'PercussionGroove',
        key: s.current_key || 'G',
        bpm: preset.bpm,
        time_signature: preset.time_signature,
        section_id: null,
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
    this.goToStage.emit();
  }

  protected async onSaveAndAttachToTargetSlot(): Promise<void> {
    const item = this.targetSlotItem();
    if (!item) return;
    await this.stage.sendCommand({ type: 'StopPercussionAudition' });
    if (!this.draft().name.trim()) {
      this.draft.update((d) => ({ ...d, name: `${item.title} Loop` }));
    }
    const preset = this.buildCurrentSessionPreset();
    await this.stage.saveDrumLoopSession(preset);
    this.activeSessionId.set(preset.id);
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
    await this.stage.sendCommand({
      type: 'UpdateSetlistSlotConfig',
      payload: {
        slot: item.slot,
        percussion_lock: lock,
        time_signature: preset.time_signature,
        ...(shouldUpdateBpm ? { bpm_override: bpmOverride } : {}),
      },
    });
    this.originalTargetSlotLock = undefined;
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
      this.activeSessionId.set(lock.loop_session_id ?? '');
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
        const sessionTitle = lock.loop_session_name || defaultLoopTitle;
        this.draft.set(
          normalizePattern({
            ...cloneCustomPattern(activeSec.custom_pattern),
            id: sanitizeLoopId(sessionTitle),
            name: sessionTitle,
            time_signature:
              activeSec.custom_pattern.time_signature ?? item.time_signature ?? undefined,
          }),
        );
      }
      this.syncRackFromSections(clonedSecs);
      return;
    }

    if (lock?.custom_pattern) {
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
      return;
    }

    this.activeSessionId.set('');
    const slotTs = item.time_signature ?? null;
    const style: PercussionStyle =
      lock?.style ??
      (slotTs?.[0] === 12 ? 'Woro' : slotTs?.[0] === 6 && slotTs?.[1] === 8 ? 'Worship68' : 'Worship44');
    await this.onLoadStylePreset(style, 2, false);
    this.draft.update((d) => ({
      ...d,
      id: sanitizeLoopId(defaultLoopTitle),
      name: defaultLoopTitle,
    }));
    if (slotTs && formatTimeSignature(slotTs) !== this.draftTimeSignatureKey()) {
      this.onSetTimeSignature(formatTimeSignature(slotTs));
    }
    this.exportTitle.set(defaultLoopTitle);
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
        with_click: this.auditionClick(),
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

  protected onToggleAuditionClick(checked: boolean): void {
    this.auditionClick.set(checked);
    if (this.snap().percussion_audition_playing) {
      void this.stage.sendCommand({
        type: 'StartPercussionAudition',
        payload: {
          bpm: this.auditionBpm(),
          beats_per_bar: Math.max(2, this.draftTimeSignature()[0] || 4),
          with_click: checked,
        },
      });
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
          with_click: this.auditionClick(),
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
      this.barScope.set(0);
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
  ): Promise<void> {
    this.selectedStylePreset.set(style);
    if (applyChannelStyle) {
      void this.stage.sendCommand({ type: 'SetPercussionStyle', payload: style });
    }
    const label = PERCUSSION_STYLE_OPTIONS.find((o) => o.value === style)?.label ?? String(style);
    const bars = targetBars ?? (Math.max(1, Math.min(4, this.draft().bars_in_cycle)) as 1 | 2 | 4);
    const cloned = await this.stage.cloneStyleToCustomPattern(
      style,
      `custom-${style.toLowerCase()}-${bars}bar`,
      `${label} (${bars}B)`,
    );
    const expanded = expandPatternBars(cloned, bars);
    // Automatically populate all 4 Quiet/Groove/Build/Full sections from the loaded style!
    const seededSections = buildSectionPatternsFromBase(expanded, defaultLoopSections());
    this.sessionSections.set(seededSections);
    const activeSec =
      seededSections.find((s) => s.id === this.activeSectionId()) ?? seededSections[1] ?? seededSections[0];
    this.activeSectionId.set(activeSec.id);
    this.syncRackFromSections(seededSections, expanded);
    this.applyDraft(expanded);
  }

  protected onToggleNewLoopDrawer(): void {
    const next = !this.newLoopDrawerOpen();
    this.newLoopDrawerOpen.set(next);
    if (next) {
      this.newLoopName.set('');
      this.newLoopNameError.set(null);
      this.newLoopTimeSig.set(this.draftTimeSignatureKey());
      this.newLoopBpm.set(String(Math.round(this.auditionBpm() || 120)));
      const curBars = this.draft().bars_in_cycle;
      this.newLoopBars.set(curBars === 1 || curBars === 4 ? curBars : 2);
    }
  }

  protected onNewLoopNameInput(val: string): void {
    this.newLoopName.set(val);
    if (this.newLoopNameError() && val.trim().length > 0) {
      this.newLoopNameError.set(null);
    }
  }

  protected onCreateNewLoopFromScratch(): void {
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
            with_click: this.auditionClick(),
          },
        });
      }
    }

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
    this.activeSessionId.set('');
    this.sessionSections.set(blankSections);
    this.activeSectionId.set('groove');
    this.barScope.set(0);
    this.exportTitle.set(cleanName);
    this.newLoopDrawerOpen.set(false);
    this.newLoopNameError.set(null);
    this.applyDraft(blank);
    this.saveStatus.set(
      `Created blank loop "${cleanName}" (${formatTimeSignature(ts)}, ${bars}B) - paint hits below, then click Save Loop or Save Session to attach it to any song.`,
    );
  }

  protected onNewBlankPattern(bars: 1 | 2 | 4 = 2): void {
    const cur = this.draft();
    const blank: CustomPercussionPattern = normalizePattern({
      id: `worship-loop-${Date.now().toString().slice(-4)}`,
      name: `Custom ${bars}-Bar Session`,
      steps_per_bar: cur.steps_per_bar,
      bars_in_cycle: bars,
      swing: cur.swing,
      is_compound: cur.is_compound,
      time_signature: resolvePatternTimeSignature(cur),
      hits: [],
    });
    const blankSections = defaultLoopSections().map((sec) => ({
      ...sec,
      custom_pattern: { ...cloneCustomPattern(blank), id: `${blank.id}-${sec.id}` },
    }));
    this.activeSessionId.set('');
    this.sessionSections.set(blankSections);
    this.activeSectionId.set('quiet');
    this.barScope.set(0);
    this.exportTitle.set(blank.name);
    this.applyDraft(blank);
  }

  protected onLoadSavedLoop(loopId: string): void {
    const found = this.stage.percussionLoops().find((l) => l.id === loopId);
    if (!found) return;
    this.barScope.set(0);
    this.exportTitle.set(found.name);
    const cloned = cloneCustomPattern(found);
    this.ensureRackIncludesPattern(cloned);
    this.applyDraft(cloned);
  }

  protected async onSaveLoop(): Promise<void> {
    const cur = this.draft();
    const cleanName = cur.name.trim() || 'Custom Worship Loop';
    const next = normalizePattern({
      ...cur,
      id: sanitizeLoopId(cleanName),
      name: cleanName,
    });
    this.draft.set(next);
    this.exportTitle.set(cleanName);
    await this.stage.savePercussionLoop(next);
    await this.stage.sendCommand({ type: 'SetCustomPercussionPattern', payload: next });
    this.saveStatus.set(
      `Saved "${next.name}" (${next.bars_in_cycle}B, ${formatTimeSignature(resolvePatternTimeSignature(next))}) - now selectable under Style on Live Stage & Setlist Studio`,
    );
  }

  protected async onDeleteLoop(loopId: string): Promise<void> {
    await this.stage.deletePercussionLoop(loopId);
    if (this.snap().percussion_custom_pattern?.id === loopId) {
      await this.stage.sendCommand({ type: 'SetCustomPercussionPattern', payload: null });
    }
    this.saveStatus.set('Deleted custom loop');
  }

  protected onDraftNameChange(name: string): void {
    this.draft.update((d) => ({ ...d, name }));
  }

  protected onCopyBar1ToAll(): void {
    this.applyDraft(copyBarOneToAllBars(this.draft()));
  }

  protected onCopyPrevBar(): void {
    const target = this.activeFocusedBar();
    if (target <= 0) return;
    this.applyDraft(copyBarHits(this.draft(), target - 1, target));
  }

  protected onAddTurnaroundFill(): void {
    const target = this.activeFocusedBar();
    this.applyDraft(applyTurnaroundFillToBar(this.draft(), target));
  }

  protected onClearFocusedBar(): void {
    const target = this.activeFocusedBar();
    this.applyDraft(clearBarHits(this.draft(), target));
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
  ): string {
    const borderClass = majorBeatStart
      ? 'border-l-2 border-l-zinc-500/80 '
      : beatStart
        ? 'border-l border-l-zinc-700/70 '
        : '';
    const ringClass = isCurrentPlayhead ? 'ring-2 ring-white/90 z-10 ' : '';

    if (!hit) {
      return `${borderClass}${ringClass}border border-zinc-800/90 bg-zinc-950/90 hover:bg-zinc-800/80 hover:border-zinc-600`;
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
    // Preserve canonical ordering from PERCUSSION_INSTRUMENT_META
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
    const normalized = normalizePattern(next);
    this.draft.set(normalized);
    this.commitDraftIntoActiveSection();
    void this.stage.sendCommand({ type: 'SetCustomPercussionPattern', payload: normalized });
    if (this.sectionModeEnabled()) {
      this.syncSessionSectionsToEngine();
    }
  }
}
