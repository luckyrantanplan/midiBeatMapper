import { getNotationWindow, VALID_DENOMINATORS } from "./music-theory.ts";
import {
  buildNotationPreviewData,
  renderNotationPreview as drawNotationPreview,
} from "./notation-preview.ts";
import type { BeatMarker, MidiData } from "./types.ts";

export interface NotationPreviewElements {
  panel: HTMLElement;
  score: HTMLDivElement;
  keyLabel: HTMLElement;
  denominatorSelect: HTMLSelectElement;
  quantizeGridSelect: HTMLSelectElement;
}

export class NotationPreviewController {
  private renderSignature: string | null = null;
  private isPanelVisible = false;
  private readonly elements: NotationPreviewElements;

  constructor(elements: NotationPreviewElements) {
    this.elements = elements;
  }

  invalidate(): void {
    this.renderSignature = null;
  }

  setPanelVisible(visible: boolean): void {
    this.isPanelVisible = visible;
    if (visible) {
      this.elements.panel.classList.remove("hidden");
    } else {
      this.elements.panel.classList.add("hidden");
    }
  }

  syncDenominatorFromMidi(midiData: MidiData | null): void {
    const importedDenominator = midiData?.originalTimeSigs[0]?.denominator;
    const denominator =
      importedDenominator !== undefined &&
      VALID_DENOMINATORS.has(importedDenominator)
        ? importedDenominator
        : 4;
    this.elements.denominatorSelect.value = String(denominator);
    this.invalidate();
  }

  getDenominator(): number {
    return Number(this.elements.denominatorSelect.value);
  }

  getSubdivisionsPerBeat(): number {
    return Number(this.elements.quantizeGridSelect.value);
  }

  render(
    midiData: MidiData | null,
    markers: BeatMarker[],
    cursorTime: number,
  ): void {
    if (!this.isPanelVisible) return;
    const window = getNotationWindow(markers, cursorTime);
    const denominator = this.getDenominator();
    const subdivisionsPerBeat = this.getSubdivisionsPerBeat();
    const signature = [
      window?.startTime ?? "no-window",
      window?.endTime ?? "",
      denominator,
      subdivisionsPerBeat,
    ].join(":");

    if (signature === this.renderSignature) return;
    this.renderSignature = signature;

    const container = this.elements.score;
    container.replaceChildren();
    this.elements.keyLabel.textContent = "";

    if (!midiData) {
      container.textContent =
        "Chargez un fichier MIDI pour afficher les notes.";
      return;
    }

    const data = buildNotationPreviewData(
      midiData.notes,
      markers,
      cursorTime,
      denominator,
      subdivisionsPerBeat,
    );
    if (!data) {
      container.textContent =
        "Ajoutez des débuts de mesure pour afficher la partition.";
      return;
    }
    if (!data.measures.some((measure) => measure.fragments.length > 0)) {
      container.textContent = "Aucune note dans ces deux mesures.";
      return;
    }

    this.elements.keyLabel.textContent = data.keyLabel;
    try {
      drawNotationPreview(container, data);
    } catch (error) {
      console.error("Could not render the VexFlow notation preview.", error);
      container.textContent = "La partition n'a pas pu être affichée.";
    }
  }
}
