import type { Ctx } from '../context';
import { canActOnTarget, requireRole, targetDisplay } from '../context';
import {
  getKnownUserById,
  listActiveMutes,
  listBotAdmins,
  listRecentLogs,
  logAction,
  removeBotAdmin,
  setBotAdmin,
  upsertKnownUser,
} from '../db/queries';
import { checkTreason } from '../services/antitreason';
import { isRealAdmin } from '../services/permissions';
import {
  banUser,
  demoteUser,
  kickUser,
  muteUser,
  unbanUser,
  unmuteUser,
} from '../services/actions';
import { displayName, escapeHtml, failAction, mention } from '../utils/texts';
import { formatDuration, parseDuration } from '../utils/time';
import { openAdminPickerForChat } from './panel';

const USAGE_MUTE =
  'Usage: reply or pass user ID/@username: <code>/mute &lt;duration&gt; [reason]</code>\nExample: <code>/mute 10m spam</code>';
const USAGE_TBAN =
  'Usage: reply or pass user ID/@username: <code>/tban &lt;duration&gt; [reason]</code>\nExample: <code>/tban 1d spam</code>';
const NO_TARGET = 'Specify a user by replying to their message or providing a numeric user ID.';

async function reply(ctx: Ctx, text: string): Promise<void> {
  await ctx.api.sendMessage(ctx.chatId, text, { reply_to_message_id: ctx.msg.message_id });
}

function missingTargetText(ctx: Ctx, fallback: string): string {
  const lead = ctx.args.trim().split(/\s+/)[0] ?? '';
  if (lead.startsWith('@')) {
    return (
      `❌ User <code>${escapeHtml(lead)}</code> has not been seen by the bot yet.\n` +
      `Reply to their message, provide a numeric user ID, or use <code>/mutelist</code>.`
    );
  }
  return fallback;
}

export async function mute(ctx: Ctx): Promise<void> {
  if (!(await requireRole(ctx, 'moderator'))) return;
  const targetId = ctx.targetId;
  if (targetId === null) return reply(ctx, missingTargetText(ctx, USAGE_MUTE));
  if (!(await canActOnTarget(ctx, targetId))) return;
  const rest = ctx.rest.trim();
  const space = rest.indexOf(' ');
  const durToken = space === -1 ? rest : rest.slice(0, space);
  const reason = space === -1 ? '' : rest.slice(space + 1).trim();
  const seconds = parseDuration(durToken);
  if (seconds === null) return reply(ctx, USAGE_MUTE);
  if (seconds < 30) {
    return reply(ctx, '❌ Minimum mute duration is 30 seconds (e.g. <code>/mute 30s</code> or <code>/mute 1m</code>).');
  }
  const until = Math.floor(Date.now() / 1000) + seconds;
  const ok = await muteUser(ctx.env, ctx.api, ctx.chatId, ctx.from.id, targetId, until, reason || 'No reason');
  if (!ok) return reply(ctx, failAction('mute'));
  await reply(
    ctx,
    `🔇 ${mention(targetId, targetDisplay(ctx, targetId))} has been muted for <b>${formatDuration(seconds)}</b>.\n` +
      `Reason: ${escapeHtml(reason || 'No reason')}`,
  );
}

export async function unmute(ctx: Ctx): Promise<void> {
  if (!(await requireRole(ctx, 'moderator'))) return;
  const targetId = ctx.targetId;
  if (targetId === null) return reply(ctx, missingTargetText(ctx, NO_TARGET));
  if (!(await canActOnTarget(ctx, targetId))) return;
  const ok = await unmuteUser(ctx.env, ctx.api, ctx.chatId, ctx.from.id, targetId);
  if (!ok) return reply(ctx, failAction('unmute'));
  await reply(ctx, `🔊 ${mention(targetId, targetDisplay(ctx, targetId))} has been unmuted.`);
}

