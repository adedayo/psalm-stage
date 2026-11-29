import type {
  CustomPatternHit,
  CustomPercussionPattern,
  GrooveIntensity,
  HitVariant,
  PercussionInstrument,
} from './engine.models';

export type BarCycleLength = 1 | 2 | 4;

export type TimeSignatureTuple = [number, number];

export type GridSubdivisionKind = 'eighth' | 'sixteenth' | 'triplet';

export interface TimeSignatureOption {
  value: string;
  label: string;
  tuple: TimeSignatureTuple;
  group: 'Common' | 'Compound' | 'Odd';
}

export const LOOP_TIME_SIGNATURE_OPTIONS: TimeSignatureOption[] = [
  { value: '4/4', label: '4/4', tuple: [4, 4], group: 'Common' },
  { value: '3/4', label: '3/4', tuple: [3, 4], group: 'Common' },
  { value: '2/4', label: '2/4', tuple: [2, 4], group: 'Common' },
  { value: '6/8', label: '6/8', tuple: [6, 8], group: 'Compound' },
  { value: '12/8', label: '12/8', tuple: [12, 8], group: 'Compound' },
  { value: '9/8', label: '9/8', tuple: [9, 8], group: 'Compound' },
  { value: '5/4', label: '5/4', tuple: [5, 4], group: 'Odd' },
  { value: '7/8', label: '7/8', tuple: [7, 8], group: 'Odd' },
  { value: '6/4', label: '6/4', tuple: [6, 4], group: 'Odd' },
];

export interface GridSubdivisionOption {
  stepsPerBar: number;
  label: string;
  shortLabel: string;
  stepsPerBeat: number;
  isCompound: boolean;
  subdivisionKind: GridSubdivisionKind;
}

export interface BeatColumnMeta {
  beatStart: boolean;
  majorBeatStart: boolean;
  beatNumber: number | null;
}

export type BarQuickPreset =
  | 'four-on-floor'
  | '16th-shaker'
  | 'backbeat-claps'
  | 'offbeat-tambourine';

/** Sanitizes a human-readable loop title into a stable filesystem slug ID. */
export function sanitizeLoopId(name: string): string {
  return (
    name
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '') || 'custom-loop'
  );
}

/** Formats a `[numerator, denominator]` tuple into a display string (e.g. `3/4`). */
export function formatTimeSignature(ts: TimeSignatureTuple): string {
  return `${clampNumerator(ts[0])}/${sanitizeDenominator(ts[1])}`;
}

/** Parses `N/D` strings into a valid clamped `[numerator, denominator]` tuple. */
export function parseTimeSignature(
  raw: string | null | undefined,
  fallback: TimeSignatureTuple = [4, 4],
): TimeSignatureTuple {
  const parts = String(raw ?? '')
    .trim()
    .split('/');
  if (parts.length !== 2) {
    return [clampNumerator(fallback[0]), sanitizeDenominator(fallback[1])];
  }
  const num = Number(parts[0]);
  const den = Number(parts[1]);
  if (!Number.isFinite(num) || !Number.isFinite(den)) {
    return [clampNumerator(fallback[0]), sanitizeDenominator(fallback[1])];
  }
  return [clampNumerator(num), sanitizeDenominator(den)];
}

/** Returns true when a time signature groups beat subdivisions in threes (6/8, 9/8, 12/8). */
export function isCompoundTimeSignature(ts: TimeSignatureTuple): boolean {
  return sanitizeDenominator(ts[1]) === 8 && clampNumerator(ts[0]) % 3 === 0;
}

/** Resolves a pattern's explicit or legacy inferred time signature tuple. */
export function resolvePatternTimeSignature(
  pattern: Pick<CustomPercussionPattern, 'time_signature' | 'steps_per_bar' | 'is_compound'>,
): TimeSignatureTuple {
  if (Array.isArray(pattern.time_signature) && pattern.time_signature.length === 2) {
    const [num, den] = pattern.time_signature;
    if (Number.isFinite(num) && Number.isFinite(den)) {
      return [clampNumerator(num), sanitizeDenominator(den)];
    }
  }
  const spb = Math.round(pattern.steps_per_bar || 16);
  if (spb === 24 && pattern.is_compound) return [12, 8];
  if (pattern.is_compound) return [6, 8];
  if (spb === 20) return [5, 4];
  if (spb === 14 || spb === 7) return [7, 8];
  return [4, 4];
}

