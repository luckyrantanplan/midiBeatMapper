import {
  clampFrameDeltaSeconds,
  getPlaybackTimeStep,
  getScaledNoteDuration,
  WebAudioMidiPlayer,
} from "./web-audio-midi-player.ts";
import type { BeatMarker, MidiData, MidiNote } from "./types.ts";

export interface PlaybackUiElements {
  iconPlay: HTMLElement;
  iconPause: HTMLElement;
  labelPlayPause: HTMLElement;
  timeDisplay: HTMLElement;
  barBeatDisplay: HTMLElement;
}

export interface LoopRange {
  startTime: number;
  endTime: number;
}

export interface PlaybackFrameContext {
  midiData: MidiData | null;
  markers: BeatMarker[];
  getMusicalPositionAt: (timeSec: number) => { bar: number; beat: number };
  ensurePlayheadVisible: (positionSec: number) => void;
  onRenderFrame: () => void;
}

const LOOKAHEAD_WINDOW_SEC = 0.04;

function findFirstNoteAtOrAfter(notes: MidiNote[], targetTime: number): number {
  let low = 0;
  let high = notes.length;
  while (low < high) {
    const mid = (low + high) >> 1;
    if (notes[mid].startTime < targetTime) {
      low = mid + 1;
    } else {
      high = mid;
    }
  }
  return low;
}

export class PlaybackController {
  readonly player: WebAudioMidiPlayer;
  followPlayhead = true;
  loopRange: LoopRange | null = null;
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

  setLoopRange(range: LoopRange | null): void {
    if (!range || range.endTime <= range.startTime) {
      this.loopRange = null;
      return;
    }
    this.loopRange = range;
  }

  seekTo(timeSec: number): void {
    this.player.playbackPosition = Math.max(0, timeSec);
    this.player.resetSchedule();
  }

  togglePlayPause(midiData: MidiData | null): void {
    if (!midiData) return;
    if (this.player.isPlaying) {
      this.player.isPlaying = false;
      this.showPausedUi();
    } else {
      this.player.ensureContext();
      if (this.player.playbackPosition >= midiData.duration) {
        this.player.playbackPosition = this.loopRange?.startTime ?? 0;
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
      let currPos = this.player.playbackPosition;

      if (this.loopRange && currPos >= this.loopRange.endTime) {
        this.seekTo(this.loopRange.startTime);
        currPos = this.player.playbackPosition;
      } else {
        const lookaheadEnd =
          currPos + LOOKAHEAD_WINDOW_SEC * this.player.playbackRate;

        const firstNoteIdx = findFirstNoteAtOrAfter(midiData.notes, prevPos);
        for (let i = firstNoteIdx; i < midiData.notes.length; i++) {
          const note = midiData.notes[i];
          if (note.startTime >= lookaheadEnd) break;
          if (!this.player.scheduledNotes.has(i)) {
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

        for (const marker of markers) {
          if (marker.time >= lookaheadEnd) break;
          if (
            marker.time >= prevPos &&
            !this.player.triggeredMarkerIds.has(marker.id)
          ) {
            this.player.triggeredMarkerIds.add(marker.id);
            const delaySec = Math.max(
              0,
              (marker.time - currPos) / this.player.playbackRate,
            );
            this.player.playMetronomeClick(marker.type === "bar", delaySec);
          }
        }
      }

      if (this.followPlayhead) {
        context.ensurePlayheadVisible(currPos);
      }

      if (!this.loopRange && currPos >= midiData.duration) {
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
    this.ui.barBeatDisplay.textContent =
      `${musPos.bar.toString()}.${musPos.beat.toString()}`;
  }
}
