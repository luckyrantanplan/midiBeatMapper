import assert from "node:assert/strict";
import { test } from "node:test";
import { EditHistory } from "../src/ts/edit-history.ts";
import {
  computeMarkerDisplayItems,
  selectMarkerIdsInTimeRange,
  stretchAroundSplit,
  stretchSelectedMarkers,
  translateAfterRightEdge,
  translateSelectedMarkersAndSuffix,
} from "../src/ts/marker-geometry.ts";
import {
  editSnapshotsEqual,
  MarkerTimelineModel,
} from "../src/ts/marker-timeline-model.ts";
import { quantizeNoteOnsets, timeToBeatPosition } from "../src/ts/music-theory.ts";
import {
  clampFrameDeltaSeconds,
  getPlaybackTimeStep,
  getScaledNoteDuration,
} from "../src/ts/web-audio-midi-player.ts";
import type { BeatMarker } from "../src/ts/types.ts";

type TestMarker = Pick<BeatMarker, "id" | "time"> &
  Partial<Pick<BeatMarker, "type">>;

interface TestTimelineHarness {
  timeline: MarkerTimelineModel;
  snapTimeToNearestNote: (time: number) => number;
  getUndoResetCount: () => number;
  getStatsUpdateCount: () => number;
}

function createTimeline(
  markers: TestMarker[],
  selectedIds: BeatMarker["id"][] = [],
): TestTimelineHarness {
  let statsUpdateCount = 0;
  let undoResetCount = 0;
  let snapFn = (time: number): number => time;

  const timeline = new MarkerTimelineModel({
    getMidiData: () => null,
    snapTimeToNearestNote: (time) => snapFn(time),
    onMarkersChanged: () => {
      statsUpdateCount += 1;
    },
    onUndoApplied: () => {
      undoResetCount += 1;
    },
  });

  timeline.markers = markers.map((marker) => ({
    id: marker.id,
    time: marker.time,
    type: marker.type ?? "beat",
  }));
  timeline.selectedMarkerIds = new Set(selectedIds);

  return {
    timeline,
    get snapTimeToNearestNote() {
      return snapFn;
    },
    set snapTimeToNearestNote(fn: (time: number) => number) {
      snapFn = fn;
    },
    getUndoResetCount: () => undoResetCount,
    getStatsUpdateCount: () => statsUpdateCount,
  };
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

void test("computeMarkerDisplayItems derives bar, beat, and BPM once", () => {
  const items = computeMarkerDisplayItems([
    { id: 1, time: 0, type: "bar" },
    { id: 2, time: 0.5, type: "beat" },
    { id: 3, time: 1, type: "beat" },
    { id: 4, time: 1.75, type: "bar" },
  ]);

  assert.deepEqual(
    items.map((item) => ({
      id: item.marker.id,
      bar: item.barNumber,
      beat: item.beatInBar,
      bpm: item.segmentBpmText,
    })),
    [
      { id: 1, bar: 1, beat: 1, bpm: "120" },
      { id: 2, bar: 1, beat: 2, bpm: "120" },
      { id: 3, bar: 1, beat: 3, bpm: "80" },
      { id: 4, bar: 2, beat: 1, bpm: "" },
    ],
  );
});

void test("left-edge drag translates one selected marker and its right suffix", () => {
  const { timeline } = createTimeline([
    { id: "before", time: 0.5 },
    { id: "selected", time: 1 },
    { id: "later", time: 2 },
    { id: "later-2", time: 3 },
  ]);
  timeline.selectedMarkerIds = new Set(["selected"]);
  timeline.beginMarkerDrag("selected", "left-edge", 100, 1);
  timeline.moveMarkerTo(1.5);

  assert.deepEqual(
    timeline.markers.map((marker) => marker.time),
    [0.5, 1.5, 2.5, 3.5],
  );
});

void test("left-edge movement is clamped at the previous marker or time zero", () => {
  const { timeline } = createTimeline([
    { id: "previous", time: 0.5 },
    { id: "selected", time: 1.2 },
    { id: "later", time: 2 },
  ]);
  timeline.beginMarkerDrag("selected", "left-edge", 0, 1.2);
  timeline.moveMarkerTo(0.1);
  assert.deepEqual(
    timeline.markers.map((marker) => marker.time),
    [0.5, 0.5, 1.3],
  );

  const first = createTimeline([
    { id: "selected", time: 0.5 },
    { id: "later", time: 1.2 },
  ]).timeline;
  first.beginMarkerDrag("selected", "left-edge", 0, 0.5);
  first.moveMarkerTo(0);
  assert.deepEqual(
    first.markers.map((marker) => marker.time),
    [0, 0.7],
  );
});

void test("left-edge drag translates a selected group and its right suffix", () => {
  const { timeline } = createTimeline(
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
  timeline.beginMarkerDrag("left", "left-edge", 100, 1);
  timeline.moveMarkerTo(1.5);

  assert.deepEqual(
    timeline.markers.map((marker) => marker.time),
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
  const { timeline } = createTimeline(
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
  timeline.beginMarkerDrag("right", "right-edge", 300, 3);
  timeline.moveMarkerTo(7);

  assert.deepEqual(
    timeline.markers.map((marker) => [marker.id, marker.time]),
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
  const harness = createTimeline(
    [
      { id: "left", time: 1 },
      { id: "right", time: 3 },
    ],
    ["left", "right"],
  );
  harness.snapTimeToNearestNote = (time) => time - 0.2;
  harness.timeline.beginMarkerDrag("right", "right-edge", 300, 3);
  harness.timeline.moveMarkerTo(4);
  assert.deepEqual(
    harness.timeline.markers.map((marker) => marker.time),
    [1.0, 3.8],
  );
});

void test("individual drag keeps its anchor while sorting across other markers", () => {
  const { timeline } = createTimeline([
    { id: "before", time: 1 },
    { id: "dragged", time: 2 },
    { id: "after", time: 3 },
  ]);
  const xToTime = (px: number): number => px / 100;
  timeline.beginMarkerDrag("dragged", "individual", 200, 2);

  assert.equal(timeline.markerDragTargetTime(250, 100, xToTime), 2.5);
  timeline.moveMarkerTo(timeline.markerDragTargetTime(250, 100, xToTime));
  assert.deepEqual(
    timeline.markers.map((marker) => [marker.id, marker.time]),
    [
      ["before", 1],
      ["dragged", 2.5],
      ["after", 3],
    ],
  );

  assert.equal(timeline.markerDragTargetTime(350, 100, xToTime), 3.5);
  timeline.moveMarkerTo(timeline.markerDragTargetTime(350, 100, xToTime));
  assert.deepEqual(
    timeline.markers.map((marker) => [marker.id, marker.time]),
    [
      ["before", 1],
      ["after", 3],
      ["dragged", 3.5],
    ],
  );

  assert.equal(timeline.markerDragTargetTime(400, 100, xToTime), 4);
  timeline.moveMarkerTo(timeline.markerDragTargetTime(400, 100, xToTime));
  assert.deepEqual(
    timeline.markers.map((marker) => [marker.id, marker.time]),
    [
      ["before", 1],
      ["after", 3],
      ["dragged", 4],
    ],
  );
});

void test("one marker drag creates one undo step and supports redo", () => {
  const harness = createTimeline([
    { id: "first", time: 0 },
    { id: "dragged", time: 1 },
    { id: "last", time: 2 },
  ]);
  const { timeline } = harness;
  timeline.beginMarkerDrag("dragged", "individual", 100, 1);
  timeline.moveMarkerTo(1.4);
  timeline.moveMarkerTo(1.6);
  timeline.commitMarkerDragHistory();

  assert.equal(timeline.history.size, 1);
  assert.equal(timeline.undoEdit(), true);
  assert.deepEqual(
    timeline.markers.map((marker) => marker.time),
    [0, 1, 2],
  );
  assert.equal(timeline.history.canRedo, true);
  assert.equal(timeline.redoEdit(), true);
  assert.deepEqual(
    timeline.markers.map((marker) => marker.time),
    [0, 1.6, 2],
  );
  assert.equal(harness.getUndoResetCount(), 2);
});

void test("multi-delete, nudging, and subdivision are single undoable edits", () => {
  const { timeline } = createTimeline(
    [
      { id: "b1", time: 0, type: "bar" },
      { id: "t1", time: 0.4, type: "beat" },
      { id: "t2", time: 1.2, type: "beat" },
      { id: "b2", time: 2, type: "bar" },
    ],
    ["t1", "t2"],
  );

  assert.equal(timeline.nudgeSelectedMarkers(0.01), true);
  assert.deepEqual(
    timeline.markers.map((marker) => marker.time),
    [0, 0.41, 1.21, 2],
  );

  assert.equal(timeline.deleteSelectedMarkers(), 2);
  assert.deepEqual(
    timeline.markers.map((marker) => marker.id),
    ["b1", "b2"],
  );

  assert.equal(timeline.subdivideRange(4, 1), true);
  assert.deepEqual(
    timeline.markers.map((marker) => marker.time),
    [0, 0.5, 1, 1.5, 2],
  );

  assert.equal(timeline.undoEdit(), true);
  assert.equal(timeline.markers.length, 2);
  assert.equal(timeline.undoEdit(), true);
  assert.equal(timeline.markers.length, 4);
});

void test("marker additions and deletions can both be undone with deterministic IDs", () => {
  const { timeline } = createTimeline([]);
  timeline.addMarker(1, "bar");
  const firstId = timeline.markers[0].id;
  timeline.addMarker(2, "beat");
  const secondId = timeline.markers[1].id;
  assert.notEqual(firstId, secondId);
  assert.equal(typeof firstId, "number");
  assert.equal(typeof secondId, "number");

  timeline.deleteMarker(secondId);
  assert.equal(timeline.markers.length, 1);
  timeline.undoEdit();
  assert.deepEqual(
    timeline.markers.map((marker) => ({ time: marker.time, type: marker.type })),
    [
      { time: 1, type: "bar" },
      { time: 2, type: "beat" },
    ],
  );
  timeline.undoEdit();
  timeline.undoEdit();
  assert.equal(timeline.markers.length, 0);
});

void test("changing a marker type preserves its position and is undoable", () => {
  const { timeline } = createTimeline([{ id: "beat", time: 1.2345 }]);

  timeline.setMarkerType("beat", "bar");
  assert.deepEqual(timeline.markers, [
    { id: "beat", time: 1.2345, type: "bar" },
  ]);
  timeline.undoEdit();
  assert.deepEqual(timeline.markers, [
    { id: "beat", time: 1.2345, type: "beat" },
  ]);
});

void test("editSnapshotsEqual compares snapshots structurally without JSON serialization", () => {
  const base = {
    markers: [{ id: 1, time: 0.5, type: "bar" as const }],
    noteTimings: [{ startTime: 0.5, endTime: 1, duration: 0.5 }],
    midiDuration: 4,
  };
  const same = {
    markers: [{ id: 1, time: 0.5, type: "bar" as const }],
    noteTimings: [{ startTime: 0.5, endTime: 1, duration: 0.5 }],
    midiDuration: 4,
  };
  assert.equal(editSnapshotsEqual(base, same), true);
  assert.equal(
    editSnapshotsEqual(base, {
      ...same,
      markers: [{ id: 1, time: 0.6, type: "bar" as const }],
    }),
    false,
  );
  assert.equal(
    editSnapshotsEqual(base, { ...same, midiDuration: 5 }),
    false,
  );
});

void test("EditHistory supports redo and discards redo on new push", () => {
  const history = new EditHistory<number>(2);
  history.push(1);
  history.push(2);
  history.push(3);

  assert.equal(history.size, 2);
  assert.equal(history.undo(4), 3);
  assert.equal(history.redoSize, 1);
  assert.equal(history.redo(3), 4);
  assert.equal(history.undo(4), 3);
  history.push(10);
  assert.equal(history.canRedo, false);
});

void test("quantization uses precomputed intervals and preserves note duration", () => {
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

void test("half- and quarter-speed playback scale time and clamp frame deltas", () => {
  assert.equal(getPlaybackTimeStep(1, 0.5), 0.5);
  assert.equal(getScaledNoteDuration(2, 0.5), 4);
  assert.equal(getPlaybackTimeStep(1, 0.25), 0.25);
  assert.equal(getScaledNoteDuration(2, 0.25), 8);
  assert.equal(clampFrameDeltaSeconds(5.0), 0.1);
  assert.equal(clampFrameDeltaSeconds(-0.5), 0);
  assert.equal(clampFrameDeltaSeconds(0.016), 0.016);
});
