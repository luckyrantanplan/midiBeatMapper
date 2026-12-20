import {
  Accidental,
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
      index === 0 ? previousNumerator : measures[0]?.numerator ?? 4,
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
    const startPosition =
      Math.round(rawStartPosition / gridStep) * gridStep;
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

interface ChordEvent {
  startSlot: number;
  endSlot: number;
  pitches: number[];
  fragments: NotationFragment[];
}

interface VoiceLane {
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
  const wholeNoteDenominators = [
    1, 2, 4, 8, 16, 32, 64, 128, 256, 512, 1024,
  ];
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

function noteKey(pitch: number, fifths: number): {
  key: string;
  accidental: string | null;
} {
  const spelling = spellPitch(pitch, fifths);
  const printedAccidental =
    spelling.accidental === keyAlteration(spelling.letter, fifths)
      ? null
      : spelling.accidental || "n";
  return {
    key: `${spelling.letter.toLowerCase()}${spelling.accidental}/${String(spelling.octave)}`,
    accidental: printedAccidental,
  };
}

function createStaveNote(
  pitches: number[],
  duration: string,
  isRest: boolean,
  fifths: number,
  clef: "treble" | "bass",
  showAccidentals = true,
): StaveNote {
  if (isRest) {
    return new StaveNote({
      keys: ["b/4"],
      duration: `${duration}r`,
      clef,
    });
  }
  const noteKeys = pitches.map((pitch) => noteKey(pitch, fifths));
  const note = new StaveNote({
    keys: noteKeys.map((entry) => entry.key),
    duration,
    clef,
  });
  noteKeys.forEach((entry, index) => {
    if (showAccidentals && entry.accidental) {
      note.addModifier(new Accidental(entry.accidental), index);
    }
  });
  return note;
}

function groupMeasureEvents(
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
      Math.round((fragment.startPosition - measure.startPosition) / gridStep),
    );
    const endSlot = Math.min(
      measureSlots,
      Math.max(startSlot + 1, Math.round(
        (fragment.endPosition - measure.startPosition) / gridStep,
      )),
    );
    if (endSlot <= startSlot) continue;
    const key = `${String(startSlot)}:${String(endSlot)}`;
    const event = grouped.get(key) ?? {
      startSlot,
      endSlot,
      pitches: [],
      fragments: [],
    };
    event.pitches.push(fragment.pitch);
    event.fragments.push(fragment);
    grouped.set(key, event);
  }
  return [...grouped.values()].sort(
    (a, b) => a.startSlot - b.startSlot || a.endSlot - b.endSlot,
  );
}

function assignVoices(events: ChordEvent[]): VoiceLane[] {
  const lanes: VoiceLane[] = [];
  for (const event of events) {
    const lane = lanes.find((candidate) => candidate.endSlot <= event.startSlot);
    if (lane) {
      lane.events.push(event);
      lane.endSlot = event.endSlot;
    } else {
      lanes.push({ endSlot: event.endSlot, events: [event] });
    }
  }
  return lanes.length ? lanes : [{ endSlot: 0, events: [] }];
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
  const noteDenominator =
    (2 * denominator * subdivisionsPerBeat) / 3;
  if (!Number.isInteger(noteDenominator)) {
    throw new RangeError("The selected meter cannot represent this triplet grid.");
  }
  if (noteDenominator === 1) return "w";
  if (noteDenominator === 2) return "h";
  if (noteDenominator === 4) return "q";
  return String(noteDenominator);
}

