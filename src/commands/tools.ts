import type { Ctx } from '../context';
import { requireRole, targetDisplay } from '../context';
import { getBotName, getOwnerId } from '../config';
import {
  addScheduled,
  deleteChatScheduled,
  getKnownUserById,
  getMute,
  getTopStats,
  getTotalMessages,
  getUserStat,
  listChatScheduled,
} from '../db/queries';
import { getRole, hasRole } from '../services/permissions';
import { listWarns } from '../services/warns';
import { displayName, escapeHtml, helpText, mention } from '../utils/texts';
import { formatDuration, parseDuration } from '../utils/time';

async function reply(ctx: Ctx, text: string): Promise<void> {
  await ctx.api.sendMessage(ctx.chatId, text, { reply_to_message_id: ctx.msg.message_id });
}

export async function help(ctx: Ctx): Promise<void> {
  await reply(ctx, helpText(getBotName(ctx.env)));
}

export async function idCommand(ctx: Ctx): Promise<void> {
  const lines = [
    `<b>Chat:</b> <code>${ctx.chatId}</code>`,
    `<b>You:</b> ${mention(ctx.from.id, displayName(ctx.from))} — <code>${ctx.from.id}</code>`,
  ];
  const replyFrom = ctx.msg.reply_to_message?.from;
  if (replyFrom) {
    lines.push(`<b>Replied user:</b> ${mention(replyFrom.id, displayName(replyFrom))} — <code>${replyFrom.id}</code>`);
  }
  await reply(ctx, lines.join('\n'));
}

export async function info(ctx: Ctx): Promise<void> {
  const targetId = ctx.targetId ?? ctx.from.id;
  if (targetId !== ctx.from.id && !hasRole(ctx.role, 'moderator')) {
    return reply(ctx, '⛔️ Only moderators/admins can inspect other users.');
  }
  const role = await getRole(ctx.env, ctx.api, ctx.chatId, targetId);
  const warns = await listWarns(ctx.env.DB, ctx.chatId, targetId);
  const msgCount = await getUserStat(ctx.env.DB, ctx.chatId, targetId);
  const mute = await getMute(ctx.env.DB, ctx.chatId, targetId);
  const now = Math.floor(Date.now() / 1000);
  const muteText = mute && mute.until > now ? `Muted (${formatDuration(mute.until - now)} left)` : 'Active';

  const lines = [
    `<b>User Info</b>`,
    `Name: ${mention(targetId, targetDisplay(ctx, targetId))}`,
    `ID: <code>${targetId}</code>`,
    `Role: <b>${role}</b>`,
    `Messages recorded: ${msgCount}`,
    `Warnings: ${warns.length}/${ctx.settings.warn_limit}`,
    `Status: ${muteText}`,
  ];
  await reply(ctx, lines.join('\n'));
}

export async function report(ctx: Ctx): Promise<void> {
  const replyMsg = ctx.msg.reply_to_message;
  if (!replyMsg) return reply(ctx, 'Reply to the offending message with <code>/report</code>.');
  const ownerId = getOwnerId(ctx.env);
  const note = ctx.args.trim() ? `\nNote: ${escapeHtml(ctx.args.trim())}` : '';
  const chatRef = ctx.msg.chat.username
    ? `https://t.me/${ctx.msg.chat.username}/${replyMsg.message_id}`
    : `Chat <code>${ctx.chatId}</code> (msg <code>${replyMsg.message_id}</code>)`;
  if (ownerId) {
    await ctx.api.sendMessage(
      ownerId,
      `🚩 <b>Message Report</b>\nReporter: ${mention(ctx.from.id, displayName(ctx.from))}\nLink: ${chatRef}${note}`,
    );
  }
  await reply(ctx, '✅ Report sent to the bot owner.');
}

export async function stats(ctx: Ctx): Promise<void> {
  const memberCount = await ctx.api.getChatMemberCount(ctx.chatId);
  const total = await getTotalMessages(ctx.env.DB, ctx.chatId);
  const top = await getTopStats(ctx.env.DB, ctx.chatId, 10);
  const lines = [
    '<b>Group Stats</b>',
    `Members: ${memberCount ?? 'unknown'}`,
    `Recorded messages: ${total}`,
  ];
  if (top.length) {
    lines.push('', '<b>Most active members:</b>');
    for (let i = 0; i < top.length; i++) {
      const row = top[i];
      const known = await getKnownUserById(ctx.env.DB, row.user_id);
      const label = known?.username ? `@${known.username}` : known?.first_name || 'User';
      lines.push(`${i + 1}. ${mention(row.user_id, label)} — ${row.messages} msgs`);
    }
  }
  await reply(ctx, lines.join('\n'));
}