export async function muteList(ctx: Ctx): Promise<void> {
  if (!(await requireRole(ctx, 'moderator'))) return;
  const now = Math.floor(Date.now() / 1000);
  const rows = await listActiveMutes(ctx.env.DB, ctx.chatId, now);
  if (!rows.length) return reply(ctx, 'No users are currently muted.');
  const lines: string[] = [];
  const buttons: Array<Array<{ text: string; callback_data: string }>> = [];
  for (const r of rows.slice(0, 15)) {
    let known = await getKnownUserById(ctx.env.DB, r.user_id);
    if (!known) {
      const m = await ctx.api.getChatMember(ctx.chatId, r.user_id);
      if (m) {
        await upsertKnownUser(ctx.env.DB, m.user, true);
        known = { user_id: r.user_id, username: m.user.username ?? null, first_name: m.user.first_name ?? null, last_seen: now };
      }
    }
    const label = known?.username
      ? `@${known.username}`
      : known?.first_name || 'User';
    lines.push(`• ${mention(r.user_id, label)} — ${formatDuration(r.until - now)} left`);
    buttons.push([{ text: `🔊 Unmute ${label}`.slice(0, 48), callback_data: `u:um:${ctx.chatId}:${r.user_id}` }]);
  }
  await ctx.api.sendMessage(
    ctx.chatId,
    `<b>Muted users (${rows.length}):</b>\n${lines.join('\n')}`,
    { reply_to_message_id: ctx.msg.message_id, reply_markup: { inline_keyboard: buttons } },
  );
}

export async function ban(ctx: Ctx): Promise<void> {
  if (!(await requireRole(ctx, 'admin'))) return;
  const targetId = ctx.targetId;
  if (targetId === null) return reply(ctx, missingTargetText(ctx, `Usage: <code>/ban [reason]</code>\n${NO_TARGET}`));
  if (!(await canActOnTarget(ctx, targetId))) return;
  const reason = ctx.rest.trim() || 'No reason';
  const ok = await banUser(ctx.env, ctx.api, ctx.chatId, ctx.from.id, targetId, reason);
  if (!ok) return reply(ctx, failAction('ban'));
  await reply(
    ctx,
    `🚫 ${mention(targetId, targetDisplay(ctx, targetId))} has been banned.\nReason: ${escapeHtml(reason)}`,
  );
  if (ctx.role !== 'owner') {
    await checkTreason(ctx.env, ctx.api, ctx.settings, ctx.chatId, ctx.from.id, displayName(ctx.from));
  }
}

export async function tban(ctx: Ctx): Promise<void> {
  if (!(await requireRole(ctx, 'admin'))) return;
  const targetId = ctx.targetId;
  if (targetId === null) return reply(ctx, USAGE_TBAN);
  if (!(await canActOnTarget(ctx, targetId))) return;
  const rest = ctx.rest.trim();
  const space = rest.indexOf(' ');
  const durToken = space === -1 ? rest : rest.slice(0, space);
  const reason = (space === -1 ? '' : rest.slice(space + 1).trim()) || 'No reason';
  const seconds = parseDuration(durToken);
  if (seconds === null || seconds < 30) return reply(ctx, USAGE_TBAN);
  const until = Math.floor(Date.now() / 1000) + seconds;
  const res = await ctx.api.banChatMember(ctx.chatId, targetId, until);
  if (res === null) return reply(ctx, failAction('ban temporarily'));
  await logAction(ctx.env.DB, ctx.chatId, ctx.from.id, 'ban', targetId, `tban ${durToken}: ${reason}`);
  await reply(
    ctx,
    `⏳🚫 ${mention(targetId, targetDisplay(ctx, targetId))} has been banned for <b>${formatDuration(seconds)}</b>.\nReason: ${escapeHtml(reason)}`,
  );
  if (ctx.role !== 'owner') {
    await checkTreason(ctx.env, ctx.api, ctx.settings, ctx.chatId, ctx.from.id, displayName(ctx.from));
  }
}

export async function unban(ctx: Ctx): Promise<void> {
  if (!(await requireRole(ctx, 'admin'))) return;
  const targetId = ctx.targetId;
  if (targetId === null) return reply(ctx, missingTargetText(ctx, `Usage: <code>/unban &lt;user_id&gt;</code>\n${NO_TARGET}`));
  const ok = await unbanUser(ctx.env, ctx.api, ctx.chatId, ctx.from.id, targetId);
  if (!ok) return reply(ctx, failAction('unban'));
  await reply(ctx, `✅ ${mention(targetId, targetDisplay(ctx, targetId))} has been unbanned.`);
}

