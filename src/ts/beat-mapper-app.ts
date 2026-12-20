import { createDemoRubatoMidi } from "./demo-rubato-midi.ts";
import { MarkerTimelineModel } from "./marker-timeline-model.ts";
import { MidiBinaryEngine } from "./midi-binary-engine.ts";
import { quantizeNoteOnsets } from "./music-theory.ts";
import { NotationPreviewController } from "./notation-preview-controller.ts";
import { PianoRollRenderer } from "./piano-roll-renderer.ts";
import { PlaybackController } from "./playback-controller.ts";
import { WebAudioMidiPlayer } from "./web-audio-midi-player.ts";
import type {
  ActiveTool,
  BeatMarker,
  MarkerDragState,
  MarkerType,
  MidiData,
} from "./types.ts";

interface ElementIdMap {
  pianoRollCanvas: HTMLCanvasElement;
  toastContainer: HTMLElement;
  fileNameDisplay: HTMLElement;
  zoomXSlider: HTMLInputElement;
  zoomYSlider: HTMLInputElement;
  chkSnapNotes: HTMLInputElement;
  statBars: HTMLElement;
  statBeats: HTMLElement;
  statBpm: HTMLElement;
  iconPlay: HTMLElement;
  iconPause: HTMLElement;
  labelPlayPause: HTMLElement;
  midiFileInput: HTMLInputElement;
  dropOverlay: HTMLElement;
  btnLoadDemo: HTMLElement;
  btnPlayPause: HTMLElement;
  btnStop: HTMLElement;
  btnExportMidi: HTMLElement;
  btnUndo: HTMLElement;
  btnMetronome: HTMLElement;
  btnTap: HTMLElement;
  toolSelect: HTMLElement;
  toolBeat: HTMLElement;
  toolBar: HTMLElement;
  btnAutoFromMidi: HTMLElement;
  btnClearMarkers: HTMLElement;
  btnFitMidi: HTMLElement;
  cursorTooltip: HTMLElement;
  workspaceContainer: HTMLElement;
  timeDisplay: HTMLElement;
  barBeatDisplay: HTMLElement;
  selectPlaybackRate: HTMLSelectElement;
  selectQuantizeGrid: HTMLSelectElement;
  btnQuantize: HTMLElement;
  notationPreviewPanel: HTMLElement;
  notationPreviewScore: HTMLDivElement;
  notationPreviewKey: HTMLElement;
  selectNotationDenominator: HTMLSelectElement;
}

type DomCache = {
  [K in keyof ElementIdMap]: ElementIdMap[K];
};

function getById<K extends keyof ElementIdMap>(id: K): ElementIdMap[K] {
  const element = document.getElementById(id);
  if (!element) throw new Error(`Required page element "${id}" was not found.`);
  return element as ElementIdMap[K];
}

function queryDomElements(): DomCache {
  return {
    pianoRollCanvas: getById("pianoRollCanvas"),
    toastContainer: getById("toastContainer"),
    fileNameDisplay: getById("fileNameDisplay"),
    zoomXSlider: getById("zoomXSlider"),
    zoomYSlider: getById("zoomYSlider"),
    chkSnapNotes: getById("chkSnapNotes"),
    statBars: getById("statBars"),
    statBeats: getById("statBeats"),
    statBpm: getById("statBpm"),
    iconPlay: getById("iconPlay"),
    iconPause: getById("iconPause"),
    labelPlayPause: getById("labelPlayPause"),
    midiFileInput: getById("midiFileInput"),
    dropOverlay: getById("dropOverlay"),
    btnLoadDemo: getById("btnLoadDemo"),
    btnPlayPause: getById("btnPlayPause"),
    btnStop: getById("btnStop"),
    btnExportMidi: getById("btnExportMidi"),
    btnUndo: getById("btnUndo"),
    btnMetronome: getById("btnMetronome"),
    btnTap: getById("btnTap"),
    toolSelect: getById("toolSelect"),
    toolBeat: getById("toolBeat"),
    toolBar: getById("toolBar"),
    btnAutoFromMidi: getById("btnAutoFromMidi"),
    btnClearMarkers: getById("btnClearMarkers"),
    btnFitMidi: getById("btnFitMidi"),
    cursorTooltip: getById("cursorTooltip"),
    workspaceContainer: getById("workspaceContainer"),
    timeDisplay: getById("timeDisplay"),
    barBeatDisplay: getById("barBeatDisplay"),
    selectPlaybackRate: getById("selectPlaybackRate"),
    selectQuantizeGrid: getById("selectQuantizeGrid"),
    btnQuantize: getById("btnQuantize"),
    notationPreviewPanel: getById("notationPreviewPanel"),
    notationPreviewScore: getById("notationPreviewScore"),
    notationPreviewKey: getById("notationPreviewKey"),
    selectNotationDenominator: getById("selectNotationDenominator"),
  };
}

