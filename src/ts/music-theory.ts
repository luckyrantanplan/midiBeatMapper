import type { BeatMarker, MidiNote } from "./types.ts";

export interface NotationWindow {
  startTime: number;
  endTime: number;
}

export interface KeySignature {
  tonic: string;
  mode: "major" | "minor";
  fifths: number;
}

export interface NoteSpelling {
  letter: string;
  accidental: "#" | "b" | "";
  octave: number;
}

export type PianoStaff = "treble" | "bass";

export const VALID_DENOMINATORS: ReadonlySet<number> = new Set([
  2, 4, 8, 16, 32,
]);

export interface MeasurePairBoundaries {
  boundaries: number[];
  firstMeasure: number;
  measureTimes: readonly [readonly [number, number], readonly [number, number]];
}

const MAJOR_PROFILE = [
  6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88,
];
const MINOR_PROFILE = [
  6.33, 2.68, 3.52, 5.38, 2.6, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17,
];
const MAJOR_FIFTHS_BY_PITCH_CLASS = [0, -5, 2, -3, 4, -1, 6, 1, -4, 3, -2, 5];
const KEY_NAMES_BY_FIFTHS: Record<number, { major: string; minor: string }> = {
  [-7]: { major: "Cb", minor: "Ab" },
  [-6]: { major: "Gb", minor: "Eb" },
  [-5]: { major: "Db", minor: "Bb" },
  [-4]: { major: "Ab", minor: "F" },
  [-3]: { major: "Eb", minor: "C" },
  [-2]: { major: "Bb", minor: "G" },
  [-1]: { major: "F", minor: "D" },
  0: { major: "C", minor: "A" },
  1: { major: "G", minor: "E" },
  2: { major: "D", minor: "B" },
  3: { major: "A", minor: "F#" },
  4: { major: "E", minor: "C#" },
  5: { major: "B", minor: "G#" },
  6: { major: "F#", minor: "D#" },
  7: { major: "C#", minor: "A#" },
};

interface UsableIntervalMap {
  sorted: BeatMarker[];
  usableIndices: number[];
}

function buildUsableIntervals(markers: BeatMarker[]): UsableIntervalMap | null {
  const sorted = [...markers].sort((a, b) => a.time - b.time);
  if (sorted.length < 2) return null;

  const usableIndices: number[] = [];
  for (let i = 0; i < sorted.length - 1; i++) {
    if (
      Number.isFinite(sorted[i].time) &&
      Number.isFinite(sorted[i + 1].time) &&
      sorted[i + 1].time > sorted[i].time
    ) {
      usableIndices.push(i);
    }
  }
  if (usableIndices.length === 0) return null;
  return { sorted, usableIndices };
}

function findContainingIntervalIndex(
  map: UsableIntervalMap,
  time: number,
): number {
  const { sorted, usableIndices } = map;
  if (time < (sorted[0]?.time ?? 0)) return usableIndices[0];

  let low = 0;
  let high = usableIndices.length - 1;
  while (low < high) {
    const mid = (low + high) >> 1;
    if (time <= sorted[usableIndices[mid] + 1].time) {
      high = mid;
    } else {
      low = mid + 1;
    }
  }
  return usableIndices[low];
}

function timeToBeatPositionFromMap(
  map: UsableIntervalMap,
  time: number,
): number | null {
  if (!Number.isFinite(time)) return null;
  const intervalIndex = findContainingIntervalIndex(map, time);
  const start = map.sorted[intervalIndex].time;
  const end = map.sorted[intervalIndex + 1].time;
  return intervalIndex + (time - start) / (end - start);
}

function beatPositionToTimeFromMap(
  map: UsableIntervalMap,
  beatPosition: number,
): number | null {
  if (!Number.isFinite(beatPosition)) return null;
  const { sorted, usableIndices } = map;
  const intervalIndex =
    beatPosition < 0
      ? usableIndices[0]
      : beatPosition >= sorted.length - 1
        ? usableIndices[usableIndices.length - 1]
        : Math.floor(beatPosition);
  if (
    intervalIndex >= sorted.length - 1 ||
    sorted[intervalIndex + 1].time <= sorted[intervalIndex].time
  ) {
    return null;
  }
  const start = sorted[intervalIndex].time;
  const duration = sorted[intervalIndex + 1].time - start;
  return start + (beatPosition - intervalIndex) * duration;
}

export function timeToBeatPosition(
  markers: BeatMarker[],
  time: number,
): number | null {
  if (!Number.isFinite(time)) return null;
  const map = buildUsableIntervals(markers);
  if (!map) return null;
  return timeToBeatPositionFromMap(map, time);
}

export function beatPositionToTime(
  markers: BeatMarker[],
  beatPosition: number,
): number | null {
  if (!Number.isFinite(beatPosition)) return null;
  const map = buildUsableIntervals(markers);
  if (!map) return null;
  return beatPositionToTimeFromMap(map, beatPosition);
}

export function quantizeNoteOnsets(
  notes: MidiNote[],
  markers: BeatMarker[],
  subdivisionsPerBeat: number,
): MidiNote[] | null {
  if (!Number.isInteger(subdivisionsPerBeat) || subdivisionsPerBeat < 1) {
    throw new RangeError(
      "Grid subdivisions per beat must be a positive integer.",
    );
  }
  const map = buildUsableIntervals(markers);
  if (
    !map ||
    map.sorted.some(
      (marker, index) =>
        !Number.isFinite(marker.time) ||
        (index > 0 && marker.time <= map.sorted[index - 1].time),
    )
  ) {
    return null;
  }

  return notes.map((note) => {
    const beat = timeToBeatPositionFromMap(map, note.startTime);
    if (beat === null) {
      throw new Error("Could not map a note onset to the beat grid.");
    }
    const snappedBeat =
      Math.round(beat * subdivisionsPerBeat) / subdivisionsPerBeat;
    const snappedTime = beatPositionToTimeFromMap(map, snappedBeat);
    if (snappedTime === null) {
      throw new Error("Could not map a quantized onset back to time.");
    }
    const startTime = Math.max(0, Number(snappedTime.toFixed(6)));
    const duration = note.duration;
    return {
      ...note,
      startTime,
      endTime: Number((startTime + duration).toFixed(6)),
    };
  });
}

