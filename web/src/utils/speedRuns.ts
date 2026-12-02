// 速度カラー表示: ルートを「同じ色が続く区間」ごとの線にまとめる。
//
// 以前は 2点間ごとに1本の線を描いていたため、点の多いルートは重すぎて 2万点超で単色に落としていた。
// RaceBox（最大10Hz）の記録は1時間で3.6万点になり、いつも単色の青で表示されてしまっていた。
// 色が変わるところだけで線を分ければ、本数は「色の変わり目の数」で済み、長い記録でも速度色を出せる。

/** 色の境目（km/h、この値以下がその帯）。0以下=停止 */
export const SPEED_BANDS = [0, 20, 60, 100, 150, 200] as const;
/** 帯ごとの色: 停止 / 〜20 / 〜60 / 〜100 / 〜150 / 〜200 / 200〜 */
export const SPEED_BAND_COLORS = ['#9ca3af', '#ef4444', '#f97316', '#eab308', '#22c55e', '#3b82f6', '#a855f7'] as const;

/**
 * 境目付近で色がチラつかないための幅（km/h）。
 * 10Hz の記録では 59↔61km/h のような揺れで色が細かく入れ替わり、線の本数が増えて重くなる。
 * 境目をこの幅だけ越えたときに色を切り替える（停止との境目には使わない）
 */
export const SPEED_HYST_KMH = 2;

/**
 * これ未満は止まっているとみなす（km/h）。
 * RaceBox は停止中も 0.1〜0.5km/h ほどの速度を出し続けるため、0 ちょうどだけを停止にすると
 * 信号待ちのたびに灰色と赤が細かく入れ替わる。動き出し（灰色→赤）は STOP_KMH + 揺れ幅 を越えてから
 */
export const STOP_KMH = 1;

export function speedBand(s: number): number {
  let b = 0;
  while (b < SPEED_BANDS.length && s > SPEED_BANDS[b]) b++;
  return b;
}

export function speedColor(s: number): string {
  return SPEED_BAND_COLORS[speedBand(s)];
}

/** 記録上の帯（ごく低速は停止扱い） */
function drivingBand(s: number): number {
  return s < STOP_KMH ? 0 : speedBand(s);
}

/** いまの帯 cur のとき、速度 s で次の帯をどれにするか（境目付近では今の帯を保つ） */
export function nextSpeedBand(cur: number, s: number, hyst = SPEED_HYST_KMH): number {
  const b = drivingBand(s);
  if (b === cur || b === 0) return b;
  if (cur === 0) return s >= STOP_KMH + hyst ? b : 0;
  if (b > cur) return Math.max(cur, speedBand(s - hyst));
  return Math.min(cur, speedBand(s + hyst));
}

export interface SpeedRun {
  band: number;
  color: string;
  /** この線が含む点の範囲（両端を含む）。隣の線と端の点を共有するので線は途切れない */
  start: number;
  end: number;
  path: { lat: number; lng: number }[];
}

/** 2点間 i→i+1 の色は、従来どおり到着側の点 i+1 の速度で決める */
export function buildSpeedRuns(
  points: { lat: number; lng: number; speed: number }[],
  hyst = SPEED_HYST_KMH,
): SpeedRun[] {
  const runs: SpeedRun[] = [];
  if (points.length < 2) return runs;
  const push = (band: number, start: number, end: number) => {
    const path: { lat: number; lng: number }[] = [];
    for (let k = start; k <= end; k++) path.push({ lat: points[k].lat, lng: points[k].lng });
    runs.push({ band, color: SPEED_BAND_COLORS[band], start, end, path });
  };
  let band = drivingBand(points[1].speed);
  let start = 0;
  for (let i = 2; i < points.length; i++) {
    const nb = nextSpeedBand(band, points[i].speed, hyst);
    if (nb !== band) {
      push(band, start, i - 1);
      start = i - 1;
      band = nb;
    }
  }
  push(band, start, points.length - 1);
  return runs;
}

/** 再生中: 点 lastIndex までに描く部分の経路（描くものが無ければ null） */
export function runPathUpTo(run: SpeedRun, lastIndex: number): { lat: number; lng: number }[] | null {
  if (run.start >= lastIndex) return null;
  if (run.end <= lastIndex) return run.path;
  return run.path.slice(0, lastIndex - run.start + 1);
}
