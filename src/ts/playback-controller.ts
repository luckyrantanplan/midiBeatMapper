import {
  clampFrameDeltaSeconds,
  getPlaybackTimeStep,
  getScaledNoteDuration,
  WebAudioMidiPlayer,
} from "./web-audio-midi-player.ts";
import type { BeatMarker, MidiData } from "./types.ts";

export interface PlaybackUiElements {
  iconPlay: HTMLElement;
  iconPause: HTMLElement;
  labelPlayPause: HTMLElement;
  timeDisplay: HTMLElement;
  barBeatDisplay: HTMLElement;
}

export interface PlaybackFrameContext {
  midiData: MidiData | null;
  markers: BeatMarker[];
  getMusicalPositionAt: (timeSec: number) => { bar: number; beat: number };
  ensurePlayheadVisible: (positionSec: number) => void;
  onRenderFrame: () => void;
}

const LOOKAHEAD_WINDOW_SEC = 0.04;

export class PlaybackController {
  readonly player: WebAudioMidiPlayer;
  private readonly ui: PlaybackUiElements;
  private rafId: number | null = null;

  constructor(player: WebAudioMidiPlayer, ui: PlaybackUiElements) {
    this.player = player;
    this.ui = ui;
  }

  private showPausedUi(): void {
    this.ui.iconPlay.classList.remove("hidden");
    this.ui.iconPause.classList.add("hidden");
    this.ui.labelPlayPause.textContent = "Lecture";
  }

  private showPlayingUi(): void {
    this.ui.iconPlay.classList.add("hidden");
    this.ui.iconPause.classList.remove("hidden");
    this.ui.labelPlayPause.textContent = "Pause";
  }

  togglePlayPause(midiData: MidiData | null): void {
    if (!midiData) return;
    if (this.player.isPlaying) {
      this.player.isPlaying = false;
      this.showPausedUi();
    } else {
      this.player.ensureContext();
      if (this.player.playbackPosition >= midiData.duration) {
        this.player.playbackPosition = 0;
      }
      this.player.resetSchedule();
      this.player.lastFrameTime = performance.now();
      this.player.isPlaying = true;
      this.showPlayingUi();
    }
  }

  stop(): void {
    this.player.isPlaying = false;
    this.player.playbackPosition = 0;
    this.player.resetSchedule();
    this.showPausedUi();
  }

  startLoop(getContext: () => PlaybackFrameContext): void {
    if (this.rafId !== null) return;
    const loop = (now: number): void => {
      const context = getContext();
      this.update(now, context);
      context.onRenderFrame();
      this.rafId = requestAnimationFrame(loop);
    };
    this.rafId = requestAnimationFrame(loop);
  }

  update(now: number, context: PlaybackFrameContext): void {
    const { midiData, markers } = context;
    if (!midiData) return;

    if (this.player.isPlaying) {
      const rawDt = (now - this.player.lastFrameTime) / 1000;
      const dt = clampFrameDeltaSeconds(rawDt);
      this.player.lastFrameTime = now;
      const prevPos = this.player.playbackPosition;
      const step = getPlaybackTimeStep(dt, this.player.playbackRate);
      this.player.playbackPosition += step;
      const currPos = this.player.playbackPosition;
      const lookaheadEnd =
        currPos + LOOKAHEAD_WINDOW_SEC * this.player.playbackRate;

      for (let i = 0; i < midiData.notes.length; i++) {
        const note = midiData.notes[i];
        if (
          note.startTime >= prevPos &&
          note.startTime < lookaheadEnd &&
          !this.player.scheduledNotes.has(i)
        ) {
          this.player.scheduledNotes.add(i);
          const delaySec = Math.max(
            0,
            (note.startTime - currPos) / this.player.playbackRate,
          );
          this.player.playNote(
            note.pitch,
            note.velocity,
            getScaledNoteDuration(note.duration, this.player.playbackRate),
            delaySec,
            3 / this.player.playbackRate,
          );
        }
      }

      for (let i = 0; i < markers.length; i++) {
        const m = markers[i];
        if (
          m.time >= prevPos &&
          m.time < lookaheadEnd &&
          this.player.lastTriggeredMarkerIdx < i
        ) {
          this.player.lastTriggeredMarkerIdx = i;
          const delaySec = Math.max(
            0,
            (m.time - currPos) / this.player.playbackRate,
          );
          this.player.playMetronomeClick(m.type === "bar", delaySec);
        }
      }

      context.ensurePlayheadVisible(currPos);

      if (currPos >= midiData.duration) {
        this.stop();
      }
    }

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
    this.ui.timeDisplay.textContent = `${mins}:${secs}.${hundredths}`;

    const musPos = context.getMusicalPositionAt(pos);
    this.ui.barBeatDisplay.textContent = `${musPos.bar.toString()}.${musPos.beat.toString()}`;
  }
}
