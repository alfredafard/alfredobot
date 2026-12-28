import type { Env } from '../config';
import { isOwner } from '../config';
import { getBotAdmin } from '../db/queries';
import type { TelegramApi } from '../telegram/api';
import { TtlCache } from './cache';

export type Role = 'owner' | 'admin' | 'moderator' | 'member';
export type RequiredRole = 'moderator' | 'admin' | 'owner';

const RANK: Record<Role, number> = { member: 0, moderator: 1, admin: 2, owner: 3 };
const adminIdsCache = new TtlCache<number, Set<number>>(60_000);
const creatorIdCache = new TtlCache<number, number | null>(60_000);

export function invalidateAdminCache(chatId: number): void {
  adminIdsCache.delete(chatId);
  creatorIdCache.delete(chatId);
}

export async function getGroupAdminIds(api: TelegramApi, chatId: number): Promise<Set<number>> {
  const cached = adminIdsCache.get(chatId);
  if (cached.hit) return cached.value;
  const admins = await api.getChatAdministrators(chatId);
  if (!admins) return new Set();
  const ids = new Set(admins.map((a) => a.user.id));
  const creator = admins.find((a) => a.status === 'creator');
  adminIdsCache.set(chatId, ids);
  creatorIdCache.set(chatId, creator ? creator.user.id : null);
  return ids;
}

export async function isGroupCreator(api: TelegramApi, chatId: number, userId: number): Promise<boolean> {
  if (chatId >= 0) return false;
  const cached = creatorIdCache.get(chatId);
  if (cached.hit) return cached.value === userId;
  await getGroupAdminIds(api, chatId);
  const refreshed = creatorIdCache.get(chatId);
  return refreshed.hit && refreshed.value === userId;
}

export async function isTelegramAdmin(api: TelegramApi, chatId: number, userId: number): Promise<boolean> {
  const ids = await getGroupAdminIds(api, chatId);
  return ids.has(userId);
}

export async function isRealAdmin(
  env: Env,
  _api: TelegramApi,
  _chatId: number,
  userId: number,
  username?: string,
): Promise<boolean> {
  // Strictly owner-only: no group admin may promote/demote or manage admins through the bot.
  return isOwner(env, { id: userId, username });
}

export async function getRole(
  env: Env,
  api: TelegramApi,
  chatId: number,
  userId: number,
  username?: string,
): Promise<Role> {
  if (isOwner(env, { id: userId, username })) return 'owner';

  // Strict allowlist: bot_admins added by the owner, plus the Telegram group creator.
  const botAdmin = await getBotAdmin(env.DB, chatId, userId);
  if (botAdmin === 'admin') return 'admin';
  if (botAdmin === 'moderator') return 'moderator';

  if (await isGroupCreator(api, chatId, userId)) return 'admin';

  return 'member';
}

export function hasRole(role: Role, required: RequiredRole): boolean {
  return RANK[role] >= RANK[required];
}

export function isGroupAdmin(role: Role): boolean {
  return role === 'admin' || role === 'owner';
}