export function getMeasurePairBoundaries(
  markers: BeatMarker[],
  cursorTime: number,
): MeasurePairBoundaries | null {
  const barTimes = [
    ...new Set(
      markers
        .filter(
          (marker) => marker.type === "bar" && Number.isFinite(marker.time),
        )
        .map((marker) => marker.time),
    ),
  ].sort((a, b) => a - b);
  if (barTimes.length < 2) return null;

  const lastBarTime = barTimes[barTimes.length - 1];
  const previousBarTime = barTimes[barTimes.length - 2];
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
  return {
    boundaries,
    firstMeasure,
    measureTimes: [
      [boundaries[firstMeasure], boundaries[firstMeasure + 1]],
      [boundaries[firstMeasure + 1], boundaries[firstMeasure + 2]],
    ],
  };
}

export function getNotationWindow(
  markers: BeatMarker[],
  cursorTime: number,
): NotationWindow | null {
  const pair = getMeasurePairBoundaries(markers, cursorTime);
  if (!pair) return null;
  return {
    startTime: pair.measureTimes[0][0],
    endTime: pair.measureTimes[1][1],
  };
}

export function inferKeySignature(pitches: number[]): KeySignature | null {
  if (pitches.length === 0) return null;
  const distribution = Array<number>(12).fill(0);
  for (const pitch of pitches) {
    if (Number.isFinite(pitch)) {
      distribution[((Math.round(pitch) % 12) + 12) % 12]++;
    }
  }
  const mean = distribution.reduce((sum, value) => sum + value, 0) / 12;
  const centeredDistribution = distribution.map((value) => value - mean);
  const distributionNorm = Math.sqrt(
    centeredDistribution.reduce((sum, value) => sum + value * value, 0),
  );
  if (distributionNorm === 0) return null;

  let best: { score: number; tonic: number; mode: "major" | "minor" } | null =
    null;
  for (let tonic = 0; tonic < 12; tonic++) {
    for (const mode of ["major", "minor"] as const) {
      const profile = mode === "major" ? MAJOR_PROFILE : MINOR_PROFILE;
      const rotated = profile.map((_, pitchClass) => {
        return profile[(pitchClass - tonic + 12) % 12];
      });
      const profileMean = rotated.reduce((sum, value) => sum + value, 0) / 12;
      const centeredProfile = rotated.map((value) => value - profileMean);
      const profileNorm = Math.sqrt(
        centeredProfile.reduce((sum, value) => sum + value * value, 0),
      );
      const score =
        centeredDistribution.reduce(
          (sum, value, index) => sum + value * centeredProfile[index],
          0,
        ) /
        (distributionNorm * profileNorm);
      if (!best || score > best.score) best = { score, tonic, mode };
    }
  }
  if (!best) return null;

  const relativeMajor =
    best.mode === "minor" ? (best.tonic + 3) % 12 : best.tonic;
  const fifths = MAJOR_FIFTHS_BY_PITCH_CLASS[relativeMajor];
  return {
    tonic: KEY_NAMES_BY_FIFTHS[fifths][best.mode],
    mode: best.mode,
    fifths,
  };
}

export function spellPitch(pitch: number, fifths: number): NoteSpelling {
  const sharpNames: NoteSpelling[] = [
    { letter: "C", accidental: "", octave: 0 },
    { letter: "C", accidental: "#", octave: 0 },
    { letter: "D", accidental: "", octave: 0 },
    { letter: "D", accidental: "#", octave: 0 },
    { letter: "E", accidental: "", octave: 0 },
    { letter: "F", accidental: "", octave: 0 },
    { letter: "F", accidental: "#", octave: 0 },
    { letter: "G", accidental: "", octave: 0 },
    { letter: "G", accidental: "#", octave: 0 },
    { letter: "A", accidental: "", octave: 0 },
    { letter: "A", accidental: "#", octave: 0 },
    { letter: "B", accidental: "", octave: 0 },
  ];
  const flatNames: NoteSpelling[] = [
    { letter: "C", accidental: "", octave: 0 },
    { letter: "D", accidental: "b", octave: 0 },
    { letter: "D", accidental: "", octave: 0 },
    { letter: "E", accidental: "b", octave: 0 },
    { letter: "E", accidental: "", octave: 0 },
    { letter: "F", accidental: "", octave: 0 },
    { letter: "G", accidental: "b", octave: 0 },
    { letter: "G", accidental: "", octave: 0 },
    { letter: "A", accidental: "b", octave: 0 },
    { letter: "A", accidental: "", octave: 0 },
    { letter: "B", accidental: "b", octave: 0 },
    { letter: "B", accidental: "", octave: 0 },
  ];
  const pitchClass = ((Math.round(pitch) % 12) + 12) % 12;
  const name = (fifths < 0 ? flatNames : sharpNames)[pitchClass];
  return {
    ...name,
    octave: Math.floor(Math.round(pitch) / 12) - 1,
  };
}

export function staffForPianoPitch(pitch: number): PianoStaff {
  return pitch >= 60 ? "treble" : "bass";
}
