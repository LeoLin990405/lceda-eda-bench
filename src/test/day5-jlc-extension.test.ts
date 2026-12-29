import assert from 'node:assert/strict';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { unzipSync } from 'fflate';
import {
  buildCompanionEextArchive,
  buildCompanionExtensionManifest,
  buildCompanionLogoPng,
  EDA_BENCH_EXTENSION_UUID,
  validateExtensionUuid,
} from '../core/jlc-extension.js';
import { executeMcpTool } from '../mcp/tools.js';
import {
  buildCompanionEextPackage,
  installCompanionEextIntoJlc,
  uninstallCompanionEextFromJlc,
  type ExtensionCliExecFn,
} from '../runners/extension-packager.js';
import { startStudioServer } from '../studio/server.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..', '..');

test('Day 5 pure .eext builder produces valid UUID, official manifest, 64x64 PNG, DEFLATE ZIP & runnable browser IIFE', async () => {
  assert.equal(validateExtensionUuid(EDA_BENCH_EXTENSION_UUID), true);
  assert.equal(validateExtensionUuid('00000000000000000000000000000000'), false);
  assert.equal(validateExtensionUuid('not-a-valid-uuid'), false);

  const manifest = buildCompanionExtensionManifest({ studioUrl: 'http://127.0.0.1:4546/' });
  assert.equal(manifest.entry, './dist/index');
  assert.equal(manifest.images.logo, './images/logo.png');
  assert.ok(manifest.headerMenus.home.length === 1);
  assert.ok(manifest.headerMenus.sch.length === 1);
  assert.ok(manifest.headerMenus.pcb.length === 1);

  const png = buildCompanionLogoPng();
  assert.deepEqual([...png.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
  assert.ok(png.length > 100);

  const archive = buildCompanionEextArchive({ studioUrl: 'http://127.0.0.1:4546' });
  const unzipped = unzipSync(archive.zipBytes);
  assert.deepEqual(Object.keys(unzipped).sort(), [
    'README.md',
    'dist/index.js',
    'extension.json',
    'iframe/index.html',
    'images/logo.png',
    'locales/en.json',
    'locales/zh-Hans.json',
  ]);
  assert.ok(archive.iframeHtml.includes('http://127.0.0.1:4546'));
  assert.ok(archive.iframeHtml.includes('eda.sys_PanelControl'));

  // Execute dist/index.js inside a real browser-like VM sandbox with mocked JLCEDA Pro APIs
  const toasts: Array<{ msg: string; type: string }> = [];
  const iframeCalls: unknown[] = [];
  const panelCalls: string[] = [];
  const mockEda = {
    sys_Message: {
      showToastMessage: (msg: string, type: string) => toasts.push({ msg, type }),
    },
    sys_IFrame: {
      openIFrame: async (...args: unknown[]) => {
        iframeCalls.push(args);
        return true;
      },
    },
    sys_PanelControl: {
      openBottomPanel: async () => panelCalls.push('bottom'),
      openRightPanel: async () => panelCalls.push('right'),
    },
    sys_Dialog: {
      showInformationMessage: () => {},
    },
    sys_Window: {
      open: () => {},
    },
    dmt_Project: {
      getCurrentProjectInfo: async () => ({ friendlyName: 'Board7_4Layer', uuid: 'proj-7' }),
    },
    sys_ClientUrl: {
      request: async (url: string) => ({
        ok: true,
        status: 200,
        text: async () =>
          url.endsWith('/api/decisions')
            ? JSON.stringify({ ok: true, activeDecisions: [{ id: 'DEC-1' }], headHash: 'abc123' })
            : JSON.stringify({ summary: { watchableProjects: [] } }),
      }),
    },
  };

  const sandbox: Record<string, unknown> = { eda: mockEda, console };
  const ctx = vm.createContext(sandbox);
  vm.runInContext(archive.entryScript, ctx, { filename: 'dist/index.js' });
  const mod = sandbox.edaEsbuildExportName as Record<string, (...a: unknown[]) => Promise<unknown>>;

  const opened = await mod.openCompanionPanel!();
  assert.equal(opened, true);
  assert.equal(iframeCalls.length, 1);
  assert.equal((iframeCalls[0] as unknown[])[0], '/iframe/index.html');

  const decRes = (await mod.checkDecisionLocks!()) as { ok: boolean; activeCount: number; chainValid: boolean };
  assert.equal(decRes.ok, true);
  assert.equal(decRes.activeCount, 1);
  assert.equal(decRes.chainValid, true);

  const panelsOk = await mod.toggleReviewPanels!();
  assert.equal(panelsOk, true);
  assert.deepEqual(panelCalls, ['bottom', 'right']);

  const status = (await mod.getCompanionStatus!()) as { ok: boolean; uuid: string; project: { name: string } };
  assert.equal(status.ok, true);
  assert.equal(status.uuid, EDA_BENCH_EXTENSION_UUID);
  assert.equal(status.project.name, 'Board7_4Layer');
  assert.ok(toasts.length >= 2);
});

test('Day 5 extension packager, install/uninstall lifecycle, Studio CORS+.eext download & MCP #15 eda_manage_extension', async () => {
  const tmp = await mkdtemp(path.join(os.tmpdir(), 'eda-day5-ext-'));
  try {
    // 1. Build verified .eext package
    const buildRes = await buildCompanionEextPackage({
      outDir: path.join(tmp, 'build'),
      studioUrl: 'http://127.0.0.1:4173',
      writeUnpacked: true,
    });
    assert.equal(buildRes.ok, true);
    assert.equal(buildRes.sha256.length, 64);
    assert.ok((await stat(buildRes.eextPath)).size > 2000);
    assert.ok(buildRes.exportedFunctions.includes('openCompanionPanel'));
    assert.ok(buildRes.exportedFunctions.includes('getCompanionStatus'));

    // 2. Mocked JLCEDA CLI install -> set-status -> functions -> invoke -> session close
    const seenCmds: string[][] = [];
    const mockExec: ExtensionCliExecFn = async (_exe, args) => {
      seenCmds.push(args);
      if (args[0] === 'auth') return { ok: true, value: { status: 'logged_in', loggedIn: true } };
      if (args[0] === 'open') return { ok: true, value: { sessionId: 'ext-s1' } };
      if (args[0] === 'extension' && args[1] === 'install') return { ok: true, value: true };
      if (args[0] === 'extension' && args[1] === 'set-status') return { ok: true, value: true };
      if (args[0] === 'extension' && args[1] === 'uninstall') return { ok: true, value: true };
      if (args[0] === 'functions') {
        return { ok: true, value: [{ uuid: EDA_BENCH_EXTENSION_UUID, name: 'lceda-eda-bench-companion' }] };
      }
      if (args[0] === 'invoke') {
        assert.ok(args.includes('--code'), 'V4.1.148 invoke requires --code');
        return { ok: true, value: { ok: true, manifest: 'lceda-eda-bench-companion' } };
      }
      if (args[0] === 'session' && args[1] === 'close') return { ok: true, value: true };
      return { ok: false, error: { code: 'UNEXPECTED', message: args.join(' ') } };
    };

    const instRes = await installCompanionEextIntoJlc({
      outDir: path.join(tmp, 'inst'),
      executableOverride: '/mock/lceda-pro',
      cliVersionOverride: '4.1.148-mock',
      execCli: mockExec,
    });
    assert.equal(instRes.ok, true);
    assert.equal(instRes.registeredInSession, true);
    assert.equal(instRes.sessionClosed, true);
    assert.equal(instRes.statusFlagsApplied.isEnable, true);
    assert.equal(instRes.statusFlagsApplied.isAllowExternalInteractions, true);
    assert.equal(instRes.statusFlagsApplied.isShowAtHeaderMenu, true);
    assert.equal((instRes.liveInvokeResult as { ok?: boolean })?.ok, true);

    // 2b. Honest logged_out rejection handling (never falsely reports ok:true on value:false)
    const loggedOutExec: ExtensionCliExecFn = async (_exe, args) => {
      if (args[0] === 'auth') return { ok: true, value: { status: 'logged_out', loggedIn: false } };
      if (args[0] === 'open') return { ok: true, value: { sessionId: 'ext-s2' } };
      if (args[0] === 'extension' && args[1] === 'install') return { ok: true, value: false };
      if (args[0] === 'session' && args[1] === 'close') return { ok: true, value: true };
      return { ok: false, error: { code: 'UNEXPECTED', message: args.join(' ') } };
    };
    const loggedOutRes = await installCompanionEextIntoJlc({
      outDir: path.join(tmp, 'inst-logged-out'),
      executableOverride: '/mock/lceda-pro',
      cliVersionOverride: '4.1.148-mock',
      execCli: loggedOutExec,
    });
    assert.equal(loggedOutRes.ok, false);
    assert.equal(loggedOutRes.authLoggedIn, false);
    assert.equal(loggedOutRes.sessionClosed, true);
    assert.ok((loggedOutRes.error ?? '').includes('logged_out'));
    assert.ok((loggedOutRes.manualImportHint ?? '').includes('.eext'));

    const uninstRes = await uninstallCompanionEextFromJlc({
      executableOverride: '/mock/lceda-pro',
      cliVersionOverride: '4.1.148-mock',
      execCli: mockExec,
    });
    assert.equal(uninstRes.ok, true);
    assert.equal(uninstRes.sessionClosed, true);
    assert.ok(seenCmds.some((c) => c[0] === 'extension' && c[1] === 'uninstall'));

    // 3. MCP Tool #15 eda_manage_extension
    const mcpBuild = await executeMcpTool(
      'eda_manage_extension',
      { action: 'build', outDir: path.join(tmp, 'mcp-ext') },
      { repoRoot: REPO_ROOT },
    );
    assert.ok(!mcpBuild.isError);
    const mcpPayload = JSON.parse(mcpBuild.content[0]!.text) as { ok: boolean; eextPath: string };
    assert.equal(mcpPayload.ok, true);
    assert.ok(mcpPayload.eextPath.endsWith('.eext'));

    // 4. Studio CORS preflight + /api/extension/manifest + /api/extension/download
    const studio = await startStudioServer({
      repoRoot: REPO_ROOT,
      runsDir: path.join(tmp, 'studio-runs'),
      decisionsStorePath: path.join(tmp, 'decisions.jsonl'),
      port: 0,
      cliVersionOverride: '4.1.148-mock',
    });
    try {
      const optRes = await fetch(`${studio.url}/api/decisions`, { method: 'OPTIONS' });
      assert.equal(optRes.status, 204);
      assert.equal(optRes.headers.get('access-control-allow-origin'), '*');

      const manRes = await fetch(`${studio.url}/api/extension/manifest`);
      assert.equal(manRes.status, 200);
      assert.equal(manRes.headers.get('access-control-allow-origin'), '*');
      const manJson = (await manRes.json()) as { uuid: string; name: string };
      assert.equal(manJson.uuid, EDA_BENCH_EXTENSION_UUID);

      const dlRes = await fetch(`${studio.url}/api/extension/download`);
      assert.equal(dlRes.status, 200);
      assert.ok((dlRes.headers.get('content-disposition') ?? '').includes('.eext'));
      const dlBytes = new Uint8Array(await dlRes.arrayBuffer());
      const dlUnzipped = unzipSync(dlBytes);
      assert.ok(dlUnzipped['extension.json']);
      assert.ok(dlUnzipped['dist/index.js']);
      assert.ok(dlUnzipped['iframe/index.html']);
    } finally {
      await studio.close();
    }
  } finally {
    await rm(tmp, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  }
});
