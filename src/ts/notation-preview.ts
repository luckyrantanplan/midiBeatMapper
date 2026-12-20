import {
  Accidental,
  Articulation,
  Formatter,
  Renderer,
  Stave,
  StaveConnector,
  StaveNote,
  StaveTie,
  Tuplet,
  Voice,
} from "vexflow";
import {
  inferKeySignature,
  staffForPianoPitch,
  spellPitch,
  timeToBeatPosition,
} from "./music-theory.ts";
import type { BeatMarker, MidiNote } from "./types.ts";

export interface NotationFragment {
  sourceId: number;
  pitch: number;
  startPosition: number;
  endPosition: number;
  tieFromPrevious: boolean;
  tieToNext: boolean;
}

export interface NotationMeasure {
  startTime: number;
  endTime: number;
  startPosition: number;
  endPosition: number;
  numerator: number;
  fragments: NotationFragment[];
}

export interface NotationPreviewData {
  keySignature: string;
  keyLabel: string;
  keyFifths: number;
  denominator: number;
  subdivisionsPerBeat: number;
  measures: [NotationMeasure, NotationMeasure];
}

const VALID_DENOMINATORS = new Set([2, 4, 8, 16, 32]);
const VALID_SUBDIVISIONS = new Set([1, 2, 3, 4, 6, 8, 12]);
const SHARP_ORDER = ["F", "C", "G", "D", "A", "E", "B"];
const FLAT_ORDER = ["B", "E", "A", "D", "G", "C", "F"];
const LETTER_INDEX: Record<string, number> = {
  C: 0,
  D: 1,
  E: 2,
  F: 3,
  G: 4,
  A: 5,
  B: 6,
};

/**
 * A note is marked staccato (note piquée) when its actual sounding gate time
 * is less than this fraction of its nominal metric duration on the beat grid.
 */
const STACCATO_GATE_RATIO = 0.55;

function uniqueSorted(values: number[]): number[] {
  return [...new Set(values)].sort((a, b) => a - b);
}

function measureNumerator(
  markers: BeatMarker[],
  startTime: number,
  endTime: number,
  fallback: number,
): number {
  const markerCount = uniqueSorted(
    markers
      .filter(
        (marker) =>
          Number.isFinite(marker.time) &&
          marker.time >= startTime &&
          marker.time < endTime,
      )
      .map((marker) => marker.time),
  ).length;
  return markerCount >= 2 ? markerCount : fallback;
}

