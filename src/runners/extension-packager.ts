import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import vm from 'node:vm';
import { unzipSync } from 'fflate';
import {
  buildCompanionEextArchive,
  EDA_BENCH_EXTENSION_UUID,
  type CompanionExtensionOptions,
  type JlcExtensionManifest,
} from '../core/jlc-extension.js';
import { detectCli } from '../drivers/lceda-cli.js';

const execFileAsync = promisify(execFile);

export interface ExtensionBuildResult {
  ok: boolean;
  eextPath: string;
  unpackedDir?: string;
  reportJsonPath: string;
  sha256: string;
  sizeBytes: number;
  fileList: string[];
  exportedFunctions: string[];
  manifest: JlcExtensionManifest;
}

export interface CliJsonEnvelope {
  ok: boolean;
  value?: unknown;
  error?: { code?: string; message?: string };
}

export type ExtensionCliExecFn = (
  executable: string,
  args: string[],
  timeoutMs: number,
) => Promise<CliJsonEnvelope>;

export interface ExtensionInstallResult {
  ok: boolean;
  action: 'install' | 'uninstall';
  cliOk: boolean;
  cliVersion: string;
  authLoggedIn?: boolean | null;
  uuid: string;
  eextPath?: string;
  build?: ExtensionBuildResult;
  sessionClosed: boolean;
  sessionCloseWarning?: string;
  statusFlagsApplied: Record<string, boolean>;
  registeredInSession: boolean;
  liveInvokeResult?: unknown;
  manualImportHint?: string;
  error?: string;
}

function parseJsonEnvelope(stdout: string, stderr: string): CliJsonEnvelope {
  const combined = stdout.trim();
  if (combined) {
    try {
      return JSON.parse(combined) as CliJsonEnvelope;
    } catch {
      const idx = combined.lastIndexOf('{"ok"');
      if (idx >= 0) {
        try {
          return JSON.parse(combined.slice(idx)) as CliJsonEnvelope;
        } catch {
          // fall through
        }
      }
    }
  }
  return { ok: false, error: { code: 'NON_JSON', message: (stderr || stdout || 'Empty CLI output').slice(0, 300) } };
}

async function defaultExecCli(
  executable: string,
  args: string[],
  timeoutMs: number,
): Promise<CliJsonEnvelope> {
  try {
    const { stdout, stderr } = await execFileAsync(executable, args, {
      timeout: timeoutMs,
      maxBuffer: 8 * 1024 * 1024,
      windowsHide: true,
    });
    return parseJsonEnvelope(stdout, stderr);
  } catch (err) {
    const e = err as { stdout?: string; stderr?: string; message?: string };
    if (e.stdout) {
      const parsed = parseJsonEnvelope(e.stdout, e.stderr ?? '');
      if (parsed.error || parsed.ok !== undefined) return parsed;
    }
    return { ok: false, error: { code: 'EXEC_FAILED', message: e.message ?? String(err) } };
  }
}

/**
 * Verifies the compiled browser IIFE exports every `registerFn` referenced in `extension.json`
 * inside an isolated `node:vm` sandbox (zero side effects).
 */
export function verifyEntryBundleExports(
  entryScript: string,
  manifest: JlcExtensionManifest,
): string[] {
  const sandbox: Record<string, unknown> = { console };
  const ctx = vm.createContext(sandbox);
  vm.runInContext(entryScript, ctx, { filename: 'dist/index.js', timeout: 2000 });
  const exported = sandbox.edaEsbuildExportName as Record<string, unknown> | undefined;
  if (!exported || typeof exported !== 'object') {
    throw new Error('dist/index.js did not define global edaEsbuildExportName');
  }
  const fnNames = Object.keys(exported).filter((k) => typeof exported[k] === 'function');
  const requiredFns = new Set<string>(['activate']);
  for (const env of [manifest.headerMenus.home, manifest.headerMenus.sch, manifest.headerMenus.pcb]) {
    for (const top of env) {
      for (const item of top.menuItems) requiredFns.add(item.registerFn);
    }
  }
  for (const req of requiredFns) {
    if (!fnNames.includes(req)) {
      throw new Error(`Missing exported registerFn "${req}" in edaEsbuildExportName`);
    }
  }
  return fnNames.sort();
}

