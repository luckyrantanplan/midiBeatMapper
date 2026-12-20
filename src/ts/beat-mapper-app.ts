import { createDemoRubatoMidi } from "./demo-rubato-midi.ts";
import { EditHistory } from "./edit-history.ts";
import { MidiBinaryEngine } from "./midi-binary-engine.ts";
import {
  getNotationWindow,
  inferKeySignature,
  quantizeNoteOnsets,
  staffForPianoPitch,
  spellPitch,
} from "./music-theory.ts";
import {
  getPlaybackTimeStep,
  getScaledNoteDuration,
  WebAudioMidiPlayer,
} from "./web-audio-midi-player.ts";
import type {
  ActiveTool,
  BeatMarker,
  MarkerDragState,
  MarkerSelectionDrag,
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
  notationPreviewCanvas: HTMLCanvasElement;
}

interface EditSnapshot {
  markers: BeatMarker[];
  noteTimings: { startTime: number; endTime: number; duration: number }[];
  midiDuration: number | null;
}

function getById<K extends keyof ElementIdMap>(id: K): ElementIdMap[K] {
  const element = document.getElementById(id);
  if (!element) throw new Error(`Required page element "${id}" was not found.`);
  return element as ElementIdMap[K];
}

export function selectMarkerIdsInTimeRange(
  markers: BeatMarker[],
  startTime: number,
  endTime: number,
): Set<BeatMarker["id"]> {
  const minTime = Math.min(startTime, endTime);
  const maxTime = Math.max(startTime, endTime);
  return new Set(
    markers
      .filter((marker) => marker.time >= minTime && marker.time <= maxTime)
      .map((marker) => marker.id),
  );
}

export function translateSelectedMarkersAndSuffix(
  markers: BeatMarker[],
  selectedIds: Set<BeatMarker["id"]>,
  originalTimes: number[],
  rightTime: number,
  delta: number,
): void {
  for (let i = 0; i < markers.length; i++) {
    if (selectedIds.has(markers[i].id) || originalTimes[i] > rightTime) {
      markers[i].time = Number((originalTimes[i] + delta).toFixed(4));
    }
  }
}

export function stretchSelectedMarkers(
  markers: BeatMarker[],
  selectedIds: Set<BeatMarker["id"]>,
  leftTime: number,
  rightTime: number,
  movedLeftTime: number,
  movedRightTime: number,
): void {
  if (rightTime === leftTime) return;
  const scale = (movedRightTime - movedLeftTime) / (rightTime - leftTime);
  for (const marker of markers) {
    if (!selectedIds.has(marker.id)) continue;
    marker.time = Number(
      (movedLeftTime + (marker.time - leftTime) * scale).toFixed(4),
    );
  }
}

export function stretchAroundSplit(
  markers: BeatMarker[],
  selectedIds: Set<BeatMarker["id"]>,
  leftTime: number,
  splitTime: number,
  rightTime: number,
  movedSplitTime: number,
): void {
  if (leftTime === rightTime) return;
  if (splitTime === leftTime) {
    const scale =
      rightTime - movedSplitTime === 0
        ? 0
        : (rightTime - movedSplitTime) / (rightTime - leftTime);
    for (const marker of markers) {
      if (!selectedIds.has(marker.id)) continue;
      marker.time =
        marker.time <= splitTime
          ? leftTime
          : Number(
              (movedSplitTime + (marker.time - leftTime) * scale).toFixed(4),
            );
    }
    return;
  }
  if (splitTime === rightTime) {
    const scale = (movedSplitTime - leftTime) / (rightTime - leftTime);
    for (const marker of markers) {
      if (!selectedIds.has(marker.id)) continue;
      marker.time =
        marker.time === rightTime
          ? rightTime
          : Number((leftTime + (marker.time - leftTime) * scale).toFixed(4));
    }
    return;
  }
  for (const marker of markers) {
    if (!selectedIds.has(marker.id)) continue;
    if (marker.time <= splitTime) {
      const scale = (movedSplitTime - leftTime) / (splitTime - leftTime);
      marker.time = Number(
        (leftTime + (marker.time - leftTime) * scale).toFixed(4),
      );
    } else {
      const scale = (rightTime - movedSplitTime) / (rightTime - splitTime);
      marker.time = Number(
        (movedSplitTime + (marker.time - splitTime) * scale).toFixed(4),
      );
    }
  }
}

export function translateAfterRightEdge(
  markers: BeatMarker[],
  selectedIds: Set<BeatMarker["id"]>,
  rightTime: number,
  delta: number,
): void {
  for (const marker of markers) {
    if (!selectedIds.has(marker.id) && marker.time >= rightTime) {
      marker.time = Number((marker.time + delta).toFixed(4));
    }
  }
}

export class BeatMapperApp {
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
  player: WebAudioMidiPlayer;
  midiData: MidiData | null;
  fileName: string;
  markers: BeatMarker[];
  selectedMarkerId: BeatMarker["id"] | null;
  selectedMarkerIds: Set<BeatMarker["id"]>;
  hoveredMarkerId: BeatMarker["id"] | null;
  draggingMarkerId: BeatMarker["id"] | null;
  markerDragState: MarkerDragState | null;
  markerSelectionDrag: MarkerSelectionDrag | null;
  activeTool: ActiveTool;
  pianoWidth: number;
  rulerHeight: number;
  pixelsPerSecond: number;
  noteHeight: number;
  scrollX: number;
  scrollY: number;
  minPitch: number;
  maxPitch: number;
  topPitch: number;
  isPanning: boolean;
  panStartX: number;
  panStartY: number;
  panInitialScrollX: number;
  panInitialTopPitch: number;
  mousePos: { x: number; y: number };
  history: EditHistory<EditSnapshot>;
  markerDragBefore: EditSnapshot | null;

  constructor() {
    this.canvas = getById("pianoRollCanvas");
    const context = this.canvas.getContext("2d");
    if (!context) throw new Error("The browser does not support 2D canvas.");
    this.ctx = context;
    this.player = new WebAudioMidiPlayer();
    this.history = new EditHistory<EditSnapshot>(100);
    this.markerDragBefore = null;

    // Données MIDI chargées
    this.midiData = null;
    this.fileName = "demo_valse_rubato.mid";

    // Marqueurs de grille définis par l'utilisateur : [{ id, time, type: 'bar' | 'beat' }]
    this.markers = [];
    this.selectedMarkerId = null;
    this.selectedMarkerIds = new Set();
    this.hoveredMarkerId = null;
    this.draggingMarkerId = null;
    this.markerDragState = null;
    this.markerSelectionDrag = null;

    // Outil actif : 'select' | 'beat' | 'bar'
    this.activeTool = "beat";

    // Paramètres d'affichage et de caméra du Piano Roll
    this.pianoWidth = 58;
    this.rulerHeight = 42;
    this.pixelsPerSecond = 115; // Zoom horizontal
    this.noteHeight = 12; // Zoom vertical
    this.scrollX = 0; // En secondes
    this.scrollY = 42; // Note MIDI la plus haute affichée (vers le bas = notes graves)
    this.minPitch = 0;
    this.maxPitch = 127;
    this.topPitch = 88; // E6 en haut de la vue initiale

    // Interaction souris
    this.isPanning = false;
    this.panStartX = 0;
    this.panStartY = 0;
    this.panInitialScrollX = 0;
    this.panInitialTopPitch = 88;
    this.mousePos = { x: -1, y: -1 };

    this.initEventListeners();
    this.resizeCanvas();
    this.loadDemo();
    this.startRenderLoop();
  }