export function buildNotationPreviewData(
  notes: MidiNote[],
  markers: BeatMarker[],
  cursorTime: number,
  denominator: number,
  subdivisionsPerBeat: number,
): NotationPreviewData | null {
  if (!VALID_DENOMINATORS.has(denominator)) {
    throw new RangeError("Notation denominator must be 2, 4, 8, 16, or 32.");
  }
  if (!VALID_SUBDIVISIONS.has(subdivisionsPerBeat)) {
    throw new RangeError("Notation grid resolution is not supported.");
  }

  const barTimes = uniqueSorted(
    markers
      .filter((marker) => marker.type === "bar" && Number.isFinite(marker.time))
      .map((marker) => marker.time),
  );
  if (barTimes.length < 2) return null;

  const lastBarTime = barTimes.at(-1);
  const previousBarTime = barTimes.at(-2);
  if (lastBarTime === undefined || previousBarTime === undefined) return null;
  const lastMeasureDuration = lastBarTime - previousBarTime;
  if (lastMeasureDuration <= 0) return null;
  const boundaries = [...barTimes, lastBarTime + lastMeasureDuration];
  const measureCount = boundaries.length - 1;
  let cursorMeasure = 0;
  while (
    cursorMeasure < measureCount - 1 &&
    boundaries[cursorMeasure + 1] <= cursorTime
  ) {
    cursorMeasure++;
  }
  const firstMeasure = Math.min(cursorMeasure, measureCount - 2);
  const measureTimes = [
    [boundaries[firstMeasure], boundaries[firstMeasure + 1]],
    [boundaries[firstMeasure + 1], boundaries[firstMeasure + 2]],
  ] as const;
  const previousNumerator =
    firstMeasure > 0
      ? measureNumerator(
          markers,
          boundaries[firstMeasure - 1],
          boundaries[firstMeasure],
          4,
        )
      : 4;

  const measures: NotationMeasure[] = [];
  for (const [index, [startTime, endTime]] of measureTimes.entries()) {
    const startBeatPosition = timeToBeatPosition(markers, startTime);
    const endBeatPosition = timeToBeatPosition(markers, endTime);
    if (
      startBeatPosition === null ||
      endBeatPosition === null ||
      endBeatPosition <= startBeatPosition
    ) {
      return null;
    }
    const numerator = measureNumerator(
      markers,
      startTime,
      endTime,
      index === 0 ? previousNumerator : (measures[0]?.numerator ?? 4),
    );
    measures.push({
      startTime,
      endTime,
      startPosition: startBeatPosition / denominator,
      endPosition: endBeatPosition / denominator,
      numerator,
      fragments: [],
    });
  }

  const gridStep = 1 / (denominator * subdivisionsPerBeat);
  for (const [sourceId, note] of notes.entries()) {
    if (
      !Number.isFinite(note.pitch) ||
      !Number.isFinite(note.startTime) ||
      !Number.isFinite(note.endTime) ||
      note.endTime <= note.startTime
    ) {
      continue;
    }
    const rawStart = timeToBeatPosition(markers, note.startTime);
    const rawEnd = timeToBeatPosition(markers, note.endTime);
    if (rawStart === null || rawEnd === null) continue;

    const rawStartPosition = rawStart / denominator;
    const rawEndPosition = rawEnd / denominator;
    const startPosition = Math.round(rawStartPosition / gridStep) * gridStep;
    const endPosition = Math.max(
      startPosition + gridStep,
      Math.round(rawEndPosition / gridStep) * gridStep,
    );
    for (const measure of measures) {
      const fragmentStart = Math.max(startPosition, measure.startPosition);
      const fragmentEnd = Math.min(endPosition, measure.endPosition);
      if (fragmentEnd <= fragmentStart) continue;
      measure.fragments.push({
        sourceId,
        pitch: note.pitch,
        startPosition: fragmentStart,
        endPosition: fragmentEnd,
        tieFromPrevious: startPosition < measure.startPosition,
        tieToNext: endPosition > measure.endPosition,
      });
    }
  }

  for (const measure of measures) {
    measure.fragments.sort(
      (a, b) => a.startPosition - b.startPosition || a.pitch - b.pitch,
    );
  }
  const pitches = measures.flatMap((measure) =>
    measure.fragments.map((fragment) => fragment.pitch),
  );
  const key = inferKeySignature(pitches);
  const keySignature = key
    ? key.mode === "minor"
      ? `${key.tonic}m`
      : key.tonic
    : "C";
  return {
    keySignature,
    keyLabel: key ? `${key.tonic} ${key.mode}` : "C major",
    keyFifths: key?.fifths ?? 0,
    denominator,
    subdivisionsPerBeat,
    measures: [measures[0], measures[1]],
  };
}

export interface ChordEvent {
  startSlot: number;
  endSlot: number;
  /** Original sounding gate length in grid slots (before metric expansion) */
  soundingEndSlot: number;
  pitches: number[];
  fragments: NotationFragment[];
  isStaccato: boolean;
}

export interface VoiceLane {
  endSlot: number;
  events: ChordEvent[];
}

interface RenderedFragment {
  last: StaveNote;
  headIndex: number;
}

