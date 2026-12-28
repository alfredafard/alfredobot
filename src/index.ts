import { getBotName, type Env } from './config';
import { runCron } from './cron';
import { handleUpdate } from './router';
import type { Update } from './telegram/types';

function timingSafeEqual(a: string, b: string): boolean {
  const enc = new TextEncoder();
  const ab = enc.encode(a);
  const bb = enc.encode(b);
  let diff = ab.length ^ bb.length;
  const len = Math.max(ab.length, bb.length);
  for (let i = 0; i < len; i++) {
    diff |= (ab[i] ?? 0) ^ (bb[i] ?? 0);
  }
  return diff === 0;
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (request.method === 'GET' && url.pathname === '/') {
      return new Response(`${getBotName(env)} is running`);
    }
    if (request.method !== 'POST' || url.pathname !== '/webhook') {
      return new Response('Not found', { status: 404 });
    }
    const secret = request.headers.get('X-Telegram-Bot-Api-Secret-Token');
    if (!env.WEBHOOK_SECRET || !secret || !timingSafeEqual(secret, env.WEBHOOK_SECRET)) {
      return new Response('Forbidden', { status: 403 });
    }

    let update: Update;
    try {
      update = (await request.json()) as Update;
    } catch {
      return new Response('Bad request', { status: 400 });
    }

    try {
      await handleUpdate(env, update);
    } catch (error) {
      console.error('handleUpdate failed:', String(error));
    }
    return new Response('ok');
  },

  async scheduled(_controller: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    ctx.waitUntil(runCron(env));
  },
} satisfies ExportedHandler<Env>;