  showToast(
    message: string,
    type: "info" | "success" | "warning" | "error" = "info",
  ): void {
    const container = getById("toastContainer");
    const toast = document.createElement("div");
    const colors: Record<typeof type, string> = {
      info: "bg-slate-800 border-blue-500 text-slate-100",
      success: "bg-emerald-950/90 border-emerald-500 text-emerald-200",
      warning: "bg-amber-950/90 border-amber-500 text-amber-200",
      error: "bg-rose-950/90 border-rose-500 text-rose-200",
    };
    toast.className = `px-3.5 py-2 rounded-lg border text-xs font-medium shadow-xl transition-all duration-300 ${colors[type]}`;
    toast.textContent = message;
    container.appendChild(toast);
    setTimeout(() => {
      toast.style.opacity = "0";
      toast.style.transform = "translateY(8px)";
      setTimeout(() => {
        toast.remove();
      }, 300);
    }, 3200);
  }

  /**
   * Charge le morceau de démonstration et place une grille initiale
   */
  loadDemo(): void {
    this.stopPlayback();
    this.midiData = createDemoRubatoMidi();
    this.fileName = "valse_rubato_demo.mid";
    getById("fileNameDisplay").textContent = this.fileName;
    this.generateMarkersFromOriginalMidi();
    this.centerViewOnNotes();
    this.updateStats();
    this.history.clear();
    this.markerDragBefore = null;
    this.showToast(
      "Morceau de démonstration chargé. Déplacez ou ajoutez des repères sur les notes !",
      "info",
    );
  }

