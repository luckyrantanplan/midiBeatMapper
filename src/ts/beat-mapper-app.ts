import { CanvasInteractionController } from "./canvas-interaction-controller.ts";
import { createDemoRubatoMidi } from "./demo-rubato-midi.ts";
import { MarkerTimelineModel } from "./marker-timeline-model.ts";
import { MidiBinaryEngine } from "./midi-binary-engine.ts";
import { getNotationWindow, quantizeNoteOnsets } from "./music-theory.ts";
import { NotationPreviewController } from "./notation-preview-controller.ts";
import { PianoRollRenderer } from "./piano-roll-renderer.ts";
import { PlaybackController } from "./playback-controller.ts";
import { WebAudioMidiPlayer } from "./web-audio-midi-player.ts";
import type { ActiveTool, MarkerType, MidiData } from "./types.ts";

function requiredEl<T extends HTMLElement = HTMLElement>(
  id: string,
  expectedType?: new () => T,
): T {
  const element = document.getElementById(id);
  if (!element) throw new Error(`Required page element "${id}" was not found.`);
  if (expectedType && !(element instanceof expectedType)) {
    throw new Error(`Page element "${id}" has an unexpected element type.`);
  }
  return element as T;
}

const TOOL_BUTTON_ACTIVE_CLASS: Record<ActiveTool, string> = {
  select:
    "tool-btn px-2.5 py-1 rounded-md text-xs font-medium flex items-center gap-1.5 border border-slate-500 bg-slate-700/60 text-white transition",
  beat: "tool-btn px-2.5 py-1 rounded-md text-xs font-medium flex items-center gap-1.5 border border-blue-500 bg-blue-600/20 text-blue-300 tool-btn-active transition",
  bar: "tool-btn px-2.5 py-1 rounded-md text-xs font-medium flex items-center gap-1.5 border border-amber-500 bg-amber-500/20 text-amber-300 tool-bar-active transition",
};
const TOOL_BUTTON_IDLE_CLASS =
  "tool-btn px-2.5 py-1 rounded-md text-xs font-medium flex items-center gap-1.5 border border-transparent text-slate-300 hover:bg-daw-panel transition";

export class BeatMapperApp {
  readonly dom;
  readonly player: WebAudioMidiPlayer;
  readonly renderer: PianoRollRenderer;
  readonly notationPreview: NotationPreviewController;
  readonly playback: PlaybackController;
  readonly timeline: MarkerTimelineModel;
  readonly interactions: CanvasInteractionController;
  readonly toolButtons: Map<ActiveTool, HTMLElement>;

  midiData: MidiData | null = null;
  fileName = "demo_valse_rubato.mid";
  activeTool: ActiveTool = "beat";

