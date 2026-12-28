import type { Env } from '../config';
import { deleteMute, logAction, upsertMute } from '../db/queries';
import type { AdminRights, TelegramApi } from '../telegram/api';
import { invalidateAdminCache } from './permissions';

export async function restoreChatMemberWithGroupDefaults(
  api: TelegramApi,
  chatId: number,
  userId: number,
) {
  const chat = await api.getChat(chatId);
  return api.restoreChatMember(chatId, userId, chat?.permissions);
}

export async function muteUser(
  env: Env,
  api: TelegramApi,
  chatId: number,
  actorId: number,
  targetId: number,
  untilSeconds: number,
  reason: string,
): Promise<boolean> {
  const res = await api.restrictChatMember(chatId, targetId, untilSeconds);
  if (res === null) return false;
  await upsertMute(env.DB, chatId, targetId, untilSeconds, reason);
  await logAction(env.DB, chatId, actorId, 'mute', targetId, reason);
  return true;
}

export async function unmuteUser(
  env: Env,
  api: TelegramApi,
  chatId: number,
  actorId: number,
  targetId: number,
): Promise<boolean> {
  const res = await restoreChatMemberWithGroupDefaults(api, chatId, targetId);
  if (res === null) return false;
  await deleteMute(env.DB, chatId, targetId);
  await logAction(env.DB, chatId, actorId, 'unmute', targetId, null);
  return true;
}

export async function banUser(
  env: Env,
  api: TelegramApi,
  chatId: number,
  actorId: number,
  targetId: number,
  reason: string,
): Promise<boolean> {
  const res = await api.banChatMember(chatId, targetId);
  if (res === null) return false;
  await logAction(env.DB, chatId, actorId, 'ban', targetId, reason);
  return true;
}

export async function unbanUser(
  env: Env,
  api: TelegramApi,
  chatId: number,
  actorId: number,
  targetId: number,
): Promise<boolean> {
  const res = await api.unbanChatMember(chatId, targetId);
  if (res === null) return false;
  await logAction(env.DB, chatId, actorId, 'unban', targetId, null);
  return true;
}

export async function kickUser(
  env: Env,
  api: TelegramApi,
  chatId: number,
  actorId: number,
  targetId: number,
  reason: string,
): Promise<boolean> {
  const banned = await api.banChatMember(chatId, targetId);
  if (banned === null) return false;
  await api.unbanChatMember(chatId, targetId);
  await logAction(env.DB, chatId, actorId, 'kick', targetId, reason);
  return true;
}

export async function promoteUser(
  env: Env,
  api: TelegramApi,
  chatId: number,
  actorId: number,
  targetId: number,
  botId?: number | null,
): Promise<boolean> {
  let rights: AdminRights | undefined;
  if (botId) {
    const me = await api.getChatMember(chatId, botId);
    if (me && me.status === 'administrator') {
      rights = {
        can_manage_chat: Boolean(me.can_manage_chat),
        can_delete_messages: Boolean(me.can_delete_messages),
        can_restrict_members: Boolean(me.can_restrict_members),
        can_invite_users: Boolean(me.can_invite_users),
        can_pin_messages: Boolean(me.can_pin_messages),
        can_manage_video_chats: Boolean(me.can_manage_video_chats),
      };
    }
  }
  const res = await api.promoteChatMember(chatId, targetId, rights);
  if (res === null) return false;
  invalidateAdminCache(chatId);
  await logAction(env.DB, chatId, actorId, 'promote', targetId, null);
  return true;
}

export async function demoteUser(
  env: Env,
  api: TelegramApi,
  chatId: number,
  actorId: number,
  targetId: number,
): Promise<boolean> {
  const res = await api.demoteChatMember(chatId, targetId);
  if (res === null) return false;
  invalidateAdminCache(chatId);
  await logAction(env.DB, chatId, actorId, 'demote', targetId, null);
  return true;
}