/** Returns valid step-grid subdivision presets for a given time signature. */
export function getGridOptionsForTimeSignature(ts: TimeSignatureTuple): GridSubdivisionOption[] {
  const num = clampNumerator(ts[0]);
  const den = sanitizeDenominator(ts[1]);
  const compound = isCompoundTimeSignature([num, den]);
  const opts: GridSubdivisionOption[] = [];

  const pushIfValid = (
    stepsPerBar: number,
    labelPrefix: string,
    shortPrefix: string,
    stepsPerBeat: number,
    isCompound: boolean,
    subdivisionKind: GridSubdivisionKind,
  ): void => {
    if (stepsPerBar < 4 || stepsPerBar > 32) return;
    if (opts.some((o) => o.stepsPerBar === stepsPerBar && o.subdivisionKind === subdivisionKind)) {
      return;
    }
    opts.push({
      stepsPerBar,
      label: `${labelPrefix} (${stepsPerBar} Steps)`,
      shortLabel: `${shortPrefix} (${stepsPerBar})`,
      stepsPerBeat,
      isCompound,
      subdivisionKind,
    });
  };

  if (den === 4) {
    pushIfValid(num * 2, '8th Notes', '8th', 2, false, 'eighth');
    pushIfValid(num * 4, '16th Notes', '16th', 4, false, 'sixteenth');
    pushIfValid(num * 3, 'Triplets', 'Triplets', 3, true, 'triplet');
  } else if (den === 8) {
    pushIfValid(num, '8th Notes', '8th', 1, compound, 'eighth');
    pushIfValid(num * 2, '16th Notes', '16th', 2, compound, 'sixteenth');
  } else if (den === 2) {
    pushIfValid(num * 4, '8th Notes', '8th', 4, false, 'eighth');
    pushIfValid(num * 8, '16th Notes', '16th', 8, false, 'sixteenth');
  } else {
    pushIfValid(num, '16th Notes', '16th', 1, false, 'sixteenth');
    pushIfValid(num * 2, '32nd Notes', '32nd', 2, false, 'sixteenth');
  }

  if (opts.length === 0) {
    const clamped = Math.max(4, Math.min(32, num * 2));
    opts.push({
      stepsPerBar: clamped,
      label: `16th Notes (${clamped} Steps)`,
      shortLabel: `16th (${clamped})`,
      stepsPerBeat: Math.max(1, Math.round(clamped / num)),
      isCompound: compound,
      subdivisionKind: 'sixteenth',
    });
  }

  return opts;
}

/** Picks the best matching subdivision option for a time signature (defaulting to `'sixteenth'`). */
export function getDefaultGridOptionForTimeSignature(
  ts: TimeSignatureTuple,
  preferredKind?: GridSubdivisionKind,
): GridSubdivisionOption {
  const opts = getGridOptionsForTimeSignature(ts);
  if (preferredKind) {
    const matched = opts.find((o) => o.subdivisionKind === preferredKind);
    if (matched) return matched;
  }
  return opts.find((o) => o.subdivisionKind === 'sixteenth') ?? opts[opts.length - 1];
}

/** Computes beat header and border metadata for a single step column within a bar. */
export function getBeatColumnMeta(
  ts: TimeSignatureTuple,
  stepsPerBar: number,
  localStep: number,
): BeatColumnMeta {
  const beats = clampNumerator(ts[0]);
  const spb = Math.max(4, Math.min(32, Math.round(stepsPerBar || 16)));
  const stepsPerBeat =
    spb % beats === 0 ? Math.max(1, spb / beats) : Math.max(1, Math.round(spb / beats));
  const beatStart = localStep % stepsPerBeat === 0;
  const rawBeatNumber = beatStart ? Math.floor(localStep / stepsPerBeat) + 1 : null;
  const beatNumber = rawBeatNumber !== null && rawBeatNumber <= beats ? rawBeatNumber : null;
  const validBeatStart = beatNumber !== null;
  const majorBeatStart =
    validBeatStart &&
    (isCompoundTimeSignature(ts) ? (beatNumber - 1) % 3 === 0 : true);
  return {
    beatStart: validBeatStart,
    majorBeatStart,
    beatNumber,
  };
}

