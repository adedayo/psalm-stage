import { DeferBlockBehavior, TestBed } from '@angular/core/testing';
import { App, UI_SESSION_STORAGE_KEY } from './app';
import { ImportWorkbenchComponent } from './components/import-workbench/import-workbench.component';
import {
  defaultLoopSections,
  defaultPercussionChannels,
  type CustomPercussionPattern,
  type DrumLoopSessionPreset,
} from './models/engine.models';
import { serializeSetlistManifest } from './models/setlist.helpers';
import {
  SetlistStudioComponent,
  computeHarmonicTransition,
} from './components/setlist-studio/setlist-studio.component';
import {
  PREVIEW_SESSION_STORAGE_KEY,
  PsalmStageService,
  transposeKeyName,
} from './services/psalm-stage.service';

describe('App', () => {
  beforeAll(() => {
    if (typeof globalThis.ResizeObserver === 'undefined') {
      globalThis.ResizeObserver = class ResizeObserver {
        observe(): void {}
        unobserve(): void {}
        disconnect(): void {}
      };
    }
  });

  beforeEach(async () => {
    window.localStorage.clear();
    await TestBed.configureTestingModule({
      imports: [App],
      deferBlockBehavior: DeferBlockBehavior.Playthrough,
    }).compileComponents();
  });

  it('should create the app', () => {
    const fixture = TestBed.createComponent(App);
    const app = fixture.componentInstance;
    expect(app).toBeTruthy();
  });

  it('should render title', async () => {
    const fixture = TestBed.createComponent(App);
    await fixture.whenStable();
    const compiled = fixture.nativeElement as HTMLElement;
    expect(compiled.querySelector('h1')?.textContent).toContain('PSALM STAGE');
  });

  it('should initialize with default demo praise snapshot', () => {
    const fixture = TestBed.createComponent(App);
    const service = TestBed.inject(PsalmStageService);
    const snap = service.snapshot();

    expect(snap.song_id).toBe('demo-praise');
    expect(snap.base_bpm).toBe(72);
    expect(snap.current_bpm).toBe(72);
    expect(snap.original_key).toBe('G');
    expect(snap.is_playing).toBe(false);
    expect(snap.loop_enabled).toBe(false);
    expect(snap.sections.length).toBeGreaterThanOrEqual(4);
  });

  it('should toggle play and loop via service commands', async () => {
    const fixture = TestBed.createComponent(App);
    const service = TestBed.inject(PsalmStageService);

    expect(service.snapshot().is_playing).toBe(false);
    await service.sendCommand({ type: 'PlayStop' });
    expect(service.snapshot().is_playing).toBe(true);
    await service.sendCommand({ type: 'PlayStop' });
    expect(service.snapshot().is_playing).toBe(false);

    expect(service.snapshot().loop_enabled).toBe(false);
    await service.sendCommand({ type: 'ToggleLoop' });
    expect(service.snapshot().loop_enabled).toBe(true);
    await service.sendCommand({ type: 'ToggleLoop' });
    expect(service.snapshot().loop_enabled).toBe(false);
  });

  it('should adjust key shift and BPM within bounds', async () => {
    const fixture = TestBed.createComponent(App);
    const service = TestBed.inject(PsalmStageService);

    await service.sendCommand({ type: 'AdjustKeyShift', payload: 2 });
    expect(service.snapshot().key_shift_semitones).toBe(2);

    await service.sendCommand({ type: 'AdjustKeyShift', payload: -1 });
    expect(service.snapshot().key_shift_semitones).toBe(1);

    const baseBpm = service.snapshot().current_bpm;
    await service.sendCommand({ type: 'AdjustBpm', payload: 4 });
    expect(service.snapshot().current_bpm).toBe(baseBpm + 4);
  });

  it('should change quantize mode between NextBar and EndOfSection', async () => {
    const fixture = TestBed.createComponent(App);
    const service = TestBed.inject(PsalmStageService);

    expect(service.snapshot().quantize_mode).toBe('NextBar');
    await service.sendCommand({ type: 'SetQuantizeMode', payload: 'EndOfSection' });
    expect(service.snapshot().quantize_mode).toBe('EndOfSection');
  });

  it('should handle global keyboard shortcuts for Space and L', async () => {
    const fixture = TestBed.createComponent(App);
    const service = TestBed.inject(PsalmStageService);

    // Initial state: not playing, loop disabled
    expect(service.snapshot().is_playing).toBe(false);

    // Trigger Spacebar keydown
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Space', bubbles: true }));
    expect(service.snapshot().is_playing).toBe(true);

    // Trigger L keydown for Loop
    expect(service.snapshot().loop_enabled).toBe(false);
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'l', bubbles: true }));
    expect(service.snapshot().loop_enabled).toBe(true);
  });

  it('should correctly compare semver versions for update auto-detection', () => {
    const fixture = TestBed.createComponent(App);
    const service = TestBed.inject(PsalmStageService);

    expect(service.isNewerVersion('0.1.0', 'v0.2.0')).toBe(true);
    expect(service.isNewerVersion('0.1.0', '0.1.1')).toBe(true);
    expect(service.isNewerVersion('0.1.0', '1.0.0')).toBe(true);

    expect(service.isNewerVersion('0.2.0', 'v0.1.0')).toBe(false);
    expect(service.isNewerVersion('0.1.0', '0.1.0')).toBe(false);
    expect(service.isNewerVersion('0.1.1', 'v0.1.0')).toBe(false);
  });

  it('should manage setlist songs, reordering, and Next/Prev navigation', async () => {
    const fixture = TestBed.createComponent(App);
    const service = TestBed.inject(PsalmStageService);

    await service.sendCommand({ type: 'AddSetlistSong', payload: { dir: '/songs/Living Hope' } });
    await service.sendCommand({ type: 'AddSetlistSong', payload: { dir: '/songs/Gratitude' } });

    expect(service.snapshot().setlist_items.length).toBe(2);
    expect(service.snapshot().active_setlist_slot).toBe(0);
    expect(service.snapshot().setlist_items[0].title).toBe('Living Hope');

    await service.sendCommand({ type: 'NextSong' });
    expect(service.snapshot().active_setlist_slot).toBe(1);
    expect(service.snapshot().song_title).toBe('Gratitude');

    await service.sendCommand({ type: 'PrevSong' });
    expect(service.snapshot().active_setlist_slot).toBe(0);

    await service.sendCommand({ type: 'MoveSetlistSlot', payload: { from: 0, to: 1 } });
    expect(service.snapshot().active_setlist_slot).toBe(1);
    expect(service.snapshot().setlist_items[1].title).toBe('Living Hope');
  });

  it('should control ambient drone pad state, key switching, and P shortcut', async () => {
    const fixture = TestBed.createComponent(App);
    const service = TestBed.inject(PsalmStageService);

    expect(service.snapshot().pad_enabled).toBe(false);
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'p', bubbles: true }));
    expect(service.snapshot().pad_enabled).toBe(true);

    await service.sendCommand({ type: 'SetPadKey', payload: 'D' });
    expect(service.snapshot().pad_key).toBe('D');
    expect(service.snapshot().pad_follow_song_key).toBe(false);

    await service.sendCommand({ type: 'SetPadFollowSongKey', payload: true });
    expect(service.snapshot().pad_follow_song_key).toBe(true);
    expect(service.snapshot().pad_key).toBe('G');
  });

  it('should open and validate song setup manifests in preview mode', async () => {
    const fixture = TestBed.createComponent(App);
    const app = fixture.componentInstance as any;

    await app.openSongSetup('/worship/way-maker');
    expect(app.songEditorOpen()).toBe(true);
    expect(app.songEditorManifest()?.title).toBe('way-maker');
    expect(app.editableStems().length).toBeGreaterThan(0);

    const invalid = structuredClone(app.songEditorManifest());
    invalid.sections[0].start_bar = 10;
    invalid.sections[0].end_bar = 5;
    expect(app.validateSongManifest(invalid)).toContain('End Bar > Start Bar');

    invalid.sections[0].start_bar = 1;
    invalid.sections[0].end_bar = 5;
    expect(app.validateSongManifest(invalid)).toBeNull();
  });

  it('should switch workspace modes and enforce Live Lock on stage', () => {
    const fixture = TestBed.createComponent(App);
    const app = fixture.componentInstance as any;

    expect(app.workspaceMode()).toBe('stage');
    app.setWorkspaceMode('studio');
    expect(app.workspaceMode()).toBe('studio');

    app.setWorkspaceMode('workbench');
    expect(app.workspaceMode()).toBe('workbench');

    app.onLiveLockChange(true);
    expect(app.liveLock()).toBe(true);
    expect(app.workspaceMode()).toBe('stage');

    app.setWorkspaceMode('studio');
    expect(app.workspaceMode()).toBe('stage');
  });

  it('should filter library, build setlist, duplicate slots, and compute harmonic transitions in Setlist Studio', async () => {
    const fixture = TestBed.createComponent(SetlistStudioComponent);
    const studio = fixture.componentInstance;
    const service = TestBed.inject(PsalmStageService);

    expect(studio.filteredLibrary().length).toBeGreaterThanOrEqual(4);
    studio.searchQuery.set('gratitude');
    expect(studio.filteredLibrary().map((e) => e.title)).toEqual(['Gratitude']);

    studio.searchQuery.set('');
    const firstSong = studio.filteredLibrary()[0];
    const secondSong = studio.filteredLibrary()[1];
    await studio.addSongToSetlist(firstSong);
    await studio.addSongToSetlist(secondSong);

    expect(service.snapshot().setlist_items.length).toBe(2);
    expect(studio.totalSetlistDurationSec()).toBeGreaterThan(0);

    const item0 = service.snapshot().setlist_items[0];
    await studio.adjustSlotKey(item0, 2);
    expect(service.snapshot().setlist_items[0].key_shift_semitones).toBe(2);

    await studio.duplicateSlot(service.snapshot().setlist_items[0]);
    expect(service.snapshot().setlist_items.length).toBe(3);

    const bridge = computeHarmonicTransition(
      service.snapshot().setlist_items[0],
      service.snapshot().setlist_items[1],
    );
    expect(bridge.label).toContain('Same Key');
    expect(bridge.padBridge).toContain('Pad bridge');
  });

  it('should import track, compute waveform grid, add sections, and publish from Import Workbench', async () => {
    const fixture = TestBed.createComponent(ImportWorkbenchComponent);
    const wb = fixture.componentInstance;
    const service = TestBed.inject(PsalmStageService);

    wb.localFilePath.set('/music/Holy Forever.mp3');
    wb.songTitleInput.set('Holy Forever');
    wb.separationEngine.set('None');

    await wb.startImportPipeline();
    expect(service.workbenchJob()?.status).toBe('Completed');

    await wb.openFolderInWorkbench('/library/Holy Forever');
    expect(wb.manifest()?.title).toBe('Holy Forever');
    expect(wb.analysis()?.peaks.length).toBe(640);
    expect(wb.barTicks().length).toBeGreaterThan(5);
    expect(wb.waveformPathD().length).toBeGreaterThan(20);

    const beforeSections = wb.manifest()!.sections.length;
    wb.appendPresetSection({ name: 'Chorus', bars: 8, color: 'emerald' });
    expect(wb.manifest()!.sections.length).toBe(beforeSections + 1);

    wb.nudgeDownbeat(0.05);
    expect(wb.manifest()!.first_downbeat_sec).toBeGreaterThan(0);

    await wb.saveToLibrary(true);
    expect(service.snapshot().setlist_items.some((s) => s.song_dir === '/library/Holy Forever')).toBe(
      true,
    );
  });

  it('should shift Beat 1 by beats, scale BPM half/double, and align Beat 1 for tapped BPM', async () => {
    const fixture = TestBed.createComponent(ImportWorkbenchComponent);
    const wb = fixture.componentInstance;
    const service = TestBed.inject(PsalmStageService);

    await wb.openFolderInWorkbench('/library/Beat Align Test');
    wb.updateManifestField('bpm', 120);
    wb.updateManifestField('first_downbeat_sec', 0.25);

    wb.shiftDownbeatBeats(1);
    expect(wb.manifest()!.first_downbeat_sec).toBeCloseTo(0.75, 3);

    wb.shiftDownbeatBeats(-1);
    expect(wb.manifest()!.first_downbeat_sec).toBeCloseTo(0.25, 3);

    // Shifting -1 beat when < 1 beat from 0 wraps cleanly to +3 beats in 4/4 (0.25 + 1.5 = 1.75s)
    wb.shiftDownbeatBeats(-1);
    expect(wb.manifest()!.first_downbeat_sec).toBeCloseTo(1.75, 3);

    const analyzeSpy = vi.spyOn(service, 'analyzeWaveform').mockResolvedValue({
      source_file: 'Mixdown (2 stems)',
      duration_sec: 180,
      sample_rate: 44100,
      channels: 2,
      estimated_bpm: 60,
      estimated_first_downbeat_sec: 0.92,
      estimated_key: 'G',
      key_confidence: 0.95,
      key_candidates: ['G'],
      peaks: Array.from({ length: 640 }, () => [-0.3, 0.3] as [number, number]),
    });
    const sendSpy = vi.spyOn(service, 'sendCommand');

    wb.scaleBpm(0.5);
    await Promise.resolve();
    expect(wb.manifest()!.bpm).toBe(60);
    expect(analyzeSpy).toHaveBeenCalledWith('/library/Beat Align Test', true, 640, 60, 4);
    expect(wb.manifest()!.first_downbeat_sec).toBeCloseTo(0.92, 3);
    expect(sendSpy).toHaveBeenCalledWith({
      type: 'SetSongTiming',
      payload: {
        bpm: 60,
        first_downbeat_sec: 0.92,
        beats_per_bar: 4,
        click_mode: 'AlwaysOn',
        sections: wb.manifest()!.sections,
      },
    });
  });

  it('should display a scanning notification in the waveform area while building waveform', async () => {
    const fixture = TestBed.createComponent(ImportWorkbenchComponent);
    const wb = fixture.componentInstance;
    const service = TestBed.inject(PsalmStageService);

    let resolveWave!: (v: any) => void;
    vi.spyOn(service, 'analyzeWaveform').mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveWave = resolve;
        }),
    );

    const openPromise = wb.openFolderInWorkbench('/library/Pending Wave');
    await Promise.resolve();
    await Promise.resolve();
    fixture.detectChanges();

    const notice = fixture.nativeElement.querySelector('[data-testid="waveform-scanning-notice"]') as HTMLElement | null;
    expect(notice).not.toBeNull();
    expect(notice?.textContent).toContain('Scanning audio stems & building waveform');

    resolveWave({
      source_file: 'Mixdown (2 stems)',
      duration_sec: 120,
      sample_rate: 44100,
      channels: 2,
      estimated_bpm: 74,
      estimated_first_downbeat_sec: 0.5,
      estimated_key: 'G',
      key_confidence: 0.95,
      key_candidates: ['G'],
      peaks: Array.from({ length: 640 }, () => [-0.4, 0.4] as [number, number]),
    });
    await openPromise;
    fixture.detectChanges();

    expect(
      fixture.nativeElement.querySelector('[data-testid="waveform-scanning-notice"]'),
    ).toBeNull();
  });

  it('should expose per-platform toolchain install guides and missing tool prompts', () => {
    const fixture = TestBed.createComponent(ImportWorkbenchComponent);
    const wb = fixture.componentInstance;

    wb.guidePlatform.set('windows');
    expect(wb.activePlatformGuide().youtubeCommand).toContain('winget');
    wb.guidePlatform.set('macos');
    expect(wb.activePlatformGuide().youtubeCommand).toContain('brew');
    wb.guidePlatform.set('linux');
    expect(wb.activePlatformGuide().youtubeCommand).toContain('apt');

    wb.separationEngine.set('AudioSeparator');
    expect(wb.missingSelectedTool()).toContain('audio-separator');

    wb.openToolchainGuide();
    expect(wb.showToolchainDrawer()).toBe(true);
  });

  it('should mute/uncheck stems, solo individual parts, remove vocals, and sync BPM to click', async () => {
    const fixture = TestBed.createComponent(ImportWorkbenchComponent);
    const wb = fixture.componentInstance;
    const service = TestBed.inject(PsalmStageService);

    await wb.openFolderInWorkbench('/library/Holy Forever');
    wb.manifest.update((cur) =>
      cur
        ? {
          ...cur,
          stems: {
            drums: { file: 'drums.wav', pitched: false, is_cues: false, default_gain: 1.0, muted: false },
            bass: { file: 'bass.wav', pitched: true, is_cues: false, default_gain: 1.0, muted: false },
            vocals: { file: 'vocals.wav', pitched: true, is_cues: false, default_gain: 1.0, muted: false },
          },
        }
        : null,
    );
    await service.sendCommand({
      type: 'LoadSongDir',
      payload: '/library/Holy Forever',
    });

    // Vocals Off preset mutes vocals while keeping bass & drums active
    wb.applyInstrumentalOnly();
    expect(wb.editableStems().find((s) => s.key === 'vocals')?.muted).toBe(true);
    expect(wb.editableStems().find((s) => s.key === 'bass')?.muted).toBe(false);

    // Solo bass isolates only bass, then clearing solo restores prior state (vocals stays muted)
    wb.toggleStemSolo('bass');
    expect(wb.isStemSoloed('bass')).toBe(true);
    expect(wb.editableStems().find((s) => s.key === 'drums')?.muted).toBe(true);
    expect(wb.editableStems().find((s) => s.key === 'bass')?.muted).toBe(false);

    wb.toggleStemSolo('bass');
    expect(wb.isStemSoloed('bass')).toBe(false);
    expect(wb.editableStems().find((s) => s.key === 'drums')?.muted).toBe(false);
    expect(wb.editableStems().find((s) => s.key === 'vocals')?.muted).toBe(true);

    // Updating BPM in Workbench immediately synchronizes the metronome/engine timing
    wb.updateManifestField('bpm', 84.5);
    await Promise.resolve();
    expect(service.snapshot().current_bpm).toBe(84.5);
    expect(service.snapshot().base_bpm).toBe(84.5);

    // Live Stage Solo toggles stem isolation in snapshot
    const appFixture = TestBed.createComponent(App);
    const app = appFixture.componentInstance as unknown as {
      onStemSolo: (name: string) => void;
      isStageStemSoloed: (name: string) => boolean;
    };
    const firstStem = service.snapshot().stems[0];
    if (firstStem) {
      app.onStemSolo(firstStem.name);
      expect(app.isStageStemSoloed(firstStem.name)).toBe(true);
      expect(service.snapshot().stems.find((s) => s.name === firstStem.name)?.muted).toBe(false);
      app.onStemSolo(firstStem.name);
      expect(app.isStageStemSoloed(firstStem.name)).toBe(false);
    }
  });

  it('should index extracted YouTube stems into Library and skip re-extraction unless forced', async () => {
    const fixture = TestBed.createComponent(ImportWorkbenchComponent);
    const wb = fixture.componentInstance;
    const service = TestBed.inject(PsalmStageService);

    wb.ingestTab.set('youtube');
    wb.youtubeUrl.set('https://www.youtube.com/watch?v=TestWorship11');
    wb.songTitleInput.set('Praise (Live)');
    wb.separationEngine.set('AudioSeparator');
    wb.stemPreset.set('FourStems');

    await wb.startImportPipeline();
    const indexed = service.libraryEntries().find((e) => e.title === 'Praise (Live)');
    expect(indexed).toBeDefined();
    expect(indexed?.provenance?.source_ref).toBe('youtube:TestWorship11');
    expect(indexed?.provenance?.stem_preset).toBe('FourStems');
    expect(indexed?.stem_names.length).toBe(4);

    // Pasting an equivalent youtu.be URL resolves the cached Library entry and avoids re-extracting
    wb.youtubeUrl.set('https://youtu.be/TestWorship11?t=25');
    wb.stemPreset.set('SixStems');
    expect(wb.cachedLibraryMatch()?.dir).toBe(indexed?.dir);
    expect(wb.cachedSeparationChanged()).toBe(true);

    await wb.startImportPipeline();
    expect(service.workbenchJob()?.stage).toBe('Loaded from Library Cache');
    expect(
      service.libraryEntries().find((e) => e.title === 'Praise (Live)')?.provenance?.stem_preset,
    ).toBe('FourStems');

    // Enabling forceReextract runs the new 6-stem preset and updates the Library entry
    wb.forceReextract.set(true);
    await wb.startImportPipeline();
    expect(service.workbenchJob()?.stage).toBe('Available in Library');
    const updated = service.libraryEntries().find((e) => e.title === 'Praise (Live)');
    expect(updated?.provenance?.stem_preset).toBe('SixStems');
    expect(updated?.stem_names.length).toBe(6);
  });

  it('should provide a prominent live-safe metronome mute button and M shortcut', async () => {
    const fixture = TestBed.createComponent(App);
    const service = TestBed.inject(PsalmStageService);
    const app = fixture.componentInstance as unknown as {
      liveLock: { set: (v: boolean) => void };
      onGlobalKeydown: (ev: KeyboardEvent) => void;
    };
    fixture.detectChanges();

    const btn = fixture.nativeElement.querySelector(
      '[data-testid="live-metronome-toggle"]',
    ) as HTMLButtonElement | null;
    expect(btn).toBeTruthy();
    expect(service.snapshot().click_muted).toBe(false);
    expect(btn?.textContent).toContain('Click: ON (M)');

    // Enable Live Lock — metronome mute MUST still work during live play
    app.liveLock.set(true);
    fixture.detectChanges();
    expect(btn?.disabled).toBe(false);

    btn?.click();
    await Promise.resolve();
    fixture.detectChanges();
    expect(service.snapshot().click_muted).toBe(true);
    expect(btn?.textContent).toContain('Click: MUTED (M)');

    // M shortcut toggles metronome mute back on
    app.onGlobalKeydown(new KeyboardEvent('keydown', { key: 'm' }));
    await Promise.resolve();
    fixture.detectChanges();
    expect(service.snapshot().click_muted).toBe(false);
  });

  it('should transpose minor keys and preserve Unknown honestly', () => {
    expect(transposeKeyName('G', 2)).toBe('A');
    expect(transposeKeyName('Em', 2)).toBe('F#m');
    expect(transposeKeyName('Unknown', 0)).toBe('Unknown');
    expect(transposeKeyName('Unknown', 2)).toBe('Unknown (+2)');
  });

  it('should switch left/right panning assignment and 4-channel stereo output modes', async () => {
    const fixture = TestBed.createComponent(App);
    const service = TestBed.inject(PsalmStageService);
    fixture.detectChanges();

    const btn2Ch = fixture.nativeElement.querySelector('[data-testid="routing-layout-2ch"]') as HTMLButtonElement;
    const btn4Ch = fixture.nativeElement.querySelector('[data-testid="routing-layout-4ch"]') as HTMLButtonElement;
    const btnMusicFirst = fixture.nativeElement.querySelector('[data-testid="routing-side-music-first"]') as HTMLButtonElement;
    const btnClickFirst = fixture.nativeElement.querySelector('[data-testid="routing-side-click-first"]') as HTMLButtonElement;

    expect(service.snapshot().routing_mode).toBe('SplitLeftRight');

    // Swap Left/Right in 2-ch split mode -> Click Left / Music Right
    btnClickFirst.click();
    await Promise.resolve();
    fixture.detectChanges();
    expect(service.snapshot().routing_mode).toBe('SplitClickLeftMusicRight');
    const mapClickLeft = fixture.nativeElement.querySelector('[data-testid="routing-active-map"]') as HTMLElement;
    expect(mapClickLeft.textContent).toContain('Out 1 / Left (Mono)');
    expect(mapClickLeft.textContent).toContain('Click + Cues (IEM)');

    // Switch to 4-ch stereo while keeping Click-first assignment -> MultiOutClickLeftMusicRight
    btn4Ch.click();
    await Promise.resolve();
    fixture.detectChanges();
    expect(service.snapshot().routing_mode).toBe('MultiOutClickLeftMusicRight');
    expect(fixture.nativeElement.querySelector('[data-testid="routing-4ch-fallback-notice"]')).not.toBeNull();

    // Swap back to Music 1-2 / Click 3-4 in 4-ch stereo -> MultiOutStereo
    btnMusicFirst.click();
    await Promise.resolve();
    fixture.detectChanges();
    expect(service.snapshot().routing_mode).toBe('MultiOutStereo');

    // Simulate a 4-channel device connected -> fallback notice disappears
    service.snapshot.update((cur) => ({ ...cur, device_channels: 4 }));
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('[data-testid="routing-4ch-fallback-notice"]')).toBeNull();

    // Switch back to 2-ch split -> SplitLeftRight
    btn2Ch.click();
    await Promise.resolve();
    fixture.detectChanges();
    expect(service.snapshot().routing_mode).toBe('SplitLeftRight');
  });

  it('should allow dragging playhead cursor and Bar 1 handle on the waveform and keep Tap Tempo stationary', async () => {
    const fixture = TestBed.createComponent(ImportWorkbenchComponent);
    const wb = fixture.componentInstance;
    const service = TestBed.inject(PsalmStageService);

    await wb.openFolderInWorkbench('/library/Drag Test');
    fixture.detectChanges();

    const canvas = fixture.nativeElement.querySelector('[data-testid="waveform-canvas"]') as HTMLElement;
    const bar1Handle = fixture.nativeElement.querySelector('[data-testid="bar1-drag-handle"]') as HTMLButtonElement;
    const bar1Rail = fixture.nativeElement.querySelector('[data-testid="bar1-drag-rail"]') as HTMLElement;
    const floatingDock = fixture.nativeElement.querySelector('[data-testid="floating-tap-dock"]') as HTMLElement;
    const tapBtn = fixture.nativeElement.querySelector('[data-testid="tap-tempo-btn"]') as HTMLButtonElement;

    expect(canvas).toBeTruthy();
    expect(bar1Handle).toBeTruthy();
    expect(bar1Rail).toBeTruthy();
    expect(floatingDock).toBeTruthy();
    expect(floatingDock.className).toContain('fixed');
    expect(floatingDock.className).toContain('bottom-4');
    expect(floatingDock.className).toContain('z-50');
    expect(tapBtn).toBeTruthy();

    vi.spyOn(canvas, 'getBoundingClientRect').mockReturnValue({
      left: 100,
      top: 0,
      right: 500,
      bottom: 176,
      width: 400,
      height: 176,
      x: 100,
      y: 0,
      toJSON: () => ({}),
    });

    const dur = wb.effectiveDurationSec();
    const sendSpy = vi.spyOn(service, 'sendCommand');

    // 1. Drag playhead cursor from 25% -> 50% of waveform
    wb.onWaveformPointerDown({
      pointerType: 'mouse',
      button: 0,
      pointerId: 1,
      clientX: 200, // (200 - 100) / 400 = 0.25
      currentTarget: canvas,
    } as unknown as PointerEvent);
    expect(service.snapshot().current_position_sec).toBeCloseTo(dur * 0.25, 2);

    wb.onWindowPointerUp({
      clientX: 240, // (240 - 100) / 400 = 0.35 -> 84s (< 106.7s preview cap)
    } as unknown as PointerEvent);
    expect(service.snapshot().current_position_sec).toBeCloseTo(dur * 0.35, 2);

    // 2. Drag Bar 1 handle to 10% of waveform -> updates first_downbeat_sec and syncs timing
    wb.onBar1PointerDown(
      {
        pointerType: 'mouse',
        button: 0,
        pointerId: 2,
        clientX: 120,
        currentTarget: bar1Handle,
        stopPropagation: () => {},
        preventDefault: () => {},
      } as unknown as PointerEvent,
      canvas,
    );
    expect(wb.draggingTarget()).toBe('bar1');

    wb.onWindowPointerMove({ clientX: 140 } as unknown as PointerEvent); // 0.10
    expect(wb.manifest()!.first_downbeat_sec).toBeCloseTo(dur * 0.1, 2);

    wb.onWindowPointerUp({ clientX: 160 } as unknown as PointerEvent); // 0.15
    expect(wb.draggingTarget()).toBeNull();
    expect(wb.manifest()!.first_downbeat_sec).toBeCloseTo(dur * 0.15, 2);
    expect(sendSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'SetSongTiming',
        payload: expect.objectContaining({
          first_downbeat_sec: expect.closeTo(dur * 0.15, 2),
        }),
      }),
    );

    // 3. Tap Tempo pad has large stationary styling and stays locked across taps
    expect(tapBtn.className).toContain('w-full');
    expect(tapBtn.className).toContain('h-16');
    expect(tapBtn.className).toContain('shrink-0');
    expect(tapBtn.className).toContain('tabular-nums');
    const beforeRect = tapBtn.getBoundingClientRect();
    tapBtn.click();
    tapBtn.click();
    fixture.detectChanges();
    const afterRect = tapBtn.getBoundingClientRect();
    expect(afterRect.left).toBe(beforeRect.left);
    expect(afterRect.top).toBe(beforeRect.top);
    expect(afterRect.width).toBe(beforeRect.width);
    expect(afterRect.height).toBe(beforeRect.height);
  });

  it('should align Bar 1 and detect tempo from Beat 1 taps while auditioning', async () => {
    const fixture = TestBed.createComponent(ImportWorkbenchComponent);
    const wb = fixture.componentInstance;
    const service = TestBed.inject(PsalmStageService);

    await wb.openFolderInWorkbench('/library/Beat 1 Tap Test');
    wb.updateManifestField('bpm', 120);
    wb.updateManifestField('ts_num', 4);
    wb.updateManifestField('first_downbeat_sec', 0.25);
    fixture.detectChanges();

    const tapBeat1Btn = fixture.nativeElement.querySelector('[data-testid="tap-beat1-btn"]') as HTMLButtonElement;
    expect(tapBeat1Btn).toBeTruthy();
    expect(tapBeat1Btn.className).toContain('w-full');
    expect(tapBeat1Btn.className).toContain('h-16');
    expect(tapBeat1Btn.className).toContain('shrink-0');
    expect(tapBeat1Btn.className).toContain('tabular-nums');
    const beat1RectBefore = tapBeat1Btn.getBoundingClientRect();

    // Stopped at 0s: shows helpful notice without zeroing existing Bar 1
    service.snapshot.update((cur) => ({ ...cur, is_playing: false, current_position_sec: 0 }));
    fixture.detectChanges();
    tapBeat1Btn.click();
    fixture.detectChanges();
    expect(wb.manifest()!.first_downbeat_sec).toBeCloseTo(0.25, 3);
    expect(wb.workbenchNotice()).toContain('Press Play Audition');

    const sendSpy = vi.spyOn(service, 'sendCommand');

    // Actual song is 80 BPM 4/4 (secPerBar = 3.0s) with Bar 1 at 0.45s while manifest starts at 120 BPM.
    // Tap 1 @ 3.45s: aligns phase under initial 120 BPM (secPerBar = 2.0s -> 1.45s)
    service.snapshot.update((cur) => ({ ...cur, is_playing: true, current_position_sec: 3.45 }));
    fixture.detectChanges();
    tapBeat1Btn.click();
    fixture.detectChanges();

    expect(wb.beat1TapCount()).toBe(1);
    expect(wb.manifest()!.bpm).toBe(120);
    expect(wb.manifest()!.first_downbeat_sec).toBeCloseTo(1.45, 3);

    // Tap 2 @ 6.45s (dt = 3.0s): detects 80 BPM and realigns Bar 1 to 0.45s in one SetSongTiming call
    service.snapshot.update((cur) => ({ ...cur, is_playing: true, current_position_sec: 6.45 }));
    fixture.detectChanges();
    tapBeat1Btn.click();
    fixture.detectChanges();

    expect(wb.beat1TapCount()).toBe(2);
    expect(wb.manifest()!.bpm).toBe(80);
    expect(wb.manifest()!.first_downbeat_sec).toBeCloseTo(0.45, 3);
    expect(sendSpy).toHaveBeenLastCalledWith(
      expect.objectContaining({
        type: 'SetSongTiming',
        payload: expect.objectContaining({
          bpm: 80,
          first_downbeat_sec: expect.closeTo(0.45, 3),
        }),
      }),
    );

    // Tap 3 skipped 1 bar @ 12.45s (dt = 6.0s = 2 bars): keeps 80 BPM and Bar 1 = 0.45s
    service.snapshot.update((cur) => ({ ...cur, is_playing: true, current_position_sec: 12.45 }));
    fixture.detectChanges();
    tapBeat1Btn.click();
    fixture.detectChanges();

    expect(wb.beat1TapCount()).toBe(3);
    expect(wb.manifest()!.bpm).toBe(80);
    expect(wb.manifest()!.first_downbeat_sec).toBeCloseTo(0.45, 3);

    // Tapping an off-beat @ 13.95s (dt = 1.5s = 0.5 bars) resets Beat 1 buffer, keeps 80 BPM, snaps Bar 1 to 1.95s
    service.snapshot.update((cur) => ({ ...cur, is_playing: true, current_position_sec: 13.95 }));
    fixture.detectChanges();
    tapBeat1Btn.click();
    fixture.detectChanges();

    expect(wb.beat1TapCount()).toBe(1);
    expect(wb.manifest()!.bpm).toBe(80);
    expect(wb.manifest()!.first_downbeat_sec).toBeCloseTo(1.95, 3);

    const beat1RectAfter = tapBeat1Btn.getBoundingClientRect();
    expect(beat1RectAfter.left).toBe(beat1RectBefore.left);
    expect(beat1RectAfter.top).toBe(beat1RectBefore.top);
    expect(beat1RectAfter.width).toBe(beat1RectBefore.width);
    expect(beat1RectAfter.height).toBe(beat1RectBefore.height);
  });

  it('should configure per-song click mode and BPM per setlist slot and switch cleanly on stage', async () => {
    const fixture = TestBed.createComponent(SetlistStudioComponent);
    const studio = fixture.componentInstance;
    const service = TestBed.inject(PsalmStageService);

    await service.sendCommand({
      type: 'LoadSetlist',
      payload: {
        id: 'sunday-set',
        name: 'Sunday Set',
        items: [
          {
            song_id: 'song-a',
            song_dir: '/library/Song A',
            title: 'Song A',
            original_key: 'G',
            base_bpm: 72,
            base_click_mode: 'IntroOnly',
            key_shift_semitones: 0,
            transition_mode: 'AutoPause',
            crossfade_sec: 2.0,
            ambient_pad_enabled: true,
          },
          {
            song_id: 'song-b',
            song_dir: '/library/Song B',
            title: 'Song B',
            original_key: 'C',
            base_bpm: 128,
            base_click_mode: 'AlwaysOn',
            key_shift_semitones: 0,
            transition_mode: 'AutoAdvance',
            crossfade_sec: 2.0,
            ambient_pad_enabled: false,
          },
        ],
      },
    });
    fixture.detectChanges();

    const itemsBefore = service.snapshot().setlist_items;
    expect(itemsBefore[0].effective_click_mode).toBe('IntroOnly');
    expect(itemsBefore[1].effective_click_mode).toBe('AlwaysOn');

    // Customize slot 1 to Off + 132 BPM while keeping slot 0 IntroOnly + 72 BPM
    await studio.setSlotClickMode(itemsBefore[1], 'Off');
    await studio.setSlotBpm(itemsBefore[1], 132);
    fixture.detectChanges();

    expect(service.snapshot().click_mode).toBe('IntroOnly');
    expect(service.snapshot().click_muted).toBe(false);
    expect(service.snapshot().current_bpm).toBe(72);

    await service.sendCommand({ type: 'SelectSetlistSlot', payload: 1 });
    fixture.detectChanges();
    expect(service.snapshot().click_mode).toBe('Off');
    expect(service.snapshot().click_muted).toBe(true);
    expect(service.snapshot().current_bpm).toBe(132);
  });

  it('should select IntroOnly click mode in Import Workbench and sync it to engine timing', async () => {
    const fixture = TestBed.createComponent(ImportWorkbenchComponent);
    const wb = fixture.componentInstance;
    const service = TestBed.inject(PsalmStageService);

    await wb.openFolderInWorkbench('/library/Variable Tempo Song');
    fixture.detectChanges();

    const sendSpy = vi.spyOn(service, 'sendCommand');
    const select = fixture.nativeElement.querySelector(
      '[data-testid="workbench-click-mode-select"]',
    ) as HTMLSelectElement | null;
    expect(select).toBeTruthy();

    wb.updateManifestField('click_mode', 'IntroOnly');
    fixture.detectChanges();

    expect(wb.manifest()!.click_mode).toBe('IntroOnly');
    expect(wb.introEndBar()).toBe(5);
    expect(sendSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'SetSongTiming',
        payload: expect.objectContaining({
          click_mode: 'IntroOnly',
        }),
      }),
    );
    expect(service.snapshot().click_mode).toBe('IntroOnly');
  });

  it('should allow switching stage click mode to IntroOnly and show auto-off bar indicator', async () => {
    const fixture = TestBed.createComponent(App);
    const service = TestBed.inject(PsalmStageService);
    fixture.detectChanges();

    const select = fixture.nativeElement.querySelector(
      '[data-testid="stage-click-mode-select"]',
    ) as HTMLSelectElement | null;
    expect(select).toBeTruthy();

    await service.sendCommand({ type: 'SetClickMode', payload: 'IntroOnly' });
    fixture.detectChanges();

    expect(service.snapshot().click_mode).toBe('IntroOnly');
    expect((fixture.nativeElement as HTMLElement).textContent).toContain('Auto-off Bar 5');
  });

  it('should zoom waveform up to 32x, nudge playhead, rapidly annotate sections, and sync live to Stage', async () => {
    const wbFixture = TestBed.createComponent(ImportWorkbenchComponent);
    const wb = wbFixture.componentInstance;
    const stageFixture = TestBed.createComponent(App);
    const service = TestBed.inject(PsalmStageService);

    await wb.openFolderInWorkbench('/library/Section Annotator Test');
    wb.updateManifestField('bpm', 120); // 2.0 sec/bar, 0.5 sec/beat
    wb.updateManifestField('first_downbeat_sec', 0);
    wbFixture.detectChanges();

    // Step zoom in/out ergonomics (1x -> 2x -> 4x -> 8x -> ... -> 32x, and back out)
    expect(wb.waveformZoom()).toBe(1);
    expect(wb.beatTicks().length).toBe(0);
    wb.zoomIn();
    expect(wb.waveformZoom()).toBe(2);
    wb.setZoom(16);
    expect(wb.waveformZoom()).toBe(16);
    expect(wb.beatTicks().length).toBeGreaterThan(0);
    expect(wb.barTicks().every((t) => t.showLabel)).toBe(true);
    wb.zoomOut();
    expect(wb.waveformZoom()).toBe(8);
    wb.setZoom(32);
    expect(wb.waveformZoom()).toBe(32);

    // Seek to Bar 9 (16.0s at 120 BPM) and rapidly mark a Chorus, then custom name a Bridge at Bar 17 (32.0s)
    await service.sendCommand({ type: 'SeekSec', payload: 16.0 });
    wbFixture.detectChanges();
    expect(wb.playheadMarkBar()).toBe(9);

    wb.markSectionAtPlayhead('Chorus', 'emerald', 8);
    wbFixture.detectChanges();

    const sectionsAfterChorus = wb.manifest()!.sections;
    const chorus = sectionsAfterChorus.find((s) => s.name === 'Chorus');
    expect(chorus).toBeTruthy();
    expect(chorus!.start_bar).toBe(9);

    // Nudge playhead +1 bar (Bar 10) using precision control, then seek to Bar 17 and mark custom section
    wb.nudgePlayheadBeats(4);
    expect(wb.playheadMarkBar()).toBe(10);

    await service.sendCommand({ type: 'SeekSec', payload: 32.0 });
    wb.rapidSectionName.set('Spontaneous Worship');
    wb.markCustomSectionAtPlayhead();
    wbFixture.detectChanges();
    stageFixture.detectChanges();

    // Verify Workbench rapid annotations immediately became dynamic sections on Live Stage
    const stageSections = service.snapshot().sections;
    expect(stageSections.some((s) => s.name === 'Chorus' && s.start_bar === 9)).toBe(true);
    expect(stageSections.some((s) => s.name === 'Spontaneous Worship' && s.start_bar === 17)).toBe(
      true,
    );
    expect((stageFixture.nativeElement as HTMLElement).textContent).toContain('Spontaneous Worship');
  });

  it('drags and extends existing sections, renames inline, and deletes sections with contiguous live sync', async () => {
    const wbFixture = TestBed.createComponent(ImportWorkbenchComponent);
    const wb = wbFixture.componentInstance;
    const service = TestBed.inject(PsalmStageService);

    await wb.openFolderInWorkbench('/library/Edit Sections Test');
    wb.updateManifestField('bpm', 120); // 2.0 sec/bar
    wb.updateManifestField('first_downbeat_sec', 0);
    wbFixture.detectChanges();

    const initialSections = wb.manifest()!.sections;
    expect(initialSections.length).toBeGreaterThanOrEqual(2);
    const lastIdx = initialSections.length - 1;
    const origLastEnd = initialSections[lastIdx].end_bar;

    // 1. Right-edge handle exists on the trailing section and extends it via +4 bars & pointer drag
    const bands = wb.sectionBands();
    expect(bands[lastIdx].endHandleLeftPct).not.toBeNull();
    wb.extendSectionBars(lastIdx, 4);
    wbFixture.detectChanges();
    expect(wb.manifest()!.sections[lastIdx].end_bar).toBe(origLastEnd + 4);
    expect(service.snapshot().sections[lastIdx].end_bar).toBe(origLastEnd + 4);

    // Drag right-edge handle programmatically via onBoundaryPointerDown(..., 'end') + window pointermove/up
    const fakeCanvas = {
      getBoundingClientRect: () => ({ left: 0, width: 1000, top: 0, height: 100, right: 1000, bottom: 100 }),
      scrollWidth: 1000,
    } as unknown as HTMLElement;
    const ptrDown = new MouseEvent('pointerdown', { clientX: 500, bubbles: true }) as unknown as PointerEvent;
    wb.onBoundaryPointerDown(ptrDown, lastIdx, fakeCanvas, 'end');
    // Move to end of 240s waveform (clientX=1000 => 240s => Bar 121)
    window.dispatchEvent(new MouseEvent('pointermove', { clientX: 900 }));
    window.dispatchEvent(new MouseEvent('pointerup', { clientX: 900 }));
    wbFixture.detectChanges();
    expect(wb.manifest()!.sections[lastIdx].end_bar).toBeGreaterThan(origLastEnd + 4);

    // 2. Shared interior boundary drag moves section 1 start_bar and section 0 end_bar together
    const origSec0Id = wb.manifest()!.sections[0].id;
    // 10% of 240s = 24s = Bar 13 at 120 BPM
    wb.onBoundaryPointerDown(ptrDown, 1, fakeCanvas, 'start');
    window.dispatchEvent(new MouseEvent('pointermove', { clientX: 100 }));
    window.dispatchEvent(new MouseEvent('pointerup', { clientX: 100 }));
    wbFixture.detectChanges();
    expect(wb.manifest()!.sections[0].end_bar).toBe(13);
    expect(wb.manifest()!.sections[1].start_bar).toBe(13);

    // 3. Inline rename on section band preserves section ID and syncs live to Stage
    wb.startInlineBandRename(0);
    wb.editingBandName.set('Atmospheric Intro');
    wb.commitInlineBandRename();
    wbFixture.detectChanges();
    expect(wb.manifest()!.sections[0].name).toBe('Atmospheric Intro');
    expect(wb.manifest()!.sections[0].id).toBe(origSec0Id);
    expect(service.snapshot().sections[0].name).toBe('Atmospheric Intro');

    // 4. Deleting a section absorbs its span into neighbor without leaving gaps and syncs live
    const countBeforeDelete = wb.manifest()!.sections.length;
    const deletedEnd = wb.manifest()!.sections[1].end_bar;
    const deletedName = wb.manifest()!.sections[1].name;
    wb.removeSection(1);
    wbFixture.detectChanges();
    const afterDelete = wb.manifest()!.sections;
    expect(afterDelete.length).toBe(countBeforeDelete - 1);
    expect(afterDelete[0].end_bar).toBe(deletedEnd);
    expect(afterDelete.some((s) => s.name === deletedName)).toBe(false);
    expect(service.snapshot().sections.length).toBe(countBeforeDelete - 1);
    expect(service.snapshot().sections[0].end_bar).toBe(deletedEnd);
  });

  it('positions, drags, extends, and shortens sections to decimal timeline seconds without bar snapping', async () => {
    const wbFixture = TestBed.createComponent(ImportWorkbenchComponent);
    const wb = wbFixture.componentInstance;
    const stageFixture = TestBed.createComponent(App);
    const service = TestBed.inject(PsalmStageService);

    await wb.openFolderInWorkbench('/library/YouTube Live Song');
    wb.updateManifestField('bpm', 120); // Bars fall on even 2.00s boundaries (0, 2, 4, ...)
    wb.updateManifestField('first_downbeat_sec', 0);
    wbFixture.detectChanges();

    const dur = wb.effectiveDurationSec();
    const fakeCanvas = {
      getBoundingClientRect: () => ({ left: 0, width: 1000, top: 0, height: 100, right: 1000, bottom: 100 }),
      scrollWidth: 1000,
    } as unknown as HTMLElement;
    const ptrDown = new MouseEvent('pointerdown', { clientX: 0, bubbles: true }) as unknown as PointerEvent;

    // 1. Drag Section 0 start rightward to a non-bar decimal timestamp (e.g. 2.34s spoken intro skip)
    const xForSec = (targetSec: number) => (targetSec / dur) * 1000;
    wb.onBoundaryPointerDown(ptrDown, 0, fakeCanvas, 'start');
    window.dispatchEvent(new MouseEvent('pointermove', { clientX: xForSec(2.34) }));
    window.dispatchEvent(new MouseEvent('pointerup', { clientX: xForSec(2.34) }));
    wbFixture.detectChanges();
    expect(wb.manifest()!.sections[0].start_sec).toBeCloseTo(2.34, 1);

    // 2. Drag interior boundary to non-bar decimal time (e.g. 13.47s — NOT snapped to Bar 7=12s or Bar 8=14s)
    wb.onBoundaryPointerDown(ptrDown, 1, fakeCanvas, 'start');
    window.dispatchEvent(new MouseEvent('pointermove', { clientX: xForSec(13.47) }));
    window.dispatchEvent(new MouseEvent('pointerup', { clientX: xForSec(13.47) }));
    wbFixture.detectChanges();
    expect(wb.manifest()!.sections[0].end_sec).toBeCloseTo(13.47, 1);
    expect(wb.manifest()!.sections[1].start_sec).toBeCloseTo(13.47, 1);
    expect(service.snapshot().sections[1].start_sec).toBeCloseTo(13.47, 1);

    // 3. Drag trailing section right edge to extend AND shorten via extendSectionSec
    const lastIdx = wb.manifest()!.sections.length - 1;
    wb.onBoundaryPointerDown(ptrDown, lastIdx, fakeCanvas, 'end');
    window.dispatchEvent(new MouseEvent('pointermove', { clientX: xForSec(31.65) }));
    window.dispatchEvent(new MouseEvent('pointerup', { clientX: xForSec(31.65) }));
    wbFixture.detectChanges();
    expect(wb.manifest()!.sections[lastIdx].end_sec).toBeCloseTo(31.65, 1);

    wb.extendSectionSec(lastIdx, 1.25);
    expect(wb.manifest()!.sections[lastIdx].end_sec).toBeCloseTo(32.9, 1);
    wb.extendSectionSec(lastIdx, -3.45);
    expect(wb.manifest()!.sections[lastIdx].end_sec).toBeCloseTo(29.45, 1);

    // 4. Marking a new section at an off-grid decimal playhead (21.38s) preserves exact decimal timestamp on Stage
    await service.sendCommand({ type: 'SeekSec', payload: 21.38 });
    wb.markSectionAtPlayhead('Spontaneous', 'amber', 4);
    wbFixture.detectChanges();
    stageFixture.detectChanges();

    const marked = service.snapshot().sections.find((s) => s.name === 'Spontaneous');
    expect(marked).toBeTruthy();
    expect(marked!.start_sec).toBeCloseTo(21.38, 2);
    expect((stageFixture.nativeElement as HTMLElement).textContent).toContain('0:21.38');
  });

  it('renders Saved Setlists, AI Harness Setup MCP JSON, Review Needed badges, and suppresses external sync under Live Lock', async () => {
    const studioFixture = TestBed.createComponent(SetlistStudioComponent);
    const studio = studioFixture.componentInstance;
    const service = TestBed.inject(PsalmStageService);

    service.managedSetlists.set([
      {
        path: '/Users/demo/Music/PsalmStage/Setlists/sunday-nov-15.json',
        id: 'sunday-nov-15',
        name: 'Sunday Nov 15',
        song_count: 3,
        song_titles: ['Gratitude', 'Goodness of God', 'Praise'],
        total_estimated_sec: 840,
        modified_ms: 1700000000000,
      },
    ]);

    const firstSong = service.libraryEntries()[0];
    service.libraryEntries.set([
      {
        ...firstSong,
        provenance: {
          source_kind: 'youtube',
          source_ref: 'youtube:abc12345678',
          separation_engine: 'None',
          stem_preset: 'FourStems',
          needs_review: true,
          key_confidence: 0.35,
          review_notes: ['Verify Bar 1 downbeat and sections in Workbench.'],
        },
      },
      ...service.libraryEntries().slice(1),
    ]);
    await studio.addSongToSetlist(service.libraryEntries()[0]);

    // 1. Saved Setlists drawer
    studio.showSavedSetlists.set(true);
    // 2. AI Harness Setup panel
    studio.toggleAiSetup();
    // 3. External sync notice
    service.externalSyncNotice.set('Setlist "Sunday Nov 15" (3 songs) updated on disk — ready to load.');
    studioFixture.detectChanges();

    const el = studioFixture.nativeElement as HTMLElement;
    expect(el.querySelector('[data-testid="saved-setlists-drawer"]')?.textContent).toContain('Sunday Nov 15');
    const aiPanel = el.querySelector('[data-testid="ai-harness-setup-panel"]');
    expect(aiPanel?.textContent).toContain('"psalm-stage"');
    expect(aiPanel?.textContent).toContain('psalm-stage-cli');
    expect(el.querySelector('[data-testid="library-review-badge"]')?.textContent).toContain('Review Needed');
    expect(el.querySelector('[data-testid="slot-review-badge"]')?.textContent).toContain('Review Needed');
    expect(el.querySelector('[data-testid="external-sync-banner"]')).toBeTruthy();

    // 4. Suppress external sync banner when Live Lock is active
    service.liveLockActive.set(true);
    studioFixture.detectChanges();
    expect(el.querySelector('[data-testid="external-sync-banner"]')).toBeFalsy();
  });

  it('should support Tonic Pad Studio layers, minor voicing, custom presets, and setlist Preset Lock vs Pass-Through', async () => {
    const fixture = TestBed.createComponent(App);
    const service = TestBed.inject(PsalmStageService);
    const app = fixture.componentInstance as any;
    fixture.detectChanges();

    // Open Tonic Pad Studio modal
    const openBtn = fixture.nativeElement.querySelector('[data-testid="open-tonic-studio-btn"]') as HTMLButtonElement;
    expect(openBtn).toBeTruthy();
    openBtn.click();
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('[data-testid="tonic-pad-studio-modal"]')).toBeTruthy();

    // Select Reverse Piano preset and toggle Minor key mode
    const reversePreset = service.padPresets().find((p) => p.id === 'reverse-piano')!;
    expect(reversePreset).toBeTruthy();
    app.onSelectPadPreset(reversePreset);
    app.onSelectPadKey('A');
    app.onTogglePadMinor();
    fixture.detectChanges();

    expect(service.snapshot().pad_preset_name).toBe('Reverse Piano');
    expect(service.snapshot().pad_key).toBe('Am');
    expect(service.snapshot().pad_is_minor).toBe(true);

    // Customize Layer 2 and save custom user preset
    app.onUpdatePadLayer(1, { enabled: true, archetype: 'GuitarSwell', register: 'High', tonality: 'Minor' });
    app.onPadBrightnessSlider([0.74]);
    app.onPadShimmerSlider([0.63]);
    app.padNewPresetName.set('Late Night Prayer');
    await app.onSaveCustomPadPreset();
    fixture.detectChanges();

    const custom = service.padPresets().find((p) => p.name === 'Late Night Prayer');
    expect(custom).toBeTruthy();
    expect(custom!.is_factory).toBe(false);

    // Load a 2-slot setlist and lock current pad to slot 0, leaving slot 1 as Pass-Through
    await service.sendCommand({
      type: 'LoadSetlist',
      payload: {
        id: 'tonic-set',
        name: 'Tonic Test Set',
        items: [
          {
            song_id: 'song-a',
            title: 'Song A',
            original_key: 'Am',
            base_bpm: 72,
            key_shift_semitones: 0,
            transition_mode: 'AutoPause',
            crossfade_sec: 2.0,
            ambient_pad_enabled: true,
          },
          {
            song_id: 'song-b',
            title: 'Song B',
            original_key: 'G',
            base_bpm: 78,
            key_shift_semitones: 0,
            transition_mode: 'AutoPause',
            crossfade_sec: 2.0,
            ambient_pad_enabled: true,
          },
        ],
      },
    });
    await service.sendCommand({ type: 'SetPadEnabled', payload: true });
    await service.sendCommand({ type: 'LockCurrentPadToSlot', payload: 0 });
    expect(service.snapshot().setlist_items[0].pad_lock).toBeTruthy();
    expect(service.snapshot().setlist_items[1].pad_lock).toBeNull();

    // Tweak brightness live and move to slot 1 (Pass-Through): keeps live brightness, updates key
    await service.sendCommand({ type: 'SetPadFollowSongKey', payload: true });
    await service.sendCommand({ type: 'SetPadBrightness', payload: 0.42 });
    await service.sendCommand({ type: 'SelectSetlistSlot', payload: 1 });
    expect(service.snapshot().pad_key).toBe('G');
    expect(service.snapshot().pad_brightness).toBeCloseTo(0.42, 2);

    // Move back to slot 0 (Locked): restores locked brightness 0.74 and follows song key Am
    await service.sendCommand({ type: 'SelectSetlistSlot', payload: 0 });
    expect(service.snapshot().pad_key).toBe('Am');
    expect(service.snapshot().pad_is_minor).toBe(true);
    expect(service.snapshot().pad_brightness).toBeCloseTo(0.74, 2);

    await app.onDeleteCustomPadPreset(custom!.id);
    expect(service.padPresets().some((p) => p.id === custom!.id)).toBe(false);
  });

  it('should support Live Stage drag-drop, multi-select batch edit, service sections, and liveLock guard', async () => {
    const fixture = TestBed.createComponent(App);
    const service = TestBed.inject(PsalmStageService);
    const app = fixture.componentInstance as unknown as {
      liveLock: { set: (v: boolean) => void };
      addSectionKind: { set: (k: 'Praise' | 'Worship' | 'Sermon') => void };
      onAddServiceSection: () => void;
      onToggleSlotSelection: (slot: number, ev?: MouseEvent) => void;
      selectedSetlistSlots: () => number[];
      batchTargetKey: { set: (v: string) => void };
      batchClickMode: { set: (v: string) => void };
      batchPadEnabled: { set: (v: string) => void };
      batchCrossfadeSec: { set: (v: string) => void };
      batchPercussionMode: { set: (v: string) => void };
      batchPercussionStyle: { set: (v: string) => void };
      applyBatchSetlistEdit: () => void;
      onLiveStageDrop: (ev: unknown) => void;
      onAddStandaloneSlot: () => void;
    };

    await service.sendCommand({
      type: 'LoadSetlist',
      payload: {
        id: 'sunday-multi',
        name: 'Sunday Service',
        sections: [
          { id: 'sec-praise', name: 'Praise', kind: 'Praise', color: '#f59e0b', collapsed: false },
        ],
        items: [
          {
            song_id: 's1',
            title: 'Song One',
            original_key: 'C',
            base_bpm: 120,
            key_shift_semitones: 0,
            transition_mode: 'AutoAdvance',
            crossfade_sec: 2.0,
            ambient_pad_enabled: true,
            section_id: 'sec-praise',
          },
          {
            song_id: 's2',
            title: 'Song Two',
            original_key: 'G',
            base_bpm: 74,
            key_shift_semitones: 0,
            transition_mode: 'AutoPause',
            crossfade_sec: 2.0,
            ambient_pad_enabled: false,
            section_id: 'sec-praise',
          },
          {
            song_id: 's3',
            title: 'Song Three',
            original_key: 'D',
            base_bpm: 68,
            key_shift_semitones: 0,
            transition_mode: 'AutoPause',
            crossfade_sec: 2.0,
            ambient_pad_enabled: false,
          },
        ],
      },
    });
    fixture.detectChanges();

    // Add a Worship section and standalone Sermon PadOnly slot
    app.addSectionKind.set('Worship');
    app.onAddServiceSection();
    expect(service.snapshot().setlist_sections.some((s) => s.kind === 'Worship')).toBe(true);

    app.onAddStandaloneSlot();
    expect(service.snapshot().setlist_items.length).toBe(4);
    expect(service.snapshot().setlist_items[3].slot_kind).toBe('PadOnly');

    // Shift+Click range select from slot 0 to slot 2 selects [0, 1, 2]
    app.onToggleSlotSelection(0);
    app.onToggleSlotSelection(2, { shiftKey: true } as MouseEvent);
    expect(app.selectedSetlistSlots()).toEqual([0, 1, 2]);
    fixture.detectChanges();

    expect(fixture.nativeElement.querySelector('[data-testid="live-batch-toolbar"]')).toBeTruthy();

    // Apply Batch Edit: Key -> D, Click -> Off, Pad -> on, Crossfade -> 4.0s, Percussion -> Layer + HighlifePraise
    app.batchTargetKey.set('D');
    app.batchClickMode.set('Off');
    app.batchPadEnabled.set('on');
    app.batchCrossfadeSec.set('4');
    app.batchPercussionMode.set('Layer');
    app.batchPercussionStyle.set('HighlifePraise');
    app.applyBatchSetlistEdit();
    await Promise.resolve();

    const items = service.snapshot().setlist_items;
    expect(items[0].effective_key).toBe('D');
    expect(items[1].effective_key).toBe('D');
    expect(items[1].effective_click_mode).toBe('Off');
    expect(items[1].ambient_pad_enabled).toBe(true);
    expect(items[1].crossfade_sec).toBe(4);
    expect(items[2].percussion_lock?.style).toBe('HighlifePraise');

    // Reorder via onLiveStageDrop (slot 0 -> slot 1 inside sec-praise)
    const praiseBucket = {
      id: 'sec-praise',
      section: service.snapshot().setlist_sections[0],
      items: service.snapshot().setlist_items.slice(0, 2),
    };
    app.onLiveStageDrop({
      item: { data: service.snapshot().setlist_items[0] },
      container: { data: praiseBucket },
      currentIndex: 1,
    });
    await Promise.resolve();
    expect(service.snapshot().setlist_items[1].song_id).toBe('s1');

    // Live Lock hides drag handles, checkboxes, and blocks batch mutations
    app.liveLock.set(true);
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('[data-testid="live-setlist-drag-handle"]')).toBeNull();
    expect(fixture.nativeElement.querySelector('[data-testid="live-setlist-checkbox"]')).toBeNull();
  });

  it('should control Percussion Track modes, African/Funk/Worship styles, and 9-instrument mixer', async () => {
    const fixture = TestBed.createComponent(App);
    const service = TestBed.inject(PsalmStageService);
    const app = fixture.componentInstance as unknown as {
      percussionMixerExpanded: { set: (v: boolean) => void };
      onPercussionMode: (m: 'Off' | 'Layer' | 'PercussionOnly') => void;
      onPercussionStyle: (s: 'Woro' | 'Afrobeat' | 'FunkPocket') => void;
      onPercussionIntensity: (i: 'Low' | 'Medium' | 'High') => void;
      onTogglePercussionInstrument: (inst: 'Clave' | 'Tambourine', enabled: boolean) => void;
      onPercussionChannelGainSlider: (inst: 'Clave', vals: number[]) => void;
      onResetPercussionMix: () => void;
    };

    fixture.detectChanges();
    expect(service.snapshot().percussion_mode).toBe('Off');
    expect(service.snapshot().percussion_channels.length).toBe(20);

    app.onPercussionMode('PercussionOnly');
    app.onPercussionStyle('Woro');
    app.onPercussionIntensity('High');
    expect(service.snapshot().percussion_mode).toBe('PercussionOnly');
    expect(service.snapshot().percussion_style).toBe('Woro');
    expect(service.snapshot().percussion_intensity).toBe('High');

    // Expand instrument mixer & tweak Clave + Tambourine
    app.percussionMixerExpanded.set(true);
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('[data-testid="percussion-instrument-mixer"]')).toBeTruthy();

    app.onTogglePercussionInstrument('Tambourine', true);
    app.onPercussionChannelGainSlider('Clave', [1.25]);
    expect(
      service.snapshot().percussion_channels.find((c) => c.instrument === 'Tambourine')?.enabled,
    ).toBe(false);
    expect(
      service.snapshot().percussion_channels.find((c) => c.instrument === 'Clave')?.gain,
    ).toBe(1.25);

    app.onResetPercussionMix();
    expect(
      service.snapshot().percussion_channels.find((c) => c.instrument === 'Tambourine')?.enabled,
    ).toBe(true);
  });

  it('shows a single Open Loop Studio entry point on Live Stage and supports kits, saving, and WAV export in Loop Studio', async () => {
    const fixture = TestBed.createComponent(App);
    const service = TestBed.inject(PsalmStageService);
    fixture.detectChanges();
    await fixture.whenStable();

    const host = fixture.nativeElement as HTMLElement;
    // Duplicate inline Live Stage sequencer has been removed
    expect(host.querySelector('[data-testid="percussion-loop-studio"]')).toBeNull();
    expect(host.querySelector('[data-testid="percussion-studio-toggle"]')).toBeNull();

    const openStudioBtn = host.querySelector(
      '[data-testid="stage-open-loop-studio-btn"]',
    ) as HTMLButtonElement;
    expect(openStudioBtn).toBeTruthy();
    openStudioBtn.click();
    fixture.detectChanges();
    await fixture.whenStable();

    expect(host.querySelector('[data-testid="dedicated-loop-studio"]')).toBeTruthy();

    // Expand Sound & Mix drawer to generate kits
    (host.querySelector('[data-testid="loop-sound-mix-toggle"]') as HTMLButtonElement).click();
    fixture.detectChanges();
    const genBtn = Array.from(host.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Gen 5 Kits'),
    ) as HTMLButtonElement;
    expect(genBtn).toBeTruthy();
    genBtn.click();
    await Promise.resolve();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(service.percussionKits().length).toBeGreaterThanOrEqual(5);

    // Paint a Claps hit and Save Changes
    (host.querySelector('[data-testid="loop-pad-Claps-6"]') as HTMLButtonElement).click();
    fixture.detectChanges();
    expect(host.querySelector('[data-testid="loop-unsaved-badge"]')).toBeTruthy();
    (host.querySelector('[data-testid="loop-studio-save-btn"]') as HTMLButtonElement).click();
    await Promise.resolve();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(service.drumLoopSessions().length).toBe(1);
    expect(host.querySelector('[data-testid="loop-unsaved-badge"]')).toBeNull();

    // Expand Export WAV drawer and export a multi-stem bundle
    (host.querySelector('[data-testid="loop-export-toggle"]') as HTMLButtonElement).click();
    fixture.detectChanges();
    (host.querySelector('[data-testid="loop-studio-export-btn"]') as HTMLButtonElement).click();
    await Promise.resolve();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(host.querySelector('[data-testid="loop-studio-export"]')?.textContent).toContain(
      'isolated WAV stems',
    );
  });

  it('should propagate click off/on and row setting edits to all selected songs in a setlist', async () => {
    const fixture = TestBed.createComponent(App);
    const service = TestBed.inject(PsalmStageService);
    const app = fixture.componentInstance as unknown as {
      selectAllSetlistSlots: () => void;
      onClickMute: (muted: boolean) => void;
      onClickModeChange: (mode: 'AlwaysOn' | 'IntroOnly' | 'Off') => void;
      cycleSlotClickMode: (slot: number, current: 'AlwaysOn' | 'IntroOnly' | 'Off') => void;
      onBatchClickModeChange: (val: string) => void;
    };

    await service.sendCommand({
      type: 'LoadSetlist',
      payload: {
        id: 'click-batch',
        name: 'Click Batch Set',
        items: [
          {
            song_id: 's1',
            title: 'Song 1',
            original_key: 'G',
            base_bpm: 72,
            key_shift_semitones: 0,
            transition_mode: 'AutoPause',
            crossfade_sec: 2.0,
            ambient_pad_enabled: true,
          },
          {
            song_id: 's2',
            title: 'Song 2',
            original_key: 'C',
            base_bpm: 80,
            key_shift_semitones: 0,
            transition_mode: 'AutoPause',
            crossfade_sec: 2.0,
            ambient_pad_enabled: true,
          },
          {
            song_id: 's3',
            title: 'Song 3',
            original_key: 'D',
            base_bpm: 84,
            key_shift_semitones: 0,
            transition_mode: 'AutoPause',
            crossfade_sec: 2.0,
            ambient_pad_enabled: true,
          },
        ],
      },
    });
    fixture.detectChanges();

    // 1) Select All -> turn click OFF via header Click Mute button
    app.selectAllSetlistSlots();
    app.onClickMute(true);
    await Promise.resolve();
    expect(service.snapshot().setlist_items.every((it) => it.effective_click_mode === 'Off')).toBe(
      true,
    );

    // 2) Turn click back AlwaysOn via header Click Mode dropdown while all are selected
    app.onClickModeChange('AlwaysOn');
    await Promise.resolve();
    expect(
      service.snapshot().setlist_items.every((it) => it.effective_click_mode === 'AlwaysOn'),
    ).toBe(true);

    // 3) Cycle click on a single selected song row -> applies IntroOnly, then Off across all selected slots
    app.cycleSlotClickMode(1, 'AlwaysOn');
    await Promise.resolve();
    expect(
      service.snapshot().setlist_items.every((it) => it.effective_click_mode === 'IntroOnly'),
    ).toBe(true);

    app.cycleSlotClickMode(1, 'IntroOnly');
    await Promise.resolve();
    expect(service.snapshot().setlist_items.every((it) => it.effective_click_mode === 'Off')).toBe(
      true,
    );

    // 4) Immediate Batch dropdown apply (without needing a separate Apply click)
    app.onBatchClickModeChange('AlwaysOn');
    await Promise.resolve();
    expect(
      service.snapshot().setlist_items.every((it) => it.effective_click_mode === 'AlwaysOn'),
    ).toBe(true);

    app.onBatchClickModeChange('Off');
    await Promise.resolve();
    expect(service.snapshot().setlist_items.every((it) => it.effective_click_mode === 'Off')).toBe(
      true,
    );
  });

  it('should immediately propagate BPM changes to all selected setlist songs in Live Stage and Studio', async () => {
    const fixture = TestBed.createComponent(App);
    const service = TestBed.inject(PsalmStageService);
    const app = fixture.componentInstance as unknown as {
      selectAllSetlistSlots: () => void;
      onBatchBpmChange: (val: string | number) => void;
      onBpmAdjust: (delta: number) => void;
      onHeaderBpmChange: (val: string | number) => void;
    };

    await service.sendCommand({
      type: 'LoadSetlist',
      payload: {
        id: 'bpm-batch',
        name: 'BPM Batch Set',
        items: [
          {
            song_id: 's1',
            title: 'Song 1',
            original_key: 'G',
            base_bpm: 72,
            key_shift_semitones: 0,
            transition_mode: 'AutoPause',
            crossfade_sec: 2.0,
            ambient_pad_enabled: true,
          },
          {
            song_id: 's2',
            title: 'Song 2',
            original_key: 'C',
            base_bpm: 80,
            key_shift_semitones: 0,
            transition_mode: 'AutoPause',
            crossfade_sec: 2.0,
            ambient_pad_enabled: true,
          },
          {
            song_id: 's3',
            title: 'Song 3',
            original_key: 'D',
            base_bpm: 94,
            key_shift_semitones: 0,
            transition_mode: 'AutoPause',
            crossfade_sec: 2.0,
            ambient_pad_enabled: true,
          },
        ],
      },
    });
    fixture.detectChanges();

    // Select all songs, partial keystrokes '1' and '10' do nothing, '100' updates all immediately
    app.selectAllSetlistSlots();
    app.onBatchBpmChange('1');
    app.onBatchBpmChange('10');
    await Promise.resolve();
    expect(service.snapshot().setlist_items.map((it) => it.effective_bpm)).toEqual([72, 80, 94]);

    app.onBatchBpmChange('100');
    await Promise.resolve();
    expect(service.snapshot().setlist_items.every((it) => it.effective_bpm === 100)).toBe(true);
    expect(service.snapshot().current_bpm).toBe(100);

    // Header +1 BPM while all selected moves every selected song from 100 -> 101
    app.onBpmAdjust(1);
    await Promise.resolve();
    expect(service.snapshot().setlist_items.every((it) => it.effective_bpm === 101)).toBe(true);

    // Header direct BPM input sets all selected songs immediately
    app.onHeaderBpmChange(112);
    await Promise.resolve();
    expect(service.snapshot().setlist_items.every((it) => it.effective_bpm === 112)).toBe(true);

    // Setlist Studio setSlotBpm and onStudioBatchBpmChange propagate across checked slots
    const studioFixture = TestBed.createComponent(SetlistStudioComponent);
    const studio = studioFixture.componentInstance;
    studio.selectedStudioSlots.set([0, 1, 2]);
    await studio.setSlotBpm(service.snapshot().setlist_items[0], 100);
    expect(service.snapshot().setlist_items.every((it) => it.effective_bpm === 100)).toBe(true);

    studio.onStudioBatchBpmChange('96');
    await Promise.resolve();
    expect(service.snapshot().setlist_items.every((it) => it.effective_bpm === 96)).toBe(true);
  });

  it('should keep Dynamic Song Sections top-left, Sunday Setlist top-right, full-card song click, and hide setup under Live Lock', async () => {
    const fixture = TestBed.createComponent(App);
    const service = TestBed.inject(PsalmStageService);
    const app = fixture.componentInstance as unknown as {
      liveLock: { set: (v: boolean) => void; (): boolean };
    };

    await service.sendCommand({
      type: 'LoadSetlist',
      payload: {
        id: 'live-ux-set',
        name: 'Live UX Set',
        items: [
          {
            song_id: 's1',
            title: 'Very Long Worship Song Title That Must Stay Unoccluded In Live Performance Mode',
            original_key: 'G',
            base_bpm: 72,
            key_shift_semitones: 0,
            transition_mode: 'AutoPause',
            crossfade_sec: 2.0,
            ambient_pad_enabled: true,
          },
          {
            song_id: 's2',
            title: 'Second Praise Anthem Full Title',
            original_key: 'A',
            base_bpm: 128,
            key_shift_semitones: 0,
            transition_mode: 'AutoPause',
            crossfade_sec: 2.0,
            ambient_pad_enabled: false,
          },
        ],
      },
    });
    fixture.detectChanges();

    const host = fixture.nativeElement as HTMLElement;
    const primaryCol = host.querySelector('[data-testid="live-stage-primary-col"]') as HTMLElement;
    const setlistCol = host.querySelector('[data-testid="live-stage-setlist-col"]') as HTMLElement;
    expect(primaryCol).not.toBeNull();
    expect(setlistCol).not.toBeNull();
    expect(primaryCol.textContent).toContain('Dynamic Song Sections');
    expect(primaryCol.textContent).toContain('Tonic Pad Player');
    expect(primaryCol.textContent).toContain('Percussion Track');
    expect(setlistCol.textContent).toContain('Sunday Setlist');
    // Setup cards visible when unlocked
    expect(setlistCol.textContent).toContain('Song Library & Bundle Setup');
    expect(setlistCol.textContent).toContain('Audio Output Interface');

    // Engage Live Lock: setup cards hide, full row becomes a single clickable button with full unoccluded title
    app.liveLock.set(true);
    fixture.detectChanges();

    expect(setlistCol.textContent).not.toContain('Song Library & Bundle Setup');
    expect(setlistCol.textContent).not.toContain('Audio Output Interface');
    expect(setlistCol.textContent).not.toContain('MIDI Controller & Keyboard');

    const rows = Array.from(host.querySelectorAll('[data-testid="live-setlist-row"]')) as HTMLElement[];
    expect(rows.length).toBe(2);
    // In Live Lock mode each row has exactly 1 button covering the whole row (no disabled inner buttons blocking clicks)
    for (const row of rows) {
      const buttons = row.querySelectorAll('button');
      expect(buttons.length).toBe(1);
      expect(buttons[0].getAttribute('data-testid')).toBe('live-setlist-select-btn');
      expect(buttons[0].disabled).toBe(false);
    }

    const titles = Array.from(host.querySelectorAll('[data-testid="live-setlist-title"]'));
    expect(titles[0].textContent).toContain('Very Long Worship Song Title');
    expect(titles[1].textContent).toContain('Second Praise Anthem Full Title');

    const nowPlayingBanner = host.querySelector('[data-testid="dynamic-sections-now-playing"]') as HTMLElement;
    const nowPlayingTitle = host.querySelector('[data-testid="dynamic-sections-song-title"]') as HTMLElement;
    expect(nowPlayingBanner).not.toBeNull();
    expect(nowPlayingTitle.textContent).toContain('Very Long Worship Song Title');

    // Clicking anywhere on the second song card switches active song immediately under Live Lock
    const secondBtn = rows[1].querySelector('[data-testid="live-setlist-select-btn"]') as HTMLButtonElement;
    secondBtn.click();
    await Promise.resolve();
    fixture.detectChanges();
    expect(service.snapshot().active_setlist_slot).toBe(1);
    expect(nowPlayingTitle.textContent).toContain('Second Praise Anthem Full Title');
    expect(nowPlayingBanner.textContent).toContain('Song 2 / 2');

    // Starting playback clearly marks Playing in the Dynamic Song Sections now-playing banner
    await service.sendCommand({ type: 'Play' });
    fixture.detectChanges();
    expect(nowPlayingBanner.textContent).toContain('Playing');
  });

  it('should persist preview setlist and stage configurations across service reload', async () => {
    const service = TestBed.inject(PsalmStageService);
    await service.sendCommand({ type: 'SetSetlistName', payload: 'Sunday Night Vigil' });
    await service.sendCommand({
      type: 'UpsertSetlistSection',
      payload: {
        id: 'sec-praise',
        name: 'High Praise',
        kind: 'Praise',
        collapsed: false,
      },
    });
    await service.sendCommand({
      type: 'AddStandaloneSetlistSlot',
      payload: {
        title: 'Opening Prayer Pad',
        slot_kind: 'PadOnly',
        key: 'D',
        bpm: 70,
        time_signature: [4, 4],
        section_id: 'sec-praise',
      },
    });
    await service.sendCommand({
      type: 'AddStandaloneSetlistSlot',
      payload: {
        title: 'Afrobeat Praise Groove',
        slot_kind: 'PercussionGroove',
        key: 'G',
        bpm: 112,
        time_signature: [4, 4],
        section_id: 'sec-praise',
      },
    });
    await service.sendCommand({ type: 'SelectSetlistSlot', payload: 1 });
    await service.sendCommand({ type: 'SetRoutingMode', payload: 'SplitClickLeftMusicRight' });
    await service.sendCommand({ type: 'SetPercussionStyle', payload: 'Afrobeat' });
    await service.sendCommand({ type: 'SetClickMuted', payload: true });
    await service.sendCommand({ type: 'SetPadEnabled', payload: true });
    await service.sendCommand({ type: 'Play' });

    const stored = window.localStorage.getItem(PREVIEW_SESSION_STORAGE_KEY);
    expect(stored).toBeTruthy();

    // Simulate an app reload with a fresh TestBed & PsalmStageService instance
    TestBed.resetTestingModule();
    await TestBed.configureTestingModule({ imports: [App] }).compileComponents();
    const reloaded = TestBed.inject(PsalmStageService);
    const snap = reloaded.snapshot();

    expect(snap.setlist_name).toBe('Sunday Night Vigil');
    expect(snap.setlist_sections.map((s) => s.name)).toContain('High Praise');
    expect(snap.setlist_items.length).toBe(2);
    expect(snap.setlist_items[1].title).toBe('Afrobeat Praise Groove');
    expect(snap.active_setlist_slot).toBe(1);
    expect(snap.routing_mode).toBe('SplitClickLeftMusicRight');
    expect(snap.percussion_style).toBe('Afrobeat');
    expect(snap.click_muted).toBe(true);
    // Safety reset on reload: transport stopped and tonic pad disengaged
    expect(snap.is_playing).toBe(false);
    expect(snap.pad_enabled).toBe(false);
  });

  it('should persist UI workspace preferences across App reload', async () => {
    const fixture = TestBed.createComponent(App);
    const app = fixture.componentInstance as unknown as {
      workspaceMode: { set: (m: 'stage' | 'studio' | 'workbench') => void; (): string };
      customFolderPath: { set: (p: string) => void; (): string };
      selectedMidiPortIndex: { set: (i: number) => void; (): number };
      percussionMixerExpanded: { set: (v: boolean) => void; (): boolean };
      padStudioOpen: { set: (v: boolean) => void; (): boolean };
    };
    app.workspaceMode.set('studio');
    app.customFolderPath.set('/Music/Sunday/Rehearsal');
    app.selectedMidiPortIndex.set(2);
    app.percussionMixerExpanded.set(true);
    app.padStudioOpen.set(true);
    fixture.detectChanges();
    await fixture.whenStable();

    expect(window.localStorage.getItem(UI_SESSION_STORAGE_KEY)).toContain('studio');

    fixture.destroy();
    TestBed.resetTestingModule();
    await TestBed.configureTestingModule({ imports: [App] }).compileComponents();
    const nextFixture = TestBed.createComponent(App);
    const nextApp = nextFixture.componentInstance as unknown as typeof app;

    expect(nextApp.workspaceMode()).toBe('studio');
    expect(nextApp.customFolderPath()).toBe('/Music/Sunday/Rehearsal');
    expect(nextApp.selectedMidiPortIndex()).toBe(2);
    expect(nextApp.percussionMixerExpanded()).toBe(true);
    expect(nextApp.padStudioOpen()).toBe(true);
  });

  it('switches to dedicated Loop Studio workspace, plays loop audition, and authors 4-bar variations with turnaround fill', async () => {
    const service = TestBed.inject(PsalmStageService);
    const fixture = TestBed.createComponent(App);
    fixture.detectChanges();
    await fixture.whenStable();

    // Switch via top navigation Loop Studio button
    const loopsTab = fixture.nativeElement.querySelector(
      '[data-testid="workspace-tab-loops"]',
    ) as HTMLButtonElement;
    expect(loopsTab).toBeTruthy();
    loopsTab.click();
    fixture.detectChanges();
    await fixture.whenStable();

    expect(
      fixture.nativeElement.querySelector('[data-testid="dedicated-loop-studio"]'),
    ).toBeTruthy();

    // Play loop directly from unified top-bar transport
    expect(
      fixture.nativeElement.querySelector('[data-testid="loop-studio-play-btn"]'),
    ).toBeNull();
    expect(
      fixture.nativeElement.querySelector('[data-testid="loop-studio-bpm-dial"]'),
    ).toBeNull();
    const playBtn = fixture.nativeElement.querySelector(
      '[data-testid="header-play-stop-btn"]',
    ) as HTMLButtonElement;
    expect(playBtn).toBeTruthy();
    expect(playBtn.textContent?.trim()).toBe('PLAY LOOP (Space)');
    playBtn.click();
    fixture.detectChanges();
    expect(service.snapshot().percussion_audition_playing).toBe(true);
    expect(service.snapshot().is_playing).toBe(false);
    expect(playBtn.textContent?.trim()).toBe('STOP LOOP (Space)');

    // Adjust BPM live via unified top-bar BPM control while loop is auditioning
    const bpmInput = fixture.nativeElement.querySelector(
      '[data-testid="header-bpm-input"]',
    ) as HTMLInputElement;
    bpmInput.value = '126';
    bpmInput.dispatchEvent(new Event('input'));
    bpmInput.dispatchEvent(new Event('change'));
    fixture.detectChanges();

    // Expand cycle length to 4 Bars
    const bars4Btn = fixture.nativeElement.querySelector(
      '[data-testid="loop-cycle-bars-4"]',
    ) as HTMLButtonElement;
    bars4Btn.click();
    fixture.detectChanges();

    expect(service.snapshot().percussion_custom_pattern?.bars_in_cycle).toBe(4);
    expect(
      fixture.nativeElement.querySelector('[data-testid="loop-bar-tab-3"]'),
    ).toBeTruthy();

    // Switch to Bar 4 tab, apply turnaround fill variation on last beat of Bar 4 (steps 60..63)
    const bar4Tab = fixture.nativeElement.querySelector(
      '[data-testid="loop-bar-tab-3"]',
    ) as HTMLButtonElement;
    bar4Tab.click();
    fixture.detectChanges();

    (
      fixture.nativeElement.querySelector('[data-testid="loop-quick-tools-toggle"]') as HTMLButtonElement
    ).click();
    fixture.detectChanges();

    const turnaroundBtn = fixture.nativeElement.querySelector(
      '[data-testid="loop-turnaround-fill-btn"]',
    ) as HTMLButtonElement;
    turnaroundBtn.click();
    fixture.detectChanges();

    const pat = service.snapshot().percussion_custom_pattern;
    expect(
      pat?.hits.some((h) => h.step === 63 && h.instrument === 'Snare' && h.variant === 'Accent'),
    ).toBe(true);

    // Stop audition and return to Live Stage via "Use on Live Stage Now" inside Attach panel
    playBtn.click();
    fixture.detectChanges();
    expect(service.snapshot().percussion_audition_playing).toBe(false);

    (
      fixture.nativeElement.querySelector('[data-testid="loop-attach-menu-btn"]') as HTMLButtonElement
    ).click();
    fixture.detectChanges();

    const useLiveBtn = fixture.nativeElement.querySelector(
      '[data-testid="loop-use-on-stage-btn"]',
    ) as HTMLButtonElement;
    useLiveBtn.click();
    fixture.detectChanges();
    await fixture.whenStable();

    expect(service.snapshot().percussion_mode).not.toBe('Off');
    expect(
      fixture.nativeElement.querySelector('[data-testid="dynamic-sections-card"]'),
    ).toBeTruthy();
  });

  it('syncs custom loop tempo to live setlist tempo and exposes saved loops inside Stage Style & Setlist Studio', async () => {
    const service = TestBed.inject(PsalmStageService);
    await service.sendCommand({
      type: 'AddStandaloneSetlistSlot',
      payload: {
        title: 'Sunday Worship 94',
        slot_kind: 'PercussionGroove',
        key: 'G',
        bpm: 94,
        time_signature: [4, 4],
      },
    });
    const addedSlot = service.snapshot().setlist_items.findIndex((i) => i.title === 'Sunday Worship 94');
    await service.sendCommand({ type: 'SelectSetlistSlot', payload: addedSlot });
    expect(service.snapshot().current_bpm).toBe(94);
    expect(service.snapshot().percussion_audition_bpm).toBe(94);

    // Save a custom loop in Loop Studio and confirm audition plays at live setlist tempo (94 BPM)
    const fixture = TestBed.createComponent(App);
    fixture.detectChanges();
    await fixture.whenStable();

    (
      fixture.nativeElement.querySelector('[data-testid="workspace-tab-loops"]') as HTMLButtonElement
    ).click();
    fixture.detectChanges();
    await fixture.whenStable();

    const bpmInput = fixture.nativeElement.querySelector(
      '[data-testid="header-bpm-input"]',
    ) as HTMLInputElement;
    expect(Number(bpmInput.value)).toBe(94);

    const titleInput = fixture.nativeElement.querySelector(
      '[data-testid="loop-studio-title-input"]',
    ) as HTMLInputElement;
    titleInput.value = 'Sunday Groove 94';
    titleInput.dispatchEvent(new Event('input'));
    fixture.detectChanges();

    (
      fixture.nativeElement.querySelector('[data-testid="loop-studio-save-btn"]') as HTMLButtonElement
    ).click();
    fixture.detectChanges();
    await fixture.whenStable();

    // Adjusting BPM in live stage updates loop audition BPM in lockstep
    (
      fixture.nativeElement.querySelector('[data-testid="header-play-stop-btn"]') as HTMLButtonElement
    ).click();
    fixture.detectChanges();
    await service.sendCommand({ type: 'AdjustBpm', payload: 4 });
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(service.snapshot().current_bpm).toBe(98);
    expect(service.snapshot().percussion_audition_bpm).toBe(98);
    expect(Number(bpmInput.value)).toBe(98);

    // Return to Live Stage via Attach panel and verify the saved loop appears inside Style / Custom Loop dropdown
    (
      fixture.nativeElement.querySelector('[data-testid="loop-attach-menu-btn"]') as HTMLButtonElement
    ).click();
    fixture.detectChanges();
    (
      fixture.nativeElement.querySelector('[data-testid="loop-use-on-stage-btn"]') as HTMLButtonElement
    ).click();
    fixture.detectChanges();
    await fixture.whenStable();

    const stageStyleSelect = fixture.nativeElement.querySelector(
      '[data-testid="percussion-style-select"]',
    ) as HTMLSelectElement;
    const customOpt = Array.from(stageStyleSelect.options).find((o) =>
      o.textContent?.includes('Sunday Groove 94'),
    );
    expect(customOpt).toBeTruthy();

    // Also verify it appears in Setlist Studio per-slot Style / Custom Loop picker
    const studioTab = Array.from(
      fixture.nativeElement.querySelectorAll('nav button'),
    ).find((b) => (b as HTMLElement).textContent?.includes('Setlist Studio')) as HTMLButtonElement;
    studioTab.click();
    fixture.detectChanges();
    await fixture.whenStable();

    const slotStyleSelect = fixture.nativeElement.querySelector(
      '[data-testid="slot-percussion-style-select"]',
    ) as HTMLSelectElement;
    const slotCustomOpt = Array.from(slotStyleSelect.options).find((o) =>
      o.textContent?.includes('Sunday Groove 94'),
    );
    expect(slotCustomOpt).toBeTruthy();
  });

  it('unifies Play/Stop, Metronome Click, Bar:Beat, and Tempo dial between top bar and Loop Studio', async () => {
    const fixture = TestBed.createComponent(App);
    const service = TestBed.inject(PsalmStageService);
    await fixture.whenStable();
    fixture.detectChanges();

    const app = fixture.componentInstance as unknown as {
      selectedSetlistSlots: { set: (slots: number[]) => void };
      setWorkspaceMode: (m: 'stage' | 'studio' | 'loops' | 'workbench') => void;
    };
    const stageBpmBefore = service.snapshot().current_bpm;
    const slot0ClickBefore = service.snapshot().setlist_items[0]?.click_mode ?? null;
    app.selectedSetlistSlots.set([0]);
    fixture.detectChanges();

    // Open Loop Studio
    (
      fixture.nativeElement.querySelector('[data-testid="workspace-tab-loops"]') as HTMLButtonElement
    ).click();
    fixture.detectChanges();
    await fixture.whenStable();

    const host = fixture.nativeElement as HTMLElement;
    expect(host.querySelector('[data-testid="loop-studio-play-btn"]')).toBeNull();
    expect(host.querySelector('[data-testid="loop-studio-bpm-dial"]')).toBeNull();
    expect(host.querySelector('[data-testid="stage-click-mode-select"]')).toBeNull();
    expect(host.textContent).toContain('LOOP BPM');

    const playBtn = host.querySelector('[data-testid="header-play-stop-btn"]') as HTMLButtonElement;
    expect(playBtn.textContent?.trim()).toBe('PLAY LOOP (Space)');

    // Spacebar toggles Loop Studio audition playback (NOT Live Stage song playback)
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Space', key: ' ', bubbles: true }));
    fixture.detectChanges();
    expect(service.snapshot().percussion_audition_playing).toBe(true);
    expect(service.snapshot().is_playing).toBe(false);
    expect(playBtn.textContent?.trim()).toBe('STOP LOOP (Space)');

    // M shortcut and top-bar Click toggle mute/unmute without mutating selected setlist slot
    const clickBefore = service.snapshot().click_muted;
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'm', bubbles: true }));
    fixture.detectChanges();
    expect(service.snapshot().click_muted).toBe(!clickBefore);
    expect(service.snapshot().setlist_items[0]?.click_mode ?? null).toBe(slot0ClickBefore);

    (host.querySelector('[data-testid="live-metronome-toggle"]') as HTMLButtonElement).click();
    fixture.detectChanges();
    expect(service.snapshot().click_muted).toBe(clickBefore);
    expect(service.snapshot().setlist_items[0]?.click_mode ?? null).toBe(slot0ClickBefore);

    // Header BPM inc & input update Loop Studio audition BPM without changing Live Stage song BPM
    const bpmInc = host.querySelector('[data-testid="header-bpm-inc"]') as HTMLButtonElement;
    bpmInc.click();
    fixture.detectChanges();
    expect(service.snapshot().percussion_audition_bpm).toBe(Math.round(stageBpmBefore) + 1);
    expect(service.snapshot().current_bpm).toBe(stageBpmBefore);

    const bpmInput = host.querySelector('[data-testid="header-bpm-input"]') as HTMLInputElement;
    bpmInput.value = '132';
    bpmInput.dispatchEvent(new Event('input'));
    bpmInput.dispatchEvent(new Event('change'));
    fixture.detectChanges();
    expect(service.snapshot().percussion_audition_bpm).toBe(132);
    expect(service.snapshot().current_bpm).toBe(stageBpmBefore);

    // Switching away from Loop Studio stops active audition cleanly
    app.setWorkspaceMode('stage');
    fixture.detectChanges();
    await fixture.whenStable();
    expect(service.snapshot().percussion_audition_playing).toBe(false);
    expect(host.querySelector('[data-testid="stage-click-mode-select"]')).toBeTruthy();
    expect(playBtn.textContent?.trim()).toBe('PLAY (Space)');
  });

  it('clears all hits in the active Loop Studio section with one click and supports Undo Clear', async () => {
    const fixture = TestBed.createComponent(App);
    const service = TestBed.inject(PsalmStageService);
    await fixture.whenStable();
    fixture.detectChanges();

    const host = fixture.nativeElement as HTMLElement;
    (host.querySelector('[data-testid="workspace-tab-loops"]') as HTMLButtonElement).click();
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();

    const activeIdBefore = service.snapshot().active_loop_section_id;
    const otherSectionCountsBefore = service
      .snapshot()
      .loop_sections.filter((s) => s.id !== activeIdBefore)
      .map((s) => ({ id: s.id, count: s.custom_pattern?.hits.length ?? 0 }));
    const initialHitCount = service.snapshot().percussion_custom_pattern?.hits.length ?? 0;
    expect(initialHitCount).toBeGreaterThan(0);

    // Clear active section in one click
    const clearBtn = host.querySelector('[data-testid="loop-clear-section-btn"]') as HTMLButtonElement;
    expect(clearBtn).toBeTruthy();
    clearBtn.click();
    fixture.detectChanges();

    expect(service.snapshot().percussion_custom_pattern?.hits.length).toBe(0);
    expect(host.querySelector('[data-testid="loop-unsaved-badge"]')).toBeTruthy();
    const otherSectionCountsAfter = service
      .snapshot()
      .loop_sections.filter((s) => s.id !== activeIdBefore)
      .map((s) => ({ id: s.id, count: s.custom_pattern?.hits.length ?? 0 }));
    expect(otherSectionCountsAfter).toEqual(otherSectionCountsBefore);

    // Undo Clear restores all hits and dismisses the Undo button
    const undoBtn = host.querySelector('[data-testid="loop-undo-clear-section-btn"]') as HTMLButtonElement;
    expect(undoBtn).toBeTruthy();
    undoBtn.click();
    fixture.detectChanges();

    expect(service.snapshot().percussion_custom_pattern?.hits.length).toBe(initialHitCount);
    expect(host.querySelector('[data-testid="loop-undo-clear-section-btn"]')).toBeNull();

    // Clearing again and painting a step dismisses Undo Clear
    (host.querySelector('[data-testid="loop-clear-section-btn"]') as HTMLButtonElement).click();
    fixture.detectChanges();
    expect(host.querySelector('[data-testid="loop-undo-clear-section-btn"]')).toBeTruthy();

    (host.querySelector('[data-testid="loop-pad-Kick-0"]') as HTMLButtonElement).click();
    fixture.detectChanges();
    expect(service.snapshot().percussion_custom_pattern?.hits.length).toBe(1);
    expect(host.querySelector('[data-testid="loop-undo-clear-section-btn"]')).toBeNull();
  });

  it('exposes Clear Bar directly beside the Bar tabs with single-bar clearing and Undo Clear', async () => {
    const fixture = TestBed.createComponent(App);
    const service = TestBed.inject(PsalmStageService);
    await fixture.whenStable();
    fixture.detectChanges();

    const host = fixture.nativeElement as HTMLElement;
    (host.querySelector('[data-testid="workspace-tab-loops"]') as HTMLButtonElement).click();
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();

    const patBefore = service.snapshot().percussion_custom_pattern!;
    expect(patBefore.bars_in_cycle).toBeGreaterThanOrEqual(2);
    const spb = patBefore.steps_per_bar;
    const bar1Before = patBefore.hits.filter((h) => h.step < spb);
    const bar2Before = patBefore.hits.filter((h) => h.step >= spb && h.step < spb * 2);
    expect(bar1Before.length).toBeGreaterThan(0);
    expect(bar2Before.length).toBeGreaterThan(0);

    // Clear Bar 1 button is immediately visible without opening Quick Tools
    const clearBarBtn = host.querySelector('[data-testid="loop-clear-bar-btn"]') as HTMLButtonElement;
    expect(clearBarBtn).toBeTruthy();
    expect(clearBarBtn.textContent?.trim()).toBe('Clear Bar 1');

    clearBarBtn.click();
    fixture.detectChanges();

    const patAfterClear = service.snapshot().percussion_custom_pattern!;
    expect(patAfterClear.hits.filter((h) => h.step < spb).length).toBe(0);
    expect(patAfterClear.hits.filter((h) => h.step >= spb && h.step < spb * 2)).toEqual(bar2Before);

    // Undo Clear restores Bar 1's exact hits
    const undoBarBtn = host.querySelector('[data-testid="loop-undo-clear-bar-btn"]') as HTMLButtonElement;
    expect(undoBarBtn).toBeTruthy();
    expect(undoBarBtn.textContent?.trim()).toBe('Undo Clear');
    undoBarBtn.click();
    fixture.detectChanges();

    expect(service.snapshot().percussion_custom_pattern!.hits).toEqual(patBefore.hits);
    expect(host.querySelector('[data-testid="loop-undo-clear-bar-btn"]')).toBeNull();

    // Switching to Bar 2 and All 2B updates the label cleanly
    (host.querySelector('[data-testid="loop-bar-tab-1"]') as HTMLButtonElement).click();
    fixture.detectChanges();
    expect((host.querySelector('[data-testid="loop-clear-bar-btn"]') as HTMLButtonElement).textContent?.trim()).toBe(
      'Clear Bar 2',
    );

    (host.querySelector('[data-testid="loop-bar-tab-all"]') as HTMLButtonElement).click();
    fixture.detectChanges();
    expect((host.querySelector('[data-testid="loop-clear-bar-btn"]') as HTMLButtonElement).textContent?.trim()).toBe(
      'Clear All Bars',
    );
  });

  it('copies hits across bars via the inline Copy from... bar dropdown', async () => {
    const fixture = TestBed.createComponent(App);
    const service = TestBed.inject(PsalmStageService);
    await fixture.whenStable();
    fixture.detectChanges();

    const host = fixture.nativeElement as HTMLElement;
    (host.querySelector('[data-testid="workspace-tab-loops"]') as HTMLButtonElement).click();
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();

    // Hidden in 1B mode
    (host.querySelector('[data-testid="loop-cycle-bars-1"]') as HTMLButtonElement).click();
    fixture.detectChanges();
    expect(host.querySelector('[data-testid="loop-studio-copy-bar-select"]')).toBeNull();

    // Visible in 2B mode without opening Quick Tools
    (host.querySelector('[data-testid="loop-cycle-bars-2"]') as HTMLButtonElement).click();
    fixture.detectChanges();
    const copyBarSelect = host.querySelector(
      '[data-testid="loop-studio-copy-bar-select"]',
    ) as HTMLSelectElement;
    expect(copyBarSelect).toBeTruthy();

    const spb = service.snapshot().percussion_custom_pattern!.steps_per_bar;
    // Clear Bar 2, then copy Bar 1 -> Bar 2
    (host.querySelector('[data-testid="loop-bar-tab-1"]') as HTMLButtonElement).click();
    fixture.detectChanges();
    (host.querySelector('[data-testid="loop-clear-bar-btn"]') as HTMLButtonElement).click();
    fixture.detectChanges();
    expect(
      service.snapshot().percussion_custom_pattern!.hits.filter((h) => h.step >= spb).length,
    ).toBe(0);

    const bar1Normalized = service
      .snapshot()
      .percussion_custom_pattern!.hits.filter((h) => h.step < spb)
      .map((h) => ({ ...h, step: h.step }));

    copyBarSelect.value = 'bar:0';
    copyBarSelect.dispatchEvent(new Event('change'));
    fixture.detectChanges();

    const bar2Copied = service
      .snapshot()
      .percussion_custom_pattern!.hits.filter((h) => h.step >= spb && h.step < spb * 2)
      .map((h) => ({ ...h, step: h.step - spb }));
    expect(bar2Copied).toEqual(bar1Normalized);

    // Edit Bar 1 (add/toggle step 0 on Kick or clear Bar 1), then copy Bar 2 -> Bar 1
    (host.querySelector('[data-testid="loop-bar-tab-0"]') as HTMLButtonElement).click();
    fixture.detectChanges();
    (host.querySelector('[data-testid="loop-clear-bar-btn"]') as HTMLButtonElement).click();
    fixture.detectChanges();
    expect(
      service.snapshot().percussion_custom_pattern!.hits.filter((h) => h.step < spb).length,
    ).toBe(0);

    const selectOnBar1 = host.querySelector(
      '[data-testid="loop-studio-copy-bar-select"]',
    ) as HTMLSelectElement;
    selectOnBar1.value = 'bar:1';
    selectOnBar1.dispatchEvent(new Event('change'));
    fixture.detectChanges();

    const bar1Restored = service
      .snapshot()
      .percussion_custom_pattern!.hits.filter((h) => h.step < spb)
      .map((h) => ({ ...h, step: h.step }));
    expect(bar1Restored).toEqual(bar1Normalized);

    // Expand to 4B, clear Bar 1, switch to All 4B, copy Bar 2 -> All Bars
    (host.querySelector('[data-testid="loop-cycle-bars-4"]') as HTMLButtonElement).click();
    fixture.detectChanges();
    (host.querySelector('[data-testid="loop-bar-tab-0"]') as HTMLButtonElement).click();
    fixture.detectChanges();
    (host.querySelector('[data-testid="loop-clear-bar-btn"]') as HTMLButtonElement).click();
    fixture.detectChanges();
    (host.querySelector('[data-testid="loop-bar-tab-all"]') as HTMLButtonElement).click();
    fixture.detectChanges();

    const select4B = host.querySelector(
      '[data-testid="loop-studio-copy-bar-select"]',
    ) as HTMLSelectElement;
    select4B.value = 'all:1';
    select4B.dispatchEvent(new Event('change'));
    fixture.detectChanges();

    const allHits = service.snapshot().percussion_custom_pattern!.hits;
    for (let bar = 0; bar < 4; bar++) {
      const slice = allHits
        .filter((h) => h.step >= bar * spb && h.step < (bar + 1) * spb)
        .map((h) => ({ ...h, step: h.step - bar * spb }));
      expect(slice).toEqual(bar1Normalized);
    }
  });

  it('rescales hit steps proportionally onto beat columns when switching Loop Studio grid meter', async () => {
    const service = TestBed.inject(PsalmStageService);
    // Seed a 2-bar, 16-step pattern with kicks directly on beats 1..4 of bar 1 and beat 1 of bar 2
    // before entering Loop Studio so its draft initializes directly from this pattern.
    await service.sendCommand({
      type: 'SetCustomPercussionPattern',
      payload: {
        id: 'beat-align-test',
        name: 'Beat Align Test',
        steps_per_bar: 16,
        bars_in_cycle: 2,
        swing: 0.0,
        is_compound: false,
        hits: [
          { step: 0, instrument: 'Kick', variant: 'Standard', velocity: 0.9, min_intensity: 'Low' },
          { step: 4, instrument: 'Kick', variant: 'Standard', velocity: 0.9, min_intensity: 'Low' },
          { step: 8, instrument: 'Kick', variant: 'Standard', velocity: 0.9, min_intensity: 'Low' },
          { step: 12, instrument: 'Kick', variant: 'Standard', velocity: 0.9, min_intensity: 'Low' },
          { step: 16, instrument: 'Kick', variant: 'Standard', velocity: 0.9, min_intensity: 'Low' },
        ],
      },
    });

    const fixture = TestBed.createComponent(App);
    fixture.detectChanges();
    await fixture.whenStable();

    (
      fixture.nativeElement.querySelector('[data-testid="workspace-tab-loops"]') as HTMLButtonElement
    ).click();
    fixture.detectChanges();
    await fixture.whenStable();

    (
      fixture.nativeElement.querySelector('[data-testid="loop-sound-mix-toggle"]') as HTMLButtonElement
    ).click();
    fixture.detectChanges();

    const gridSelect = fixture.nativeElement.querySelector(
      '[data-testid="loop-studio-grid-select"]',
    ) as HTMLSelectElement;
    const opt12 = Array.from(gridSelect.options).find((o) =>
      o.textContent?.includes('12 Steps'),
    );
    expect(opt12).toBeTruthy();
    gridSelect.value = opt12!.value;
    gridSelect.dispatchEvent(new Event('change'));
    fixture.detectChanges();
    await fixture.whenStable();

    const rescaled = service.snapshot().percussion_custom_pattern;
    expect(rescaled?.steps_per_bar).toBe(12);
    expect(rescaled?.is_compound).toBe(true);
    const kickSteps = rescaled?.hits
      .filter((h) => h.instrument === 'Kick')
      .map((h) => h.step)
      .sort((a, b) => a - b);
    expect(kickSteps).toEqual([0, 3, 6, 9, 12]);
  });

  it('exposes latest saved custom loops in Live Stage & Setlist Studio multi-select style batch controls', async () => {
    const service = TestBed.inject(PsalmStageService);
    await service.sendCommand({
      type: 'LoadSetlist',
      payload: {
        id: 'batch-custom-style-set',
        name: 'Batch Custom Style Set',
        items: [
          {
            song_id: 's1',
            song_dir: '/tmp/s1',
            title: 'Song One',
            original_key: 'G',
            base_bpm: 112,
            key_shift_semitones: 0,
            bpm_override: null,
            transition_mode: 'Manual',
            crossfade_sec: 1.5,
            ambient_pad_enabled: false,
            pad_key_override: null,
            click_mode: null,
            section_id: null,
          },
          {
            song_id: 's2',
            song_dir: '/tmp/s2',
            title: 'Song Two',
            original_key: 'A',
            base_bpm: 116,
            key_shift_semitones: 0,
            bpm_override: null,
            transition_mode: 'Manual',
            crossfade_sec: 1.5,
            ambient_pad_enabled: false,
            pad_key_override: null,
            click_mode: null,
            section_id: null,
          },
          {
            song_id: 's3',
            song_dir: '/tmp/s3',
            title: 'Song Three',
            original_key: 'C',
            base_bpm: 120,
            key_shift_semitones: 0,
            bpm_override: null,
            transition_mode: 'Manual',
            crossfade_sec: 1.5,
            ambient_pad_enabled: false,
            pad_key_override: null,
            click_mode: null,
            section_id: null,
          },
        ],
      },
    });

    await service.savePercussionLoop({
      id: 'alujo-latest',
      name: 'Alujo Latest',
      steps_per_bar: 16,
      bars_in_cycle: 2,
      swing: 0.04,
      is_compound: false,
      hits: [{ step: 0, instrument: 'Kick', variant: 'Standard', velocity: 0.9, min_intensity: 'Low' }],
    });

    const fixture = TestBed.createComponent(App);
    const app = fixture.componentInstance as unknown as {
      onToggleSlotSelection: (slot: number, event?: MouseEvent) => void;
      onBatchPercussionStyleChange: (val: string) => void;
    };
    fixture.detectChanges();
    await fixture.whenStable();

    // Check slots 0 and 1 on Live Stage so the batch edit toolbar renders
    app.onToggleSlotSelection(0);
    app.onToggleSlotSelection(1);
    fixture.detectChanges();
    await fixture.whenStable();

    const liveBatchStyleSelect = fixture.nativeElement.querySelector(
      '[data-testid="live-batch-perc-style"]',
    ) as HTMLSelectElement;
    expect(liveBatchStyleSelect).toBeTruthy();
    const customOpt = Array.from(liveBatchStyleSelect.options).find((o) =>
      o.textContent?.includes('Alujo Latest'),
    );
    expect(customOpt).toBeTruthy();

    // Apply latest custom loop across checked slots [0, 1]
    app.onBatchPercussionStyleChange('custom:alujo-latest');
    await Promise.resolve();
    fixture.detectChanges();

    expect(service.snapshot().setlist_items[0].percussion_lock?.custom_pattern?.id).toBe('alujo-latest');
    expect(service.snapshot().setlist_items[1].percussion_lock?.custom_pattern?.id).toBe('alujo-latest');
    expect(service.snapshot().setlist_items[2].percussion_lock).toBeNull();

    // Switch checked slots back to built-in style clears custom_pattern cleanly
    app.onBatchPercussionStyleChange('Woro');
    await Promise.resolve();
    expect(service.snapshot().setlist_items[0].percussion_lock?.style).toBe('Woro');
    expect(service.snapshot().setlist_items[0].percussion_lock?.custom_pattern).toBeNull();
    expect(service.snapshot().setlist_items[1].percussion_lock?.style).toBe('Woro');
    expect(service.snapshot().setlist_items[1].percussion_lock?.custom_pattern).toBeNull();

    // Verify Setlist Studio multi-select style selector also lists and applies 'Alujo Latest'
    const studioTab = Array.from(
      fixture.nativeElement.querySelectorAll('nav button'),
    ).find((b) => (b as HTMLElement).textContent?.includes('Setlist Studio')) as HTMLButtonElement;
    studioTab.click();
    fixture.detectChanges();
    await fixture.whenStable();

    const checkboxes = fixture.nativeElement.querySelectorAll(
      '[aria-label="Select slot for batch edit"]',
    ) as NodeListOf<HTMLInputElement>;
    checkboxes[0].click();
    checkboxes[2].click();
    fixture.detectChanges();
    await fixture.whenStable();

    const studioBatchStyleSelect = fixture.nativeElement.querySelector(
      '[data-testid="studio-batch-perc-style"]',
    ) as HTMLSelectElement;
    expect(studioBatchStyleSelect).toBeTruthy();
    const studioCustomOpt = Array.from(studioBatchStyleSelect.options).find((o) =>
      o.textContent?.includes('Alujo Latest'),
    );
    expect(studioCustomOpt).toBeTruthy();

    studioBatchStyleSelect.value = studioCustomOpt!.value;
    studioBatchStyleSelect.dispatchEvent(new Event('change'));
    fixture.detectChanges();
    await fixture.whenStable();

    expect(service.snapshot().setlist_items[0].percussion_lock?.custom_pattern?.id).toBe('alujo-latest');
    expect(service.snapshot().setlist_items[2].percussion_lock?.custom_pattern?.id).toBe('alujo-latest');
  });

  it('turns off the ambient drone pad when stopping playback', async () => {
    const service = TestBed.inject(PsalmStageService);
    await service.sendCommand({ type: 'SetPadEnabled', payload: true });
    await service.sendCommand({ type: 'Play' });
    expect(service.snapshot().is_playing).toBe(true);
    expect(service.snapshot().pad_enabled).toBe(true);

    await service.sendCommand({ type: 'PlayStop' });
    expect(service.snapshot().is_playing).toBe(false);
    expect(service.snapshot().pad_enabled).toBe(false);

    await service.sendCommand({ type: 'SetPadEnabled', payload: true });
    await service.sendCommand({ type: 'Stop' });
    expect(service.snapshot().is_playing).toBe(false);
    expect(service.snapshot().pad_enabled).toBe(false);
  });

  it('serializes and restores Stem & IEM Mixer settings with the setlist', async () => {
    const service = TestBed.inject(PsalmStageService);
    await service.sendCommand({
      type: 'LoadSetlist',
      payload: {
        id: 'mix-test',
        name: 'Mixer Set',
        items: [
          {
            song_id: 's1',
            song_dir: '/songs/s1',
            title: 'Song One',
            original_key: 'G',
            base_bpm: 74,
            base_click_mode: 'AlwaysOn',
            key_shift_semitones: 0,
            transition_mode: 'AutoPause',
            crossfade_sec: 2.0,
            ambient_pad_enabled: true,
          },
        ],
      },
    });

    await service.sendCommand({ type: 'SetMasterGain', payload: 0.72 });
    await service.sendCommand({ type: 'SetBackingGain', payload: 0.64 });
    await service.sendCommand({ type: 'SetClickGain', payload: 0.61 });
    await service.sendCommand({ type: 'SetClickMuted', payload: true });
    await service.sendCommand({ type: 'SetStemGain', payload: { name: 'drums', gain: 0.45 } });
    await service.sendCommand({ type: 'SetStemMuted', payload: { name: 'drums', muted: true } });
    await service.sendCommand({ type: 'SetStemGain', payload: { name: 'music', gain: 1.12 } });

    const savedManifest = serializeSetlistManifest(service.snapshot());
    expect(savedManifest.mixer).toEqual({
      master_gain: 0.72,
      backing_gain: 0.64,
      click_gain: 0.61,
      click_muted: true,
    });
    const savedDrums = savedManifest.items[0].stem_mix?.find((s) => s.name === 'drums');
    expect(savedDrums).toEqual({ name: 'drums', gain: 0.45, muted: true });
    const savedMusic = savedManifest.items[0].stem_mix?.find((s) => s.name === 'music');
    expect(savedMusic).toEqual({ name: 'music', gain: 1.12, muted: false });

    // Mutate mixer away then reload the saved setlist
    await service.sendCommand({ type: 'SetMasterGain', payload: 1.0 });
    await service.sendCommand({ type: 'SetBackingGain', payload: 1.0 });
    await service.sendCommand({ type: 'SetClickGain', payload: 0.85 });
    await service.sendCommand({ type: 'SetClickMuted', payload: false });
    await service.sendCommand({ type: 'SetStemGain', payload: { name: 'drums', gain: 1.0 } });
    await service.sendCommand({ type: 'SetStemMuted', payload: { name: 'drums', muted: false } });
    await service.sendCommand({ type: 'SetStemGain', payload: { name: 'music', gain: 0.9 } });

    await service.sendCommand({ type: 'LoadSetlist', payload: savedManifest });
    const restored = service.snapshot();
    expect(restored.master_gain).toBeCloseTo(0.72, 2);
    expect(restored.backing_gain).toBeCloseTo(0.64, 2);
    expect(restored.click_gain).toBeCloseTo(0.61, 2);
    expect(restored.click_muted).toBe(true);
    const restoredDrums = restored.stems.find((s) => s.name === 'drums');
    expect(restoredDrums?.gain).toBeCloseTo(0.45, 2);
    expect(restoredDrums?.muted).toBe(true);
    const restoredMusic = restored.stems.find((s) => s.name === 'music');
    expect(restoredMusic?.gain).toBeCloseTo(1.12, 2);
  });

  it('should toggle continue-until-stopped transport & per-slot mode and engage screen keep-awake in live lock mode', async () => {
    const fixture = TestBed.createComponent(App);
    const service = TestBed.inject(PsalmStageService);
    const app = fixture.componentInstance as unknown as {
      onLiveLockChange: (locked: boolean) => void;
      onToggleContinueTrack: () => void;
      cycleTransitionMode: (slot: number, current: string) => void;
    };
    fixture.detectChanges();

    expect(service.snapshot().continue_until_stopped).toBe(false);
    app.onToggleContinueTrack();
    fixture.detectChanges();
    expect(service.snapshot().continue_until_stopped).toBe(true);
    const continueBtn = fixture.nativeElement.querySelector(
      '[data-testid="live-continue-track-toggle"]',
    ) as HTMLButtonElement | null;
    expect(continueBtn?.textContent).toContain('CONTINUING UNTIL STOP');

    await service.sendCommand({
      type: 'LoadSetlist',
      payload: {
        id: 'continue-slot-setlist',
        name: 'Continue Slot Test',
        sections: [],
        items: [
          {
            song_id: 'song-1',
            song_dir: '/songs/song-1',
            title: 'Song 1',
            original_key: 'G',
            base_bpm: 120,
            key_shift_semitones: 0,
            transition_mode: 'AutoAdvance',
            crossfade_sec: 2.0,
            ambient_pad_enabled: true,
          },
        ],
      },
    });
    app.cycleTransitionMode(0, 'AutoAdvance');
    fixture.detectChanges();
    expect(service.snapshot().setlist_items[0].transition_mode).toBe('ContinueUntilStopped');
    const slotBtn = fixture.nativeElement.querySelector(
      '[data-testid="slot-transition-mode-btn"]',
    ) as HTMLButtonElement | null;
    expect(slotBtn?.textContent).toContain('Continue');

    const releaseSpy = vi.fn().mockResolvedValue(undefined);
    const requestSpy = vi.fn().mockResolvedValue({ release: releaseSpy });
    const origWakeLock = (navigator as unknown as { wakeLock?: unknown }).wakeLock;
    Object.defineProperty(navigator, 'wakeLock', {
      configurable: true,
      value: { request: requestSpy },
    });

    try {
      app.onLiveLockChange(true);
      await Promise.resolve();
      fixture.detectChanges();
      expect(requestSpy).toHaveBeenCalledWith('screen');
      expect(service.screenWakeLockActive()).toBe(true);
      expect(
        fixture.nativeElement.querySelector('[data-testid="live-wake-lock-badge"]')?.textContent,
      ).toContain('Screen Awake');

      app.onLiveLockChange(false);
      await Promise.resolve();
      fixture.detectChanges();
      expect(releaseSpy).toHaveBeenCalled();
      expect(service.screenWakeLockActive()).toBe(false);
      expect(
        fixture.nativeElement.querySelector('[data-testid="live-wake-lock-badge"]'),
      ).toBeNull();
    } finally {
      Object.defineProperty(navigator, 'wakeLock', {
        configurable: true,
        value: origWakeLock,
      });
    }
  });

  it('discovers newly connected audio output devices like Focusrite and switches immediately', async () => {
    const fixture = TestBed.createComponent(App);
    const service = TestBed.inject(PsalmStageService);
    fixture.detectChanges();

    const builtin = {
      name: 'MacBook Pro Speakers',
      max_channels: 2,
      default_sample_rate: 48000,
      is_default: true,
    };
    service.applyAudioDevices([builtin], false);
    fixture.detectChanges();
    expect(service.newlyDetectedOutput()).toBeNull();

    const focusrite = {
      name: 'Focusrite Scarlett 4i4 USB',
      max_channels: 4,
      default_sample_rate: 48000,
      is_default: false,
    };
    service.applyAudioDevices([builtin, focusrite], false);
    fixture.detectChanges();

    expect(service.newlyDetectedOutput()?.name).toBe('Focusrite Scarlett 4i4 USB');
    const banner = fixture.nativeElement.querySelector(
      '[data-testid="audio-hotplug-banner"]',
    ) as HTMLElement | null;
    expect(banner?.textContent).toContain('Focusrite Scarlett 4i4 USB');

    const useBtn = fixture.nativeElement.querySelector(
      '[data-testid="use-detected-output-btn"]',
    ) as HTMLButtonElement | null;
    useBtn?.click();
    await Promise.resolve();
    fixture.detectChanges();

    expect(service.snapshot().device_name).toBe('Focusrite Scarlett 4i4 USB');
    expect(service.snapshot().device_channels).toBe(4);
    expect(service.newlyDetectedOutput()).toBeNull();
  });

  it('supports unassigning MIDI keys/controls from any control via inline badges and listening banner', async () => {
    const fixture = TestBed.createComponent(App);
    const service = TestBed.inject(PsalmStageService);

    service.midiBindings.set([
      {
        id: 'b-play',
        device_name: 'Arturia',
        channel: 1,
        kind: 'Note',
        number: 60,
        behavior: 'Momentary',
        target: { type: 'PlayStop' },
        invert: false,
      },
      {
        id: 'b-tempo-dial',
        device_name: 'Arturia',
        channel: 1,
        kind: 'ControlChange',
        number: 14,
        behavior: 'Continuous',
        target: { type: 'TempoDial' },
        invert: false,
      },
      {
        id: 'b-master',
        device_name: 'Arturia',
        channel: 1,
        kind: 'ControlChange',
        number: 7,
        behavior: 'Continuous',
        target: { type: 'MasterGain' },
        invert: false,
      },
    ]);

    await service.toggleMidiAssignMode(true);
    fixture.detectChanges();

    // Unassign PlayStop via inline badge × button
    const unassignPlayBtn = fixture.nativeElement.querySelector(
      '[data-testid="midi-unassign-playstop"]',
    ) as HTMLButtonElement | null;
    expect(unassignPlayBtn).toBeTruthy();
    unassignPlayBtn?.click();
    await Promise.resolve();
    fixture.detectChanges();
    expect(service.bindingLabelFor({ type: 'PlayStop' })).toBeNull();

    // Click TempoDial in MIDI Assign mode -> listening banner offers Unassign button
    const dial = fixture.nativeElement.querySelector(
      '[data-testid="header-bpm-dial"]',
    ) as HTMLElement;
    dial.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    fixture.detectChanges();
    expect(service.listeningTarget()?.target).toEqual({ type: 'TempoDial' });
    expect(service.listeningTarget()?.behavior).toBe('Continuous');

    const bannerUnassignBtn = fixture.nativeElement.querySelector(
      '[data-testid="midi-unassign-listening-btn"]',
    ) as HTMLButtonElement | null;
    expect(bannerUnassignBtn).toBeTruthy();
    bannerUnassignBtn?.click();
    await Promise.resolve();
    fixture.detectChanges();
    expect(service.bindingLabelFor({ type: 'TempoDial' })).toBeNull();
    expect(service.listeningTarget()).toBeNull();

    // Unassign MasterGain via inline fader × button
    const unassignMasterBtn = fixture.nativeElement.querySelector(
      '[data-testid="midi-unassign-mastergain"]',
    ) as HTMLButtonElement | null;
    expect(unassignMasterBtn).toBeTruthy();
    unassignMasterBtn?.click();
    await Promise.resolve();
    fixture.detectChanges();
    expect(service.midiBindings().length).toBe(0);
  });

  it('provides BPM rotary dial with -/+ tap buttons, keyboard/drag steps of 1, and smooth typing of 76', async () => {
    const fixture = TestBed.createComponent(App);
    const service = TestBed.inject(PsalmStageService);
    await service.sendCommand({ type: 'SetBpm', payload: 120 });
    fixture.detectChanges();

    const decBtn = fixture.nativeElement.querySelector(
      '[data-testid="header-bpm-dec"]',
    ) as HTMLButtonElement;
    const incBtn = fixture.nativeElement.querySelector(
      '[data-testid="header-bpm-inc"]',
    ) as HTMLButtonElement;
    const dial = fixture.nativeElement.querySelector(
      '[data-testid="header-bpm-dial"]',
    ) as HTMLElement;
    const bpmInput = fixture.nativeElement.querySelector(
      '[data-testid="header-bpm-input"]',
    ) as HTMLInputElement;

    expect(decBtn).toBeTruthy();
    expect(incBtn).toBeTruthy();
    expect(dial).toBeTruthy();
    expect(bpmInput.type).toBe('text');

    // - / + buttons step by 1 BPM
    incBtn.click();
    await Promise.resolve();
    fixture.detectChanges();
    expect(service.snapshot().current_bpm).toBe(121);

    decBtn.click();
    await Promise.resolve();
    fixture.detectChanges();
    expect(service.snapshot().current_bpm).toBe(120);

    // Keyboard ArrowUp / ArrowDown on dial step by 1 BPM
    dial.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }));
    await Promise.resolve();
    expect(service.snapshot().current_bpm).toBe(121);

    dial.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    await Promise.resolve();
    expect(service.snapshot().current_bpm).toBe(120);

    // Simulate focusing header BPM textbox, clearing it, typing '7' then '6', and pressing Enter
    bpmInput.dispatchEvent(new FocusEvent('focus'));
    fixture.detectChanges();

    bpmInput.value = '';
    bpmInput.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    expect(bpmInput.value).toBe('');

    bpmInput.value = '7';
    bpmInput.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    expect(bpmInput.value).toBe('7');
    expect(service.snapshot().current_bpm).toBe(120);

    bpmInput.value = '76';
    bpmInput.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    expect(bpmInput.value).toBe('76');

    bpmInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await Promise.resolve();
    fixture.detectChanges();
    expect(service.snapshot().current_bpm).toBe(76);
    expect(bpmInput.value).toBe('76');

    // Also verify typing '76' in unified header BPM textbox while in Loop Studio does not clamp '7' to 40
    (
      fixture.nativeElement.querySelector('[data-testid="workspace-tab-loops"]') as HTMLButtonElement
    ).click();
    fixture.detectChanges();
    await fixture.whenStable();

    const loopBpmInput = fixture.nativeElement.querySelector(
      '[data-testid="header-bpm-input"]',
    ) as HTMLInputElement;
    expect(loopBpmInput).toBeTruthy();
    loopBpmInput.dispatchEvent(new FocusEvent('focus'));
    loopBpmInput.value = '7';
    loopBpmInput.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    expect(loopBpmInput.value).toBe('7');

    loopBpmInput.value = '76';
    loopBpmInput.dispatchEvent(new Event('input'));
    loopBpmInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await Promise.resolve();
    fixture.detectChanges();
    expect(Number(loopBpmInput.value)).toBe(76);
  });

  it('should save current setlist and start a fresh named setlist via Live Stage drawer and service', async () => {
    const fixture = TestBed.createComponent(App);
    const service = TestBed.inject(PsalmStageService);
    await fixture.whenStable();
    fixture.detectChanges();

    await service.sendCommand({ type: 'SetSetlistName', payload: 'Morning Worship' });
    await service.sendCommand({
      type: 'LoadSetlist',
      payload: {
        id: 'morning-worship',
        name: 'Morning Worship',
        sections: [{ id: 'sec-praise', name: 'Praise', kind: 'Praise', color: 'amber', collapsed: false }],
        items: [
          {
            song_id: 'song-1',
            title: 'Song One',
            original_key: 'G',
            base_bpm: 120,
            key_shift_semitones: 0,
            transition_mode: 'Manual',
            crossfade_sec: 0,
            ambient_pad_enabled: false,
            section_id: 'sec-praise',
          },
        ],
      },
    });
    service.activeSetlistPath.set('/tmp/morning-worship.json');
    fixture.detectChanges();

    expect(service.snapshot().setlist_items.length).toBe(1);

    const newBtn = fixture.nativeElement.querySelector(
      '[data-testid="live-new-setlist-btn"]',
    ) as HTMLButtonElement;
    expect(newBtn).toBeTruthy();
    newBtn.click();
    fixture.detectChanges();

    const drawer = fixture.nativeElement.querySelector(
      '[data-testid="live-new-setlist-drawer"]',
    ) as HTMLElement;
    expect(drawer).toBeTruthy();

    // Service createNewSetlist with saveCurrent: true saves first into managedSetlists, clears items & sections, and resets activeSetlistPath
    const okSaved = await service.createNewSetlist({
      name: 'Evening Prayer Night',
      saveCurrent: true,
    });
    expect(okSaved).toBe(true);
    expect(
      service.managedSetlists().some((s) => s.path === '/tmp/morning-worship.json' && s.name === 'Morning Worship'),
    ).toBe(true);
    expect(service.snapshot().setlist_name).toBe('Evening Prayer Night');
    expect(service.snapshot().setlist_items.length).toBe(0);
    expect(service.snapshot().setlist_sections.length).toBe(0);
    expect(service.activeSetlistPath()).toBeNull();

    // Service createNewSetlist with saveCurrent: false skips saving and starts fresh
    await service.sendCommand({
      type: 'AddSetlistSong',
      payload: { dir: '/tmp/another-song', insert_at: null },
    });
    expect(service.snapshot().setlist_items.length).toBe(1);

    const prevManagedCount = service.managedSetlists().length;
    const okSkip = await service.createNewSetlist({
      name: 'Youth Rally',
      saveCurrent: false,
    });
    expect(okSkip).toBe(true);
    expect(service.managedSetlists().length).toBe(prevManagedCount);
    expect(service.snapshot().setlist_name).toBe('Youth Rally');
    expect(service.snapshot().setlist_items.length).toBe(0);
  });

  it('should control Backing Track volume and Click Track volume independently on Live Stage', async () => {
    const fixture = TestBed.createComponent(App);
    const service = TestBed.inject(PsalmStageService);
    await fixture.whenStable();
    fixture.detectChanges();

    const quickCard = fixture.nativeElement.querySelector(
      '[data-testid="click-backing-balance-card"]',
    ) as HTMLElement;
    expect(quickCard).toBeTruthy();

    await service.sendCommand({ type: 'SetBackingGain', payload: 0.42 });
    await service.sendCommand({ type: 'SetClickGain', payload: 1.05 });
    fixture.detectChanges();

    const quickBackingPct = fixture.nativeElement.querySelector(
      '[data-testid="quick-backing-pct"]',
    ) as HTMLElement;
    const quickClickPct = fixture.nativeElement.querySelector(
      '[data-testid="quick-click-pct"]',
    ) as HTMLElement;
    const mixerBackingPct = fixture.nativeElement.querySelector(
      '[data-testid="mixer-backing-pct"]',
    ) as HTMLElement;
    const mixerClickPct = fixture.nativeElement.querySelector(
      '[data-testid="mixer-click-pct"]',
    ) as HTMLElement;

    expect(quickBackingPct.textContent?.trim()).toBe('42%');
    expect(mixerBackingPct.textContent?.trim()).toBe('42%');
    expect(quickClickPct.textContent?.trim()).toBe('105%');
    expect(mixerClickPct.textContent?.trim()).toBe('105%');

    // Quick click mute button toggles click without affecting backing_gain
    const quickMuteBtn = fixture.nativeElement.querySelector(
      '[data-testid="quick-click-mute-btn"]',
    ) as HTMLButtonElement;
    quickMuteBtn.click();
    await Promise.resolve();
    fixture.detectChanges();

    expect(service.snapshot().click_muted).toBe(true);
    expect(service.snapshot().backing_gain).toBeCloseTo(0.42, 2);
  });

  it('should generate IEM section cues in Import Workbench for Intro, Verse 1, Chorus, Outro', async () => {
    const wbFixture = TestBed.createComponent(ImportWorkbenchComponent);
    const wb = wbFixture.componentInstance;
    const service = TestBed.inject(PsalmStageService);

    wb.loadedDir.set('/tmp/cue-demo-song');
    wb.manifest.set({
      id: 'cue-demo',
      title: 'Cue Demo',
      artist: 'Worship Team',
      bpm: 120,
      time_signature: [4, 4],
      first_downbeat_sec: 0,
      original_key: 'G',
      click_mode: 'AlwaysOn',
      sections: [
        { id: 'intro', name: 'Intro', start_bar: 1, end_bar: 5, start_sec: 0, end_sec: 8 },
        { id: 'verse-1', name: 'Verse 1', start_bar: 5, end_bar: 9, start_sec: 8, end_sec: 16 },
        { id: 'outro', name: 'Outro', start_bar: 9, end_bar: 13, start_sec: 16, end_sec: 24 },
      ],
      stems: {
        music: {
          file: 'music.wav',
          pitched: true,
          is_cues: false,
          default_gain: 1.0,
          muted: false,
        },
      },
    });
    wbFixture.detectChanges();

    const statusBefore = wbFixture.nativeElement.querySelector(
      '[data-testid="workbench-iem-cues-status"]',
    ) as HTMLElement;
    expect(statusBefore.textContent?.trim()).toBe('Not Generated');

    const genBtn = wbFixture.nativeElement.querySelector(
      '[data-testid="workbench-generate-cues-btn"]',
    ) as HTMLButtonElement;
    expect(genBtn).toBeTruthy();

    wb.cueLeadInBeats.set(2); // 1.0s at 120 BPM
    await wb.generateIemSectionCues();
    wbFixture.detectChanges();

    expect(wb.hasGeneratedSectionCues()).toBe(true);
    expect(wb.autoRegenerateCuesOnSave()).toBe(true);
    expect(wb.generatedCuePlacements().length).toBe(3);
    expect(wb.generatedCuePlacements()[0].cue_start_sec).toBeCloseTo(0, 3);
    expect(wb.generatedCuePlacements()[1].phrase).toBe('Verse 1');
    expect(wb.generatedCuePlacements()[1].cue_start_sec).toBeCloseTo(7.0, 3);
    expect(wb.generatedCuePlacements()[2].cue_start_sec).toBeCloseTo(15.0, 3);

    const cuesStemSnap = service.snapshot().stems.find((s) => s.name === 'cues');
    expect(cuesStemSnap).toBeTruthy();
    expect(cuesStemSnap?.is_cues).toBe(true);
    expect(cuesStemSnap?.pitched).toBe(false);

    const statusAfter = wbFixture.nativeElement.querySelector(
      '[data-testid="workbench-iem-cues-status"]',
    ) as HTMLElement;
    expect(statusAfter.textContent?.trim()).toBe('IEM Cues Ready');
  });

  it('should render Drum Loop Sections on Live Stage with instant/next-bar switching, accent toggle, MIDI learn, keyboard shortcuts, and inline customization', async () => {
    const fixture = TestBed.createComponent(App);
    const service = TestBed.inject(PsalmStageService);
    await fixture.whenStable();
    fixture.detectChanges();

    // Create a Worship Drum Loop Session starting on Quiet
    await service.sendCommand({
      type: 'AddStandaloneSetlistSlot',
      payload: {
        title: 'Worship Loop — 6/8',
        slot_kind: 'PercussionGroove',
        key: 'G',
        bpm: 72,
        time_signature: [6, 8],
        section_id: null,
        insert_at: null,
        percussion_style: 'Worship68',
        starting_loop_section_id: 'quiet',
      },
    });
    await service.sendCommand({ type: 'SelectSetlistSlot', payload: 0 });
    fixture.detectChanges();

    // Primary top-left card morphs into Drum Loop Sections with 4 default pads
    const heading = fixture.nativeElement.querySelector(
      '[data-testid="drum-loop-sections-heading"]',
    ) as HTMLElement;
    expect(heading?.textContent?.trim()).toBe('Drum Loop Sections');

    const stylePill = fixture.nativeElement.querySelector(
      '[data-testid="drum-loop-active-style-pill"]',
    ) as HTMLElement;
    expect(stylePill?.textContent?.trim()).toBe('Worship 6/8');

    expect(service.snapshot().active_slot_kind).toBe('PercussionGroove');
    expect(service.snapshot().active_loop_section_id).toBe('quiet');
    expect(service.snapshot().loop_sections.map((s) => s.name)).toEqual([
      'Quiet',
      'Groove',
      'Build',
      'Full',
    ]);

    // Start playing and switch immediately (Instant mode) from Quiet -> Full
    await service.sendCommand({ type: 'Play' });
    fixture.detectChanges();

    const fullPad = fixture.nativeElement.querySelector(
      '[data-testid="loop-section-pad-full"]',
    ) as HTMLButtonElement;
    expect(fullPad).toBeTruthy();
    fullPad.click();
    await Promise.resolve();
    fixture.detectChanges();
    expect(service.snapshot().active_loop_section_id).toBe('full');
    expect(service.snapshot().armed_loop_section_id).toBeNull();
    expect(service.snapshot().percussion_intensity).toBe('High');

    // Keyboard shortcut '1' switches back immediately to Quiet
    window.dispatchEvent(new KeyboardEvent('keydown', { key: '1', bubbles: true }));
    await Promise.resolve();
    fixture.detectChanges();
    expect(service.snapshot().active_loop_section_id).toBe('quiet');
    expect(service.snapshot().percussion_intensity).toBe('Low');

    // Switch timing to NextBar -> tapping Build arms it instead of immediate jump
    const nextBarBtn = fixture.nativeElement.querySelector(
      '[data-testid="loop-switch-nextbar"]',
    ) as HTMLButtonElement;
    nextBarBtn.click();
    await Promise.resolve();
    fixture.detectChanges();
    expect(service.snapshot().loop_switch_timing).toBe('NextBar');

    const buildPad = fixture.nativeElement.querySelector(
      '[data-testid="loop-section-pad-build"]',
    ) as HTMLButtonElement;
    buildPad.click();
    await Promise.resolve();
    fixture.detectChanges();
    expect(service.snapshot().active_loop_section_id).toBe('quiet');
    expect(service.snapshot().armed_loop_section_id).toBe('build');

    // Switching back to Instant commits armed Build immediately
    const instantBtn = fixture.nativeElement.querySelector(
      '[data-testid="loop-switch-instant"]',
    ) as HTMLButtonElement;
    instantBtn.click();
    await Promise.resolve();
    fixture.detectChanges();
    expect(service.snapshot().active_loop_section_id).toBe('build');
    expect(service.snapshot().armed_loop_section_id).toBeNull();

    // Toggle Beat-1 transition accent off & back on
    const accentBtn = fixture.nativeElement.querySelector(
      '[data-testid="loop-transition-accent-toggle"]',
    ) as HTMLButtonElement;
    expect(service.snapshot().loop_transition_accent).toBe(true);
    accentBtn.click();
    await Promise.resolve();
    fixture.detectChanges();
    expect(service.snapshot().loop_transition_accent).toBe(false);

    // MIDI Assign Mode maps LoopSectionBySlot(3) when clicking #4 Full pad
    service.midiAssignMode.set(true);
    fixture.detectChanges();
    fullPad.click();
    fixture.detectChanges();
    expect(service.listeningTarget()?.target).toEqual({ type: 'LoopSectionBySlot', value: 3 });
    service.cancelListening();
    service.midiAssignMode.set(false);
    fixture.detectChanges();

    // Customize inline drawer can add a 5th Breakdown section and save
    const customizeBtn = fixture.nativeElement.querySelector(
      '[data-testid="loop-sections-customize-btn"]',
    ) as HTMLButtonElement;
    customizeBtn.click();
    fixture.detectChanges();

    const addSecBtn = fixture.nativeElement.querySelector(
      '[data-testid="loop-sections-add-btn"]',
    ) as HTMLButtonElement;
    addSecBtn.click();
    fixture.detectChanges();

    const saveSecBtn = fixture.nativeElement.querySelector(
      '[data-testid="loop-sections-save-btn"]',
    ) as HTMLButtonElement;
    saveSecBtn.click();
    await Promise.resolve();
    fixture.detectChanges();

    expect(service.snapshot().loop_sections.length).toBe(5);
    expect(service.snapshot().loop_sections[4].name).toContain('Breakdown');
  });

  it('should build multi-section Drum Loop Sessions in Loop Studio with extensible 20-instrument palette (Gangan, Djembe, Sekere, SteelDrum), custom WAVs, and session presets', async () => {
    const fixture = TestBed.createComponent(App);
    const service = TestBed.inject(PsalmStageService);
    await fixture.whenStable();
    fixture.detectChanges();

    // Switch to Loop Studio tab
    (
      fixture.nativeElement.querySelector('[data-testid="workspace-tab-loops"]') as HTMLButtonElement
    ).click();
    fixture.detectChanges();
    await fixture.whenStable();

    // Verify 4 default section tabs (Quiet / Groove / Build / Full) are rendered
    const quietTab = fixture.nativeElement.querySelector(
      '[data-testid="loop-studio-section-tab-quiet"]',
    ) as HTMLButtonElement;
    const fullTab = fixture.nativeElement.querySelector(
      '[data-testid="loop-studio-section-tab-full"]',
    ) as HTMLButtonElement;
    expect(quietTab).toBeTruthy();
    expect(fullTab).toBeTruthy();

    // Open the extensible 20-instrument Palette Drawer and add Gangan, Djembe, Sekere, SteelDrum
    const paletteBtn = fixture.nativeElement.querySelector(
      '[data-testid="loop-open-palette-btn"]',
    ) as HTMLButtonElement;
    paletteBtn.click();
    fixture.detectChanges();

    expect(
      fixture.nativeElement.querySelector('[data-testid="loop-instrument-palette-drawer"]'),
    ).toBeTruthy();

    for (const inst of ['Gangan', 'Djembe', 'Sekere', 'SteelDrum'] as const) {
      const addBtn = fixture.nativeElement.querySelector(
        `[data-testid="palette-add-${inst}"]`,
      ) as HTMLButtonElement | null;
      if (addBtn) {
        addBtn.click();
        fixture.detectChanges();
      }
      expect(
        fixture.nativeElement.querySelector(`[data-testid="loop-rack-row-${inst}"]`),
      ).toBeTruthy();
    }

    // Close palette and paint Gangan + SteelDrum hits specifically into the Full section
    paletteBtn.click();
    fixture.detectChanges();

    fullTab.click();
    fixture.detectChanges();

    const ganganStep0 = fixture.nativeElement.querySelector(
      '[data-testid="loop-pad-Gangan-0"]',
    ) as HTMLButtonElement;
    const steelStep4 = fixture.nativeElement.querySelector(
      '[data-testid="loop-pad-SteelDrum-4"]',
    ) as HTMLButtonElement;
    expect(ganganStep0).toBeTruthy();
    expect(steelStep4).toBeTruthy();
    ganganStep0.click();
    steelStep4.click();
    await Promise.resolve();
    fixture.detectChanges();

    // Expand Gangan row settings to load a custom WAV & verify sample_path stored
    (
      fixture.nativeElement.querySelector('[data-testid="loop-rack-more-Gangan"]') as HTMLButtonElement
    ).click();
    fixture.detectChanges();
    const ganganWavBtn = fixture.nativeElement.querySelector(
      '[data-testid="loop-inst-wav-Gangan"]',
    ) as HTMLButtonElement;
    expect(ganganWavBtn).toBeTruthy();
    ganganWavBtn.click();
    await Promise.resolve();
    await Promise.resolve();
    fixture.detectChanges();
    const ganganCh = service.snapshot().percussion_channels.find((c) => c.instrument === 'Gangan');
    expect(ganganCh?.sample_path).toContain('.wav');

    // Expand SteelDrum row settings and toggle key-follow badge
    (
      fixture.nativeElement.querySelector('[data-testid="loop-rack-more-SteelDrum"]') as HTMLButtonElement
    ).click();
    fixture.detectChanges();
    const steelKeyBtn = fixture.nativeElement.querySelector(
      '[data-testid="loop-key-follow-SteelDrum"]',
    ) as HTMLButtonElement;
    expect(steelKeyBtn).toBeTruthy();
    const initialFollow = service
      .snapshot()
      .percussion_channels.find((c) => c.instrument === 'SteelDrum')?.follow_song_key;
    expect(initialFollow).toBe(true);
    steelKeyBtn.click();
    await Promise.resolve();
    fixture.detectChanges();
    expect(
      service.snapshot().percussion_channels.find((c) => c.instrument === 'SteelDrum')
        ?.follow_song_key,
    ).toBe(false);

    // Expand Sound & Mix drawer and import a sample pack folder
    (
      fixture.nativeElement.querySelector('[data-testid="loop-sound-mix-toggle"]') as HTMLButtonElement
    ).click();
    fixture.detectChanges();
    const importPackBtn = fixture.nativeElement.querySelector(
      '[data-testid="loop-import-sample-pack-btn"]',
    ) as HTMLButtonElement;
    importPackBtn.click();
    await Promise.resolve();
    await Promise.resolve();
    fixture.detectChanges();
    expect(service.percussionKits().length).toBeGreaterThanOrEqual(1);

    // Save the loop via the unified Save Changes button
    const titleInput = fixture.nativeElement.querySelector(
      '[data-testid="loop-studio-title-input"]',
    ) as HTMLInputElement;
    titleInput.value = 'Sunday Alujo Praise';
    titleInput.dispatchEvent(new Event('input'));
    fixture.detectChanges();

    const saveSessBtn = fixture.nativeElement.querySelector(
      '[data-testid="loop-studio-save-btn"]',
    ) as HTMLButtonElement;
    saveSessBtn.click();
    await Promise.resolve();
    await Promise.resolve();
    fixture.detectChanges();

    expect(service.drumLoopSessions().some((s) => s.name === 'Sunday Alujo Praise')).toBe(true);

    // Open Attach to Setlist panel -> + New Loop Song and add to Sunday Setlist
    (
      fixture.nativeElement.querySelector('[data-testid="loop-attach-menu-btn"]') as HTMLButtonElement
    ).click();
    fixture.detectChanges();
    (
      fixture.nativeElement.querySelector('[data-testid="loop-attach-tab-new-slot"]') as HTMLButtonElement
    ).click();
    fixture.detectChanges();
    const addToSetlistBtn = fixture.nativeElement.querySelector(
      '[data-testid="loop-add-session-to-setlist-btn"]',
    ) as HTMLButtonElement;
    addToSetlistBtn.click();
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(service.snapshot().active_slot_kind).toBe('PercussionGroove');
    expect(service.snapshot().setlist_items.some((it) => it.title === 'Sunday Alujo Praise')).toBe(
      true,
    );
  });

  it('adds backing-track-free Loop Songs in Setlist Studio with validation, Loop Library selection, and Tonic Pad control', async () => {
    const fixture = TestBed.createComponent(SetlistStudioComponent);
    const studio = fixture.componentInstance;
    const service = TestBed.inject(PsalmStageService);

    const quietPattern: CustomPercussionPattern = {
      id: 'sunday-alujo-quiet',
      name: 'Sunday Alujo Quiet',
      steps_per_bar: 16,
      bars_in_cycle: 1,
      swing: 0.04,
      is_compound: false,
      hits: [
        { step: 0, instrument: 'Kick', velocity: 0.9, variant: 'Standard', min_intensity: 'Low' },
      ],
    };
    const savedSession: DrumLoopSessionPreset = {
      id: 'sunday-alujo',
      name: 'Sunday Alujo',
      style: 'AlujoPraise',
      bpm: 126,
      time_signature: [4, 4],
      active_instruments: ['Kick', 'Gangan'],
      kit_dir: null,
      kit_name: null,
      room_mix: 0.25,
      loop_switch_timing: 'Instant',
      loop_transition_accent: true,
      channels: defaultPercussionChannels(),
      sections: defaultLoopSections().map((sec, idx) =>
        idx === 0 ? { ...sec, custom_pattern: quietPattern } : sec,
      ),
    };
    await service.saveDrumLoopSession(savedSession);

    const savedCustom: CustomPercussionPattern = {
      id: 'pocket-eight',
      name: 'Pocket Eight',
      steps_per_bar: 16,
      bars_in_cycle: 2,
      swing: 0.02,
      is_compound: false,
      hits: [
        { step: 0, instrument: 'Kick', velocity: 0.92, variant: 'Accent', min_intensity: 'Low' },
      ],
    };
    await service.savePercussionLoop(savedCustom);
    fixture.detectChanges();

    const host = fixture.nativeElement as HTMLElement;
    const addBtn = host.querySelector('[data-testid="studio-add-loop-song-btn"]') as HTMLButtonElement;
    addBtn.click();
    fixture.detectChanges();

    const titleInput = host.querySelector(
      '[data-testid="studio-standalone-title-input"]',
    ) as HTMLInputElement;
    const confirmBtn = host.querySelector(
      '[data-testid="studio-confirm-standalone-btn"]',
    ) as HTMLButtonElement;

    // Submitting with blank title must fail validation and mark aria-invalid="true"
    confirmBtn.click();
    fixture.detectChanges();
    expect(service.snapshot().setlist_items.length).toBe(0);
    expect(titleInput.getAttribute('aria-invalid')).toBe('true');

    // 1) Add Loop Song attached to Saved Drum Loop Session
    titleInput.value = 'Way Maker';
    titleInput.dispatchEvent(new Event('input'));
    const keySelect = host.querySelector(
      '[data-testid="studio-standalone-key-select"]',
    ) as HTMLSelectElement;
    keySelect.value = 'Em';
    keySelect.dispatchEvent(new Event('change'));
    const loopSelect = host.querySelector(
      '[data-testid="studio-standalone-loop-select"]',
    ) as HTMLSelectElement;
    loopSelect.value = 'session:sunday-alujo';
    loopSelect.dispatchEvent(new Event('change'));
    const bpmInput = host.querySelector(
      '[data-testid="studio-standalone-bpm-input"]',
    ) as HTMLInputElement;
    bpmInput.value = '128';
    bpmInput.dispatchEvent(new Event('input'));
    const padCheck = host.querySelector(
      '[data-testid="studio-standalone-pad-checkbox"]',
    ) as HTMLInputElement;
    padCheck.click();
    fixture.detectChanges();

    confirmBtn.click();
    await Promise.resolve();
    fixture.detectChanges();

    expect(service.snapshot().setlist_items.length).toBe(1);
    const slot0 = service.snapshot().setlist_items[0];
    expect(slot0.title).toBe('Way Maker');
    expect(slot0.song_dir).toBeNull();
    expect(slot0.slot_kind).toBe('PercussionGroove');
    expect(slot0.effective_key).toBe('Em');
    expect(slot0.effective_bpm).toBe(128);
    expect(slot0.time_signature).toEqual([4, 4]);
    expect(slot0.ambient_pad_enabled).toBe(true);
    expect(slot0.percussion_lock?.loop_session_id).toBe('sunday-alujo');
    expect(slot0.percussion_lock?.loop_sections?.[0]?.custom_pattern?.id).toBe('sunday-alujo-quiet');

    // 2) Add Loop Song attached to Saved Custom Loop (without Tonic Pad)
    studio.openAddLoopSongDrawer();
    fixture.detectChanges();
    const title2 = host.querySelector(
      '[data-testid="studio-standalone-title-input"]',
    ) as HTMLInputElement;
    title2.value = 'Altar Chorus';
    title2.dispatchEvent(new Event('input'));
    const loop2 = host.querySelector(
      '[data-testid="studio-standalone-loop-select"]',
    ) as HTMLSelectElement;
    loop2.value = 'custom:pocket-eight';
    loop2.dispatchEvent(new Event('change'));
    fixture.detectChanges();
    await studio.createStandaloneSlot(false);
    fixture.detectChanges();

    const slot1 = service.snapshot().setlist_items[1];
    expect(slot1.title).toBe('Altar Chorus');
    expect(slot1.song_dir).toBeNull();
    expect(slot1.ambient_pad_enabled).toBe(false);
    expect(slot1.percussion_lock?.custom_pattern?.id).toBe('pocket-eight');

    // 3) Add Loop Song attached to Built-In Style (Worship 6/8)
    studio.openAddLoopSongDrawer({
      loopSource: 'style:Worship68',
      title: 'Holy Forever',
      bpm: 72,
      timeSig: '6/8',
    });
    await studio.createStandaloneSlot(false);
    const slot2 = service.snapshot().setlist_items[2];
    expect(slot2.title).toBe('Holy Forever');
    expect(slot2.time_signature).toEqual([6, 8]);
    expect(slot2.percussion_lock?.style).toBe('Worship68');
    expect(slot2.percussion_lock?.custom_pattern).toBeNull();
  });

  it('supports Loop Library tab navigation (including Arrow keys), filtering, + Add as Song, and Attach to #N', async () => {
    const fixture = TestBed.createComponent(SetlistStudioComponent);
    const studio = fixture.componentInstance;
    const service = TestBed.inject(PsalmStageService);

    await service.saveDrumLoopSession({
      id: 'makossa-night',
      name: 'Makossa Night',
      style: 'Makossa',
      bpm: 132,
      time_signature: [4, 4],
      active_instruments: ['Kick', 'Snare'],
      kit_dir: null,
      kit_name: null,
      room_mix: 0.2,
      loop_switch_timing: 'Instant',
      loop_transition_accent: true,
      channels: defaultPercussionChannels(),
      sections: defaultLoopSections(),
    });
    await service.sendCommand({
      type: 'AddStandaloneSetlistSlot',
      payload: {
        title: 'Opening Praise',
        slot_kind: 'PercussionGroove',
        key: 'G',
        bpm: 120,
        time_signature: [4, 4],
        percussion_style: 'Worship44',
      },
    });
    fixture.detectChanges();

    const host = fixture.nativeElement as HTMLElement;
    const songsTab = host.querySelector('[data-testid="studio-tab-songs"]') as HTMLButtonElement;
    const loopsTab = host.querySelector('[data-testid="studio-tab-loops"]') as HTMLButtonElement;
    expect(songsTab.getAttribute('aria-selected')).toBe('true');

    // Keyboard ArrowRight switches tab selection cleanly
    const tablist = songsTab.parentElement!;
    tablist.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    fixture.detectChanges();
    expect(studio.leftPaneTab()).toBe('loops');
    expect(loopsTab.getAttribute('aria-selected')).toBe('true');

    // Filter Loop Library and attach Makossa Night session directly to Slot #1
    studio.loopSearchQuery.set('makossa');
    fixture.detectChanges();
    const attachBtn = host.querySelector(
      '[data-testid="loop-lib-attach-session-makossa-night"]',
    ) as HTMLButtonElement;
    expect(attachBtn).toBeTruthy();
    attachBtn.click();
    await Promise.resolve();
    fixture.detectChanges();

    expect(service.snapshot().setlist_items[0].percussion_lock?.loop_session_id).toBe(
      'makossa-night',
    );

    // Click + Add as Song pre-fills Add Loop Song drawer with Makossa Night metadata
    const addAsSongBtn = host.querySelector(
      '[data-testid="loop-lib-add-session-makossa-night"]',
    ) as HTMLButtonElement;
    addAsSongBtn.click();
    fixture.detectChanges();
    expect(studio.addStandaloneOpen()).toBe(true);
    expect(studio.newStandaloneTitle()).toBe('Makossa Night');
    expect(studio.newStandaloneBpm()).toBe('132');
    expect(studio.newStandaloneLoopSource()).toBe('session:makossa-night');

    // ArrowLeft switches back to Song Library tab
    tablist.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
    fixture.detectChanges();
    expect(studio.leftPaneTab()).toBe('songs');
  });

  it('allows inline rename, Major-to-Minor key edits, BPM & meter changes, loop swaps, and duplication for standalone Loop Songs', async () => {
    const fixture = TestBed.createComponent(SetlistStudioComponent);
    const studio = fixture.componentInstance;
    const service = TestBed.inject(PsalmStageService);

    const sessPat: CustomPercussionPattern = {
      id: 'sess-pat',
      name: 'Sess Pat',
      steps_per_bar: 16,
      bars_in_cycle: 1,
      swing: 0,
      is_compound: false,
      hits: [
        { step: 0, instrument: 'Kick', velocity: 0.9, variant: 'Standard', min_intensity: 'Low' },
      ],
    };
    await service.saveDrumLoopSession({
      id: 'alujo-session',
      name: 'Alujo Session',
      style: 'AlujoPraise',
      bpm: 124,
      time_signature: [4, 4],
      active_instruments: ['Kick'],
      kit_dir: null,
      kit_name: null,
      room_mix: 0.2,
      loop_switch_timing: 'Instant',
      loop_transition_accent: true,
      channels: defaultPercussionChannels(),
      sections: defaultLoopSections().map((sec, idx) =>
        idx === 0 ? { ...sec, custom_pattern: sessPat } : sec,
      ),
    });

    await service.sendCommand({
      type: 'AddStandaloneSetlistSlot',
      payload: {
        title: 'Medley Part 1',
        slot_kind: 'PercussionGroove',
        key: 'G',
        bpm: 124,
        time_signature: [4, 4],
        percussion_style: 'AlujoPraise',
      },
    });
    await studio.setSlotPercussionGroove(
      service.snapshot().setlist_items[0],
      'session:alujo-session',
    );
    fixture.detectChanges();

    const host = fixture.nativeElement as HTMLElement;
    const renameBtn = host.querySelector('[data-testid="slot-rename-btn"]') as HTMLButtonElement;
    renameBtn.click();
    fixture.detectChanges();

    const renameInput = host.querySelector('[data-testid="slot-rename-input"]') as HTMLInputElement;
    renameInput.value = 'Great Are You Lord';
    renameInput.dispatchEvent(new Event('input'));
    renameInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await Promise.resolve();
    fixture.detectChanges();

    expect(service.snapshot().setlist_items[0].title).toBe('Great Are You Lord');

    // Change Major G -> Minor Em and Meter 4/4 -> 6/8
    await studio.setSlotTargetKey(service.snapshot().setlist_items[0], 'Em');
    await studio.setSlotTimeSignature(service.snapshot().setlist_items[0], '6/8');
    await studio.setSlotBpm(service.snapshot().setlist_items[0], 68);
    fixture.detectChanges();

    const updated = service.snapshot().setlist_items[0];
    expect(updated.original_key).toBe('Em');
    expect(updated.effective_key).toBe('Em');
    expect(updated.time_signature).toEqual([6, 8]);
    expect(updated.effective_bpm).toBe(68);

    // Swap attached loop from session -> built-in Worship68: clears stale session ID & per-section patterns
    await studio.setSlotPercussionGroove(updated, 'style:Worship68');
    const afterSwap = service.snapshot().setlist_items[0];
    expect(afterSwap.percussion_lock?.style).toBe('Worship68');
    expect(afterSwap.percussion_lock?.loop_session_id).toBeNull();
    expect(
      afterSwap.percussion_lock?.loop_sections?.every((sec) => sec.custom_pattern === null),
    ).toBe(true);

    // Duplicate standalone Loop Song slot cleanly (works even with song_dir === null)
    await studio.duplicateSlot(afterSwap);
    expect(service.snapshot().setlist_items.length).toBe(2);
    expect(service.snapshot().setlist_items[1].title).toBe('Great Are You Lord');
    expect(service.snapshot().setlist_items[1].song_dir).toBeNull();
    expect(service.snapshot().setlist_items[1].effective_key).toBe('Em');
  });

  it('completes Setlist Studio <-> Loop Studio round-trip for creating/saving/attaching and cancelling cleanly', async () => {
    const fixture = TestBed.createComponent(App);
    const service = TestBed.inject(PsalmStageService);
    const app = fixture.componentInstance as unknown as {
      workspaceMode: () => string;
      loopStudioTargetSlot: () => number | null;
      setWorkspaceMode: (m: 'stage' | 'studio' | 'loops' | 'workbench') => void;
    };
    app.setWorkspaceMode('studio');
    await fixture.whenStable();
    fixture.detectChanges();

    const host = fixture.nativeElement as HTMLElement;
    (host.querySelector('[data-testid="studio-add-loop-song-btn"]') as HTMLButtonElement).click();
    fixture.detectChanges();

    const titleInput = host.querySelector(
      '[data-testid="studio-standalone-title-input"]',
    ) as HTMLInputElement;
    titleInput.value = 'Praise Anthem';
    titleInput.dispatchEvent(new Event('input'));
    const bpmInput = host.querySelector(
      '[data-testid="studio-standalone-bpm-input"]',
    ) as HTMLInputElement;
    bpmInput.value = '134';
    bpmInput.dispatchEvent(new Event('input'));
    fixture.detectChanges();

    // Click "Add & Create New Loop ->"
    (host.querySelector('[data-testid="studio-add-and-create-loop-btn"]') as HTMLButtonElement).click();
    await Promise.resolve();
    await Promise.resolve();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(app.workspaceMode()).toBe('loops');
    expect(app.loopStudioTargetSlot()).toBe(0);
    const banner = host.querySelector('[data-testid="loop-studio-target-slot-banner"]') as HTMLElement;
    expect(banner?.textContent).toContain('Praise Anthem');

    // Rename loop in Loop Studio and click "Save & Attach Loop"
    const loopTitleInput = host.querySelector(
      '[data-testid="loop-studio-title-input"]',
    ) as HTMLInputElement;
    loopTitleInput.value = 'Praise Anthem Loop';
    loopTitleInput.dispatchEvent(new Event('input'));
    fixture.detectChanges();

    (host.querySelector('[data-testid="loop-attach-to-slot-btn"]') as HTMLButtonElement).click();
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(app.workspaceMode()).toBe('studio');
    expect(app.loopStudioTargetSlot()).toBeNull();
    expect(service.drumLoopSessions().some((s) => s.name === 'Praise Anthem Loop')).toBe(true);
    expect(service.snapshot().setlist_items[0].percussion_lock?.loop_session_name).toBe(
      'Praise Anthem Loop',
    );

    // Re-open Edit Loop on slot 0, then Cancel ("Back to Setlist Studio"): must preserve original lock cleanly
    (host.querySelector('[data-testid="slot-edit-loop-btn"]') as HTMLButtonElement).click();
    await Promise.resolve();
    await Promise.resolve();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(app.workspaceMode()).toBe('loops');

    (host.querySelector('[data-testid="loop-cancel-attach-btn"]') as HTMLButtonElement).click();
    await Promise.resolve();
    await Promise.resolve();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(app.workspaceMode()).toBe('studio');
    expect(service.snapshot().setlist_items[0].percussion_lock?.loop_session_name).toBe(
      'Praise Anthem Loop',
    );
  });

  it('adjusts Loop Studio grid subdivision, beat headers, audition clock, and saved loops across time signatures', async () => {
    const service = TestBed.inject(PsalmStageService);
    await service.sendCommand({
      type: 'SetCustomPercussionPattern',
      payload: {
        id: 'meter-test',
        name: 'Meter Test Loop',
        steps_per_bar: 16,
        bars_in_cycle: 1,
        swing: 0.0,
        is_compound: false,
        time_signature: [4, 4],
        hits: [
          { step: 0, instrument: 'Kick', variant: 'Accent', velocity: 0.95, min_intensity: 'Low' },
          { step: 4, instrument: 'Snare', variant: 'Standard', velocity: 0.85, min_intensity: 'Low' },
          { step: 8, instrument: 'Kick', variant: 'Standard', velocity: 0.9, min_intensity: 'Low' },
          { step: 12, instrument: 'Snare', variant: 'Standard', velocity: 0.85, min_intensity: 'Low' },
        ],
      },
    });

    const fixture = TestBed.createComponent(App);
    const app = fixture.componentInstance as unknown as {
      workspaceMode: () => string;
      setWorkspaceMode: (m: 'stage' | 'studio' | 'loops' | 'workbench') => void;
    };
    fixture.detectChanges();
    await fixture.whenStable();

    const host = fixture.nativeElement as HTMLElement;
    (host.querySelector('[data-testid="workspace-tab-loops"]') as HTMLButtonElement).click();
    await fixture.whenStable();
    fixture.detectChanges();

    (host.querySelector('[data-testid="loop-sound-mix-toggle"]') as HTMLButtonElement).click();
    fixture.detectChanges();

    const timeSigSelect = host.querySelector(
      '[data-testid="loop-studio-time-sig-select"]',
    ) as HTMLSelectElement;
    const gridSelect = host.querySelector(
      '[data-testid="loop-studio-grid-select"]',
    ) as HTMLSelectElement;
    expect(timeSigSelect).toBeTruthy();
    expect(timeSigSelect.value).toBe('4/4');
    expect(Array.from(gridSelect.options).map((o) => o.textContent?.trim())).toEqual([
      '8th Notes (8 Steps)',
      '16th Notes (16 Steps)',
      'Triplets (12 Steps)',
    ]);

    // Switch 4/4 -> 3/4: keeps Beats 1, 2, 3 at [0, 4, 8], updates all sections & beat headers, audition clock = 3 bpb
    timeSigSelect.value = '3/4';
    timeSigSelect.dispatchEvent(new Event('change'));
    await fixture.whenStable();
    fixture.detectChanges();

    expect(Array.from(gridSelect.options).map((o) => o.textContent?.trim())).toEqual([
      '8th Notes (6 Steps)',
      '16th Notes (12 Steps)',
      'Triplets (9 Steps)',
    ]);
    const pat34 = service.snapshot().percussion_custom_pattern;
    expect(pat34?.time_signature).toEqual([3, 4]);
    expect(pat34?.steps_per_bar).toBe(12);
    expect(pat34?.is_compound).toBe(false);
    expect(pat34?.hits.map((h) => h.step)).toEqual([0, 4, 8]);
    expect(
      service.snapshot().loop_sections.every(
        (sec) => sec.custom_pattern?.time_signature?.[0] === 3 && sec.custom_pattern?.steps_per_bar === 12,
      ),
    ).toBe(true);

    const beatHeaders34 = Array.from(host.querySelectorAll('[data-testid^="loop-beat-header-"]')).map(
      (el) => el.textContent?.trim(),
    );
    expect(beatHeaders34).toEqual(['1', '2', '3']);

    // Start audition in 3/4 via unified top-bar transport: click/bar clock tracks 3 beats per bar
    (host.querySelector('[data-testid="header-play-stop-btn"]') as HTMLButtonElement).click();
    await fixture.whenStable();
    expect(service.snapshot().percussion_audition_playing).toBe(true);
    expect(service.snapshot().percussion_audition_bpb).toBe(3);
    expect(service.snapshot().beats_per_bar).toBe(3);

    // Switch grid inside 3/4 to 8th Notes (6 Steps) then Triplets (9 Steps), keeping 3/4 time signature
    const opt34Eighth = Array.from(gridSelect.options).find((o) =>
      o.textContent?.includes('8th Notes (6 Steps)'),
    )!;
    gridSelect.value = opt34Eighth.value;
    gridSelect.dispatchEvent(new Event('change'));
    await fixture.whenStable();
    fixture.detectChanges();
    expect(service.snapshot().percussion_custom_pattern?.time_signature).toEqual([3, 4]);
    expect(service.snapshot().percussion_custom_pattern?.steps_per_bar).toBe(6);

    const opt34Triplet = Array.from(gridSelect.options).find((o) =>
      o.textContent?.includes('Triplets (9 Steps)'),
    )!;
    gridSelect.value = opt34Triplet.value;
    gridSelect.dispatchEvent(new Event('change'));
    await fixture.whenStable();
    fixture.detectChanges();
    expect(service.snapshot().percussion_custom_pattern?.time_signature).toEqual([3, 4]);
    expect(service.snapshot().percussion_custom_pattern?.steps_per_bar).toBe(9);
    expect(service.snapshot().percussion_custom_pattern?.is_compound).toBe(true);

    // Restore 16th Notes (12 Steps) and save custom 3/4 loop
    const opt34Sixteenth = Array.from(gridSelect.options).find((o) =>
      o.textContent?.includes('16th Notes (12 Steps)'),
    )!;
    gridSelect.value = opt34Sixteenth.value;
    gridSelect.dispatchEvent(new Event('change'));
    await fixture.whenStable();
    fixture.detectChanges();

    const titleInput = host.querySelector(
      '[data-testid="loop-studio-title-input"]',
    ) as HTMLInputElement;
    titleInput.value = 'Sunday Waltz 3/4';
    titleInput.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    (host.querySelector('[data-testid="loop-studio-save-btn"]') as HTMLButtonElement).click();
    await Promise.resolve();
    await fixture.whenStable();

    // Test 6/8, 12/8, 7/8, and 5/4 grid options & active steps_per_bar
    for (const [ts, expectedLabels, expectedSpb, expectedCompound] of [
      ['6/8', ['8th Notes (6 Steps)', '16th Notes (12 Steps)'], 12, true],
      ['12/8', ['8th Notes (12 Steps)', '16th Notes (24 Steps)'], 24, true],
      ['7/8', ['8th Notes (7 Steps)', '16th Notes (14 Steps)'], 14, false],
      ['5/4', ['8th Notes (10 Steps)', '16th Notes (20 Steps)', 'Triplets (15 Steps)'], 20, false],
    ] as [string, string[], number, boolean][]) {
      timeSigSelect.value = ts;
      timeSigSelect.dispatchEvent(new Event('change'));
      await fixture.whenStable();
      fixture.detectChanges();
      expect(Array.from(gridSelect.options).map((o) => o.textContent?.trim())).toEqual(expectedLabels);
      expect(service.snapshot().percussion_custom_pattern?.steps_per_bar).toBe(expectedSpb);
      expect(service.snapshot().percussion_custom_pattern?.is_compound).toBe(expectedCompound);
    }

    // Save As... to keep Sunday Waltz 3/4 intact while saving Five Four Groove as a separate 5/4 loop
    (host.querySelector('[data-testid="loop-studio-save-as-btn"]') as HTMLButtonElement).click();
    fixture.detectChanges();
    const saveAsInput = host.querySelector(
      '[data-testid="loop-save-as-name-input"]',
    ) as HTMLInputElement;
    saveAsInput.value = 'Five Four Groove';
    saveAsInput.dispatchEvent(new Event('input'));
    (host.querySelector('[data-testid="loop-save-as-confirm-btn"]') as HTMLButtonElement).click();
    await Promise.resolve();
    await fixture.whenStable();

    expect(service.drumLoopSessions().find((s) => s.name === 'Five Four Groove')?.time_signature).toEqual([
      5, 4,
    ]);
    expect(service.drumLoopSessions().find((s) => s.name === 'Sunday Waltz 3/4')?.time_signature).toEqual([
      3, 4,
    ]);

    // Switch to Setlist Studio Loop Library and confirm both 3/4 and 5/4 badges render cleanly
    app.setWorkspaceMode('studio');
    await fixture.whenStable();
    fixture.detectChanges();
    (host.querySelector('[data-testid="studio-tab-loops"]') as HTMLButtonElement).click();
    fixture.detectChanges();

    const libraryText =
      (host.querySelector('[data-testid="studio-loop-library-panel"]') as HTMLElement)?.textContent ??
      '';
    expect(libraryText).toContain('Sunday Waltz 3/4');
    expect(libraryText).toContain('Five Four Groove');
    expect(libraryText).toContain('5/4');

    // Also verify Add Loop Song in 7/8 + "Add & Create New Loop ->" opens Loop Studio directly in 7/8
    (host.querySelector('[data-testid="studio-add-loop-song-btn"]') as HTMLButtonElement).click();
    fixture.detectChanges();
    const standaloneTitle = host.querySelector(
      '[data-testid="studio-standalone-title-input"]',
    ) as HTMLInputElement;
    standaloneTitle.value = 'Seven Eight Praise';
    standaloneTitle.dispatchEvent(new Event('input'));
    const standaloneTs = host.querySelector(
      '[data-testid="studio-standalone-timesig-select"]',
    ) as HTMLSelectElement;
    standaloneTs.value = '7/8';
    standaloneTs.dispatchEvent(new Event('change'));
    fixture.detectChanges();

    (host.querySelector('[data-testid="studio-add-and-create-loop-btn"]') as HTMLButtonElement).click();
    await Promise.resolve();
    await Promise.resolve();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(app.workspaceMode()).toBe('loops');
    const roundTripTimeSig = host.querySelector(
      '[data-testid="loop-studio-time-sig-select"]',
    ) as HTMLSelectElement;
    expect(roundTripTimeSig.value).toBe('7/8');
    expect(service.snapshot().percussion_custom_pattern?.steps_per_bar).toBe(14);
  });

  it('creates an empty Sunday Service starter setlist with all 6 sections and populates songs in chronological section order', async () => {
    const service = TestBed.inject(PsalmStageService);
    const fixture = TestBed.createComponent(SetlistStudioComponent);
    const studio = fixture.componentInstance;
    fixture.detectChanges();

    const host = fixture.nativeElement as HTMLElement;

    // 1) Open "+ New Setlist" drawer -> "Sunday Service" starter is selected by default
    (host.querySelector('[data-testid="studio-new-setlist-btn"]') as HTMLButtonElement).click();
    fixture.detectChanges();

    const sundayRadio = host.querySelector(
      '[data-testid="studio-starter-sunday-radio"]',
    ) as HTMLInputElement;
    expect(sundayRadio.checked).toBe(true);

    const nameInput = host.querySelector(
      '[data-testid="studio-new-setlist-name"]',
    ) as HTMLInputElement;
    nameInput.value = 'Sunday 9am Service';
    nameInput.dispatchEvent(new Event('input'));
    fixture.detectChanges();

    (host.querySelector('[data-testid="studio-new-setlist-confirm-btn"]') as HTMLButtonElement).click();
    await Promise.resolve();
    await Promise.resolve();
    fixture.detectChanges();

    expect(service.snapshot().setlist_name).toBe('Sunday 9am Service');
    expect(service.snapshot().setlist_items.length).toBe(0);
    expect(service.snapshot().setlist_sections.map((s) => s.kind)).toEqual([
      'Praise',
      'Worship',
      'Sermonic',
      'Sermon',
      'Ministry',
      'Offering',
    ]);

    // All 6 empty section buckets render immediately and "Praise" is targeted by default
    for (const secId of ['sec-praise', 'sec-worship', 'sec-sermonic', 'sec-sermon', 'sec-ministry', 'sec-offering']) {
      expect(host.querySelector(`[data-testid="studio-section-bucket-${secId}"]`)).toBeTruthy();
    }
    expect(host.textContent).toContain('+ Add to Praise');

    // 2) Target Offering and add a Library song into Offering first
    (host.querySelector('[data-testid="studio-target-section-sec-offering"]') as HTMLButtonElement).click();
    fixture.detectChanges();
    expect(host.textContent).toContain('+ Add to Offering');

    const entries = service.libraryEntries();
    await studio.addSongToSetlist(entries[0]);
    fixture.detectChanges();
    expect(service.snapshot().setlist_items[0].section_id).toBe('sec-offering');

    // 3) Target Worship and add another Library song -> inserts BEFORE Offering
    (host.querySelector('[data-testid="studio-target-section-sec-worship"]') as HTMLButtonElement).click();
    fixture.detectChanges();
    await studio.addSongToSetlist(entries[1] ?? entries[0]);
    fixture.detectChanges();
    expect(service.snapshot().setlist_items.map((it) => it.section_id)).toEqual([
      'sec-worship',
      'sec-offering',
    ]);

    // 4) Add a Loop Song directly into Praise via "+ Loop / Pad" on the Praise bucket -> inserts at index 0
    (host.querySelector('[data-testid="studio-section-add-loop-sec-praise"]') as HTMLButtonElement).click();
    fixture.detectChanges();
    const standaloneTitle = host.querySelector(
      '[data-testid="studio-standalone-title-input"]',
    ) as HTMLInputElement;
    standaloneTitle.value = 'Opening High Praise';
    standaloneTitle.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    (host.querySelector('[data-testid="studio-confirm-standalone-btn"]') as HTMLButtonElement).click();
    await Promise.resolve();
    fixture.detectChanges();

    // 5) Add a Pad Underscore into Sermon -> inserts between Worship and Offering
    (host.querySelector('[data-testid="studio-section-add-loop-sec-sermon"]') as HTMLButtonElement).click();
    fixture.detectChanges();
    (host.querySelector('[data-testid="studio-confirm-standalone-btn"]') as HTMLButtonElement).click();
    await Promise.resolve();
    fixture.detectChanges();

    expect(service.snapshot().setlist_items.map((it) => it.section_id)).toEqual([
      'sec-praise',
      'sec-worship',
      'sec-sermon',
      'sec-offering',
    ]);
    expect(service.snapshot().setlist_items[0].title).toBe('Opening High Praise');
    expect(service.snapshot().setlist_items[0].slot_kind).toBe('PercussionGroove');
    expect(service.snapshot().setlist_items[2].slot_kind).toBe('PadOnly');

    // 6) Verify "Blank (No sections)" starter creates a completely unsectioned empty setlist,
    // and the empty-state "+ Sunday Starter (6 Sections)" button restores all 6 sections in one click
    (host.querySelector('[data-testid="studio-new-setlist-btn"]') as HTMLButtonElement).click();
    fixture.detectChanges();
    (host.querySelector('[data-testid="studio-starter-blank-radio"]') as HTMLInputElement).click();
    fixture.detectChanges();
    (host.querySelector('[data-testid="studio-new-setlist-confirm-btn"]') as HTMLButtonElement).click();
    await Promise.resolve();
    await Promise.resolve();
    fixture.detectChanges();

    expect(service.snapshot().setlist_items.length).toBe(0);
    expect(service.snapshot().setlist_sections.length).toBe(0);

    const emptyStarterBtn = host.querySelector(
      '[data-testid="studio-empty-sunday-starter-btn"]',
    ) as HTMLButtonElement;
    expect(emptyStarterBtn).toBeTruthy();
    emptyStarterBtn.click();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(service.snapshot().setlist_sections.map((s) => s.kind)).toEqual([
      'Praise',
      'Worship',
      'Sermonic',
      'Sermon',
      'Ministry',
      'Offering',
    ]);
  });

  it('creates a named blank loop from scratch and adds/swaps instruments directly inside Active Rack', async () => {
    const service = TestBed.inject(PsalmStageService);
    const fixture = TestBed.createComponent(App);
    fixture.detectChanges();
    await fixture.whenStable();

    const host = fixture.nativeElement as HTMLElement;
    (host.querySelector('[data-testid="workspace-tab-loops"]') as HTMLButtonElement).click();
    await fixture.whenStable();
    fixture.detectChanges();

    // 1) Open "+ New Loop" drawer and validate empty name rejection
    (host.querySelector('[data-testid="loop-new-blank-btn"]') as HTMLButtonElement).click();
    fixture.detectChanges();
    expect(host.querySelector('[data-testid="loop-studio-new-loop-drawer"]')).toBeTruthy();

    (host.querySelector('[data-testid="loop-new-confirm-btn"]') as HTMLButtonElement).click();
    fixture.detectChanges();
    expect(host.querySelector('#loop-new-name-err')?.textContent).toContain('Enter a name');

    // 2) Fill name, meter (6/8), BPM (108), and create blank loop from scratch
    const nameInput = host.querySelector('[data-testid="loop-new-name-input"]') as HTMLInputElement;
    nameInput.value = 'Sunday Highlife 6/8';
    nameInput.dispatchEvent(new Event('input'));
    const tsSelect = host.querySelector('[data-testid="loop-new-timesig-select"]') as HTMLSelectElement;
    tsSelect.value = '6/8';
    tsSelect.dispatchEvent(new Event('change'));
    const bpmInput = host.querySelector('[data-testid="loop-new-bpm-input"]') as HTMLInputElement;
    bpmInput.value = '108';
    bpmInput.dispatchEvent(new Event('input'));
    fixture.detectChanges();

    (host.querySelector('[data-testid="loop-new-confirm-btn"]') as HTMLButtonElement).click();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(host.querySelector('[data-testid="loop-studio-new-loop-drawer"]')).toBeNull();
    const created = service.snapshot().percussion_custom_pattern;
    expect(created?.name).toBe('Sunday Highlife 6/8');
    expect(created?.time_signature).toEqual([6, 8]);
    expect(created?.steps_per_bar).toBe(12);
    expect(created?.hits.length).toBe(0);

    // 3) Add an instrument directly inside Active Rack via the categorized selector
    const addSelect = host.querySelector(
      '[data-testid="active-rack-add-select"]',
    ) as HTMLSelectElement;
    expect(addSelect).toBeTruthy();
    addSelect.value = 'Gangan';
    addSelect.dispatchEvent(new Event('change'));
    await fixture.whenStable();
    fixture.detectChanges();
    expect(host.querySelector('[data-testid="loop-rack-row-Gangan"]')).toBeTruthy();

    // 4) Paint a step on Kick, then swap Kick -> SubBoom inline in Active Rack (remapping its hit)
    (host.querySelector('[data-testid="loop-pad-Kick-0"]') as HTMLButtonElement).click();
    fixture.detectChanges();
    expect(
      service.snapshot().percussion_custom_pattern?.hits.some(
        (h) => h.instrument === 'Kick' && h.step === 0,
      ),
    ).toBe(true);

    const swapKick = host.querySelector(
      '[data-testid="loop-rack-swap-Kick"]',
    ) as HTMLSelectElement;
    expect(swapKick).toBeTruthy();
    swapKick.value = 'SubBoom';
    swapKick.dispatchEvent(new Event('change'));
    await fixture.whenStable();
    fixture.detectChanges();

    expect(host.querySelector('[data-testid="loop-rack-row-SubBoom"]')).toBeTruthy();
    expect(host.querySelector('[data-testid="loop-rack-row-Kick"]')).toBeNull();
    expect(
      service.snapshot().percussion_custom_pattern?.hits.some(
        (h) => h.instrument === 'SubBoom' && h.step === 0,
      ),
    ).toBe(true);

    // 5) Save named loop so it is immediately available to attach to any song in Setlist Studio
    (host.querySelector('[data-testid="loop-studio-save-btn"]') as HTMLButtonElement).click();
    await Promise.resolve();
    await fixture.whenStable();

    const savedLoop = service.drumLoopSessions().find((l) => l.name === 'Sunday Highlife 6/8');
    expect(savedLoop).toBeTruthy();
    expect(savedLoop?.time_signature).toEqual([6, 8]);
    expect(
      savedLoop?.sections.some((sec) =>
        sec.custom_pattern?.hits.some((h) => h.instrument === 'SubBoom' && h.step === 0),
      ),
    ).toBe(true);
  });

  it('supports unified Save Changes overwrite, setlist propagation, Save As duplication, 2-step Delete, and attaching loops to specific songs or entire setlist', async () => {
    const service = TestBed.inject(PsalmStageService);
    await service.sendCommand({
      type: 'LoadSetlist',
      payload: {
        id: 'sunday-test',
        name: 'Sunday Test Set',
        items: [
          {
            song_id: 'song-a',
            title: 'Song A',
            original_key: 'G',
            base_bpm: 110,
            key_shift_semitones: 0,
            transition_mode: 'AutoPause',
            crossfade_sec: 2,
            ambient_pad_enabled: false,
            slot_kind: 'SongBundle',
          },
          {
            song_id: 'song-b',
            title: 'Song B',
            original_key: 'D',
            base_bpm: 120,
            key_shift_semitones: 0,
            transition_mode: 'AutoPause',
            crossfade_sec: 2,
            ambient_pad_enabled: false,
            slot_kind: 'PercussionGroove',
          },
        ],
      },
    });
    service.markSetlistSaved();

    const fixture = TestBed.createComponent(App);
    fixture.detectChanges();
    await fixture.whenStable();
    const host = fixture.nativeElement as HTMLElement;

    // Enter Loop Studio
    (host.querySelector('[data-testid="workspace-tab-loops"]') as HTMLButtonElement).click();
    await fixture.whenStable();
    fixture.detectChanges();

    // Create new loop and save it
    (host.querySelector('[data-testid="loop-new-blank-btn"]') as HTMLButtonElement).click();
    fixture.detectChanges();
    const nameInput = host.querySelector('[data-testid="loop-new-name-input"]') as HTMLInputElement;
    nameInput.value = 'Praise Groove';
    nameInput.dispatchEvent(new Event('input'));
    (host.querySelector('[data-testid="loop-new-confirm-btn"]') as HTMLButtonElement).click();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(service.loopStudioDirty()).toBe(true);
    expect(host.querySelector('[data-testid="loop-unsaved-badge"]')).toBeTruthy();

    (host.querySelector('[data-testid="loop-pad-Kick-0"]') as HTMLButtonElement).click();
    fixture.detectChanges();
    (host.querySelector('[data-testid="loop-studio-save-btn"]') as HTMLButtonElement).click();
    await Promise.resolve();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(service.loopStudioDirty()).toBe(false);
    expect(service.drumLoopSessions().length).toBe(1);
    const originalId = service.drumLoopSessions()[0].id;

    // Attach to entire setlist using Smart mode (Layer on Song A, PercussionOnly on Song B)
    (host.querySelector('[data-testid="loop-attach-menu-btn"]') as HTMLButtonElement).click();
    fixture.detectChanges();
    (host.querySelector('[data-testid="loop-attach-tab-setlist"]') as HTMLButtonElement).click();
    fixture.detectChanges();
    (host.querySelector('[data-testid="loop-attach-entire-setlist-btn"]') as HTMLButtonElement).click();
    await Promise.resolve();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(service.snapshot().setlist_items[0].percussion_lock?.loop_session_id).toBe(originalId);
    expect(service.snapshot().setlist_items[0].percussion_lock?.mode).toBe('Layer');
    expect(service.snapshot().setlist_items[1].percussion_lock?.loop_session_id).toBe(originalId);
    expect(service.snapshot().setlist_items[1].percussion_lock?.mode).toBe('PercussionOnly');
    expect(service.setlistDirty()).toBe(true);

    // Edit title & add a hit -> Save Changes overwrites in place (same ID, no duplicate) and propagates to setlist
    const titleInput = host.querySelector('[data-testid="loop-studio-title-input"]') as HTMLInputElement;
    titleInput.value = 'Praise Groove v2';
    titleInput.dispatchEvent(new Event('input'));
    (host.querySelector('[data-testid="loop-pad-Claps-4"]') as HTMLButtonElement).click();
    fixture.detectChanges();
    expect(service.loopStudioDirty()).toBe(true);

    (host.querySelector('[data-testid="loop-studio-save-btn"]') as HTMLButtonElement).click();
    await Promise.resolve();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(service.drumLoopSessions().length).toBe(1);
    expect(service.drumLoopSessions()[0].id).toBe(originalId);
    expect(service.drumLoopSessions()[0].name).toBe('Praise Groove v2');
    expect(service.snapshot().setlist_items[0].percussion_lock?.loop_session_name).toBe('Praise Groove v2');

    // Save As creates a separate duplicate without overwriting the original
    (host.querySelector('[data-testid="loop-studio-save-as-btn"]') as HTMLButtonElement).click();
    fixture.detectChanges();
    const saveAsInput = host.querySelector('[data-testid="loop-save-as-name-input"]') as HTMLInputElement;
    saveAsInput.value = 'Praise Groove Alternate';
    saveAsInput.dispatchEvent(new Event('input'));
    (host.querySelector('[data-testid="loop-save-as-confirm-btn"]') as HTMLButtonElement).click();
    await Promise.resolve();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(service.drumLoopSessions().length).toBe(2);
    expect(service.drumLoopSessions().some((s) => s.name === 'Praise Groove v2')).toBe(true);
    expect(service.drumLoopSessions().some((s) => s.name === 'Praise Groove Alternate')).toBe(true);

    // Delete the original loop via 2-step inline confirmation in My Loops sidebar
    (host.querySelector(`[data-testid="loop-library-delete-${originalId}"]`) as HTMLButtonElement).click();
    fixture.detectChanges();
    (
      host.querySelector(`[data-testid="loop-library-confirm-delete-${originalId}"]`) as HTMLButtonElement
    ).click();
    await Promise.resolve();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(service.drumLoopSessions().length).toBe(1);
    expect(service.drumLoopSessions()[0].name).toBe('Praise Groove Alternate');

    // Delete active loop from header 2-step confirm
    (host.querySelector('[data-testid="loop-header-delete-btn"]') as HTMLButtonElement).click();
    fixture.detectChanges();
    (host.querySelector('[data-testid="loop-header-confirm-delete-btn"]') as HTMLButtonElement).click();
    await Promise.resolve();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(service.drumLoopSessions().length).toBe(0);
  });

  it('tracks global unsaved changes, overwrites without popup on Save Changes, and duplicates on Save As for setlists and arrangements', async () => {
    const service = TestBed.inject(PsalmStageService);
    const fixture = TestBed.createComponent(App);
    fixture.detectChanges();
    await fixture.whenStable();
    const host = fixture.nativeElement as HTMLElement;

    // 1) Setlist Studio: dirty state -> Save Changes (zero popup) -> overwrite -> Save As duplicate
    expect(service.setlistDirty()).toBe(false);
    (host.querySelector('nav button:nth-child(2)') as HTMLButtonElement).click();
    await fixture.whenStable();
    fixture.detectChanges();

    const addBtns = Array.from(host.querySelectorAll('button')).filter((b) =>
      b.textContent?.includes('+ Add to Set'),
    ) as HTMLButtonElement[];
    addBtns[0].click();
    await Promise.resolve();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(service.setlistDirty()).toBe(true);
    expect(host.querySelector('[data-testid="studio-setlist-unsaved-badge"]')).toBeTruthy();
    expect(host.querySelector('[data-testid="nav-dirty-studio"]')).toBeTruthy();

    (host.querySelector('[data-testid="studio-save-setlist-btn"]') as HTMLButtonElement).click();
    await Promise.resolve();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(service.setlistDirty()).toBe(false);
    const savedPath = service.activeSetlistPath();
    expect(savedPath).toBeTruthy();
    expect(service.managedSetlists().length).toBe(1);

    // Edit again and Save Changes overwrites exact same active path
    await service.sendCommand({ type: 'SetSetlistName', payload: 'Sunday Morning Edited' });
    fixture.detectChanges();
    expect(service.setlistDirty()).toBe(true);
    (host.querySelector('[data-testid="studio-save-setlist-btn"]') as HTMLButtonElement).click();
    await Promise.resolve();
    await fixture.whenStable();
    expect(service.activeSetlistPath()).toBe(savedPath);
    expect(service.managedSetlists().length).toBe(1);

    // Save As creates a separate managed setlist file
    (host.querySelector('[data-testid="studio-save-as-setlist-btn"]') as HTMLButtonElement).click();
    fixture.detectChanges();
    const saveAsSetInput = host.querySelector(
      '[data-testid="studio-save-as-name-input"]',
    ) as HTMLInputElement;
    saveAsSetInput.value = 'Sunday Evening Copy';
    saveAsSetInput.dispatchEvent(new Event('input'));
    (host.querySelector('[data-testid="studio-save-as-confirm-btn"]') as HTMLButtonElement).click();
    await Promise.resolve();
    await fixture.whenStable();

    expect(service.managedSetlists().length).toBe(2);
    expect(service.activeSetlistPath()).not.toBe(savedPath);

    // 2) Import Workbench: duplicateSongBundle Save As creates a new library entry
    const sourceEntry = service.libraryEntries()[0];
    const inspected = await service.inspectSongFolder(sourceEntry.dir);
    expect(inspected).toBeTruthy();
    const dupDir = await service.duplicateSongBundle(
      sourceEntry.dir,
      `${sourceEntry.title} (Short)`,
      inspected!.manifest,
    );
    expect(dupDir).toBeTruthy();
    expect(service.libraryEntries().some((e) => e.dir === dupDir)).toBe(true);
  });

  it('edits preset instrument sounds in Loop Studio, saves reusable defaults, overwrites in place, duplicates via Save As, and deletes with 2-step confirm', async () => {
    const service = TestBed.inject(PsalmStageService);
    const fixture = TestBed.createComponent(App);
    fixture.detectChanges();
    await fixture.whenStable();
    const host = fixture.nativeElement as HTMLElement;

    // Enter Loop Studio and add Gangan to Active Rack
    (host.querySelector('[data-testid="workspace-tab-loops"]') as HTMLButtonElement).click();
    await fixture.whenStable();
    fixture.detectChanges();

    const addSelect = host.querySelector(
      '[data-testid="active-rack-add-select"]',
    ) as HTMLSelectElement;
    addSelect.value = 'Gangan';
    addSelect.dispatchEvent(new Event('change'));
    await fixture.whenStable();
    fixture.detectChanges();

    // Open Gangan Instrument Sound Editor
    (host.querySelector('[data-testid="loop-rack-more-Gangan"]') as HTMLButtonElement).click();
    fixture.detectChanges();
    expect(host.querySelector('[data-testid="loop-rack-settings-Gangan"]')).toBeTruthy();

    // Tune up +1 and change sound name -> shows Unsaved changes
    const plusBtn = Array.from(
      host.querySelectorAll('[data-testid="loop-rack-settings-Gangan"] button'),
    ).find((b) => b.textContent?.trim() === '+1') as HTMLButtonElement;
    plusBtn.click();
    fixture.detectChanges();

    const nameInput = host.querySelector(
      '[data-testid="inst-sound-name-input-Gangan"]',
    ) as HTMLInputElement;
    nameInput.value = 'Authentic Yoruba Gangan';
    nameInput.dispatchEvent(new Event('input'));
    const defaultCheckbox = host.querySelector(
      '[data-testid="inst-sound-default-checkbox-Gangan"]',
    ) as HTMLInputElement;
    defaultCheckbox.checked = true;
    defaultCheckbox.dispatchEvent(new Event('change'));
    fixture.detectChanges();

    expect(host.querySelector('[data-testid="inst-sound-unsaved-Gangan"]')).toBeTruthy();

    // Save Changes creates reusable saved sound and clears dirty state
    (host.querySelector('[data-testid="inst-sound-save-btn-Gangan"]') as HTMLButtonElement).click();
    await Promise.resolve();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(service.savedInstrumentSounds().length).toBe(1);
    const savedId = service.savedInstrumentSounds()[0].id;
    expect(service.savedInstrumentSounds()[0].is_default_for_instrument).toBe(true);
    expect(service.savedInstrumentSounds()[0].tune_semitones).toBe(1);
    expect(host.querySelector('[data-testid="inst-sound-unsaved-Gangan"]')).toBeNull();

    // Rename & Save Changes overwrites in place (same ID, still length 1)
    nameInput.value = 'Authentic Yoruba Gangan v2';
    nameInput.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    (host.querySelector('[data-testid="inst-sound-save-btn-Gangan"]') as HTMLButtonElement).click();
    await Promise.resolve();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(service.savedInstrumentSounds().length).toBe(1);
    expect(service.savedInstrumentSounds()[0].id).toBe(savedId);
    expect(service.savedInstrumentSounds()[0].name).toBe('Authentic Yoruba Gangan v2');

    // Save As creates a separate duplicate copy
    (
      host.querySelector('[data-testid="inst-sound-save-as-btn-Gangan"]') as HTMLButtonElement
    ).click();
    fixture.detectChanges();
    const saveAsInput = host.querySelector(
      '[data-testid="inst-sound-save-as-input-Gangan"]',
    ) as HTMLInputElement;
    saveAsInput.value = 'Dry Gangan Copy';
    saveAsInput.dispatchEvent(new Event('input'));
    (
      host.querySelector('[data-testid="inst-sound-save-as-confirm-Gangan"]') as HTMLButtonElement
    ).click();
    await Promise.resolve();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(service.savedInstrumentSounds().length).toBe(2);
    expect(service.savedInstrumentSounds().some((s) => s.name === 'Dry Gangan Copy')).toBe(true);

    // 2-step inline delete removes the active duplicate copy
    (
      host.querySelector('[data-testid="inst-sound-delete-btn-Gangan"]') as HTMLButtonElement
    ).click();
    fixture.detectChanges();
    (
      host.querySelector('[data-testid="inst-sound-confirm-delete-Gangan"]') as HTMLButtonElement
    ).click();
    await Promise.resolve();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(service.savedInstrumentSounds().length).toBe(1);
    expect(service.savedInstrumentSounds()[0].id).toBe(savedId);

    // Reset factory, then create a new loop and confirm default Gangan sound auto-applies
    (
      host.querySelector('[data-testid="inst-sound-reset-btn-Gangan"]') as HTMLButtonElement
    ).click();
    await Promise.resolve();
    await fixture.whenStable();
    expect(
      service.snapshot().percussion_channels.find((c) => c.instrument === 'Gangan')?.tune_semitones,
    ).toBe(0);

    (host.querySelector('[data-testid="loop-new-blank-btn"]') as HTMLButtonElement).click();
    fixture.detectChanges();
    const newLoopName = host.querySelector('[data-testid="loop-new-name-input"]') as HTMLInputElement;
    newLoopName.value = 'Fresh Loop Reuse Test';
    newLoopName.dispatchEvent(new Event('input'));
    (host.querySelector('[data-testid="loop-new-confirm-btn"]') as HTMLButtonElement).click();
    await Promise.resolve();
    await Promise.resolve();
    await fixture.whenStable();
    fixture.detectChanges();

    const ganganCh = service.snapshot().percussion_channels.find((c) => c.instrument === 'Gangan');
    expect(ganganCh?.sound_preset_id).toBe(savedId);
    expect(ganganCh?.tune_semitones).toBe(1);
  });

  it('engages Live Lock Stage Shield status badges and releases cleanly on unlock', async () => {
    const fixture = TestBed.createComponent(App);
    const service = TestBed.inject(PsalmStageService);
    const host = fixture.nativeElement as HTMLElement;
    const app = fixture.componentInstance as unknown as {
      onLiveLockChange: (locked: boolean) => void;
    };
    fixture.detectChanges();

    const activeStatus = {
      active: true,
      screen_awake: true,
      fullscreen_active: true,
      exclusive_foh_lock: true,
      system_audio_diverted: true,
      diverted_to_device: 'MacBook Pro Speakers',
      system_alerts_muted: true,
      notifications_suppressed: true,
      summary: ['Screen kept awake', 'Full screen active', 'Exclusive CoreAudio FoH lock active'],
      warnings: [],
    };
    const offStatus = {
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

    const setModeSpy = vi.spyOn(service, 'setLiveLockMode').mockImplementation(async (enabled) => {
      const next = enabled ? activeStatus : offStatus;
      service.liveShieldStatus.set(next);
      service.screenWakeLockActive.set(enabled && next.screen_awake);
      return next;
    });

    app.onLiveLockChange(true);
    await Promise.resolve();
    fixture.detectChanges();

    expect(setModeSpy).toHaveBeenCalledWith(true);
    expect(host.querySelector('[data-testid="live-wake-lock-badge"]')?.textContent).toContain(
      'Screen Awake',
    );
    expect(host.querySelector('[data-testid="live-foh-shield-badge"]')?.textContent).toContain(
      'FoH Isolated',
    );

    app.onLiveLockChange(false);
    await Promise.resolve();
    fixture.detectChanges();

    expect(setModeSpy).toHaveBeenCalledWith(false);
    expect(host.querySelector('[data-testid="live-wake-lock-badge"]')).toBeNull();
    expect(host.querySelector('[data-testid="live-foh-shield-badge"]')).toBeNull();

    setModeSpy.mockRestore();
  });

  it('opens the Live Shield popover and toggles preferences in liveShieldConfig', async () => {
    const fixture = TestBed.createComponent(App);
    const service = TestBed.inject(PsalmStageService);
    const host = fixture.nativeElement as HTMLElement;
    fixture.detectChanges();

    const shieldBtn = host.querySelector(
      '[data-testid="live-shield-settings-btn"]',
    ) as HTMLButtonElement;
    expect(shieldBtn).toBeTruthy();
    shieldBtn.click();
    fixture.detectChanges();

    const popover = host.querySelector('[data-testid="live-shield-popover"]');
    expect(popover).toBeTruthy();

    const initial = service.liveShieldConfig();
    expect(initial.fullscreen).toBe(true);
    expect(initial.isolate_foh_audio).toBe(true);
    expect(initial.exclusive_device_lock).toBe(true);
    expect(initial.mute_system_alerts).toBe(true);

    const toggleCheckbox = (testId: string) => {
      const input = host.querySelector(`[data-testid="${testId}"]`) as HTMLInputElement;
      expect(input).toBeTruthy();
      input.checked = !input.checked;
      input.dispatchEvent(new Event('change'));
      fixture.detectChanges();
    };

    toggleCheckbox('live-shield-opt-fullscreen');
    toggleCheckbox('live-shield-opt-isolate');
    toggleCheckbox('live-shield-opt-exclusive');
    toggleCheckbox('live-shield-opt-alerts');

    const updated = service.liveShieldConfig();
    expect(updated.fullscreen).toBe(false);
    expect(updated.isolate_foh_audio).toBe(false);
    expect(updated.exclusive_device_lock).toBe(false);
    expect(updated.mute_system_alerts).toBe(false);
  });

  it('enables Stereo Monitor in Loop Studio, supports Layer Blender, Save to Kit, and Sound Packs drawer', async () => {
    const fixture = TestBed.createComponent(App);
    const service = TestBed.inject(PsalmStageService);
    const host = fixture.nativeElement as HTMLElement;
    fixture.detectChanges();

    expect(service.snapshot().studio_stereo_monitor).toBe(false);

    // Navigate to Loop Studio -> Stereo Monitor turns ON automatically
    (host.querySelector('[data-testid="workspace-tab-loops"]') as HTMLButtonElement).click();
    await Promise.resolve();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(service.snapshot().studio_stereo_monitor).toBe(true);
    const monitorBtn = host.querySelector(
      '[data-testid="loop-studio-stereo-monitor-btn"]',
    ) as HTMLButtonElement;
    expect(monitorBtn).toBeTruthy();
    expect(monitorBtn.textContent).toContain('Stereo Monitor: L/R');

    // Manual toggle switches between Stereo Monitor L/R and Stage Split
    monitorBtn.click();
    fixture.detectChanges();
    expect(service.snapshot().studio_stereo_monitor).toBe(false);
    expect(monitorBtn.textContent).toContain('Stage Split');
    monitorBtn.click();
    fixture.detectChanges();
    expect(service.snapshot().studio_stereo_monitor).toBe(true);

    // Open Claps Sound Editor and verify Width slider, Layer Blender & Save to Kit
    const clapsMoreBtn = host.querySelector(
      '[data-testid="loop-rack-more-Claps"]',
    ) as HTMLButtonElement;
    expect(clapsMoreBtn).toBeTruthy();
    clapsMoreBtn.click();
    fixture.detectChanges();

    expect(host.querySelector('[data-testid="inst-sound-width-slider-Claps"]')).toBeTruthy();
    expect(host.querySelector('[data-testid="inst-sound-layers-panel-Claps"]')).toBeTruthy();
    expect(host.querySelector('[data-testid="inst-sound-kit-variant-select-Claps"]')).toBeTruthy();
    expect(host.querySelector('[data-testid="inst-sound-install-kit-btn-Claps"]')).toBeTruthy();

    // Add a layer and audition blend
    const addLayerBtn = host.querySelector(
      '[data-testid="inst-sound-add-layer-btn-Claps"]',
    ) as HTMLButtonElement;
    addLayerBtn.click();
    fixture.detectChanges();
    const auditionBtn = host.querySelector(
      '[data-testid="inst-sound-audition-blend-btn-Claps"]',
    ) as HTMLButtonElement;
    expect(auditionBtn).toBeTruthy();

    // Save to Kit promotes current sound to the selected kit variant
    const installBtn = host.querySelector(
      '[data-testid="inst-sound-install-kit-btn-Claps"]',
    ) as HTMLButtonElement;
    installBtn.click();
    await Promise.resolve();
    await fixture.whenStable();
    fixture.detectChanges();

    // Open Sound Packs drawer & switch tabs
    const packsBtn = host.querySelector(
      '[data-testid="loop-studio-sound-packs-btn"]',
    ) as HTMLButtonElement;
    packsBtn.click();
    fixture.detectChanges();
    expect(host.querySelector('[data-testid="loop-sound-packs-drawer"]')).toBeTruthy();
    expect(host.querySelector('[data-testid="sound-pack-export-btn"]')).toBeTruthy();
    (host.querySelector('[data-testid="sound-packs-tab-import"]') as HTMLButtonElement).click();
    fixture.detectChanges();
    expect(host.querySelector('[data-testid="sound-pack-import-btn"]')).toBeTruthy();

    // Leaving Loop Studio restores Live Stage routing (studio_stereo_monitor -> false)
    const liveStageBtn = Array.from(host.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'Live Stage',
    ) as HTMLButtonElement;
    expect(liveStageBtn).toBeTruthy();
    liveStageBtn.click();
    await Promise.resolve();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(service.snapshot().studio_stereo_monitor).toBe(false);
  });

  it('dismisses Create New Loop dialog with Escape, outside click, and close button, and supports Cmd+Z Undo/Redo in Loop Studio and Live Stage', async () => {
    const fixture = TestBed.createComponent(App);
    const service = TestBed.inject(PsalmStageService);
    const host = fixture.nativeElement as HTMLElement;
    fixture.detectChanges();

    // --- 1. Live Stage Setlist Undo/Redo & Esc dismissal ---
    const initialName = service.snapshot().setlist_name;
    await service.sendCommand({ type: 'SetSetlistName', payload: 'Renamed Sunday Set' });
    fixture.detectChanges();
    expect(service.snapshot().setlist_name).toBe('Renamed Sunday Set');
    expect(service.canUndoSetlist()).toBe(true);

    // Cmd+Z on Live Stage restores previous setlist name
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', metaKey: true, bubbles: true }));
    await Promise.resolve();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(service.snapshot().setlist_name).toBe(initialName);
    expect(service.canRedoSetlist()).toBe(true);

    // Cmd+Shift+Z redoes the rename
    window.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'z', metaKey: true, shiftKey: true, bubbles: true }),
    );
    await Promise.resolve();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(service.snapshot().setlist_name).toBe('Renamed Sunday Set');

    // Compact Undo button on Live Stage restores again
    (host.querySelector('[data-testid="live-undo-setlist-btn"]') as HTMLButtonElement).click();
    await Promise.resolve();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(service.snapshot().setlist_name).toBe(initialName);

    // Esc dismisses Live Stage New Setlist drawer
    (host.querySelector('[data-testid="live-new-setlist-btn"]') as HTMLButtonElement).click();
    fixture.detectChanges();
    expect(host.querySelector('[data-testid="live-new-setlist-drawer"]')).toBeTruthy();
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    fixture.detectChanges();
    expect(host.querySelector('[data-testid="live-new-setlist-drawer"]')).toBeNull();

    // --- 2. Loop Studio Create New Loop dismissal (Esc, outside click, × button) ---
    (host.querySelector('[data-testid="workspace-tab-loops"]') as HTMLButtonElement).click();
    await Promise.resolve();
    await fixture.whenStable();
    fixture.detectChanges();

    const newLoopBtn = host.querySelector('[data-testid="loop-new-blank-btn"]') as HTMLButtonElement;
    newLoopBtn.click();
    fixture.detectChanges();
    const nameInput = host.querySelector('[data-testid="loop-new-name-input"]') as HTMLInputElement;
    expect(nameInput).toBeTruthy();
    nameInput.value = 'Draft To Discard';
    nameInput.dispatchEvent(new Event('input'));
    fixture.detectChanges();

    // Escape even while focused inside input dismisses & clears draft
    nameInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    fixture.detectChanges();
    expect(host.querySelector('[data-testid="loop-studio-new-loop-drawer"]')).toBeNull();

    // Reopen and dismiss via outside click (document mousedown)
    newLoopBtn.click();
    fixture.detectChanges();
    expect(host.querySelector('[data-testid="loop-studio-new-loop-drawer"]')).toBeTruthy();
    document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    fixture.detectChanges();
    expect(host.querySelector('[data-testid="loop-studio-new-loop-drawer"]')).toBeNull();

    // Reopen and dismiss via × close button
    newLoopBtn.click();
    fixture.detectChanges();
    (host.querySelector('[data-testid="loop-new-close-btn"]') as HTMLButtonElement).click();
    fixture.detectChanges();
    expect(host.querySelector('[data-testid="loop-studio-new-loop-drawer"]')).toBeNull();

    // --- 3. Loop Studio Cmd+Z / Cmd+Shift+Z Undo/Redo ---
    const beforeHits = service.snapshot().percussion_custom_pattern?.hits.length ?? 0;
    const pad0 = host.querySelector('[data-testid="loop-pad-Kick-0"]') as HTMLButtonElement;
    expect(pad0).toBeTruthy();
    pad0.click();
    fixture.detectChanges();
    const afterHits = service.snapshot().percussion_custom_pattern?.hits.length ?? 0;
    expect(afterHits).not.toBe(beforeHits);

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', metaKey: true, bubbles: true }));
    fixture.detectChanges();
    expect(service.snapshot().percussion_custom_pattern?.hits.length ?? 0).toBe(beforeHits);

    window.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'z', metaKey: true, shiftKey: true, bubbles: true }),
    );
    fixture.detectChanges();
    expect(service.snapshot().percussion_custom_pattern?.hits.length ?? 0).toBe(afterHits);
  });

  it('never clones a duplicate DrumLoopSession when saving from Live Stage or changing only tempo on a setlist slot', async () => {
    const fixture = TestBed.createComponent(App);
    const service = TestBed.inject(PsalmStageService);
    const host = fixture.nativeElement as HTMLElement;
    fixture.detectChanges();

    const baseSession = {
      id: 'alujo-copy',
      name: 'Alujo',
      style: 'Worship44' as const,
      bpm: 135,
      time_signature: [4, 4] as [number, number],
      active_instruments: ['Kick' as const, 'Claps' as const],
      room_mix: 0.24,
      loop_switch_timing: 'Instant' as const,
      loop_transition_accent: true,
      channels: service.snapshot().percussion_channels.map((c) => ({ ...c })),
      sections: [
        {
          id: 'groove',
          name: 'Groove',
          intensity: 'Medium' as const,
          gain_scale: 0.9,
          custom_pattern: {
            id: 'alujo-copy-groove',
            name: 'Alujo',
            steps_per_bar: 16 as const,
            bars_in_cycle: 1 as const,
            swing: 0.06,
            is_compound: false,
            time_signature: [4, 4] as [number, number],
            hits: [
              {
                step: 0,
                instrument: 'Kick' as const,
                velocity: 0.9,
                variant: 'Standard' as const,
                min_intensity: 'Low' as const,
              },
            ],
          },
        },
      ],
    };

    await service.saveDrumLoopSession(baseSession);
    await service.sendCommand({ type: 'ApplyDrumLoopSession', payload: baseSession });
    fixture.detectChanges();
    expect(service.drumLoopSessions().filter((s) => s.name === 'Alujo').length).toBe(1);
    expect(service.snapshot().active_loop_session_id).toBe('alujo-copy');

    // 1. Open Loop Studio from top nav and click Save Changes -> overwrites alujo-copy, zero duplicates!
    (host.querySelector('[data-testid="workspace-tab-loops"]') as HTMLButtonElement).click();
    await Promise.resolve();
    await fixture.whenStable();
    fixture.detectChanges();

    (host.querySelector('[data-testid="loop-studio-save-btn"]') as HTMLButtonElement).click();
    await Promise.resolve();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(service.drumLoopSessions().filter((s) => s.name === 'Alujo').length).toBe(1);
    expect(service.drumLoopSessions().find((s) => s.id === 'alujo-copy')?.bpm).toBe(135);

    // 2. Add a setlist slot using Alujo, edit ONLY tempo in Loop Studio target-slot mode, Save & Attach
    const liveBtn = Array.from(host.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'Live Stage',
    ) as HTMLButtonElement;
    liveBtn.click();
    await Promise.resolve();
    await fixture.whenStable();
    fixture.detectChanges();

    await service.sendCommand({
      type: 'AddStandaloneSetlistSlot',
      payload: {
        slot_kind: 'PercussionGroove',
        title: 'Undignified',
        key: 'Ab',
        bpm: 135,
        time_signature: [4, 4],
        percussion_lock: {
          mode: 'PercussionOnly',
          style: 'Worship44',
          intensity: 'Medium',
          gain: 0.9,
          iem_send: 0,
          follow_sections: true,
          room_mix: 0.24,
          channels: baseSession.channels,
          loop_sections: baseSession.sections,
          active_loop_section_id: 'groove',
          loop_switch_timing: 'Instant',
          loop_transition_accent: true,
          loop_session_id: 'alujo-copy',
          loop_session_name: 'Alujo',
        },
      },
    });
    await service.sendCommand({ type: 'SelectSetlistSlot', payload: 0 });
    fixture.detectChanges();

    // Enter Setlist Studio and click Edit Loop on slot 0
    const studioBtn = Array.from(host.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'Setlist Studio',
    ) as HTMLButtonElement;
    studioBtn.click();
    await Promise.resolve();
    await fixture.whenStable();
    fixture.detectChanges();

    const editLoopBtn = Array.from(host.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'Edit Loop',
    ) as HTMLButtonElement;
    expect(editLoopBtn).toBeTruthy();
    editLoopBtn.click();
    await Promise.resolve();
    await fixture.whenStable();
    fixture.detectChanges();

    // Change only the audition BPM (e.g. via + button or service) and Save & Attach
    service.loopStudioTransport()?.setBpm(100);
    fixture.detectChanges();
    (host.querySelector('[data-testid="loop-attach-to-slot-btn"]') as HTMLButtonElement).click();
    await Promise.resolve();
    await fixture.whenStable();
    fixture.detectChanges();

    // Shared loop MUST remain unique AND keep its original 135 BPM default!
    const alujoSessions = service.drumLoopSessions().filter((s) => s.name === 'Alujo');
    expect(alujoSessions.length).toBe(1);
    expect(alujoSessions[0].id).toBe('alujo-copy');
    expect(alujoSessions[0].bpm).toBe(135);
    // Setlist slot gets the 100 BPM override!
    expect(service.snapshot().setlist_items[0].effective_bpm).toBe(100);
  });

  it('fits all 4 bars cleanly in Loop Studio with bar rulers and smart sidebar auto-collapse', async () => {
    const fixture = TestBed.createComponent(App);
    await fixture.whenStable();
    fixture.detectChanges();

    const host = fixture.nativeElement as HTMLElement;
    (host.querySelector('[data-testid="workspace-tab-loops"]') as HTMLButtonElement).click();
    await fixture.whenStable();
    fixture.detectChanges();

    (host.querySelector('[data-testid="loop-cycle-bars-4"]') as HTMLButtonElement).click();
    fixture.detectChanges();

    // Initially single-bar view: sidebar open, standard fit mode
    expect(host.querySelector('[data-testid="loop-library-sidebar"]')).toBeTruthy();
    const grid = host.querySelector('[data-testid="loop-sequencer-grid"]') as HTMLElement;
    expect(grid.getAttribute('data-fit-mode')).toBe('standard');

    // Switch to All 4B: compact-all mode, 4 bar rulers, 64 Kick pads, sidebar auto-collapsed
    (host.querySelector('[data-testid="loop-bar-tab-all"]') as HTMLButtonElement).click();
    fixture.detectChanges();

    expect(grid.getAttribute('data-fit-mode')).toBe('compact-all');
    expect(host.querySelector('[data-testid="loop-library-sidebar"]')).toBeNull();
    for (let b = 0; b < 4; b++) {
      expect(host.querySelector(`[data-testid="loop-bar-ruler-${b}"]`)).toBeTruthy();
    }
    for (let step = 0; step < 64; step++) {
      expect(host.querySelector(`[data-testid="loop-pad-Kick-${step}"]`)).toBeTruthy();
    }

    // Click Bar 3 ruler to zoom into Bar 3 -> standard mode & sidebar auto-restored
    (host.querySelector('[data-testid="loop-bar-ruler-2"]') as HTMLButtonElement).click();
    fixture.detectChanges();

    expect(grid.getAttribute('data-fit-mode')).toBe('standard');
    expect(host.querySelector('[data-testid="loop-library-sidebar"]')).toBeTruthy();
    expect(
      (host.querySelector('[data-testid="loop-bar-tab-2"]') as HTMLButtonElement).className,
    ).toContain('border-amber-400');

    // Switch to All 4B again, then manually reopen sidebar -> manual choice persists on bar switch
    (host.querySelector('[data-testid="loop-bar-tab-all"]') as HTMLButtonElement).click();
    fixture.detectChanges();
    expect(host.querySelector('[data-testid="loop-library-sidebar"]')).toBeNull();

    (host.querySelector('[data-testid="loop-toggle-sidebar-btn"]') as HTMLButtonElement).click();
    fixture.detectChanges();
    expect(host.querySelector('[data-testid="loop-library-sidebar"]')).toBeTruthy();

    (host.querySelector('[data-testid="loop-bar-tab-0"]') as HTMLButtonElement).click();
    fixture.detectChanges();
    expect(host.querySelector('[data-testid="loop-library-sidebar"]')).toBeTruthy();
  });

  it('keeps drone pad off when ambient_pad_enabled is false even with a stored pad_lock', async () => {
    const fixture = TestBed.createComponent(App);
    const service = TestBed.inject(PsalmStageService);
    await fixture.whenStable();
    fixture.detectChanges();

    await service.sendCommand({
      type: 'LoadSetlist',
      payload: {
        id: 'pad-off-repro',
        name: 'Pad Off Repro',
        items: [
          {
            song_id: 'worship-1',
            title: 'Your Presence Is Heaven to Me',
            original_key: 'G',
            base_bpm: 70,
            key_shift_semitones: 0,
            transition_mode: 'Manual',
            crossfade_sec: 2.0,
            ambient_pad_enabled: true,
            slot_kind: 'PercussionGroove',
            time_signature: [4, 4],
            pad_lock: {
              enabled: true,
              gain: 0.45,
              preset_id: 'melodic-horizon',
              preset_name: 'Melodic Horizon',
              brightness: 0.66,
              shimmer: 0.54,
              pan: 0,
              layers: [
                {
                  enabled: true,
                  archetype: 'WarmAnalog',
                  register: 'Low',
                  tonality: 'OpenFifth',
                  gain: 0.58,
                },
              ],
            },
          },
        ],
      },
    });

    await service.sendCommand({ type: 'SelectSetlistSlot', payload: 0 });
    expect(service.snapshot().pad_enabled).toBe(true);

    // Toggle pad off on the slot -> live pad turns off and pad_lock.enabled syncs to false
    await service.sendCommand({
      type: 'UpdateSetlistSlotConfig',
      payload: { slot: 0, ambient_pad_enabled: false },
    });
    expect(service.snapshot().pad_enabled).toBe(false);
    expect(service.snapshot().setlist_items[0].ambient_pad_enabled).toBe(false);
    expect(service.snapshot().setlist_items[0].pad_lock?.enabled).toBe(false);

    // Re-select and press Play -> pad stays off
    await service.sendCommand({ type: 'SelectSetlistSlot', payload: 0 });
    await service.sendCommand({ type: 'Play' });
    expect(service.snapshot().pad_enabled).toBe(false);
  });
});
