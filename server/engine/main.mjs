// The runnable entry: bundles resolved, service wired, port bound.
import { createServer } from 'node:http';
import { connectNodeAdapter } from './bundle.cjs';
import { SessionStore, createEngineService, EngineService } from './bundle.cjs';

const arg = (n, d) => {
  const i = process.argv.indexOf(`--${n}`);
  return i !== -1 && process.argv[i + 1] ? process.argv[i + 1] : d;
};
const port = Number(arg('port', '7718'));
const host = arg('host', '127.0.0.1');

const store = new SessionStore();
const service = createEngineService(store);
const routes = connectNodeAdapter({
  routes: (r) => r.service(EngineService, service),
  // Surface the engine's own error text. Connect's default is a bare
  // "internal error", which for a document engine is the least useful thing it
  // could say: the reason a board failed to load is the whole message.
  // Connect hides the message of anything that is not a ConnectError, which for
  // a document engine is the least useful thing it could do: the reason a board
  // or schematic failed to load is the whole message. This re-throws as one.
  errorHandler: (err) => {
    const message = String(err?.message ?? err);
    console.error('[engine]', message);
    return err instanceof ConnectError ? err : new ConnectError(message, Code.Internal);
  },
});
const server = createServer(routes);

// SO_REUSEADDR: a restarted engine must be able to bind a port the
// killed one still holds in TIME_WAIT. Without it the supervisor restart
// loop cannot recover, because every replacement fails to listen.
server.listen({ port, host, exclusive: false }, () => {
  if (host !== '127.0.0.1' && host !== 'localhost') {
    console.warn(`WARNING: bound to ${host}; the engine is reachable from the network.`);
  }
  console.log('Vyzorix EDA engine server');
  console.log(`  endpoint : http://${host}:${port}`);
  console.log('  service  : vyzorix.engine.v1.EngineService');
  console.log(`\nSet in the app's .env.local:\n  VITE_ENGINE_URL=http://${host}:${port}`);
});
const stop = () => server.close(() => process.exit(0));
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
