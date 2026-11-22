export type MarkerType = "bar" | "beat";
export type ActiveTool = "select" | MarkerType;

export interface BeatMarker {
  id: number | string;
  time: number;
  type: MarkerType;
}

export type MidiGridMarker = Pick<BeatMarker, "time" | "type">;

export interface MidiNote {
  pitch: number;
  velocity: number;
  channel: number;
  track: number;
  startTime: number;
  endTime: number;
  duration: number;
}

export interface MidiNonNoteEvent {
  time: number;
  track: number;
  status: number;
  param1: number;
  param2: number | null;
}

export interface MidiTempoEvent {
  time: number;
  uspb: number;
  tick: number;
}

export interface MidiTimeSignatureEvent {
  time: number;
  numerator: number;
  denominator: number;
  tick: number;
}

export interface MidiData {
  ppq: number;
  notes: MidiNote[];
  nonNoteEvents: MidiNonNoteEvent[];
  duration: number;
  originalTempos: MidiTempoEvent[];
  originalTimeSigs: MidiTimeSignatureEvent[];
}

export interface MarkerDragState {
  mode: "left-edge" | "right-edge" | "inside" | "individual";
  anchorTime: number;
  originalTimes: number[];
  startX: number;
  leftTime: number;
  rightTime: number;
  splitTime: number;
}

export interface MarkerSelectionDrag {
  startX: number;
  startY: number;
  currentX: number;
  currentY: number;
}

declare global {
  interface Window {
    app?: import("./beat-mapper-app.ts").BeatMapperApp;
    webkitAudioContext?: typeof AudioContext;
  }
}