/** Clones a CustomPercussionPattern deeply so edits never mutate shared state. */
export function cloneCustomPattern(pattern: CustomPercussionPattern): CustomPercussionPattern {
  return {
    ...pattern,
    time_signature: pattern.time_signature
      ? ([...pattern.time_signature] as [number, number])
      : undefined,
    hits: pattern.hits.map((h) => ({ ...h })),
  };
}

/** Normalizes, sorts, and deduplicates hits within a pattern's bar/step bounds. */
export function normalizePattern(pattern: CustomPercussionPattern): CustomPercussionPattern {
  const ts = resolvePatternTimeSignature(pattern);
  const spb = Math.max(4, Math.min(32, Math.round(pattern.steps_per_bar || 16)));
  const bars = Math.max(1, Math.min(4, Math.round(pattern.bars_in_cycle || 1)));
  const maxStep = spb * bars;
  const seen = new Set<string>();
  const hits: CustomPatternHit[] = [];

  for (const h of pattern.hits) {
    if (h.step < 0 || h.step >= maxStep) continue;
    const key = `${h.step}:${h.instrument}`;
    if (seen.has(key)) continue;
    seen.add(key);
    hits.push({
      ...h,
      velocity: Math.max(0.05, Math.min(1.0, h.velocity)),
    });
  }

  hits.sort((a, b) =>
    a.step !== b.step ? a.step - b.step : a.instrument.localeCompare(b.instrument),
  );

  const isTripletQuarterMeter = ts[1] === 4 && spb === ts[0] * 3;
  const isCompound = isCompoundTimeSignature(ts) || isTripletQuarterMeter;

  return {
    ...pattern,
    steps_per_bar: spb,
    bars_in_cycle: bars,
    swing: Math.max(0, Math.min(0.35, pattern.swing)),
    is_compound: isCompound,
    time_signature: ts,
    hits,
  };
}

/** Rescales existing bar hits proportionally when changing grid subdivision (`4..32` steps/bar). */
export function rescalePatternGrid(
  pattern: CustomPercussionPattern,
  newStepsPerBar: number,
): CustomPercussionPattern {
  const ts = resolvePatternTimeSignature(pattern);
  const spb = Math.max(4, Math.min(32, Math.round(newStepsPerBar || 16)));
  const oldSpb = Math.max(4, Math.min(32, Math.round(pattern.steps_per_bar || 16)));
  if (spb === oldSpb) {
    return normalizePattern({
      ...pattern,
      steps_per_bar: spb,
      time_signature: ts,
    });
  }
  const scaledHits: CustomPatternHit[] = pattern.hits.map((h) => {
    const bar = Math.floor(h.step / oldSpb);
    const local = h.step % oldSpb;
    const scaledLocal = Math.min(spb - 1, Math.round((local / oldSpb) * spb));
    return {
      ...h,
      step: bar * spb + scaledLocal,
    };
  });
  return normalizePattern({
    ...pattern,
    steps_per_bar: spb,
    time_signature: ts,
    hits: scaledHits,
  });
}

/**
 * Re-meters a loop pattern to a new time signature, picking a matching grid subdivision
 * and preserving beat positions across bars (or proportionally rescaling when denominator/subdivision changes).
 */
