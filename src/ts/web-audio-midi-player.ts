import type { BeatMarker } from "./types.ts";

export function clampFrameDeltaSeconds(
  elapsedSeconds: number,
  maxDeltaSeconds = 0.1,
): number {
  if (!Number.isFinite(elapsedSeconds) || elapsedSeconds <= 0) return 0;
  return Math.min(maxDeltaSeconds, elapsedSeconds);
}

export function getPlaybackTimeStep(
  elapsedSeconds: number,
  playbackRate: number,
): number {
  if (!Number.isFinite(playbackRate) || playbackRate <= 0) {
    throw new RangeError("Playback rate must be a positive finite number.");
  }
  return elapsedSeconds * playbackRate;
}

export function getScaledNoteDuration(
  duration: number,
  playbackRate: number,
): number {
  if (!Number.isFinite(playbackRate) || playbackRate <= 0) {
    throw new RangeError("Playback rate must be a positive finite number.");
  }
  return duration / playbackRate;
}

export class WebAudioMidiPlayer {
  ctx: AudioContext | null = null;
  isPlaying = false;
  metronomeEnabled = true;
  metronomeVolume = 1;
  notesMuted = false;
  playbackPosition = 0;
  playbackRate = 1;
  lastFrameTime = 0;
  scheduledNotes = new Set<number>();
  triggeredMarkerIds = new Set<BeatMarker["id"]>();

  ensureContext(): AudioContext {
    if (!this.ctx) {
      const AudioCtx: unknown =
        window.webkitAudioContext ?? Reflect.get(window, "AudioContext");
      if (typeof AudioCtx !== "function") {
        throw new Error("Web Audio is not supported by this browser.");
      }
      this.ctx = new (AudioCtx as typeof AudioContext)();
    }
    if (this.ctx.state === "suspended") {
      void this.ctx.resume().catch((error: unknown) => {
        console.error("Could not resume the audio context.", error);
      });
    }
    return this.ctx;
  }

  midiPitchToFreq(pitch: number): number {
    return 440 * Math.pow(2, (pitch - 69) / 12);
  }

  /**
   * Joue une note synthétique douce (piano électrique / triangle + harmonique)
   */
  playNote(
    pitch: number,
    velocity: number,
    duration: number,
    delaySec = 0,
    maxDurationSec = 3,
  ): void {
    if (this.notesMuted) return;
    const ctx = this.ensureContext();
    const safeDelay = Number.isFinite(delaySec) ? Math.max(0, delaySec) : 0;
    const now = ctx.currentTime + safeDelay;
    const dur = Math.min(maxDurationSec, Math.max(0.06, duration));
    const gainVal = (velocity / 127) * 0.16;

    const osc = ctx.createOscillator();
    const osc2 = ctx.createOscillator();
    const gain = ctx.createGain();

    osc.type = "triangle";
    osc2.type = "sine";
    const freq = this.midiPitchToFreq(pitch);
    osc.frequency.setValueAtTime(freq, now);
    osc2.frequency.setValueAtTime(freq * 2, now);

    const subGain = ctx.createGain();
    subGain.gain.setValueAtTime(0.25, now);

    // Enveloppe ADSR propre
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(gainVal, now + 0.012);
    gain.gain.exponentialRampToValueAtTime(
      gainVal * 0.45,
      now + Math.min(0.2, dur * 0.5),
    );
    gain.gain.exponentialRampToValueAtTime(0.0001, now + dur + 0.08);

    osc.connect(gain);
    osc2.connect(subGain);
    subGain.connect(gain);
    gain.connect(ctx.destination);

    osc.start(now);
    osc2.start(now);
    osc.stop(now + dur + 0.1);
    osc2.stop(now + dur + 0.1);
  }

  /**
   * Joue un clic de métronome (aigu pour début de mesure, médium pour un temps)
   */
  playMetronomeClick(isBarStart: boolean, delaySec = 0): void {
    if (!this.metronomeEnabled) return;
    const ctx = this.ensureContext();
    const safeDelay = Number.isFinite(delaySec) ? Math.max(0, delaySec) : 0;
    const now = ctx.currentTime + safeDelay;

    const osc = ctx.createOscillator();
    const gain = ctx.createGain();

    osc.type = "sine";
    osc.frequency.setValueAtTime(isBarStart ? 1320 : 880, now);
    osc.frequency.exponentialRampToValueAtTime(
      isBarStart ? 660 : 440,
      now + 0.045,
    );

    gain.gain.setValueAtTime(
      (isBarStart ? 0.32 : 0.18) * Math.max(0, Math.min(1.5, this.metronomeVolume)),
      now,
    );
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.055);

    osc.connect(gain);
    gain.connect(ctx.destination);

    osc.start(now);
    osc.stop(now + 0.06);
  }

  resetSchedule(): void {
    this.scheduledNotes.clear();
    this.triggeredMarkerIds.clear();
  }
}