  constructor() {
    this.dom = {
      pianoRollCanvas: requiredEl("pianoRollCanvas", HTMLCanvasElement),
      toastContainer: requiredEl("toastContainer"),
      fileNameDisplay: requiredEl("fileNameDisplay"),
      zoomXSlider: requiredEl("zoomXSlider", HTMLInputElement),
      zoomYSlider: requiredEl("zoomYSlider", HTMLInputElement),
      chkSnapNotes: requiredEl("chkSnapNotes", HTMLInputElement),
      statBars: requiredEl("statBars"),
      statBeats: requiredEl("statBeats"),
      statBpm: requiredEl("statBpm"),
      iconPlay: requiredEl("iconPlay"),
      iconPause: requiredEl("iconPause"),
      labelPlayPause: requiredEl("labelPlayPause"),
      midiFileInput: requiredEl("midiFileInput", HTMLInputElement),
      dropOverlay: requiredEl("dropOverlay"),
      btnLoadDemo: requiredEl("btnLoadDemo"),
      btnPlayPause: requiredEl("btnPlayPause"),
      btnStop: requiredEl("btnStop"),
      btnExportMidi: requiredEl("btnExportMidi"),
      btnUndo: requiredEl("btnUndo"),
      btnRedo: requiredEl("btnRedo"),
      btnMetronome: requiredEl("btnMetronome"),
      btnMuteNotes: requiredEl("btnMuteNotes"),
      btnLoop: requiredEl("btnLoop"),
      btnFollowPlayhead: requiredEl("btnFollowPlayhead"),
      btnTap: requiredEl("btnTap"),
      toolSelect: requiredEl("toolSelect"),
      toolBeat: requiredEl("toolBeat"),
      toolBar: requiredEl("toolBar"),
      btnSubdivide: requiredEl("btnSubdivide"),
      btnAutoFromMidi: requiredEl("btnAutoFromMidi"),
      btnClearMarkers: requiredEl("btnClearMarkers"),
      btnFitMidi: requiredEl("btnFitMidi"),
      cursorTooltip: requiredEl("cursorTooltip"),
      workspaceContainer: requiredEl("workspaceContainer"),
      timeDisplay: requiredEl("timeDisplay"),
      barBeatDisplay: requiredEl("barBeatDisplay"),
      selectPlaybackRate: requiredEl("selectPlaybackRate", HTMLSelectElement),
      selectQuantizeGrid: requiredEl("selectQuantizeGrid", HTMLSelectElement),
      btnQuantize: requiredEl("btnQuantize"),
      notationPreviewPanel: requiredEl("notationPreviewPanel"),
      notationPreviewScore: requiredEl("notationPreviewScore", HTMLDivElement),
      notationPreviewKey: requiredEl("notationPreviewKey"),
      selectNotationDenominator: requiredEl(
        "selectNotationDenominator",
        HTMLSelectElement,
      ),
    };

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
    this.interactions = new CanvasInteractionController({
      renderer: this.renderer,
      timeline: this.timeline,
      playback: this.playback,
      notationPreview: this.notationPreview,
      tooltipEl: this.dom.cursorTooltip,
      zoomXSlider: this.dom.zoomXSlider,
      getMidiData: () => this.midiData,
      getActiveTool: () => this.activeTool,
      setActiveTool: (tool) => {
        this.setTool(tool);
      },
      snapTimeToNearestNote: (time) => this.snapTimeToNearestNote(time),
      onUndo: () => {
        this.undoEdit();
      },
      onRedo: () => {
        this.redoEdit();
      },
      onTapMarker: (type) => {
        this.tapMarker(type);
      },
      onToggleLoop: () => {
        this.toggleLoop();
      },
      onDeleteSelected: () => {
        this.timeline.deleteSelectedMarkers();
      },
      onUserScrollOrPan: () => {
        if (this.playback.followPlayhead) {
          this.setFollowPlayhead(false);
        }
      },
    });

    this.initEventListeners();
    this.interactions.bind();
    this.renderer.resize(this.dom.workspaceContainer);
    this.loadDemo();
    this.playback.startLoop(() => ({
      midiData: this.midiData,
      markers: this.timeline.markers,
      getMusicalPositionAt: (timeSec) =>
        this.timeline.getMusicalPositionAt(timeSec),
      ensurePlayheadVisible: (pos) => {
        this.renderer.ensureTimeVisible(pos);
      },
      onRenderFrame: () => {
        this.render();
      },
    }));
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
    this.playback.setLoopRange(null);
    this.updateLoopButton();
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
      this.playback.setLoopRange(null);
      this.updateLoopButton();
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
    if (!this.timeline.undoEdit()) {
      this.showToast("Aucune modification à annuler.", "info");
      return;
    }
    this.showToast("Dernière modification annulée.", "success");
  }

  redoEdit(): void {
    if (!this.timeline.redoEdit()) {
      this.showToast("Aucune modification à rétablir.", "info");
      return;
    }
    this.showToast("Modification rétablie.", "success");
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
    this.timeline.addMarker(this.player.playbackPosition, type);
    this.player.playMetronomeClick(type === "bar");
  }

  toggleLoop(): void {
    if (this.playback.loopRange) {
      this.playback.setLoopRange(null);
      this.updateLoopButton();
      return;
    }
    const edges = this.timeline.getSelectedTimeEdges();
    if (edges && edges.rightTime > edges.leftTime) {
      this.playback.setLoopRange({
        startTime: edges.leftTime,
        endTime: edges.rightTime,
      });
    } else {
      const pair = getNotationWindow(
        this.timeline.markers,
        this.player.playbackPosition,
      );
      if (!pair) {
        this.showToast(
          "Sélectionnez une plage ou ajoutez 2 débuts de mesure pour boucler.",
          "warning",
        );
        return;
      }
      this.playback.setLoopRange(pair);
    }
    this.updateLoopButton();
  }

