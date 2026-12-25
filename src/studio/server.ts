import { randomUUID } from 'node:crypto';
import { mkdir, readdir, readFile, stat } from 'node:fs/promises';
import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import path from 'node:path';
import type { DecisionRule, DecisionTargetType, HardwareDecisionRecord } from '../core/decision-guard.js';
import type { EdaDriverPort } from '../core/types.js';
import { createSandboxCopy } from '../drivers/eprj3-fs.js';
import { detectCli } from '../drivers/lceda-cli.js';
import { detectNgspice } from '../drivers/ngspice-driver.js';
import { judgeProject } from '../judge/five-layer-judge.js';
import { appendDecision, loadDecisionLedger, supersedeDecision } from '../ledger/decision-store.js';
import { verifyEventLedger } from '../ledger/hash-ledger.js';
import { checkProjectAgainstDecisions } from '../runners/decision-runner.js';
import { auditProject } from '../runners/project-auditor.js';
import { findTask, TASK_REGISTRY } from '../tasks/registry.js';
import { renderStudioHtml } from './studio-ui.js';

export interface StudioServerOptions {
  repoRoot: string;
  workspaceDir?: string;
  runsDir?: string;
  decisionsStorePath?: string;
  host?: string;
  port?: number;
  driver?: EdaDriverPort;
  cliVersionOverride?: string;
}

export interface StudioServerHandle {
  url: string;
  host: string;
  port: number;
  close(): Promise<void>;
}

interface StudioSseEvent {
  type: 'stage' | 'log' | 'done' | 'error';
  ts: string;
  payload: Record<string, unknown>;
}

interface StudioJob {
  id: string;
  kind: 'audit' | 'oracle' | 'decision-check';
  status: 'running' | 'done' | 'error';
  events: StudioSseEvent[];
  clients: Set<ServerResponse>;
}

interface DiscoveredProject {
  name: string;
  eprj3Path: string;
  relPath: string;
  hasPcb: boolean;
}

interface RecentRunItem {
  name: string;
  relUrl: string;
  kind: 'audit' | 'diff';
  mtimeIso: string;
}

const MIME_BY_EXT: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml; charset=utf-8',
  '.png': 'image/png',
  '.md': 'text/markdown; charset=utf-8',
  '.csv': 'text/csv; charset=utf-8',
  '.cir': 'text/plain; charset=utf-8',
  '.jsonl': 'application/x-ndjson; charset=utf-8',
};

function isPathWithin(candidate: string, allowedRoots: string[]): boolean {
  const abs = path.resolve(candidate);
  return allowedRoots.some((root) => {
    const r = path.resolve(root);
    return abs === r || abs.startsWith(`${r}${path.sep}`);
  });
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const data = `${JSON.stringify(body, null, 2)}\n`;
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  });
  res.end(data);
}

async function readJsonBody(req: IncomingMessage, maxBytes = 256 * 1024): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > maxBytes) throw new Error('Request body exceeds 256KB limit.');
    chunks.push(buf);
  }
  const text = Buffer.concat(chunks).toString('utf8').trim();
  if (!text) return {};
  const parsed = JSON.parse(text) as unknown;
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Expected JSON object body.');
  }
  return parsed as Record<string, unknown>;
}

async function discoverProjects(roots: string[], repoRoot: string): Promise<DiscoveredProject[]> {
  const seen = new Set<string>();
  const out: DiscoveredProject[] = [];

  const scan = async (dir: string, depth: number): Promise<void> => {
    if (depth > 3) return;
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    const eprj3 = entries.find((e) => e.isFile() && e.name.endsWith('.eprj3'));
    if (eprj3) {
      const full = path.join(dir, eprj3.name);
      if (!seen.has(full)) {
        seen.add(full);
        const hasPcb = entries.some((e) => e.isDirectory() && e.name === 'pcb');
        out.push({
          name: path.basename(eprj3.name, '.eprj3'),
          eprj3Path: full,
          relPath: path.relative(repoRoot, full) || full,
          hasPcb,
        });
      }
      return;
    }
    for (const e of entries) {
      if (!e.isDirectory() || e.name.startsWith('.') || e.name === 'node_modules' || e.name === 'dist') continue;
      await scan(path.join(dir, e.name), depth + 1);
    }
  };

  for (const r of roots) await scan(r, 0);
  out.sort((a, b) => a.relPath.localeCompare(b.relPath));
  return out;
}

