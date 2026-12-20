import type { BeatMarker } from "./types.ts";

export interface MarkerDisplayItem {
  marker: BeatMarker;
  barNumber: number;
  beatInBar: number;
  segmentBpmText: string;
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

/**
 * Derive display metadata (bar/beat numbers and following segment BPM) once per frame
 * so grid lines and ruler overlays share a single computation.
 */
export function computeMarkerDisplayItems(
  markers: BeatMarker[],
): MarkerDisplayItem[] {
  const items: MarkerDisplayItem[] = [];
  let barNumber = 0;
  let beatInBar = 0;

  for (let i = 0; i < markers.length; i++) {
    const marker = markers[i];
    if (marker.type === "bar") {
      barNumber++;
      beatInBar = 1;
    } else {
      if (barNumber === 0) barNumber = 1;
      beatInBar++;
    }

    let segmentBpmText = "";
    if (i < markers.length - 1) {
      const dt = markers[i + 1].time - marker.time;
      if (dt > 0.05) {
        segmentBpmText = Math.round(60 / dt).toString();
      }
    }

    items.push({
      marker,
      barNumber,
      beatInBar,
      segmentBpmText,
    });
  }

  return items;
}
