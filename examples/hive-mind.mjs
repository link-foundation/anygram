// The application owns authorization, scheduling and the old receipt format.
export async function installCommands(
  bot,
  { receipts, authorized, jobs, limits }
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
  bot.command('codex', async (ctx) => {
    const job = await ctx.delivery.effect(
      'schedule',
      (key) => jobs.enqueueOnce(key, ctx.message),
      (key) => jobs.lookup(key)
    );
    ctx.delivery.result(job);
    ctx.delivery.reply(`Scheduled job ${job.id}`);
  });
  bot.command('limits', async (ctx) => {
    ctx.delivery.progress('Checking limits');
    const result = await limits(ctx);
    ctx.delivery.result(result);
    ctx.delivery.reply(result.summary);
  });
}
