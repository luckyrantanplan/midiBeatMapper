const assert = require("node:assert/strict");
const test = require("node:test");

const appModule = import("./beat-mapper-app.ts");

async function createApp(markers, selectedIds = []) {
  const { BeatMapperApp } = await appModule;
  const app = Object.create(BeatMapperApp.prototype);
  Object.assign(app, {
    markers: markers.map((marker) => ({ ...marker })),
    selectedMarkerIds: new Set(selectedIds),
    selectedMarkerId: null,
    draggingMarkerId: null,
    markerDragState: null,
    pixelsPerSecond: 100,
    snapTimeToNearestNote: (time) => time,
    updateStats() {},
    sortMarkers() {
      this.markers.sort((a, b) => a.time - b.time);
    },
  });
  return app;
}

test("range selection includes both endpoints and beat and bar markers", async () => {
  const { selectMarkerIdsInTimeRange } = await appModule;
  const markers = [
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

test("moving one marker ripples later markers while preserving their intervals", async () => {
  const app = await createApp([
    { id: "first", time: 0 },
    { id: "selected", time: 1 },
    { id: "later-1", time: 2.25 },
    { id: "later-2", time: 4 },
  ]);
  app.beginMarkerDrag("selected", true);
  app.moveMarkerTo(1.5);

  assert.deepEqual(
    app.markers.map((marker) => marker.time),
    [0, 1.5, 2.75, 4.5],
  );
  assert.deepEqual(
    app.markers
      .slice(2)
      .map((marker, index) => marker.time - app.markers[index + 1].time),
    [1.25, 1.75],
  );
});

test("ripple movement is clamped at the previous marker or at time zero", async () => {
  const app = await createApp([
    { id: "previous", time: 0.5 },
    { id: "selected", time: 1.2 },
    { id: "later", time: 2 },
  ]);
  app.beginMarkerDrag("selected", true);
  app.moveMarkerTo(0.1);
  assert.deepEqual(
    app.markers.map((marker) => marker.time),
    [0.5, 0.5, 1.3],
  );

  const firstMarkerApp = await createApp([
    { id: "selected", time: 0.5 },
    { id: "later", time: 1.2 },
  ]);
  firstMarkerApp.beginMarkerDrag("selected", true);
  firstMarkerApp.moveMarkerTo(0);
  assert.deepEqual(
    firstMarkerApp.markers.map((marker) => marker.time),
    [0, 0.7],
  );
});

test("moving a selected group ripples the whole suffix by one common delta", async () => {
  const app = await createApp(
    [
      { id: "previous", time: 0 },
      { id: "selected-1", time: 1 },
      { id: "anchor", time: 2.5 },
      { id: "later-1", time: 4 },
      { id: "later-2", time: 5.25 },
    ],
    ["selected-1", "anchor"],
  );
  app.beginMarkerDrag("anchor", true);
  app.moveMarkerTo(3);

  assert.deepEqual(
    app.markers.map((marker) => marker.time),
    [0, 1.5, 3, 4.5, 5.75],
  );
});

test("note snapping determines one common ripple delta", async () => {
  const app = await createApp([
    { id: "previous", time: 0 },
    { id: "anchor", time: 1 },
    { id: "later", time: 2 },
  ]);
  app.snapTimeToNearestNote = (time) => time - 0.1;
  app.beginMarkerDrag("anchor", true);
  app.moveMarkerTo(1.6);

  assert.deepEqual(
    app.markers.map((marker) => marker.time),
    [0, 1.5, 2.5],
  );
});

test("dragging preserves the mouse offset from the marker", async () => {
  const app = await createApp([{ id: "anchor", time: 4 }], ["anchor"]);
  app.beginMarkerDrag("anchor", true, 200);

  assert.equal(app.markerDragTargetTime(200), 4);
  assert.equal(app.markerDragTargetTime(300), 5);
  assert.equal(app.markerDragTargetTime(100), 3);
});

test("beat/bar marker drags outside Selection mode remain individual", async () => {
  const app = await createApp([
    { id: "first", time: 0 },
    { id: "selected", time: 1 },
    { id: "later", time: 2 },
  ]);
  app.beginMarkerDrag("selected", false);
  app.moveMarkerTo(1.5);

  assert.deepEqual(
    app.markers.map((marker) => marker.time),
    [0, 1.5, 2],
  );
});
