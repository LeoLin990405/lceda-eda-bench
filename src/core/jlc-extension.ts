import { strToU8, zipSync } from 'fflate';
import {
  buildCompanionIframeHtml,
  buildCompanionLogoPng,
  normalizeStudioBaseUrl,
} from './jlc-extension-iframe.js';

export { buildCompanionLogoPng };

/**
 * Pure JLCEDA Pro official `.eext` Companion Extension builder.
 * Matches `easyeda/easyeda-api-sdk` (`extension.json`, browser IIFE `edaEsbuildExportName`,
 * `/iframe/index.html`, `./images/logo.png`, DEFLATE `.eext` ZIP).
 * Zero Node.js I/O — satisfies INV-SDD-1.
 */
export const EDA_BENCH_EXTENSION_UUID = 'edab34c401a84f0e9b2d71c6f5e8a901';
export const EDA_BENCH_EXTENSION_NAME = 'lceda-eda-bench-companion';
export const EDA_BENCH_EXTENSION_VERSION = '1.0.0';
const DETERMINISTIC_ZIP_MTIME = new Date(Date.UTC(2026, 0, 1, 0, 0, 0));

export interface CompanionExtensionOptions {
  uuid?: string;
  version?: string;
  studioUrl?: string;
  publisher?: string;
}

export interface JlcExtensionMenuItem {
  id: string;
  title: string;
  registerFn: string;
}

export interface JlcExtensionTopMenu {
  id: string;
  title: string;
  menuItems: JlcExtensionMenuItem[];
}

export interface JlcExtensionManifest {
  name: string;
  uuid: string;
  displayName: string;
  description: string;
  version: string;
  publisher: string;
  engines: { eda: string };
  license: string;
  repository: { type: string; url: string };
  categories: string;
  keywords: string[];
  images: { logo: string };
  homepage: string;
  bugs: string;
  activationEvents: Record<string, unknown>;
  entry: string;
  dependentExtensions: Record<string, unknown>;
  headerMenus: {
    home: JlcExtensionTopMenu[];
    sch: JlcExtensionTopMenu[];
    pcb: JlcExtensionTopMenu[];
  };
}

export interface CompanionEextArchive {
  manifest: JlcExtensionManifest;
  fileList: string[];
  files: Record<string, Uint8Array>;
  zipBytes: Uint8Array;
  entryScript: string;
  iframeHtml: string;
}

/** Matches official `easyeda-api-sdk/build/utils.ts` UUID validation rule. */
export function validateExtensionUuid(uuid?: string): boolean {
  if (!uuid) return false;
  const trimmed = uuid.trim();
  return /^[a-z0-9]{32}$/.test(trimmed) && trimmed !== '00000000000000000000000000000000';
}

export function buildCompanionExtensionManifest(
  opts: CompanionExtensionOptions = {},
): JlcExtensionManifest {
  const uuid = validateExtensionUuid(opts.uuid) ? opts.uuid!.trim() : EDA_BENCH_EXTENSION_UUID;
  const version = (opts.version ?? EDA_BENCH_EXTENSION_VERSION).trim() || EDA_BENCH_EXTENSION_VERSION;
  const publisher = (opts.publisher ?? 'LeoLin990405').trim() || 'LeoLin990405';

  const makeItems = (prefix: string): JlcExtensionMenuItem[] => [
    { id: `${prefix}_openPanel`, title: '打开伴生验收面板 (IFrame)', registerFn: 'openCompanionPanel' },
    { id: `${prefix}_liveAudit`, title: '一键挂载 Cmd+S 实时伴生体检', registerFn: 'runLiveAudit' },
    { id: `${prefix}_checkLocks`, title: '核验 memfw 决策防误改锁', registerFn: 'checkDecisionLocks' },
    { id: `${prefix}_togglePanels`, title: '展开底部日志与属性面板', registerFn: 'toggleReviewPanels' },
    { id: `${prefix}_openStudio`, title: '在浏览器打开 EDA-Bench Studio', registerFn: 'openStudioExternal' },
    { id: `${prefix}_about`, title: '关于 EDA-Bench Companion...', registerFn: 'aboutExtension' },
  ];

  return {
    name: EDA_BENCH_EXTENSION_NAME,
    uuid,
    displayName: 'EDA-Bench 硬件裁判与实时伴生',
    description:
      '嘉立创EDA专业版官方原生伴生扩展：内嵌 IFrame 验收面板、一键挂载 Cmd+S 实时五层体检、memfw SHA-256 决策锁核验与 Studio 双向联动。#嘉立创EDA AI生态热身赛',
    version,
    publisher,
    engines: { eda: '>=3.2.0' },
    license: 'MIT',
    repository: {
      type: 'github',
      url: 'https://github.com/LeoLin990405/lceda-eda-bench',
    },
    categories: 'Other',
    keywords: ['EDA-Bench', 'DRC', 'DFM', 'LCSC', 'BOM', 'AI', 'Judge'],
    images: { logo: './images/logo.png' },
    homepage: 'https://leolin990405.github.io/lceda-eda-bench/',
    bugs: 'https://github.com/LeoLin990405/lceda-eda-bench/issues',
    activationEvents: {},
    entry: './dist/index',
    dependentExtensions: {},
    headerMenus: {
      home: [{ id: 'edaBenchHomeMenu', title: 'EDA-Bench 裁判台', menuItems: makeItems('home') }],
      sch: [{ id: 'edaBenchSchMenu', title: 'EDA-Bench 裁判台', menuItems: makeItems('sch') }],
      pcb: [{ id: 'edaBenchPcbMenu', title: 'EDA-Bench 裁判台', menuItems: makeItems('pcb') }],
    },
  };
}

