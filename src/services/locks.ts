import type { Env } from '../config';
import {
  deleteTimedLock,
  getSettings,
  logAction,
  updateSettings,
  upsertTimedLock,
  type GroupSettings,
} from '../db/queries';
import { DEFAULT_RESTORE_PERMISSIONS, LOCKED_CHAT_PERMISSIONS, type TelegramApi } from '../telegram/api';
import type { ChatPermissions } from '../telegram/types';

export const LOCK_FIELDS: Record<string, string> = {
  all: 'lock_all',
  chat: 'lock_all',
  text: 'lock_text',
  photo: 'lock_photo',
  video: 'lock_video',
  document: 'lock_document',
  sticker: 'lock_sticker',
  gif: 'lock_gif',
  voice: 'lock_voice',
  audio: 'lock_audio',
  poll: 'lock_poll',
  link: 'anti_link',
  forward: 'anti_forward',
};

export const MEDIA_LOCK_FIELDS = [
  'lock_photo',
  'lock_video',
  'lock_document',
  'lock_sticker',
  'lock_gif',
  'lock_voice',
  'lock_audio',
];

export const LOCK_LABELS: Record<string, string> = {
  lock_all: 'Full group (chat)',
  lock_text: 'Text messages',
  lock_photo: 'Photos',
  lock_video: 'Videos',
  lock_document: 'Documents',
  lock_sticker: 'Stickers',
  lock_gif: 'GIFs',
  lock_voice: 'Voice messages',
  lock_audio: 'Audio',
  lock_poll: 'Polls',
  anti_link: 'Links',
  anti_forward: 'Forwards',
};

function parseSavedPermissions(raw: string | null): ChatPermissions {
  if (!raw) return DEFAULT_RESTORE_PERMISSIONS;
  try {
    const parsed = JSON.parse(raw) as ChatPermissions;
    return parsed && typeof parsed === 'object' ? parsed : DEFAULT_RESTORE_PERMISSIONS;
  } catch {
    return DEFAULT_RESTORE_PERMISSIONS;
  }
}

export async function lockGroupAll(
  env: Env,
  api: TelegramApi,
  chatId: number,
  actorId: number,
  durationSeconds?: number | null,
): Promise<{ permOk: boolean }> {
  const settings = await getSettings(env.DB, chatId);
  const patch: Record<string, string | number | null> = { lock_all: 1 };
  if (!settings.lock_all) {
    const chat = await api.getChat(chatId);
    if (chat?.permissions) {
      patch.saved_permissions = JSON.stringify(chat.permissions);
    }
  }
  await updateSettings(env.DB, chatId, patch);
  const permRes = await api.setChatPermissions(chatId, LOCKED_CHAT_PERMISSIONS);
  if (durationSeconds && durationSeconds > 0) {
    await upsertTimedLock(env.DB, chatId, 'all', Math.floor(Date.now() / 1000) + durationSeconds, actorId);
  } else {
    await deleteTimedLock(env.DB, chatId, 'all');
  }
  await logAction(
    env.DB,
    chatId,
    actorId,
    'lock',
    null,
    durationSeconds ? `all (${durationSeconds}s)` : 'all',
  );
  return { permOk: permRes !== null };
}

export async function unlockGroupAll(
  env: Env,
  api: TelegramApi,
  chatId: number,
  actorId: number,
): Promise<{ permOk: boolean }> {
  const settings = await getSettings(env.DB, chatId);
  const restore = parseSavedPermissions(settings.saved_permissions);
  const permRes = await api.setChatPermissions(chatId, restore);
  await updateSettings(env.DB, chatId, { lock_all: 0, saved_permissions: null, night_active: 0 });
  await deleteTimedLock(env.DB, chatId, 'all');
  await logAction(env.DB, chatId, actorId, 'unlock', null, 'all');
  return { permOk: permRes !== null };
}

export async function setSingleLock(
  env: Env,
  api: TelegramApi,
  chatId: number,
  actorId: number,
  lockKey: string,
  enabled: boolean,
  durationSeconds?: number | null,
): Promise<{ label: string; permOk?: boolean }> {
  const normalizedKey = lockKey === 'chat' ? 'all' : lockKey;
  if (normalizedKey === 'all') {
    const res = enabled
      ? await lockGroupAll(env, api, chatId, actorId, durationSeconds)
      : await unlockGroupAll(env, api, chatId, actorId);
    return { label: LOCK_LABELS.lock_all, permOk: res.permOk };
  }
  if (normalizedKey === 'media') {
    const patch: Record<string, number> = {};
    for (const f of MEDIA_LOCK_FIELDS) patch[f] = enabled ? 1 : 0;
    await updateSettings(env.DB, chatId, patch);
    if (enabled && durationSeconds && durationSeconds > 0) {
      await upsertTimedLock(env.DB, chatId, 'media', Math.floor(Date.now() / 1000) + durationSeconds, actorId);
    } else {
      await deleteTimedLock(env.DB, chatId, 'media');
    }
    return { label: 'All media' };
  }
  const field = LOCK_FIELDS[normalizedKey];
  if (!field) throw new Error(`Unknown lock key: ${lockKey}`);
  await updateSettings(env.DB, chatId, { [field]: enabled ? 1 : 0 });
  if (enabled && durationSeconds && durationSeconds > 0) {
    await upsertTimedLock(
      env.DB,
      chatId,
      normalizedKey,
      Math.floor(Date.now() / 1000) + durationSeconds,
      actorId,
    );
  } else {
    await deleteTimedLock(env.DB, chatId, normalizedKey);
  }
  return { label: LOCK_LABELS[field] };
}

export function listActiveLockLabels(settings: GroupSettings): string[] {
  const active: string[] = [];
  const seen = new Set<string>();
  for (const field of Object.values(LOCK_FIELDS)) {
    if (seen.has(field)) continue;
    seen.add(field);
    if ((settings as unknown as Record<string, number>)[field]) {
      active.push(LOCK_LABELS[field]);
    }
  }
  return active;
}