export async function kick(ctx: Ctx): Promise<void> {
  if (!(await requireRole(ctx, 'admin'))) return;
  const targetId = ctx.targetId;
  if (targetId === null) return reply(ctx, missingTargetText(ctx, `Usage: <code>/kick [reason]</code>\n${NO_TARGET}`));
  if (!(await canActOnTarget(ctx, targetId))) return;
  const reason = ctx.rest.trim() || 'No reason';
  const ok = await kickUser(ctx.env, ctx.api, ctx.chatId, ctx.from.id, targetId, reason);
  if (!ok) return reply(ctx, failAction('kick'));
  await reply(
    ctx,
    `👢 ${mention(targetId, targetDisplay(ctx, targetId))} has been kicked.\nReason: ${escapeHtml(reason)}`,
  );
}

export async function promote(ctx: Ctx): Promise<void> {
  if (!(await isRealAdmin(ctx.env, ctx.api, ctx.chatId, ctx.from.id, ctx.from.username))) {
    return reply(ctx, '⛔️ Only the bot owner can promote admins.');
  }
  const targetId = ctx.targetId;
  if (targetId === null) return reply(ctx, missingTargetText(ctx, `Usage: <code>/promote</code>\n${NO_TARGET}`));
  if (!(await canActOnTarget(ctx, targetId))) return;
  await openAdminPickerForChat(
    ctx.env,
    ctx.api,
    ctx.chatId,
    ctx.chatId,
    ctx.from.id,
    targetId,
    targetDisplay(ctx, targetId),
    ctx.botId,
    ctx.msg.message_id,
  );
}

export async function demote(ctx: Ctx): Promise<void> {
  if (!(await isRealAdmin(ctx.env, ctx.api, ctx.chatId, ctx.from.id, ctx.from.username))) {
    return reply(ctx, '⛔️ Only the bot owner can demote admins.');
  }
  const targetId = ctx.targetId;
  if (targetId === null) return reply(ctx, missingTargetText(ctx, `Usage: <code>/demote</code>\n${NO_TARGET}`));
  if (!(await canActOnTarget(ctx, targetId))) return;
  const ok = await demoteUser(ctx.env, ctx.api, ctx.chatId, ctx.from.id, targetId);
  if (!ok) return reply(ctx, failAction('demote'));
  await reply(ctx, `⬇️ Admin rights revoked from ${mention(targetId, targetDisplay(ctx, targetId))}.`);
}

export async function purge(ctx: Ctx): Promise<void> {
  if (!(await requireRole(ctx, 'admin'))) return;
  const replyMsg = ctx.msg.reply_to_message;
  const countArg = Number(ctx.args.trim());
  const ids: number[] = [];

  if (replyMsg) {
    const start = replyMsg.message_id;
    const end = ctx.msg.message_id;
    const total = Math.min(100, end - start + 1);
    for (let i = 0; i < total; i++) ids.push(end - i);
  } else if (Number.isInteger(countArg) && countArg > 0) {
    const total = Math.min(100, countArg);
    for (let i = 0; i <= total; i++) ids.push(ctx.msg.message_id - i);
  } else {
    return reply(ctx, 'Usage: reply to a message with <code>/purge</code>, or run <code>/purge 20</code> (max 100).');
  }

  const res = await ctx.api.deleteMessages(ctx.chatId, ids);
  if (res === null) {
    for (const id of ids.slice(0, 20)) await ctx.api.deleteMessage(ctx.chatId, id);
  }
  await logAction(ctx.env.DB, ctx.chatId, ctx.from.id, 'purge', null, `${ids.length} msgs`);
  await ctx.api.sendMessage(ctx.chatId, `🧹 Purged ${ids.length} messages.`);
}

export async function delMessage(ctx: Ctx): Promise<void> {
  if (!(await requireRole(ctx, 'moderator'))) return;
  const replyMsg = ctx.msg.reply_to_message;
  if (!replyMsg) return reply(ctx, 'Reply to the message you want to delete.');
  await ctx.api.deleteMessage(ctx.chatId, replyMsg.message_id);
  await ctx.api.deleteMessage(ctx.chatId, ctx.msg.message_id);
}

