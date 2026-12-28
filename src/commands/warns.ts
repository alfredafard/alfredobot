import type { Ctx } from '../context';
import { canActOnTarget, requireRole, targetDisplay } from '../context';
import { applyWarn, clearWarns, listWarns, removeLastWarn } from '../services/warns';
import { escapeHtml, mention } from '../utils/texts';

async function reply(ctx: Ctx, text: string, extra: Record<string, unknown> = {}): Promise<void> {
  await ctx.api.sendMessage(ctx.chatId, text, { reply_to_message_id: ctx.msg.message_id, ...extra });
}

const NO_TARGET = 'Specify a user by replying to their message or providing a numeric user ID.';

export async function warn(ctx: Ctx): Promise<void> {
  if (!(await requireRole(ctx, 'moderator'))) return;
  const targetId = ctx.targetId;
  if (targetId === null) return reply(ctx, `Usage: <code>/warn [reason]</code>\n${NO_TARGET}`);
  if (!(await canActOnTarget(ctx, targetId))) return;
  const reason = ctx.rest.trim() || 'No reason';
  await applyWarn(ctx.env, ctx.api, ctx.settings, ctx.chatId, targetId, targetDisplay(ctx, targetId), reason, ctx.from.id);
}

export async function warns(ctx: Ctx): Promise<void> {
  if (!(await requireRole(ctx, 'moderator'))) return;
  const targetId = ctx.targetId;
  if (targetId === null) return reply(ctx, `Usage: <code>/warns</code>\n${NO_TARGET}`);
  const list = await listWarns(ctx.env.DB, ctx.chatId, targetId);
  if (!list.length) {
    return reply(ctx, `✅ ${mention(targetId, targetDisplay(ctx, targetId))} has no warnings.`);
  }
  const lines = list.map((w, i) => `${i + 1}. ${escapeHtml(w.reason ?? 'No reason')}`);
  await reply(
    ctx,
    `⚠️ ${mention(targetId, targetDisplay(ctx, targetId))} has ${list.length} warning(s) (limit: ${ctx.settings.warn_limit}, action: <code>${ctx.settings.warn_action}</code>):\n` +
      lines.join('\n'),
    {
      reply_markup: {
        inline_keyboard: [
          [
            { text: '➖ Remove 1', callback_data: `w:rm:${ctx.chatId}:${targetId}` },
            { text: '🗑 Clear all', callback_data: `w:cl:${ctx.chatId}:${targetId}` },
          ],
        ],
      },
    },
  );
}

export async function unwarn(ctx: Ctx): Promise<void> {
  if (!(await requireRole(ctx, 'moderator'))) return;
  const targetId = ctx.targetId;
  if (targetId === null) return reply(ctx, `Usage: <code>/unwarn</code>\n${NO_TARGET}`);
  const removed = await removeLastWarn(ctx.env.DB, ctx.chatId, targetId);
  if (!removed) return reply(ctx, `ℹ️ ${mention(targetId, targetDisplay(ctx, targetId))} has no warnings.`);
  const left = await listWarns(ctx.env.DB, ctx.chatId, targetId);
  await reply(
    ctx,
    `✅ Removed 1 warning from ${mention(targetId, targetDisplay(ctx, targetId))} (remaining: ${left.length}/${ctx.settings.warn_limit}).`,
  );
}

export async function clearWarnsCmd(ctx: Ctx): Promise<void> {
  if (!(await requireRole(ctx, 'moderator'))) return;
  const targetId = ctx.targetId;
  if (targetId === null) return reply(ctx, `Usage: <code>/clearwarns</code>\n${NO_TARGET}`);
  await clearWarns(ctx.env.DB, ctx.chatId, targetId);
  await reply(ctx, `✅ Cleared all warnings for ${mention(targetId, targetDisplay(ctx, targetId))}.`);
}