export async function rules(ctx: Ctx): Promise<void> {
  const text = ctx.settings.rules_text;
  if (!text) return reply(ctx, 'No rules set yet. An admin can set them with /setrules.');
  await reply(ctx, `📜 <b>Group Rules</b>\n${escapeHtml(text)}`);
}

export async function poll(ctx: Ctx): Promise<void> {
  if (!(await requireRole(ctx, 'moderator'))) return;
  const parts = ctx.args.split('|').map((p) => p.trim());
  const question = parts[0];
  const options = parts.slice(1).filter(Boolean);
  if (!question || options.length < 2) {
    return reply(ctx, 'Usage: <code>/poll question | option 1 | option 2</code>');
  }
  if (options.length > 10) return reply(ctx, 'A maximum of 10 options is allowed.');
  const res = await ctx.api.sendPoll(ctx.chatId, question, options);
  if (res === null) await reply(ctx, '❌ Failed to create poll.');
}

export async function remind(ctx: Ctx): Promise<void> {
  if (!(await requireRole(ctx, 'moderator'))) return;
  const raw = ctx.args.trim();
  const space = raw.indexOf(' ');
  const durToken = space === -1 ? raw : raw.slice(0, space);
  const text = space === -1 ? '' : raw.slice(space + 1).trim();
  const seconds = parseDuration(durToken);
  if (seconds === null || !text) {
    return reply(ctx, 'Usage: <code>/remind &lt;duration&gt; &lt;text&gt;</code>\nExample: <code>/remind 30m Meeting</code>');
  }
  const sendAt = Math.floor(Date.now() / 1000) + seconds;
  await addScheduled(ctx.env.DB, ctx.chatId, escapeHtml(text), sendAt, 0, ctx.from.id);
  await reply(ctx, `⏰ Reminder scheduled for ${formatDuration(seconds)} from now.`);
}

export async function repeat(ctx: Ctx): Promise<void> {
  if (!(await requireRole(ctx, 'admin'))) return;
  const raw = ctx.args.trim();
  const space = raw.indexOf(' ');
  const durToken = space === -1 ? raw : raw.slice(0, space);
  const text = space === -1 ? '' : raw.slice(space + 1).trim();
  const seconds = parseDuration(durToken);
  if (seconds === null || seconds < 300 || !text) {
    return reply(ctx, 'Usage: <code>/repeat &lt;interval min 5m&gt; &lt;text&gt;</code>\nExample: <code>/repeat 6h Please follow the rules</code>');
  }
  const sendAt = Math.floor(Date.now() / 1000) + seconds;
  await addScheduled(ctx.env.DB, ctx.chatId, escapeHtml(text), sendAt, seconds, ctx.from.id);
  await reply(ctx, `🔁 Repeating message scheduled every ${formatDuration(seconds)}.`);
}

export async function schedules(ctx: Ctx): Promise<void> {
  if (!(await requireRole(ctx, 'moderator'))) return;
  const rows = await listChatScheduled(ctx.env.DB, ctx.chatId);
  if (!rows.length) return reply(ctx, 'No reminders or repeating messages scheduled.');
  const now = Math.floor(Date.now() / 1000);
  const lines = rows.map((r) => {
    const rep = r.repeat_seconds > 0 ? ` (every ${formatDuration(r.repeat_seconds)})` : '';
    const left = formatDuration(Math.max(0, r.send_at - now));
    return `• <b>#${r.id}</b> in ${left}${rep}: ${r.text.slice(0, 50)}`;
  });
  await reply(ctx, `<b>Scheduled messages:</b>\n${lines.join('\n')}\n\nDelete: <code>/delschedule &lt;id&gt;</code>`);
}

export async function delSchedule(ctx: Ctx): Promise<void> {
  if (!(await requireRole(ctx, 'admin'))) return;
  const id = Number(ctx.args.trim());
  if (!Number.isInteger(id) || id <= 0) return reply(ctx, 'Usage: <code>/delschedule &lt;id&gt;</code>');
  const ok = await deleteChatScheduled(ctx.env.DB, ctx.chatId, id);
  await reply(ctx, ok ? `✅ Deleted schedule #${id}.` : `❌ Schedule #${id} not found.`);
}

export async function pin(ctx: Ctx): Promise<void> {
  if (!(await requireRole(ctx, 'moderator'))) return;
  const replyMsg = ctx.msg.reply_to_message;
  if (!replyMsg) return reply(ctx, 'Reply to the message you want to pin.');
  const res = await ctx.api.pinChatMessage(ctx.chatId, replyMsg.message_id);
  if (res === null) return reply(ctx, '❌ Failed to pin. Make sure the bot can pin messages.');
  if (replyMsg.from) {
    await reply(ctx, `📌 Pinned message from ${escapeHtml(targetDisplay(ctx, replyMsg.from.id))}.`);
  } else {
    await reply(ctx, '📌 Message pinned.');
  }
}
