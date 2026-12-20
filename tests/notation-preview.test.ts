import assert from "node:assert/strict";
import { test } from "node:test";
import {
  getNotationWindow,
  inferKeySignature,
  staffForPianoPitch,
} from "../src/ts/music-theory.ts";
import {
  applyNominalMetricDurations,
  assignVoices,
  buildNotationPreviewData,
  decomposeNotationSlots,
  groupMeasureEvents,
  prepareMeasureVoices,
} from "../src/ts/notation-preview.ts";
import type { BeatMarker } from "../src/ts/types.ts";

void test("notation window contains the cursor measure and its following measure", () => {
  const markers: BeatMarker[] = [
    { id: "bar-1", time: 0, type: "bar" },
    { id: "bar-2", time: 3, type: "bar" },
    { id: "bar-3", time: 5.5, type: "bar" },
    { id: "bar-4", time: 8, type: "bar" },
  ];

  assert.deepEqual(getNotationWindow(markers, 4), {
    startTime: 3,
    endTime: 8,
  });
  assert.deepEqual(getNotationWindow(markers, 0), {
    startTime: 0,
    endTime: 5.5,
  });
});

void test("piano grand staff assigns middle C and higher to treble, lower to bass", () => {
  assert.equal(staffForPianoPitch(59), "bass");
  assert.equal(staffForPianoPitch(60), "treble");
  assert.equal(staffForPianoPitch(84), "treble");
});

void test("key signature inference recognizes a D major pitch distribution", () => {
  const pitches = [62, 64, 66, 67, 69, 71, 73, 74, 76, 78, 79, 81, 83, 85];
  assert.deepEqual(inferKeySignature(pitches), {
    tonic: "D",
    mode: "major",
    fifths: 2,
  });
});

void test("notation preview infers marker-count meter and ties notes across bars", () => {
  const markers: BeatMarker[] = [
    { id: "bar-0", time: 0, type: "bar" },
    { id: "beat-1", time: 1, type: "beat" },
    { id: "beat-2", time: 2, type: "beat" },
    { id: "bar-3", time: 3, type: "bar" },
    { id: "beat-4", time: 4, type: "beat" },
    { id: "beat-5", time: 5, type: "beat" },
    { id: "bar-6", time: 6, type: "bar" },
    { id: "beat-7", time: 7, type: "beat" },
    { id: "beat-8", time: 8, type: "beat" },
    { id: "bar-9", time: 9, type: "bar" },
  ];
  const notes = [
    {
      pitch: 60,
      velocity: 90,
      channel: 0,
      track: 0,
      startTime: 2.8,
      endTime: 3.3,
      duration: 0.5,
    },
  ];
  const preview = buildNotationPreviewData(notes, markers, 2, 4, 4);

  assert.ok(preview);
  assert.deepEqual(
    preview.measures.map((measure) => measure.numerator),
    [3, 3],
  );
  assert.equal(preview.denominator, 4);
  assert.equal(preview.measures[0].fragments[0].tieToNext, true);
  assert.equal(preview.measures[1].fragments[0].tieFromPrevious, true);
  assert.equal(preview.measures[0].fragments[0].endPosition, 0.75);
  assert.equal(preview.measures[1].fragments[0].startPosition, 0.75);
});

void test("notation voice assignment splits overlapping lines and merges near-simultaneous chords", () => {
  const gridStep = 1 / 16;
  const measure = {
    startTime: 0,
    endTime: 4,
    startPosition: 0,
    endPosition: 1,
    numerator: 4,
    fragments: [
      {
        sourceId: 0,
        pitch: 64,
        startPosition: 0,
        endPosition: 0.5,
        tieFromPrevious: false,
        tieToNext: false,
      },
      {
        sourceId: 1,
        pitch: 67,
        startPosition: gridStep,
        endPosition: 0.25,
        tieFromPrevious: false,
        tieToNext: false,
      },
      {
        sourceId: 2,
        pitch: 72,
        startPosition: 0.25,
        endPosition: 0.5,
        tieFromPrevious: false,
        tieToNext: false,
      },
    ],
  };

  const grouped = groupMeasureEvents(measure, "treble", gridStep, 16);
  const lanes = assignVoices(grouped);

  assert.equal(lanes.length, 2);
  assert.deepEqual(lanes[0].events[0].pitches, [64, 67]);
  assert.equal(lanes[0].events[0].soundingEndSlot, 8);
  assert.deepEqual(lanes[1].events[0].pitches, [72]);
  assert.equal(lanes[1].events[0].startSlot, 4);
});

