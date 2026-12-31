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
          jobs.enqueueOnce(key, ctx.message, String(ctx.update.update_id), {
            args: ctx.match,
            offset: ctx.message.text.length - ctx.match.length,
          }),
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
      const id = ctx.callbackQuery ? ctx.match[1] : ctx.match;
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
  return bot.recovery.updateStatus(job.updateKey, {
    revision: job.revision,
    text: job.report,
    compact: job.summary,
    url: job.url,
    final: job.done,
    cancel: job.cancelled,
  });
}
