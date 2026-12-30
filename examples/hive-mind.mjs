// The application owns authorization, scheduling and the old receipt format.
export async function installCommands(
  bot,
  { receipts, authorized, jobs, limits, peerGroup }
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
    if (
      peerGroup &&
      ctx.message?.text?.startsWith('/') &&
      !(await ctx.delivery.claim(peerGroup))
    ) {
      return;
    }
    await next();
  });
  bot.command('codex', async (ctx) => {
    const job = await ctx.delivery.effect(
      'schedule',
      (key) => jobs.enqueueOnce(key, ctx.message, String(ctx.update.update_id)),
      (key) => jobs.lookup(key)
    );
    ctx.delivery.result(job);
    // Save the original update key with the job in the application scheduler.
    ctx.delivery.status(`Scheduled job ${job.id}`);
  });
  bot.command('limits', async (ctx) => {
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