export function changePatternTimeSignature(
  pattern: CustomPercussionPattern,
  nextTimeSig: TimeSignatureTuple,
): CustomPercussionPattern {
  const oldTs = resolvePatternTimeSignature(pattern);
  const nextTs: TimeSignatureTuple = [
    clampNumerator(nextTimeSig[0]),
    sanitizeDenominator(nextTimeSig[1]),
  ];
  const oldSpb = Math.max(4, Math.min(32, Math.round(pattern.steps_per_bar || 16)));
  const oldOptions = getGridOptionsForTimeSignature(oldTs);
  const currentOption = oldOptions.find((o) => o.stepsPerBar === oldSpb);
  const preferredKind: GridSubdivisionKind = currentOption?.subdivisionKind ?? 'sixteenth';
  const target = getDefaultGridOptionForTimeSignature(nextTs, preferredKind);

  if (oldTs[0] === nextTs[0] && oldTs[1] === nextTs[1] && oldSpb === target.stepsPerBar) {
    return normalizePattern({
      ...pattern,
      time_signature: nextTs,
      steps_per_bar: target.stepsPerBar,
      is_compound: target.isCompound,
    });
  }

  const oldStepsPerBeat =
    oldSpb % oldTs[0] === 0 ? Math.max(1, oldSpb / oldTs[0]) : Math.max(1, Math.round(oldSpb / oldTs[0]));
  const nextHits: CustomPatternHit[] = [];

  if (oldTs[1] === nextTs[1] && target.stepsPerBeat === oldStepsPerBeat) {
    // Same beat value and subdivision depth (e.g. 4/4 <-> 3/4 <-> 5/4 or 6/8 <-> 12/8 <-> 7/8):
    // preserve exact beat/subdivision offsets and drop trailing steps beyond the new bar length.
    for (const h of pattern.hits) {
      const bar = Math.floor(h.step / oldSpb);
      const local = h.step % oldSpb;
      if (local < target.stepsPerBar) {
        nextHits.push({
          ...h,
          step: bar * target.stepsPerBar + local,
        });
      }
    }
  } else {
    for (const h of pattern.hits) {
      const bar = Math.floor(h.step / oldSpb);
      const local = h.step % oldSpb;
      const scaledLocal = Math.min(
        target.stepsPerBar - 1,
        Math.round((local / oldSpb) * target.stepsPerBar),
      );
      nextHits.push({
        ...h,
        step: bar * target.stepsPerBar + scaledLocal,
      });
    }
  }

  return normalizePattern({
    ...pattern,
    time_signature: nextTs,
    steps_per_bar: target.stepsPerBar,
    is_compound: target.isCompound,
    hits: nextHits,
  });
}

/**
 * Expands or trims a pattern to 1, 2, or 4 bars.
 * When expanding, earlier bar grooves repeat into newly added bars so every bar starts full.
 */
export function expandPatternBars(
  pattern: CustomPercussionPattern,
  targetBars: number,
): CustomPercussionPattern {
  const clamped = Math.max(1, Math.min(4, Math.round(targetBars || 1)));
  const normalized = normalizePattern(pattern);
  const spb = normalized.steps_per_bar;
  const oldTotal = spb * normalized.bars_in_cycle;
  const newTotal = spb * clamped;

  if (clamped <= normalized.bars_in_cycle) {
    return {
      ...normalized,
      bars_in_cycle: clamped,
      hits: normalized.hits.filter((h) => h.step < newTotal),
    };
  }

  const hits: CustomPatternHit[] = normalized.hits.map((h) => ({ ...h }));
  for (let bar = normalized.bars_in_cycle; bar < clamped; bar++) {
    const destOffset = bar * spb;
    const srcOffset = (bar % normalized.bars_in_cycle) * spb;
    for (const h of normalized.hits) {
      if (h.step >= srcOffset && h.step < srcOffset + spb && srcOffset < oldTotal) {
        hits.push({
          ...h,
          step: destOffset + (h.step - srcOffset),
        });
      }
    }
  }

  return normalizePattern({
    ...normalized,
    bars_in_cycle: clamped,
    hits,
  });
}

/** Copies all hits from `fromBar` into `toBar` (0-indexed), replacing existing hits in `toBar`. */
export function copyBarHits(
  pattern: CustomPercussionPattern,
  fromBar: number,
  toBar: number,
): CustomPercussionPattern {
  const normalized = normalizePattern(pattern);
  const spb = normalized.steps_per_bar;
  if (
    fromBar < 0 ||
    toBar < 0 ||
    fromBar >= normalized.bars_in_cycle ||
    toBar >= normalized.bars_in_cycle ||
    fromBar === toBar
  ) {
    return normalized;
  }

  const srcStart = fromBar * spb;
  const srcEnd = srcStart + spb;
  const dstStart = toBar * spb;
  const dstEnd = dstStart + spb;

  const kept = normalized.hits.filter((h) => h.step < dstStart || h.step >= dstEnd);
  const copied = normalized.hits
    .filter((h) => h.step >= srcStart && h.step < srcEnd)
    .map((h) => ({ ...h, step: dstStart + (h.step - srcStart) }));

  return normalizePattern({
    ...normalized,
    hits: [...kept, ...copied],
  });
}