  private updateLoopButton(): void {
    this.dom.btnLoop.className = this.playback.loopRange
      ? "px-2 py-1.5 rounded-lg bg-emerald-600/20 border border-emerald-500/50 text-emerald-300 hover:bg-emerald-600/30 transition text-xs font-medium"
      : "px-2 py-1.5 rounded-lg bg-daw-surface border border-daw-border text-slate-400 hover:text-slate-200 transition text-xs font-medium";
  }

  private setFollowPlayhead(enabled: boolean): void {
    this.playback.followPlayhead = enabled;
    this.dom.btnFollowPlayhead.className = enabled
      ? "px-2 py-1.5 rounded-lg bg-emerald-600/20 border border-emerald-500/50 text-emerald-300 hover:bg-emerald-600/30 transition text-xs font-medium"
      : "px-2 py-1.5 rounded-lg bg-daw-surface border border-daw-border text-slate-400 hover:text-slate-200 transition text-xs font-medium";
  }

  subdivideCurrentRange(): void {
    const raw = window.prompt(
      "Nombre de temps égaux dans la plage sélectionnée ou la mesure courante (2 à 16) :",
      "4",
    );
    if (raw === null) return;
    const count = Number(raw);
    if (!this.timeline.subdivideRange(count, this.player.playbackPosition)) {
      this.showToast(
        "Impossible de subdiviser : sélectionnez une plage ou placez le curseur entre deux débuts de mesure (2–16 temps).",
        "warning",
      );
      return;
    }
    this.showToast(`Plage subdivisée en ${count.toString()} temps égaux.`, "success");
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
        this.notationPreview.getDenominator(),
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

  private setTool(tool: ActiveTool): void {
    this.activeTool = tool;
    for (const button of this.toolButtons.values()) {
      button.className = TOOL_BUTTON_IDLE_CLASS;
    }
    const activeBtn = this.toolButtons.get(tool);
    if (!activeBtn) {
      throw new Error(`Tool button "${tool}" was not found.`);
    }
    activeBtn.className = TOOL_BUTTON_ACTIVE_CLASS[tool];
    this.renderer.canvas.style.cursor =
      tool === "select" ? "default" : "crosshair";
  }

  private initEventListeners(): void {
    const {
      midiFileInput,
      dropOverlay,
      btnLoadDemo,
      btnPlayPause,
      btnStop,
      btnExportMidi,
      btnUndo,
      btnRedo,
      selectPlaybackRate,
      selectNotationDenominator,
      btnQuantize,
      btnMetronome,
      btnMuteNotes,
      btnLoop,
      btnFollowPlayhead,
      btnTap,
      toolSelect,
      toolBeat,
      toolBar,
      btnSubdivide,
      btnAutoFromMidi,
      btnClearMarkers,
      btnFitMidi,
      zoomXSlider,
      zoomYSlider,
    } = this.dom;

    window.addEventListener("resize", () => {
      this.renderer.resize(this.dom.workspaceContainer);
    });

    window.addEventListener("beforeunload", (event) => {
      if (this.timeline.history.canUndo) {
        event.preventDefault();
      }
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
      if (file) void this.handleFileUpload(file);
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
    btnRedo.addEventListener("click", () => {
      this.redoEdit();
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
    btnMuteNotes.addEventListener("click", () => {
      this.player.notesMuted = !this.player.notesMuted;
      btnMuteNotes.className = this.player.notesMuted
        ? "px-2 py-1.5 rounded-lg bg-rose-950/60 border border-rose-600/50 text-rose-300 transition text-xs font-medium"
        : "px-2 py-1.5 rounded-lg bg-daw-surface border border-daw-border text-slate-300 hover:text-white transition text-xs font-medium";
    });
    btnLoop.addEventListener("click", () => {
      this.toggleLoop();
    });
    btnFollowPlayhead.addEventListener("click", () => {
      this.setFollowPlayhead(!this.playback.followPlayhead);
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

    btnSubdivide.addEventListener("click", () => {
      this.subdivideCurrentRange();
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
      mousePos: this.interactions.mousePos,
      isPlaying: this.player.isPlaying,
      playbackPosition: this.player.playbackPosition,
      loopRange: this.playback.loopRange,
      snapTimeToNearestNote: (rawTime) => this.snapTimeToNearestNote(rawTime),
    });
    this.notationPreview.render(
      this.midiData,
      this.timeline.markers,
      this.renderer.xToTime(this.interactions.mousePos.x),
    );
  }
}

if (typeof window !== "undefined") {
  window.addEventListener("DOMContentLoaded", () => {
    window.app = new BeatMapperApp();
  });
}