/**
 * Builds, validates (ZIP unzip + `node:vm` export contract + SHA-256), and writes the official `.eext` file.
 */
export async function buildCompanionEextPackage(
  opts: CompanionExtensionOptions & { outDir: string; writeUnpacked?: boolean },
): Promise<ExtensionBuildResult> {
  const outDir = path.resolve(opts.outDir);
  await mkdir(outDir, { recursive: true });

  const archive = buildCompanionEextArchive(opts);
  const exportedFunctions = verifyEntryBundleExports(archive.entryScript, archive.manifest);

  // Round-trip unzip verification to guarantee valid DEFLATE ZIP integrity
  const unzipped = unzipSync(archive.zipBytes);
  for (const f of archive.fileList) {
    if (!unzipped[f] || unzipped[f]!.length === 0) {
      throw new Error(`Archive integrity check failed for entry: ${f}`);
    }
  }

  const fileName = `${archive.manifest.name}_v${archive.manifest.version}.eext`;
  const eextPath = path.join(outDir, fileName);
  await writeFile(eextPath, archive.zipBytes);

  let unpackedDir: string | undefined;
  if (opts.writeUnpacked) {
    unpackedDir = path.join(outDir, 'unpacked');
    for (const [rel, bytes] of Object.entries(archive.files)) {
      const target = path.join(unpackedDir, rel);
      await mkdir(path.dirname(target), { recursive: true });
      await writeFile(target, bytes);
    }
  }

  const sha256 = createHash('sha256').update(archive.zipBytes).digest('hex');
  const reportJsonPath = path.join(outDir, 'extension-build-report.json');
  const result: ExtensionBuildResult = {
    ok: true,
    eextPath,
    unpackedDir,
    reportJsonPath,
    sha256,
    sizeBytes: archive.zipBytes.length,
    fileList: archive.fileList,
    exportedFunctions,
    manifest: archive.manifest,
  };
  await writeFile(reportJsonPath, `${JSON.stringify(result, null, 2)}\n`, 'utf8');
  return result;
}

function isUuidRegisteredInFunctions(value: unknown, uuid: string): boolean {
  if (!value) return false;
  const raw = JSON.stringify(value).toLowerCase();
  return raw.includes(uuid.toLowerCase());
}

/**
 * Closes ONLY the bare headless session owned by this invocation, falling back from
 * `session close --destroy` to `session abort` if close fails (matches `LcedaCliDriver.closeSession`).
 * Never enumerates or touches user GUI sessions.
 */
async function closeOwnedHeadlessSession(
  execCli: ExtensionCliExecFn,
  executable: string,
  sessionId: string,
): Promise<{ closed: boolean; warning?: string }> {
  let closeRes: CliJsonEnvelope;
  try {
    closeRes = await execCli(executable, ['session', 'close', '--session', sessionId, '--destroy'], 15_000);
  } catch (err) {
    closeRes = { ok: false, error: { code: 'CLOSE_THREW', message: String(err) } };
  }
  if (closeRes.ok) return { closed: true };

  let abortRes: CliJsonEnvelope;
  try {
    abortRes = await execCli(executable, ['session', 'abort', '--session', sessionId], 15_000);
  } catch (err) {
    abortRes = { ok: false, error: { code: 'ABORT_THREW', message: String(err) } };
  }
  if (abortRes.ok) return { closed: true };

  const closeMsg = closeRes.error?.message ?? closeRes.error?.code ?? 'session close failed';
  const abortMsg = abortRes.error?.message ?? abortRes.error?.code ?? 'session abort failed';
  return {
    closed: false,
    warning: `Owned headless session ${sessionId} failed to close (close: ${closeMsg}; abort: ${abortMsg})`,
  };
}

/**
 * Installs the `.eext` Companion Extension directly into the local JLCEDA Pro desktop client
 * using an isolated bare headless session (`lceda-pro extension install --path`), enables
 * external interactions + header menu visibility, verifies registration via `functions`, and
 * optionally live-invokes `getCompanionStatus`. Always closes its bare session (0 leaks).
 */
