import type { MarkerTimelineModel } from "./marker-timeline-model.ts";
import type { NotationPreviewController } from "./notation-preview-controller.ts";
import type { PianoRollRenderer } from "./piano-roll-renderer.ts";
import type { PlaybackController } from "./playback-controller.ts";
import type { ActiveTool, MarkerDragState, MarkerType, MidiData } from "./types.ts";

export interface CanvasInteractionDeps {
  renderer: PianoRollRenderer;
  timeline: MarkerTimelineModel;
  playback: PlaybackController;
  notationPreview: NotationPreviewController;
  tooltipEl: HTMLElement;
  zoomXSlider: HTMLInputElement;
  getMidiData: () => MidiData | null;
  getActiveTool: () => ActiveTool;
  setActiveTool: (tool: ActiveTool) => void;
  snapTimeToNearestNote: (rawTimeSec: number) => number;
  onUndo: () => void;
  onRedo: () => void;
  onTapMarker: (type: MarkerType) => void;
  onToggleLoop: () => void;
  onDeleteSelected: () => void;
  onUserScrollOrPan: () => void;
}

function cursorForDragMode(mode: MarkerDragState["mode"]): string {
  if (mode === "left-edge") return "w-resize";
  if (mode === "right-edge") return "e-resize";
  if (mode === "inside") return "col-resize";
  return "ew-resize";
}

export class CanvasInteractionController {
  private readonly deps: CanvasInteractionDeps;
  mousePos = { x: -1, y: -1 };
  private isPanning = false;
  private isScrubbingRuler = false;
  private panStartX = 0;
  private panStartY = 0;
  private panInitialScrollX = 0;
  private panInitialTopPitch = 88;

  constructor(deps: CanvasInteractionDeps) {
    this.deps = deps;
  }

  private getSelectionModeAt(x: number, y: number): MarkerDragState["mode"] | null {
    if (this.deps.getActiveTool() !== "select") return null;
    if (y < 0 || y > this.deps.renderer.viewportHeight) return null;
    const edges = this.deps.timeline.getSelectedTimeEdges();
    if (!edges) return null;

    const leftX = this.deps.renderer.timeToX(edges.leftTime);
    const rightX = this.deps.renderer.timeToX(edges.rightTime);
    const hitTolerance = 8;
    if (Math.abs(x - leftX) <= hitTolerance) return "left-edge";
    if (Math.abs(x - rightX) <= hitTolerance) return "right-edge";
    if (x > leftX && x < rightX) return "inside";
    return null;
  }

  private defaultCursor(): string {
    return this.deps.getActiveTool() === "select" ? "default" : "crosshair";
  }

  private showTooltip(
    x: number,
    y: number,
    timeSec: number,
    rectWidth: number,
  ): void {
    const tooltip = this.deps.tooltipEl;
    tooltip.classList.remove("hidden");
    tooltip.style.left = `${Math.min(rectWidth - 90, Math.max(65, x + 12)).toString()}px`;
    tooltip.style.top = `${Math.max(50, y - 24).toString()}px`;
    tooltip.textContent = `${timeSec.toFixed(3)}s`;
  }

  private hideTooltip(): void {
    this.deps.tooltipEl.classList.add("hidden");
  }

  bind(): void {
    const { renderer, timeline, playback, notationPreview, zoomXSlider } =
      this.deps;
    const canvas = renderer.canvas;

    window.addEventListener("keydown", (e) => {
      if (
        e.target instanceof HTMLInputElement ||
        e.target instanceof HTMLSelectElement ||
        e.target instanceof HTMLTextAreaElement ||
        (e.target instanceof HTMLElement && e.target.isContentEditable)
      ) {
        return;
      }
      const lowerKey = e.key.toLowerCase();
      if ((e.ctrlKey || e.metaKey) && lowerKey === "z") {
        e.preventDefault();
        if (e.shiftKey) {
          this.deps.onRedo();
        } else {
          this.deps.onUndo();
        }
        return;
      }
      if ((e.ctrlKey || e.metaKey) && lowerKey === "y") {
        e.preventDefault();
        this.deps.onRedo();
        return;
      }
      if (e.code === "Space") {
        e.preventDefault();
        playback.togglePlayPause(this.deps.getMidiData());
      } else if (lowerKey === "t") {
        e.preventDefault();
        this.deps.onTapMarker("beat");
      } else if (lowerKey === "m") {
        e.preventDefault();
        this.deps.onTapMarker("bar");
      } else if (lowerKey === "l") {
        e.preventDefault();
        this.deps.onToggleLoop();
      } else if (e.key === "Delete" || e.key === "Backspace") {
        e.preventDefault();
        this.deps.onDeleteSelected();
      } else if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
        const step = e.shiftKey ? 0.001 : 0.01;
        const delta = e.key === "ArrowLeft" ? -step : step;
        if (timeline.nudgeSelectedMarkers(delta)) {
          e.preventDefault();
        }
      } else if (e.key === "1") {
        this.deps.setActiveTool("select");
      } else if (e.key === "2") {
        this.deps.setActiveTool("beat");
      } else if (e.key === "3") {
        this.deps.setActiveTool("bar");
      }
    });

