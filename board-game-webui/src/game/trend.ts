export interface TrendPoint {
  ply: number;
  winRate: number | null;
  exact?: boolean;
}

export function findTurningPoint(points: readonly TrendPoint[]) {
  let turningPly: number | undefined;
  let largest = 0;
  for (let index = 1; index < points.length; index++) {
    const before = points[index - 1], after = points[index];
    if (after.ply !== before.ply + 1 || before.winRate === null || after.winRate === null) continue;
    const change = Math.abs(after.winRate - before.winRate);
    if (change >= 15 && change > largest) {
      largest = change;
      turningPly = after.ply;
    }
  }
  return turningPly;
}

/** Smooth neighboring estimates for the chart while keeping the original values available. */
export function smoothTrend(points: readonly TrendPoint[]) {
  return points.map((point, index) => {
    const { ply, winRate, exact } = point;
    const previous = points[index - 1], next = points[index + 1];
    let trend = winRate;
    if (!exact && winRate !== null && previous?.ply === ply - 1 && next?.ply === ply + 1 &&
        !previous.exact && !next.exact && previous.winRate !== null && next.winRate !== null) {
      trend = (previous.winRate + 2 * winRate + next.winRate) / 4;
    }
    return { ...point, trend };
  });
}
