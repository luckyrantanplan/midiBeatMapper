import {
  computeMarkerDisplayItems,
  type MarkerDisplayItem,
} from "./marker-geometry.ts";
import type { LoopRange } from "./playback-controller.ts";
import type {
  ActiveTool,
  BeatMarker,
  MarkerSelectionDrag,
  MidiData,
} from "./types.ts";

export interface PianoRollRenderState {
  midiData: MidiData | null;
  markers: BeatMarker[];
  selectedMarkerIds: Set<BeatMarker["id"]>;
  hoveredMarkerId: BeatMarker["id"] | null;
  draggingMarkerId: BeatMarker["id"] | null;
  markerSelectionDrag: MarkerSelectionDrag | null;
  activeTool: ActiveTool;
  mousePos: { x: number; y: number };
  isPlaying: boolean;
  playbackPosition: number;
  loopRange: LoopRange | null;
  snapTimeToNearestNote: (rawTimeSec: number) => number;
}

const BLACK_KEYS = new Set([1, 3, 6, 8, 10]);

export class PianoRollRenderer {
  readonly canvas: HTMLCanvasElement;
  readonly ctx: CanvasRenderingContext2D;
  pianoWidth = 58;
  rulerHeight = 42;
  pixelsPerSecond = 115;
  noteHeight = 12;
  scrollX = 0;
  minPitch = 0;
  maxPitch = 127;
  topPitch = 88;
  private width = 0;
  private height = 0;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("The browser does not support 2D canvas.");
    this.ctx = context;
  }

  get viewportWidth(): number {
    return this.width || this.canvas.width / (window.devicePixelRatio || 1);
  }

  get viewportHeight(): number {
    return this.height || this.canvas.height / (window.devicePixelRatio || 1);
  }

  resize(container: HTMLElement): void {
    const dpr = window.devicePixelRatio || 1;
    const rect = container.getBoundingClientRect();
    this.width = rect.width;
    this.height = rect.height;
    this.canvas.width = rect.width * dpr;
    this.canvas.height = rect.height * dpr;
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  timeToX(timeSec: number): number {
    return this.pianoWidth + (timeSec - this.scrollX) * this.pixelsPerSecond;
  }

  xToTime(x: number): number {
    return Math.max(
      0,
      this.scrollX + (x - this.pianoWidth) / this.pixelsPerSecond,
    );
  }

  pitchToY(pitch: number): number {
    return this.rulerHeight + (this.topPitch - pitch) * this.noteHeight;
  }

  yToPitch(y: number): number {
    return Math.round(this.topPitch - (y - this.rulerHeight) / this.noteHeight);
  }

  findMarkerAtX(markers: BeatMarker[], x: number): BeatMarker | null {
    if (x < this.pianoWidth) return null;
    const hitRadius = 8;
    let closest: BeatMarker | null = null;
    let minDist = hitRadius;
    for (const marker of markers) {
      const mx = this.timeToX(marker.time);
      const dist = Math.abs(mx - x);
      if (dist <= minDist) {
        minDist = dist;
        closest = marker;
      }
    }
    return closest;
  }

  centerViewOnNotes(midiData: MidiData | null): void {
    if (!midiData || midiData.notes.length === 0) return;
    let minP = 127;
    let maxP = 0;
    for (const note of midiData.notes) {
      if (note.pitch < minP) minP = note.pitch;
      if (note.pitch > maxP) maxP = note.pitch;
    }
    const midPitch = Math.round((minP + maxP) / 2);
    const visibleRows = Math.floor(
      (this.viewportHeight - this.rulerHeight) / this.noteHeight,
    );
    this.topPitch = Math.min(
      this.maxPitch,
      Math.max(this.minPitch + 12, midPitch + Math.floor(visibleRows / 2)),
    );
    this.scrollX = 0;
  }

  fitMidiToView(
    midiData: MidiData | null,
    zoomXSlider: HTMLInputElement,
    zoomYSlider: HTMLInputElement,
  ): boolean {
    const notes = midiData?.notes;
    if (!notes || notes.length === 0) return false;

    let earliestStart = Infinity;
    let latestEnd = -Infinity;
    let lowestPitch = this.maxPitch;
    let highestPitch = this.minPitch;

    for (const note of notes) {
      earliestStart = Math.min(earliestStart, note.startTime);
      latestEnd = Math.max(latestEnd, note.endTime);
      lowestPitch = Math.min(lowestPitch, note.pitch);
      highestPitch = Math.max(highestPitch, note.pitch);
    }

    const availableWidth = Math.max(1, this.viewportWidth - this.pianoWidth);
    const availableHeight = Math.max(1, this.viewportHeight - this.rulerHeight);
    const timeSpan = Math.max(0.1, latestEnd - earliestStart);
    const pitchRows = highestPitch - lowestPitch + 1;
    const targetPixelsPerSecond = (availableWidth * 0.9) / timeSpan;
    const targetNoteHeight = (availableHeight * 0.9) / pitchRows;

    this.pixelsPerSecond = Math.min(400, targetPixelsPerSecond);
    this.noteHeight = Math.min(30, targetNoteHeight);
    zoomXSlider.min = Math.min(30, this.pixelsPerSecond * 0.5).toString();
    zoomYSlider.min = Math.min(6, this.noteHeight * 0.5).toString();
    zoomXSlider.value = this.pixelsPerSecond.toString();
    zoomYSlider.value = this.noteHeight.toString();

    const fittedTimeWidth = timeSpan * this.pixelsPerSecond;
    this.scrollX = Math.max(
      0,
      earliestStart -
        (availableWidth - fittedTimeWidth) / (2 * this.pixelsPerSecond),
    );

    const fittedPitchHeight = pitchRows * this.noteHeight;
    const topPadding = (availableHeight - fittedPitchHeight) / 2;
    this.topPitch = Math.min(
      this.maxPitch,
      Math.max(
        this.minPitch,
        highestPitch + Math.floor(topPadding / this.noteHeight),
      ),
    );
    return true;
  }

  ensureTimeVisible(timeSec: number): void {
    const x = this.timeToX(timeSec);
    if (x > this.viewportWidth - 80) {
      this.scrollX = Math.max(0, timeSec - 1.5);
    } else if (x < this.pianoWidth + 20) {
      this.scrollX = Math.max(0, timeSec - 0.5);
    }
  }

  render(state: PianoRollRenderState): void {
    const ctx = this.ctx;
    const width = this.viewportWidth;
    const height = this.viewportHeight;

    // 1. Fond principal
    ctx.fillStyle = "#121316";
    ctx.fillRect(0, 0, width, height);

    // 2. Lignes horizontales des hauteurs de notes
    const visibleRows =
      Math.ceil((height - this.rulerHeight) / this.noteHeight) + 1;

    for (let i = 0; i < visibleRows; i++) {
      const pitch = this.topPitch - i;
      if (pitch < this.minPitch || pitch > this.maxPitch) continue;
      const y = this.pitchToY(pitch);
      const isBlack = BLACK_KEYS.has(pitch % 12);

      ctx.fillStyle = isBlack ? "#15171b" : "#191b20";
      ctx.fillRect(
        this.pianoWidth,
        y,
        width - this.pianoWidth,
        this.noteHeight,
      );

      ctx.strokeStyle = pitch % 12 === 0 ? "#2e333d" : "#1f2228";
      ctx.lineWidth = pitch % 12 === 0 ? 1.2 : 0.7;
      ctx.beginPath();
      ctx.moveTo(this.pianoWidth, y + this.noteHeight);
      ctx.lineTo(width, y + this.noteHeight);
      ctx.stroke();
    }

    // 3. Repères temporels absolus (secondes)
    const startSec = Math.floor(this.scrollX);
    const endSec = Math.ceil(
      this.scrollX + (width - this.pianoWidth) / this.pixelsPerSecond,
    );
    ctx.strokeStyle = "rgba(255, 255, 255, 0.03)";
    ctx.lineWidth = 1;
    for (let s = startSec; s <= endSec; s++) {
      const x = this.timeToX(s);
      if (x >= this.pianoWidth) {
        ctx.beginPath();
        ctx.moveTo(x, this.rulerHeight);
        ctx.lineTo(x, height);
        ctx.stroke();
      }
    }

    // 4. Notes MIDI
    if (state.midiData) {
      const viewEndTime =
        this.scrollX + (width - this.pianoWidth) / this.pixelsPerSecond;
      for (const note of state.midiData.notes) {
        if (note.endTime < this.scrollX || note.startTime > viewEndTime) {
          continue;
        }

        const x = Math.max(this.pianoWidth, this.timeToX(note.startTime));
        const endX = this.timeToX(note.endTime);
        const w = Math.max(3, endX - x);
        const y = this.pitchToY(note.pitch) + 1;
        const h = Math.max(3, this.noteHeight - 2);
        if (y + h < this.rulerHeight || y > height) continue;

        const isPlayingNow =
          state.isPlaying &&
          state.playbackPosition >= note.startTime &&
          state.playbackPosition <= note.endTime;

        const velRatio = 0.45 + (note.velocity / 127) * 0.55;
        ctx.fillStyle = isPlayingNow
          ? "#34d399"
          : `rgba(56, 189, 248, ${velRatio.toFixed(2)})`;

        ctx.beginPath();
        ctx.roundRect(x, y, w, h, 3);
        ctx.fill();

        ctx.fillStyle = isPlayingNow ? "#ffffff" : "#bae6fd";
        ctx.fillRect(x, y, Math.min(2.5, w), h);
      }
    }

    this.renderMarkerSelection(
      ctx,
      state.markers,
      state.selectedMarkerIds,
      state.markerSelectionDrag,
      width,
      height,
    );

    // 5. Compute derived marker display data once per frame for both lines and ruler
    const displayItems = computeMarkerDisplayItems(state.markers);
    this.renderMarkerLines(
      ctx,
      displayItems,
      state.selectedMarkerIds,
      state.hoveredMarkerId,
      width,
      height,
    );

    // 6. Prévisualisation du curseur d'outil avant clic
    if (
      state.mousePos.x >= this.pianoWidth &&
      state.hoveredMarkerId === null &&
      state.draggingMarkerId === null &&
      state.activeTool !== "select"
    ) {
      const snapTime = state.snapTimeToNearestNote(
        this.xToTime(state.mousePos.x),
      );
      const ghostX = this.timeToX(snapTime);

      ctx.strokeStyle =
        state.activeTool === "bar"
          ? "rgba(245, 158, 11, 0.45)"
          : "rgba(59, 130, 246, 0.45)";
      ctx.lineWidth = state.activeTool === "bar" ? 2 : 1.5;
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.moveTo(ghostX, this.rulerHeight);
      ctx.lineTo(ghostX, height);
      ctx.stroke();
      ctx.setLineDash([]);
    }

    // 7. Zone de boucle éventuelle
    if (state.loopRange) {
      const loopLeft = Math.max(
        this.pianoWidth,
        this.timeToX(state.loopRange.startTime),
      );
      const loopRight = Math.min(width, this.timeToX(state.loopRange.endTime));
      if (loopRight > loopLeft) {
        ctx.fillStyle = "rgba(16, 185, 129, 0.08)";
        ctx.fillRect(
          loopLeft,
          this.rulerHeight,
          loopRight - loopLeft,
          height - this.rulerHeight,
        );
      }
    }

    // 8. Tête de lecture (Playhead)
    const playX = this.timeToX(state.playbackPosition);
    if (playX >= this.pianoWidth && playX <= width) {
      ctx.strokeStyle = "#10b981";
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(playX, 0);
      ctx.lineTo(playX, height);
      ctx.stroke();

      ctx.fillStyle = "#10b981";
      ctx.beginPath();
      ctx.moveTo(playX - 6, 0);
      ctx.lineTo(playX + 6, 0);
      ctx.lineTo(playX, 9);
      ctx.closePath();
      ctx.fill();
    }

    // 8. Fond semi-transparent de la règle et badges de marqueurs
    ctx.fillStyle = "rgba(26, 28, 32, 0.88)";
    ctx.fillRect(this.pianoWidth, 0, width - this.pianoWidth, this.rulerHeight);
    ctx.strokeStyle = "#2e323b";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(this.pianoWidth, this.rulerHeight);
    ctx.lineTo(width, this.rulerHeight);
    ctx.stroke();

    this.renderRulerMarkersOverlay(
      ctx,
      displayItems,
      state.selectedMarkerIds,
      width,
    );

    if (state.loopRange) {
      const loopLeft = Math.max(
        this.pianoWidth,
        this.timeToX(state.loopRange.startTime),
      );
      const loopRight = Math.min(width, this.timeToX(state.loopRange.endTime));
      if (loopRight > loopLeft) {
        ctx.fillStyle = "rgba(16, 185, 129, 0.85)";
        ctx.fillRect(loopLeft, 0, loopRight - loopLeft, 4);
      }
    }

    // 9. Clavier de piano latéral
    this.renderPianoKeyboard(ctx, height);
  }

  private renderMarkerLines(
    ctx: CanvasRenderingContext2D,
    displayItems: MarkerDisplayItem[],
    selectedMarkerIds: Set<BeatMarker["id"]>,
    hoveredMarkerId: BeatMarker["id"] | null,
    width: number,
    height: number,
  ): void {
    for (const item of displayItems) {
      const m = item.marker;
      const x = this.timeToX(m.time);
      if (x < this.pianoWidth - 10 || x > width + 10) continue;

      const isSelected = selectedMarkerIds.has(m.id);
      const isHovered = m.id === hoveredMarkerId;
      const isBar = m.type === "bar";

      ctx.beginPath();
      if (isBar) {
        ctx.strokeStyle = isSelected
          ? "#ffffff"
          : isHovered
            ? "#fcd34d"
            : "#f59e0b";
        ctx.lineWidth = isSelected || isHovered ? 3 : 2.2;
        ctx.setLineDash([]);
      } else {
        ctx.strokeStyle = isSelected
          ? "#ffffff"
          : isHovered
            ? "#93c5fd"
            : "rgba(59, 130, 246, 0.65)";
        ctx.lineWidth = isSelected || isHovered ? 2.2 : 1.2;
        ctx.setLineDash([4, 3]);
      }
      ctx.moveTo(x, this.rulerHeight);
      ctx.lineTo(x, height);
      ctx.stroke();
      ctx.setLineDash([]);
    }
  }

  private renderMarkerSelection(
    ctx: CanvasRenderingContext2D,
    markers: BeatMarker[],
    selectedMarkerIds: Set<BeatMarker["id"]>,
    markerSelectionDrag: MarkerSelectionDrag | null,
    width: number,
    height: number,
  ): void {
    const selectedMarkers = markers.filter((marker) =>
      selectedMarkerIds.has(marker.id),
    );
    if (selectedMarkers.length > 0) {
      const firstX = this.timeToX(selectedMarkers[0].time);
      const lastX = this.timeToX(
        selectedMarkers[selectedMarkers.length - 1].time,
      );
      const left = Math.max(this.pianoWidth, firstX - 6);
      const right = Math.min(width, lastX + 6);
      if (right > left) {
        ctx.fillStyle = "rgba(59, 130, 246, 0.1)";
        ctx.fillRect(
          left,
          this.rulerHeight,
          right - left,
          height - this.rulerHeight,
        );
        ctx.fillStyle = "#93c5fd";
        ctx.fillRect(left - 2, this.rulerHeight + 2, 4, 14);
        ctx.fillRect(right - 2, this.rulerHeight + 2, 4, 14);
        ctx.strokeStyle = "rgba(147, 197, 253, 0.9)";
        ctx.lineWidth = 1;
        ctx.strokeRect(left - 5, this.rulerHeight + 2, 10, 14);
        ctx.strokeRect(right - 5, this.rulerHeight + 2, 10, 14);
      }
    }

    if (!markerSelectionDrag) return;
    const { startX, startY, currentX, currentY } = markerSelectionDrag;
    const left = Math.max(this.pianoWidth, Math.min(startX, currentX));
    const right = Math.min(width, Math.max(startX, currentX));
    const top = Math.max(this.rulerHeight, Math.min(startY, currentY));
    const bottom = Math.min(height, Math.max(startY, currentY));

    ctx.fillStyle = "rgba(96, 165, 250, 0.16)";
    ctx.fillRect(
      left,
      top,
      Math.max(0, right - left),
      Math.max(0, bottom - top),
    );
    ctx.strokeStyle = "rgba(96, 165, 250, 0.85)";
    ctx.lineWidth = 1;
    ctx.strokeRect(
      left,
      top,
      Math.max(0, right - left),
      Math.max(0, bottom - top),
    );
  }

  private renderRulerMarkersOverlay(
    ctx: CanvasRenderingContext2D,
    displayItems: MarkerDisplayItem[],
    selectedMarkerIds: Set<BeatMarker["id"]>,
    width: number,
  ): void {
    for (const item of displayItems) {
      const m = item.marker;
      const x = this.timeToX(m.time);
      if (x < this.pianoWidth - 10 || x > width + 10) continue;

      const isSelected = selectedMarkerIds.has(m.id);
      if (m.type === "bar") {
        ctx.fillStyle = isSelected ? "#ffffff" : "#f59e0b";
        ctx.beginPath();
        ctx.roundRect(x - 1, 4, 34, 17, 4);
        ctx.fill();

        ctx.fillStyle = "#121316";
        ctx.font = 'bold 11px "JetBrains Mono", monospace';
        ctx.fillText(`M${item.barNumber.toString()}`, x + 3, 16);

        if (item.segmentBpmText && this.pixelsPerSecond > 60) {
          ctx.fillStyle = "#fbbf24";
          ctx.font = '10px "JetBrains Mono", monospace';
          ctx.fillText(item.segmentBpmText, x + 3, 34);
        }
      } else {
        ctx.fillStyle = isSelected ? "#ffffff" : "#3b82f6";
        ctx.beginPath();
        ctx.moveTo(x - 4, this.rulerHeight - 9);
        ctx.lineTo(x + 4, this.rulerHeight - 9);
        ctx.lineTo(x, this.rulerHeight - 1);
        ctx.closePath();
        ctx.fill();

        if (this.pixelsPerSecond > 80) {
          ctx.fillStyle = "#93c5fd";
          ctx.font = '10px "JetBrains Mono", monospace';
          ctx.fillText(
            `${item.barNumber.toString()}.${item.beatInBar.toString()}`,
            x + 3,
            27,
          );
        }
      }
    }
  }

  private renderPianoKeyboard(
    ctx: CanvasRenderingContext2D,
    height: number,
  ): void {
    const visibleRows =
      Math.ceil((height - this.rulerHeight) / this.noteHeight) + 1;

    ctx.fillStyle = "#1a1c20";
    ctx.fillRect(0, 0, this.pianoWidth, this.rulerHeight);
    ctx.fillStyle = "#64748b";
    ctx.font = '600 10px "Inter", sans-serif';
    ctx.fillText("NOTES", 11, 25);

    for (let i = 0; i < visibleRows; i++) {
      const pitch = this.topPitch - i;
      if (pitch < this.minPitch || pitch > this.maxPitch) continue;

      const y = this.pitchToY(pitch);
      const semitone = pitch % 12;
      const isBlack = BLACK_KEYS.has(semitone);

      ctx.fillStyle = isBlack ? "#1e2025" : "#cbd5e1";
      ctx.fillRect(0, y, this.pianoWidth, this.noteHeight);

      if (isBlack) {
        ctx.fillStyle = "#0f1013";
        ctx.fillRect(0, y + 1, this.pianoWidth * 0.65, this.noteHeight - 2);
      }

      ctx.strokeStyle = "#334155";
      ctx.lineWidth = 0.6;
      ctx.beginPath();
      ctx.moveTo(0, y + this.noteHeight);
      ctx.lineTo(this.pianoWidth, y + this.noteHeight);
      ctx.stroke();

      if (semitone === 0 && this.noteHeight >= 9) {
        const octave = Math.floor(pitch / 12) - 1;
        ctx.fillStyle = "#0f172a";
        ctx.font = 'bold 9px "JetBrains Mono", monospace';
        ctx.fillText(
          `C${octave.toString()}`,
          this.pianoWidth - 22,
          y + this.noteHeight - 2,
        );
      }
    }

    ctx.strokeStyle = "#2e323b";
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(this.pianoWidth, 0);
    ctx.lineTo(this.pianoWidth, height);
    ctx.stroke();
  }
}
