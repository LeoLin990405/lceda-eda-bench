import type { WaveformPoint, WaveformSeries } from './sim-types.js';

export interface NgspiceParsedTables {
  transient: Array<{ timeS: number; vOut: number }>;
  ac: Array<{ freqHz: number; vMag: number; vDb: number }>;
}

function round3(n: number): number {
  return Math.round(n * 1000) / 1000;
}

function escSvg(s: string): string {
  return s
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

/**
 * Generates an NGspice batch-ready (.cir) deck for an RC transient step response (.tran)
 * and/or AC Bode frequency sweep (.ac).
 */
export function buildRcSpiceDeck(opts: {
  title: string;
  resistanceOhm: number;
  capacitanceF: number;
  vddVolts?: number;
  runTran?: boolean;
  runAc?: boolean;
  tranStopS?: number;
  acStartHz?: number;
  acStopHz?: number;
}): string {
  const vdd = opts.vddVolts ?? 3.3;
  const tau = Math.max(1e-12, opts.resistanceOhm * opts.capacitanceF);
  const tStop = opts.tranStopS ?? Math.min(10, Math.max(1e-7, tau * 5.5));
  const tStep = tStop / 120;
  const tRise = Math.min(tStep * 0.1, 1e-9);
  const acStart = opts.acStartHz ?? Math.max(1, 1 / (2 * Math.PI * tau * 100));
  const acStop = opts.acStopHz ?? Math.min(1e9, 1 / (2 * Math.PI * tau) * 100);

  const lines: string[] = [
    `* ${opts.title}`,
    `Vsrc in 0 DC 0 AC 1 PULSE(0 ${vdd} 0 ${tRise.toExponential(3)} ${tRise.toExponential(3)} ${(tStop * 2).toExponential(3)} ${(tStop * 4).toExponential(3)})`,
    `R_DUT in out ${opts.resistanceOhm}`,
    `C_DUT out 0 ${opts.capacitanceF}`,
  ];
  if (opts.runTran) lines.push(`.tran ${tStep.toExponential(3)} ${tStop.toExponential(3)}`);
  if (opts.runAc) lines.push(`.ac dec 15 ${acStart.toExponential(3)} ${acStop.toExponential(3)}`);
  lines.push('.control', 'set width=256', 'set nopage', 'run');
  if (opts.runTran) lines.push('setplot tran1', 'print time v(out)');
  if (opts.runAc) lines.push('setplot ac1', 'print frequency vm(out) vdb(out)');
  lines.push('.endc', '.end');
  return `${lines.join('\n')}\n`;
}

/**
 * Pure parser for `ngspice -b` tabular stdout emitted by `print time v(out)` and
 * `print frequency vm(out) vdb(out)`.
 */
export function parseNgspicePrintTable(stdout: string): NgspiceParsedTables {
  const transient: Array<{ timeS: number; vOut: number }> = [];
  const ac: Array<{ freqHz: number; vMag: number; vDb: number }> = [];
  let mode: 'none' | 'tran' | 'ac' = 'none';

  for (const raw of stdout.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    if (/^Index\s+time\s+v\(/i.test(line)) {
      mode = 'tran';
      continue;
    }
    if (/^Index\s+frequency\s+/i.test(line)) {
      mode = 'ac';
      continue;
    }
    if (/^-{5,}/.test(line) || /Analysis/i.test(line) || /^Note:/i.test(line)) {
      continue;
    }
    const cols = line.split(/\s+/);
    if (cols.length < 3 || !/^\d+$/.test(cols[0]!)) continue;
    const x = Number.parseFloat(cols[1]!);
    const y1 = Number.parseFloat(cols[2]!);
    if (!Number.isFinite(x) || !Number.isFinite(y1)) continue;

    if (mode === 'tran') {
      transient.push({ timeS: x, vOut: y1 });
    } else if (mode === 'ac') {
      const y2 = cols[3] !== undefined ? Number.parseFloat(cols[3]) : 20 * Math.log10(Math.max(y1, 1e-12));
      if (Number.isFinite(y2)) ac.push({ freqHz: x, vMag: y1, vDb: y2 });
    }
  }
  return { transient, ac };
}

/**
 * Computes interpolated rise time (ns) between lowV and highV from transient samples.
 */
export function measureRiseTimeNs(
  samples: Array<{ timeS: number; vOut: number }>,
  lowV: number,
  highV: number,
): number | null {
  let tLow: number | null = null;
  let tHigh: number | null = null;
  for (let i = 1; i < samples.length; i++) {
    const prev = samples[i - 1]!;
    const cur = samples[i]!;
    if (tLow === null && prev.vOut <= lowV && cur.vOut >= lowV && cur.vOut > prev.vOut) {
      const frac = (lowV - prev.vOut) / (cur.vOut - prev.vOut);
      tLow = prev.timeS + frac * (cur.timeS - prev.timeS);
    }
    if (tHigh === null && prev.vOut <= highV && cur.vOut >= highV && cur.vOut > prev.vOut) {
      const frac = (highV - prev.vOut) / (cur.vOut - prev.vOut);
      tHigh = prev.timeS + frac * (cur.timeS - prev.timeS);
    }
  }
  if (tLow === null || tHigh === null || tHigh < tLow) return null;
  return round3((tHigh - tLow) * 1e9);
}

/**
 * Computes interpolated -3.0103dB cutoff frequency (Hz) from AC Bode sweep samples.
 */
export function measureAcCutoffHz(
  samples: Array<{ freqHz: number; vDb: number }>,
  thresholdDb = -3.0103,
): number | null {
  for (let i = 1; i < samples.length; i++) {
    const prev = samples[i - 1]!;
    const cur = samples[i]!;
    if (prev.vDb >= thresholdDb && cur.vDb <= thresholdDb && prev.vDb > cur.vDb) {
      const frac = (prev.vDb - thresholdDb) / (prev.vDb - cur.vDb);
      const logF = Math.log10(prev.freqHz) + frac * (Math.log10(cur.freqHz) - Math.log10(prev.freqHz));
      return round3(10 ** logF);
    }
  }
  return null;
}

/**
 * Deterministic zero-dependency analytical RC step transient fallback when `ngspice` is unavailable.
 */
export function simulateTransientFallback(
  resistanceOhm: number,
  capacitanceF: number,
  vddVolts = 3.3,
  steps = 80,
): Array<{ timeS: number; vOut: number }> {
  const tau = Math.max(1e-12, resistanceOhm * capacitanceF);
  const tStop = tau * 5.5;
  const out: Array<{ timeS: number; vOut: number }> = [];
  for (let i = 0; i <= steps; i++) {
    const t = (tStop * i) / steps;
    out.push({ timeS: t, vOut: vddVolts * (1 - Math.exp(-t / tau)) });
  }
  return out;
}

/**
 * Deterministic zero-dependency analytical 1st-order RC AC Bode sweep fallback when `ngspice` is unavailable.
 */
export function simulateAcBodeFallback(
  resistanceOhm: number,
  capacitanceF: number,
  startHz?: number,
  stopHz?: number,
  points = 60,
): Array<{ freqHz: number; vMag: number; vDb: number }> {
  const tau = Math.max(1e-12, resistanceOhm * capacitanceF);
  const fc = 1 / (2 * Math.PI * tau);
  const f0 = startHz ?? Math.max(1, fc / 100);
  const f1 = stopHz ?? Math.min(1e9, fc * 100);
  const log0 = Math.log10(f0);
  const log1 = Math.log10(f1);
  const out: Array<{ freqHz: number; vMag: number; vDb: number }> = [];
  for (let i = 0; i <= points; i++) {
    const f = 10 ** (log0 + ((log1 - log0) * i) / points);
    const mag = 1 / Math.sqrt(1 + (2 * Math.PI * f * tau) ** 2);
    out.push({ freqHz: f, vMag: mag, vDb: 20 * Math.log10(Math.max(mag, 1e-12)) });
  }
  return out;
}

function formatAxisTick(v: number, unit: string): string {
  const abs = Math.abs(v);
  if (unit === 'Hz') {
    if (abs >= 1e6) return `${round3(v / 1e6)}MHz`;
    if (abs >= 1e3) return `${round3(v / 1e3)}kHz`;
    return `${round3(v)}Hz`;
  }
  if (unit === 's') {
    if (abs === 0) return '0';
    if (abs < 1e-6) return `${round3(v * 1e9)}ns`;
    if (abs < 1e-3) return `${round3(v * 1e6)}us`;
    if (abs < 1) return `${round3(v * 1e3)}ms`;
    return `${round3(v)}s`;
  }
  return `${round3(v)}${unit}`;
}

/**
 * Pure zero-dependency Claude.app Editorial inline SVG waveform renderer for .tran and .ac plots.
 */
export function renderWaveformSvg(seriesList: WaveformSeries[], engineLabel = 'ngspice'): string {
  if (seriesList.length === 0) return '';
  const panelW = 540;
  const panelH = 228;
  const padL = 56;
  const padR = 18;
  const padT = 38;
  const padB = 34;
  const plotW = panelW - padL - padR;
  const plotH = panelH - padT - padB;
  const totalH = seriesList.length * (panelH + 14) + 8;

  const panels = seriesList.map((s, idx) => {
    const yOff = idx * (panelH + 14);
    const pts: WaveformPoint[] = s.points.filter((p) => Number.isFinite(p.x) && Number.isFinite(p.y));
    if (pts.length < 2) {
      return `<g transform="translate(0,${yOff})"><rect x="0" y="0" width="${panelW}" height="${panelH}" rx="10" fill="#FFFFFF" stroke="#E5E2D9"/><text x="16" y="24" font-size="13" fill="#5E5D59">${escSvg(s.title)} (insufficient samples)</text></g>`;
    }

    const xs = pts.map((p) => (s.logX ? Math.log10(Math.max(p.x, 1e-12)) : p.x));
    const ys = pts.map((p) => p.y);
    const minX = Math.min(...xs);
    const maxX = Math.max(...xs) === minX ? minX + 1 : Math.max(...xs);
    const rawMinY = Math.min(...ys, ...(s.thresholdLines ?? []).map((t) => t.y));
    const rawMaxY = Math.max(...ys, ...(s.thresholdLines ?? []).map((t) => t.y));
    const spanY = rawMaxY - rawMinY || 1;
    const minY = rawMinY - spanY * 0.08;
    const maxY = rawMaxY + spanY * 0.08;

    const mapX = (xv: number): number => padL + (((s.logX ? Math.log10(Math.max(xv, 1e-12)) : xv) - minX) / (maxX - minX)) * plotW;
    const mapY = (yv: number): number => padT + plotH - ((yv - minY) / (maxY - minY)) * plotH;

    const polyPoints = pts.map((p) => `${mapX(p.x).toFixed(1)},${mapY(p.y).toFixed(1)}`).join(' ');
    const stroke = s.kind === 'ac_bode' ? '#2563EB' : '#D97757';
    const badgeFill = s.passed === false ? '#FCECEB' : '#E7F5EC';
    const badgeInk = s.passed === false ? '#B42318' : '#1B6B3A';
    const badgeText = s.passed === false ? 'FAIL' : 'PASS';

    const gridLines: string[] = [];
    for (let g = 0; g <= 4; g++) {
      const gy = padT + (plotH * g) / 4;
      const yVal = maxY - ((maxY - minY) * g) / 4;
      gridLines.push(
        `<line x1="${padL}" y1="${gy.toFixed(1)}" x2="${padL + plotW}" y2="${gy.toFixed(1)}" stroke="#ECE9E0" stroke-width="1"/>`,
        `<text x="${padL - 6}" y="${(gy + 3).toFixed(1)}" text-anchor="end" font-size="10" fill="#78766E">${escSvg(formatAxisTick(yVal, s.yUnit))}</text>`,
      );
    }
    for (let g = 0; g <= 4; g++) {
      const gx = padL + (plotW * g) / 4;
      const rawX = minX + ((maxX - minX) * g) / 4;
      const xVal = s.logX ? 10 ** rawX : rawX;
      gridLines.push(
        `<line x1="${gx.toFixed(1)}" y1="${padT}" x2="${gx.toFixed(1)}" y2="${padT + plotH}" stroke="#F2EFE8" stroke-width="1"/>`,
        `<text x="${gx.toFixed(1)}" y="${padT + plotH + 14}" text-anchor="middle" font-size="10" fill="#78766E">${escSvg(formatAxisTick(xVal, s.xUnit))}</text>`,
      );
    }

    const threshLines = (s.thresholdLines ?? [])
      .map((t) => {
        const ty = mapY(t.y);
        return `<line x1="${padL}" y1="${ty.toFixed(1)}" x2="${padL + plotW}" y2="${ty.toFixed(1)}" stroke="${t.color ?? '#8A8882'}" stroke-dasharray="4 3" stroke-width="1.2"/>
          <text x="${padL + plotW - 4}" y="${(ty - 3).toFixed(1)}" text-anchor="end" font-size="10" fill="${t.color ?? '#5E5D59'}">${escSvg(t.label)}</text>`;
      })
      .join('');

    return `<g transform="translate(0,${yOff})">
      <rect x="0" y="0" width="${panelW}" height="${panelH}" rx="10" fill="#FFFFFF" stroke="#E5E2D9"/>
      <text x="14" y="21" font-size="12.5" font-weight="600" fill="#262624">${escSvg(s.title)}</text>
      <rect x="${panelW - 56}" y="8" width="44" height="18" rx="9" fill="${badgeFill}"/>
      <text x="${panelW - 34}" y="20" text-anchor="middle" font-size="10" font-weight="700" fill="${badgeInk}">${badgeText}</text>
      ${gridLines.join('')}
      <rect x="${padL}" y="${padT}" width="${plotW}" height="${plotH}" fill="none" stroke="#D8D4C9" stroke-width="1"/>
      ${threshLines}
      <polyline fill="none" stroke="${stroke}" stroke-width="2.1" points="${polyPoints}"/>
      <text x="${padL}" y="${panelH - 7}" font-size="10" fill="#5E5D59">${escSvg(s.annotation ?? `${s.xLabel} vs ${s.yLabel}`)}</text>
      <text x="${panelW - 14}" y="${panelH - 7}" text-anchor="end" font-size="9.5" fill="#8A8882">engine: ${escSvg(engineLabel)}</text>
    </g>`;
  });

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${panelW} ${totalH}" width="100%" style="max-width:${panelW}px;height:auto;display:block;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;">${panels.join('')}</svg>`;
}