export class BeatMapperApp {
  readonly dom: DomCache;
  readonly player: WebAudioMidiPlayer;
  readonly renderer: PianoRollRenderer;
  readonly notationPreview: NotationPreviewController;
  readonly playback: PlaybackController;
  readonly timeline: MarkerTimelineModel;
  readonly toolButtons: Map<ActiveTool, HTMLElement>;

  midiData: MidiData | null = null;
  fileName = "demo_valse_rubato.mid";
  activeTool: ActiveTool = "beat";
  isPanning = false;
  panStartX = 0;
  panStartY = 0;
  panInitialScrollX = 0;
  panInitialTopPitch = 88;
  mousePos = { x: -1, y: -1 };

  constructor() {
    this.dom = queryDomElements();
    this.player = new WebAudioMidiPlayer();
    this.renderer = new PianoRollRenderer(this.dom.pianoRollCanvas);
    this.notationPreview = new NotationPreviewController({
      panel: this.dom.notationPreviewPanel,
      score: this.dom.notationPreviewScore,
      keyLabel: this.dom.notationPreviewKey,
      denominatorSelect: this.dom.selectNotationDenominator,
      quantizeGridSelect: this.dom.selectQuantizeGrid,
    });
    this.playback = new PlaybackController(this.player, {
      iconPlay: this.dom.iconPlay,
      iconPause: this.dom.iconPause,
      labelPlayPause: this.dom.labelPlayPause,
      timeDisplay: this.dom.timeDisplay,
      barBeatDisplay: this.dom.barBeatDisplay,
    });
    this.timeline = new MarkerTimelineModel({
      getMidiData: () => this.midiData,
      snapTimeToNearestNote: (time) => this.snapTimeToNearestNote(time),
      onMarkersChanged: () => {
        this.updateStats();
      },
      onUndoApplied: () => {
        this.player.resetSchedule();
      },
    });
    this.toolButtons = new Map<ActiveTool, HTMLElement>([
      ["select", this.dom.toolSelect],
      ["beat", this.dom.toolBeat],
      ["bar", this.dom.toolBar],
    ]);

    this.initEventListeners();
    this.renderer.resize(this.dom.workspaceContainer);
    this.loadDemo();
    this.playback.startLoop(() => this.getPlaybackContext());
  }

  private getPlaybackContext() {
    return {
      midiData: this.midiData,
      markers: this.timeline.markers,
      getMusicalPositionAt: (timeSec: number) =>
        this.timeline.getMusicalPositionAt(timeSec),
      ensurePlayheadVisible: (pos: number) => {
        const playheadX = this.renderer.timeToX(pos);
        if (playheadX > this.renderer.viewportWidth - 80) {
          this.renderer.scrollX = pos - 1.5;
        }
      },
      onRenderFrame: () => {
        this.render();
      },
    };
  }