/** Replicates Bar 1 (index 0) across every subsequent bar in the cycle. */
export function copyBarOneToAllBars(pattern: CustomPercussionPattern): CustomPercussionPattern {
  let next = normalizePattern(pattern);
  for (let bar = 1; bar < next.bars_in_cycle; bar++) {
    next = copyBarHits(next, 0, bar);
  }
  return next;
}

/** Clears all hits within `barIndex` (0-indexed). */
export function clearBarHits(
  pattern: CustomPercussionPattern,
  barIndex: number,
): CustomPercussionPattern {
  const normalized = normalizePattern(pattern);
  const spb = normalized.steps_per_bar;
  const start = barIndex * spb;
  const end = start + spb;
  return {
    ...normalized,
    hits: normalized.hits.filter((h) => h.step < start || h.step >= end),
  };
}

/** Adds an expressive turnaround drum/percussion fill on the final beat of `barIndex`. */
export function applyTurnaroundFillToBar(
  pattern: CustomPercussionPattern,
  barIndex: number,
): CustomPercussionPattern {
  const normalized = normalizePattern(pattern);
  if (barIndex < 0 || barIndex >= normalized.bars_in_cycle) return normalized;

  const ts = resolvePatternTimeSignature(normalized);
  const spb = normalized.steps_per_bar;
  const beats = ts[0];
  const stepsPerBeat =
    spb % beats === 0 ? Math.max(1, spb / beats) : Math.max(1, Math.round(spb / beats));
  const desiredFill = isCompoundTimeSignature(ts) ? stepsPerBeat * 3 : stepsPerBeat;
  const fillLength = Math.max(2, Math.min(spb, Math.min(6, desiredFill)));
  const barStart = barIndex * spb;
  const fillStart = barStart + spb - fillLength;
  const fillEnd = barStart + spb;

  // Preserve kick foundation while replacing snare/hand-drums/claps/tambourine in the fill window
  const fillInstruments = new Set<PercussionInstrument>([
    'Snare',
    'HandDrums',
    'Claps',
    'Tambourine',
  ]);
  const kept = normalized.hits.filter(
    (h) => !(h.step >= fillStart && h.step < fillEnd && fillInstruments.has(h.instrument)),
  );

  const mkHit = (
    localOffset: number,
    instrument: PercussionInstrument,
    variant: HitVariant,
    velocity: number,
    min_intensity: GrooveIntensity = 'Low',
  ): CustomPatternHit => ({
    step: fillStart + Math.min(fillLength - 1, Math.max(0, localOffset)),
    instrument,
    variant,
    velocity,
    min_intensity,
  });

  const fillHits: CustomPatternHit[] =
    fillLength === 2
      ? [
          mkHit(0, 'HandDrums', 'Accent', 0.88, 'Low'),
          mkHit(1, 'Snare', 'Accent', 0.95, 'Low'),
          mkHit(1, 'Claps', 'Accent', 0.86, 'Medium'),
        ]
      : fillLength === 3
        ? [
            mkHit(0, 'HandDrums', 'Accent', 0.9, 'Low'),
            mkHit(1, 'Snare', 'Soft', 0.72, 'Low'),
            mkHit(2, 'Snare', 'Accent', 0.96, 'Low'),
            mkHit(2, 'Tambourine', 'Accent', 0.88, 'Medium'),
            mkHit(2, 'Claps', 'Accent', 0.85, 'High'),
          ]
        : fillLength >= 5
          ? [
              mkHit(0, 'Snare', 'Standard', 0.8, 'Low'),
              mkHit(1, 'HandDrums', 'Standard', 0.78, 'Low'),
              mkHit(2, 'HandDrums', 'Special', 0.86, 'Low'),
              mkHit(3, 'Snare', 'Soft', 0.74, 'Medium'),
              mkHit(fillLength - 2, 'Snare', 'Accent', 0.94, 'Low'),
              mkHit(fillLength - 1, 'Claps', 'Accent', 0.9, 'Low'),
              mkHit(fillLength - 1, 'Tambourine', 'Accent', 0.92, 'Medium'),
            ]
          : [
              mkHit(0, 'Snare', 'Standard', 0.82, 'Low'),
              mkHit(1, 'HandDrums', 'Standard', 0.78, 'Low'),
              mkHit(2, 'HandDrums', 'Special', 0.9, 'Low'),
              mkHit(3, 'Snare', 'Accent', 0.96, 'Low'),
              mkHit(3, 'Claps', 'Accent', 0.88, 'Medium'),
              mkHit(3, 'Tambourine', 'Accent', 0.92, 'Medium'),
            ];

  return normalizePattern({
    ...normalized,
    hits: [...kept, ...fillHits],
  });
}

