import type { Ctx } from '../context';
import { requireRole } from '../context';
import {
  addFilter,
  listChatTimedLocks,
  listFilters,
  listReplies,
  removeFilter,
  removeReply,
  setReply,
  updateSettings,
} from '../db/queries';
import { LOCK_FIELDS, LOCK_LABELS, listActiveLockLabels, setSingleLock } from '../services/locks';
import { escapeHtml } from '../utils/texts';
import { formatDuration, parseDuration } from '../utils/time';

async function reply(ctx: Ctx, text: string): Promise<void> {
  await ctx.api.sendMessage(ctx.chatId, text, { reply_to_message_id: ctx.msg.message_id });
}

const VALID_LOCK_KEYS = [...new Set([...Object.keys(LOCK_FIELDS), 'media'])];

async function setLock(ctx: Ctx, enabled: boolean): Promise<void> {
  if (!(await requireRole(ctx, 'admin'))) return;
  const parts = ctx.args.trim().split(/\s+/).filter(Boolean);
  const type = parts[0]?.toLowerCase();
  const durToken = parts[1];
  if (!type || !VALID_LOCK_KEYS.includes(type)) {
    return reply(
      ctx,
      `Usage: <code>/${ctx.command} &lt;${VALID_LOCK_KEYS.join('|')}&gt;${enabled ? ' [duration]' : ''}</code>\n` +
        'Example: <code>/lock all 30m</code> or <code>/lock photo 1h</code>',
    );
  }
  let durationSeconds: number | null = null;
  if (enabled && durToken) {
    durationSeconds = parseDuration(durToken);
    if (durationSeconds === null || durationSeconds < 60) {
      return reply(ctx, '❌ Lock duration must be at least 1 minute (e.g. <code>10m</code>, <code>2h</code>, <code>1d</code>).');
    }
  }
  const res = await setSingleLock(ctx.env, ctx.api, ctx.chatId, ctx.from.id, type, enabled, durationSeconds);
  const icon = enabled ? '🔒' : '🔓';
  const suffix = enabled && durationSeconds ? ` for ${formatDuration(durationSeconds)}` : '';
  let note = '';
  if ((type === 'all' || type === 'chat') && res.permOk === false) {
    note = '\n⚠️ Bot lacks permission to change chat permissions; messages will still be deleted, but grant "Restrict users" to block typing completely.';
  }
  await reply(ctx, `${icon} ${res.label} ${enabled ? 'locked' : 'unlocked'}${suffix}.${note}`);
}

export async function lock(ctx: Ctx): Promise<void> {
  await setLock(ctx, true);
}

export async function unlock(ctx: Ctx): Promise<void> {
  await setLock(ctx, false);
}

export async function locks(ctx: Ctx): Promise<void> {
  const active = listActiveLockLabels(ctx.settings);
  const timed = await listChatTimedLocks(ctx.env.DB, ctx.chatId);
  const now = Math.floor(Date.now() / 1000);
  const lines: string[] = [];

  if (!active.length) {
    lines.push('🔓 Nothing is currently locked.');
  } else {
    lines.push(`🔒 <b>Active locks:</b>\n${active.map((l) => `• ${l}`).join('\n')}`);
  }

  if (timed.length) {
    lines.push('', '⏳ <b>Timed locks:</b>');
    for (const row of timed) {
      const label = row.lock_key === 'media' ? 'All media' : LOCK_LABELS[LOCK_FIELDS[row.lock_key]] ?? row.lock_key;
      const left = Math.max(0, row.unlock_at - now);
      lines.push(`• ${label} — unlocks in ${formatDuration(left)}`);
    }
  }

  if (ctx.settings.night_start && ctx.settings.night_end) {
    const status = ctx.settings.night_active ? 'active (locked)' : 'scheduled';
    lines.push('', `🌙 <b>Night mode:</b> ${ctx.settings.night_start} to ${ctx.settings.night_end} — ${status}`);
  }

  lines.push('', `⚠️ Warn on lock violation: ${ctx.settings.lock_warn ? 'ON' : 'OFF'}`);
  await reply(ctx, lines.join('\n'));
}

