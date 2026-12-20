import assert from "node:assert/strict";
import { test } from "node:test";
import { MidiBinaryEngine } from "../src/ts/midi-binary-engine.ts";
import type { MidiData } from "../src/ts/types.ts";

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

void test("MidiBinaryEngine parses running status, tempo changes, and non-note events", () => {
  const tempoTrack = [
    0x00, 0xff, 0x58, 0x04, 0x03, 0x02, 0x18, 0x08, // 3/4 at tick 0
    0x00, 0xff, 0x51, 0x03, 0x07, 0xa1, 0x20, // 120 BPM (500000 uspb)
    0x83, 0x60, 0xff, 0x51, 0x03, 0x0f, 0x42, 0x40, // tick 480: 60 BPM (1000000 uspb)
    0x00, 0xff, 0x2f, 0x00,
  ];
  const noteTrack = [
    0x00, 0xc0, 0x05, // Program Change ch0 -> 5 at tick 0
    0x00, 0x90, 60, 100, // C4 on at tick 0 (0.0s)
    0x83, 0x60, 64, 90, // E4 on via running status at tick 480 (0.5s)
    0x83, 0x60, 60, 0, // C4 off via vel=0 at tick 960 (1.5s)
    0x00, 64, 0, // E4 off via vel=0 at tick 960 (1.5s)
    0x00, 0xff, 0x2f, 0x00,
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

void test("MidiBinaryEngine exportRemappedMidi round-trips and respects custom denominator", async () => {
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
    originalTimeSigs: [{ time: 0, numerator: 6, denominator: 8, tick: 0 }],
  };
  const markers = [
    { time: 1.5, type: "beat" as const },
    { time: 0.5, type: "beat" as const },
    { time: 0, type: "bar" as const },
  ];
  const originalOrder = markers.map((marker) => marker.time);

  const blob = MidiBinaryEngine.exportRemappedMidi(input, markers, 8);
  assert.deepEqual(
    markers.map((marker) => marker.time),
    originalOrder,
  );

  const reparsed = MidiBinaryEngine.parse(await blob.arrayBuffer());
  assert.equal(reparsed.originalTimeSigs[0]?.denominator, 8);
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
      new Uint8Array([
        0x58, 0x54, 0x68, 0x64, 0, 0, 0, 6, 0, 1, 0, 1, 1, 0xe0,
      ]).buffer,
    ),
  );
  assert.throws(() =>
    MidiBinaryEngine.parse(
      new Uint8Array([
        0x4d, 0x54, 0x68, 0x64, 0, 0, 0, 99, 0, 1, 0, 1, 1, 0xe0,
      ]).buffer,
    ),
  );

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