export async function installCompanionEextIntoJlc(opts: CompanionExtensionOptions & {
  outDir: string;
  verifyInvoke?: boolean;
  executableOverride?: string;
  cliVersionOverride?: string;
  execCli?: ExtensionCliExecFn;
}): Promise<ExtensionInstallResult> {
  const build = await buildCompanionEextPackage({ ...opts, outDir: opts.outDir, writeUnpacked: true });
  const uuid = build.manifest.uuid;
  const execCli = opts.execCli ?? defaultExecCli;

  let executable = opts.executableOverride;
  let cliVersion = opts.cliVersionOverride ?? '';
  if (!executable) {
    const det = await detectCli();
    if (!det.ok) {
      return {
        ok: false,
        action: 'install',
        cliOk: false,
        cliVersion: '',
        uuid,
        eextPath: build.eextPath,
        build,
        sessionClosed: true,
        statusFlagsApplied: {},
        registeredInSession: false,
        error: det.warnings[0] ?? 'JLCEDA Pro CLI not detected',
      };
    }
    executable = det.executable;
    cliVersion = det.version;
  }

  const authRes = await execCli(executable, ['auth', 'status'], 10_000);
  const authLoggedIn =
    authRes.ok && authRes.value && typeof (authRes.value as { loggedIn?: unknown }).loggedIn === 'boolean'
      ? (authRes.value as { loggedIn: boolean }).loggedIn
      : null;

  const openRes = await execCli(executable, ['open', '--headless'], 45_000);
  const sid =
    openRes.ok && openRes.value && typeof (openRes.value as { sessionId?: string }).sessionId === 'string'
      ? (openRes.value as { sessionId: string }).sessionId
      : '';
  if (!sid) {
    return {
      ok: false,
      action: 'install',
      cliOk: true,
      cliVersion,
      authLoggedIn,
      uuid,
      eextPath: build.eextPath,
      build,
      sessionClosed: true,
      statusFlagsApplied: {},
      registeredInSession: false,
      error: openRes.error?.message ?? 'Failed to open bare headless session',
    };
  }

  const statusFlagsApplied: Record<string, boolean> = {};
  let registeredInSession = false;
  let liveInvokeResult: unknown;
  let sessionClosed = false;
  let sessionCloseWarning: string | undefined;
  let installError: string | undefined;
  let manualImportHint: string | undefined;

  try {
    const inst = await execCli(
      executable,
      ['extension', 'install', '--session', sid, '--path', build.eextPath],
      45_000,
    );
    if (!inst.ok || inst.value !== true) {
      manualImportHint =
        `In JLCEDA Pro, sign in and re-run "eda-bench extension install", or import manually via 设置 -> 扩展管理器 -> 导入本地扩展: ${build.eextPath}`;
      installError = !inst.ok
        ? (inst.error?.message ?? 'extension install returned ok:false')
        : authLoggedIn === false
          ? 'JLCEDA Pro rejected CLI extension install (value:false) while client auth status is logged_out (HALF_OFFLINE).'
          : 'JLCEDA Pro extension install returned value:false.';
    } else {
      // Allow IndexedDB + command space registration to settle
      if (!opts.execCli) await new Promise((r) => setTimeout(r, 1200));

      for (const flag of ['isEnable', 'isAllowExternalInteractions', 'isShowAtHeaderMenu']) {
        const setRes = await execCli(
          executable,
          ['extension', 'set-status', '--session', sid, '--uuid', uuid, '--status-name', flag, '--status'],
          20_000,
        );
        statusFlagsApplied[flag] = Boolean(setRes.ok && setRes.value === true);
      }

      const fnRes = await execCli(executable, ['functions', '--session', sid], 20_000);
      registeredInSession = Boolean(fnRes.ok && isUuidRegisteredInFunctions(fnRes.value, uuid));

      if (opts.verifyInvoke !== false) {
        const verifyCode =
          'const m=await eda.sys_FileSystem.getExtensionFile("extension.json");' +
          'const i=await eda.sys_FileSystem.getExtensionFile("iframe/index.html");' +
          'const d=await eda.sys_FileSystem.getExtensionFile("dist/index.js");' +
          'return { ok: Boolean(m && i && d), manifest: m ? JSON.parse(await m.text()).name : null };';
        const inv = await execCli(
          executable,
          ['invoke', '--session', sid, '--ext-uuid', uuid, '--code', verifyCode],
          20_000,
        );
        liveInvokeResult = inv.ok ? inv.value : inv.error;
        if (inv.ok && inv.value && (inv.value as { ok?: boolean }).ok === true) {
          registeredInSession = true;
        }
      }
    }
  } finally {
    const closeOutcome = await closeOwnedHeadlessSession(execCli, executable, sid);
    sessionClosed = closeOutcome.closed;
    sessionCloseWarning = closeOutcome.warning;
  }

  const finalError =
    installError && sessionCloseWarning
      ? `${installError}; ${sessionCloseWarning}`
      : (installError ?? sessionCloseWarning);

  return {
    ok: !installError && registeredInSession && sessionClosed,
    action: 'install',
    cliOk: true,
    cliVersion,
    authLoggedIn,
    uuid,
    eextPath: build.eextPath,
    build,
    sessionClosed,
    ...(sessionCloseWarning ? { sessionCloseWarning } : {}),
    statusFlagsApplied,
    registeredInSession,
    liveInvokeResult,
    manualImportHint,
    error: finalError,
  };
}

