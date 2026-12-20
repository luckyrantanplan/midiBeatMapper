import { EditHistory } from "./edit-history.ts";
import {
  selectMarkerIdsInTimeRange,
  stretchAroundSplit,
  stretchSelectedMarkers,
  translateAfterRightEdge,
  translateSelectedMarkersAndSuffix,
} from "./marker-geometry.ts";
import type {
  BeatMarker,
  MarkerDragState,
  MarkerSelectionDrag,
  MarkerType,
  MidiData,
} from "./types.ts";

export interface EditSnapshot {
  markers: BeatMarker[];
  noteTimings: { startTime: number; endTime: number; duration: number }[];
  midiDuration: number | null;
}

export function editSnapshotsEqual(
  first: EditSnapshot,
  second: EditSnapshot,
): boolean {
  if (first.midiDuration !== second.midiDuration) return false;
  if (first.markers.length !== second.markers.length) return false;
  if (first.noteTimings.length !== second.noteTimings.length) return false;

  for (let i = 0; i < first.markers.length; i++) {
    const a = first.markers[i];
    const b = second.markers[i];
    if (a.id !== b.id || a.time !== b.time || a.type !== b.type) {
      return false;
    }
  }

  for (let i = 0; i < first.noteTimings.length; i++) {
    const a = first.noteTimings[i];
    const b = second.noteTimings[i];
    if (
      a.startTime !== b.startTime ||
      a.endTime !== b.endTime ||
      a.duration !== b.duration
    ) {
      return false;
    }
  }

  return true;
}

export interface MarkerTimelineCallbacks {
  getMidiData: () => MidiData | null;
  snapTimeToNearestNote: (rawTimeSec: number) => number;
  onMarkersChanged: () => void;
  onUndoApplied: () => void;
}

export class MarkerTimelineModel {
  markers: BeatMarker[] = [];
  selectedMarkerId: BeatMarker["id"] | null = null;
  selectedMarkerIds = new Set<BeatMarker["id"]>();
  hoveredMarkerId: BeatMarker["id"] | null = null;
  draggingMarkerId: BeatMarker["id"] | null = null;
  markerDragState: MarkerDragState | null = null;
  markerSelectionDrag: MarkerSelectionDrag | null = null;
  history: EditHistory<EditSnapshot>;
  markerDragBefore: EditSnapshot | null = null;
  private nextGeneratedId = 1;
  private readonly callbacks: MarkerTimelineCallbacks;

  constructor(callbacks: MarkerTimelineCallbacks, historyLimit = 100) {
    this.callbacks = callbacks;
    this.history = new EditHistory<EditSnapshot>(historyLimit);
  }

  private allocateMarkerId(): number {
    const existing = new Set(this.markers.map((marker) => marker.id));
    while (existing.has(this.nextGeneratedId)) {
      this.nextGeneratedId += 1;
    }
    return this.nextGeneratedId++;
  }

  sortMarkers(): void {
    this.markers.sort((a, b) => a.time - b.time);
  }

  clearSelection(): void {
    this.selectedMarkerId = null;
    this.selectedMarkerIds.clear();
  }

  clearHistory(): void {
    this.history.clear();
    this.markerDragBefore = null;
  }

  resetDragState(): void {
    this.draggingMarkerId = null;
    this.markerDragState = null;
    this.markerSelectionDrag = null;
  }

  clearAllMarkers(): void {
    const before = this.captureEditSnapshot();
    this.markers = [];
    this.clearSelection();
    this.resetDragState();
    this.markerDragBefore = null;
    this.commitSnapshotIfChanged(before);
    this.callbacks.onMarkersChanged();
  }

  selectRange(startTime: number, endTime: number): void {
    this.selectedMarkerIds = selectMarkerIdsInTimeRange(
      this.markers,
      startTime,
      endTime,
    );
    this.selectedMarkerId =
      this.markers.find((marker) => this.selectedMarkerIds.has(marker.id))
        ?.id ?? null;
  }

