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
      selectedMarkerIds: new Set(selectedIds),
      selectedMarkerId: null,
      draggingMarkerId: null,
      markerDragState: null,
      pixelsPerSecond: 100,
      snapTimeToNearestNote: (time: number) => time,
      statsUpdateCount: 0,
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