/** Applies a single-click groove foundation or top-end layer to `barIndex`. */
export function applyBarGrooveQuickFill(
  pattern: CustomPercussionPattern,
  barIndex: number,
  preset: BarQuickPreset,
): CustomPercussionPattern {
  const normalized = normalizePattern(pattern);
  if (barIndex < 0 || barIndex >= normalized.bars_in_cycle) return normalized;

  const ts = resolvePatternTimeSignature(normalized);
  const spb = normalized.steps_per_bar;
  const beats = ts[0];
  const stepsPerBeat =
    spb % beats === 0 ? Math.max(1, spb / beats) : Math.max(1, Math.round(spb / beats));
  const compound = isCompoundTimeSignature(ts);
  const majorBeatSteps = compound ? stepsPerBeat * 3 : ts[1] === 8 ? stepsPerBeat * 2 : stepsPerBeat;
  const barStart = barIndex * spb;
  const barEnd = barStart + spb;

  let targetInstrument: PercussionInstrument;
  const added: CustomPatternHit[] = [];

  if (preset === 'four-on-floor') {
    targetInstrument = 'Kick';
    const interval = Math.max(1, majorBeatSteps);
    for (let s = 0; s < spb; s += interval) {
      added.push({
        step: barStart + s,
        instrument: 'Kick',
        velocity: s === 0 ? 0.96 : 0.88,
        variant: s === 0 ? 'Accent' : 'Standard',
        min_intensity: 'Low',
      });
    }
  } else if (preset === '16th-shaker') {
    targetInstrument = 'Shaker';
    const stepInc = stepsPerBeat >= 6 ? 2 : 1;
    const accentMod = Math.max(1, majorBeatSteps);
    for (let s = 0; s < spb; s += stepInc) {
      const onBeat = s % accentMod === 0;
      added.push({
        step: barStart + s,
        instrument: 'Shaker',
        velocity: onBeat ? 0.84 : s % 2 === 0 ? 0.7 : 0.56,
        variant: onBeat ? 'Accent' : 'Soft',
        min_intensity: s % 2 === 0 ? 'Low' : 'Medium',
      });
    }
  } else if (preset === 'backbeat-claps') {
    targetInstrument = 'Claps';
    if (compound) {
      for (let s = majorBeatSteps; s < spb; s += majorBeatSteps * 2) {
        added.push({
          step: barStart + s,
          instrument: 'Claps',
          velocity: 0.9,
          variant: 'Accent',
          min_intensity: 'Low',
        });
      }
    } else {
      for (let beat = 1; beat < beats; beat += 2) {
        const s = beat * stepsPerBeat;
        if (s < spb) {
          added.push({
            step: barStart + s,
            instrument: 'Claps',
            velocity: 0.9,
            variant: 'Accent',
            min_intensity: 'Low',
          });
        }
      }
    }
  } else {
    targetInstrument = 'Tambourine';
    const interval = Math.max(1, compound ? stepsPerBeat : majorBeatSteps);
    const halfOffset = Math.floor(interval / 2);
    for (let s = halfOffset; s < spb; s += interval) {
      added.push({
        step: barStart + s,
        instrument: 'Tambourine',
        velocity: 0.82,
        variant: 'Standard',
        min_intensity: 'Low',
      });
    }
    if (added.length === 0 && spb >= 2) {
      added.push({
        step: barStart + 1,
        instrument: 'Tambourine',
        velocity: 0.82,
        variant: 'Standard',
        min_intensity: 'Low',
      });
    }
  }

  const kept = normalized.hits.filter(
    (h) => !(h.step >= barStart && h.step < barEnd && h.instrument === targetInstrument),
  );
  return normalizePattern({
    ...normalized,
    hits: [...kept, ...added],
  });
}

function clampNumerator(num: number): number {
  if (!Number.isFinite(num)) return 4;
  return Math.max(2, Math.min(16, Math.round(num)));
}

function sanitizeDenominator(den: number): number {
  const rounded = Math.round(den);
  return rounded === 2 || rounded === 4 || rounded === 8 || rounded === 16 ? rounded : 4;
}