export async function unpin(ctx: Ctx): Promise<void> {
  if (!(await requireRole(ctx, 'moderator'))) return;
  const targetMsgId = ctx.msg.reply_to_message?.message_id;
  const res = await ctx.api.unpinChatMessage(ctx.chatId, targetMsgId);
  if (res === null) return reply(ctx, failAction('unpin'));
  await reply(ctx, '📍 Message unpinned.');
}

export async function unpinAll(ctx: Ctx): Promise<void> {
  if (!(await requireRole(ctx, 'admin'))) return;
  const res = await ctx.api.unpinAllChatMessages(ctx.chatId);
  if (res === null) return reply(ctx, failAction('unpin all messages'));
  await reply(ctx, '📍 All pinned messages have been unpinned.');
}

export async function logs(ctx: Ctx): Promise<void> {
  if (!(await requireRole(ctx, 'admin'))) return;
  const rows = await listRecentLogs(ctx.env.DB, ctx.chatId, 15);
  if (!rows.length) return reply(ctx, 'No audit logs recorded yet.');
  const lines = rows.map((r) => {
    const target = r.target_id ? ` → <code>${r.target_id}</code>` : '';
    const reason = r.reason ? ` (${escapeHtml(r.reason.slice(0, 40))})` : '';
    return `• <b>${escapeHtml(r.action)}</b> by <code>${r.actor_id}</code>${target}${reason}`;
  });
  await reply(ctx, `<b>Recent moderation logs:</b>\n${lines.join('\n')}`);
}

export async function setAdmin(ctx: Ctx): Promise<void> {
  if (!(await isRealAdmin(ctx.env, ctx.api, ctx.chatId, ctx.from.id, ctx.from.username))) {
    return reply(ctx, '⛔️ Only the bot owner can assign bot admins.');
  }
  const targetId = ctx.targetId;
  if (targetId === null) {
    return reply(ctx, missingTargetText(ctx, `Usage: <code>/setadmin &lt;moderator|admin&gt;</code>\n${NO_TARGET}`));
  }
  if (!(await canActOnTarget(ctx, targetId))) return;
  const role = ctx.rest.trim().toLowerCase();
  if (role !== 'moderator' && role !== 'admin') {
    return reply(ctx, 'Role must be <code>moderator</code> or <code>admin</code>.');
  }
  await setBotAdmin(ctx.env.DB, ctx.chatId, targetId, role, ctx.from.id);
  await reply(ctx, `✅ ${mention(targetId, targetDisplay(ctx, targetId))} has been registered as bot <b>${role}</b>.`);
}

export async function delAdmin(ctx: Ctx): Promise<void> {
  if (!(await isRealAdmin(ctx.env, ctx.api, ctx.chatId, ctx.from.id, ctx.from.username))) {
    return reply(ctx, '⛔️ Only the bot owner can remove bot admins.');
  }
  const targetId = ctx.targetId;
  if (targetId === null) return reply(ctx, missingTargetText(ctx, `Usage: <code>/deladmin</code>\n${NO_TARGET}`));
  if (!(await canActOnTarget(ctx, targetId))) return;
  await removeBotAdmin(ctx.env.DB, ctx.chatId, targetId);
  await reply(ctx, `✅ ${mention(targetId, targetDisplay(ctx, targetId))} has been removed from bot admins.`);
}

export async function listAdmins(ctx: Ctx): Promise<void> {
  if (!(await requireRole(ctx, 'moderator'))) return;
  const rows = await listBotAdmins(ctx.env.DB, ctx.chatId);
  if (!rows.length) return reply(ctx, 'No delegated bot admins registered yet.');
  const lines: string[] = [];
  for (const r of rows) {
    const known = await getKnownUserById(ctx.env.DB, r.user_id);
    const label = known?.username ? `@${known.username}` : known?.first_name || 'User';
    lines.push(`• ${mention(r.user_id, label)} — <b>${r.role}</b>`);
  }
  await reply(ctx, `<b>Bot admins:</b>\n${lines.join('\n')}`);
}