void test("notation staccato detection respects gate ratio and excludes tied notes", () => {
  const measure = {
    startTime: 0,
    endTime: 4,
    startPosition: 0,
    endPosition: 1,
    numerator: 4,
    fragments: [
      {
        sourceId: 0,
        pitch: 60,
        startPosition: 0,
        endPosition: 1 / 16,
        tieFromPrevious: false,
        tieToNext: false,
      },
      {
        sourceId: 1,
        pitch: 62,
        startPosition: 4 / 16,
        endPosition: 7 / 16,
        tieFromPrevious: false,
        tieToNext: false,
      },
      {
        sourceId: 2,
        pitch: 64,
        startPosition: 8 / 16,
        endPosition: 9 / 16,
        tieFromPrevious: false,
        tieToNext: true,
      },
    ],
  };

  const { lanes, measureSlots } = prepareMeasureVoices(measure, "treble", 4, 4);
  assert.equal(measureSlots, 16);
  assert.equal(lanes.length, 1);
  assert.deepEqual(
    lanes[0].events.map((event) => ({
      start: event.startSlot,
      end: event.endSlot,
      soundingEnd: event.soundingEndSlot,
      staccato: event.isStaccato,
    })),
    [
      { start: 0, end: 4, soundingEnd: 1, staccato: true },
      { start: 4, end: 8, soundingEnd: 7, staccato: false },
      { start: 8, end: 16, soundingEnd: 9, staccato: false },
    ],
  );

  const directEvents = [
    {
      startSlot: 12,
      endSlot: 20,
      soundingEndSlot: 20,
      pitches: [67],
      fragments: [],
      isStaccato: false,
    },
  ];
  applyNominalMetricDurations(directEvents, 16);
  assert.equal(directEvents[0].soundingEndSlot, 16);
  assert.equal(directEvents[0].endSlot, 16);
  assert.equal(directEvents[0].isStaccato, false);
});

void test("notation rhythm scales with denominator and supports triplets", () => {
  const markers: BeatMarker[] = [
    { id: "bar-0", time: 0, type: "bar" },
    { id: "beat-1", time: 1, type: "beat" },
    { id: "beat-2", time: 2, type: "beat" },
    { id: "bar-3", time: 3, type: "bar" },
  ];
  const note = {
    pitch: 64,
    velocity: 80,
    channel: 0,
    track: 0,
    startTime: 0.26,
    endTime: 0.8,
    duration: 0.54,
  };
  const quarterGrid = buildNotationPreviewData([note], markers, 1, 4, 4);
  const eighthGrid = buildNotationPreviewData([note], markers, 1, 8, 4);
  const tripletGrid = buildNotationPreviewData([note], markers, 1, 4, 3);

  assert.ok(quarterGrid && eighthGrid && tripletGrid);
  assert.equal(quarterGrid.measures[0].fragments[0].startPosition, 0.0625);
  assert.equal(eighthGrid.measures[0].fragments[0].startPosition, 0.03125);
  assert.deepEqual(decomposeNotationSlots(1, 4, 4), [
    { duration: "16", slots: 1 },
  ]);
  assert.deepEqual(decomposeNotationSlots(1, 8, 4), [
    { duration: "32", slots: 1 },
  ]);
  assert.ok(
    Math.abs(tripletGrid.measures[0].fragments[0].startPosition - 1 / 12) <
      1e-6,
  );
});

void test("notation preview formats minor keys for VexFlow key signatures", () => {
  const markers: BeatMarker[] = [
    { id: "bar-0", time: 0, type: "bar" },
    { id: "beat-1", time: 1, type: "beat" },
    { id: "beat-2", time: 2, type: "beat" },
    { id: "bar-3", time: 3, type: "bar" },
    { id: "beat-4", time: 4, type: "beat" },
    { id: "beat-5", time: 5, type: "beat" },
    { id: "bar-6", time: 6, type: "bar" },
  ];
  const pitches = [62, 65, 69, 72, 74, 77, 81, 84, 62, 69, 74, 77, 81];
  const notes = pitches.map((pitch, index) => ({
    pitch,
    velocity: 80,
    channel: 0,
    track: 0,
    startTime: index * 0.1,
    endTime: index * 0.1 + 0.05,
    duration: 0.05,
  }));
  const preview = buildNotationPreviewData(notes, markers, 1, 4, 4);

  assert.ok(preview);
  assert.equal(preview.keyLabel, "D minor");
  assert.equal(preview.keySignature, "Dm");
});

void test("notation durations decompose measure gaps into readable values", () => {
  assert.deepEqual(decomposeNotationSlots(8, 4, 4), [
    { duration: "h", slots: 8 },
  ]);
  assert.deepEqual(decomposeNotationSlots(6, 4, 4), [
    { duration: "qd", slots: 6 },
  ]);
});