export async function nightmode(ctx: Ctx): Promise<void> {
  if (!(await requireRole(ctx, 'admin'))) return;
  const raw = ctx.args.trim().toLowerCase();
  if (raw === 'off') {
    await updateSettings(ctx.env.DB, ctx.chatId, { night_start: null, night_end: null, night_active: 0 });
    return reply(ctx, '☀️ Night mode disabled.');
  }
  const match = raw.match(/^([01]?\d|2[0-3]):([0-5]\d)\s+([01]?\d|2[0-3]):([0-5]\d)$/);
  if (!match) {
    return reply(
      ctx,
      'Usage:\n<code>/nightmode 01:00 07:00</code> (auto-lock daily)\n<code>/nightmode off</code> (disable)',
    );
  }
  const start = `${match[1].padStart(2, '0')}:${match[2]}`;
  const end = `${match[3].padStart(2, '0')}:${match[4]}`;
  if (start === end) return reply(ctx, '❌ Start and end times cannot be the same.');
  await updateSettings(ctx.env.DB, ctx.chatId, { night_start: start, night_end: end });
  await reply(ctx, `🌙 Night mode configured: the group will auto-lock daily from <b>${start}</b> to <b>${end}</b>.`);
}

export async function addFilterWord(ctx: Ctx): Promise<void> {
  if (!(await requireRole(ctx, 'admin'))) return;
  const word = ctx.args.trim().toLowerCase();
  if (!word) return reply(ctx, 'Usage: <code>/filter &lt;word&gt;</code>');
  await addFilter(ctx.env.DB, ctx.chatId, word);
  await reply(ctx, `✅ Added "${escapeHtml(word)}" to banned words.`);
}

export async function removeFilterWord(ctx: Ctx): Promise<void> {
  if (!(await requireRole(ctx, 'admin'))) return;
  const word = ctx.args.trim().toLowerCase();
  if (!word) return reply(ctx, 'Usage: <code>/unfilter &lt;word&gt;</code>');
  await removeFilter(ctx.env.DB, ctx.chatId, word);
  await reply(ctx, `✅ Removed "${escapeHtml(word)}" from banned words.`);
}

export async function filters(ctx: Ctx): Promise<void> {
  if (!(await requireRole(ctx, 'moderator'))) return;
  const rows = await listFilters(ctx.env.DB, ctx.chatId);
  if (!rows.length) return reply(ctx, 'The banned words list is empty.');
  await reply(ctx, `<b>Banned words:</b>\n${rows.map((r) => `• ${escapeHtml(r.word)}`).join('\n')}`);
}

export async function setAutoReply(ctx: Ctx): Promise<void> {
  if (!(await requireRole(ctx, 'admin'))) return;
  const raw = ctx.args;
  const sep = raw.indexOf('|');
  if (sep === -1) return reply(ctx, 'Usage: <code>/setreply keyword | response</code>');
  const keyword = raw.slice(0, sep).trim().toLowerCase();
  const response = raw.slice(sep + 1).trim();
  if (!keyword || !response) return reply(ctx, 'Usage: <code>/setreply keyword | response</code>');
  await setReply(ctx.env.DB, ctx.chatId, keyword, response);
  await reply(ctx, `✅ Auto-reply saved for "${escapeHtml(keyword)}".`);
}

export async function delAutoReply(ctx: Ctx): Promise<void> {
  if (!(await requireRole(ctx, 'admin'))) return;
  const keyword = ctx.args.trim().toLowerCase();
  if (!keyword) return reply(ctx, 'Usage: <code>/delreply &lt;keyword&gt;</code>');
  await removeReply(ctx.env.DB, ctx.chatId, keyword);
  await reply(ctx, `✅ Auto-reply "${escapeHtml(keyword)}" removed.`);
}

export async function replies(ctx: Ctx): Promise<void> {
  if (!(await requireRole(ctx, 'moderator'))) return;
  const rows = await listReplies(ctx.env.DB, ctx.chatId);
  if (!rows.length) return reply(ctx, 'No auto-replies configured.');
  const lines = rows.map((r) => `• <b>${escapeHtml(r.keyword)}</b> → ${escapeHtml(r.response)}`);
  await reply(ctx, `<b>Auto-replies:</b>\n${lines.join('\n')}`);
}