async function discoverRecentRuns(runsDir: string): Promise<RecentRunItem[]> {
  const items: RecentRunItem[] = [];
  const scan = async (dir: string, depth: number): Promise<void> => {
    if (depth > 2) return;
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const full = path.join(dir, e.name);
      if (e.isFile() && (e.name === 'audit-certificate.html' || e.name === 'diff-report.html')) {
        const st = await stat(full).catch(() => null);
        const rel = path.relative(runsDir, full).split(path.sep).join('/');
        items.push({
          name: path.relative(runsDir, path.dirname(full)) || e.name,
          relUrl: `/runs/${rel}`,
          kind: e.name === 'diff-report.html' ? 'diff' : 'audit',
          mtimeIso: st ? st.mtime.toISOString() : new Date(0).toISOString(),
        });
      } else if (e.isDirectory() && !e.name.startsWith('.')) {
        await scan(full, depth + 1);
      }
    }
  };
  await scan(runsDir, 0);
  items.sort((a, b) => b.mtimeIso.localeCompare(a.mtimeIso));
  return items.slice(0, 25);
}

/**
 * Creates the zero-dependency HTTP + SSE request handler for `eda-bench studio`.
 */
export function createStudioHandler(opts: StudioServerOptions): http.RequestListener {
  const repoRoot = path.resolve(opts.repoRoot);
  const workspaceDir = path.resolve(opts.workspaceDir ?? repoRoot);
  const runsDir = path.resolve(opts.runsDir ?? path.join(repoRoot, 'runs'));
  const decisionsStorePath = path.resolve(
    opts.decisionsStorePath ?? path.join(workspaceDir, '.eda-bench', 'decisions.jsonl'),
  );
  const allowedProjectRoots = [...new Set([repoRoot, workspaceDir, path.join(repoRoot, 'fixtures')])];
  const jobs = new Map<string, StudioJob>();

  const emitJob = (job: StudioJob, type: StudioSseEvent['type'], payload: Record<string, unknown>): void => {
    const ev: StudioSseEvent = { type, ts: new Date().toISOString(), payload };
    job.events.push(ev);
    const frame = `event: ${type}\ndata: ${JSON.stringify(ev)}\n\n`;
    for (const client of job.clients) {
      try {
        client.write(frame);
      } catch {
        job.clients.delete(client);
      }
    }
    if (type === 'done' || type === 'error') {
      job.status = type;
      for (const client of job.clients) {
        try {
          client.end();
        } catch {
          // ignore
        }
      }
      job.clients.clear();
    }
  };

  return async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    try {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      const pathname = decodeURIComponent(url.pathname);
      const method = (req.method ?? 'GET').toUpperCase();

      if (method === 'GET' && pathname === '/') {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
        res.end(renderStudioHtml());
        return;
      }

      if (method === 'GET' && pathname === '/api/overview') {
        const [cli, ngspice, projects, recentRuns, decisions] = await Promise.all([
          opts.driver
            ? Promise.resolve({
                ok: true,
                edition: 'mainland' as const,
                command: 'lceda-pro' as const,
                executable: opts.driver.executable,
                version: opts.cliVersionOverride ?? 'injected-mock',
                onPath: true,
                mode: 'HALF_OFFLINE' as const,
                warnings: [],
              })
            : detectCli(),
          detectNgspice(),
          discoverProjects([path.join(repoRoot, 'fixtures'), workspaceDir], repoRoot),
          discoverRecentRuns(runsDir),
          loadDecisionLedger(decisionsStorePath),
        ]);
        sendJson(res, 200, {
          version: '0.9.0',
          repoRoot,
          workspaceDir,
          runsDir,
          cli,
          ngspice,
          projects,
          recentRuns,
          decisions,
          tasks: TASK_REGISTRY.map((t) => ({
            id: t.id,
            title: t.title,
            category: t.category,
            difficulty: t.difficulty,
            fixtureName: t.fixtureName,
            hasFaultInjection: Boolean(t.faultInjection),
            hasPcb: Boolean(t.assertions.pcb),
            hasPhysicsSim: Boolean(t.assertions.physicsSim),
            hasBomDerating: Boolean(t.assertions.bomDerating),
          })),
        });
        return;
      }

      if (method === 'GET' && pathname === '/api/decisions') {
        const snap = await loadDecisionLedger(decisionsStorePath);
        sendJson(res, 200, snap);
        return;
      }

      if (method === 'POST' && pathname === '/api/decisions') {
        const body = await readJsonBody(req);
        const id = String(body.id ?? `DEC-${Date.now()}`).trim();
        const targetType = (String(body.targetType ?? 'component') as DecisionTargetType);
        const targetId = String(body.targetId ?? body.target ?? '').trim();
        const ruleKind = String(body.ruleKind ?? 'lock_component');
        const rationale = String(body.rationale ?? '').trim();
        const sourceQuote = String(body.sourceQuote ?? '').trim();
        if (!targetId || !rationale || !sourceQuote) {
          sendJson(res, 400, { ok: false, error: 'targetId, rationale, and sourceQuote are required.' });
          return;
        }
        const allowedKeys = new Set(['Value', 'Supplier Part', 'Manufacturer Part', 'Footprint']);
        const rawKey = String(body.key ?? 'Value');
        const safeKey = (allowedKeys.has(rawKey) ? rawKey : 'Value') as
          | 'Value'
          | 'Supplier Part'
          | 'Manufacturer Part'
          | 'Footprint';
        let rule: DecisionRule;
        if (ruleKind === 'require_attr_pattern') {
          rule = {
            kind: 'require_attr_pattern',
            key: safeKey,
            pattern: String(body.pattern ?? '.+'),
          };
        } else if (ruleKind === 'forbid_token_edit') {
          rule = {
            kind: 'forbid_token_edit',
            forbiddenTokens: String(body.pattern ?? targetId)
              .split(',')
              .map((s) => s.trim())
              .filter(Boolean),
          };
        } else {
          rule = { kind: 'lock_component' };
        }
        const record: HardwareDecisionRecord = {
          id,
          createdAt: new Date().toISOString(),
          author: 'human',
          status: 'active',
          targetType,
          targetId,
          rule,
          rationale,
          sourceQuote,
        };
        const entry = await appendDecision(decisionsStorePath, record);
        const snapshot = await loadDecisionLedger(decisionsStorePath);
        sendJson(res, 201, { ok: true, entry, snapshot });
        return;
      }

      if (method === 'POST' && pathname === '/api/decisions/supersede') {
        const body = await readJsonBody(req);
        const id = String(body.id ?? '').trim();
        const rationale = String(body.rationale ?? 'Superseded in Studio').trim();
        const sourceQuote = String(body.sourceQuote ?? 'User superseded rule in EDA-Bench Studio').trim();
        if (!id) {
          sendJson(res, 400, { ok: false, error: 'id is required.' });
          return;
        }
        const entry = await supersedeDecision(decisionsStorePath, id, rationale, sourceQuote);
        const snapshot = await loadDecisionLedger(decisionsStorePath);
        sendJson(res, 200, { ok: true, entry, snapshot });
        return;
      }

      if (method === 'POST' && pathname === '/api/audit') {
        const body = await readJsonBody(req);
        const projectPath = String(body.projectPath ?? '').trim();
        const includePcb = Boolean(body.includePcb);
        if (!projectPath || !isPathWithin(projectPath, allowedProjectRoots)) {
          sendJson(res, 403, { ok: false, error: 'Project path is missing or outside allowed workspace roots.' });
          return;
        }
        const jobId = `audit-${randomUUID().slice(0, 8)}`;
        const job: StudioJob = { id: jobId, kind: 'audit', status: 'running', events: [], clients: new Set() };
        jobs.set(jobId, job);
        sendJson(res, 202, { ok: true, jobId });

        void (async () => {
          try {
            const outDir = path.join(runsDir, `studio-${jobId}`);
            await mkdir(outDir, { recursive: true });
            emitJob(job, 'stage', { step: 'SANDBOX', message: `Creating isolated sandbox for ${path.basename(projectPath)} (includePcb=${includePcb})` });
            emitJob(job, 'stage', { step: 'L1_L5', message: 'Running 5-Layer Deterministic Judge (L1 Format → L2 Layout → L3 DRC → L4 Topology/DFM/SI-PI/NGspice/Derating → L5 Ledger)...' });
            const resAudit = await auditProject({
              projectPath,
              outDir,
              runId: jobId,
              includePcb,
              driver: opts.driver,
              cliVersionOverride: opts.cliVersionOverride,
            });
            for (const l of resAudit.report.layers) {
              emitJob(job, 'stage', { step: l.layer, verdict: l.verdict, message: l.summary });
            }
            const certRel = `/runs/${path.relative(runsDir, resAudit.summary.certificateHtmlPath).split(path.sep).join('/')}`;
            emitJob(job, 'done', {
              summary: resAudit.summary,
              certificateUrl: certRel,
              layers: resAudit.report.layers,
            });
          } catch (err) {
            emitJob(job, 'error', { message: String(err) });
          }
        })();
        return;
      }

      if (method === 'POST' && pathname === '/api/verify-oracle') {
        const body = await readJsonBody(req);
        const taskId = String(body.taskId ?? '').trim();
        const task = findTask(taskId);
        if (!task) {
          sendJson(res, 404, { ok: false, error: `Unknown taskId: ${taskId}` });
          return;
        }
        const jobId = `oracle-${randomUUID().slice(0, 8)}`;
        const job: StudioJob = { id: jobId, kind: 'oracle', status: 'running', events: [], clients: new Set() };
        jobs.set(jobId, job);
        sendJson(res, 202, { ok: true, jobId });

        void (async () => {
          try {
            const outBase = path.join(runsDir, `studio-${jobId}`, task.id);
            const fixtureDir = path.join(repoRoot, 'fixtures', task.fixtureName);
            emitJob(job, 'stage', { step: 'GOLDEN', message: `Judging clean golden board for ${task.id}...` });
            const gSb = await createSandboxCopy(fixtureDir, task.eprj3Filename, `${jobId}-golden`);
            let goldenReport;
            try {
              goldenReport = await judgeProject({
                eprj3Path: gSb.eprj3Path,
                outDir: path.join(outBase, 'golden'),
                task,
                runId: `${task.id}-golden`,
                driver: opts.driver,
                cliVersionOverride: opts.cliVersionOverride,
              });
            } finally {
              await gSb.cleanup();
            }
            const gLedger = await verifyEventLedger(path.join(outBase, 'golden', 'events.jsonl'));
            emitJob(job, 'stage', { step: 'GOLDEN_DONE', verdict: goldenReport.verdict, message: `Golden verdict: ${goldenReport.verdict} (${goldenReport.score}/100)` });

            let faultedVerdict = 'SKIPPED';
            let faultOk = true;
            let faultLedgerOk = true;
            let actualFaultLayers: string[] = [];
            if (task.faultInjection) {
              emitJob(job, 'stage', { step: 'FAULT_INJECT', message: `Injecting deterministic fault: ${task.faultInjection.description}` });
              const fSb = await createSandboxCopy(fixtureDir, task.eprj3Filename, `${jobId}-fault`);
              try {
                await task.faultInjection.apply(fSb.sandboxDir);
                const faultReport = await judgeProject({
                  eprj3Path: fSb.eprj3Path,
                  outDir: path.join(outBase, 'fault'),
                  task,
                  runId: `${task.id}-fault`,
                  driver: opts.driver,
                  cliVersionOverride: opts.cliVersionOverride,
                });
                faultedVerdict = faultReport.verdict;
                actualFaultLayers = faultReport.layers.filter((l) => l.verdict === 'FAIL').map((l) => l.layer);
                faultOk =
                  faultReport.verdict === 'FAIL' &&
                  actualFaultLayers.includes(task.faultInjection.expectedFailingLayer);
                faultLedgerOk = (await verifyEventLedger(path.join(outBase, 'fault', 'events.jsonl'))).ok;
              } finally {
                await fSb.cleanup();
              }
            }
            const oracleOk = goldenReport.verdict === 'PASS' && faultOk && gLedger.ok && faultLedgerOk;
            emitJob(job, 'done', {
              taskId: task.id,
              goldenVerdict: goldenReport.verdict,
              goldenScore: goldenReport.score,
              faultedVerdict,
              expectedFaultLayer: task.faultInjection?.expectedFailingLayer ?? 'NONE',
              actualFaultLayers,
              ledgerVerified: gLedger.ok && faultLedgerOk,
              oracleOk,
            });
          } catch (err) {
            emitJob(job, 'error', { message: String(err) });
          }
        })();
        return;
      }

      if (method === 'POST' && pathname === '/api/decision-check') {
        const body = await readJsonBody(req);
        const projectPath = String(body.projectPath ?? '').trim();
        if (!projectPath || !isPathWithin(projectPath, allowedProjectRoots)) {
          sendJson(res, 403, { ok: false, error: 'Project path is missing or outside allowed workspace roots.' });
          return;
        }
        const jobId = `decchk-${randomUUID().slice(0, 8)}`;
        const job: StudioJob = { id: jobId, kind: 'decision-check', status: 'running', events: [], clients: new Set() };
        jobs.set(jobId, job);
        sendJson(res, 202, { ok: true, jobId });

        void (async () => {
          try {
            emitJob(job, 'stage', { step: 'DECISION_CHECK', message: `Checking ${path.basename(projectPath)} against SHA-256 decision ledger...` });
            const resChk = await checkProjectAgainstDecisions({
              projectPath,
              storePath: decisionsStorePath,
              outDir: path.join(runsDir, `studio-${jobId}`),
              driver: opts.driver,
              cliVersionOverride: opts.cliVersionOverride,
            });
            emitJob(job, 'done', resChk as unknown as Record<string, unknown>);
          } catch (err) {
            emitJob(job, 'error', { message: String(err) });
          }
        })();
        return;
      }

      if (method === 'GET' && pathname.startsWith('/api/events/')) {
        const jobId = pathname.slice('/api/events/'.length);
        const job = jobs.get(jobId);
        if (!job) {
          sendJson(res, 404, { ok: false, error: `Unknown jobId: ${jobId}` });
          return;
        }
        res.writeHead(200, {
          'content-type': 'text/event-stream; charset=utf-8',
          'cache-control': 'no-cache',
          connection: 'keep-alive',
        });
        for (const ev of job.events) {
          res.write(`event: ${ev.type}\ndata: ${JSON.stringify(ev)}\n\n`);
        }
        if (job.status !== 'running') {
          res.end();
          return;
        }
        job.clients.add(res);
        req.on('close', () => {
          job.clients.delete(res);
        });
        return;
      }

      if (method === 'GET' && pathname.startsWith('/runs/')) {
        const rel = pathname.slice('/runs/'.length);
        const full = path.resolve(runsDir, rel);
        if (!isPathWithin(full, [runsDir])) {
          sendJson(res, 403, { ok: false, error: 'Forbidden path traversal.' });
          return;
        }
        try {
          const buf = await readFile(full);
          const ext = path.extname(full).toLowerCase();
          res.writeHead(200, {
            'content-type': MIME_BY_EXT[ext] ?? 'application/octet-stream',
            'cache-control': 'no-store',
          });
          res.end(buf);
        } catch {
          sendJson(res, 404, { ok: false, error: 'Artifact not found.' });
        }
        return;
      }

      sendJson(res, 404, { ok: false, error: `Not found: ${method} ${pathname}` });
    } catch (err) {
      sendJson(res, 500, { ok: false, error: String(err) });
    }
  };
}

/**
 * Starts the local loopback-only EDA-Bench Studio Web Workbench (`127.0.0.1`).
 */
export async function startStudioServer(opts: StudioServerOptions): Promise<StudioServerHandle> {
  const host = opts.host ?? '127.0.0.1';
  const port = opts.port ?? 4546;
  const server = http.createServer(createStudioHandler(opts));

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => resolve());
  });

  const addr = server.address();
  const actualPort = typeof addr === 'object' && addr ? addr.port : port;
  return {
    url: `http://${host}:${actualPort}`,
    host,
    port: actualPort,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      }),
  };
}