/**
 * Generates the official browser IIFE bundle exporting `edaEsbuildExportName`,
 * using real JLCEDA Pro `V4.1.148` APIs (`sys_IFrame`, `sys_Message`, `sys_PanelControl`,
 * `sys_ClientUrl`, `sys_Dialog`, `sys_Window`, `dmt_Project`).
 */
export function buildCompanionEntryScript(opts: CompanionExtensionOptions = {}): string {
  const manifest = buildCompanionExtensionManifest(opts);
  const studioUrl = normalizeStudioBaseUrl(opts.studioUrl);

  return `"use strict";
var edaEsbuildExportName = (function () {
  var META = ${JSON.stringify({
    name: manifest.name,
    uuid: manifest.uuid,
    version: manifest.version,
    studioUrl,
  })};

  function getEda() {
    return typeof eda !== "undefined" ? eda : (typeof globalThis !== "undefined" ? globalThis.eda : undefined);
  }

  function showToast(message, type, timer, bottomPanel) {
    var api = getEda();
    if (api && api.sys_Message && typeof api.sys_Message.showToastMessage === "function") {
      api.sys_Message.showToastMessage(message, type || "info", timer === undefined ? 4 : timer, bottomPanel);
    }
  }

  function activate(status, arg) {
    return {
      ok: true,
      name: META.name,
      uuid: META.uuid,
      version: META.version,
      status: status || "activated",
      arg: arg || null,
    };
  }

  async function openCompanionPanel() {
    var api = getEda();
    if (!api || !api.sys_IFrame || typeof api.sys_IFrame.openIFrame !== "function") {
      showToast("EDA-Bench: 当前环境不支持 sys_IFrame 面板", "warn", 4);
      return false;
    }
    return await api.sys_IFrame.openIFrame(
      "/iframe/index.html",
      480,
      640,
      "eda-bench-companion-panel",
      {
        title: "EDA-Bench 硬件裁判与实时伴生 v" + META.version,
        minimizeButton: true,
        maximizeButton: true,
        grayscaleMask: false,
      }
    );
  }

  async function requestStudioJson(path, method, payload) {
    var api = getEda();
    var url = META.studioUrl + path;
    if (api && api.sys_ClientUrl && typeof api.sys_ClientUrl.request === "function") {
      var body = payload !== undefined ? JSON.stringify(payload) : undefined;
      var headers = payload !== undefined ? { "content-type": "application/json" } : undefined;
      var resp = await api.sys_ClientUrl.request(url, method || "GET", body, headers ? { headers: headers } : undefined);
      var text = await resp.text();
      return { ok: resp.ok, status: resp.status, data: text ? JSON.parse(text) : {} };
    }
    if (typeof fetch === "function") {
      var fResp = await fetch(url, {
        method: method || "GET",
        headers: payload !== undefined ? { "content-type": "application/json" } : undefined,
        body: payload !== undefined ? JSON.stringify(payload) : undefined,
      });
      var fData = await fResp.json().catch(function () { return {}; });
      return { ok: fResp.ok, status: fResp.status, data: fData };
    }
    throw new Error("Neither eda.sys_ClientUrl.request nor fetch is available");
  }

  async function runLiveAudit() {
    try {
      var sessResp = await requestStudioJson("/api/jlc-sessions", "GET");
      var projects = (sessResp.data && sessResp.data.summary && sessResp.data.summary.watchableProjects) || [];
      if (!projects.length) {
        showToast("EDA-Bench: 未发现可挂载的本地 .eprj3 工程，请先保存本地工程", "warn", 5, "log");
        return { ok: false, reason: "NO_LOCAL_EPRJ3" };
      }
      var target = projects[0];
      var attachResp = await requestStudioJson("/api/jlc-sessions/attach", "POST", {
        sessionId: target.sessionId,
        startWatch: true,
        asyncInitialCheck: true,
      });
      if (attachResp.ok) {
        showToast("EDA-Bench 已挂载实时伴生：" + target.projectName + "（按 Cmd+S 自动复验）", "success", 5, "log");
        return { ok: true, attached: target.projectName, workspaceId: attachResp.data.workspace && attachResp.data.workspace.id };
      }
      showToast("EDA-Bench 挂载失败: HTTP " + attachResp.status, "error", 5, "log");
      return { ok: false, status: attachResp.status };
    } catch (err) {
      showToast("EDA-Bench Studio 未启动或未开启外部交互权限：" + String(err), "warn", 6, "log");
      return { ok: false, error: String(err) };
    }
  }

  async function checkDecisionLocks() {
    try {
      var resp = await requestStudioJson("/api/decisions", "GET");
      var active = (resp.data && resp.data.activeDecisions) || [];
      var valid = Boolean(resp.data && (resp.data.ok === true || resp.data.chainValid === true));
      var msg = "EDA-Bench memfw 决策锁: " + active.length + " 条活跃，SHA-256 哈希链 " + (valid ? "校验通过" : "异常");
      showToast(msg, valid ? "success" : "error", 5, "log");
      return { ok: true, activeCount: active.length, chainValid: valid };
    } catch (err) {
      showToast("无法连接本机 EDA-Bench Studio (" + META.studioUrl + "): " + String(err), "warn", 5);
      return { ok: false, error: String(err) };
    }
  }

  async function toggleReviewPanels() {
    var api = getEda();
    if (!api || !api.sys_PanelControl) return false;
    try {
      if (typeof api.sys_PanelControl.openBottomPanel === "function") await api.sys_PanelControl.openBottomPanel();
      if (typeof api.sys_PanelControl.openRightPanel === "function") await api.sys_PanelControl.openRightPanel();
      showToast("EDA-Bench: 已展开底部日志/DRC 与右侧属性面板", "info", 3);
      return true;
    } catch (err) {
      showToast("面板控制失败: " + String(err), "warn", 4);
      return false;
    }
  }

  function openStudioExternal() {
    var api = getEda();
    var target = META.studioUrl + "/";
    if (api && api.sys_Window && typeof api.sys_Window.open === "function") {
      api.sys_Window.open(target, "_blank");
      return true;
    }
    showToast("请访问本机 EDA-Bench Studio: " + target, "info", 5);
    return false;
  }

  function aboutExtension() {
    var api = getEda();
    var text =
      "EDA-Bench 硬件裁判与实时伴生 v" + META.version + "\\n" +
      "UUID: " + META.uuid + "\\n" +
      "本机 Studio 桥接: " + META.studioUrl + "\\n" +
      "功能: IFrame 伴生面板 / Cmd+S 五层体检 / memfw SHA-256 决策锁\\n" +
      "#嘉立创EDA AI生态热身赛";
    if (api && api.sys_Dialog && typeof api.sys_Dialog.showInformationMessage === "function") {
      api.sys_Dialog.showInformationMessage(text, "关于 EDA-Bench Companion");
      return true;
    }
    showToast(text, "info", 5);
    return true;
  }

  async function getCompanionStatus() {
    var api = getEda();
    var project = null;
    try {
      if (api && api.dmt_Project && typeof api.dmt_Project.getCurrentProjectInfo === "function") {
        project = (await api.dmt_Project.getCurrentProjectInfo()) || null;
      }
    } catch (e) {}
    return {
      ok: true,
      name: META.name,
      uuid: META.uuid,
      version: META.version,
      studioUrl: META.studioUrl,
      project: project ? { name: project.friendlyName || project.name || null, uuid: project.uuid || null } : null,
      capabilities: {
        sys_Message: Boolean(api && api.sys_Message),
        sys_IFrame: Boolean(api && api.sys_IFrame),
        sys_PanelControl: Boolean(api && api.sys_PanelControl),
        sys_ClientUrl: Boolean(api && api.sys_ClientUrl),
        sys_Dialog: Boolean(api && api.sys_Dialog),
        sys_Window: Boolean(api && api.sys_Window),
      },
    };
  }

  return {
    activate: activate,
    openCompanionPanel: openCompanionPanel,
    runLiveAudit: runLiveAudit,
    checkDecisionLocks: checkDecisionLocks,
    toggleReviewPanels: toggleReviewPanels,
    openStudioExternal: openStudioExternal,
    aboutExtension: aboutExtension,
    getCompanionStatus: getCompanionStatus,
  };
})();
`;
}