function notationDurations(
  denominator: number,
  subdivisionsPerBeat: number,
): { duration: string; slots: number }[] {
  const wholeNoteDenominators = [1, 2, 4, 8, 16, 32, 64, 128, 256, 512, 1024];
  const gridDenominator = denominator * subdivisionsPerBeat;
  const durationName = (noteDenominator: number): string => {
    if (noteDenominator === 1) return "w";
    if (noteDenominator === 2) return "h";
    if (noteDenominator === 4) return "q";
    return String(noteDenominator);
  };
  const durations: { duration: string; slots: number }[] = [];
  for (const noteDenominator of wholeNoteDenominators) {
    const straightSlots = gridDenominator / noteDenominator;
    if (Number.isInteger(straightSlots) && straightSlots > 0) {
      durations.push({
        duration: durationName(noteDenominator),
        slots: straightSlots,
      });
    }
    const dottedSlots = (gridDenominator * 3) / (2 * noteDenominator);
    if (Number.isInteger(dottedSlots) && dottedSlots > 0) {
      durations.push({
        duration: `${durationName(noteDenominator)}d`,
        slots: dottedSlots,
      });
    }
  }
  return durations.sort((a, b) => b.slots - a.slots);
}

export function decomposeNotationSlots(
  slots: number,
  denominator: number,
  subdivisionsPerBeat: number,
): { duration: string; slots: number }[] {
  const durations = notationDurations(denominator, subdivisionsPerBeat);
  const result: { duration: string; slots: number }[] = [];
  let remaining = slots;
  while (remaining > 0) {
    const value = durations.find((duration) => duration.slots <= remaining);
    if (!value) {
      throw new Error(
        `Could not notate a duration of ${String(remaining)} grid steps.`,
      );
    }
    result.push(value);
    remaining -= value.slots;
  }
  return result;
}

function keyAlteration(letter: string, fifths: number): "#" | "b" | "" {
  const order = fifths > 0 ? SHARP_ORDER : FLAT_ORDER;
  return order.slice(0, Math.abs(fifths)).includes(letter)
    ? fifths > 0
      ? "#"
      : "b"
    : "";
}

function noteKey(
  pitch: number,
  fifths: number,
  measureAccidentals: Map<string, "#" | "b" | "">,
): {
  key: string;
  accidental: string | null;
} {
  const spelling = spellPitch(pitch, fifths);
  const stepKey = `${spelling.letter}/${String(spelling.octave)}`;
  const activeAlteration =
    measureAccidentals.get(stepKey) ?? keyAlteration(spelling.letter, fifths);
  const printedAccidental =
    spelling.accidental === activeAlteration
      ? null
      : spelling.accidental || "n";
  if (printedAccidental !== null) {
    measureAccidentals.set(stepKey, spelling.accidental);
  }
  return {
    key: `${spelling.letter.toLowerCase()}${spelling.accidental}/${String(spelling.octave)}`,
    accidental: printedAccidental,
  };
}

/**
 * Standard piano stem direction based solely on note/chord distance
 * from the middle staff line (B4 for treble, D3 for bass).
 */
function computeStemDirection(
  pitches: number[],
  clef: "treble" | "bass",
): number {
  const middleStep = clef === "treble" ? 34 : 22;
  let maxDist = -1;
  let dir = -1;
  for (const pitch of pitches) {
    const spelling = spellPitch(pitch, 0);
    const step = spelling.octave * 7 + (LETTER_INDEX[spelling.letter] ?? 0);
    const dist = Math.abs(step - middleStep);
    if (dist > maxDist) {
      maxDist = dist;
      dir = step < middleStep ? 1 : -1;
    } else if (dist === maxDist && step >= middleStep) {
      dir = -1;
    }
  }
  return dir;
}

