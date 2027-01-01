/**
 * Pure bilingual hardware diagnostic explainer & raw-log translator (INV-SDD-1: zero I/O).
 * Turns raw EDA/CLI/SPICE/DFM error codes and English stderr logs into plain-Chinese human
 * explanations while preserving the exact verbatim raw log for on-demand `<details>` inspection.
 */
import { DIAGNOSTIC_CODE_CATALOG, LAYER_ZH_NAMES, type DiagnosticRuleTemplate } from './error-catalog.js';

export interface DiagnosticLogInput {
  code?: string;
  layer?: string;
  severity?: string;
  message?: string;
  location?: string;
  rawLog?: string;
}

export interface ExplainedDiagnostic {
  code: string;
  severity: 'error' | 'warn' | 'info';
  zhTitle: string;
  zhSummary: string;
  zhAction?: string;
  enTitle: string;
  enSummary: string;
  location?: string;
  hasRawDetail: boolean;
  hasVerbatimRawLog: boolean;
  metaHeader: string;
  rawLog?: string;
  rawDetail: string;
}

export function translateLayerLabel(layer: string, lang: 'zh' | 'en' = 'zh'): string {
  if (lang === 'en') return layer;
  return LAYER_ZH_NAMES[layer] ?? layer;
}

function hasCjk(s: string): boolean {
  return /[\u4e00-\u9fff]/.test(s);
}

function normalizeSeverity(raw?: string): 'error' | 'warn' | 'info' {
  const s = (raw ?? '').toLowerCase();
  if (s === 'error' || s === 'fail' || s === 'fatal' || s === 'critical' || s === 'high') return 'error';
  if (s === 'warn' || s === 'warning' || s === 'medium') return 'warn';
  return 'info';
}

/**
 * Translates raw English CLI / parser / DRC / simulation log text into plain Chinese
 * describing approximately what went wrong, while keeping the raw text intact for `<details>`.
 */
