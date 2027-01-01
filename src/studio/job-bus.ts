import { randomUUID } from 'node:crypto';
import type { Context } from 'hono';
import { streamSSE } from 'hono/streaming';

export type StudioJobKind =
  | 'audit'
  | 'oracle'
  | 'decision-check'
  | 'diff-judge'
  | 'verify-bom'
  | 'vision-inspect'
  | 'native-agent';

export interface StudioSseEvent {
  type: 'stage' | 'log' | 'done' | 'error';
  ts: string;
  payload: Record<string, unknown>;
}

type JobListener = (ev: StudioSseEvent, seq: number) => void;

export interface StudioJob {
  id: string;
  kind: StudioJobKind;
  status: 'running' | 'done' | 'error';
  events: StudioSseEvent[];
  listeners: Set<JobListener>;
}

/**
 * In-memory SSE job event bus with replay-on-connect and clean listener teardown.
 */
export class StudioJobBus {
  private readonly jobs = new Map<string, StudioJob>();

  create(kind: StudioJobKind, prefix: string): StudioJob {
    const id = `${prefix}-${randomUUID().slice(0, 8)}`;
    const job: StudioJob = { id, kind, status: 'running', events: [], listeners: new Set() };
    this.jobs.set(id, job);
    // Keep memory bounded across long Studio sessions
    if (this.jobs.size > 120) {
      const oldest = this.jobs.keys().next().value;
      if (oldest && this.jobs.get(oldest)?.status !== 'running') {
        this.jobs.delete(oldest);
      }
    }
    return job;
  }

  get(jobId: string): StudioJob | undefined {
    return this.jobs.get(jobId);
  }

  emit(job: StudioJob, type: StudioSseEvent['type'], payload: Record<string, unknown>): void {
    const ev: StudioSseEvent = { type, ts: new Date().toISOString(), payload };
    const seq = job.events.length;
    job.events.push(ev);
    if (type === 'done' || type === 'error') {
      job.status = type;
    }
    for (const listener of [...job.listeners]) {
      try {
        listener(ev, seq);
      } catch {
        job.listeners.delete(listener);
      }
    }
    if (type === 'done' || type === 'error') {
      job.listeners.clear();
    }
  }

  stream(c: Context, jobId: string): Response {
    const job = this.jobs.get(jobId);
    if (!job) {
      return c.json({ ok: false, error: `Unknown jobId: ${jobId}` }, 404);
    }

    // Snapshot existing events and subscribe synchronously BEFORE any async replay
    // so live events (including terminal done/error) emitted mid-replay are never dropped.
    const replaySnapshot = job.events.slice();
    const replayCount = replaySnapshot.length;
    const pending: Array<{ seq: number; ev: StudioSseEvent }> = [];
    let closed = false;
    let notifyPending: (() => void) | null = null;

    const wake = () => {
      const fn = notifyPending;
      notifyPending = null;
      if (fn) fn();
    };

    const reqSignal = c.req.raw?.signal;
    const onReqAbort = () => cleanup();

    const listener: JobListener = (ev, seq) => {
      if (closed || seq < replayCount) return;
      pending.push({ seq, ev });
      wake();
    };

    const cleanup = () => {
      if (closed) return;
      closed = true;
      job.listeners.delete(listener);
      if (reqSignal) {
        reqSignal.removeEventListener('abort', onReqAbort);
      }
      wake();
    };

    if (reqSignal) {
      if (reqSignal.aborted) {
        closed = true;
      } else {
        reqSignal.addEventListener('abort', onReqAbort, { once: true });
      }
    }

    if (!closed && job.status === 'running') {
      job.listeners.add(listener);
    }

    return streamSSE(c, async (stream) => {
      stream.onAbort(cleanup);
      let lastSeq = -1;
      let terminalWritten = false;

      try {
        for (let i = 0; i < replayCount; i++) {
          if (closed) return;
          const ev = replaySnapshot[i]!;
          await stream.writeSSE({ event: ev.type, data: JSON.stringify(ev) });
          lastSeq = i;
          if (ev.type === 'done' || ev.type === 'error') {
            terminalWritten = true;
            return;
          }
        }

        while (!closed && !terminalWritten) {
          if (pending.length > 0) {
            if (pending.length > 1) {
              pending.sort((a, b) => a.seq - b.seq);
            }
            const next = pending.shift()!;
            if (next.seq <= lastSeq) continue;
            await stream.writeSSE({ event: next.ev.type, data: JSON.stringify(next.ev) });
            lastSeq = next.seq;
            if (next.ev.type === 'done' || next.ev.type === 'error') {
              terminalWritten = true;
              return;
            }
            continue;
          }

          if (job.status !== 'running') {
            // Drain any tail events recorded in job.events after replaySnapshot before closing
            if (job.events.length > lastSeq + 1) {
              for (let i = lastSeq + 1; i < job.events.length; i++) {
                pending.push({ seq: i, ev: job.events[i]! });
              }
              continue;
            }
            return;
          }

          await new Promise<void>((resolve) => {
            notifyPending = resolve;
            if (closed || pending.length > 0 || job.status !== 'running') {
              notifyPending = null;
              resolve();
            }
          });
        }
      } catch {
        // Stream write failed or client disconnected; teardown handled in finally.
      } finally {
        cleanup();
      }
    });
  }
}