function createStaveNote(
  pitches: number[],
  duration: string,
  isRest: boolean,
  fifths: number,
  clef: "treble" | "bass",
  measureAccidentals: Map<string, "#" | "b" | "">,
  showAccidentals = true,
  stemDirection?: number,
  isStaccato = false,
): StaveNote {
  if (isRest) {
    return new StaveNote({
      keys: [clef === "treble" ? "b/4" : "d/3"],
      duration: `${duration}r`,
      clef,
    });
  }
  const noteKeys = pitches.map((pitch) =>
    noteKey(pitch, fifths, measureAccidentals),
  );
  const note = new StaveNote({
    keys: noteKeys.map((entry) => entry.key),
    duration,
    clef,
    stemDirection,
  });
  noteKeys.forEach((entry, index) => {
    if (showAccidentals && entry.accidental) {
      note.addModifier(new Accidental(entry.accidental), index);
    }
  });
  if (isStaccato) {
    // VexFlow staccato dot ("a.") placed on the notehead side opposite the stem
    const articulation = new Articulation("a.").setPosition(
      stemDirection === 1 ? 4 : 3, // 4 = BELOW, 3 = ABOVE
    );
    note.addModifier(articulation, 0);
  }
  return note;
}

export function groupMeasureEvents(
  measure: NotationMeasure,
  staff: "treble" | "bass",
  gridStep: number,
  measureSlots: number,
): ChordEvent[] {
  const grouped = new Map<string, ChordEvent>();
  for (const fragment of measure.fragments) {
    if (staffForPianoPitch(fragment.pitch) !== staff) continue;
    const startSlot = Math.max(
      0,
      Math.min(
        measureSlots - 1,
        Math.round((fragment.startPosition - measure.startPosition) / gridStep),
      ),
    );
    const endSlot = Math.min(
      measureSlots,
      Math.max(
        startSlot + 1,
        Math.round((fragment.endPosition - measure.startPosition) / gridStep),
      ),
    );
    if (endSlot <= startSlot) continue;
    const key = `${String(startSlot)}:${String(endSlot)}`;
    const event = grouped.get(key) ?? {
      startSlot,
      endSlot,
      soundingEndSlot: endSlot,
      pitches: [],
      fragments: [],
      isStaccato: false,
    };
    if (!event.pitches.includes(fragment.pitch)) {
      event.pitches.push(fragment.pitch);
      event.fragments.push(fragment);
    }
    grouped.set(key, event);
  }
  return [...grouped.values()].sort(
    (a, b) => a.startSlot - b.startSlot || a.endSlot - b.endSlot,
  );
}

/**
 * Derive each event's nominal metric duration from its position on the beat grid
 * (inter-onset interval up to the next event in the same voice, or the end of the measure).
 * If the actual sounding gate length is significantly shorter than the nominal duration
 * (and the note is not tied into the next measure), mark it as staccato (note piquée).
 */
export function applyNominalMetricDurations(
  events: ChordEvent[],
  measureSlots: number,
): void {
  for (let i = 0; i < events.length; i++) {
    const event = events[i];
    const nextStart =
      i + 1 < events.length ? events[i + 1].startSlot : measureSlots;
    const nominalEnd = Math.min(
      measureSlots,
      Math.max(event.startSlot + 1, nextStart),
    );
    const boundedSoundingEnd = Math.max(
      event.startSlot + 1,
      Math.min(measureSlots, event.soundingEndSlot),
    );
    const soundingSlots = boundedSoundingEnd - event.startSlot;
    const nominalSlots = Math.max(1, nominalEnd - event.startSlot);
    const isTied = event.fragments.some(
      (f) => f.tieToNext || f.tieFromPrevious,
    );

    event.soundingEndSlot = boundedSoundingEnd;
    event.isStaccato =
      !isTied &&
      nominalSlots > soundingSlots &&
      soundingSlots / nominalSlots <= STACCATO_GATE_RATIO;
    event.endSlot = nominalEnd;
  }
}