export function translateRawLogToZh(raw: string): string {
  const text = raw.trim();
  if (!text) return '无附加日志输出。';
  const strippedTokens = text.replace(
    /L[1-5]|PCB|DRC|ERC|BOM|LCSC|I2C|SPI|USB|GND|VCC|VDD|SHA-256|NGspice|Gerber|PnP|DNP|SMT|CLI|MCP|Skill|JSON|TSV|CSV/gi,
    '',
  );
  if (hasCjk(text) && !/[A-Za-z]{6,}/.test(strippedTokens)) {
    return text.split(/\r?\n/)[0] ?? text;
  }

  const hints: string[] = [];
  const valOk = text.match(/Validated\s+(\d+)\s+\.esch2[^\n]*with\s+0\s+ERROR/i);
  if (valOk) {
    hints.push(`源码格式校验通过：已检查 ${valOk[1]} 份原理图/工程文件，0 处格式错误。`);
  }
  const persOk = text.match(/Persist\s*&\s*canvas\s+consistent;\s*(\d+)\s+components?\s+checked,\s*(\d+)\s+overlaps?/i);
  if (persOk) {
    hints.push(`落盘与画布一致：已检查 ${persOk[1]} 颗器件，${persOk[2]} 处重叠。`);
  }
  if (/0\s+electrical\s+DRC\s+errors?,\s*0\s+disallowed\s+warnings?/i.test(text)) {
    hints.push('电气规则检查通过：0 处电气错误，0 处禁止告警。');
  }
  const allAss = text.match(/All\s+(\d+)\s+topology\/no-short\/BOM\s+assertions?\s+passed/i);
  if (allAss) {
    hints.push(`网表连通性、防短路与 BOM 全部 ${allAss[1]} 项断言通过。`);
  }
  const failAss = text.match(/(\d+)\/(\d+)\s+topology(?:\/no-short)?\/BOM\s+assertions?\s+failed/i);
  if (failAss) {
    hints.push(`网表/BOM 断言未通过（失败 ${failAss[1]}/${failAss[2]} 项），具体失败原因请看下方告警与原始日志。`);
  }
  if (/Evidence\s+artifacts?\s+archived/i.test(text)) {
    hints.push('审计证据已归档（网表、BOM 与快照均已落盘）。');
  }
  const drcMatch = text.match(/DRC failed:\s*SCH=(\d+),\s*PCB=(\d+)[^,]*,\s*ratlines=(\d+)/i);
  if (drcMatch) {
    hints.push(`嘉立创 DRC 检出：原理图 ${drcMatch[1]} 处错误，PCB ${drcMatch[2]} 处错误，未布通飞线 ${drcMatch[3]} 条。`);
  }
  const ovMatch = text.match(/(\d+)\s+overlaps?\s+across\s+(\d+)\s+sheet/i);
  if (ovMatch) {
    hints.push(`在 ${ovMatch[2]} 页原理图中发现 ${ovMatch[1]} 处器件重叠。`);
  }
  const fmtMatch = text.match(/format validate detected (\d+) ERROR/i);
  if (fmtMatch) {
    hints.push(`源码格式检查发现 ${fmtMatch[1]} 处不合法字段或结构错误。`);
  }
  const syncMatch = text.match(/missing=(\d+),\s*extra=(\d+)/i);
  if (syncMatch && (Number(syncMatch[1]) > 0 || Number(syncMatch[2]) > 0)) {
    hints.push(`原理图与 PCB 封装未对齐：缺封装 ${syncMatch[1]} 颗，多余孤立封装 ${syncMatch[2]} 颗。`);
  }
  const quoteMatch = text.match(/Invalid Closing Quote[^,\n]*line\s+(\d+)/i);
  if (quoteMatch) {
    hints.push(`解析导出表格时在第 ${quoteMatch[1]} 行遇到未转义双引号（常见于器件名含英寸符号 "）。`);
  }
  const riseMatch = text.match(/(?:Tr|rise\s*time)[^\d]*([\d.]+)\s*ns/i);
  if (riseMatch && /exceed|fail|>|violation/i.test(text)) {
    hints.push(`实测/估算上升时间 ${riseMatch[1]} ns 超出 400kHz I2C 规范上限。`);
  }
  if (/ECONNREFUSED|CLI_OPEN_FAILED|bridge.*disconnect/i.test(text)) {
    hints.push('无法连接本地嘉立创 EDA 客户端或桥接进程，请检查桌面客户端是否正常运行。');
  }
  if (/ETIMEDOUT|timed?\s*out|TIMEOUT/i.test(text)) {
    hints.push('命令执行超时，可能是客户端卡顿、模型响应过慢或沙箱未及时退出。');
  }
  if (/HTTP\s*429|rate\s*limit/i.test(text)) {
    hints.push('上游模型 API 触发速率限制（HTTP 429），属于外部服务限流，并非电路故障。');
  }
  if (/HTTP\s*5\d\d|internal server error/i.test(text)) {
    hints.push('上游接口返回 5xx 服务端异常，请稍后重试。');
  }
  if (/ENOENT|no such file|not found/i.test(text) && !/LCSC/i.test(text)) {
    hints.push('目标文件、命令或目录不存在，请检查路径配置或先执行编译。');
  }
  if (/No decisive net change/i.test(text)) {
    hints.push('对照组与实验组得分持平，均已通过校验；可进一步对比下方耗时与 Token 开销。');
  }
  if (/pass(ed)?\s*100|0 ERROR|consistent|verified/i.test(text) && hints.length === 0) {
    hints.push('底层校验通过，如需核对具体参数可展开下方原始日志。');
  }

  if (hints.length > 0) return hints.join(' ');

  const firstLine = text.split(/\r?\n/).find((l) => l.trim().length > 0) ?? text;
  const compact = firstLine.length > 140 ? `${firstLine.slice(0, 140)}…` : firstLine;
  return `底层工具返回英文日志（概览：${compact}），需要排查细节请展开下方原始日志。`;
}

