diagramme d'activité

```mermaid

flowchart TB
    %% Couloir 1 : Utilisateur
    subgraph LaneUser["Utilisateur"]
        direction TB
        U_Start(["Début"])
        U_Choice{"Charger Démo Rubato\nou importer un .mid/.midi ?"}
        U_Demo["Cliquer sur Démo Rubato\n(valse rubato préchargée)"]
        U_Import["Glisser-déposer ou choisir\nun fichier .mid / .midi"]
        U_Listen["Lire / Mettre en pause\n& activer le métronome"]
        U_Slow["Choisir la vitesse\n(1x, 1/2, 1/4)"]
        U_EditChoice{"Action sur la\ngrille rythmique ?"}
        U_MarkBeat["Marquer un temps\n(Outil [2] ou touche T)"]
        U_MarkBar["Définir un début de mesure\n(Outil [3] ou touche M)"]
        U_DragDel["Glisser un repère [1]\nou supprimer (clic droit / Suppr)"]
        U_Quantize["Quantifier les attaques\n(grille droite ou triolet)"]
        U_Undo["Annuler la dernière édition\n(Ctrl+Z / Cmd+Z)"]
        U_Notation["Survoler la grille\npour lire l'aperçu de 2 mesures"]
        U_More{"Continuer l'ajustement\nou exporter le MIDI ?"}
        U_ExportClick["Cliquer sur Exporter MIDI"]
        U_End(["Fin (fichier .mid téléchargé)"])
    end

    %% Couloir 2 : Piano Roll & État Beat Map (Canvas / JS)
    subgraph LaneState["Piano Roll & État Beat Map (Canvas / JS)"]
        direction TB
        S_LoadDemo["Charger la valse Démo Rubato\n(notes & temps absolus en s)"]
        S_Parse["Analyser le binaire MIDI\n(pistes, notes en secondes)"]
        S_RenderRoll["Afficher le Piano Roll\nsur Canvas (clavier, règle, notes)"]
        S_SnapCheck{"Magnétisme (Snap)\nsur notes actif ?"}
        S_SnapPos["Aligner l'instant (s)\nsur l'attaque de note proche"]
        S_RawPos["Conserver l'instant (s)\nexact (clic ou tap tempo)"]
        S_UpdateMarker["Ajouter / déplacer / supprimer\nle repère (Temps ou Mesure)"]
        S_RecalcGrid["Recalculer tempos locaux (BPM),\nmesures et lignes verticales"]
        S_RefreshCanvas["Redessiner Canvas & repères\n(mesures / temps)"]
        S_Quantize["Convertir temps -> temps musical,\narrondir à la subdivision, reconvertir"]
        S_History["Historique borné à 100 étapes\n(notes & marqueurs)"]
        S_Notation["Afficher les 2 portées piano\n(sol/fa) et la tonalité inférée"]
        S_BuildSMF["Générer MIDI Format 1\n(piste Conductor SetTempo /\nTimeSignature + ticks)"]
    end

    %% Couloir 3 : Web Audio API & Fichiers Locaux (Navigateur)
    subgraph LaneBrowser["Web Audio API & Fichiers Locaux"]
        direction TB
        B_ReadFile["Lire l'ArrayBuffer local\n(aucun appel serveur)"]
        B_AudioOut["Jouer notes polyphoniques +\nclics métronome (mesure / temps)"]
        B_Download["Déclencher le téléchargement\ndu Blob .mid dans le navigateur"]
    end

    %% Flux principal
    U_Start --> U_Choice
    U_Choice -->|"Démo"| U_Demo --> S_LoadDemo --> S_RenderRoll
    U_Choice -->|"Fichier local"| U_Import --> B_ReadFile --> S_Parse --> S_RenderRoll

    S_RenderRoll --> U_Listen
    U_Listen <--> B_AudioOut
    U_Listen --> U_Slow --> B_AudioOut
    U_Listen --> U_EditChoice

    U_EditChoice -->|"Temps (clic / T)"| U_MarkBeat --> S_SnapCheck
    U_EditChoice -->|"Mesure (clic / M)"| U_MarkBar --> S_SnapCheck
    U_EditChoice -->|"Ajuster / Effacer"| U_DragDel --> S_UpdateMarker
    U_EditChoice -->|"Quantifier"| U_Quantize --> S_Quantize
    U_EditChoice -->|"Annuler"| U_Undo --> S_History
    U_Notation --> S_Notation

    S_SnapCheck -->|"Oui"| S_SnapPos --> S_UpdateMarker
    S_SnapCheck -->|"Non"| S_RawPos --> S_UpdateMarker

    S_UpdateMarker --> S_RecalcGrid --> S_RefreshCanvas --> U_More
    S_UpdateMarker --> S_History
    S_Quantize --> S_History --> S_RefreshCanvas
    S_RefreshCanvas --> S_Notation
    S_History --> S_RefreshCanvas
    U_More -->|"Continuer l'édition"| U_EditChoice
    U_More -->|"Exporter"| U_ExportClick --> S_BuildSMF --> B_Download --> U_End
```