  generateFromMidi(midiData: MidiData): void {
    this.markers = [];
    this.clearSelection();
    this.resetDragState();
    const tempos = midiData.originalTempos;
    const timeSigs = midiData.originalTimeSigs;
    const maxDuration = midiData.duration;

    let t = 0;
    let beatCounter = 0;
    let currentNumerator = timeSigs[0]?.numerator || 4;
    let currentUspb = tempos[0]?.uspb || 500000;
    let nextId = 1;

    while (t <= maxDuration) {
      for (let i = tempos.length - 1; i >= 0; i--) {
        if (tempos[i].time <= t + 0.001) {
          currentUspb = tempos[i].uspb;
          break;
        }
      }
      for (let i = timeSigs.length - 1; i >= 0; i--) {
        if (timeSigs[i].time <= t + 0.001) {
          currentNumerator = timeSigs[i].numerator;
          break;
        }
      }

      const isBar = beatCounter % currentNumerator === 0;
      this.markers.push({
        id: nextId++,
        time: Number(t.toFixed(4)),
        type: isBar ? "bar" : "beat",
      });

      const beatDuration = currentUspb / 1000000;
      t += Math.max(0.1, beatDuration);
      beatCounter++;
    }

    this.nextGeneratedId = nextId;
    this.sortMarkers();
    this.callbacks.onMarkersChanged();
  }

  getSelectedTimeEdges(): { leftTime: number; rightTime: number } | null {
    const times = this.markers
      .filter((marker) => this.selectedMarkerIds.has(marker.id))
      .map((marker) => marker.time);
    if (times.length === 0) return null;
    return {
      leftTime: Math.min(...times),
      rightTime: Math.max(...times),
    };
  }

  beginMarkerDrag(
    markerId: BeatMarker["id"] | null,
    mode: MarkerDragState["mode"],
    startX: number,
    splitTime: number,
  ): void {
    if (markerId === null) return;
    const anchorIndex = this.markers.findIndex(
      (marker) => marker.id === markerId,
    );
    if (anchorIndex === -1) return;

    if (mode === "individual" || !this.selectedMarkerIds.has(markerId)) {
      this.selectedMarkerIds = new Set([markerId]);
    }
    this.selectedMarkerId = markerId;

    const selectedTimes = this.markers
      .filter((marker) => this.selectedMarkerIds.has(marker.id))
      .map((marker) => marker.time);
    const leftTime =
      selectedTimes.length > 0
        ? Math.min(...selectedTimes)
        : this.markers[anchorIndex].time;
    const rightTime =
      selectedTimes.length > 0 ? Math.max(...selectedTimes) : leftTime;
    const effectiveSplitTime = mode === "inside" ? splitTime : leftTime;

    this.draggingMarkerId = markerId;
    this.markerDragBefore = this.captureEditSnapshot();
    this.markerDragState = {
      mode,
      anchorTime: this.markers[anchorIndex].time,
      originalTimes: this.markers.map((marker) => marker.time),
      startX,
      leftTime,
      rightTime,
      splitTime: effectiveSplitTime,
    };
  }

  markerDragTargetTime(
    x: number,
    pixelsPerSecond: number,
    xToTime: (px: number) => number,
  ): number {
    const dragState = this.markerDragState;
    if (!dragState) return xToTime(x);
    if (
      dragState.mode === "left-edge" ||
      dragState.mode === "right-edge" ||
      dragState.mode === "inside"
    ) {
      return xToTime(x);
    }
    return Math.max(
      0,
      dragState.anchorTime + (x - dragState.startX) / pixelsPerSecond,
    );
  }

  moveMarkerTo(rawTime: number): number | null {
    const marker = this.markers.find(
      (item) => item.id === this.draggingMarkerId,
    );
    const dragState = this.markerDragState;
    if (!marker || !dragState) return null;

    const snappedTime = Number(
      this.callbacks.snapTimeToNearestNote(rawTime).toFixed(4),
    );
    if (dragState.mode === "individual") {
      marker.time = snappedTime;
      this.sortMarkers();
    } else {
      for (let i = 0; i < this.markers.length; i++) {
        this.markers[i].time = dragState.originalTimes[i];
      }

      if (dragState.mode === "left-edge") {
        const earliestSelectedIndex = this.markers.findIndex((item) =>
          this.selectedMarkerIds.has(item.id),
        );
        const predecessorTime =
          earliestSelectedIndex > 0
            ? dragState.originalTimes[earliestSelectedIndex - 1]
            : 0;
        const movedLeftTime = Math.max(predecessorTime, snappedTime);
        const delta = movedLeftTime - dragState.leftTime;
        translateSelectedMarkersAndSuffix(
          this.markers,
          this.selectedMarkerIds,
          dragState.originalTimes,
          dragState.rightTime,
          delta,
        );
      } else if (dragState.mode === "right-edge") {
        const movedRightTime = Math.max(dragState.leftTime, snappedTime);
        const delta = movedRightTime - dragState.rightTime;
        stretchSelectedMarkers(
          this.markers,
          this.selectedMarkerIds,
          dragState.leftTime,
          dragState.rightTime,
          dragState.leftTime,
          movedRightTime,
        );
        translateAfterRightEdge(
          this.markers,
          this.selectedMarkerIds,
          dragState.rightTime,
          delta,
        );
      } else {
        const movedSplitTime = Math.max(
          dragState.leftTime,
          Math.min(dragState.rightTime, snappedTime),
        );
        stretchAroundSplit(
          this.markers,
          this.selectedMarkerIds,
          dragState.leftTime,
          dragState.splitTime,
          dragState.rightTime,
          movedSplitTime,
        );
      }
    }
    this.callbacks.onMarkersChanged();
    return marker.time;
  }

