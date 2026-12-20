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
import { MidiBinaryEngine } from "../src/ts/midi-binary-engine.ts";
import {
  getNotationWindow,
  inferKeySignature,
  quantizeNoteOnsets,
  staffForPianoPitch,
  timeToBeatPosition,
} from "../src/ts/music-theory.ts";
import {
  applyNominalMetricDurations,
  assignVoices,
  buildNotationPreviewData,
  decomposeNotationSlots,
  groupMeasureEvents,
  prepareMeasureVoices,
} from "../src/ts/notation-preview.ts";
import {
  clampFrameDeltaSeconds,
  getPlaybackTimeStep,
  getScaledNoteDuration,
} from "../src/ts/web-audio-midi-player.ts";
import type { BeatMarker, MidiData } from "../src/ts/types.ts";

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

function buildMidiFile(tracks: number[][], ppq = 480): ArrayBuffer {
  const mthd = [
    0x4d,
    0x54,
    0x68,
    0x64,
    0x00,
    0x00,
    0x00,
    0x06,
    0x00,
    0x01,
    (tracks.length >> 8) & 0xff,
    tracks.length & 0xff,
    (ppq >> 8) & 0xff,
    ppq & 0xff,
  ];
  const bytes = [...mthd];
  for (const track of tracks) {
    bytes.push(
      0x4d,
      0x54,
      0x72,
      0x6b,
      (track.length >> 24) & 0xff,
      (track.length >> 16) & 0xff,
      (track.length >> 8) & 0xff,
      track.length & 0xff,
      ...track,
    );
  }
  return new Uint8Array(bytes).buffer;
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

void test("beat/bar marker drags outside Selection mode remain individual", () => {
  const { timeline } = createTimeline([
    { id: "first", time: 0 },
    { id: "selected", time: 1 },
    { id: "later", time: 2 },
  ]);
  timeline.beginMarkerDrag("selected", "individual", 100, 1);
  timeline.moveMarkerTo(1.5);

  assert.deepEqual(
    timeline.markers.map((marker) => marker.time),
    [0, 1.5, 2],
  );
});

void test("one marker drag creates one undo step and restores its original position", () => {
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
  assert.deepEqual(
    timeline.markers.map((marker) => marker.time),
    [0, 1.6, 2],
  );
  assert.equal(timeline.undoEdit(), true);
  assert.deepEqual(
    timeline.markers.map((marker) => marker.time),
    [0, 1, 2],
  );
  assert.equal(timeline.history.size, 0);
  assert.equal(harness.getUndoResetCount(), 1);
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
    timeline.markers.map((marker) => ({
      time: marker.time,
      type: marker.type,
    })),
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
  assert.equal(timeline.selectedMarkerId, "beat");
  assert.equal(timeline.history.size, 1);

  timeline.undoEdit();

  assert.deepEqual(timeline.markers, [
    { id: "beat", time: 1.2345, type: "beat" },
  ]);

  timeline.setMarkerType("beat", "bar");
  timeline.setMarkerType("beat", "beat");

  assert.deepEqual(timeline.markers, [
    { id: "beat", time: 1.2345, type: "beat" },
  ]);
  assert.equal(timeline.history.size, 2);

  timeline.undoEdit();

  assert.deepEqual(timeline.markers, [
    { id: "beat", time: 1.2345, type: "bar" },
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
  const changedMarker = {
    ...same,
    markers: [{ id: 1, time: 0.6, type: "bar" as const }],
  };
  const changedNote = {
    ...same,
    noteTimings: [{ startTime: 0.5, endTime: 1.1, duration: 0.6 }],
  };

  assert.equal(editSnapshotsEqual(base, same), true);
  assert.equal(editSnapshotsEqual(base, changedMarker), false);
  assert.equal(editSnapshotsEqual(base, changedNote), false);
  assert.equal(editSnapshotsEqual(base, { ...same, midiDuration: 5 }), false);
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

void test("MidiBinaryEngine parses running status, tempo changes, and non-note events", () => {
  const tempoTrack = [
    0x00,
    0xff,
    0x58,
    0x04,
    0x03,
    0x02,
    0x18,
    0x08, // 3/4 at tick 0
    0x00,
    0xff,
    0x51,
    0x03,
    0x07,
    0xa1,
    0x20, // 120 BPM (500000 uspb)
    0x83,
    0x60,
    0xff,
    0x51,
    0x03,
    0x0f,
    0x42,
    0x40, // tick 480: 60 BPM (1000000 uspb)
    0x00,
    0xff,
    0x2f,
    0x00,
  ];
  // Use running status for NoteOn (0x90) and NoteOn velocity=0 as NoteOff
  const noteTrack = [
    0x00,
    0xc0,
    0x05, // Program Change ch0 -> 5 at tick 0
    0x00,
    0x90,
    60,
    100, // C4 on at tick 0 (0.0s)
    0x83,
    0x60,
    64,
    90, // E4 on via running status at tick 480 (0.5s)
    0x83,
    0x60,
    60,
    0, // C4 off via vel=0 at tick 960 (1.5s)
    0x00,
    64,
    0, // E4 off via vel=0 at tick 960 (1.5s)
    0x00,
    0xff,
    0x2f,
    0x00,
  ];
  const parsed = MidiBinaryEngine.parse(buildMidiFile([tempoTrack, noteTrack]));

  assert.equal(parsed.ppq, 480);
  assert.equal(parsed.originalTimeSigs[0]?.numerator, 3);
  assert.equal(parsed.originalTimeSigs[0]?.denominator, 4);
  assert.equal(parsed.originalTempos.length, 2);
  assert.equal(parsed.originalTempos[1]?.time, 0.5);
  assert.equal(parsed.nonNoteEvents.length, 1);
  assert.equal(parsed.nonNoteEvents[0]?.status, 0xc0);
  assert.equal(parsed.nonNoteEvents[0]?.param1, 5);
  assert.equal(parsed.nonNoteEvents[0]?.param2, null);

  assert.equal(parsed.notes.length, 2);
  assert.equal(parsed.notes[0]?.pitch, 60);
  assert.equal(parsed.notes[0]?.startTime, 0);
  assert.equal(parsed.notes[0]?.endTime, 1.5);
  assert.equal(parsed.notes[1]?.pitch, 64);
  assert.equal(parsed.notes[1]?.startTime, 0.5);
  assert.equal(parsed.notes[1]?.endTime, 1.5);
});

void test("MidiBinaryEngine exportRemappedMidi round-trips without mutating markers", async () => {
  const input: MidiData = {
    ppq: 480,
    duration: 2.0,
    notes: [
      {
        pitch: 60,
        velocity: 100,
        channel: 0,
        track: 0,
        startTime: 0,
        endTime: 0.5,
        duration: 0.5,
      },
      {
        pitch: 67,
        velocity: 88,
        channel: 1,
        track: 1,
        startTime: 0.5,
        endTime: 1.5,
        duration: 1.0,
      },
    ],
    nonNoteEvents: [
      { time: 0.25, track: 0, status: 0xb0, param1: 64, param2: 127 },
    ],
    originalTempos: [{ time: 0, uspb: 500000, tick: 0 }],
    originalTimeSigs: [{ time: 0, numerator: 4, denominator: 4, tick: 0 }],
  };
  const markers = [
    { time: 1.5, type: "beat" as const },
    { time: 0.5, type: "beat" as const },
    { time: 0, type: "bar" as const },
  ];
  const originalOrder = markers.map((marker) => marker.time);

  const blob = MidiBinaryEngine.exportRemappedMidi(input, markers);
  assert.deepEqual(
    markers.map((marker) => marker.time),
    originalOrder,
  );

  const reparsed = MidiBinaryEngine.parse(await blob.arrayBuffer());
  assert.equal(reparsed.notes.length, 2);
  assert.equal(reparsed.notes[0]?.pitch, 60);
  assert.equal(reparsed.notes[0]?.velocity, 100);
  assert.equal(reparsed.notes[1]?.pitch, 67);
  assert.equal(reparsed.notes[1]?.channel, 1);
  assert.ok(Math.abs((reparsed.notes[0]?.endTime ?? 0) - 0.5) < 0.01);
  assert.ok(Math.abs((reparsed.notes[1]?.startTime ?? 0) - 0.5) < 0.01);
  assert.ok(Math.abs((reparsed.notes[1]?.endTime ?? 0) - 1.5) < 0.01);
  assert.equal(reparsed.nonNoteEvents.length, 1);
  assert.equal(reparsed.nonNoteEvents[0]?.status, 0xb0);
  assert.equal(reparsed.nonNoteEvents[0]?.param2, 127);
});

void test("MidiBinaryEngine rejects invalid headers and handles truncated tracks safely", () => {
  assert.throws(() => MidiBinaryEngine.parse(new Uint8Array(8).buffer));
  assert.throws(() =>
    MidiBinaryEngine.parse(
      new Uint8Array([0x58, 0x54, 0x68, 0x64, 0, 0, 0, 6, 0, 1, 0, 1, 1, 0xe0])
        .buffer,
    ),
  );
  assert.throws(() =>
    MidiBinaryEngine.parse(
      new Uint8Array([0x4d, 0x54, 0x68, 0x64, 0, 0, 0, 99, 0, 1, 0, 1, 1, 0xe0])
        .buffer,
    ),
  );

  // Truncated channel event (missing param2), truncated meta event, and truncated SysEx
  const truncatedChannel = MidiBinaryEngine.parse(
    buildMidiFile([[0x00, 0x90, 60]]),
  );
  assert.equal(truncatedChannel.notes.length, 0);

  const truncatedMeta = MidiBinaryEngine.parse(buildMidiFile([[0x00, 0xff]]));
  assert.equal(truncatedMeta.notes.length, 0);

  const truncatedSysex = MidiBinaryEngine.parse(
    buildMidiFile([[0x00, 0xf0, 0x7f, 0x01]]),
  );
  assert.equal(truncatedSysex.notes.length, 0);

  const strayDataByte = MidiBinaryEngine.parse(
    buildMidiFile([[0x00, 0x40, 0x00, 0x90, 60, 80, 0x60, 0x80, 60, 0]]),
  );
  assert.equal(strayDataByte.notes.length, 1);
  assert.equal(strayDataByte.notes[0]?.pitch, 60);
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
      // Beat 1: sounding 1/16, nominal 4/16 -> ratio 0.25 -> staccato
      {
        sourceId: 0,
        pitch: 60,
        startPosition: 0,
        endPosition: 1 / 16,
        tieFromPrevious: false,
        tieToNext: false,
      },
      // Beat 2: sounding 3/16, nominal 4/16 -> ratio 0.75 -> legato
      {
        sourceId: 1,
        pitch: 62,
        startPosition: 4 / 16,
        endPosition: 7 / 16,
        tieFromPrevious: false,
        tieToNext: false,
      },
      // Beat 3: short sounding 1/16, nominal 8/16, BUT tied -> never staccato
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

  // Direct call with overflowing soundingEndSlot clamps cleanly to measureSlots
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

void test("half- and quarter-speed playback scale time and note lengths together", () => {
  assert.equal(getPlaybackTimeStep(1, 0.5), 0.5);
  assert.equal(getScaledNoteDuration(2, 0.5), 4);
  assert.equal(getPlaybackTimeStep(1, 0.25), 0.25);
  assert.equal(getScaledNoteDuration(2, 0.25), 8);
  assert.equal(clampFrameDeltaSeconds(5.0), 0.1);
  assert.equal(clampFrameDeltaSeconds(-0.5), 0);
  assert.equal(clampFrameDeltaSeconds(0.016), 0.016);
});