function renderMeasureVoices(
  context: ReturnType<Renderer["getContext"]>,
  stave: Stave,
  measure: NotationMeasure,
  staff: "treble" | "bass",
  data: NotationPreviewData,
  width: number,
  tieStarts: Map<string, RenderedFragment>,
  tiePairs: [StaveNote, StaveNote, number, number][],
): void {
  const gridStep = 1 / (data.denominator * data.subdivisionsPerBeat);
  const measureSlots = Math.max(
    1,
    Math.round((measure.endPosition - measure.startPosition) / gridStep),
  );
  const events = groupMeasureEvents(measure, staff, gridStep, measureSlots);
  const lanes = assignVoices(events);
  const isTriplet = [3, 6, 12].includes(data.subdivisionsPerBeat);
  const voices: Voice[] = [];
  const fifths = data.keyFifths;
  const tuplets: Tuplet[] = [];

  for (const lane of lanes) {
    const voice = new Voice({
      numBeats: measure.numerator,
      beatValue: data.denominator,
    }).setStrict(false);
    const tickables: StaveNote[] = [];
    let slot = 0;
    const appendRest = (restSlots: number): void => {
      if (isTriplet) {
        for (let index = 0; index < restSlots; index++) {
          tickables.push(
            createStaveNote(
              [],
              tripletBaseDuration(data.denominator, data.subdivisionsPerBeat),
              true,
              fifths,
              staff,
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
          createStaveNote([], duration.duration, true, fifths, staff),
        );
      }
    };

    for (const event of lane.events) {
      if (event.startSlot > slot) appendRest(event.startSlot - slot);
      const segmentSlots = event.endSlot - event.startSlot;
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
      let previousSegmentNote: StaveNote | null = null;
      for (const duration of noteIndexes) {
        const isFirstSegmentNote = previousSegmentNote === null;
        const note = createStaveNote(
          event.pitches,
          duration.duration,
          false,
          fifths,
          staff,
          isFirstSegmentNote &&
            !event.fragments.some((fragment) => fragment.tieFromPrevious),
        );
        tickables.push(note);
        if (previousSegmentNote) {
          const previousNote = previousSegmentNote;
          event.pitches.forEach((_, pitchIndex) => {
            tiePairs.push([
              previousNote,
              note,
              pitchIndex,
              pitchIndex,
            ]);
          });
        }
        previousSegmentNote = note;
        for (const fragment of event.fragments) {
          const id = `${String(fragment.sourceId)}:${String(fragment.pitch)}`;
          if (fragment.tieFromPrevious && isFirstSegmentNote) {
            const previous = tieStarts.get(id);
            if (previous) {
              const pitchIndex = event.pitches.indexOf(fragment.pitch);
              tiePairs.push([
                previous.last,
                note,
                previous.headIndex,
                pitchIndex,
              ]);
            }
          }
          if (fragment.tieToNext) {
            tieStarts.set(id, {
              last: note,
              headIndex: event.pitches.indexOf(fragment.pitch),
            });
          } else {
            tieStarts.delete(id);
          }
        }
      }
      slot = event.endSlot;
    }
    if (slot < measureSlots) appendRest(measureSlots - slot);
    if (isTriplet) {
      tuplets.push(...addTuplets(tickables));
    }
    voice.addTickables(tickables).setStave(stave);
    voices.push(voice);
  }

  new Formatter()
    .joinVoices(voices)
    .format(voices, Math.max(50, width - stave.getNoteStartX() + stave.getX() - 12));
  for (const voice of voices) voice.draw(context, stave);
  for (const tuplet of tuplets) tuplet.setContext(context).draw();
}

export function renderNotationPreview(
  container: HTMLDivElement,
  data: NotationPreviewData,
): void {
  container.replaceChildren();
  const width = Math.max(
    360,
    Math.floor((container.clientWidth || 650) - 24),
  );
  const height = 276;
  const renderer = new Renderer(container, Renderer.Backends.SVG);
  renderer.resize(width, height);
  const context = renderer.getContext();
  context.setFont("Arial", 10);

  const measureWidth = (width - 28) / 2;
  const tieStarts = new Map<string, RenderedFragment>();
  const tiePairs: [StaveNote, StaveNote, number, number][] = [];
  for (const [index, measure] of data.measures.entries()) {
    const x = 14 + index * measureWidth;
    const treble = new Stave(x, 35, measureWidth - 8);
    const bass = new Stave(x, 155, measureWidth - 8);
    for (const [stave, clef] of [
      [treble, "treble"],
      [bass, "bass"],
    ] as const) {
      stave
        .addClef(clef)
        .addKeySignature(data.keySignature)
        .addTimeSignature(
          `${String(measure.numerator)}/${String(data.denominator)}`,
        )
        .setContext(context)
        .draw();
    }
    if (index === 0) {
      new StaveConnector(treble, bass)
        .setType("brace")
        .setContext(context)
        .draw();
    }
    new StaveConnector(treble, bass)
      .setType("singleLeft")
      .setContext(context)
      .draw();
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
      measureWidth,
      tieStarts,
      tiePairs,
    );
    renderMeasureVoices(
      context,
      bass,
      measure,
      "bass",
      data,
      measureWidth,
      tieStarts,
      tiePairs,
    );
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