  showToast(
    message: string,
    type: "info" | "success" | "warning" | "error" = "info",
  ): void {
    const toast = document.createElement("div");
    const colors: Record<typeof type, string> = {
      info: "bg-slate-800 border-blue-500 text-slate-100",
      success: "bg-emerald-950/90 border-emerald-500 text-emerald-200",
      warning: "bg-amber-950/90 border-amber-500 text-amber-200",
      error: "bg-rose-950/90 border-rose-500 text-rose-200",
    };
    toast.className = `px-3.5 py-2 rounded-lg border text-xs font-medium shadow-xl transition-all duration-300 ${colors[type]}`;
    toast.textContent = message;
    this.dom.toastContainer.appendChild(toast);
    setTimeout(() => {
      toast.style.opacity = "0";
      toast.style.transform = "translateY(8px)";
      setTimeout(() => {
        toast.remove();
      }, 300);
    }, 3200);
  }

  loadDemo(): void {
    this.playback.stop();
    this.midiData = createDemoRubatoMidi();
    this.fileName = "valse_rubato_demo.mid";
    this.notationPreview.syncDenominatorFromMidi(this.midiData);
    this.dom.fileNameDisplay.textContent = this.fileName;
    this.timeline.generateFromMidi(this.midiData);
    this.renderer.centerViewOnNotes(this.midiData);
    this.timeline.clearHistory();
    this.showToast(
      "Morceau de démonstration chargé. Déplacez ou ajoutez des repères sur les notes !",
      "info",
    );
  }

  async handleFileUpload(file: File | undefined): Promise<void> {
    if (!file) return;
    try {
      this.playback.stop();
      const buffer = await file.arrayBuffer();
      const parsed = MidiBinaryEngine.parse(buffer);
      this.midiData = parsed;
      this.fileName = file.name;
      this.notationPreview.syncDenominatorFromMidi(parsed);
      this.dom.fileNameDisplay.textContent = file.name;
      this.timeline.generateFromMidi(parsed);
      this.timeline.clearHistory();
      this.renderer.centerViewOnNotes(parsed);
      this.showToast(
        `Fichier "${file.name}" importé (${parsed.notes.length.toString()} notes).`,
        "success",
      );
    } catch (err) {
      console.error(err);
      this.showToast(
        `Erreur de lecture MIDI : ${err instanceof Error ? err.message : String(err)}`,
        "error",
      );
    }
  }

  fitMidiToView(): void {
    const fitted = this.renderer.fitMidiToView(
      this.midiData,
      this.dom.zoomXSlider,
      this.dom.zoomYSlider,
    );
    if (!fitted) {
      this.showToast("Aucune note MIDI à afficher.", "warning");
    }
  }

  undoEdit(): void {
    const undone = this.timeline.undoEdit();
    if (!undone) {
      this.showToast("Aucune modification à annuler.", "info");
      return;
    }
    this.showToast("Dernière modification annulée.", "success");
  }

  quantizeNotes(): void {
    if (!this.midiData) {
      this.showToast("Aucun fichier MIDI à quantifier.", "warning");
      return;
    }
    const subdivisionsPerBeat = this.notationPreview.getSubdivisionsPerBeat();
    const quantizedNotes = quantizeNoteOnsets(
      this.midiData.notes,
      this.timeline.markers,
      subdivisionsPerBeat,
    );
    if (!quantizedNotes) {
      this.showToast(
        "Placez au moins deux marqueurs distincts pour quantifier les notes.",
        "warning",
      );
      return;
    }
    const originalNotes = this.midiData.notes;
    const changed = quantizedNotes.some(
      (note, index) =>
        note.startTime !== originalNotes[index]?.startTime ||
        note.endTime !== originalNotes[index]?.endTime ||
        note.duration !== originalNotes[index]?.duration,
    );
    if (!changed) {
      this.showToast("Les notes sont déjà alignées sur cette grille.", "info");
      return;
    }
    this.timeline.recordUndoSnapshot();
    this.midiData.notes = quantizedNotes;
    this.midiData.duration = Math.max(
      this.midiData.duration,
      ...quantizedNotes.map((note) => note.endTime + 1),
    );
    this.notationPreview.invalidate();
    this.player.resetSchedule();
    this.showToast("Attaques des notes quantifiées.", "success");
  }