export function assignVoices(events: ChordEvent[]): VoiceLane[] {
  const lanes: VoiceLane[] = [{ endSlot: 0, events: [] }];

  for (const event of events) {
    const primaryLane = lanes[0];
    if (primaryLane.endSlot <= event.startSlot) {
      primaryLane.events.push(event);
      primaryLane.endSlot = Math.max(primaryLane.endSlot, event.endSlot);
      continue;
    }

    const lastPrimary = primaryLane.events.at(-1);
    if (lastPrimary && Math.abs(lastPrimary.startSlot - event.startSlot) <= 1) {
      for (const frag of event.fragments) {
        if (!lastPrimary.pitches.includes(frag.pitch)) {
          lastPrimary.pitches.push(frag.pitch);
          lastPrimary.fragments.push(frag);
        }
      }
      lastPrimary.endSlot = Math.max(lastPrimary.endSlot, event.endSlot);
      lastPrimary.soundingEndSlot = Math.max(
        lastPrimary.soundingEndSlot,
        event.soundingEndSlot,
      );
      primaryLane.endSlot = Math.max(primaryLane.endSlot, lastPrimary.endSlot);
      continue;
    }

    if (lanes.length === 1) {
      lanes.push({ endSlot: event.endSlot, events: [event] });
      continue;
    }

    const secondaryLane = lanes[1];
    if (secondaryLane.endSlot <= event.startSlot) {
      secondaryLane.events.push(event);
      secondaryLane.endSlot = Math.max(secondaryLane.endSlot, event.endSlot);
    } else {
      const lastSecondary = secondaryLane.events.at(-1);
      const target =
        lastSecondary &&
        lastPrimary &&
        Math.abs(lastSecondary.startSlot - event.startSlot) <
          Math.abs(lastPrimary.startSlot - event.startSlot)
          ? secondaryLane
          : primaryLane;
      const lastTarget = target.events.at(-1);
      if (lastTarget) {
        for (const frag of event.fragments) {
          if (!lastTarget.pitches.includes(frag.pitch)) {
            lastTarget.pitches.push(frag.pitch);
            lastTarget.fragments.push(frag);
          }
        }
        lastTarget.endSlot = Math.max(lastTarget.endSlot, event.endSlot);
        lastTarget.soundingEndSlot = Math.max(
          lastTarget.soundingEndSlot,
          event.soundingEndSlot,
        );
        target.endSlot = Math.max(target.endSlot, lastTarget.endSlot);
      }
    }
  }

  return lanes.filter((lane) => lane.events.length > 0);
}

function addTuplets(notes: StaveNote[]): Tuplet[] {
  const tuplets: Tuplet[] = [];
  for (let index = 0; index + 2 < notes.length; index += 3) {
    tuplets.push(
      new Tuplet(notes.slice(index, index + 3), {
        numNotes: 3,
        notesOccupied: 2,
        bracketed: false,
      }),
    );
  }
  return tuplets;
}

function tripletBaseDuration(
  denominator: number,
  subdivisionsPerBeat: number,
): string {
  if (![3, 6, 12].includes(subdivisionsPerBeat)) {
    throw new RangeError("Triplet notation needs a triplet grid resolution.");
  }
  const noteDenominator = (2 * denominator * subdivisionsPerBeat) / 3;
  if (!Number.isInteger(noteDenominator)) {
    throw new RangeError(
      "The selected meter cannot represent this triplet grid.",
    );
  }
  if (noteDenominator === 1) return "w";
  if (noteDenominator === 2) return "h";
  if (noteDenominator === 4) return "q";
  return String(noteDenominator);
}

export function prepareMeasureVoices(
  measure: NotationMeasure,
  staff: "treble" | "bass",
  denominator: number,
  subdivisionsPerBeat: number,
): { lanes: VoiceLane[]; measureSlots: number } {
  const gridStep = 1 / (denominator * subdivisionsPerBeat);
  const measureSlots = Math.max(
    1,
    Math.round((measure.endPosition - measure.startPosition) / gridStep),
  );
  const events = groupMeasureEvents(measure, staff, gridStep, measureSlots);
  if (events.length === 0) return { lanes: [], measureSlots };
  const lanes = assignVoices(events);
  for (const lane of lanes) {
    applyNominalMetricDurations(lane.events, measureSlots);
  }
  return { lanes, measureSlots };
}

