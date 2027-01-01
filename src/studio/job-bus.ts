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

type JobListener = (ev: StudioSseEvent) => void;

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
    job.events.push(ev);
    if (type === 'done' || type === 'error') {
      job.status = type;
    }
    for (const listener of [...job.listeners]) {
      try {
        listener(ev);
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
    return streamSSE(c, async (stream) => {
      const sentCount = job.events.length;
      for (let i = 0; i < sentCount; i++) {
        const ev = job.events[i]!;
        await stream.writeSSE({ event: ev.type, data: JSON.stringify(ev) });
      }
      if (job.status !== 'running') return;

      await new Promise<void>((resolve) => {
        let chain = Promise.resolve();
        const listener: JobListener = (ev) => {
          chain = chain
            .then(() => stream.writeSSE({ event: ev.type, data: JSON.stringify(ev) }))
            .then(() => {
              if (ev.type === 'done' || ev.type === 'error') {
                job.listeners.delete(listener);
                resolve();
              }
            })
            .catch(() => {
              job.listeners.delete(listener);
              resolve();
            });
        };
        job.listeners.add(listener);
        stream.onAbort(() => {
          job.listeners.delete(listener);
          resolve();
        });
      });
    });
  }
}