  snapTimeToNearestNote(rawTimeSec: number): number {
    if (!this.dom.chkSnapNotes.checked || !this.midiData) return rawTimeSec;

    const toleranceSec = 14 / this.renderer.pixelsPerSecond;
    let closestTime = rawTimeSec;
    let minDiff = toleranceSec;

    for (const note of this.midiData.notes) {
      const diff = Math.abs(note.startTime - rawTimeSec);
      if (diff < minDiff) {
        minDiff = diff;
        closestTime = note.startTime;
      }
    }
    return closestTime;
  }

  updateStats(): void {
    this.notationPreview.invalidate();
    const markers = this.timeline.markers;
    const barsCount = markers.filter((m) => m.type === "bar").length;
    this.dom.statBars.textContent = barsCount.toString();
    this.dom.statBeats.textContent = markers.length.toString();

    if (markers.length >= 2) {
      const firstT = markers[0].time;
      const lastT = markers[markers.length - 1].time;
      const totalSpan = lastT - firstT;
      if (totalSpan > 0.1) {
        const avgBpm = ((markers.length - 1) / totalSpan) * 60;
        this.dom.statBpm.textContent = `${avgBpm.toFixed(1)} BPM`;
      }
    } else {
      this.dom.statBpm.textContent = "-- BPM";
    }
  }

  tapMarker(type: MarkerType = "beat"): void {
    if (!this.midiData) return;
    const tapTime = this.player.isPlaying ? this.player.playbackPosition : 0;
    this.timeline.addMarker(tapTime, type);
    this.player.playMetronomeClick(type === "bar");
  }

  exportMidiFile(): void {
    if (!this.midiData) {
      this.showToast("Aucun fichier MIDI à exporter.", "warning");
      return;
    }
    if (this.timeline.markers.length < 2) {
      this.showToast(
        "Placez au moins 2 marqueurs de temps pour calculer la grille.",
        "warning",
      );
      return;
    }
    try {
      const blob = MidiBinaryEngine.exportRemappedMidi(
        this.midiData,
        this.timeline.markers,
      );
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      const baseName = this.fileName.replace(/\.(mid|midi)$/i, "");
      a.href = url;
      a.download = `${baseName}_beatmapped.mid`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      this.showToast("Fichier MIDI remappé exporté avec succès !", "success");
    } catch (err) {
      console.error(err);
      this.showToast("Erreur lors de l'exportation MIDI.", "error");
    }
  }

  getSelectionModeAtX(x: number): MarkerDragState["mode"] | null {
    if (this.activeTool !== "select") return null;
    const edges = this.timeline.getSelectedTimeEdges();
    if (!edges) return null;

    const leftX = this.renderer.timeToX(edges.leftTime);
    const rightX = this.renderer.timeToX(edges.rightTime);
    const hitTolerance = 8;
    if (Math.abs(x - leftX) <= hitTolerance) return "left-edge";
    if (Math.abs(x - rightX) <= hitTolerance) return "right-edge";
    if (x > leftX && x < rightX) return "inside";
    return null;
  }

  private setTool(tool: ActiveTool): void {
    this.activeTool = tool;
    for (const button of this.toolButtons.values()) {
      button.className =
        "tool-btn px-2.5 py-1 rounded-md text-xs font-medium flex items-center gap-1.5 border border-transparent text-slate-300 hover:bg-daw-panel transition";
    }
    const activeBtn = this.toolButtons.get(tool);
    if (!activeBtn) {
      throw new Error(`Tool button "${tool}" was not found.`);
    }
    if (tool === "select") {
      activeBtn.className =
        "tool-btn px-2.5 py-1 rounded-md text-xs font-medium flex items-center gap-1.5 border border-slate-500 bg-slate-700/60 text-white transition";
      this.renderer.canvas.style.cursor = "default";
    } else if (tool === "beat") {
      activeBtn.className =
        "tool-btn px-2.5 py-1 rounded-md text-xs font-medium flex items-center gap-1.5 border border-blue-500 bg-blue-600/20 text-blue-300 tool-btn-active transition";
      this.renderer.canvas.style.cursor = "crosshair";
    } else {
      activeBtn.className =
        "tool-btn px-2.5 py-1 rounded-md text-xs font-medium flex items-center gap-1.5 border border-amber-500 bg-amber-500/20 text-amber-300 tool-bar-active transition";
      this.renderer.canvas.style.cursor = "crosshair";
    }
  }

