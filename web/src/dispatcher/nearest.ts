interface Place {
  x: number;
  y: number;
}

/** Drivers can overlap on the map. A click means the nearest one, not the one that is drawn on top. */
export function nearestTo<T extends Place>(point: Place, places: T[]): T | undefined {
  const far = ({ x, y }: Place) => Math.hypot(x - point.x, y - point.y);
  return places.reduce<T | undefined>((best, place) => (best && far(best) <= far(place) ? best : place), undefined);
}
