    class WebAudioMidiPlayer {
        constructor() {
            this.ctx = null;
            this.isPlaying = false;
            this.metronomeEnabled = true;
            this.playbackPosition = 0; // En secondes dans le morceau
            this.lastFrameTime = 0;
            this.scheduledNotes = new Set();
            this.lastTriggeredMarkerIdx = -1;
        }

        ensureContext() {
            if (!this.ctx) {
                const AudioCtx = window.AudioContext || window.webkitAudioContext;
                this.ctx = new AudioCtx();
            }
            if (this.ctx.state === 'suspended') {
                this.ctx.resume();
            }
        }

        midiPitchToFreq(pitch) {
            return 440 * Math.pow(2, (pitch - 69) / 12);
        }

        /**
         * Joue une note synthétique douce (piano électrique / triangle + harmonique)
         */
        playNote(pitch, velocity, duration, delaySec = 0) {
            this.ensureContext();
            const now = this.ctx.currentTime + Math.max(0, delaySec);
            const dur = Math.min(3.0, Math.max(0.06, duration));
            const gainVal = (velocity / 127) * 0.16;

            const osc = this.ctx.createOscillator();
            const osc2 = this.ctx.createOscillator();
            const gain = this.ctx.createGain();

            osc.type = 'triangle';
            osc2.type = 'sine';
            const freq = this.midiPitchToFreq(pitch);
            osc.frequency.setValueAtTime(freq, now);
            osc2.frequency.setValueAtTime(freq * 2, now);

            const subGain = this.ctx.createGain();
            subGain.gain.setValueAtTime(0.25, now);

            // Enveloppe ADSR propre
            gain.gain.setValueAtTime(0.0001, now);
            gain.gain.linearRampToValueAtTime(gainVal, now + 0.012);
            gain.gain.exponentialRampToValueAtTime(gainVal * 0.45, now + Math.min(0.2, dur * 0.5));
            gain.gain.exponentialRampToValueAtTime(0.0001, now + dur + 0.08);

            osc.connect(gain);
            osc2.connect(subGain);
            subGain.connect(gain);
            gain.connect(this.ctx.destination);

            osc.start(now);
            osc2.start(now);
            osc.stop(now + dur + 0.1);
            osc2.stop(now + dur + 0.1);
        }

        /**
         * Joue un clic de métronome (aigu pour début de mesure, médium pour un temps)
         */
        playMetronomeClick(isBarStart) {
            if (!this.metronomeEnabled) return;
            this.ensureContext();
            const now = this.ctx.currentTime;

            const osc = this.ctx.createOscillator();
            const gain = this.ctx.createGain();

            osc.type = 'sine';
            osc.frequency.setValueAtTime(isBarStart ? 1320 : 880, now);
            osc.frequency.exponentialRampToValueAtTime(isBarStart ? 660 : 440, now + 0.045);

            gain.gain.setValueAtTime(isBarStart ? 0.32 : 0.18, now);
            gain.gain.exponentialRampToValueAtTime(0.001, now + 0.055);

            osc.connect(gain);
            gain.connect(this.ctx.destination);

            osc.start(now);
            osc.stop(now + 0.06);
        }

        resetSchedule() {
            this.scheduledNotes.clear();
            this.lastTriggeredMarkerIdx = -1;
        }
    }

