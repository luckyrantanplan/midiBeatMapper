    function createDemoRubatoMidi() {
        const notes = [];
        // Progression d'accords en La mineur / Fa majeur / Do majeur / Mi7 (3/4 Valse rubato)
        const chords = [
            { bass: 45, chord: [57, 60, 64], melody: [72, 71, 69] }, // Am
            { bass: 41, chord: [53, 57, 60], melody: [69, 67, 65] }, // F
            { bass: 48, chord: [55, 60, 64], melody: [67, 64, 60] }, // C
            { bass: 40, chord: [52, 56, 62], melody: [64, 68, 71] }, // E7
            { bass: 45, chord: [57, 60, 64], melody: [72, 74, 76] }, // Am
            { bass: 50, chord: [53, 57, 62], melody: [77, 76, 74] }, // Dm
            { bass: 40, chord: [52, 56, 62], melody: [71, 68, 64] }, // E7
            { bass: 45, chord: [57, 60, 64], melody: [69, 69, 69] }  // Am final
        ];

        // Durées réelles irrégulières (rubato humain) des 24 temps (8 mesures de 3 temps)
        const rubatoBeatDurations = [
            0.58, 0.50, 0.48, // Mesure 1 (démarrage posé)
            0.46, 0.45, 0.47, // Mesure 2 (accélération)
            0.44, 0.43, 0.46, // Mesure 3 (fluide)
            0.52, 0.56, 0.64, // Mesure 4 (ritardando sur E7)
            0.54, 0.47, 0.45, // Mesure 5 (a tempo)
            0.44, 0.44, 0.48, // Mesure 6
            0.55, 0.62, 0.72, // Mesure 7 (grand ralenti expressif)
            0.65, 0.65, 0.80  // Mesure 8 (accord final)
        ];

        let currentTime = 0.25; // Démarre à 0.25s pour montrer le calage du premier temps
        let beatIdx = 0;

        chords.forEach((barData, barIndex) => {
            for (let b = 0; b < 3; b++) {
                const dur = rubatoBeatDurations[beatIdx++];
                // Basse sur le 1er temps
                if (b === 0) {
                    notes.push({
                        pitch: barData.bass,
                        velocity: 92,
                        channel: 0,
                        track: 0,
                        startTime: currentTime,
                        endTime: currentTime + dur * 2.6,
                        duration: dur * 2.6
                    });
                } else {
                    // Accords d'accompagnement sur temps 2 et 3
                    barData.chord.forEach(p => {
                        notes.push({
                            pitch: p,
                            velocity: 68,
                            channel: 0,
                            track: 0,
                            startTime: currentTime + (Math.random() * 0.01),
                            endTime: currentTime + dur * 0.85,
                            duration: dur * 0.85
                        });
                    });
                }

                // Mélodie expressive
                const melPitch = barData.melody[b];
                notes.push({
                    pitch: melPitch,
                    velocity: b === 0 ? 102 : 84,
                    channel: 0,
                    track: 0,
                    startTime: currentTime,
                    endTime: currentTime + dur * 0.92,
                    duration: dur * 0.92
                });

                currentTime += dur;
            }
        });

        notes.sort((a, b) => a.startTime - b.startTime);

        // Grille initiale volontairement fixe à 120 BPM (décalée par rapport au rubato)
        // pour que l'utilisateur voie immédiatement le décalage et puisse le corriger !
        const originalTempos = [{ time: 0, uspb: 500000, tick: 0 }];
        const originalTimeSigs = [{ time: 0, numerator: 3, denominator: 4, tick: 0 }];

        return {
            ppq: 480,
            notes,
            nonNoteEvents: [],
            duration: currentTime + 1.0,
            originalTempos,
            originalTimeSigs
        };
    }