function renderMeasureVoices(
  context: ReturnType<Renderer["getContext"]>,
  stave: Stave,
  measure: NotationMeasure,
  staff: "treble" | "bass",
  data: NotationPreviewData,
  tieStarts: Map<string, RenderedFragment>,
  tiePairs: [StaveNote, StaveNote, number, number][],
): void {
  const { lanes, measureSlots } = prepareMeasureVoices(
    measure,
    staff,
    data.denominator,
    data.subdivisionsPerBeat,
  );
  if (lanes.length === 0) return;

  const isTriplet = [3, 6, 12].includes(data.subdivisionsPerBeat);
  const voices: Voice[] = [];
  const fifths = data.keyFifths;
  const tuplets: Tuplet[] = [];
  const measureAccidentals = new Map<string, "#" | "b" | "">();

  lanes.forEach((lane, laneIndex) => {
    const voice = new Voice({
      numBeats: measure.numerator,
      beatValue: data.denominator,
    }).setStrict(false);
    const tickables: StaveNote[] = [];
    let slot = 0;
    let totalLaneSlots = 0;

    const appendRest = (restSlots: number): void => {
      if (laneIndex > 0 && restSlots <= 1) return;
      totalLaneSlots += restSlots;
      if (isTriplet) {
        for (let index = 0; index < restSlots; index++) {
          tickables.push(
            createStaveNote(
              [],
              tripletBaseDuration(data.denominator, data.subdivisionsPerBeat),
              true,
              fifths,
              staff,
              measureAccidentals,
            ),
          );
        }
        return;
      }
      for (const duration of decomposeNotationSlots(
        restSlots,
        data.denominator,
        data.subdivisionsPerBeat,
      )) {
        tickables.push(
          createStaveNote(
            [],
            duration.duration,
            true,
            fifths,
            staff,
            measureAccidentals,
          ),
        );
      }
    };

    for (const event of lane.events) {
      if (event.startSlot > slot) appendRest(event.startSlot - slot);
      const segmentSlots = Math.max(1, event.endSlot - event.startSlot);
      totalLaneSlots += segmentSlots;
      const noteIndexes = isTriplet
        ? Array.from({ length: segmentSlots }, () => ({
            duration: tripletBaseDuration(
              data.denominator,
              data.subdivisionsPerBeat,
            ),
            slots: 1,
          }))
        : decomposeNotationSlots(
            segmentSlots,
            data.denominator,
            data.subdivisionsPerBeat,
          );
      const stemDirection = computeStemDirection(event.pitches, staff);
      let previousSegmentNote: StaveNote | null = null;
      for (const duration of noteIndexes) {
        const isFirstSegmentNote = previousSegmentNote === null;
        const note = createStaveNote(
          event.pitches,
          duration.duration,
          false,
          fifths,
          staff,
          measureAccidentals,
          isFirstSegmentNote &&
            !event.fragments.some((fragment) => fragment.tieFromPrevious),
          stemDirection,
          event.isStaccato && isFirstSegmentNote,
        );
        tickables.push(note);
        if (previousSegmentNote) {
          const previousNote = previousSegmentNote;
          event.pitches.forEach((_, pitchIndex) => {
            tiePairs.push([previousNote, note, pitchIndex, pitchIndex]);
          });
        }
        previousSegmentNote = note;
        for (const fragment of event.fragments) {
          const id = `${String(fragment.sourceId)}:${String(fragment.pitch)}`;
          if (fragment.tieFromPrevious && isFirstSegmentNote) {
            const previous = tieStarts.get(id);
            if (previous) {
              const pitchIndex = event.pitches.indexOf(fragment.pitch);
              if (pitchIndex >= 0) {
                tiePairs.push([
                  previous.last,
                  note,
                  previous.headIndex,
                  pitchIndex,
                ]);
              }
            }
          }
          if (fragment.tieToNext) {
            const pitchIndex = event.pitches.indexOf(fragment.pitch);
            if (pitchIndex >= 0) {
              tieStarts.set(id, {
                last: note,
                headIndex: pitchIndex,
              });
            }
          } else {
            tieStarts.delete(id);
          }
        }
      }
      slot = Math.max(slot, event.endSlot);
    }

    if (laneIndex === 0 && slot < measureSlots) {
      appendRest(measureSlots - slot);
    }
    if (tickables.length === 0) return;
    if (isTriplet) {
      tuplets.push(...addTuplets(tickables));
    }
    if (laneIndex === 0 && totalLaneSlots !== measureSlots) {
      console.warn(
        `Notation preview primary voice has ${String(totalLaneSlots)} slots, expected ${String(measureSlots)} (${staff}).`,
      );
    }
    voice.addTickables(tickables).setStave(stave);
    voices.push(voice);
  });

  if (voices.length === 0) return;

  const formatWidth = Math.max(
    60,
    stave.getNoteEndX() - stave.getNoteStartX() - 16,
  );
  new Formatter().joinVoices(voices).format(voices, formatWidth);
  for (const voice of voices) voice.draw(context, stave);
  for (const tuplet of tuplets) tuplet.setContext(context).draw();
}