  addMarker(
    timeSec: number,
    type: MarkerType = "beat",
    recordHistory = true,
  ): void {
    const clampedTime = Math.max(0, Number(timeSec.toFixed(4)));
    const existing = this.markers.find(
      (m) => Math.abs(m.time - clampedTime) < 0.035,
    );
    const hasChange = existing
      ? existing.type !== type || existing.time !== clampedTime
      : true;
    if (recordHistory && hasChange) {
      this.recordUndoSnapshot();
    }
    let selectedMarkerId: BeatMarker["id"];
    if (existing) {
      existing.type = type;
      existing.time = clampedTime;
      selectedMarkerId = existing.id;
    } else {
      const newMarker: BeatMarker = {
        id: this.allocateMarkerId(),
        time: clampedTime,
        type,
      };
      this.markers.push(newMarker);
      selectedMarkerId = newMarker.id;
    }
    this.selectedMarkerId = selectedMarkerId;
    this.selectedMarkerIds = new Set([selectedMarkerId]);
    this.sortMarkers();
    this.callbacks.onMarkersChanged();
  }

  setMarkerType(markerId: BeatMarker["id"], type: MarkerType): void {
    const marker = this.markers.find((item) => item.id === markerId);
    if (!marker || marker.type === type) return;

    this.recordUndoSnapshot();
    marker.type = type;
    this.selectedMarkerId = marker.id;
    this.selectedMarkerIds = new Set([marker.id]);
    this.callbacks.onMarkersChanged();
  }

  deleteMarker(id: BeatMarker["id"]): void {
    if (!this.markers.some((marker) => marker.id === id)) return;
    this.recordUndoSnapshot();
    this.markers = this.markers.filter((m) => m.id !== id);
    this.selectedMarkerIds.delete(id);
    if (this.selectedMarkerId === id) {
      this.selectedMarkerId =
        this.selectedMarkerIds.values().next().value ?? null;
    }
    if (this.hoveredMarkerId === id) this.hoveredMarkerId = null;
    this.callbacks.onMarkersChanged();
  }

  deleteSelectedMarkers(): number {
    const idsToDelete = new Set(this.selectedMarkerIds);
    if (idsToDelete.size === 0 && this.selectedMarkerId !== null) {
      idsToDelete.add(this.selectedMarkerId);
    }
    if (idsToDelete.size === 0) return 0;

    const remaining = this.markers.filter((m) => !idsToDelete.has(m.id));
    const deletedCount = this.markers.length - remaining.length;
    if (deletedCount === 0) return 0;

    this.recordUndoSnapshot();
    this.markers = remaining;
    this.clearSelection();
    if (this.hoveredMarkerId !== null && idsToDelete.has(this.hoveredMarkerId)) {
      this.hoveredMarkerId = null;
    }
    this.callbacks.onMarkersChanged();
    return deletedCount;
  }

  nudgeSelectedMarkers(deltaSeconds: number): boolean {
    if (!Number.isFinite(deltaSeconds) || deltaSeconds === 0) return false;
    const idsToMove = new Set(this.selectedMarkerIds);
    if (idsToMove.size === 0 && this.selectedMarkerId !== null) {
      idsToMove.add(this.selectedMarkerId);
    }
    if (idsToMove.size === 0) return false;

    const before = this.captureEditSnapshot();
    for (const marker of this.markers) {
      if (idsToMove.has(marker.id)) {
        marker.time = Math.max(0, Number((marker.time + deltaSeconds).toFixed(4)));
      }
    }
    this.sortMarkers();
    if (editSnapshotsEqual(before, this.captureEditSnapshot())) {
      return false;
    }
    this.recordUndoSnapshot(before);
    this.callbacks.onMarkersChanged();
    return true;
  }