function lookupDiagnosticTemplate(code: string): DiagnosticRuleTemplate | undefined {
  const exact = DIAGNOSTIC_CODE_CATALOG[code];
  if (exact) return exact;
  const upper = code.toUpperCase();
  if (DIAGNOSTIC_CODE_CATALOG[upper]) return DIAGNOSTIC_CODE_CATALOG[upper];
  if (upper.startsWith('SIGN_OFF_') || upper.startsWith('SIGNOFF-') || upper.startsWith('SIGNOFF_')) {
    let cur = upper;
    while (cur.length > 8) {
      const cut = Math.max(cur.lastIndexOf('_'), cur.lastIndexOf('-'));
      if (cut <= 0) break;
      cur = cur.slice(0, cut);
      if (DIAGNOSTIC_CODE_CATALOG[cur]) return DIAGNOSTIC_CODE_CATALOG[cur];
    }
  }
  return undefined;
}

/**
 * Produces a clean bilingual explanation for any diagnostic finding or sign-off item.
 */
export function explainDiagnosticEntry(input: DiagnosticLogInput): ExplainedDiagnostic {
  const code = (input.code ?? input.layer ?? 'DIAGNOSTIC').trim();
  const severity = normalizeSeverity(input.severity);
  const rawMsg = (input.message ?? '').trim();
  const rawLogInput = typeof input.rawLog === 'string' ? input.rawLog : '';
  const hasVerbatimRawLog = rawLogInput.trim().length > 0;
  const verbatimRawLog = hasVerbatimRawLog ? rawLogInput : '';
  const tpl = lookupDiagnosticTemplate(code);

  const zhTitle = tpl
    ? tpl.zhTitle
    : (LAYER_ZH_NAMES[code] ?? (hasCjk(rawMsg) ? rawMsg.slice(0, 36) : `工程诊断告警（${code}）`));

  const translatedMsg = rawMsg ? translateRawLogToZh(rawMsg) : '';
  let zhSummary: string;
  if (tpl) {
    zhSummary =
      rawMsg && !hasCjk(rawMsg) && translatedMsg && !translatedMsg.startsWith('底层工具返回英文日志')
        ? `${tpl.zhExplain} ${translatedMsg}`
        : tpl.zhExplain;
  } else if (hasCjk(rawMsg)) {
    zhSummary = rawMsg;
  } else {
    zhSummary = translatedMsg || '检测到一项需要关注的工程问题，可展开诊断详情查看完整输出。';
  }

  const enTitle = tpl ? tpl.enTitle : code;
  const enSummary = rawMsg || tpl?.enTitle || code;

  const metaHeader = code ? `[${code}]${input.location ? ` @ ${input.location}` : ''}` : '';
  const normLog = verbatimRawLog.replace(/\r\n/g, '\n');
  const normMsg = rawMsg.replace(/\r\n/g, '\n');
  const logHasCode = !code || verbatimRawLog.includes(code);
  const logHasMsg = Boolean(normMsg) && normLog.includes(normMsg);

  const rawPieces: string[] = [];
  if (hasVerbatimRawLog) {
    if (metaHeader && !logHasCode) rawPieces.push(metaHeader);
    if (rawMsg && !logHasMsg) rawPieces.push(rawMsg);
    rawPieces.push(verbatimRawLog);
  } else {
    if (metaHeader) rawPieces.push(metaHeader);
    if (rawMsg) rawPieces.push(rawMsg);
  }
  const rawDetail = rawPieces.join('\n');

  return {
    code,
    severity,
    zhTitle,
    zhSummary,
    zhAction: tpl?.zhAction,
    enTitle,
    enSummary,
    location: input.location,
    hasRawDetail: rawDetail.trim().length > 0,
    hasVerbatimRawLog,
    metaHeader,
    rawLog: hasVerbatimRawLog ? verbatimRawLog : undefined,
    rawDetail,
  };
}