    canvas.addEventListener("contextmenu", (e) => {
      e.preventDefault();
    });

    canvas.addEventListener("mousedown", (e) => {
      const rect = canvas.getBoundingClientRect();
      const x = e.clientX - rect.left;
      const y = e.clientY - rect.top;

      if (x < renderer.pianoWidth && y > renderer.rulerHeight) {
        const pitch = renderer.yToPitch(y);
        if (pitch >= renderer.minPitch && pitch <= renderer.maxPitch) {
          playback.player.playNote(pitch, 100, 0.35);
        }
        return;
      }

      if (e.button === 2) {
        const hit = renderer.findMarkerAtX(timeline.markers, x);
        if (hit) {
          timeline.deleteMarker(hit.id);
        }
        return;
      }

      if (e.button === 1) {
        this.isPanning = true;
        this.panStartX = x;
        this.panStartY = y;
        this.panInitialScrollX = renderer.scrollX;
        this.panInitialTopPitch = renderer.topPitch;
        this.deps.onUserScrollOrPan();
        canvas.style.cursor = "grabbing";
        return;
      }

      if (e.button !== 0 || x < renderer.pianoWidth) return;

      const hit = renderer.findMarkerAtX(timeline.markers, x);
      const activeTool = this.deps.getActiveTool();

      // Allow ruler scrubbing in any tool when not clicking directly on a marker
      if (y <= renderer.rulerHeight && !hit) {
        this.isScrubbingRuler = true;
        playback.seekTo(renderer.xToTime(x));
        canvas.style.cursor = "ew-resize";
        return;
      }

      if (
        hit &&
        ((activeTool === "bar" && hit.type === "beat") ||
          (activeTool === "beat" && hit.type === "bar"))
      ) {
        timeline.setMarkerType(hit.id, activeTool);
        return;
      }

      if (activeTool === "select") {
        const mode = this.getSelectionModeAt(x, y);
        if (mode) {
          const anchorId =
            hit?.id ??
            timeline.markers.find((marker) =>
              timeline.selectedMarkerIds.has(marker.id),
            )?.id ??
            null;
          timeline.beginMarkerDrag(anchorId, mode, x, renderer.xToTime(x));
          canvas.style.cursor = cursorForDragMode(mode);
          return;
        }
        if (hit) {
          timeline.selectedMarkerIds = new Set([hit.id]);
          timeline.selectedMarkerId = hit.id;
          timeline.beginMarkerDrag(hit.id, "left-edge", x, renderer.xToTime(x));
          canvas.style.cursor = "w-resize";
          return;
        }
      } else if (hit) {
        timeline.selectedMarkerIds = new Set([hit.id]);
        timeline.beginMarkerDrag(hit.id, "individual", x, renderer.xToTime(x));
        canvas.style.cursor = "ew-resize";
        return;
      }

      if (activeTool === "beat" || activeTool === "bar") {
        const rawTime = renderer.xToTime(x);
        const snappedTime = this.deps.snapTimeToNearestNote(rawTime);
        const before = timeline.captureEditSnapshot();
        timeline.addMarker(snappedTime, activeTool, false);
        timeline.beginMarkerDrag(
          timeline.selectedMarkerId,
          "individual",
          x,
          renderer.xToTime(x),
        );
        timeline.markerDragBefore = before;
      } else {
        timeline.clearSelection();
        timeline.markerSelectionDrag = {
          startX: x,
          startY: y,
          currentX: x,
          currentY: y,
        };
        canvas.style.cursor = "crosshair";
      }
    });