  initEventListeners(): void {
    const canvas = this.renderer.canvas;
    const {
      midiFileInput,
      dropOverlay,
      btnLoadDemo,
      btnPlayPause,
      btnStop,
      btnExportMidi,
      btnUndo,
      selectPlaybackRate,
      selectNotationDenominator,
      btnQuantize,
      btnMetronome,
      btnTap,
      toolSelect,
      toolBeat,
      toolBar,
      btnAutoFromMidi,
      btnClearMarkers,
      btnFitMidi,
      zoomXSlider,
      zoomYSlider,
      cursorTooltip,
    } = this.dom;

    window.addEventListener("resize", () => {
      this.renderer.resize(this.dom.workspaceContainer);
    });

    midiFileInput.addEventListener("change", (event) => {
      const file = (event.currentTarget as HTMLInputElement).files?.[0];
      if (file) void this.handleFileUpload(file);
    });

    window.addEventListener("dragover", (e) => {
      e.preventDefault();
      dropOverlay.classList.remove("hidden");
    });
    window.addEventListener("dragleave", (e) => {
      if (e.relatedTarget === null) dropOverlay.classList.add("hidden");
    });
    window.addEventListener("drop", (e) => {
      e.preventDefault();
      dropOverlay.classList.add("hidden");
      const file = e.dataTransfer?.files[0];
      if (file) {
        void this.handleFileUpload(file);
      }
    });

    btnLoadDemo.addEventListener("click", () => {
      this.loadDemo();
    });
    btnPlayPause.addEventListener("click", () => {
      this.playback.togglePlayPause(this.midiData);
    });
    btnStop.addEventListener("click", () => {
      this.playback.stop();
    });
    btnExportMidi.addEventListener("click", () => {
      this.exportMidiFile();
    });
    btnUndo.addEventListener("click", () => {
      this.undoEdit();
    });
    selectPlaybackRate.addEventListener("change", (event) => {
      this.player.playbackRate = Number(
        (event.currentTarget as HTMLSelectElement).value,
      );
    });
    selectNotationDenominator.addEventListener("change", () => {
      this.notationPreview.invalidate();
    });
    btnQuantize.addEventListener("click", () => {
      this.quantizeNotes();
    });

    btnMetronome.addEventListener("click", () => {
      this.player.metronomeEnabled = !this.player.metronomeEnabled;
      btnMetronome.className = this.player.metronomeEnabled
        ? "px-2.5 py-1.5 rounded-lg bg-blue-600/20 border border-blue-500/50 text-blue-300 hover:bg-blue-600/30 transition flex items-center gap-1.5 text-xs font-medium"
        : "px-2.5 py-1.5 rounded-lg bg-daw-surface border border-daw-border text-slate-400 hover:text-slate-200 transition flex items-center gap-1.5 text-xs font-medium";
    });

    btnTap.addEventListener("click", () => {
      this.tapMarker("beat");
    });

    toolSelect.addEventListener("click", () => {
      this.setTool("select");
    });
    toolBeat.addEventListener("click", () => {
      this.setTool("beat");
    });
    toolBar.addEventListener("click", () => {
      this.setTool("bar");
    });

    btnAutoFromMidi.addEventListener("click", () => {
      if (!this.midiData) return;
      const before = this.timeline.captureEditSnapshot();
      this.timeline.generateFromMidi(this.midiData);
      this.timeline.commitSnapshotIfChanged(before);
      this.showToast(
        "Grille réinitialisée depuis le fichier MIDI d'origine.",
        "info",
      );
    });

    btnClearMarkers.addEventListener("click", () => {
      this.timeline.clearAllMarkers();
      this.showToast("Tous les marqueurs ont été supprimés.", "warning");
    });

    btnFitMidi.addEventListener("click", () => {
      this.fitMidiToView();
    });

    zoomXSlider.addEventListener("input", (event) => {
      this.renderer.pixelsPerSecond = Number(
        (event.currentTarget as HTMLInputElement).value,
      );
    });
    zoomYSlider.addEventListener("input", (event) => {
      this.renderer.noteHeight = Number(
        (event.currentTarget as HTMLInputElement).value,
      );
    });

    window.addEventListener("keydown", (e) => {
      if (
        e.target instanceof HTMLInputElement ||
        e.target instanceof HTMLSelectElement ||
        e.target instanceof HTMLTextAreaElement ||
        (e.target instanceof HTMLElement && e.target.isContentEditable)
      ) {
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") {
        e.preventDefault();
        this.undoEdit();
        return;
      }
      if (e.code === "Space") {
        e.preventDefault();
        this.playback.togglePlayPause(this.midiData);
      } else if (e.key === "t" || e.key === "T") {
        e.preventDefault();
        this.tapMarker("beat");
      } else if (e.key === "m" || e.key === "M") {
        e.preventDefault();
        this.tapMarker("bar");
      } else if (e.key === "Delete" || e.key === "Backspace") {
        if (this.timeline.selectedMarkerId !== null) {
          this.timeline.deleteMarker(this.timeline.selectedMarkerId);
        }
      } else if (e.key === "1") {
        this.setTool("select");
      } else if (e.key === "2") {
        this.setTool("beat");
      } else if (e.key === "3") {
        this.setTool("bar");
      }
    });

    canvas.addEventListener("contextmenu", (e) => {
      e.preventDefault();
    });

    canvas.addEventListener("mousedown", (e) => {
      const rect = canvas.getBoundingClientRect();
      const x = e.clientX - rect.left;
      const y = e.clientY - rect.top;

      if (x < this.renderer.pianoWidth && y > this.renderer.rulerHeight) {
        const pitch = this.renderer.yToPitch(y);
        if (
          pitch >= this.renderer.minPitch &&
          pitch <= this.renderer.maxPitch
        ) {
          this.player.playNote(pitch, 100, 0.35);
        }
        return;
      }

      if (e.button === 2) {
        const hit = this.renderer.findMarkerAtX(this.timeline.markers, x);
        if (hit) {
          this.timeline.deleteMarker(hit.id);
        }
        return;
      }

      if (e.button === 1) {
        this.isPanning = true;
        this.panStartX = x;
        this.panStartY = y;
        this.panInitialScrollX = this.renderer.scrollX;
        this.panInitialTopPitch = this.renderer.topPitch;
        canvas.style.cursor = "grabbing";
        return;
      }

      if (e.button === 0 && x >= this.renderer.pianoWidth) {
        const hit = this.renderer.findMarkerAtX(this.timeline.markers, x);
        if (
          hit &&
          ((this.activeTool === "bar" && hit.type === "beat") ||
            (this.activeTool === "beat" && hit.type === "bar"))
        ) {
          this.timeline.setMarkerType(hit.id, this.activeTool);
          return;
        }
        if (this.activeTool === "select") {
          const mode = this.getSelectionModeAtX(x);
          if (mode && hit) {
            this.timeline.beginMarkerDrag(
              hit.id,
              mode,
              x,
              this.renderer.xToTime(x),
            );
            canvas.style.cursor =
              mode === "left-edge"
                ? "w-resize"
                : mode === "right-edge"
                  ? "e-resize"
                  : "col-resize";
            return;
          }
          if (mode) {
            const firstSelectedId: BeatMarker["id"] | null =
              this.timeline.markers.find((marker) =>
                this.timeline.selectedMarkerIds.has(marker.id),
              )?.id ?? null;
            this.timeline.beginMarkerDrag(
              firstSelectedId,
              mode,
              x,
              this.renderer.xToTime(x),
            );
            canvas.style.cursor =
              mode === "left-edge"
                ? "w-resize"
                : mode === "right-edge"
                  ? "e-resize"
                  : "col-resize";
            return;
          }
          if (hit) {
            this.timeline.selectedMarkerIds = new Set([hit.id]);
            this.timeline.selectedMarkerId = hit.id;
            this.timeline.beginMarkerDrag(
              hit.id,
              "left-edge",
              x,
              this.renderer.xToTime(x),
            );
            canvas.style.cursor = "w-resize";
            return;
          }
        } else if (hit) {
          this.timeline.selectedMarkerIds = new Set([hit.id]);
          this.timeline.beginMarkerDrag(
            hit.id,
            "individual",
            x,
            this.renderer.xToTime(x),
          );
          canvas.style.cursor = "ew-resize";
          return;
        }

        if (y <= this.renderer.rulerHeight && this.activeTool === "select") {
          this.player.playbackPosition = this.renderer.xToTime(x);
          this.player.resetSchedule();
          return;
        }

        if (this.activeTool === "beat" || this.activeTool === "bar") {
          const rawTime = this.renderer.xToTime(x);
          const snappedTime = this.snapTimeToNearestNote(rawTime);
          const before = this.timeline.captureEditSnapshot();
          this.timeline.addMarker(snappedTime, this.activeTool, false);
          this.timeline.beginMarkerDrag(
            this.timeline.selectedMarkerId,
            "individual",
            x,
            this.renderer.xToTime(x),
          );
          this.timeline.markerDragBefore = before;
        } else {
          this.timeline.clearSelection();
          this.timeline.markerSelectionDrag = {
            startX: x,
            startY: y,
            currentX: x,
            currentY: y,
          };
          canvas.style.cursor = "crosshair";
        }
      }
    });

    window.addEventListener("mousemove", (e) => {
      const rect = canvas.getBoundingClientRect();
      const x = e.clientX - rect.left;
      const y = e.clientY - rect.top;
      this.mousePos = { x, y };

      const insideTimeline =
        x >= this.renderer.pianoWidth &&
        x <= rect.width &&
        y >= 0 &&
        y <= rect.height;
      this.notationPreview.setPanelVisible(insideTimeline);

      if (this.isPanning) {
        const dx = x - this.panStartX;
        const dy = y - this.panStartY;
        this.renderer.scrollX = Math.max(
          0,
          this.panInitialScrollX - dx / this.renderer.pixelsPerSecond,
        );
        const pitchDelta = Math.round(dy / this.renderer.noteHeight);
        this.renderer.topPitch = Math.max(
          this.renderer.minPitch,
          Math.min(
            this.renderer.maxPitch,
            this.panInitialTopPitch + pitchDelta,
          ),
        );
        return;
      }

      if (this.timeline.markerSelectionDrag) {
        this.timeline.markerSelectionDrag.currentX = Math.max(
          this.renderer.pianoWidth,
          Math.min(rect.width, x),
        );
        this.timeline.markerSelectionDrag.currentY = Math.max(
          this.renderer.rulerHeight,
          Math.min(rect.height, y),
        );
        cursorTooltip.classList.add("hidden");
        return;
      }

      if (this.timeline.draggingMarkerId !== null) {
        const targetTime = this.timeline.markerDragTargetTime(
          x,
          this.renderer.pixelsPerSecond,
          (px) => this.renderer.xToTime(px),
        );
        const movedTime = this.timeline.moveMarkerTo(targetTime);
        if (movedTime !== null) {
          cursorTooltip.classList.remove("hidden");
          cursorTooltip.style.left = `${Math.min(rect.width - 90, Math.max(65, x + 12)).toString()}px`;
          cursorTooltip.style.top = `${Math.max(50, y - 24).toString()}px`;
          cursorTooltip.textContent = `${movedTime.toFixed(3)}s`;
        }
        return;
      }

      if (insideTimeline) {
        const hit = this.renderer.findMarkerAtX(this.timeline.markers, x);
        this.timeline.hoveredMarkerId = hit ? hit.id : null;
        const selectionMode = this.getSelectionModeAtX(x);
        if (selectionMode === "left-edge") {
          canvas.style.cursor = "w-resize";
        } else if (selectionMode === "right-edge") {
          canvas.style.cursor = "e-resize";
        } else if (selectionMode === "inside") {
          canvas.style.cursor = "col-resize";
        } else if (hit) {
          canvas.style.cursor = "ew-resize";
        } else {
          canvas.style.cursor =
            this.activeTool === "select" ? "default" : "crosshair";
        }

        const hoverTime = this.snapTimeToNearestNote(this.renderer.xToTime(x));
        cursorTooltip.classList.remove("hidden");
        cursorTooltip.style.left = `${Math.min(rect.width - 90, Math.max(65, x + 12)).toString()}px`;
        cursorTooltip.style.top = `${Math.max(50, y - 24).toString()}px`;
        cursorTooltip.textContent = `${hoverTime.toFixed(3)}s`;
      } else {
        this.timeline.hoveredMarkerId = null;
        cursorTooltip.classList.add("hidden");
      }
    });

    window.addEventListener("mouseup", () => {
      if (this.isPanning) {
        this.isPanning = false;
        canvas.style.cursor =
          this.activeTool === "select" ? "default" : "crosshair";
      }
      if (this.timeline.draggingMarkerId !== null) {
        this.timeline.commitMarkerDragHistory();
        this.timeline.draggingMarkerId = null;
        this.timeline.markerDragState = null;
        canvas.style.cursor =
          this.activeTool === "select" ? "default" : "crosshair";
      }
      if (this.timeline.markerSelectionDrag) {
        const { startX, currentX } = this.timeline.markerSelectionDrag;
        this.timeline.selectRange(
          this.renderer.xToTime(startX),
          this.renderer.xToTime(currentX),
        );
        this.timeline.markerSelectionDrag = null;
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
          const timeAtMouse = this.renderer.xToTime(mouseX);

          const zoomFactor = e.deltaY < 0 ? 1.15 : 0.87;
          this.renderer.pixelsPerSecond = Math.max(
            Number(zoomXSlider.min),
            Math.min(450, this.renderer.pixelsPerSecond * zoomFactor),
          );
          zoomXSlider.value = this.renderer.pixelsPerSecond.toString();

          this.renderer.scrollX = Math.max(
            0,
            timeAtMouse -
              (mouseX - this.renderer.pianoWidth) /
                this.renderer.pixelsPerSecond,
          );
        } else if (e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) {
          const delta = e.deltaX !== 0 ? e.deltaX : e.deltaY;
          this.renderer.scrollX = Math.max(
            0,
            this.renderer.scrollX +
              (delta * 0.5) / this.renderer.pixelsPerSecond,
          );
        } else {
          const pitchStep = e.deltaY > 0 ? -2 : 2;
          this.renderer.topPitch = Math.max(
            this.renderer.minPitch,
            Math.min(
              this.renderer.maxPitch,
              this.renderer.topPitch + pitchStep,
            ),
          );
        }
      },
      { passive: false },
    );
  }

  render(): void {
    this.renderer.render({
      midiData: this.midiData,
      markers: this.timeline.markers,
      selectedMarkerIds: this.timeline.selectedMarkerIds,
      hoveredMarkerId: this.timeline.hoveredMarkerId,
      draggingMarkerId: this.timeline.draggingMarkerId,
      markerSelectionDrag: this.timeline.markerSelectionDrag,
      activeTool: this.activeTool,
      mousePos: this.mousePos,
      isPlaying: this.player.isPlaying,
      playbackPosition: this.player.playbackPosition,
      snapTimeToNearestNote: (rawTime) => this.snapTimeToNearestNote(rawTime),
    });
    this.notationPreview.render(
      this.midiData,
      this.timeline.markers,
      this.renderer.xToTime(this.mousePos.x),
    );
  }
}

if (typeof window !== "undefined") {
  window.addEventListener("DOMContentLoaded", () => {
    window.app = new BeatMapperApp();
  });
}