  subdivideRange(
    beatsCount: number,
    fallbackTimeSec: number,
  ): boolean {
    if (!Number.isInteger(beatsCount) || beatsCount < 2 || beatsCount > 16) {
      return false;
    }
    let leftTime: number | null = null;
    let rightTime: number | null = null;

    const selectedEdges = this.getSelectedTimeEdges();
    if (selectedEdges && selectedEdges.rightTime > selectedEdges.leftTime) {
      leftTime = selectedEdges.leftTime;
      rightTime = selectedEdges.rightTime;
    } else {
      const bars = this.markers
        .filter((marker) => marker.type === "bar")
        .sort((a, b) => a.time - b.time);
      for (let i = 0; i < bars.length - 1; i++) {
        if (
          bars[i].time <= fallbackTimeSec &&
          fallbackTimeSec <= bars[i + 1].time &&
          bars[i + 1].time > bars[i].time
        ) {
          leftTime = bars[i].time;
          rightTime = bars[i + 1].time;
          break;
        }
      }
    }

    if (leftTime === null || rightTime === null || rightTime <= leftTime) {
      return false;
    }

    const startTime = leftTime;
    const endTime = rightTime;
    this.recordUndoSnapshot();
    const preserved = this.markers.filter(
      (marker) => marker.time <= startTime || marker.time >= endTime,
    );
    const step = (endTime - startTime) / beatsCount;
    const inserted: BeatMarker[] = [];
    for (let i = 1; i < beatsCount; i++) {
      inserted.push({
        id: this.allocateMarkerId(),
        time: Number((startTime + i * step).toFixed(4)),
        type: "beat",
      });
    }
    this.markers = [...preserved, ...inserted];
    this.sortMarkers();
    this.selectRange(startTime, endTime);
    this.callbacks.onMarkersChanged();
    return true;
  }

  captureEditSnapshot(): EditSnapshot {
    const midiData = this.callbacks.getMidiData();
    return {
      markers: this.markers.map((marker) => ({ ...marker })),
      noteTimings:
        midiData?.notes.map((note) => ({
          startTime: note.startTime,
          endTime: note.endTime,
          duration: note.duration,
        })) ?? [],
      midiDuration: midiData?.duration ?? null,
    };
  }

  recordUndoSnapshot(snapshot = this.captureEditSnapshot()): void {
    this.history.push(snapshot);
  }

  commitSnapshotIfChanged(snapshot: EditSnapshot): void {
    if (!editSnapshotsEqual(snapshot, this.captureEditSnapshot())) {
      this.recordUndoSnapshot(snapshot);
    }
  }

  commitMarkerDragHistory(): void {
    if (
      this.markerDragBefore &&
      !editSnapshotsEqual(this.markerDragBefore, this.captureEditSnapshot())
    ) {
      this.recordUndoSnapshot(this.markerDragBefore);
    }
    this.markerDragBefore = null;
  }

  private applySnapshot(snapshot: EditSnapshot): void {
    this.markers = snapshot.markers.map((marker) => ({ ...marker }));
    const midiData = this.callbacks.getMidiData();
    if (midiData) {
      snapshot.noteTimings.forEach((timing, index) => {
        if (index >= midiData.notes.length) return;
        const note = midiData.notes[index];
        note.startTime = timing.startTime;
        note.endTime = timing.endTime;
        note.duration = timing.duration;
      });
      if (snapshot.midiDuration !== null) {
        midiData.duration = snapshot.midiDuration;
      }
    }
    this.clearSelection();
    this.hoveredMarkerId = null;
    this.markerSelectionDrag = null;
    this.callbacks.onUndoApplied();
    this.callbacks.onMarkersChanged();
  }

  undoEdit(): boolean {
    this.commitMarkerDragHistory();
    this.draggingMarkerId = null;
    this.markerDragState = null;
    const current = this.captureEditSnapshot();
    const snapshot = this.history.undo(current);
    if (!snapshot) return false;
    this.applySnapshot(snapshot);
    return true;
  }

  redoEdit(): boolean {
    this.commitMarkerDragHistory();
    this.draggingMarkerId = null;
    this.markerDragState = null;
    const current = this.captureEditSnapshot();
    const snapshot = this.history.redo(current);
    if (!snapshot) return false;
    this.applySnapshot(snapshot);
    return true;
  }

  getMusicalPositionAt(timeSec: number): { bar: number; beat: number } {
    if (this.markers.length === 0) return { bar: 1, beat: 1 };
    let bar = 0;
    let beatInBar = 0;

    for (const marker of this.markers) {
      if (marker.time <= timeSec + 0.005) {
        if (marker.type === "bar") {
          bar++;
          beatInBar = 1;
        } else {
          if (bar === 0) bar = 1;
          beatInBar++;
        }
      } else {
        break;
      }
    }
    return { bar: Math.max(1, bar), beat: Math.max(1, beatInBar) };
  }
}