  /**
   * Charge un fichier MIDI importé par l'utilisateur
   */
  async handleFileUpload(file: File | undefined): Promise<void> {
    if (!file) return;
    try {
      this.stopPlayback();
      const buffer = await file.arrayBuffer();
      const parsed = MidiBinaryEngine.parse(buffer);
      this.midiData = parsed;
      this.fileName = file.name;
      getById("fileNameDisplay").textContent = file.name;

      this.generateMarkersFromOriginalMidi();
      this.history.clear();
      this.markerDragBefore = null;
      this.centerViewOnNotes();
      this.updateStats();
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

  /**
   * Génère les marqueurs de temps et mesures à partir de la tempo map d'origine
   */
  generateMarkersFromOriginalMidi(): void {
    if (!this.midiData) return;
    this.markers = [];
    this.clearMarkerSelection();
    this.draggingMarkerId = null;
    this.markerDragState = null;
    this.markerSelectionDrag = null;
    const tempos = this.midiData.originalTempos;
    const timeSigs = this.midiData.originalTimeSigs;
    const maxDuration = this.midiData.duration;

    let t = 0;
    let beatCounter = 0;
    let currentNumerator = timeSigs[0]?.numerator || 4;
    let currentUspb = tempos[0]?.uspb || 500000;
    let nextId = 1;

    while (t <= maxDuration) {
      // Vérifier changement de tempo
      for (let i = tempos.length - 1; i >= 0; i--) {
        if (tempos[i].time <= t + 0.001) {
          currentUspb = tempos[i].uspb;
          break;
        }
      }
      // Vérifier changement de signature rythmique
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

    this.sortMarkers();
    this.updateStats();
  }

  centerViewOnNotes(): void {
    if (!this.midiData || this.midiData.notes.length === 0) return;
    let minP = 127,
      maxP = 0;
    this.midiData.notes.forEach((n) => {
      if (n.pitch < minP) minP = n.pitch;
      if (n.pitch > maxP) maxP = n.pitch;
    });
    const midPitch = Math.round((minP + maxP) / 2);
    const visibleRows = Math.floor(
      (this.canvas.height / (window.devicePixelRatio || 1) - this.rulerHeight) /
        this.noteHeight,
    );
    this.topPitch = Math.min(
      this.maxPitch,
      Math.max(this.minPitch + 12, midPitch + Math.floor(visibleRows / 2)),
    );
    this.scrollX = 0;
  }

  fitMidiToView(): void {
    const notes = this.midiData?.notes;
    if (!notes || notes.length === 0) {
      this.showToast("Aucune note MIDI à afficher.", "warning");
      return;
    }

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

    const dpr = window.devicePixelRatio || 1;
    const width = this.canvas.width / dpr;
    const height = this.canvas.height / dpr;
    const availableWidth = Math.max(1, width - this.pianoWidth);
    const availableHeight = Math.max(1, height - this.rulerHeight);
    const timeSpan = Math.max(0.1, latestEnd - earliestStart);
    const pitchRows = highestPitch - lowestPitch + 1;
    const targetPixelsPerSecond = (availableWidth * 0.9) / timeSpan;
    const targetNoteHeight = (availableHeight * 0.9) / pitchRows;
    const zoomXSlider = getById("zoomXSlider");
    const zoomYSlider = getById("zoomYSlider");

    this.pixelsPerSecond = Math.min(400, targetPixelsPerSecond);
    this.noteHeight = Math.min(30, targetNoteHeight);
    zoomXSlider.min = Math.min(30, this.pixelsPerSecond * 0.5).toString();
    zoomYSlider.min = Math.min(6, this.noteHeight * 0.5).toString();
    zoomXSlider.value = this.pixelsPerSecond.toString();
    zoomYSlider.value = this.noteHeight.toString();

    const fittedTimeWidth = timeSpan * this.pixelsPerSecond;
    this.scrollX =
      earliestStart -
      (availableWidth - fittedTimeWidth) / (2 * this.pixelsPerSecond);

    const fittedPitchHeight = pitchRows * this.noteHeight;
    const topPadding = (availableHeight - fittedPitchHeight) / 2;
    this.topPitch = Math.min(
      this.maxPitch,
      Math.max(
        this.minPitch,
        highestPitch + Math.floor(topPadding / this.noteHeight),
      ),
    );
  }

  sortMarkers(): void {
    this.markers.sort((a, b) => a.time - b.time);
  }

  clearMarkerSelection(): void {
    this.selectedMarkerId = null;
    this.selectedMarkerIds.clear();
  }

  beginMarkerDrag(
    markerId: BeatMarker["id"] | null,
    mode: MarkerDragState["mode"],
    startX = 0,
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

    const selectedMarkers = this.markers
      .filter((marker) => this.selectedMarkerIds.has(marker.id))
      .map((marker) => marker.time);
    const leftTime =
      selectedMarkers.length > 0
        ? Math.min(...selectedMarkers)
        : this.markers[anchorIndex].time;
    const rightTime =
      selectedMarkers.length > 0 ? Math.max(...selectedMarkers) : leftTime;
    const splitTime = mode === "inside" ? this.xToTime(startX) : leftTime;

    this.draggingMarkerId = markerId;
    this.markerDragBefore = this.captureEditSnapshot();
    this.markerDragState = {
      mode,
      anchorTime: this.markers[anchorIndex].time,
      originalTimes: this.markers.map((marker) => marker.time),
      startX,
      leftTime,
      rightTime,
      splitTime,
    };
  }

  markerDragTargetTime(x: number): number {
    const dragState = this.markerDragState;
    if (!dragState) return this.xToTime(x);
    if (dragState.mode === "left-edge") {
      return this.xToTime(x);
    }
    if (dragState.mode === "right-edge") {
      return this.xToTime(x);
    }
    if (dragState.mode === "inside") {
      return this.xToTime(x);
    }
    return Math.max(
      0,
      dragState.anchorTime + (x - dragState.startX) / this.pixelsPerSecond,
    );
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

  getSelectionModeAtX(x: number): MarkerDragState["mode"] | null {
    if (this.activeTool !== "select") return null;
    const edges = this.getSelectedTimeEdges();
    if (!edges) return null;

    const leftX = this.timeToX(edges.leftTime);
    const rightX = this.timeToX(edges.rightTime);
    const hitTolerance = 8;
    if (Math.abs(x - leftX) <= hitTolerance) return "left-edge";
    if (Math.abs(x - rightX) <= hitTolerance) return "right-edge";
    if (x > leftX && x < rightX) return "inside";
    return null;
  }

  moveMarkerTo(rawTime: number): number | null {
    const marker = this.markers.find(
      (item) => item.id === this.draggingMarkerId,
    );
    const dragState = this.markerDragState;
    if (!marker || !dragState) return null;

    const snappedTime = Number(this.snapTimeToNearestNote(rawTime).toFixed(4));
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
    this.updateStats();
    return marker.time;
  }

  /**
   * Ajoute ou met à jour un marqueur à un instant donné
   */
  addMarker(
    timeSec: number,
    type: MarkerType = "beat",
    recordHistory = true,
  ): void {
    const clampedTime = Math.max(0, Number(timeSec.toFixed(4)));
    // Éviter les doublons trop proches (< 35ms) : si proche, on convertit le type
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
      const newMarker = {
        id: Date.now() + Math.random(),
        time: clampedTime,
        type,
      };
      this.markers.push(newMarker);
      selectedMarkerId = newMarker.id;
    }
    this.selectedMarkerId = selectedMarkerId;
    this.selectedMarkerIds = new Set([selectedMarkerId]);
    this.sortMarkers();
    this.updateStats();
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
    this.updateStats();
  }

  captureEditSnapshot(): EditSnapshot {
    return {
      markers: this.markers.map((marker) => ({ ...marker })),
      noteTimings:
        this.midiData?.notes.map((note) => ({
          startTime: note.startTime,
          endTime: note.endTime,
          duration: note.duration,
        })) ?? [],
      midiDuration: this.midiData?.duration ?? null,
    };
  }

  editSnapshotsEqual(first: EditSnapshot, second: EditSnapshot): boolean {
    return (
      JSON.stringify(first.markers) === JSON.stringify(second.markers) &&
      JSON.stringify(first.noteTimings) === JSON.stringify(second.noteTimings) &&
      first.midiDuration === second.midiDuration
    );
  }

  recordUndoSnapshot(snapshot = this.captureEditSnapshot()): void {
    this.history.push(snapshot);
  }

  commitSnapshotIfChanged(snapshot: EditSnapshot): void {
    if (!this.editSnapshotsEqual(snapshot, this.captureEditSnapshot())) {
      this.recordUndoSnapshot(snapshot);
    }
  }

  commitMarkerDragHistory(): void {
    if (
      this.markerDragBefore &&
      !this.editSnapshotsEqual(this.markerDragBefore, this.captureEditSnapshot())
    ) {
      this.recordUndoSnapshot(this.markerDragBefore);
    }
    this.markerDragBefore = null;
  }

  undoEdit(): void {
    this.commitMarkerDragHistory();
    this.draggingMarkerId = null;
    this.markerDragState = null;
    const snapshot = this.history.undo();
    if (!snapshot) {
      this.showToast("Aucune modification à annuler.", "info");
      return;
    }
    this.markers = snapshot.markers.map((marker) => ({ ...marker }));
    if (this.midiData) {
      snapshot.noteTimings.forEach((timing, index) => {
        const note = this.midiData?.notes[index];
        if (!note) return;
        note.startTime = timing.startTime;
        note.endTime = timing.endTime;
        note.duration = timing.duration;
      });
      if (snapshot.midiDuration !== null) {
        this.midiData.duration = snapshot.midiDuration;
      }
    }
    this.clearMarkerSelection();
    this.hoveredMarkerId = null;
    this.markerSelectionDrag = null;
    this.player.resetSchedule();
    this.updateStats();
    this.showToast("Dernière modification annulée.", "success");
  }

  quantizeNotes(): void {
    if (!this.midiData) {
      this.showToast("Aucun fichier MIDI à quantifier.", "warning");
      return;
    }
    const subdivisionsPerBeat = Number(getById("selectQuantizeGrid").value);
    const quantizedNotes = quantizeNoteOnsets(
      this.midiData.notes,
      this.markers,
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
    this.recordUndoSnapshot();
    this.midiData.notes = quantizedNotes;
    this.midiData.duration = Math.max(
      this.midiData.duration,
      ...quantizedNotes.map((note) => note.endTime + 1),
    );
    this.player.resetSchedule();
    this.showToast("Attaques des notes quantifiées.", "success");
  }

  /**
   * Aimante un temps (secondes) sur le début de la note MIDI la plus proche
   * si l'option "Aimant sur notes" est cochée.
   */
  snapTimeToNearestNote(rawTimeSec: number): number {
    const snapEnabled = getById("chkSnapNotes").checked;
    if (!snapEnabled || !this.midiData) return rawTimeSec;

    // Tolérance magnétique de 14 pixels convertie en secondes
    const toleranceSec = 14 / this.pixelsPerSecond;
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

  /**
   * Met à jour les compteurs de mesures, temps et tempo moyen
   */
  updateStats(): void {
    const barsCount = this.markers.filter((m) => m.type === "bar").length;
    const beatsCount = this.markers.length;
    getById("statBars").textContent = barsCount.toString();
    getById("statBeats").textContent = beatsCount.toString();

    if (this.markers.length >= 2) {
      const firstT = this.markers[0].time;
      const lastT = this.markers[this.markers.length - 1].time;
      const totalSpan = lastT - firstT;
      if (totalSpan > 0.1) {
        const avgBpm = ((this.markers.length - 1) / totalSpan) * 60;
        getById("statBpm").textContent = `${avgBpm.toFixed(1)} BPM`;
      }
    } else {
      getById("statBpm").textContent = "-- BPM";
    }
  }

  /**
   * Calcule la position musicale courante (Mesure.Temps) à un instant T
   */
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

  // --- CONTRÔLES DE LECTURE ---
  togglePlayPause(): void {
    if (!this.midiData) return;
    if (this.player.isPlaying) {
      this.player.isPlaying = false;
      getById("iconPlay").classList.remove("hidden");
      getById("iconPause").classList.add("hidden");
      getById("labelPlayPause").textContent = "Lecture";
    } else {
      this.player.ensureContext();
      if (this.player.playbackPosition >= this.midiData.duration) {
        this.player.playbackPosition = 0;
      }
      this.player.resetSchedule();
      this.player.lastFrameTime = performance.now();
      this.player.isPlaying = true;
      getById("iconPlay").classList.add("hidden");
      getById("iconPause").classList.remove("hidden");
      getById("labelPlayPause").textContent = "Pause";
    }
  }

  stopPlayback(): void {
    this.player.isPlaying = false;
    this.player.playbackPosition = 0;
    this.player.resetSchedule();
    getById("iconPlay").classList.remove("hidden");
    getById("iconPause").classList.add("hidden");
    getById("labelPlayPause").textContent = "Lecture";
  }

  /**
   * Enregistre un temps ou un début de mesure en direct (Tap Tempo)
   */
  tapMarker(type: MarkerType = "beat"): void {
    if (!this.midiData) return;
    const tapTime = this.player.isPlaying ? this.player.playbackPosition : 0;
    this.addMarker(tapTime, type);
    this.player.playMetronomeClick(type === "bar");
  }

  /**
   * Exporte le fichier MIDI remappé et déclenche son téléchargement
   */
  exportMidiFile(): void {
    if (!this.midiData) {
      this.showToast("Aucun fichier MIDI à exporter.", "warning");
      return;
    }
    if (this.markers.length < 2) {
      this.showToast(
        "Placez au moins 2 marqueurs de temps pour calculer la grille.",
        "warning",
      );
      return;
    }
    try {
      const blob = MidiBinaryEngine.exportRemappedMidi(
        this.midiData,
        this.markers,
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

  // --- CONVERSIONS COORDONNÉES ÉCRAN <-> TEMPS / PITCH ---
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

  findMarkerAtX(x: number): BeatMarker | null {
    if (x < this.pianoWidth) return null;
    const hitRadius = 8; // pixels
    let closest: BeatMarker | null = null;
    let minDist = hitRadius;
    for (const m of this.markers) {
      const mx = this.timeToX(m.time);
      const dist = Math.abs(mx - x);
      if (dist <= minDist) {
        minDist = dist;
        closest = m;
      }
    }
    return closest;
  }

  // --- GESTION DES ÉVÉNEMENTS UI & CANVAS ---
  initEventListeners(): void {
    window.addEventListener("resize", () => {
      this.resizeCanvas();
    });

    // Import fichier
    getById("midiFileInput").addEventListener("change", (event) => {
      const file = (event.currentTarget as HTMLInputElement).files?.[0];
      if (file) void this.handleFileUpload(file);
    });

    // Drag & Drop sur toute la fenêtre
    const dropOverlay = getById("dropOverlay");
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

    // Boutons barre supérieure
    getById("btnLoadDemo").addEventListener("click", () => {
      this.loadDemo();
    });
    getById("btnPlayPause").addEventListener("click", () => {
      this.togglePlayPause();
    });
    getById("btnStop").addEventListener("click", () => {
      this.stopPlayback();
    });
    getById("btnExportMidi").addEventListener("click", () => {
      this.exportMidiFile();
    });
    getById("btnUndo").addEventListener("click", () => {
      this.undoEdit();
    });
    getById("selectPlaybackRate").addEventListener("change", (event) => {
      this.player.playbackRate = Number(
        (event.currentTarget as HTMLSelectElement).value,
      );
    });
    getById("btnQuantize").addEventListener("click", () => {
      this.quantizeNotes();
    });

    // Métronome toggle
    const btnMetro = getById("btnMetronome");
    btnMetro.addEventListener("click", () => {
      this.player.metronomeEnabled = !this.player.metronomeEnabled;
      if (this.player.metronomeEnabled) {
        btnMetro.className =
          "px-2.5 py-1.5 rounded-lg bg-blue-600/20 border border-blue-500/50 text-blue-300 hover:bg-blue-600/30 transition flex items-center gap-1.5 text-xs font-medium";
      } else {
        btnMetro.className =
          "px-2.5 py-1.5 rounded-lg bg-daw-surface border border-daw-border text-slate-400 hover:text-slate-200 transition flex items-center gap-1.5 text-xs font-medium";
      }
    });

    // Tap Tempo
    getById("btnTap").addEventListener("click", () => {
      this.tapMarker("beat");
    });

    // Outils d'édition
    const setTool = (tool: ActiveTool): void => {
      this.activeTool = tool;
      document.querySelectorAll<HTMLElement>(".tool-btn").forEach((btn) => {
        btn.className =
          "tool-btn px-2.5 py-1 rounded-md text-xs font-medium flex items-center gap-1.5 border border-transparent text-slate-300 hover:bg-daw-panel transition";
      });
      const activeBtn = document.querySelector<HTMLElement>(
        `[data-tool="${tool}"]`,
      );
      if (!activeBtn) {
        throw new Error(`Tool button "${tool}" was not found.`);
      }
      if (tool === "select") {
        activeBtn.className =
          "tool-btn px-2.5 py-1 rounded-md text-xs font-medium flex items-center gap-1.5 border border-slate-500 bg-slate-700/60 text-white transition";
        this.canvas.style.cursor = "default";
      } else if (tool === "beat") {
        activeBtn.className =
          "tool-btn px-2.5 py-1 rounded-md text-xs font-medium flex items-center gap-1.5 border border-blue-500 bg-blue-600/20 text-blue-300 tool-btn-active transition";
        this.canvas.style.cursor = "crosshair";
      } else {
        activeBtn.className =
          "tool-btn px-2.5 py-1 rounded-md text-xs font-medium flex items-center gap-1.5 border border-amber-500 bg-amber-500/20 text-amber-300 tool-bar-active transition";
        this.canvas.style.cursor = "crosshair";
      }
    };

    getById("toolSelect").addEventListener("click", () => {
      setTool("select");
    });
    getById("toolBeat").addEventListener("click", () => {
      setTool("beat");
    });
    getById("toolBar").addEventListener("click", () => {
      setTool("bar");
    });

    // Actions grille
    getById("btnAutoFromMidi").addEventListener("click", () => {
      const before = this.captureEditSnapshot();
      this.generateMarkersFromOriginalMidi();
      this.commitSnapshotIfChanged(before);
      this.showToast(
        "Grille réinitialisée depuis le fichier MIDI d'origine.",
        "info",
      );
    });

    getById("btnClearMarkers").addEventListener("click", () => {
      const before = this.captureEditSnapshot();
      this.markers = [];
      this.clearMarkerSelection();
      this.draggingMarkerId = null;
      this.markerDragState = null;
      this.markerSelectionDrag = null;
      this.markerDragBefore = null;
      this.commitSnapshotIfChanged(before);
      this.updateStats();
      this.showToast("Tous les marqueurs ont été supprimés.", "warning");
    });

    getById("btnFitMidi").addEventListener("click", () => {
      this.fitMidiToView();
    });

    // Sliders Zoom
    getById("zoomXSlider").addEventListener("input", (event) => {
      this.pixelsPerSecond = Number(
        (event.currentTarget as HTMLInputElement).value,
      );
    });
    getById("zoomYSlider").addEventListener("input", (event) => {
      this.noteHeight = Number((event.currentTarget as HTMLInputElement).value);
    });

    // Raccourcis clavier globaux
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
        this.togglePlayPause();
      } else if (e.key === "t" || e.key === "T") {
        e.preventDefault();
        this.tapMarker("beat");
      } else if (e.key === "m" || e.key === "M") {
        e.preventDefault();
        this.tapMarker("bar");
      } else if (e.key === "Delete" || e.key === "Backspace") {
        if (this.selectedMarkerId !== null) {
          this.deleteMarker(this.selectedMarkerId);
        }
      } else if (e.key === "1") {
        setTool("select");
      } else if (e.key === "2") {
        setTool("beat");
      } else if (e.key === "3") {
        setTool("bar");
      }
    });

    // --- INTERACTIONS SOURIS SUR LE CANVAS ---
    this.canvas.addEventListener("contextmenu", (e) => {
      e.preventDefault();
    });

    this.canvas.addEventListener("mousedown", (e) => {
      const rect = this.canvas.getBoundingClientRect();
      const x = e.clientX - rect.left;
      const y = e.clientY - rect.top;

      // Clic sur le clavier à gauche : pré-écoute de la note
      if (x < this.pianoWidth && y > this.rulerHeight) {
        const pitch = this.yToPitch(y);
        if (pitch >= this.minPitch && pitch <= this.maxPitch) {
          this.player.playNote(pitch, 100, 0.35);
        }
        return;
      }

      // Clic droit : supprimer un marqueur existant
      if (e.button === 2) {
        const hit = this.findMarkerAtX(x);
        if (hit) {
          this.deleteMarker(hit.id);
        }
        return;
      }

      // Clic molette : déplacement de la caméra (Pan)
      if (e.button === 1) {
        this.isPanning = true;
        this.panStartX = x;
        this.panStartY = y;
        this.panInitialScrollX = this.scrollX;
        this.panInitialTopPitch = this.topPitch;
        this.canvas.style.cursor = "grabbing";
        return;
      }

      // Clic gauche dans la zone de grille / timeline
      if (e.button === 0 && x >= this.pianoWidth) {
        // Vérifier si on clique sur un marqueur existant pour le déplacer
        const hit = this.findMarkerAtX(x);
        if (this.activeTool === "select") {
          const mode = this.getSelectionModeAtX(x);
          if (mode && hit) {
            this.beginMarkerDrag(hit.id, mode, x);
            this.canvas.style.cursor =
              mode === "left-edge"
                ? "w-resize"
                : mode === "right-edge"
                  ? "e-resize"
                  : "col-resize";
            return;
          }
          if (mode) {
            this.beginMarkerDrag(
              this.markers.find((marker) =>
                this.selectedMarkerIds.has(marker.id),
              )?.id ?? null,
              mode,
              x,
            );
            this.canvas.style.cursor =
              mode === "left-edge"
                ? "w-resize"
                : mode === "right-edge"
                  ? "e-resize"
                  : "col-resize";
            return;
          }
          if (hit) {
            this.selectedMarkerIds = new Set([hit.id]);
            this.selectedMarkerId = hit.id;
            this.beginMarkerDrag(hit.id, "left-edge", x);
            this.canvas.style.cursor = "w-resize";
            return;
          }
        } else if (hit) {
          this.selectedMarkerIds = new Set([hit.id]);
          this.beginMarkerDrag(hit.id, "individual", x);
          this.canvas.style.cursor = "ew-resize";
          return;
        }

        // Clic dans la règle supérieure : déplacer la tête de lecture
        if (y <= this.rulerHeight && this.activeTool === "select") {
          this.player.playbackPosition = this.xToTime(x);
          this.player.resetSchedule();
          return;
        }

        // Si outil 'beat' ou 'bar', créer un marqueur
        if (this.activeTool === "beat" || this.activeTool === "bar") {
          const rawTime = this.xToTime(x);
          const snappedTime = this.snapTimeToNearestNote(rawTime);
          const before = this.captureEditSnapshot();
          this.addMarker(snappedTime, this.activeTool, false);
          // Permettre un ajustement immédiat en glissant sans relâcher
          this.beginMarkerDrag(this.selectedMarkerId, "individual", x);
          this.markerDragBefore = before;
        } else {
          this.clearMarkerSelection();
          this.markerSelectionDrag = {
            startX: x,
            startY: y,
            currentX: x,
            currentY: y,
          };
          this.canvas.style.cursor = "crosshair";
        }
      }
    });

    window.addEventListener("mousemove", (e) => {
      const rect = this.canvas.getBoundingClientRect();
      const x = e.clientX - rect.left;
      const y = e.clientY - rect.top;
      this.mousePos = { x, y };
      const previewPanel = getById("notationPreviewPanel");
      if (
        x >= this.pianoWidth &&
        x <= rect.width &&
        y >= 0 &&
        y <= rect.height
      ) {
        previewPanel.classList.remove("hidden");
      } else {
        previewPanel.classList.add("hidden");
      }

      const tooltip = getById("cursorTooltip");

      if (this.isPanning) {
        const dx = x - this.panStartX;
        const dy = y - this.panStartY;
        this.scrollX = Math.max(
          0,
          this.panInitialScrollX - dx / this.pixelsPerSecond,
        );
        const pitchDelta = Math.round(dy / this.noteHeight);
        this.topPitch = Math.max(
          this.minPitch,
          Math.min(this.maxPitch, this.panInitialTopPitch + pitchDelta),
        );
        return;
      }

      if (this.markerSelectionDrag) {
        this.markerSelectionDrag.currentX = Math.max(
          this.pianoWidth,
          Math.min(rect.width, x),
        );
        this.markerSelectionDrag.currentY = Math.max(
          this.rulerHeight,
          Math.min(rect.height, y),
        );
        tooltip.classList.add("hidden");
        return;
      }

      if (this.draggingMarkerId !== null) {
        const movedTime = this.moveMarkerTo(this.markerDragTargetTime(x));
        if (movedTime !== null) {
          tooltip.classList.remove("hidden");
          tooltip.style.left = `${Math.min(rect.width - 90, Math.max(65, x + 12)).toString()}px`;
          tooltip.style.top = `${Math.max(50, y - 24).toString()}px`;
          tooltip.textContent = `${movedTime.toFixed(3)}s`;
        }
        return;
      }

      // Survol normal
      if (
        x >= this.pianoWidth &&
        x <= rect.width &&
        y >= 0 &&
        y <= rect.height
      ) {
        const hit = this.findMarkerAtX(x);
        this.hoveredMarkerId = hit ? hit.id : null;
        const selectionMode = this.getSelectionModeAtX(x);
        if (selectionMode === "left-edge") {
          this.canvas.style.cursor = "w-resize";
        } else if (selectionMode === "right-edge") {
          this.canvas.style.cursor = "e-resize";
        } else if (selectionMode === "inside") {
          this.canvas.style.cursor = "col-resize";
        } else if (hit) {
          this.canvas.style.cursor = "ew-resize";
        } else {
          this.canvas.style.cursor =
            this.activeTool === "select" ? "default" : "crosshair";
        }

        const hoverTime = this.snapTimeToNearestNote(this.xToTime(x));
        tooltip.classList.remove("hidden");
        tooltip.style.left = `${Math.min(rect.width - 90, Math.max(65, x + 12)).toString()}px`;
        tooltip.style.top = `${Math.max(50, y - 24).toString()}px`;
        tooltip.textContent = `${hoverTime.toFixed(3)}s`;
      } else {
        this.hoveredMarkerId = null;
        tooltip.classList.add("hidden");
      }
    });

    window.addEventListener("mouseup", () => {
      if (this.isPanning) {
        this.isPanning = false;
        this.canvas.style.cursor =
          this.activeTool === "select" ? "default" : "crosshair";
      }
      if (this.draggingMarkerId !== null) {
        this.commitMarkerDragHistory();
        this.draggingMarkerId = null;
        this.markerDragState = null;
        this.canvas.style.cursor =
          this.activeTool === "select" ? "default" : "crosshair";
      }
      if (this.markerSelectionDrag) {
        const { startX, currentX } = this.markerSelectionDrag;
        this.selectedMarkerIds = selectMarkerIdsInTimeRange(
          this.markers,
          this.xToTime(startX),
          this.xToTime(currentX),
        );
        this.selectedMarkerId =
          this.markers.find((marker) => this.selectedMarkerIds.has(marker.id))
            ?.id ?? null;
        this.markerSelectionDrag = null;
        this.canvas.style.cursor = "default";
      }
    });

    // Molette : défilement vertical, horizontal (Shift) ou Zoom (Ctrl/Cmd)
    this.canvas.addEventListener(
      "wheel",
      (e) => {
        e.preventDefault();
        if (e.ctrlKey || e.metaKey) {
          // Zoom horizontal centré sur la souris
          const rect = this.canvas.getBoundingClientRect();
          const mouseX = e.clientX - rect.left;
          const timeAtMouse = this.xToTime(mouseX);

          const zoomFactor = e.deltaY < 0 ? 1.15 : 0.87;
          const zoomXSlider = getById("zoomXSlider");
          this.pixelsPerSecond = Math.max(
            Number(zoomXSlider.min),
            Math.min(450, this.pixelsPerSecond * zoomFactor),
          );
          zoomXSlider.value = this.pixelsPerSecond.toString();

          // Maintenir le point sous la souris immobile
          this.scrollX = Math.max(
            0,
            timeAtMouse - (mouseX - this.pianoWidth) / this.pixelsPerSecond,
          );
        } else if (e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) {
          // Défilement horizontal
          const delta = e.deltaX !== 0 ? e.deltaX : e.deltaY;
          this.scrollX = Math.max(
            0,
            this.scrollX + (delta * 0.5) / this.pixelsPerSecond,
          );
        } else {
          // Défilement vertical des octaves
          const pitchStep = e.deltaY > 0 ? -2 : 2;
          this.topPitch = Math.max(
            this.minPitch,
            Math.min(this.maxPitch, this.topPitch + pitchStep),
          );
        }
      },
      { passive: false },
    );
  }

  resizeCanvas(): void {
    const container = getById("workspaceContainer");
    const dpr = window.devicePixelRatio || 1;
    const rect = container.getBoundingClientRect();
    this.canvas.width = rect.width * dpr;
    this.canvas.height = rect.height * dpr;
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  // --- BOUCLE DE RENDU ET SYNCHRONISATION AUDIO ---
  startRenderLoop(): void {
    const loop = (now: number): void => {
      this.updatePlayback(now);
      this.render();
      requestAnimationFrame(loop);
    };
    requestAnimationFrame(loop);
  }

  updatePlayback(now: number): void {
    if (!this.midiData) return;

    if (this.player.isPlaying) {
      const dt = (now - this.player.lastFrameTime) / 1000;
      this.player.lastFrameTime = now;
      const prevPos = this.player.playbackPosition;
      this.player.playbackPosition += getPlaybackTimeStep(
        dt,
        this.player.playbackRate,
      );
      const currPos = this.player.playbackPosition;

      // Déclenchement des notes MIDI dans la fenêtre [prevPos, currPos]
      for (let i = 0; i < this.midiData.notes.length; i++) {
        const note = this.midiData.notes[i];
        if (
          note.startTime >= prevPos &&
          note.startTime < currPos &&
          !this.player.scheduledNotes.has(i)
        ) {
          this.player.scheduledNotes.add(i);
          this.player.playNote(
            note.pitch,
            note.velocity,
            getScaledNoteDuration(note.duration, this.player.playbackRate),
            0,
            3 / this.player.playbackRate,
          );
        }
      }

      // Déclenchement du métronome sur les marqueurs définis par l'utilisateur
      for (let i = 0; i < this.markers.length; i++) {
        const m = this.markers[i];
        if (
          m.time >= prevPos &&
          m.time < currPos &&
          this.player.lastTriggeredMarkerIdx !== i
        ) {
          this.player.lastTriggeredMarkerIdx = i;
          this.player.playMetronomeClick(m.type === "bar");
        }
      }

      // Auto-scroll fluide pendant la lecture
      const canvasW = this.canvas.width / (window.devicePixelRatio || 1);
      const playheadX = this.timeToX(currPos);
      if (playheadX > canvasW - 80) {
        this.scrollX = currPos - 1.5;
      }

      // Fin du morceau
      if (currPos >= this.midiData.duration) {
        this.stopPlayback();
      }
    }

    // Mise à jour des afficheurs numériques
    const pos = this.player.playbackPosition;
    const mins = Math.floor(pos / 60)
      .toString()
      .padStart(2, "0");
    const secs = Math.floor(pos % 60)
      .toString()
      .padStart(2, "0");
    const hundredths = Math.floor((pos % 1) * 100)
      .toString()
      .padStart(2, "0");
    getById("timeDisplay").textContent = `${mins}:${secs}.${hundredths}`;

    const musPos = this.getMusicalPositionAt(pos);
    getById("barBeatDisplay").textContent =
      `${musPos.bar.toString()}.${musPos.beat.toString()}`;
  }

  // --- RENDU GRAPHIQUE HAUTE PRÉCISION DU PIANO ROLL ---
  render(): void {
    const ctx = this.ctx;
    const dpr = window.devicePixelRatio || 1;
    const width = this.canvas.width / dpr;
    const height = this.canvas.height / dpr;

    // 1. Fond principal
    ctx.fillStyle = "#121316";
    ctx.fillRect(0, 0, width, height);

    // 2. Lignes horizontales des hauteurs de notes (touches noires vs blanches)
    const blackKeys = new Set([1, 3, 6, 8, 10]);
    const visibleRows =
      Math.ceil((height - this.rulerHeight) / this.noteHeight) + 1;

    for (let i = 0; i < visibleRows; i++) {
      const pitch = this.topPitch - i;
      if (pitch < this.minPitch || pitch > this.maxPitch) continue;
      const y = this.pitchToY(pitch);
      const isBlack = blackKeys.has(pitch % 12);

      ctx.fillStyle = isBlack ? "#15171b" : "#191b20";
      ctx.fillRect(
        this.pianoWidth,
        y,
        width - this.pianoWidth,
        this.noteHeight,
      );

      // Séparateur horizontal fin
      ctx.strokeStyle = pitch % 12 === 0 ? "#2e333d" : "#1f2228";
      ctx.lineWidth = pitch % 12 === 0 ? 1.2 : 0.7;
      ctx.beginPath();
      ctx.moveTo(this.pianoWidth, y + this.noteHeight);
      ctx.lineTo(width, y + this.noteHeight);
      ctx.stroke();
    }

    // 3. Repères temporels absolus (secondes) en arrière-plan discret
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

    // 4. Dessin des Notes MIDI
    if (this.midiData) {
      const viewEndTime =
        this.scrollX + (width - this.pianoWidth) / this.pixelsPerSecond;
      for (const note of this.midiData.notes) {
        if (note.endTime < this.scrollX || note.startTime > viewEndTime)
          continue;

        const x = Math.max(this.pianoWidth, this.timeToX(note.startTime));
        const endX = this.timeToX(note.endTime);
        const w = Math.max(3, endX - x);
        const y = this.pitchToY(note.pitch) + 1;
        const h = Math.max(3, this.noteHeight - 2);

        if (y + h < this.rulerHeight || y > height) continue;

        // Couleur dynamique selon la vélocité et le canal
        const isPlayingNow =
          this.player.isPlaying &&
          this.player.playbackPosition >= note.startTime &&
          this.player.playbackPosition <= note.endTime;

        const velRatio = 0.45 + (note.velocity / 127) * 0.55;
        if (isPlayingNow) {
          ctx.fillStyle = "#34d399"; // Vert émeraude brillant à la lecture
        } else {
          ctx.fillStyle = `rgba(56, 189, 248, ${velRatio.toFixed(2)})`;
        }

        // Rectangle arrondi pour la note
        ctx.beginPath();
        ctx.roundRect(x, y, w, h, 3);
        ctx.fill();

        // Bordure d'attaque nette (début de note) pour faciliter le calage rythmique
        ctx.fillStyle = isPlayingNow ? "#ffffff" : "#bae6fd";
        ctx.fillRect(x, y, Math.min(2.5, w), h);
      }
    }

    this.renderMarkerSelection(ctx, width, height);

    // 5. Dessin des Marqueurs de Temps (Beat) et Débuts de Mesure (Bar)
    let barNumber = 0;
    let beatInBar = 0;

    for (let i = 0; i < this.markers.length; i++) {
      const m = this.markers[i];
      if (m.type === "bar") {
        barNumber++;
        beatInBar = 1;
      } else {
        if (barNumber === 0) barNumber = 1;
        beatInBar++;
      }

      const x = this.timeToX(m.time);
      if (x < this.pianoWidth - 10 || x > width + 10) continue;

      const isSelected = this.selectedMarkerIds.has(m.id);
      const isHovered = m.id === this.hoveredMarkerId;
      const isBar = m.type === "bar";

      // Ligne verticale sur toute la hauteur de la grille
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

      // Calcul du BPM instantané du segment suivant
      let segmentBpmText = "";
      if (i < this.markers.length - 1) {
        const dt = this.markers[i + 1].time - m.time;
        if (dt > 0.05) {
          const bpm = Math.round(60 / dt);
          segmentBpmText = bpm.toString();
        }
      }

      // Étiquette dans la règle supérieure
      if (isBar) {
        // Badge de mesure ambre
        ctx.fillStyle = isSelected ? "#ffffff" : "#f59e0b";
        ctx.beginPath();
        ctx.roundRect(x - 1, 4, 34, 18, 4);
        ctx.fill();

        ctx.fillStyle = "#121316";
        ctx.font = 'bold 11px "JetBrains Mono", monospace';
        ctx.fillText(`M${barNumber.toString()}`, x + 3, 17);

        if (segmentBpmText && this.pixelsPerSecond > 65) {
          ctx.fillStyle = "#fbbf24";
          ctx.font = '10px "JetBrains Mono", monospace';
          ctx.fillText(`${segmentBpmText}bpm`, x + 3, 35);
        }
      } else {
        // Petit triangle/repère de temps bleu
        ctx.fillStyle = isSelected ? "#ffffff" : "#3b82f6";
        ctx.beginPath();
        ctx.moveTo(x - 4, this.rulerHeight - 10);
        ctx.lineTo(x + 4, this.rulerHeight - 10);
        ctx.lineTo(x, this.rulerHeight - 2);
        ctx.closePath();
        ctx.fill();

        if (this.pixelsPerSecond > 85) {
          ctx.fillStyle = "#60a5fa";
          ctx.font = '10px "JetBrains Mono", monospace';
          ctx.fillText(
            `${barNumber.toString()}.${beatInBar.toString()}`,
            x + 3,
            28,
          );
        }
      }
    }

    // 6. Prévisualisation du curseur d'outil avant clic
    if (
      this.mousePos.x >= this.pianoWidth &&
      this.hoveredMarkerId === null &&
      this.draggingMarkerId === null &&
      this.activeTool !== "select"
    ) {
      const snapTime = this.snapTimeToNearestNote(
        this.xToTime(this.mousePos.x),
      );
      const ghostX = this.timeToX(snapTime);

      ctx.strokeStyle =
        this.activeTool === "bar"
          ? "rgba(245, 158, 11, 0.45)"
          : "rgba(59, 130, 246, 0.45)";
      ctx.lineWidth = this.activeTool === "bar" ? 2 : 1.5;
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.moveTo(ghostX, this.rulerHeight);
      ctx.lineTo(ghostX, height);
      ctx.stroke();
      ctx.setLineDash([]);
    }

    // 7. Tête de lecture (Playhead)
    const playX = this.timeToX(this.player.playbackPosition);
    if (playX >= this.pianoWidth && playX <= width) {
      ctx.strokeStyle = "#10b981";
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(playX, 0);
      ctx.lineTo(playX, height);
      ctx.stroke();

      // Chapeau de la tête de lecture
      ctx.fillStyle = "#10b981";
      ctx.beginPath();
      ctx.moveTo(playX - 6, 0);
      ctx.lineTo(playX + 6, 0);
      ctx.lineTo(playX, 9);
      ctx.closePath();
      ctx.fill();
    }

    // 8. Règle supérieure (masque le haut des notes lors du défilement vertical)
    ctx.fillStyle = "rgba(26, 28, 32, 0.88)";
    ctx.fillRect(this.pianoWidth, 0, width - this.pianoWidth, this.rulerHeight);
    ctx.strokeStyle = "#2e323b";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(this.pianoWidth, this.rulerHeight);
    ctx.lineTo(width, this.rulerHeight);
    ctx.stroke();

    // Redessiner les badges de mesures par-dessus le fond semi-transparent de la règle
    this.renderRulerMarkersOverlay(ctx, width);

    // 9. Clavier de Piano Latéral (Axe Y)
    this.renderPianoKeyboard(ctx, height);
    this.renderNotationPreview();
  }

  renderNotationPreview(): void {
    const canvas = getById("notationPreviewCanvas");
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("The browser does not support notation canvas rendering.");

    const width = canvas.width;
    const height = canvas.height;
    ctx.clearRect(0, 0, width, height);
    ctx.fillStyle = "#f8fafc";
    ctx.fillRect(0, 0, width, height);

    const drawMessage = (message: string): void => {
      ctx.fillStyle = "#64748b";
      ctx.font = '13px "Inter", sans-serif';
      ctx.fillText(message, 18, 30);
    };
    if (!this.midiData) {
      drawMessage("Chargez un fichier MIDI pour afficher les notes.");
      return;
    }

    const window = getNotationWindow(
      this.markers,
      this.xToTime(this.mousePos.x),
    );
    if (!window) {
      drawMessage("Ajoutez des débuts de mesure pour afficher la partition.");
      return;
    }
    const notes = this.midiData.notes.filter(
      (note) => note.startTime >= window.startTime && note.startTime < window.endTime,
    );
    if (notes.length === 0) {
      drawMessage("Aucune note dans ces deux mesures.");
      return;
    }
    const key = inferKeySignature(notes.map((note) => note.pitch));
    if (!key) {
      drawMessage("Impossible de déduire la tonalité.");
      return;
    }

    const measureNumber = Math.max(
      1,
      this.markers.filter(
        (marker) => marker.type === "bar" && marker.time <= window.startTime,
      ).length,
    );
    ctx.fillStyle = "#1e293b";
    ctx.font = 'bold 12px "Inter", sans-serif';
    ctx.fillText(
      `${key.tonic} ${key.mode}  ·  mesures ${measureNumber.toString()}–${(measureNumber + 1).toString()}`,
      14,
      18,
    );

    const staffLeft = 14;
    const staffRight = width - 12;
    const staffStep = 4;
    const noteStartX = 134;
    const noteEndX = width - 18;
    const trebleStaff = {
      clef: "treble",
      symbol: "𝄞",
      referenceLetter: "E",
      referenceOctave: 4,
      bottom: 120,
      signaturePositions: {
        sharp: { F: 8, C: 5, G: 9, D: 6, A: 3, E: 7, B: 4 },
        flat: { B: 4, E: 7, A: 3, D: 6, G: 2, C: 5, F: 1 },
      },
    } as const;
    const bassStaff = {
      clef: "bass",
      symbol: "𝄢",
      referenceLetter: "G",
      referenceOctave: 2,
      bottom: 220,
      signaturePositions: {
        sharp: { F: 6, C: 3, G: 7, D: 4, A: 1, E: 5, B: 2 },
        flat: { B: 2, E: 5, A: 1, D: 4, G: 0, C: 3, F: -1 },
      },
    } as const;
    const staffConfigurations = [trebleStaff, bassStaff];
    const lineY = (staff: (typeof staffConfigurations)[number], position: number): number =>
      staff.bottom - position * staffStep;
    const trebleLineY = (position: number): number =>
      lineY(trebleStaff, position);
    const bassLineY = (position: number): number => lineY(bassStaff, position);

    const sharpOrder = ["F", "C", "G", "D", "A", "E", "B"];
    const flatOrder = ["B", "E", "A", "D", "G", "C", "F"];
    const keyOrder = key.fifths > 0 ? sharpOrder : flatOrder;
    const keyLetters = new Set(keyOrder.slice(0, Math.abs(key.fifths)));
    const signatureType = key.fifths > 0 ? "sharp" : "flat";
    const keySymbol = key.fifths > 0 ? "♯" : "♭";
    for (const staff of staffConfigurations) {
      ctx.strokeStyle = "#475569";
      ctx.lineWidth = 1;
      for (let line = 0; line < 5; line++) {
        const y = lineY(staff, line * 2);
        ctx.beginPath();
        ctx.moveTo(staffLeft, y);
        ctx.lineTo(staffRight, y);
        ctx.stroke();
      }
      ctx.font = '40px "Times New Roman", serif';
      ctx.fillStyle = "#334155";
      ctx.fillText(staff.symbol, 16, staff.bottom + 5);

      const signaturePositions = staff.signaturePositions[signatureType];
      ctx.font = '16px "Times New Roman", serif';
      ctx.fillStyle = "#334155";
      keyOrder.slice(0, Math.abs(key.fifths)).forEach((letter, index) => {
        ctx.fillText(
          keySymbol,
          49 + index * 10,
          lineY(staff, signaturePositions[letter as keyof typeof signaturePositions]) + 4,
        );
      });
    }

    const barTimes = this.markers
      .filter(
        (marker) =>
          marker.type === "bar" &&
          marker.time > window.startTime &&
          marker.time < window.endTime,
      )
      .map((marker) => marker.time);
    ctx.strokeStyle = "#94a3b8";
    ctx.lineWidth = 1;
    for (const x of [noteStartX, noteEndX]) {
      ctx.beginPath();
      ctx.moveTo(x, trebleLineY(8) - 8);
      ctx.lineTo(x, bassLineY(0) + 8);
      ctx.stroke();
    }
    for (const barTime of barTimes) {
      const x =
        noteStartX +
        ((barTime - window.startTime) / (window.endTime - window.startTime)) *
          (noteEndX - noteStartX);
      ctx.beginPath();
      ctx.moveTo(x, trebleLineY(8) - 8);
      ctx.lineTo(x, bassLineY(0) + 8);
      ctx.stroke();
    }

    const letterOrder: Record<string, number> = {
      C: 0,
      D: 1,
      E: 2,
      F: 3,
      G: 4,
      A: 5,
      B: 6,
    };
    for (const note of notes) {
      const spelling = spellPitch(note.pitch, key.fifths);
      const staff =
        staffForPianoPitch(note.pitch) === "treble" ? trebleStaff : bassStaff;
      const staffPosition =
        spelling.octave * 7 +
        letterOrder[spelling.letter] -
        (staff.referenceOctave * 7 + letterOrder[staff.referenceLetter]);
      const x =
        noteStartX +
        ((note.startTime - window.startTime) /
          (window.endTime - window.startTime)) *
          (noteEndX - noteStartX);
      const y = lineY(staff, staffPosition);

      const ledgerPositions: number[] = [];
      if (staffPosition < 0) {
        for (let position = -2; position >= staffPosition; position -= 2) {
          ledgerPositions.push(position);
        }
      } else if (staffPosition > 8) {
        for (let position = 10; position <= staffPosition; position += 2) {
          ledgerPositions.push(position);
        }
      }
      for (const ledgerPosition of ledgerPositions) {
        ctx.strokeStyle = "#64748b";
        ctx.beginPath();
        ctx.moveTo(x - 8, lineY(staff, ledgerPosition));
        ctx.lineTo(x + 8, lineY(staff, ledgerPosition));
        ctx.stroke();
      }

      const keyAccidental = keyLetters.has(spelling.letter)
        ? key.fifths > 0
          ? "#"
          : "b"
        : "";
      if (spelling.accidental !== keyAccidental) {
        const glyph =
          spelling.accidental === ""
            ? "♮"
            : spelling.accidental === "#"
              ? "♯"
              : "♭";
        ctx.fillStyle = "#334155";
        ctx.font = '16px "Times New Roman", serif';
        ctx.fillText(glyph, x - 13, y + 5);
      }

      const stemUp = staffPosition < 4;
      const stemX = stemUp ? x + 4.5 : x - 4.5;
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(-0.25);
      ctx.fillStyle = "#0f172a";
      ctx.beginPath();
      ctx.ellipse(0, 0, 5.2, 3.8, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
      ctx.strokeStyle = "#0f172a";
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.moveTo(stemX, y);
      ctx.lineTo(stemX, y + (stemUp ? -24 : 24));
      ctx.stroke();
    }
  }

  renderMarkerSelection(
    ctx: CanvasRenderingContext2D,
    width: number,
    height: number,
  ): void {
    const selectedMarkers = this.markers.filter((marker) =>
      this.selectedMarkerIds.has(marker.id),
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

    if (!this.markerSelectionDrag) return;
    const { startX, startY, currentX, currentY } = this.markerSelectionDrag;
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

  renderRulerMarkersOverlay(
    ctx: CanvasRenderingContext2D,
    width: number,
  ): void {
    let barNumber = 0;
    let beatInBar = 0;

    for (let i = 0; i < this.markers.length; i++) {
      const m = this.markers[i];
      if (m.type === "bar") {
        barNumber++;
        beatInBar = 1;
      } else {
        if (barNumber === 0) barNumber = 1;
        beatInBar++;
      }

      const x = this.timeToX(m.time);
      if (x < this.pianoWidth - 10 || x > width + 10) continue;

      const isSelected = this.selectedMarkerIds.has(m.id);
      const isBar = m.type === "bar";

      let segmentBpmText = "";
      if (i < this.markers.length - 1) {
        const dt = this.markers[i + 1].time - m.time;
        if (dt > 0.05) segmentBpmText = Math.round(60 / dt).toString();
      }

      if (isBar) {
        ctx.fillStyle = isSelected ? "#ffffff" : "#f59e0b";
        ctx.beginPath();
        ctx.roundRect(x - 1, 4, 34, 17, 4);
        ctx.fill();

        ctx.fillStyle = "#121316";
        ctx.font = 'bold 11px "JetBrains Mono", monospace';
        ctx.fillText(`M${barNumber.toString()}`, x + 3, 16);

        if (segmentBpmText && this.pixelsPerSecond > 60) {
          ctx.fillStyle = "#fbbf24";
          ctx.font = '10px "JetBrains Mono", monospace';
          ctx.fillText(segmentBpmText, x + 3, 34);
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
            `${barNumber.toString()}.${beatInBar.toString()}`,
            x + 3,
            27,
          );
        }
      }
    }
  }

  renderPianoKeyboard(ctx: CanvasRenderingContext2D, height: number): void {
    const blackKeys = new Set([1, 3, 6, 8, 10]);
    const visibleRows =
      Math.ceil((height - this.rulerHeight) / this.noteHeight) + 1;

    // Fond du coin supérieur gauche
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
      const isBlack = blackKeys.has(semitone);

      // Touche blanche de base
      ctx.fillStyle = isBlack ? "#1e2025" : "#cbd5e1";
      ctx.fillRect(0, y, this.pianoWidth, this.noteHeight);

      // Touche noire superposée
      if (isBlack) {
        ctx.fillStyle = "#0f1013";
        ctx.fillRect(0, y + 1, this.pianoWidth * 0.65, this.noteHeight - 2);
      }

      // Bordure inférieure
      ctx.strokeStyle = "#334155";
      ctx.lineWidth = 0.6;
      ctx.beginPath();
      ctx.moveTo(0, y + this.noteHeight);
      ctx.lineTo(this.pianoWidth, y + this.noteHeight);
      ctx.stroke();

      // Indication d'octave sur chaque Do (C)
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

    // Séparateur vertical droit du clavier
    ctx.strokeStyle = "#2e323b";
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(this.pianoWidth, 0);
    ctx.lineTo(this.pianoWidth, height);
    ctx.stroke();
  }
}

// Initialisation au chargement complet de la page
if (typeof window !== "undefined") {
  window.addEventListener("DOMContentLoaded", () => {
    window.app = new BeatMapperApp();
  });
}