    window.addEventListener("mousemove", (e) => {
      const rect = canvas.getBoundingClientRect();
      const x = e.clientX - rect.left;
      const y = e.clientY - rect.top;
      this.mousePos = { x, y };

      const insideTimeline =
        x >= renderer.pianoWidth &&
        x <= rect.width &&
        y >= 0 &&
        y <= rect.height;
      notationPreview.setPanelVisible(insideTimeline);

      if (this.isScrubbingRuler) {
        const timeSec = renderer.xToTime(x);
        playback.seekTo(timeSec);
        this.showTooltip(x, y, timeSec, rect.width);
        return;
      }

      if (this.isPanning) {
        const dx = x - this.panStartX;
        const dy = y - this.panStartY;
        renderer.scrollX = Math.max(
          0,
          this.panInitialScrollX - dx / renderer.pixelsPerSecond,
        );
        const pitchDelta = Math.round(dy / renderer.noteHeight);
        renderer.topPitch = Math.max(
          renderer.minPitch,
          Math.min(renderer.maxPitch, this.panInitialTopPitch + pitchDelta),
        );
        return;
      }

      if (timeline.markerSelectionDrag) {
        timeline.markerSelectionDrag.currentX = Math.max(
          renderer.pianoWidth,
          Math.min(rect.width, x),
        );
        timeline.markerSelectionDrag.currentY = Math.max(
          renderer.rulerHeight,
          Math.min(rect.height, y),
        );
        this.hideTooltip();
        return;
      }

      if (timeline.draggingMarkerId !== null) {
        const targetTime = timeline.markerDragTargetTime(
          x,
          renderer.pixelsPerSecond,
          (px) => renderer.xToTime(px),
        );
        const movedTime = timeline.moveMarkerTo(targetTime);
        if (movedTime !== null) {
          this.showTooltip(x, y, movedTime, rect.width);
        }
        return;
      }

      if (insideTimeline) {
        const hit = renderer.findMarkerAtX(timeline.markers, x);
        timeline.hoveredMarkerId = hit ? hit.id : null;
        const selectionMode = this.getSelectionModeAt(x, y);
        if (selectionMode) {
          canvas.style.cursor = cursorForDragMode(selectionMode);
        } else if (hit) {
          canvas.style.cursor = "ew-resize";
        } else if (y <= renderer.rulerHeight) {
          canvas.style.cursor = "pointer";
        } else {
          canvas.style.cursor = this.defaultCursor();
        }

        const hoverTime = this.deps.snapTimeToNearestNote(renderer.xToTime(x));
        this.showTooltip(x, y, hoverTime, rect.width);
      } else {
        timeline.hoveredMarkerId = null;
        this.hideTooltip();
      }
    });

    window.addEventListener("mouseup", () => {
      if (this.isScrubbingRuler) {
        this.isScrubbingRuler = false;
        canvas.style.cursor = this.defaultCursor();
      }
      if (this.isPanning) {
        this.isPanning = false;
        canvas.style.cursor = this.defaultCursor();
      }
      if (timeline.draggingMarkerId !== null) {
        timeline.commitMarkerDragHistory();
        timeline.draggingMarkerId = null;
        timeline.markerDragState = null;
        canvas.style.cursor = this.defaultCursor();
      }
      if (timeline.markerSelectionDrag) {
        const { startX, currentX } = timeline.markerSelectionDrag;
        timeline.selectRange(
          renderer.xToTime(startX),
          renderer.xToTime(currentX),
        );
        timeline.markerSelectionDrag = null;
        canvas.style.cursor = "default";
      }
    });

    canvas.addEventListener(
      "wheel",
      (e) => {
        e.preventDefault();
        if (e.ctrlKey || e.metaKey) {
          const rect = canvas.getBoundingClientRect();
          const mouseX = e.clientX - rect.left;
          const timeAtMouse = renderer.xToTime(mouseX);

          const zoomFactor = e.deltaY < 0 ? 1.15 : 0.87;
          const maxZoom = Number(zoomXSlider.max) || 450;
          renderer.pixelsPerSecond = Math.max(
            Number(zoomXSlider.min),
            Math.min(maxZoom, renderer.pixelsPerSecond * zoomFactor),
          );
          zoomXSlider.value = renderer.pixelsPerSecond.toString();

          renderer.scrollX = Math.max(
            0,
            timeAtMouse -
              (mouseX - renderer.pianoWidth) / renderer.pixelsPerSecond,
          );
        } else if (e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) {
          const delta = e.deltaX !== 0 ? e.deltaX : e.deltaY;
          this.deps.onUserScrollOrPan();
          renderer.scrollX = Math.max(
            0,
            renderer.scrollX + (delta * 0.5) / renderer.pixelsPerSecond,
          );
        } else {
          const pitchStep = e.deltaY > 0 ? -2 : 2;
          renderer.topPitch = Math.max(
            renderer.minPitch,
            Math.min(renderer.maxPitch, renderer.topPitch + pitchStep),
          );
        }
      },
      { passive: false },
    );
  }
}
