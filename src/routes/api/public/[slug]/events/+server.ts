import { getDb } from '../../../../../server/db.ts';
import { publicSseHub } from '../../../../../server/sse.ts';
import { getTournamentBySlug } from '../../../../../server/tournaments.ts';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = ({ params, request }) => {
  if (publicSseHub.isShuttingDown()) {
    return new Response('Server shutting down', {
      status: 503,
      headers: { Connection: 'close', 'Retry-After': '2' },
    });
  }
  const tournament = getTournamentBySlug(getDb(), params.slug);
  if (!tournament) {
    return new Response('Tournament not found', { status: 404 });
  }

  const encoder = new TextEncoder();
  let cleanup: (() => void) | null = null;

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      let closed = false;

      const send = (event: string, data: unknown) => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
        } catch {
          // stream closed
        }
      };

      const unsubscribe = publicSseHub.subscribe(tournament.slug, (evt) => {
        send(evt.type, evt);
      });

      const heartbeat = setInterval(() => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(': ping\n\n'));
        } catch {
          // stream closed
        }
      }, 25_000);

      let unregisterCloser: (() => void) | null = null;

      const teardown = (closeController: boolean) => {
        if (closed) return;
        closed = true;
        clearInterval(heartbeat);
        unsubscribe();
        unregisterCloser?.();
        unregisterCloser = null;
        if (closeController) {
          try {
            controller.close();
          } catch {
            // already closed
          }
        }
      };

      unregisterCloser = publicSseHub.registerCloser(() => {
        teardown(true);
      });

      cleanup = () => {
        teardown(false);
      };

      send('connected', {
        type: 'connected',
        slug: tournament.slug,
        publishedRound: tournament.publishedRound,
        timestamp: new Date().toISOString(),
      });

      request.signal.addEventListener(
        'abort',
        () => {
          teardown(true);
        },
        { once: true },
      );
    },
    cancel() {
      cleanup?.();
      cleanup = null;
    },
  });

  return new Response(stream, {
    headers: {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    },
  });
};
