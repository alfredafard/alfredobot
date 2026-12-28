import type { Env } from '../config';
import { getOwnerId } from '../config';
import { countRecentBans, logAction, removeBotAdmin, type GroupSettings } from '../db/queries';
import type { TelegramApi } from '../telegram/api';
import { escapeHtml, treasonMessage } from '../utils/texts';
import { invalidateAdminCache } from './permissions';

export { logAction };

export async function checkTreason(
  env: Env,
  api: TelegramApi,
  settings: GroupSettings,
  chatId: number,
  actorId: number,
  actorName: string,
  isChannel = false,
): Promise<boolean> {
  if (!settings.anti_treason_enabled) return false;
  const now = Math.floor(Date.now() / 1000);
  const count = await countRecentBans(env.DB, chatId, actorId, now - settings.treason_window);
  if (count < settings.treason_limit) return false;

  // Treason: revoke admin access, then ban the actor.
  await api.demoteChatMember(chatId, actorId);
  invalidateAdminCache(chatId);
  await api.banChatMember(chatId, actorId);
  await removeBotAdmin(env.DB, chatId, actorId);
  await logAction(env.DB, chatId, actorId, 'treason', actorId, `${count} bans in ${settings.treason_window}s`);

  const alert = treasonMessage(actorName, count, settings.treason_window);
  if (!isChannel) {
    await api.sendMessage(chatId, alert);
  }
  const ownerId = getOwnerId(env);
  if (ownerId) {
    await api.sendMessage(
      ownerId,
      `🚨 <b>Anti-Treason Alert</b> (<code>${chatId}</code>)\n${alert}`,
    );
  }
  return true;
}

export async function handleUnauthorizedAdminChange(
  env: Env,
  api: TelegramApi,
  settings: GroupSettings,
  chatId: number,
  actorId: number,
  actorName: string,
  targetId: number,
  changeType: 'promote' | 'demote',
  isChannel = false,
): Promise<void> {
  await logAction(env.DB, chatId, actorId, changeType, targetId, 'via chat_member');
  if (!settings.anti_treason_promote) return;

  await api.demoteChatMember(chatId, actorId);
  invalidateAdminCache(chatId);
  await removeBotAdmin(env.DB, chatId, actorId);

  const label = changeType === 'promote' ? 'promoting' : 'demoting';
  const msg =
    `🚨 <b>Anti-Treason (Admin Change):</b> <b>${escapeHtml(actorName)}</b> (<code>${actorId}</code>) ` +
    `attempted ${label} user <code>${targetId}</code>. Their admin rights were revoked.`;

  if (!isChannel) {
    await api.sendMessage(chatId, msg);
  }
  const ownerId = getOwnerId(env);
  if (ownerId) {
    await api.sendMessage(ownerId, `🚨 <b>Anti-Treason Alert</b> (<code>${chatId}</code>)\n${msg}`);
  }
}