/**
 * Builds the complete official `.eext` archive in memory (standard DEFLATE ZIP).
 */
export function buildCompanionEextArchive(
  opts: CompanionExtensionOptions = {},
): CompanionEextArchive {
  const manifest = buildCompanionExtensionManifest(opts);
  const entryScript = buildCompanionEntryScript(opts);
  const iframeHtml = buildCompanionIframeHtml({
    studioUrl: opts.studioUrl,
    extensionVersion: manifest.version,
  });
  const logoPng = buildCompanionLogoPng();
  const readme = [
    `# ${manifest.displayName} (v${manifest.version})`,
    '',
    '嘉立创EDA专业版官方原生伴生扩展，连接本机 EDA-Bench Studio 进行 Cmd+S 实时五层体检与 memfw 决策防误改护栏。',
    '',
    '## 安装方式',
    '- 在嘉立创EDA专业版「设置 -> 扩展管理器 -> 导入本地扩展」选择本 `.eext` 文件，并勾选「允许外部交互」；',
    '- 或运行 CLI：`eda-bench extension install`。',
    '',
    '#嘉立创EDA AI生态热身赛',
  ].join('\n');

  const zhLocale = {
    'EDA-Bench 裁判台': 'EDA-Bench 裁判台',
    '打开伴生验收面板 (IFrame)': '打开伴生验收面板 (IFrame)',
    '一键挂载 Cmd+S 实时伴生体检': '一键挂载 Cmd+S 实时伴生体检',
    '核验 memfw 决策防误改锁': '核验 memfw 决策防误改锁',
    '展开底部日志与属性面板': '展开底部日志与属性面板',
    '在浏览器打开 EDA-Bench Studio': '在浏览器打开 EDA-Bench Studio',
    '关于 EDA-Bench Companion...': '关于 EDA-Bench Companion...',
  };
  const enLocale = {
    'EDA-Bench 裁判台': 'EDA-Bench Judge',
    '打开伴生验收面板 (IFrame)': 'Open Companion Panel (IFrame)',
    '一键挂载 Cmd+S 实时伴生体检': 'Attach Live Cmd+S Audit Watch',
    '核验 memfw 决策防误改锁': 'Verify memfw Decision Locks',
    '展开底部日志与属性面板': 'Open Log & Inspector Panels',
    '在浏览器打开 EDA-Bench Studio': 'Open EDA-Bench Studio in Browser',
    '关于 EDA-Bench Companion...': 'About EDA-Bench Companion...',
  };

  const rawFiles: Record<string, Uint8Array> = {
    'extension.json': strToU8(`${JSON.stringify(manifest, null, 2)}\n`),
    'dist/index.js': strToU8(entryScript),
    'iframe/index.html': strToU8(iframeHtml),
    'images/logo.png': logoPng,
    'locales/zh-Hans.json': strToU8(`${JSON.stringify(zhLocale, null, 2)}\n`),
    'locales/en.json': strToU8(`${JSON.stringify(enLocale, null, 2)}\n`),
    'README.md': strToU8(`${readme}\n`),
  };

  const fileList = Object.keys(rawFiles).sort();
  const files: Record<string, Uint8Array> = {};
  for (const key of fileList) files[key] = rawFiles[key]!;

  const zipBytes = zipSync(files, { level: 9, mtime: DETERMINISTIC_ZIP_MTIME });
  return {
    manifest,
    fileList,
    files,
    zipBytes,
    entryScript,
    iframeHtml,
  };
}
