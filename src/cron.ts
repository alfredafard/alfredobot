import type { Env } from './config';
import {
  cleanupOldLogs,
  deleteMute,
  deleteScheduled,
  deleteTimedLock,
  isAllowedGroup,
  listDueScheduled,
  listExpiredMutes,
  listExpiredTimedLocks,
  listNightModeSettings,
  rescheduleScheduled,
  trimRecentMessages,
  updateSettings,
} from './db/queries';
import { restoreChatMemberWithGroupDefaults } from './services/actions';
import { lockGroupAll, setSingleLock, unlockGroupAll } from './services/locks';
import { TelegramApi } from './telegram/api';

function toMinutes(hhmm: string): number {
  const [h, m] = hhmm.split(':').map(Number);
  return h * 60 + m;
}

function isInNightWindow(nowSeconds: number, offsetMinutes: number, start: string, end: string): boolean {
  const utcMinutes = Math.floor((nowSeconds % 86400) / 60);
  const localMinutes = (utcMinutes + offsetMinutes + 1440) % 1440;
  const s = toMinutes(start);
  const e = toMinutes(end);
  if (s < e) return localMinutes >= s && localMinutes < e;
  // Overnight window (e.g., 23:00 -> 07:00)
  return localMinutes >= s || localMinutes < e;
}

export async function runCron(env: Env): Promise<void> {
  const api = new TelegramApi(env.BOT_TOKEN);
  const now = Math.floor(Date.now() / 1000);

  // 1. Expired mutes
  const expiredMutes = await listExpiredMutes(env.DB, now);
  for (const mute of expiredMutes) {
    await restoreChatMemberWithGroupDefaults(api, mute.chat_id, mute.user_id);
    await deleteMute(env.DB, mute.chat_id, mute.user_id);
  }

  // 2. Expired timed locks
  const expiredLocks = await listExpiredTimedLocks(env.DB, now);
  for (const lock of expiredLocks) {
    const allowed = await isAllowedGroup(env.DB, lock.chat_id);
    if (allowed) {
      const res = await setSingleLock(env, api, lock.chat_id, 0, lock.lock_key, false);
      await api.sendMessage(lock.chat_id, `🔓 The timed lock on "${res.label}" has expired and is now lifted.`);
    } else {
      await deleteTimedLock(env.DB, lock.chat_id, lock.lock_key);
    }
  }

  // 3. Daily nightmode auto lock/unlock
  const nightChats = await listNightModeSettings(env.DB);
  for (const s of nightChats) {
    if (!s.night_start || !s.night_end) continue;
    const shouldLock = isInNightWindow(now, s.tz_offset_minutes, s.night_start, s.night_end);
    if (shouldLock && !s.night_active) {
      await lockGroupAll(env, api, s.chat_id, 0, null);
      await updateSettings(env.DB, s.chat_id, { night_active: 1 });
      await api.sendMessage(
        s.chat_id,
        `🌙 <b>Night mode activated:</b> the group is locked until <b>${s.night_end}</b>.`,
      );
    } else if (!shouldLock && s.night_active) {
      await unlockGroupAll(env, api, s.chat_id, 0);
      await api.sendMessage(s.chat_id, '☀️ <b>Night mode ended:</b> the group is now unlocked.');
    }
  }

  // 4. Scheduled / recurring messages
  const due = await listDueScheduled(env.DB, now);
  for (const item of due) {
    const allowed = await isAllowedGroup(env.DB, item.chat_id);
    if (allowed) {
      await api.sendMessage(item.chat_id, item.text);
    }
    if (item.repeat_seconds > 0) {
      let next = item.send_at + item.repeat_seconds;
      while (next <= now) next += item.repeat_seconds;
      await rescheduleScheduled(env.DB, item.id, next);
    } else {
      await deleteScheduled(env.DB, item.id);
    }
  }

  // 5. Cleanup old logs, expired drafts, and trim recent_messages buffer
  await cleanupOldLogs(env.DB, now - 30 * 86400);
  await trimRecentMessages(env.DB);
}
