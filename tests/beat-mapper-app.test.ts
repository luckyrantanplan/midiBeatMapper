import assert from "node:assert/strict";
import { test } from "node:test";
import {
  BeatMapperApp,
  selectMarkerIdsInTimeRange,
  stretchSelectedMarkers,
  stretchAroundSplit,
  translateAfterRightEdge,
  translateSelectedMarkersAndSuffix,
} from "../src/ts/beat-mapper-app.ts";
import { EditHistory } from "../src/ts/edit-history.ts";
import {
  getNotationWindow,
  inferKeySignature,
  quantizeNoteOnsets,
  staffForPianoPitch,
  timeToBeatPosition,
} from "../src/ts/music-theory.ts";
import {
  buildNotationPreviewData,
  decomposeNotationSlots,
} from "../src/ts/notation-preview.ts";
import {
  getPlaybackTimeStep,
  getScaledNoteDuration,
} from "../src/ts/web-audio-midi-player.ts";
import type { BeatMarker } from "../src/ts/types.ts";

type TestMarker = Pick<BeatMarker, "id" | "time"> &
  Partial<Pick<BeatMarker, "type">>;

function createApp(
  markers: TestMarker[],
  selectedIds: BeatMarker["id"][] = [],
): BeatMapperApp {
  const typedMarkers: BeatMarker[] = markers.map((marker) => ({
    id: marker.id,
    time: marker.time,
    type: marker.type ?? "beat",
  }));
  return Object.assign(
    Object.create(BeatMapperApp.prototype) as BeatMapperApp,
    {
      markers: typedMarkers,
      history: new EditHistory(100),
      markerDragBefore: null,
      selectedMarkerIds: new Set(selectedIds),
      selectedMarkerId: null,
      draggingMarkerId: null,
      markerDragState: null,
      player: {
        scheduleResetCount: 0,
        resetSchedule() {
          this.scheduleResetCount += 1;
        },
      },
      pixelsPerSecond: 100,
      snapTimeToNearestNote: (time: number) => time,
      statsUpdateCount: 0,
      toastMessages: [] as string[],
      showToast(message: string) {
        this.toastMessages.push(message);
      },
      updateStats() {
        this.statsUpdateCount += 1;
      },
      sortMarkers() {
        this.markers.sort((a, b) => a.time - b.time);
      },
    },
  );
}

void test("range selection includes both endpoints and beat and bar markers", () => {
  const markers: BeatMarker[] = [
    { id: "before", time: 0.9, type: "bar" },
    { id: "start", time: 1, type: "bar" },
    { id: "middle", time: 1.5, type: "beat" },
    { id: "end", time: 2, type: "beat" },
    { id: "after", time: 2.1, type: "bar" },
  ];

  assert.deepEqual(
    [...selectMarkerIdsInTimeRange(markers, 2, 1)],
    ["start", "middle", "end"],
  );
});

void test("left-edge drag translates one selected marker and its right suffix", () => {
  const app = createApp([
    { id: "before", time: 0.5 },
    { id: "selected", time: 1 },
    { id: "later", time: 2 },
    { id: "later-2", time: 3 },
  ]);
  app.selectedMarkerIds = new Set(["selected"]);
  app.beginMarkerDrag("selected", "left-edge", 100);
  app.moveMarkerTo(1.5);

  assert.deepEqual(
    app.markers.map((marker) => marker.time),
    [0.5, 1.5, 2.5, 3.5],
  );
});

void test("left-edge movement is clamped at the previous marker or time zero", () => {
  const app = createApp([
    { id: "previous", time: 0.5 },
    { id: "selected", time: 1.2 },
    { id: "later", time: 2 },
  ]);
  app.beginMarkerDrag("selected", "left-edge");
  app.moveMarkerTo(0.1);
  assert.deepEqual(
    app.markers.map((marker) => marker.time),
    [0.5, 0.5, 1.3],
  );

  const firstMarkerApp = createApp([
    { id: "selected", time: 0.5 },
    { id: "later", time: 1.2 },
  ]);
  firstMarkerApp.beginMarkerDrag("selected", "left-edge");
  firstMarkerApp.moveMarkerTo(0);
  assert.deepEqual(
    firstMarkerApp.markers.map((marker) => marker.time),
    [0, 0.7],
  );
});

void test("left-edge drag translates a selected group and its right suffix", () => {
  const app = createApp(
    [
      { id: "before", time: 0.5 },
      { id: "left", time: 1 },
      { id: "middle", time: 2 },
      { id: "right", time: 3 },
      { id: "suffix-1", time: 4 },
      { id: "suffix-2", time: 5 },
    ],
    ["left", "middle", "right"],
  );
  app.beginMarkerDrag("left", "left-edge", 100);
  app.moveMarkerTo(1.5);

  assert.deepEqual(
    app.markers.map((marker) => marker.time),
    [0.5, 1.5, 2.5, 3.5, 4.5, 5.5],
  );
});