export function renderNotationPreview(
  container: HTMLDivElement,
  data: NotationPreviewData,
): void {
  container.replaceChildren();
  const width = Math.max(420, Math.floor((container.clientWidth || 700) - 16));
  const height = 256;
  const renderer = new Renderer(container, Renderer.Backends.SVG);
  renderer.resize(width, height);
  const context = renderer.getContext();
  context.setFont("Arial", 10);

  const systemLeft = 18;
  const systemRightPadding = 12;
  const totalSystemWidth = width - systemLeft - systemRightPadding;
  const headerAllowance = Math.min(96, Math.floor(totalSystemWidth * 0.16));
  const bar1Width = Math.floor((totalSystemWidth + headerAllowance) / 2);
  const bar2Width = totalSystemWidth - bar1Width;
  const barWidths = [bar1Width, bar2Width] as const;

  const tieStarts = new Map<string, RenderedFragment>();
  const tiePairs: [StaveNote, StaveNote, number, number][] = [];

  let currentX = systemLeft;
  for (const [index, measure] of data.measures.entries()) {
    const staveWidth = barWidths[index];
    const treble = new Stave(currentX, 28, staveWidth);
    const bass = new Stave(currentX, 146, staveWidth);

    const previousNumerator =
      index > 0 ? data.measures[index - 1].numerator : measure.numerator;
    const meterChanged = index > 0 && measure.numerator !== previousNumerator;

    for (const [stave, clef] of [
      [treble, "treble"],
      [bass, "bass"],
    ] as const) {
      if (index === 0) {
        stave
          .addClef(clef)
          .addKeySignature(data.keySignature)
          .addTimeSignature(
            `${String(measure.numerator)}/${String(data.denominator)}`,
          );
      } else if (meterChanged) {
        stave.addTimeSignature(
          `${String(measure.numerator)}/${String(data.denominator)}`,
        );
      }
      stave.setContext(context).draw();
    }

    if (index === 0) {
      new StaveConnector(treble, bass)
        .setType("brace")
        .setContext(context)
        .draw();
      new StaveConnector(treble, bass)
        .setType("singleLeft")
        .setContext(context)
        .draw();
    }
    new StaveConnector(treble, bass)
      .setType("singleRight")
      .setContext(context)
      .draw();

    renderMeasureVoices(
      context,
      treble,
      measure,
      "treble",
      data,
      tieStarts,
      tiePairs,
    );
    renderMeasureVoices(
      context,
      bass,
      measure,
      "bass",
      data,
      tieStarts,
      tiePairs,
    );

    currentX = treble.getX() + treble.getWidth();
  }

  for (const [firstNote, lastNote, firstIndex, lastIndex] of tiePairs) {
    new StaveTie({
      firstNote,
      lastNote,
      firstIndexes: [firstIndex],
      lastIndexes: [lastIndex],
    })
      .setContext(context)
      .draw();
  }
}