function escHtml(s: string): string {
  return s
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

/**
 * Renders a calm, instrument-grade diagnostic block for server-rendered HTML
 * (Portal & Audit Certificate): Header -> Action/Conclusion -> Explanation -> Closed raw log/detail `<details>`.
 */
export function renderExplainedDiagnosticHtml(
  input: DiagnosticLogInput,
  lang: 'zh' | 'en' = 'zh',
): string {
  const ex = explainDiagnosticEntry(input);
  const isEn = lang === 'en';
  const title = isEn ? ex.enTitle : ex.zhTitle;
  const body = isEn ? ex.enSummary : ex.zhSummary;
  const loc = ex.location ? ` <span class="diag-loc">${escHtml(ex.location)}</span>` : '';
  const action = !isEn && ex.zhAction ? `<div class="diag-action">处理建议：${escHtml(ex.zhAction)}</div>` : '';
  let fold = '';
  if (ex.hasVerbatimRawLog && ex.rawLog !== undefined) {
    const summaryLabel = isEn ? 'View raw log' : '查看具体原始日志';
    const rawMsg = (input.message ?? '').trim();
    const normLog = ex.rawLog.replace(/\r\n/g, '\n');
    const normMsg = rawMsg.replace(/\r\n/g, '\n');
    const metaParts: string[] = [];
    if (ex.metaHeader && (!ex.code || !ex.rawLog.includes(ex.code))) metaParts.push(ex.metaHeader);
    if (rawMsg && !normLog.includes(normMsg)) metaParts.push(rawMsg);
    const metaHtml = metaParts.length > 0 ? `<div class="raw-log-meta">${escHtml(metaParts.join(' · '))}</div>` : '';
    fold = `<details class="raw-log-fold"><summary>${summaryLabel}</summary>${metaHtml}<pre class="raw-log-pre">${escHtml(ex.rawLog)}</pre></details>`;
  } else if (ex.hasRawDetail) {
    const summaryLabel = isEn ? 'View diagnostic detail' : '查看诊断详情';
    fold = `<details class="raw-log-fold"><summary>${summaryLabel}</summary><pre class="raw-log-pre">${escHtml(ex.rawDetail)}</pre></details>`;
  }
  return `<div class="diag-item diag-${ex.severity}"><div class="diag-head"><span class="diag-title">${escHtml(title)}</span>${loc}</div>${action}<div class="diag-desc">${escHtml(body)}</div>${fold}</div>`;
}

/**
 * Emits a compact browser JS helper backed by DIAGNOSTIC_CODE_CATALOG so Studio and Portal
 * share identical Chinese translations + hidden raw-log `<details>` folds with zero duplication.
 */
export function buildClientErrorExplainerJs(): string {
  const compactCatalog: Record<string, [string, string, string]> = {};
  for (const [k, v] of Object.entries(DIAGNOSTIC_CODE_CATALOG)) {
    compactCatalog[k] = [v.zhTitle, v.zhExplain, v.zhAction ?? ''];
  }
  const catJson = JSON.stringify(compactCatalog).replaceAll('<', '\\u003c').replaceAll('>', '\\u003e');
  const layerJson = JSON.stringify(LAYER_ZH_NAMES);
  return `
var __EDA_ERR_CAT = ${catJson};
var __EDA_LAYER_ZH = ${layerJson};
function __edaEsc(s) {
  return String(s == null ? '' : s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
}
function __edaHasCjk(s) { return /[\\u4e00-\\u9fff]/.test(String(s || '')); }
function __edaLayerLabel(layer, isEn) { return isEn ? String(layer || '') : (__EDA_LAYER_ZH[layer] || String(layer || '')); }
function __edaTranslateRawZh(raw) {
  var t = String(raw || '').trim();
  if (!t) return '无附加日志输出。';
  var out = [];
  var m = t.match(/Validated\\s+(\\d+)\\s+\\.esch2[^\\n]*with\\s+0\\s+ERROR/i);
  if (m) out.push('源码格式校验通过：已检查 ' + m[1] + ' 份原理图/工程文件，0 处格式错误。');
  m = t.match(/Persist\\s*&\\s*canvas\\s+consistent;\\s*(\\d+)\\s+components?\\s+checked,\\s*(\\d+)\\s+overlaps?/i);
  if (m) out.push('落盘与画布一致：已检查 ' + m[1] + ' 颗器件，' + m[2] + ' 处重叠。');
  if (/0\\s+electrical\\s+DRC\\s+errors?,\\s*0\\s+disallowed\\s+warnings?/i.test(t)) out.push('电气规则检查通过：0 处电气错误，0 处禁止告警。');
  m = t.match(/All\\s+(\\d+)\\s+topology\\/no-short\\/BOM\\s+assertions?\\s+passed/i);
  if (m) out.push('网表连通性、防短路与 BOM 全部 ' + m[1] + ' 项断言通过。');
  m = t.match(/(\\d+)\\/(\\d+)\\s+topology(?:\\/no-short)?\\/BOM\\s+assertions?\\s+failed/i);
  if (m) out.push('网表/BOM 断言未通过（失败 ' + m[1] + '/' + m[2] + ' 项），具体失败原因请看下方告警与原始日志。');
  if (/Evidence\\s+artifacts?\\s+archived/i.test(t)) out.push('审计证据已归档（网表、BOM 与快照均已落盘）。');
  m = t.match(/DRC failed:\\s*SCH=(\\d+),\\s*PCB=(\\d+)[^,]*,\\s*ratlines=(\\d+)/i);
  if (m) out.push('原理图检出 ' + m[1] + ' 处错误，PCB 检出 ' + m[2] + ' 处错误，未布通飞线 ' + m[3] + ' 条。');
  m = t.match(/(\\d+)\\s+overlaps?\\s+across\\s+(\\d+)\\s+sheet/i);
  if (m) out.push('在 ' + m[2] + ' 页原理图中发现 ' + m[1] + ' 处器件重叠。');
  m = t.match(/format validate detected (\\d+) ERROR/i);
  if (m) out.push('源码格式检查发现 ' + m[1] + ' 处不合法字段或结构错误。');
  m = t.match(/missing=(\\d+),\\s*extra=(\\d+)/i);
  if (m && (Number(m[1]) > 0 || Number(m[2]) > 0)) out.push('图板封装未对齐：缺封装 ' + m[1] + ' 颗，多余孤立封装 ' + m[2] + ' 颗。');
  m = t.match(/Invalid Closing Quote[^,\\n]*line\\s+(\\d+)/i);
  if (m) out.push('第 ' + m[1] + ' 行存在未转义双引号（常见于器件名含英寸符号）。');
  m = t.match(/(?:Tr|rise\\s*time)[^\\d]*([\\d.]+)\\s*ns/i);
  if (m && /exceed|fail|>|violation/i.test(t)) out.push('上升时间 ' + m[1] + ' ns 超出 400kHz I2C 规范上限。');
  if (/ECONNREFUSED|CLI_OPEN_FAILED|bridge.*disconnect/i.test(t)) out.push('无法连接本地嘉立创 EDA 客户端或桥接服务，请确认桌面端运行正常。');
  if (/ETIMEDOUT|timed?\\s*out|TIMEOUT/i.test(t)) out.push('运行超时，可检查模型响应速度或客户端是否卡顿。');
  if (/HTTP\\s*429|rate\\s*limit/i.test(t)) out.push('上游模型 API 触发限流（HTTP 429），非电路设计问题。');
  if (/HTTP\\s*5\\d\\d/i.test(t)) out.push('上游接口返回 5xx 服务异常，请稍后重试。');
  if (/exit\\s*code\\s*[1-9]|exit\\s+[1-9]/i.test(t) && out.length === 0) out.push('外部命令行进程返回非零退出码，请展开下方原始日志定位报错位置。');
  if (out.length) return out.join(' ');
  if (__edaHasCjk(t)) return t.split(/\\r?\\n/)[0];
  var first = (t.split(/\\r?\\n/).find(function(l){ return l.trim(); }) || t).slice(0, 130);
  return '底层引擎返回英文日志（概览：' + first + '），需要排查细节请展开下方原始日志。';
}
function __edaLookupErrCat(code) {
  if (__EDA_ERR_CAT[code]) return __EDA_ERR_CAT[code];
  var up = String(code || '').toUpperCase();
  if (__EDA_ERR_CAT[up]) return __EDA_ERR_CAT[up];
  if (up.indexOf('SIGN_OFF_') === 0 || up.indexOf('SIGNOFF-') === 0 || up.indexOf('SIGNOFF_') === 0) {
    var cur = up;
    while (cur.length > 8) {
      var cut = Math.max(cur.lastIndexOf('_'), cur.lastIndexOf('-'));
      if (cut <= 0) break;
      cur = cur.slice(0, cut);
      if (__EDA_ERR_CAT[cur]) return __EDA_ERR_CAT[cur];
    }
  }
  return null;
}
function __edaExplainDiag(item, isEn) {
  var obj = (typeof item === 'string') ? { code: 'DIAGNOSTIC', message: item } : (item || {});
  var code = String(obj.code || obj.id || obj.layer || 'DIAGNOSTIC').trim();
  var msg = String(obj.message || obj.requiredAction || obj.reason || obj.summary || '').trim();
  var rawExtra = typeof obj.rawLog === 'string' ? obj.rawLog : '';
  var hasVerbatimRawLog = rawExtra.trim().length > 0;
  var loc = obj.location ? String(obj.location) : '';
  var tpl = __edaLookupErrCat(code);
  var title = isEn ? code : (tpl ? tpl[0] : (__EDA_LAYER_ZH[code] || (__edaHasCjk(msg) ? msg.slice(0, 34) : ('工程告警（' + code + '）'))));
  var trMsg = (!isEn && msg && !__edaHasCjk(msg)) ? __edaTranslateRawZh(msg) : '';
  var usefulTr = trMsg && trMsg.indexOf('底层引擎返回英文日志') !== 0 ? trMsg : '';
  var desc = isEn
    ? (msg || code)
    : (tpl ? (tpl[1] + (usefulTr ? (' ' + usefulTr) : '')) : (__edaHasCjk(msg) ? msg : __edaTranslateRawZh(msg || rawExtra)));
  var action = (!isEn && tpl && tpl[2]) ? tpl[2] : '';
  var metaHeader = code ? ('[' + code + ']' + (loc ? (' @ ' + loc) : '')) : '';
  var normLog = rawExtra.replace(/\\r\\n/g, '\\n');
  var normMsg = msg.replace(/\\r\\n/g, '\\n');
  var logHasCode = !code || rawExtra.indexOf(code) !== -1;
  var logHasMsg = Boolean(normMsg) && normLog.indexOf(normMsg) !== -1;
  var metaParts = [];
  var rawParts = [];
  if (hasVerbatimRawLog) {
    if (metaHeader && !logHasCode) { rawParts.push(metaHeader); metaParts.push(metaHeader); }
    if (msg && !logHasMsg) { rawParts.push(msg); metaParts.push(msg); }
    rawParts.push(rawExtra);
  } else {
    if (metaHeader) rawParts.push(metaHeader);
    if (msg) rawParts.push(msg);
  }
  return {
    code: code,
    title: title,
    desc: desc,
    action: action,
    loc: loc,
    hasVerbatimRawLog: hasVerbatimRawLog,
    metaHeader: metaHeader,
    metaDetail: metaParts.join(' · '),
    rawLog: hasVerbatimRawLog ? rawExtra : '',
    raw: rawParts.join('\\n'),
  };
}
function __edaRenderLogFold(rawText, isEn, labelZh, labelEn, metaNote) {
  var raw = rawText == null ? '' : String(rawText);
  if (!raw.trim()) return '';
  var metaHtml = metaNote ? ('<div class="raw-log-meta">' + __edaEsc(metaNote) + '</div>') : '';
  return '<details class="raw-log-fold"><summary>' + __edaEsc(isEn ? (labelEn || 'View raw log') : (labelZh || '查看具体原始日志')) + '</summary>' + metaHtml + '<pre class="raw-log-pre">' + __edaEsc(raw) + '</pre></details>';
}
function __edaRenderDiagFold(ex, isEn) {
  if (!ex) return '';
  if (ex.hasVerbatimRawLog) {
    return __edaRenderLogFold(ex.rawLog, isEn, '查看具体原始日志', 'View raw log', ex.metaDetail);
  }
  return __edaRenderLogFold(ex.raw, isEn, '查看诊断详情', 'View diagnostic detail');
}
`;
}