void test("left-edge suffix membership uses original marker times", () => {
  const markers: BeatMarker[] = [
    { id: "before", time: 0.5, type: "beat" },
    { id: "left", time: 1, type: "beat" },
    { id: "middle", time: 2, type: "beat" },
    { id: "right", time: 3, type: "bar" },
    { id: "suffix", time: 4, type: "beat" },
  ];
  const selected = new Set<BeatMarker["id"]>(["middle", "right"]);
  const originalTimes = markers.map((marker) => marker.time);
  translateSelectedMarkersAndSuffix(markers, selected, originalTimes, 3, -0.5);
  assert.deepEqual(
    markers.map((marker) => marker.time),
    [0.5, 1, 1.5, 2.5, 3.5],
  );
});

void test("right-edge stretch moves selected markers and only the right suffix", () => {
  const markers: BeatMarker[] = [
    { id: "outside-left", time: 0.5, type: "beat" },
    { id: "left", time: 1, type: "beat" },
    { id: "middle", time: 2, type: "beat" },
    { id: "right", time: 3, type: "bar" },
    { id: "suffix-1", time: 4, type: "beat" },
    { id: "suffix-2", time: 5, type: "beat" },
  ];
  const selected = new Set<BeatMarker["id"]>(["left", "middle", "right"]);

  stretchSelectedMarkers(markers, selected, 1, 3, 1, 5);
  translateAfterRightEdge(markers, selected, 3, 2);

  assert.deepEqual(
    markers.map((marker) => marker.time),
    [0.5, 1, 3, 5, 6, 7],
  );
});

void test("right-edge drag stretches past the suffix and translates it freely", () => {
  const app = createApp(
    [
      { id: "outside-left", time: 0.5 },
      { id: "left", time: 1 },
      { id: "middle", time: 2 },
      { id: "right", time: 3 },
      { id: "suffix-1", time: 4 },
      { id: "suffix-2", time: 5 },
    ],
    ["left", "middle", "right"],
  );
  app.beginMarkerDrag("right", "right-edge", 300);
  app.moveMarkerTo(7);

  assert.deepEqual(
    app.markers.map((marker) => [marker.id, marker.time]),
    [
      ["outside-left", 0.5],
      ["left", 1],
      ["middle", 4],
      ["right", 7],
      ["suffix-1", 8],
      ["suffix-2", 9],
    ],
  );
});

void test("interior stretch squeezes and stretches around the moving split", () => {
  const markers: BeatMarker[] = [
    { id: "left", time: 1, type: "beat" },
    { id: "middle", time: 2, type: "beat" },
    { id: "right", time: 3, type: "bar" },
  ];
  const selected = new Set<BeatMarker["id"]>(["left", "middle", "right"]);

  stretchAroundSplit(markers, selected, 1, 2, 3, 2.5);

  assert.deepEqual(
    markers.map((marker) => marker.time),
    [1, 2.5, 3],
  );
});

void test("note snapping determines the right-edge position", () => {
  const app = createApp(
    [
      { id: "left", time: 1 },
      { id: "right", time: 3 },
    ],
    ["left", "right"],
  );
  app.snapTimeToNearestNote = (time) => time - 0.2;
  app.beginMarkerDrag("right", "right-edge", 300);
  app.moveMarkerTo(4);
  assert.deepEqual(
    app.markers.map((marker) => marker.time),
    [1.0, 3.8],
  );
});

void test("individual drag keeps its anchor while sorting across other markers", () => {
  const app = createApp([
    { id: "before", time: 1 },
    { id: "dragged", time: 2 },
    { id: "after", time: 3 },
  ]);
  app.beginMarkerDrag("dragged", "individual", 200);

  assert.equal(app.markerDragTargetTime(250), 2.5);
  app.moveMarkerTo(app.markerDragTargetTime(250));
  assert.deepEqual(
    app.markers.map((marker) => [marker.id, marker.time]),
    [
      ["before", 1],
      ["dragged", 2.5],
      ["after", 3],
    ],
  );

  assert.equal(app.markerDragTargetTime(350), 3.5);
  app.moveMarkerTo(app.markerDragTargetTime(350));
  assert.deepEqual(
    app.markers.map((marker) => [marker.id, marker.time]),
    [
      ["before", 1],
      ["after", 3],
      ["dragged", 3.5],
    ],
  );

  assert.equal(app.markerDragTargetTime(400), 4);
  app.moveMarkerTo(app.markerDragTargetTime(400));
  assert.deepEqual(
    app.markers.map((marker) => [marker.id, marker.time]),
    [
      ["before", 1],
      ["after", 3],
      ["dragged", 4],
    ],
  );
});

void test("beat/bar marker drags outside Selection mode remain individual", () => {
  const app = createApp([
    { id: "first", time: 0 },
    { id: "selected", time: 1 },
    { id: "later", time: 2 },
  ]);
  app.beginMarkerDrag("selected", "individual", 100);
  app.moveMarkerTo(1.5);

  assert.deepEqual(
    app.markers.map((marker) => marker.time),
    [0, 1.5, 2],
  );
});