diagramme composant

```mermaid
flowchart TB
    subgraph Browser["Environnement Navigateur (100% Client — Sans Serveur)"]
        direction TB

        subgraph DOM["Couche HTML & Styles (DOM)"]
            HTML["index.html / styles.css\n• Barre de transport, vitesse, boucle, suivi, mute notes\n• Import / Démo Rubato / Export / Annuler / Rétablir / Subdiviser\n• Raccourcis (1/2/3, T, M, L, Espace, Flèches, Suppr, Ctrl+Z/Y)\n• Piano Roll, clavier latéral & aperçu de portée"]
        end

        subgraph JS["Modules TypeScript (Côté Client)"]
            direction LR

            subgraph UIMod["Module UI & Contrôleurs"]
                Ctrl["BeatMapperApp\n• Cache DOM unique & orchestration\n• Import / export MIDI & quantification\n• Boucle [L] & garde beforeunload"]
                Input["CanvasInteractionController\n• Souris, molette, clavier & scrub règle\n• Sélection de plage, glisser-déposer, nudging"]
                PianoUI["PianoRollRenderer\n• DPR, coordonnées X/Y & zone de boucle\n• Passe unifiée grille/règle (MarkerDisplayItem)"]
                NotationUI["NotationPreviewController\n• Cache de signature & rendu lazy si visible\n• Grand système piano (sol/fa) via VexFlow"]
                Playback["PlaybackController\n• Boucle RAF, lookahead & recherche binaire\n• Suivi tête de lecture & boucle"]
            end

            subgraph CoreMod["Module Métier (Beat Mapping)"]
                Model["MarkerTimelineModel & marker-geometry\n• Marqueurs, sélection, subdivision & nudging\n• Calcul BPM / mesures partagé"]
                Theory["music-theory.ts\n• Intervalles précalculés & quantification\n• Tonalité inférée & fenêtres de mesures"]
                History["EditHistory\n• Snapshots structurels (sans JSON)\n• Undo / Redo jusqu'à 100 états"]
            end

            subgraph CodecMod["Module Binaire MIDI"]
                MidiEngine["MidiBinaryEngine (Format 1)\n• Parsing binaire borné (.mid / .midi)\n• Export Conductor avec dénominateur choisi\n• Création Blob pour téléchargement"]
            end

            subgraph AudioMod["Module Audio Temps Réel"]
                AudioEngine["WebAudioMidiPlayer\n• Synthétiseur polyphonique (mute possible)\n• Métronome synchronisé par ID (volume réglable)\n• Vitesse 1x / 1/2 / 1/4"]
            end
        end

        subgraph CanvasLayer["Rendu Graphique HTML5"]
            Canvas["&lt;canvas id='pianoRollCanvas'&gt;\n• Calque 1 : Grille notes (C1–C8) & altérations\n• Calque 2 : Rectangles de notes MIDI\n• Calque 3 : Lignes Mesures (pleines) & Temps\n• Calque 4 : Tête de lecture (playhead)"]
            NotationCanvas["VexFlow SVG notationPreviewScore\n• Deux mesures au pointeur sur portée de piano (sol/fa)\n• Numérateur déduit des marqueurs, dénominateur sélectionnable\n• Rythmes, silences, accords, triolets et liaisons\n• Quantification d'affichage seule, armure partagée"]
        end

        subgraph NativeAPIs["APIs Natives du Navigateur"]
            FileAPI["File / FileReader & Blob API\n(Lecture & téléchargement locaux)"]
            WebAudioAPI["Web Audio API\n(AudioContext, oscillateurs / scheduler)"]
        end
    end

    %% Liaisons HTML <-> JS
    HTML <-->|"Événements DOM, clics,\nclavier, drag & drop"| Ctrl
    HTML -->|"Héberge l'élément"| Canvas
    HTML -->|"Héberge l'aperçu"| NotationCanvas

    %% Liaisons entre modules JS
    Ctrl -->|"Délègue entrées souris/clavier"| Input
    Input -->|"Scrub / boucle / outils"| Playback
    Input -->|"Éditions & sélection"| Model
    Ctrl -->|"Ajoute / déplace / supprime repères\n& déclenche recalcul"| Model
    Ctrl -->|"Lance / met en pause / positionne"| Playback
    Playback -->|"Programme notes & clics (lookahead)"| AudioEngine
    Ctrl -->|"Demande import / export"| MidiEngine
    Model -->|"Capture / restaure Undo & Redo"| History
    Ctrl -->|"Mappe les attaques sur la grille"| Theory

    Model -->|"Fournit notes, grille & BPM\npar segment"| PianoUI
    Model -->|"Fournit les notes de 2 mesures\nau pointeur"| NotationUI
    Model -->|"Fournit repères temps/mesures\npour le métronome"| AudioEngine
    Model -->|"Fournit tempo map & ticks\npour l'encodage SMF"| MidiEngine

    PianoUI -->|"Dessine les calques &\nhit-testing souris"| Canvas
    NotationUI -->|"Dessine portée, notes & armure"| NotationCanvas
    AudioEngine -.->|"Synchronise la position\nde lecture (secondes)"| PianoUI

    %% Liaisons JS <-> APIs Navigateur
    MidiEngine <-->|"ArrayBuffer / Blob\n(zéro appel réseau)"| FileAPI
    AudioEngine <-->|"Génération audio\nen temps réel"| WebAudioAPI
```

