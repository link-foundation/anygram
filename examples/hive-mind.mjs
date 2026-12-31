// Telegraf supplies a regex match while grammY supplies an argument string.
// The entity and the original text share Telegram's UTF-16 coordinates.
export function commandArguments(message) {
  const { length } = message.entities.find(
    (entry) => entry.type === 'bot_command' && entry.offset === 0
  );
  const args = message.text
    .slice(length)
    .replace(/^[\p{White_Space}\p{Cf}]+/u, '');
  return { args, offset: message.text.length - args.length };
}

// The application owns authorization, scheduling and the old receipt format.
export async function installCommands(
  bot,
  { receipts, authorized, jobs, limits, peerGroup, tools = [], queue }
) {
  for await (const { update, job, request, response } of receipts) {
    await bot.recovery.importReceipt(update, {
      result: job,
      replies: response
        ? [{ method: 'sendMessage', params: request, value: response }]
        : [],
    });
  }
  bot.use(async (ctx, next) => {
    if (!(await authorized(ctx))) {
      ctx.delivery.disposition('unauthorized');
      return;
    }
    await next();
  });
  // Match the command and its bot suffix before competing for ownership.
  const claim = async (ctx, next) => {
    if (!peerGroup || (await ctx.delivery.claim(peerGroup))) {
      await next();
    }
  };
  bot.command(
    ['codex', 'solve', 'fix', 'resume', ...tools],
    claim,
    async (ctx) => {
      const job = await ctx.delivery.effect(
        'schedule',
        (key) =>
          jobs.enqueueOnce(
            key,
            ctx.message,
            String(ctx.update.update_id),
            commandArguments(ctx.message)
          ),
        (key) => jobs.lookup(key)
      );
      ctx.delivery.result(job);
      // Save the original update key with the job in the application scheduler.
      ctx.delivery.status(`Scheduled job ${job.id}`);
    }
  );
  if (queue) {
    bot.command('queue', claim, async (ctx) => {
      const { summary, buttons } = await queue.list(ctx);
      ctx.delivery.reply(summary, {
        reply_markup: { inline_keyboard: buttons },
      });
    });
    const cancel = async (ctx) => {
      const id = ctx.callbackQuery
        ? ctx.match[1]
        : commandArguments(ctx.message).args;
      const result = await ctx.delivery.effect(
        'cancel',
        (key) => queue.cancelOnce(key, id, ctx),
        (key) => queue.lookup(key)
      );
      ctx.delivery.result(result);
      if (ctx.callbackQuery) {
        // A callback acknowledgement is ephemeral and is not a message receipt.
        await ctx.answerCallbackQuery({ text: result.summary });
        ctx.delivery.disposition('no-reply');
      } else {
        ctx.delivery.reply(result.summary);
      }
    };
    bot.command('cancel', claim, cancel);
    bot.action(/^cancel:([a-zA-Z0-9_-]{1,57})$/, cancel);
  }
  bot.command('limits', claim, async (ctx) => {
    ctx.delivery.progress('Checking limits');
    const result = await limits(ctx);
    ctx.delivery.result(result);
    ctx.delivery.reply(result.summary);
  });
}

// May run in a replacement worker sharing the same bot account and journal.
// The caller supplies a monotonically increasing revision and compact summary.
export function reportJob(bot, job) {
  const { report, url } = job;
  const text =
    url && !report.split(/\s+/u).includes(url) ? `${report}\n${url}` : report;
  return bot.recovery.updateStatus(job.updateKey, {
    revision: job.revision,
    text,
    compact: url ? job.summary : undefined,
    url,
    final: job.done,
    cancel: job.cancelled,
  });
}