/**
 * Uninstalls the Companion Extension cleanly from JLCEDA Pro using a bare headless session.
 */
export async function uninstallCompanionEextFromJlc(opts: {
  uuid?: string;
  executableOverride?: string;
  cliVersionOverride?: string;
  execCli?: ExtensionCliExecFn;
} = {}): Promise<ExtensionInstallResult> {
  const uuid = opts.uuid ?? EDA_BENCH_EXTENSION_UUID;
  const execCli = opts.execCli ?? defaultExecCli;

  let executable = opts.executableOverride;
  let cliVersion = opts.cliVersionOverride ?? '';
  if (!executable) {
    const det = await detectCli();
    if (!det.ok) {
      return {
        ok: false,
        action: 'uninstall',
        cliOk: false,
        cliVersion: '',
        uuid,
        sessionClosed: true,
        statusFlagsApplied: {},
        registeredInSession: false,
        error: det.warnings[0] ?? 'JLCEDA Pro CLI not detected',
      };
    }
    executable = det.executable;
    cliVersion = det.version;
  }

  const openRes = await execCli(executable, ['open', '--headless'], 45_000);
  const sid =
    openRes.ok && openRes.value && typeof (openRes.value as { sessionId?: string }).sessionId === 'string'
      ? (openRes.value as { sessionId: string }).sessionId
      : '';
  if (!sid) {
    return {
      ok: false,
      action: 'uninstall',
      cliOk: true,
      cliVersion,
      uuid,
      sessionClosed: true,
      statusFlagsApplied: {},
      registeredInSession: false,
      error: openRes.error?.message ?? 'Failed to open bare headless session',
    };
  }

  let uninstallOk = false;
  let uninstallError: string | undefined;
  let sessionClosed = false;
  let sessionCloseWarning: string | undefined;
  try {
    const res = await execCli(
      executable,
      ['extension', 'uninstall', '--session', sid, '--uuid', uuid],
      30_000,
    );
    uninstallOk = Boolean(res.ok);
    if (!uninstallOk) uninstallError = res.error?.message ?? 'extension uninstall failed';
  } finally {
    const closeOutcome = await closeOwnedHeadlessSession(execCli, executable, sid);
    sessionClosed = closeOutcome.closed;
    sessionCloseWarning = closeOutcome.warning;
  }

  const finalError =
    uninstallError && sessionCloseWarning
      ? `${uninstallError}; ${sessionCloseWarning}`
      : (uninstallError ?? sessionCloseWarning);

  return {
    ok: uninstallOk && sessionClosed,
    action: 'uninstall',
    cliOk: true,
    cliVersion,
    uuid,
    sessionClosed,
    ...(sessionCloseWarning ? { sessionCloseWarning } : {}),
    statusFlagsApplied: {},
    registeredInSession: false,
    error: finalError,
  };
}