cas d'usage

```mermaid
flowchart LR
    %% Acteurs
    User(["Utilisateur"])
    WebAudio(["Web Audio API\n(Synthétiseur & Métronome)"])
    BrowserFS(["Système de fichiers\nNavigateur"])

    %% Système
    subgraph App["MIDI Beat Mapper Studio (100% Navigateur)"]
        direction TB

        %% Import & Visualisation
        UC_Demo("Charger le morceau\nDémo Rubato")
        UC_Import("Importer un fichier MIDI\n(.mid / .midi)")
        UC_View("Visualiser le Piano Roll\net les notes MIDI")
        UC_Zoom("Naviguer, zoomer\net défiler la grille")

        %% Lecture & Écoute
        UC_Play("Lire / Mettre en pause\nla lecture MIDI")
        UC_Slow("Choisir vitesse normale,\n1/2 ou 1/4")
        UC_Metro("Activer / Désactiver\nle métronome synchronisé")
        UC_Synth("Jouer l'aperçu audio\n(notes + clics de grille)")
        UC_Notation("Prévisualiser les 2 mesures\nsous le curseur")

        %% Beat Mapping manuel
        UC_AddBeat("Marquer manuellement\nun temps (outil / touche T)")
        UC_AddBar("Définir / Redéfinir un\ndébut de mesure (outil / touche M)")
        UC_Snap("Activer le magnétisme\nsur les notes (Snap)")
        UC_Move("Déplacer un marqueur\npar glisser-déposer")
        UC_Delete("Supprimer un marqueur\n(clic droit / Suppr)")
        UC_Recalc("Recalculer dynamiquement\nla Tempo Map et les mesures")
        UC_Quantize("Quantifier les attaques\n(droite ou triolet)")
        UC_Undo("Annuler l'édition\n(Ctrl+Z / Cmd+Z)")

        %% Export
        UC_Export("Télécharger le fichier\nMIDI remappé (Format 1)")
    end

    %% Relations Acteur -> Cas d'utilisation
    User --- UC_Demo
    User --- UC_Import
    User --- UC_View
    User --- UC_Zoom
    User --- UC_Play
    User --- UC_Slow
    User --- UC_Metro
    User --- UC_Notation
    User --- UC_AddBeat
    User --- UC_AddBar
    User --- UC_Snap
    User --- UC_Move
    User --- UC_Delete
    User --- UC_Quantize
    User --- UC_Undo
    User --- UC_Export

    %% Relations Système externe
    UC_Synth --- WebAudio
    UC_Import --- BrowserFS
    UC_Export --- BrowserFS

    %% Relations Include / Extend
    UC_Import -.->|"&laquo;include&raquo;"| UC_View
    UC_Demo -.->|"&laquo;include&raquo;"| UC_View
    UC_Play -.->|"&laquo;include&raquo;"| UC_Synth
    UC_Slow -.->|"&laquo;extend&raquo;"| UC_Synth
    UC_Metro -.->|"&laquo;extend&raquo;"| UC_Synth
    UC_Notation -.->|"&laquo;include&raquo;"| UC_View

    UC_AddBeat -.->|"&laquo;extend&raquo;"| UC_Snap
    UC_AddBar -.->|"&laquo;extend&raquo;"| UC_Snap
    UC_AddBeat -.->|"&laquo;include&raquo;"| UC_Recalc
    UC_AddBar -.->|"&laquo;include&raquo;"| UC_Recalc
    UC_Move -.->|"&laquo;include&raquo;"| UC_Recalc
    UC_Delete -.->|"&laquo;include&raquo;"| UC_Recalc
    UC_Quantize -->|"snapshot annulable"| UC_Undo
    UC_Undo -.->|"&laquo;include&raquo;"| UC_Recalc

    UC_Export -.->|"&laquo;include&raquo;"| UC_Recalc
```
