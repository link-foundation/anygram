// Run with BOT_TOKEN in the environment. See docs/durability.md.
import { createServer } from 'node:http';
import { setTimeout as sleep } from 'node:timers/promises';
import { Bot, webhookCallback } from '../src/index.js';

const [mode = 'poll', key] = process.argv.slice(2);
const alert = (reason) => console.error('Anygram', reason);

async function main() {
  const bot = new Bot(process.env.BOT_TOKEN, {
    durability: {
      directory: process.env.ANYGRAM_DIRECTORY,
      captureOnly: mode === 'intake',
      alert,
    },
  });
  const runtime = bot.recovery;
  bot.command('start', (ctx) => ctx.delivery.reply('Ready'));
  bot.command('receipt', (ctx) => {
    ctx.delivery.reply('Please confirm you received this message.');
    ctx.delivery.acknowledge({ reminders: 2 });
  });
  if (await maintenance(runtime)) {
    return;
  }
  let closing = false,
    server;
  const monitor = async () => {
    try {
      const report = await runtime.health();
      if (report.retentionAlert) {
        alert('approaching-retention-limit');
      }
      if (report.connectionFailure !== undefined) {
        alert('intake-disconnected');
      }
    } catch {
      alert('journal-unavailable');
      process.exitCode = 1;
      stop();
    }
  };
  const timer = globalThis.setInterval(monitor, 60000);
  function stop() {
    closing = true;
    globalThis.clearInterval(timer);
    server?.close();
    bot.stop();
  }
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  await monitor();
  if (closing) {
    return;
  }
  try {
    if (mode === 'worker') {
      await bot.init();
      await runtime.start();
      return;
    }
    if (mode === 'webhook') {
      const secretToken = process.env.WEBHOOK_SECRET;
      if (!secretToken) {
        throw new Error('Missing webhook secret');
      }
      const handle = webhookCallback(bot, { secretToken });
      server = createServer(async (req, res) => {
        if (req.method !== 'POST' || req.url !== '/updates') {
          res.writeHead(404).end();
          return;
        }
        try {
          const response = await handle(
            new globalThis.Request('http://localhost/updates', {
              method: 'POST',
              headers: req.headers,
              body: req,
              duplex: 'half',
            })
          );
          res.writeHead(response.status).end(await response.text());
        } catch {
          alert('webhook-unavailable');
          res.writeHead(503).end();
        }
      });
      server.on('error', () => {
        alert('listener-unavailable');
        stop();
        process.exitCode = 1;
      });
      server.listen(8080, '127.0.0.1');
      return;
    }
    if (!['poll', 'intake'].includes(mode)) {
      throw new Error('Unknown mode');
    }
    while (!closing) {
      try {
        await bot.start();
      } catch (error) {
        if (closing) {
          break;
        }
        if (error.type !== 'POLLING_CONFLICT') {
          throw error;
        }
        await sleep(5000);
      }
    }
  } catch (error) {
    stop();
    throw error;
  }
}
main().catch(() => {
  alert('startup-or-intake-failed');
  process.exitCode = 1;
});

async function maintenance(runtime) {
  if (mode === 'health' || mode === 'inspect') {
    const report = await runtime.health();
    console.log(
      JSON.stringify(
        mode === 'inspect'
          ? (report.receipts.find((r) => r.key === key) ?? null)
          : report
      )
    );
    return true;
  }
  if (mode === 'replay' || mode === 'reconcile') {
    if (mode === 'replay') {
      await runtime.replay(key);
    }
    await runtime.reconcile();
    return true;
  }
  return false;
}
