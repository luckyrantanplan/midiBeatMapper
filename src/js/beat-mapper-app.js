    class BeatMapperApp {
        constructor() {
            this.canvas = document.getElementById('pianoRollCanvas');
            this.ctx = this.canvas.getContext('2d');
            this.player = new WebAudioMidiPlayer();

            // Données MIDI chargées
            this.midiData = null;
            this.fileName = 'demo_valse_rubato.mid';

            // Marqueurs de grille définis par l'utilisateur : [{ id, time, type: 'bar' | 'beat' }]
            this.markers = [];
            this.selectedMarkerId = null;
            this.hoveredMarkerId = null;
            this.draggingMarkerId = null;

            // Outil actif : 'select' | 'beat' | 'bar'
            this.activeTool = 'beat';

            // Paramètres d'affichage et de caméra du Piano Roll
            this.pianoWidth = 58;
            this.rulerHeight = 42;
            this.pixelsPerSecond = 115; // Zoom horizontal
            this.noteHeight = 12;       // Zoom vertical
            this.scrollX = 0;           // En secondes
            this.scrollY = 42;          // Note MIDI la plus haute affichée (vers le bas = notes graves)
            this.minPitch = 21;         // A0
            this.maxPitch = 108;        // C8
            this.topPitch = 88;         // E6 en haut de la vue initiale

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

        showToast(message, type = 'info') {
            const container = document.getElementById('toastContainer');
            const toast = document.createElement('div');
            const colors = {
                info: 'bg-slate-800 border-blue-500 text-slate-100',
                success: 'bg-emerald-950/90 border-emerald-500 text-emerald-200',
                warning: 'bg-amber-950/90 border-amber-500 text-amber-200',
                error: 'bg-rose-950/90 border-rose-500 text-rose-200'
            };
            toast.className = `px-3.5 py-2 rounded-lg border text-xs font-medium shadow-xl transition-all duration-300 ${colors[type] || colors.info}`;
            toast.textContent = message;
            container.appendChild(toast);
            setTimeout(() => {
                toast.style.opacity = '0';
                toast.style.transform = 'translateY(8px)';
                setTimeout(() => toast.remove(), 300);
            }, 3200);
        }

        /**
         * Charge le morceau de démonstration et place une grille initiale
         */
        loadDemo() {
            this.stopPlayback();
            this.midiData = createDemoRubatoMidi();
            this.fileName = 'valse_rubato_demo.mid';
            document.getElementById('fileNameDisplay').textContent = this.fileName;
            this.generateMarkersFromOriginalMidi();
            this.centerViewOnNotes();
            this.updateStats();
            this.showToast("Morceau de démonstration chargé. Déplacez ou ajoutez des repères sur les notes !", "info");
        }

        /**
         * Charge un fichier MIDI importé par l'utilisateur
         */
        async handleFileUpload(file) {
            if (!file) return;
            try {
                this.stopPlayback();
                const buffer = await file.arrayBuffer();
                const parsed = MidiBinaryEngine.parse(buffer);
                this.midiData = parsed;
                this.fileName = file.name;
                document.getElementById('fileNameDisplay').textContent = file.name;

                this.generateMarkersFromOriginalMidi();
                this.centerViewOnNotes();
                this.updateStats();
                this.showToast(`Fichier "${file.name}" importé (${parsed.notes.length} notes).`, "success");
            } catch (err) {
                console.error(err);
                this.showToast(`Erreur de lecture MIDI : ${err.message}`, "error");
            }
        }

        /**
         * Génère les marqueurs de temps et mesures à partir de la tempo map d'origine
         */
        generateMarkersFromOriginalMidi() {
            if (!this.midiData) return;
            this.markers = [];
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

                const isBar = (beatCounter % currentNumerator === 0);
                this.markers.push({
                    id: nextId++,
                    time: Number(t.toFixed(4)),
                    type: isBar ? 'bar' : 'beat'
                });

                const beatDuration = currentUspb / 1000000;
                t += Math.max(0.1, beatDuration);
                beatCounter++;
            }

            this.sortMarkers();
            this.updateStats();
        }

        centerViewOnNotes() {
            if (!this.midiData || this.midiData.notes.length === 0) return;
            let minP = 127, maxP = 0;
            this.midiData.notes.forEach(n => {
                if (n.pitch < minP) minP = n.pitch;
                if (n.pitch > maxP) maxP = n.pitch;
            });
            const midPitch = Math.round((minP + maxP) / 2);
            const visibleRows = Math.floor((this.canvas.height / (window.devicePixelRatio || 1) - this.rulerHeight) / this.noteHeight);
            this.topPitch = Math.min(this.maxPitch, Math.max(this.minPitch + 12, midPitch + Math.floor(visibleRows / 2)));
            this.scrollX = 0;
        }

        sortMarkers() {
            this.markers.sort((a, b) => a.time - b.time);
        }

        /**
         * Ajoute ou met à jour un marqueur à un instant donné
         */
        addMarker(timeSec, type = 'beat') {
            const clampedTime = Math.max(0, Number(timeSec.toFixed(4)));
            // Éviter les doublons trop proches (< 35ms) : si proche, on convertit le type
            const existing = this.markers.find(m => Math.abs(m.time - clampedTime) < 0.035);
            if (existing) {
                existing.type = type;
                existing.time = clampedTime;
                this.selectedMarkerId = existing.id;
            } else {
                const newMarker = {
                    id: Date.now() + Math.random(),
                    time: clampedTime,
                    type
                };
                this.markers.push(newMarker);
                this.selectedMarkerId = newMarker.id;
            }
            this.sortMarkers();
            this.updateStats();
        }

        deleteMarker(id) {
            this.markers = this.markers.filter(m => m.id !== id);
            if (this.selectedMarkerId === id) this.selectedMarkerId = null;
            if (this.hoveredMarkerId === id) this.hoveredMarkerId = null;
            this.updateStats();
        }

        /**
         * Aimante un temps (secondes) sur le début de la note MIDI la plus proche
         * si l'option "Aimant sur notes" est cochée.
         */
        snapTimeToNearestNote(rawTimeSec) {
            const snapEnabled = document.getElementById('chkSnapNotes').checked;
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
        updateStats() {
            const barsCount = this.markers.filter(m => m.type === 'bar').length;
            const beatsCount = this.markers.length;
            document.getElementById('statBars').textContent = barsCount;
            document.getElementById('statBeats').textContent = beatsCount;

            if (this.markers.length >= 2) {
                const firstT = this.markers[0].time;
                const lastT = this.markers[this.markers.length - 1].time;
                const totalSpan = lastT - firstT;
                if (totalSpan > 0.1) {
                    const avgBpm = ((this.markers.length - 1) / totalSpan) * 60;
                    document.getElementById('statBpm').textContent = `${avgBpm.toFixed(1)} BPM`;
                }
            } else {
                document.getElementById('statBpm').textContent = '-- BPM';
            }
        }

        /**
         * Calcule la position musicale courante (Mesure.Temps) à un instant T
         */
        getMusicalPositionAt(timeSec) {
            if (this.markers.length === 0) return { bar: 1, beat: 1 };
            let bar = 0;
            let beatInBar = 0;

            for (let i = 0; i < this.markers.length; i++) {
                if (this.markers[i].time <= timeSec + 0.005) {
                    if (this.markers[i].type === 'bar') {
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
        togglePlayPause() {
            if (!this.midiData) return;
            if (this.player.isPlaying) {
                this.player.isPlaying = false;
                document.getElementById('iconPlay').classList.remove('hidden');
                document.getElementById('iconPause').classList.add('hidden');
                document.getElementById('labelPlayPause').textContent = 'Lecture';
            } else {
                this.player.ensureContext();
                if (this.player.playbackPosition >= this.midiData.duration) {
                    this.player.playbackPosition = 0;
                }
                this.player.resetSchedule();
                this.player.lastFrameTime = performance.now();
                this.player.isPlaying = true;
                document.getElementById('iconPlay').classList.add('hidden');
                document.getElementById('iconPause').classList.remove('hidden');
                document.getElementById('labelPlayPause').textContent = 'Pause';
            }
        }

        stopPlayback() {
            this.player.isPlaying = false;
            this.player.playbackPosition = 0;
            this.player.resetSchedule();
            document.getElementById('iconPlay').classList.remove('hidden');
            document.getElementById('iconPause').classList.add('hidden');
            document.getElementById('labelPlayPause').textContent = 'Lecture';
        }

        /**
         * Enregistre un temps ou un début de mesure en direct (Tap Tempo)
         */
        tapMarker(type = 'beat') {
            if (!this.midiData) return;
            const tapTime = this.player.isPlaying ? this.player.playbackPosition : 0;
            this.addMarker(tapTime, type);
            this.player.playMetronomeClick(type === 'bar');
        }

        /**
         * Exporte le fichier MIDI remappé et déclenche son téléchargement
         */
        exportMidiFile() {
            if (!this.midiData) {
                this.showToast("Aucun fichier MIDI à exporter.", "warning");
                return;
            }
            if (this.markers.length < 2) {
                this.showToast("Placez au moins 2 marqueurs de temps pour calculer la grille.", "warning");
                return;
            }
            try {
                const blob = MidiBinaryEngine.exportRemappedMidi(this.midiData, this.markers);
                const url = URL.createObjectURL(blob);
                const a = document.createElement('a');
                const baseName = this.fileName.replace(/\.(mid|midi)$/i, '');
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
        timeToX(timeSec) {
            return this.pianoWidth + (timeSec - this.scrollX) * this.pixelsPerSecond;
        }

        xToTime(x) {
            return Math.max(0, this.scrollX + (x - this.pianoWidth) / this.pixelsPerSecond);
        }

        pitchToY(pitch) {
            return this.rulerHeight + (this.topPitch - pitch) * this.noteHeight;
        }

        yToPitch(y) {
            return Math.round(this.topPitch - (y - this.rulerHeight) / this.noteHeight);
        }

        findMarkerAtX(x) {
            if (x < this.pianoWidth) return null;
            const hitRadius = 8; // pixels
            let closest = null;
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
        initEventListeners() {
            window.addEventListener('resize', () => this.resizeCanvas());

            // Import fichier
            document.getElementById('midiFileInput').addEventListener('change', (e) => {
                if (e.target.files.length > 0) this.handleFileUpload(e.target.files[0]);
            });

            // Drag & Drop sur toute la fenêtre
            const dropOverlay = document.getElementById('dropOverlay');
            window.addEventListener('dragover', (e) => {
                e.preventDefault();
                dropOverlay.classList.remove('hidden');
            });
            window.addEventListener('dragleave', (e) => {
                if (e.relatedTarget === null) dropOverlay.classList.add('hidden');
            });
            window.addEventListener('drop', (e) => {
                e.preventDefault();
                dropOverlay.classList.add('hidden');
                if (e.dataTransfer.files.length > 0) {
                    this.handleFileUpload(e.dataTransfer.files[0]);
                }
            });

            // Boutons barre supérieure
            document.getElementById('btnLoadDemo').addEventListener('click', () => this.loadDemo());
            document.getElementById('btnPlayPause').addEventListener('click', () => this.togglePlayPause());
            document.getElementById('btnStop').addEventListener('click', () => this.stopPlayback());
            document.getElementById('btnExportMidi').addEventListener('click', () => this.exportMidiFile());

            // Métronome toggle
            const btnMetro = document.getElementById('btnMetronome');
            btnMetro.addEventListener('click', () => {
                this.player.metronomeEnabled = !this.player.metronomeEnabled;
                if (this.player.metronomeEnabled) {
                    btnMetro.className = "px-2.5 py-1.5 rounded-lg bg-blue-600/20 border border-blue-500/50 text-blue-300 hover:bg-blue-600/30 transition flex items-center gap-1.5 text-xs font-medium";
                } else {
                    btnMetro.className = "px-2.5 py-1.5 rounded-lg bg-daw-surface border border-daw-border text-slate-400 hover:text-slate-200 transition flex items-center gap-1.5 text-xs font-medium";
                }
            });

            // Tap Tempo
            document.getElementById('btnTap').addEventListener('click', () => this.tapMarker('beat'));

            // Outils d'édition
            const setTool = (tool) => {
                this.activeTool = tool;
                document.querySelectorAll('.tool-btn').forEach(btn => {
                    btn.className = "tool-btn px-2.5 py-1 rounded-md text-xs font-medium flex items-center gap-1.5 border border-transparent text-slate-300 hover:bg-daw-panel transition";
                });
                const activeBtn = document.querySelector(`[data-tool="${tool}"]`);
                if (tool === 'select') {
                    activeBtn.className = "tool-btn px-2.5 py-1 rounded-md text-xs font-medium flex items-center gap-1.5 border border-slate-500 bg-slate-700/60 text-white transition";
                    this.canvas.style.cursor = 'default';
                } else if (tool === 'beat') {
                    activeBtn.className = "tool-btn px-2.5 py-1 rounded-md text-xs font-medium flex items-center gap-1.5 border border-blue-500 bg-blue-600/20 text-blue-300 tool-btn-active transition";
                    this.canvas.style.cursor = 'crosshair';
                } else if (tool === 'bar') {
                    activeBtn.className = "tool-btn px-2.5 py-1 rounded-md text-xs font-medium flex items-center gap-1.5 border border-amber-500 bg-amber-500/20 text-amber-300 tool-bar-active transition";
                    this.canvas.style.cursor = 'crosshair';
                }
            };

            document.getElementById('toolSelect').addEventListener('click', () => setTool('select'));
            document.getElementById('toolBeat').addEventListener('click', () => setTool('beat'));
            document.getElementById('toolBar').addEventListener('click', () => setTool('bar'));

            // Actions grille
            document.getElementById('btnAutoFromMidi').addEventListener('click', () => {
                this.generateMarkersFromOriginalMidi();
                this.showToast("Grille réinitialisée depuis le fichier MIDI d'origine.", "info");
            });

            document.getElementById('btnClearMarkers').addEventListener('click', () => {
                this.markers = [];
                this.selectedMarkerId = null;
                this.updateStats();
                this.showToast("Tous les marqueurs ont été supprimés.", "warning");
            });

            // Sliders Zoom
            document.getElementById('zoomXSlider').addEventListener('input', (e) => {
                this.pixelsPerSecond = Number(e.target.value);
            });
            document.getElementById('zoomYSlider').addEventListener('input', (e) => {
                this.noteHeight = Number(e.target.value);
            });

            // Raccourcis clavier globaux
            window.addEventListener('keydown', (e) => {
                if (e.target.tagName === 'INPUT') return;
                if (e.code === 'Space') {
                    e.preventDefault();
                    this.togglePlayPause();
                } else if (e.key === 't' || e.key === 'T') {
                    e.preventDefault();
                    this.tapMarker('beat');
                } else if (e.key === 'm' || e.key === 'M') {
                    e.preventDefault();
                    this.tapMarker('bar');
                } else if (e.key === 'Delete' || e.key === 'Backspace') {
                    if (this.selectedMarkerId !== null) {
                        this.deleteMarker(this.selectedMarkerId);
                    }
                } else if (e.key === '1') {
                    setTool('select');
                } else if (e.key === '2') {
                    setTool('beat');
                } else if (e.key === '3') {
                    setTool('bar');
                }
            });

            // --- INTERACTIONS SOURIS SUR LE CANVAS ---
            this.canvas.addEventListener('contextmenu', (e) => e.preventDefault());

            this.canvas.addEventListener('mousedown', (e) => {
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
                    this.canvas.style.cursor = 'grabbing';
                    return;
                }

                // Clic gauche dans la zone de grille / timeline
                if (e.button === 0 && x >= this.pianoWidth) {
                    // Vérifier si on clique sur un marqueur existant pour le déplacer
                    const hit = this.findMarkerAtX(x);
                    if (hit) {
                        this.selectedMarkerId = hit.id;
                        this.draggingMarkerId = hit.id;
                        this.canvas.style.cursor = 'ew-resize';
                        return;
                    }

                    // Clic dans la règle supérieure : déplacer la tête de lecture
                    if (y <= this.rulerHeight && this.activeTool === 'select') {
                        this.player.playbackPosition = this.xToTime(x);
                        this.player.resetSchedule();
                        return;
                    }

                    // Si outil 'beat' ou 'bar', créer un marqueur
                    if (this.activeTool === 'beat' || this.activeTool === 'bar') {
                        const rawTime = this.xToTime(x);
                        const snappedTime = this.snapTimeToNearestNote(rawTime);
                        this.addMarker(snappedTime, this.activeTool);
                        // Permettre un ajustement immédiat en glissant sans relâcher
                        this.draggingMarkerId = this.selectedMarkerId;
                    } else if (this.activeTool === 'select') {
                        // Déplacer la tête de lecture si clic dans la règle
                        if (y <= this.rulerHeight) {
                            this.player.playbackPosition = this.xToTime(x);
                            this.player.resetSchedule();
                        } else {
                            this.selectedMarkerId = null;
                        }
                    }
                }
            });

            window.addEventListener('mousemove', (e) => {
                const rect = this.canvas.getBoundingClientRect();
                const x = e.clientX - rect.left;
                const y = e.clientY - rect.top;
                this.mousePos = { x, y };

                const tooltip = document.getElementById('cursorTooltip');

                if (this.isPanning) {
                    const dx = x - this.panStartX;
                    const dy = y - this.panStartY;
                    this.scrollX = Math.max(0, this.panInitialScrollX - dx / this.pixelsPerSecond);
                    const pitchDelta = Math.round(dy / this.noteHeight);
                    this.topPitch = Math.max(this.minPitch + 12, Math.min(this.maxPitch, this.panInitialTopPitch + pitchDelta));
                    return;
                }

                if (this.draggingMarkerId !== null) {
                    const marker = this.markers.find(m => m.id === this.draggingMarkerId);
                    if (marker) {
                        const rawTime = this.xToTime(x);
                        marker.time = Number(this.snapTimeToNearestNote(rawTime).toFixed(4));
                        this.sortMarkers();
                        this.updateStats();

                        tooltip.classList.remove('hidden');
                        tooltip.style.left = `${Math.min(rect.width - 90, Math.max(65, x + 12))}px`;
                        tooltip.style.top = `${Math.max(50, y - 24)}px`;
                        tooltip.textContent = `${marker.time.toFixed(3)}s`;
                    }
                    return;
                }

                // Survol normal
                if (x >= this.pianoWidth && x <= rect.width && y >= 0 && y <= rect.height) {
                    const hit = this.findMarkerAtX(x);
                    this.hoveredMarkerId = hit ? hit.id : null;
                    if (hit) {
                        this.canvas.style.cursor = 'ew-resize';
                    } else {
                        this.canvas.style.cursor = this.activeTool === 'select' ? 'default' : 'crosshair';
                    }

                    const hoverTime = this.snapTimeToNearestNote(this.xToTime(x));
                    tooltip.classList.remove('hidden');
                    tooltip.style.left = `${Math.min(rect.width - 90, Math.max(65, x + 12))}px`;
                    tooltip.style.top = `${Math.max(50, y - 24)}px`;
                    tooltip.textContent = `${hoverTime.toFixed(3)}s`;
                } else {
                    this.hoveredMarkerId = null;
                    tooltip.classList.add('hidden');
                }
            });

            window.addEventListener('mouseup', () => {
                if (this.isPanning) {
                    this.isPanning = false;
                    this.canvas.style.cursor = this.activeTool === 'select' ? 'default' : 'crosshair';
                }
                if (this.draggingMarkerId !== null) {
                    this.draggingMarkerId = null;
                    this.canvas.style.cursor = this.activeTool === 'select' ? 'default' : 'crosshair';
                }
            });

            // Molette : défilement vertical, horizontal (Shift) ou Zoom (Ctrl/Cmd)
            this.canvas.addEventListener('wheel', (e) => {
                e.preventDefault();
                if (e.ctrlKey || e.metaKey) {
                    // Zoom horizontal centré sur la souris
                    const rect = this.canvas.getBoundingClientRect();
                    const mouseX = e.clientX - rect.left;
                    const timeAtMouse = this.xToTime(mouseX);

                    const zoomFactor = e.deltaY < 0 ? 1.15 : 0.87;
                    this.pixelsPerSecond = Math.max(30, Math.min(450, this.pixelsPerSecond * zoomFactor));
                    document.getElementById('zoomXSlider').value = Math.round(this.pixelsPerSecond);

                    // Maintenir le point sous la souris immobile
                    this.scrollX = Math.max(0, timeAtMouse - (mouseX - this.pianoWidth) / this.pixelsPerSecond);
                } else if (e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) {
                    // Défilement horizontal
                    const delta = e.deltaX !== 0 ? e.deltaX : e.deltaY;
                    this.scrollX = Math.max(0, this.scrollX + (delta * 0.5) / this.pixelsPerSecond);
                } else {
                    // Défilement vertical des octaves
                    const pitchStep = e.deltaY > 0 ? -2 : 2;
                    this.topPitch = Math.max(this.minPitch + 12, Math.min(this.maxPitch, this.topPitch + pitchStep));
                }
            }, { passive: false });
        }

        resizeCanvas() {
            const container = document.getElementById('workspaceContainer');
            const dpr = window.devicePixelRatio || 1;
            const rect = container.getBoundingClientRect();
            this.canvas.width = rect.width * dpr;
            this.canvas.height = rect.height * dpr;
            this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        }

        // --- BOUCLE DE RENDU ET SYNCHRONISATION AUDIO ---
        startRenderLoop() {
            const loop = (now) => {
                this.updatePlayback(now);
                this.render();
                requestAnimationFrame(loop);
            };
            requestAnimationFrame(loop);
        }

        updatePlayback(now) {
            if (!this.midiData) return;

            if (this.player.isPlaying) {
                const dt = (now - this.player.lastFrameTime) / 1000;
                this.player.lastFrameTime = now;
                const prevPos = this.player.playbackPosition;
                this.player.playbackPosition += dt;
                const currPos = this.player.playbackPosition;

                // Déclenchement des notes MIDI dans la fenêtre [prevPos, currPos]
                for (let i = 0; i < this.midiData.notes.length; i++) {
                    const note = this.midiData.notes[i];
                    if (note.startTime >= prevPos && note.startTime < currPos && !this.player.scheduledNotes.has(i)) {
                        this.player.scheduledNotes.add(i);
                        this.player.playNote(note.pitch, note.velocity, note.duration);
                    }
                }

                // Déclenchement du métronome sur les marqueurs définis par l'utilisateur
                for (let i = 0; i < this.markers.length; i++) {
                    const m = this.markers[i];
                    if (m.time >= prevPos && m.time < currPos && this.player.lastTriggeredMarkerIdx !== i) {
                        this.player.lastTriggeredMarkerIdx = i;
                        this.player.playMetronomeClick(m.type === 'bar');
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
            const mins = Math.floor(pos / 60).toString().padStart(2, '0');
            const secs = Math.floor(pos % 60).toString().padStart(2, '0');
            const hundredths = Math.floor((pos % 1) * 100).toString().padStart(2, '0');
            document.getElementById('timeDisplay').textContent = `${mins}:${secs}.${hundredths}`;

            const musPos = this.getMusicalPositionAt(pos);
            document.getElementById('barBeatDisplay').textContent = `${musPos.bar}.${musPos.beat}`;
        }

        // --- RENDU GRAPHIQUE HAUTE PRÉCISION DU PIANO ROLL ---
        render() {
            const ctx = this.ctx;
            const dpr = window.devicePixelRatio || 1;
            const width = this.canvas.width / dpr;
            const height = this.canvas.height / dpr;

            // 1. Fond principal
            ctx.fillStyle = '#121316';
            ctx.fillRect(0, 0, width, height);

            // 2. Lignes horizontales des hauteurs de notes (touches noires vs blanches)
            const blackKeys = new Set([1, 3, 6, 8, 10]);
            const visibleRows = Math.ceil((height - this.rulerHeight) / this.noteHeight) + 1;

            for (let i = 0; i < visibleRows; i++) {
                const pitch = this.topPitch - i;
                if (pitch < this.minPitch || pitch > this.maxPitch) continue;
                const y = this.pitchToY(pitch);
                const isBlack = blackKeys.has(pitch % 12);

                ctx.fillStyle = isBlack ? '#15171b' : '#191b20';
                ctx.fillRect(this.pianoWidth, y, width - this.pianoWidth, this.noteHeight);

                // Séparateur horizontal fin
                ctx.strokeStyle = (pitch % 12 === 0) ? '#2e333d' : '#1f2228';
                ctx.lineWidth = (pitch % 12 === 0) ? 1.2 : 0.7;
                ctx.beginPath();
                ctx.moveTo(this.pianoWidth, y + this.noteHeight);
                ctx.lineTo(width, y + this.noteHeight);
                ctx.stroke();
            }

            // 3. Repères temporels absolus (secondes) en arrière-plan discret
            const startSec = Math.floor(this.scrollX);
            const endSec = Math.ceil(this.scrollX + (width - this.pianoWidth) / this.pixelsPerSecond);
            ctx.strokeStyle = 'rgba(255, 255, 255, 0.03)';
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
                const viewEndTime = this.scrollX + (width - this.pianoWidth) / this.pixelsPerSecond;
                for (const note of this.midiData.notes) {
                    if (note.endTime < this.scrollX || note.startTime > viewEndTime) continue;

                    const x = Math.max(this.pianoWidth, this.timeToX(note.startTime));
                    const endX = this.timeToX(note.endTime);
                    const w = Math.max(3, endX - x);
                    const y = this.pitchToY(note.pitch) + 1;
                    const h = Math.max(3, this.noteHeight - 2);

                    if (y + h < this.rulerHeight || y > height) continue;

                    // Couleur dynamique selon la vélocité et le canal
                    const isPlayingNow = this.player.isPlaying &&
                        this.player.playbackPosition >= note.startTime &&
                        this.player.playbackPosition <= note.endTime;

                    const velRatio = 0.45 + (note.velocity / 127) * 0.55;
                    if (isPlayingNow) {
                        ctx.fillStyle = '#34d399'; // Vert émeraude brillant à la lecture
                    } else {
                        ctx.fillStyle = `rgba(56, 189, 248, ${velRatio.toFixed(2)})`;
                    }

                    // Rectangle arrondi pour la note
                    ctx.beginPath();
                    ctx.roundRect(x, y, w, h, 3);
                    ctx.fill();

                    // Bordure d'attaque nette (début de note) pour faciliter le calage rythmique
                    ctx.fillStyle = isPlayingNow ? '#ffffff' : '#bae6fd';
                    ctx.fillRect(x, y, Math.min(2.5, w), h);
                }
            }

            // 5. Dessin des Marqueurs de Temps (Beat) et Débuts de Mesure (Bar)
            let barNumber = 0;
            let beatInBar = 0;

            for (let i = 0; i < this.markers.length; i++) {
                const m = this.markers[i];
                if (m.type === 'bar') {
                    barNumber++;
                    beatInBar = 1;
                } else {
                    if (barNumber === 0) barNumber = 1;
                    beatInBar++;
                }

                const x = this.timeToX(m.time);
                if (x < this.pianoWidth - 10 || x > width + 10) continue;

                const isSelected = (m.id === this.selectedMarkerId);
                const isHovered = (m.id === this.hoveredMarkerId);
                const isBar = (m.type === 'bar');

                // Ligne verticale sur toute la hauteur de la grille
                ctx.beginPath();
                if (isBar) {
                    ctx.strokeStyle = isSelected ? '#ffffff' : (isHovered ? '#fcd34d' : '#f59e0b');
                    ctx.lineWidth = isSelected || isHovered ? 3 : 2.2;
                    ctx.setLineDash([]);
                } else {
                    ctx.strokeStyle = isSelected ? '#ffffff' : (isHovered ? '#93c5fd' : 'rgba(59, 130, 246, 0.65)');
                    ctx.lineWidth = isSelected || isHovered ? 2.2 : 1.2;
                    ctx.setLineDash([4, 3]);
                }
                ctx.moveTo(x, this.rulerHeight);
                ctx.lineTo(x, height);
                ctx.stroke();
                ctx.setLineDash([]);

                // Calcul du BPM instantané du segment suivant
                let segmentBpmText = '';
                if (i < this.markers.length - 1) {
                    const dt = this.markers[i + 1].time - m.time;
                    if (dt > 0.05) {
                        const bpm = Math.round(60 / dt);
                        segmentBpmText = `${bpm}`;
                    }
                }

                // Étiquette dans la règle supérieure
                if (isBar) {
                    // Badge de mesure ambre
                    ctx.fillStyle = isSelected ? '#ffffff' : '#f59e0b';
                    ctx.beginPath();
                    ctx.roundRect(x - 1, 4, 34, 18, 4);
                    ctx.fill();

                    ctx.fillStyle = '#121316';
                    ctx.font = 'bold 11px "JetBrains Mono", monospace';
                    ctx.fillText(`M${barNumber}`, x + 3, 17);

                    if (segmentBpmText && this.pixelsPerSecond > 65) {
                        ctx.fillStyle = '#fbbf24';
                        ctx.font = '10px "JetBrains Mono", monospace';
                        ctx.fillText(`${segmentBpmText}bpm`, x + 3, 35);
                    }
                } else {
                    // Petit triangle/repère de temps bleu
                    ctx.fillStyle = isSelected ? '#ffffff' : '#3b82f6';
                    ctx.beginPath();
                    ctx.moveTo(x - 4, this.rulerHeight - 10);
                    ctx.lineTo(x + 4, this.rulerHeight - 10);
                    ctx.lineTo(x, this.rulerHeight - 2);
                    ctx.closePath();
                    ctx.fill();

                    if (this.pixelsPerSecond > 85) {
                        ctx.fillStyle = '#60a5fa';
                        ctx.font = '10px "JetBrains Mono", monospace';
                        ctx.fillText(`${barNumber}.${beatInBar}`, x + 3, 28);
                    }
                }
            }

            // 6. Prévisualisation du curseur d'outil avant clic
            if (this.mousePos.x >= this.pianoWidth && this.hoveredMarkerId === null && this.draggingMarkerId === null && this.activeTool !== 'select') {
                const snapTime = this.snapTimeToNearestNote(this.xToTime(this.mousePos.x));
                const ghostX = this.timeToX(snapTime);

                ctx.strokeStyle = this.activeTool === 'bar' ? 'rgba(245, 158, 11, 0.45)' : 'rgba(59, 130, 246, 0.45)';
                ctx.lineWidth = this.activeTool === 'bar' ? 2 : 1.5;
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
                ctx.strokeStyle = '#10b981';
                ctx.lineWidth = 2;
                ctx.beginPath();
                ctx.moveTo(playX, 0);
                ctx.lineTo(playX, height);
                ctx.stroke();

                // Chapeau de la tête de lecture
                ctx.fillStyle = '#10b981';
                ctx.beginPath();
                ctx.moveTo(playX - 6, 0);
                ctx.lineTo(playX + 6, 0);
                ctx.lineTo(playX, 9);
                ctx.closePath();
                ctx.fill();
            }

            // 8. Règle supérieure (masque le haut des notes lors du défilement vertical)
            ctx.fillStyle = 'rgba(26, 28, 32, 0.88)';
            ctx.fillRect(this.pianoWidth, 0, width - this.pianoWidth, this.rulerHeight);
            ctx.strokeStyle = '#2e323b';
            ctx.lineWidth = 1;
            ctx.beginPath();
            ctx.moveTo(this.pianoWidth, this.rulerHeight);
            ctx.lineTo(width, this.rulerHeight);
            ctx.stroke();

            // Redessiner les badges de mesures par-dessus le fond semi-transparent de la règle
            this.renderRulerMarkersOverlay(ctx, width);

            // 9. Clavier de Piano Latéral (Axe Y)
            this.renderPianoKeyboard(ctx, height);
        }

        renderRulerMarkersOverlay(ctx, width) {
            let barNumber = 0;
            let beatInBar = 0;

            for (let i = 0; i < this.markers.length; i++) {
                const m = this.markers[i];
                if (m.type === 'bar') {
                    barNumber++;
                    beatInBar = 1;
                } else {
                    if (barNumber === 0) barNumber = 1;
                    beatInBar++;
                }

                const x = this.timeToX(m.time);
                if (x < this.pianoWidth - 10 || x > width + 10) continue;

                const isSelected = (m.id === this.selectedMarkerId);
                const isBar = (m.type === 'bar');

                let segmentBpmText = '';
                if (i < this.markers.length - 1) {
                    const dt = this.markers[i + 1].time - m.time;
                    if (dt > 0.05) segmentBpmText = `${Math.round(60 / dt)}`;
                }

                if (isBar) {
                    ctx.fillStyle = isSelected ? '#ffffff' : '#f59e0b';
                    ctx.beginPath();
                    ctx.roundRect(x - 1, 4, 34, 17, 4);
                    ctx.fill();

                    ctx.fillStyle = '#121316';
                    ctx.font = 'bold 11px "JetBrains Mono", monospace';
                    ctx.fillText(`M${barNumber}`, x + 3, 16);

                    if (segmentBpmText && this.pixelsPerSecond > 60) {
                        ctx.fillStyle = '#fbbf24';
                        ctx.font = '10px "JetBrains Mono", monospace';
                        ctx.fillText(`${segmentBpmText}`, x + 3, 34);
                    }
                } else {
                    ctx.fillStyle = isSelected ? '#ffffff' : '#3b82f6';
                    ctx.beginPath();
                    ctx.moveTo(x - 4, this.rulerHeight - 9);
                    ctx.lineTo(x + 4, this.rulerHeight - 9);
                    ctx.lineTo(x, this.rulerHeight - 1);
                    ctx.closePath();
                    ctx.fill();

                    if (this.pixelsPerSecond > 80) {
                        ctx.fillStyle = '#93c5fd';
                        ctx.font = '10px "JetBrains Mono", monospace';
                        ctx.fillText(`${barNumber}.${beatInBar}`, x + 3, 27);
                    }
                }
            }
        }

        renderPianoKeyboard(ctx, height) {
            const blackKeys = new Set([1, 3, 6, 8, 10]);
            const noteNames = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
            const visibleRows = Math.ceil((height - this.rulerHeight) / this.noteHeight) + 1;

            // Fond du coin supérieur gauche
            ctx.fillStyle = '#1a1c20';
            ctx.fillRect(0, 0, this.pianoWidth, this.rulerHeight);
            ctx.fillStyle = '#64748b';
            ctx.font = '600 10px "Inter", sans-serif';
            ctx.fillText('NOTES', 11, 25);

            for (let i = 0; i < visibleRows; i++) {
                const pitch = this.topPitch - i;
                if (pitch < this.minPitch || pitch > this.maxPitch) continue;

                const y = this.pitchToY(pitch);
                const semitone = pitch % 12;
                const isBlack = blackKeys.has(semitone);

                // Touche blanche de base
                ctx.fillStyle = isBlack ? '#1e2025' : '#cbd5e1';
                ctx.fillRect(0, y, this.pianoWidth, this.noteHeight);

                // Touche noire superposée
                if (isBlack) {
                    ctx.fillStyle = '#0f1013';
                    ctx.fillRect(0, y + 1, this.pianoWidth * 0.65, this.noteHeight - 2);
                }

                // Bordure inférieure
                ctx.strokeStyle = '#334155';
                ctx.lineWidth = 0.6;
                ctx.beginPath();
                ctx.moveTo(0, y + this.noteHeight);
                ctx.lineTo(this.pianoWidth, y + this.noteHeight);
                ctx.stroke();

                // Indication d'octave sur chaque Do (C)
                if (semitone === 0 && this.noteHeight >= 9) {
                    const octave = Math.floor(pitch / 12) - 1;
                    ctx.fillStyle = '#0f172a';
                    ctx.font = 'bold 9px "JetBrains Mono", monospace';
                    ctx.fillText(`C${octave}`, this.pianoWidth - 22, y + this.noteHeight - 2);
                }
            }

            // Séparateur vertical droit du clavier
            ctx.strokeStyle = '#2e323b';
            ctx.lineWidth = 1.5;
            ctx.beginPath();
            ctx.moveTo(this.pianoWidth, 0);
            ctx.lineTo(this.pianoWidth, height);
            ctx.stroke();
        }
    }

    // Initialisation au chargement complet de la page
    window.addEventListener('DOMContentLoaded', () => {
        window.app = new BeatMapperApp();
    });
