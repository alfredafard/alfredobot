import type { Env } from '../config';
import { all, first, run, type Db } from '../db/d1';
import type { GroupSettings } from '../db/queries';
import type { TelegramApi } from '../telegram/api';
import { failAction, warnLimitMessage, warnMessage } from '../utils/texts';
import { banUser, kickUser, muteUser } from './actions';

export interface WarnRow {
  id: number;
  reason: string | null;
  created_at: number;
}

export async function addWarn(
  db: Db,
  chatId: number,
  userId: number,
  reason: string,
  now = Math.floor(Date.now() / 1000),
): Promise<number> {
  await run(
    db,
    `INSERT INTO warns (chat_id, user_id, reason, created_at) VALUES (?, ?, ?, ?)`,
    chatId,
    userId,
    reason,
    now,
  );
  const row = await first<{ c: number }>(
    db,
    `SELECT COUNT(*) AS c FROM warns WHERE chat_id = ? AND user_id = ?`,
    chatId,
    userId,
  );
  return row?.c ?? 0;
}

export async function listWarns(db: Db, chatId: number, userId: number): Promise<WarnRow[]> {
  return all(
    db,
    `SELECT id, reason, created_at FROM warns WHERE chat_id = ? AND user_id = ? ORDER BY created_at ASC`,
    chatId,
    userId,
  );
}

export async function removeLastWarn(db: Db, chatId: number, userId: number): Promise<boolean> {
  const latest = await first<{ id: number }>(
    db,
    `SELECT id FROM warns WHERE chat_id = ? AND user_id = ? ORDER BY created_at DESC, id DESC LIMIT 1`,
    chatId,
    userId,
  );
  if (!latest) return false;
  await run(db, `DELETE FROM warns WHERE id = ?`, latest.id);
  return true;
}

export async function clearWarns(db: Db, chatId: number, userId: number): Promise<void> {
  await run(db, `DELETE FROM warns WHERE chat_id = ? AND user_id = ?`, chatId, userId);
}

export async function applyWarn(
  env: Env,
  api: TelegramApi,
  settings: GroupSettings,
  chatId: number,
  userId: number,
  userName: string,
  reason: string,
  actorId: number,
): Promise<void> {
  const count = await addWarn(env.DB, chatId, userId, reason);
  if (count < settings.warn_limit) {
    await api.sendMessage(chatId, warnMessage(userName, count, settings.warn_limit, reason), {
      reply_markup: {
        inline_keyboard: [
          [
            { text: '➖ Remove 1', callback_data: `w:rm:${chatId}:${userId}` },
            { text: '🗑 Clear all', callback_data: `w:cl:${chatId}:${userId}` },
          ],
        ],
      },
    });
    return;
  }

  const action = settings.warn_action;
  const actionReason = `Warn limit reached: ${reason}`;
  let ok = false;
  let effectiveMuteSeconds = settings.warn_mute_seconds;
  if (action === 'ban') {
    ok = await banUser(env, api, chatId, actorId, userId, actionReason);
  } else if (action === 'kick') {
    ok = await kickUser(env, api, chatId, actorId, userId, actionReason);
  } else {
    // Telegram treats until_date < 30s from now as a permanent restriction.
    effectiveMuteSeconds = Math.max(30, settings.warn_mute_seconds);
    const until = Math.floor(Date.now() / 1000) + effectiveMuteSeconds;
    ok = await muteUser(env, api, chatId, actorId, userId, until, actionReason);
  }
  if (!ok) {
    const label = action === 'ban' ? 'ban' : action === 'kick' ? 'kick' : 'mute';
    await api.sendMessage(chatId, failAction(label));
    return;
  }
  await clearWarns(env.DB, chatId, userId);
  await api.sendMessage(chatId, warnLimitMessage(userName, settings.warn_limit, action, effectiveMuteSeconds));
}
