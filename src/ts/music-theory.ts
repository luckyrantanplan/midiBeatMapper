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

function sortedUsableMarkers(markers: BeatMarker[]): BeatMarker[] {
  return [...markers].sort((a, b) => a.time - b.time);
}

function findUsableInterval(
  markers: BeatMarker[],
  time: number,
  direction: "first" | "last" | "containing",
): number | null {
  const sorted = sortedUsableMarkers(markers);
  if (sorted.length < 2) return null;

  const usable: number[] = [];
  for (let i = 0; i < sorted.length - 1; i++) {
    if (
      Number.isFinite(sorted[i].time) &&
      Number.isFinite(sorted[i + 1].time) &&
      sorted[i + 1].time > sorted[i].time
    ) {
      usable.push(i);
    }
  }
  if (usable.length === 0) return null;

  if (direction === "first") return usable[0];
  if (direction === "last") return usable[usable.length - 1];
  for (const index of usable) {
    if (time <= sorted[index + 1].time) return index;
  }
  return usable[usable.length - 1];
}

export function timeToBeatPosition(
  markers: BeatMarker[],
  time: number,
): number | null {
  if (!Number.isFinite(time)) return null;
  const sorted = sortedUsableMarkers(markers);
  const intervalIndex =
    time < (sorted[0]?.time ?? 0)
      ? findUsableInterval(sorted, time, "first")
      : findUsableInterval(sorted, time, "containing");
  if (intervalIndex === null) return null;
  const start = sorted[intervalIndex].time;
  const end = sorted[intervalIndex + 1].time;
  return intervalIndex + (time - start) / (end - start);
}

export function beatPositionToTime(
  markers: BeatMarker[],
  beatPosition: number,
): number | null {
  if (!Number.isFinite(beatPosition)) return null;
  const sorted = sortedUsableMarkers(markers);
  const intervalIndex =
    beatPosition < 0
      ? findUsableInterval(sorted, beatPosition, "first")
      : beatPosition >= sorted.length - 1
        ? findUsableInterval(sorted, beatPosition, "last")
        : Math.floor(beatPosition);
  if (
    intervalIndex === null ||
    !sorted[intervalIndex] ||
    !sorted[intervalIndex + 1] ||
    sorted[intervalIndex + 1].time <= sorted[intervalIndex].time
  ) {
    return null;
  }
  const start = sorted[intervalIndex].time;
  const duration = sorted[intervalIndex + 1].time - start;
  return start + (beatPosition - intervalIndex) * duration;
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
  const sortedMarkers = sortedUsableMarkers(markers);
  if (
    sortedMarkers.length < 2 ||
    sortedMarkers.some(
      (marker, index) =>
        !Number.isFinite(marker.time) ||
        (index > 0 && marker.time <= sortedMarkers[index - 1].time),
    )
  ) {
    return null;
  }

  return notes.map((note) => {
    const beat = timeToBeatPosition(markers, note.startTime);
    if (beat === null) {
      throw new Error("Could not map a note onset to the beat grid.");
    }
    const snappedBeat =
      Math.round(beat * subdivisionsPerBeat) / subdivisionsPerBeat;
    const snappedTime = beatPositionToTime(markers, snappedBeat);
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

export function getNotationWindow(
  markers: BeatMarker[],
  cursorTime: number,
): NotationWindow | null {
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

  const lastMeasureDuration =
    barTimes[barTimes.length - 1] - barTimes[barTimes.length - 2];
  if (lastMeasureDuration <= 0) return null;
  const boundaries = [
    ...barTimes,
    barTimes[barTimes.length - 1] + lastMeasureDuration,
  ];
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
    startTime: boundaries[firstMeasure],
    endTime: boundaries[firstMeasure + 2],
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