void test("one marker drag creates one undo step and restores its original position", () => {
  const app = createApp([
    { id: "first", time: 0 },
    { id: "dragged", time: 1 },
    { id: "last", time: 2 },
  ]);
  app.beginMarkerDrag("dragged", "individual", 100);
  app.moveMarkerTo(1.4);
  app.moveMarkerTo(1.6);
  app.commitMarkerDragHistory();

  assert.equal(app.history.size, 1);
  assert.deepEqual(
    app.markers.map((marker) => marker.time),
    [0, 1.6, 2],
  );
  app.undoEdit();
  assert.deepEqual(
    app.markers.map((marker) => marker.time),
    [0, 1, 2],
  );
  assert.equal(app.history.size, 0);
});

void test("marker additions and deletions can both be undone", () => {
  const app = createApp([]);
  app.addMarker(1, "bar");
  assert.equal(app.markers.length, 1);
  app.undoEdit();
  assert.equal(app.markers.length, 0);

  app.addMarker(2, "beat");
  const markerId = app.markers[0].id;
  app.deleteMarker(markerId);
  assert.equal(app.markers.length, 0);
  app.undoEdit();
  assert.deepEqual(
    app.markers.map((marker) => ({ time: marker.time, type: marker.type })),
    [{ time: 2, type: "beat" }],
  );
});

void test("changing a marker type preserves its position and is undoable", () => {
  const app = createApp([{ id: "beat", time: 1.2345 }]);

  app.setMarkerType("beat", "bar");

  assert.deepEqual(app.markers, [{ id: "beat", time: 1.2345, type: "bar" }]);
  assert.equal(app.selectedMarkerId, "beat");
  assert.equal(app.history.size, 1);

  app.undoEdit();

  assert.deepEqual(app.markers, [{ id: "beat", time: 1.2345, type: "beat" }]);

  app.setMarkerType("beat", "bar");
  app.setMarkerType("beat", "beat");

  assert.deepEqual(app.markers, [{ id: "beat", time: 1.2345, type: "beat" }]);
  assert.equal(app.history.size, 2);

  app.undoEdit();

  assert.deepEqual(app.markers, [{ id: "beat", time: 1.2345, type: "bar" }]);
});

void test("undo history discards the oldest snapshot at its configured limit", () => {
  const history = new EditHistory<number>(2);
  history.push(1);
  history.push(2);
  history.push(3);

  assert.equal(history.size, 2);
  assert.equal(history.undo(), 3);
  assert.equal(history.undo(), 2);
  assert.equal(history.undo(), null);
});

void test("quantization uses beat-map interpolation and preserves note duration", () => {
  const markers: BeatMarker[] = [
    { id: "bar", time: 0, type: "bar" },
    { id: "beat-1", time: 0.5, type: "beat" },
    { id: "beat-2", time: 1.5, type: "beat" },
  ];
  const note = {
    pitch: 60,
    velocity: 90,
    channel: 0,
    track: 1,
    startTime: 0.4,
    endTime: 0.7,
    duration: 0.3,
  };
  const quantized = quantizeNoteOnsets([note], markers, 4);

  assert.ok(quantized);
  assert.equal(quantized[0].startTime, 0.375);
  assert.equal(quantized[0].endTime, 0.675);
  assert.equal(quantized[0].duration, note.duration);
  assert.equal(quantized[0].pitch, note.pitch);
  assert.equal(note.startTime, 0.4);
  assert.equal(timeToBeatPosition(markers, 0.375), 0.75);
});

void test("triplet quantization snaps to thirds of the beat and rejects missing grids", () => {
  const markers: BeatMarker[] = [
    { id: "bar", time: 0, type: "bar" },
    { id: "beat", time: 0.6, type: "beat" },
  ];
  const note = {
    pitch: 64,
    velocity: 80,
    channel: 0,
    track: 0,
    startTime: 0.29,
    endTime: 0.49,
    duration: 0.2,
  };
  const triplet = quantizeNoteOnsets([note], markers, 3);

  assert.ok(triplet);
  assert.equal(triplet[0].startTime, 0.2);
  assert.equal(quantizeNoteOnsets([note], [], 3), null);
  assert.equal(
    quantizeNoteOnsets(
      [note],
      [
        { id: "same-1", time: 0, type: "bar" },
        { id: "same-2", time: 0, type: "beat" },
      ],
      3,
    ),
    null,
  );
});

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

void test("half- and quarter-speed playback scale time and note lengths together", () => {
  assert.equal(getPlaybackTimeStep(1, 0.5), 0.5);
  assert.equal(getScaledNoteDuration(2, 0.5), 4);
  assert.equal(getPlaybackTimeStep(1, 0.25), 0.25);
  assert.equal(getScaledNoteDuration(2, 0.25), 8);
});
