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

function individual(ctx) {
  const sender = ctx.from;
  return (
    Number.isSafeInteger(sender?.id) &&
    sender.id > 0 &&
    !sender.is_bot &&
    !ctx.message?.sender_chat &&
    !ctx.message?.forward_origin &&
    !ctx.message?.forward_date
  );
}

// Only a verified group owner can ask the host to apply reviewed invitations.
// A failed read propagates so recovery can recheck membership after restart.
async function invitationOwner(ctx, invitations) {
  const message = ctx.message;
  if (
    !['group', 'supergroup'].includes(message?.chat.type) ||
    message.reply_to_message
  ) {
    return false;
  }
  const member = await invitations.member(ctx);
  return member?.status === 'creator' && member.user?.id === message.from.id;
}

function registerInvitations(bot, invitations, claim) {
  bot.command(
    ['accept_invites', 'acceptinvites', 'accept-invites'],
    async (ctx, next) => {
      if (!(await invitationOwner(ctx, invitations))) {
        ctx.delivery.disposition('unauthorized');
        return;
      }
      await next();
    },
    claim,
    async (ctx) => {
      const result = await ctx.delivery.effect(
        'invitations',
        (key) => invitations.acceptOnce(key, ctx),
        (key) => invitations.lookup(key)
      );
      ctx.delivery.result(result);
      ctx.delivery.reply(result.summary);
    }
  );
}

function present(peer, member) {
  if (member?.user?.id !== peer || member.user.is_bot !== true) {
    throw new Error('Unable to verify external bot identity');
  }
  switch (member.status) {
    case 'creator':
    case 'administrator':
    case 'member':
      return true;
    case 'left':
    case 'kicked':
      return false;
    case 'restricted':
      if (typeof member.is_member === 'boolean') {
        return member.is_member;
      }
  }
  throw new Error('Incomplete external bot membership');
}

// External bots do not share the durable claim store. For ambiguous group
// commands require proof that each configured independent peer has left.
async function needsAddress(ctx, externalPeers) {
  const { message } = ctx;
  if (
    !externalPeers ||
    message.chat.type === 'private' ||
    /^\/\w+@/u.test(message.text)
  ) {
    return false;
  }
  const peers = await externalPeers(ctx);
  if (
    !Array.isArray(peers) ||
    !peers.every((id) => Number.isSafeInteger(id) && id > 0)
  ) {
    throw new Error('External peer list unavailable');
  }
  for (const peer of new Set(peers)) {
    if (present(peer, await ctx.getChatMember(peer))) {
      return true;
    }
  }
  return false;
}

function commandEntity(ctx) {
  const { text, entities } = ctx.message ?? {};
  const entity = entities?.[0];
  if (
    !text ||
    entity?.type !== 'bot_command' ||
    entity.offset !== 0 ||
    !Number.isSafeInteger(entity.length) ||
    entity.length <= 1 ||
    entity.length > text.length ||
    !/^[\p{White_Space}\p{Cf}]|^$/u.test(text.slice(entity.length))
  ) {
    return null;
  }
  return /^\/(\w+)(?:@(\w+))?$/u.exec(text.slice(0, entity.length));
}

// The application owns authorization, scheduling and the old receipt format.
export async function installCommands(
  bot,
  {
    receipts,
    authorized,
    jobs,
    limits,
    peerGroup,
    externalPeers,
    tools = [
      'claude',
      'opencode',
      'agent',
      'qwen',
      'gemini',
      'antigravity',
      'agy',
    ],
    queue,
    invitations,
  }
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
    if (!individual(ctx) || (await authorized(ctx)) !== true) {
      ctx.delivery.disposition('unauthorized');
      return;
    }
    await next();
  });
  // Match the command and its bot suffix before competing for ownership.
  const claim = async (ctx, next) => {
    if (await needsAddress(ctx, externalPeers)) {
      ctx.delivery.disposition('filtered');
      return;
    }
    const self = ctx.botInfo?.id ?? ctx.me?.id;
    if (!peerGroup && !Number.isSafeInteger(self)) {
      throw new Error('Hive Mind requires a resolved bot identity');
    }
    if (await ctx.delivery.claim(peerGroup || `hive-mind/bot/${self}`)) {
      await next();
    }
  };
  const schedule = async (ctx) => {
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
  };
  const names = ['codex', 'solve', 'do', 'continue', 'fix', 'resume', ...tools];
  bot.command(names, claim, schedule);
  // Hive Mind also accepts mixed-case commands. grammY only accepts strings
  // as command names, so check the original entity without rewriting it.
  bot.use((ctx, next) => {
    const match = commandEntity(ctx);
    const username = ctx.botInfo?.username ?? ctx.me?.username;
    if (
      !match ||
      match[1] === match[1].toLowerCase() ||
      !names.includes(match[1].toLowerCase()) ||
      (match[2] && match[2].toLowerCase() !== username?.toLowerCase())
    ) {
      return next();
    }
    return claim(ctx, () => schedule(ctx));
  });
  if (invitations) {
    registerInvitations(bot, invitations, claim);
  }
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
    // Staged replies flush together after the lookup. Send only its result.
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
