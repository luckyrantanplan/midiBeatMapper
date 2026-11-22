import type {
  MidiData,
  MidiGridMarker,
  MidiNonNoteEvent,
  MidiNote,
} from "./types.ts";

interface MidiOffset {
  pos: number;
}

interface ActiveNote {
  startTime: number;
  velocity: number;
  channel: number;
  pitch: number;
  track: number;
}

type RawTrackEvent =
  | {
      tick: number;
      type: "meta";
      metaType: number;
      data: number[];
    }
  | {
      tick: number;
      type: "midi";
      status: number;
      eventType: number;
      channel: number;
      param1: number;
      param2: number | null;
    };

interface EncodedMidiEvent {
  tick: number;
  priority?: number;
  bytes: number[];
}

export const MidiBinaryEngine = {
  readVarLen(view: DataView, offsetObj: MidiOffset): number {
    let value = 0;
    let byte;
    do {
      if (offsetObj.pos >= view.byteLength) break;
      byte = view.getUint8(offsetObj.pos++);
      value = (value << 7) | (byte & 0x7f);
    } while (byte & 0x80);
    return value;
  },

  writeVarLen(value: number): number[] {
    let v = Math.max(0, Math.round(value));
    const bytes = [v & 0x7f];
    while ((v >>= 7) > 0) {
      bytes.unshift((v & 0x7f) | 0x80);
    }
    return bytes;
  },

  /**
   * Parse un ArrayBuffer MIDI et extrait toutes les notes avec leur temps
   * exact en secondes, ainsi que les événements de tempo et mesures d'origine.
   */
  parse(arrayBuffer: ArrayBuffer): MidiData {
    const view = new DataView(arrayBuffer);
    const offset = { pos: 0 };

    // Lecture Header "MThd"
    const headerChunk = String.fromCharCode(
      view.getUint8(0),
      view.getUint8(1),
      view.getUint8(2),
      view.getUint8(3),
    );
    if (headerChunk !== "MThd") {
      throw new Error("En-tête MIDI invalide (MThd manquant).");
    }
    const headerLen = view.getUint32(4);
    const numTracks = view.getUint16(10);
    const timeDivision = view.getUint16(12);
    offset.pos = 8 + headerLen;

    if (timeDivision & 0x8000) {
      throw new Error(
        "Le format SMPTE timecode n'est pas supporté, utilisez PPQ.",
      );
    }
    const ppq = timeDivision;

    const rawTracks: RawTrackEvent[][] = [];
    const tempoEvents: { tick: number; uspb: number }[] = [];
    const timeSigEvents: {
      tick: number;
      numerator: number;
      denominator: number;
    }[] = [];

    // Lecture de toutes les pistes "MTrk"
    for (let t = 0; t < numTracks; t++) {
      if (offset.pos + 8 > view.byteLength) break;
      const chunkType = String.fromCharCode(
        view.getUint8(offset.pos),
        view.getUint8(offset.pos + 1),
        view.getUint8(offset.pos + 2),
        view.getUint8(offset.pos + 3),
      );
      const chunkLen = view.getUint32(offset.pos + 4);
      offset.pos += 8;
      const trackEnd = Math.min(offset.pos + chunkLen, view.byteLength);

      if (chunkType !== "MTrk") {
        offset.pos = trackEnd;
        continue;
      }

      let currentTick = 0;
      let runningStatus = 0;
      const trackEvents: RawTrackEvent[] = [];

      while (offset.pos < trackEnd) {
        const delta = this.readVarLen(view, offset);
        currentTick += delta;
        if (offset.pos >= trackEnd) break;

        let statusByte = view.getUint8(offset.pos);
        if (statusByte < 0x80) {
          statusByte = runningStatus;
        } else {
          offset.pos++;
          if (statusByte < 0xf0) {
            runningStatus = statusByte;
          }
        }

        if (statusByte === 0xff) {
          // Meta Event
          const metaType = view.getUint8(offset.pos++);
          const metaLen = this.readVarLen(view, offset);
          const metaData = [];
          for (let i = 0; i < metaLen && offset.pos < trackEnd; i++) {
            metaData.push(view.getUint8(offset.pos++));
          }

          if (metaType === 0x51 && metaData.length === 3) {
            // Set Tempo
            const uspb = (metaData[0] << 16) | (metaData[1] << 8) | metaData[2];
            tempoEvents.push({ tick: currentTick, uspb });
          } else if (metaType === 0x58 && metaData.length >= 2) {
            // Time Signature
            const num = metaData[0];
            const den = Math.pow(2, metaData[1]);
            timeSigEvents.push({
              tick: currentTick,
              numerator: num,
              denominator: den,
            });
          } else if (metaType !== 0x2f) {
            trackEvents.push({
              tick: currentTick,
              type: "meta",
              metaType,
              data: metaData,
            });
          }
        } else if (statusByte === 0xf0 || statusByte === 0xf7) {
          // SysEx
          const sysLen = this.readVarLen(view, offset);
          offset.pos += sysLen;
        } else {
          // MIDI Channel Event
          const eventType = statusByte & 0xf0;
          const channel = statusByte & 0x0f;
          const param1 = view.getUint8(offset.pos++);
          let param2 = null;
          if (eventType !== 0xc0 && eventType !== 0xd0) {
            param2 = view.getUint8(offset.pos++);
          }
          trackEvents.push({
            tick: currentTick,
            type: "midi",
            status: statusByte,
            eventType,
            channel,
            param1,
            param2,
          });
        }
      }
      offset.pos = trackEnd;
      rawTracks.push(trackEvents);
    }

    // Tri et préparation de la tempo map d'origine
    tempoEvents.sort((a, b) => a.tick - b.tick);
    if (tempoEvents.length === 0 || tempoEvents[0].tick > 0) {
      tempoEvents.unshift({ tick: 0, uspb: 500000 }); // 120 BPM par défaut
    }
    const firstTempo = tempoEvents[0];

    timeSigEvents.sort((a, b) => a.tick - b.tick);
    if (timeSigEvents.length === 0 || timeSigEvents[0].tick > 0) {
      timeSigEvents.unshift({ tick: 0, numerator: 4, denominator: 4 });
    }

    // Fonction interne de conversion Tick -> Secondes
    const tickToSeconds = (targetTick: number): number => {
      let seconds = 0;
      let lastTick = 0;
      let currentUspb = firstTempo.uspb;

      for (const ev of tempoEvents) {
        if (ev.tick >= targetTick) break;
        seconds += ((ev.tick - lastTick) / ppq) * (currentUspb / 1000000);
        lastTick = ev.tick;
        currentUspb = ev.uspb;
      }
      seconds += ((targetTick - lastTick) / ppq) * (currentUspb / 1000000);
      return seconds;
    };

    // Extraction des notes (appariement NoteOn / NoteOff) et conservation des autres événements en secondes
    const notes: MidiNote[] = [];
    const nonNoteEvents: MidiNonNoteEvent[] = [];
    let maxTime = 0;

    rawTracks.forEach((track, trackIdx) => {
      const activeNotes = new Map<string, ActiveNote[]>();

      track.forEach((ev) => {
        const timeSec = tickToSeconds(ev.tick);
        if (timeSec > maxTime) maxTime = timeSec;

        if (ev.type === "midi") {
          const velocity = ev.param2;
          const isNoteOff =
            ev.eventType === 0x80 || (ev.eventType === 0x90 && ev.param2 === 0);

          if (ev.eventType === 0x90 && velocity !== null && velocity > 0) {
            const key = `${ev.channel.toString()}_${ev.param1.toString()}`;
            let notesAtKey = activeNotes.get(key);
            if (!notesAtKey) {
              notesAtKey = [];
              activeNotes.set(key, notesAtKey);
            }
            notesAtKey.push({
              startTime: timeSec,
              velocity,
              channel: ev.channel,
              pitch: ev.param1,
              track: trackIdx,
            });
          } else if (isNoteOff) {
            const key = `${ev.channel.toString()}_${ev.param1.toString()}`;
            const stack = activeNotes.get(key);
            if (stack && stack.length > 0) {
              const noteStart = stack.shift();
              if (noteStart) {
                const duration = Math.max(0.02, timeSec - noteStart.startTime);
                notes.push({
                  pitch: noteStart.pitch,
                  velocity: noteStart.velocity,
                  channel: noteStart.channel,
                  track: noteStart.track,
                  startTime: noteStart.startTime,
                  endTime: noteStart.startTime + duration,
                  duration,
                });
              }
            }
          } else {
            // Autres messages MIDI (sustain pedal CC64, pitch bend, etc.)
            nonNoteEvents.push({
              time: timeSec,
              track: trackIdx,
              status: ev.status,
              param1: ev.param1,
              param2: ev.param2,
            });
          }
        }
      });

      // Fermer d'éventuelles notes restées ouvertes
      activeNotes.forEach((stack) => {
        stack.forEach((n) => {
          notes.push({
            ...n,
            endTime: n.startTime + 0.25,
            duration: 0.25,
          });
        });
      });
    });

    notes.sort((a, b) => a.startTime - b.startTime);

    return {
      ppq,
      notes,
      nonNoteEvents,
      duration: Math.max(maxTime + 1.0, 4.0),
      originalTempos: tempoEvents.map((t) => ({
        time: tickToSeconds(t.tick),
        uspb: t.uspb,
        tick: t.tick,
      })),
      originalTimeSigs: timeSigEvents.map((ts) => ({
        time: tickToSeconds(ts.tick),
        numerator: ts.numerator,
        denominator: ts.denominator,
        tick: ts.tick,
      })),
    };
  },

  /**
   * Génère un fichier MIDI SMF Format 1 à partir des notes (en secondes) et
   * des marqueurs de temps/mesures définis par l'utilisateur.
   * Chaque intervalle entre deux marqueurs devient un segment de tempo exact
   * de 1 noire (480 ticks), garantissant que les notes gardent leur timing
   * réel à la milliseconde près tout en tombant pile sur la grille du DAW !
   */
  exportRemappedMidi(midiData: MidiData, markers: MidiGridMarker[]): Blob {
    const PPQ = 480;
    // Trier les marqueurs chronologiquement
    const sortedMarkers = [...markers].sort((a, b) => a.time - b.time);

    // Sécurité : s'il n'y a pas assez de marqueurs, créer une grille par défaut à 120 BPM
    if (sortedMarkers.length === 0) {
      sortedMarkers.push({ time: 0, type: "bar" });
    }
    if (sortedMarkers[0].time > 0.001) {
      // Insérer un temps 0 initial si le premier marqueur est plus tard
      sortedMarkers.unshift({ time: 0, type: "bar" });
    } else {
      sortedMarkers[0].time = 0;
      sortedMarkers[0].type = "bar";
    }

    // S'assurer que les marqueurs couvrent toute la durée du morceau
    const totalDuration = midiData.duration + 2.0;
    while (sortedMarkers[sortedMarkers.length - 1].time < totalDuration) {
      const len = sortedMarkers.length;
      const lastInterval =
        len >= 2
          ? Math.max(
              0.15,
              sortedMarkers[len - 1].time - sortedMarkers[len - 2].time,
            )
          : 0.5;
      sortedMarkers.push({
        time: sortedMarkers[len - 1].time + lastInterval,
        type: "beat",
      });
    }

    // Construction de la Tempo Map et des Time Signatures
    // Chaque marqueur correspond exactement à 1 noire (PPQ ticks) dans le fichier exporté.
    const tempoTrackEvents: EncodedMidiEvent[] = [];
    for (let i = 0; i < sortedMarkers.length - 1; i++) {
      const t0 = sortedMarkers[i].time;
      const t1 = sortedMarkers[i + 1].time;
      const dt = Math.max(0.05, t1 - t0); // Durée réelle d'un temps en secondes
      const tick = i * PPQ;

      // Calcul de la signature rythmique à chaque début de mesure ('bar')
      if (sortedMarkers[i].type === "bar") {
        // Compter combien de temps jusqu'au prochain 'bar'
        let beatsInBar = 1;
        for (let j = i + 1; j < sortedMarkers.length; j++) {
          if (sortedMarkers[j].type === "bar") break;
          beatsInBar++;
        }
        // Limiter entre 1 et 16 temps par mesure pour compatibilité DAW
        beatsInBar = Math.max(1, Math.min(16, beatsInBar));

        // Meta Event Time Signature (0xFF 0x58 0x04 nn dd cc bb)
        // dd = 2 signifie dénominateur 4 (2^2 = 4, la noire)
        tempoTrackEvents.push({
          tick,
          bytes: [0xff, 0x58, 0x04, beatsInBar, 0x02, 0x18, 0x08],
        });
      }

      // Meta Event Set Tempo (0xFF 0x51 0x03 tt tt tt)
      const uspb = Math.max(
        100000,
        Math.min(16777215, Math.round(dt * 1000000)),
      );
      tempoTrackEvents.push({
        tick,
        bytes: [
          0xff,
          0x51,
          0x03,
          (uspb >> 16) & 0xff,
          (uspb >> 8) & 0xff,
          uspb & 0xff,
        ],
      });
    }

    // Fonction d'interpolation linéaire : Temps réel (secondes) -> Ticks remappés
    const secondsToRemappedTick = (sec: number): number => {
      if (sec <= 0) return 0;
      // Recherche du segment [i, i+1] contenant sec
      let idx = 0;
      while (
        idx < sortedMarkers.length - 2 &&
        sortedMarkers[idx + 1].time <= sec
      ) {
        idx++;
      }
      const t0 = sortedMarkers[idx].time;
      const t1 = sortedMarkers[idx + 1].time;
      const fraction = (sec - t0) / Math.max(0.0001, t1 - t0);
      return Math.round((idx + fraction) * PPQ);
    };

    // Regroupement des notes et événements par piste musicale
    const tracksMap = new Map<number, EncodedMidiEvent[]>();
    const eventsForTrack = (track: number): EncodedMidiEvent[] => {
      let events = tracksMap.get(track);
      if (!events) {
        events = [];
        tracksMap.set(track, events);
      }
      return events;
    };
    midiData.notes.forEach((note) => {
      const trk = note.track;
      const trackEvents = eventsForTrack(trk);
      const startTick = secondsToRemappedTick(note.startTime);
      const endTick = Math.max(
        startTick + 10,
        secondsToRemappedTick(note.endTime),
      );

      trackEvents.push({
        tick: startTick,
        priority: 2,
        bytes: [
          0x90 | (note.channel & 0x0f),
          note.pitch & 0x7f,
          note.velocity & 0x7f,
        ],
      });
      trackEvents.push({
        tick: endTick,
        priority: 1, // NoteOff avant NoteOn au même tick
        bytes: [0x80 | (note.channel & 0x0f), note.pitch & 0x7f, 0x00],
      });
    });

    midiData.nonNoteEvents.forEach((ev) => {
      const trk = ev.track;
      const trackEvents = eventsForTrack(trk);
      const tick = secondsToRemappedTick(ev.time);
      const bytes =
        ev.param2 !== null
          ? [ev.status, ev.param1, ev.param2]
          : [ev.status, ev.param1];
      trackEvents.push({
        tick,
        priority: 0,
        bytes,
      });
    });

    if (tracksMap.size === 0) {
      tracksMap.set(0, []);
    }

    // Encodage d'une piste en octets MTrk
    const encodeTrack = (events: EncodedMidiEvent[]): Uint8Array => {
      events.sort(
        (a, b) => a.tick - b.tick || (a.priority ?? 0) - (b.priority ?? 0),
      );
      const body = [];
      let lastTick = 0;

      events.forEach((ev) => {
        const delta = Math.max(0, ev.tick - lastTick);
        body.push(...this.writeVarLen(delta));
        body.push(...ev.bytes);
        lastTick = ev.tick;
      });

      // End of Track (0xFF 0x2F 0x00)
      body.push(0x00, 0xff, 0x2f, 0x00);

      const header = [
        0x4d,
        0x54,
        0x72,
        0x6b, // "MTrk"
        (body.length >> 24) & 0xff,
        (body.length >> 16) & 0xff,
        (body.length >> 8) & 0xff,
        body.length & 0xff,
      ];
      return new Uint8Array([...header, ...body]);
    };

    const encodedTracks: Uint8Array[] = [];
    // Piste 0 : Conductor Track (Tempo & Time Signatures)
    encodedTracks.push(encodeTrack(tempoTrackEvents));
    // Pistes musicales
    Array.from(tracksMap.keys())
      .sort((a, b) => a - b)
      .forEach((trkKey) => {
        const events = tracksMap.get(trkKey);
        if (events) encodedTracks.push(encodeTrack(events));
      });

    // Header global MThd (Format 1)
    const totalTracks = encodedTracks.length;
    const mthd = new Uint8Array([
      0x4d,
      0x54,
      0x68,
      0x64, // "MThd"
      0x00,
      0x00,
      0x00,
      0x06, // Longueur 6
      0x00,
      0x01, // Format 1
      (totalTracks >> 8) & 0xff,
      totalTracks & 0xff,
      (PPQ >> 8) & 0xff,
      PPQ & 0xff,
    ]);

    // Assemblage final du fichier binaire
    let totalByteLength = mthd.length;
    encodedTracks.forEach((t) => (totalByteLength += t.length));
    const finalBuffer = new Uint8Array(totalByteLength);
    finalBuffer.set(mthd, 0);
    let offset = mthd.length;
    encodedTracks.forEach((t) => {
      finalBuffer.set(t, offset);
      offset += t.length;
    });

    return new Blob([finalBuffer], { type: "audio/midi" });
  },
};
