import { all, first, run, type Db } from './d1';
import { TtlCache } from '../services/cache';

const CACHE_TTL_MS = 30_000;
const ensuredGroups = new Map<number, string>();
const settingsCache = new TtlCache<number, GroupSettings>(CACHE_TTL_MS);
const allowedGroupCache = new TtlCache<number, boolean>(CACHE_TTL_MS);
const botAdminsCache = new TtlCache<number, Map<number, string>>(CACHE_TTL_MS);
const filtersCache = new TtlCache<number, Array<{ word: string }>>(CACHE_TTL_MS);
const repliesCache = new TtlCache<number, Array<{ keyword: string; response: string }>>(CACHE_TTL_MS);
const aiAllowedCache = new TtlCache<number, boolean>(CACHE_TTL_MS);
const seenUsers = new Map<number, string>();

export interface GroupInfo {
  chat_id: number;
  title: string | null;
  chat_type: string;
  username: string | null;
}

export interface GroupSettings {
  chat_id: number;
  welcome_enabled: number;
  welcome_text: string | null;
  goodbye_enabled: number;
  goodbye_text: string | null;
  rules_text: string | null;
  anti_link: number;
  anti_forward: number;
  anti_bot: number;
  anti_flood: number;
  anti_duplicate: number;
  flood_limit: number;
  flood_window: number;
  warn_limit: number;
  warn_action: string;
  warn_mute_seconds: number;
  anti_treason_enabled: number;
  anti_treason_promote: number;
  treason_limit: number;
  treason_window: number;
  treason_edit_limit: number;
  lock_all: number;
  lock_text: number;
  lock_photo: number;
  lock_video: number;
  lock_document: number;
  lock_sticker: number;
  lock_gif: number;
  lock_voice: number;
  lock_audio: number;
  lock_poll: number;
  lock_warn: number;
  saved_permissions: string | null;
  night_start: string | null;
  night_end: string | null;
  night_active: number;
  tz_offset_minutes: number;
  service_messages_delete: number;
  ai_stt_enabled: number;
  ai_summary_enabled: number;
  ai_stt_auto: number;
  ai_allowed_mode: string;
  ai_language: string;
}

const SETTINGS_COLUMNS = new Set<string>([
  'welcome_enabled',
  'welcome_text',
  'goodbye_enabled',
  'goodbye_text',
  'rules_text',
  'anti_link',
  'anti_forward',
  'anti_bot',
  'anti_flood',
  'anti_duplicate',
  'flood_limit',
  'flood_window',
  'warn_limit',
  'warn_action',
  'warn_mute_seconds',
  'anti_treason_enabled',
  'anti_treason_promote',
  'treason_limit',
  'treason_window',
  'treason_edit_limit',
  'lock_all',
  'lock_text',
  'lock_photo',
  'lock_video',
  'lock_document',
  'lock_sticker',
  'lock_gif',
  'lock_voice',
  'lock_audio',
  'lock_poll',
  'lock_warn',
  'saved_permissions',
  'night_start',
  'night_end',
  'night_active',
  'tz_offset_minutes',
  'service_messages_delete',
  'ai_stt_enabled',
  'ai_summary_enabled',
  'ai_stt_auto',
  'ai_allowed_mode',
  'ai_language',
]);

export async function ensureGroup(
  db: Db,
  chatId: number,
  title: string | null,
  chatType = 'supergroup',
  username: string | null = null,
): Promise<void> {
  const normalizedTitle = title ?? '';
  const sig = `${normalizedTitle}|${chatType}|${username ?? ''}`;
  if (ensuredGroups.get(chatId) === sig) return;
  await run(
    db,
    `INSERT INTO groups (chat_id, title, chat_type, username, created_at) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(chat_id) DO UPDATE SET title = excluded.title, chat_type = excluded.chat_type, username = COALESCE(excluded.username, groups.username)`,
    chatId,
    normalizedTitle,
    chatType,
    username,
    Math.floor(Date.now() / 1000),
  );
  await run(db, `INSERT OR IGNORE INTO settings (chat_id) VALUES (?)`, chatId);
  if (ensuredGroups.size >= 500 && !ensuredGroups.has(chatId)) {
    const oldest = ensuredGroups.keys().next().value;
    if (oldest !== undefined) ensuredGroups.delete(oldest);
  }
  ensuredGroups.set(chatId, sig);
}

export async function getGroupInfo(db: Db, chatId: number): Promise<GroupInfo | null> {
  return first<GroupInfo>(
    db,
    `SELECT chat_id, title, chat_type, username FROM groups WHERE chat_id = ?`,
    chatId,
  );
}

export async function listManagedChats(db: Db): Promise<GroupInfo[]> {
  return all<GroupInfo>(
    db,
    `SELECT a.chat_id, COALESCE(g.title, a.title) AS title, COALESCE(g.chat_type, 'supergroup') AS chat_type, g.username
     FROM allowed_groups a
     LEFT JOIN groups g ON g.chat_id = a.chat_id
     ORDER BY a.added_at ASC`,
  );
}

export async function getSettings(db: Db, chatId: number): Promise<GroupSettings> {
  const cached = settingsCache.get(chatId);
  if (cached.hit) return cached.value;
  let row = await first<GroupSettings>(db, `SELECT * FROM settings WHERE chat_id = ?`, chatId);
  if (!row) {
    await run(db, `INSERT OR IGNORE INTO settings (chat_id) VALUES (?)`, chatId);
    row = await first<GroupSettings>(db, `SELECT * FROM settings WHERE chat_id = ?`, chatId);
  }
  if (!row) throw new Error('settings row missing');
  settingsCache.set(chatId, row);
  return row;
}

export async function updateSettings(
  db: Db,
  chatId: number,
  patch: Record<string, string | number | null>,
): Promise<void> {
  const entries = Object.entries(patch).filter(([key]) => SETTINGS_COLUMNS.has(key));
  if (!entries.length) return;
  const sets = entries.map(([key]) => `${key} = ?`).join(', ');
  await run(db, `INSERT OR IGNORE INTO settings (chat_id) VALUES (?)`, chatId);
  await run(db, `UPDATE settings SET ${sets} WHERE chat_id = ?`, ...entries.map(([, v]) => v), chatId);
  settingsCache.delete(chatId);
}

export async function listNightModeSettings(db: Db): Promise<GroupSettings[]> {
  return all<GroupSettings>(
    db,
    `SELECT s.* FROM settings s
     INNER JOIN allowed_groups a ON a.chat_id = s.chat_id
     WHERE s.night_start IS NOT NULL AND s.night_end IS NOT NULL`,
  );
}

// --- allowed groups (owner allowlist) ---

export async function isAllowedGroup(db: Db, chatId: number): Promise<boolean> {
  const cached = allowedGroupCache.get(chatId);
  if (cached.hit) return cached.value;
  const row = await first<{ chat_id: number }>(db, `SELECT chat_id FROM allowed_groups WHERE chat_id = ?`, chatId);
  const allowed = row !== null;
  allowedGroupCache.set(chatId, allowed);
  return allowed;
}

export async function allowGroup(db: Db, chatId: number, title: string | null): Promise<void> {
  await run(
    db,
    `INSERT INTO allowed_groups (chat_id, title, added_at) VALUES (?, ?, ?)
     ON CONFLICT(chat_id) DO UPDATE SET title = excluded.title`,
    chatId,
    title ?? '',
    Math.floor(Date.now() / 1000),
  );
  allowedGroupCache.set(chatId, true);
}

export async function disallowGroup(db: Db, chatId: number): Promise<void> {
  await run(db, `DELETE FROM allowed_groups WHERE chat_id = ?`, chatId);
  allowedGroupCache.set(chatId, false);
}

export async function listAllowedGroups(
  db: Db,
): Promise<Array<{ chat_id: number; title: string | null }>> {
  return all(db, `SELECT chat_id, title FROM allowed_groups ORDER BY added_at ASC`);
}

// --- bot admins (delegated roles) ---

async function getBotAdminsMap(db: Db, chatId: number): Promise<Map<number, string>> {
  const cached = botAdminsCache.get(chatId);
  if (cached.hit) return cached.value;
  const rows = await all<{ user_id: number; role: string }>(
    db,
    `SELECT user_id, role FROM bot_admins WHERE chat_id = ? ORDER BY created_at ASC`,
    chatId,
  );
  const map = new Map<number, string>();
  for (const row of rows) map.set(row.user_id, row.role);
  botAdminsCache.set(chatId, map);
  return map;
}

export async function getBotAdmin(db: Db, chatId: number, userId: number): Promise<string | null> {
  const map = await getBotAdminsMap(db, chatId);
  return map.get(userId) ?? null;
}

export async function setBotAdmin(
  db: Db,
  chatId: number,
  userId: number,
  role: string,
  addedBy: number,
): Promise<void> {
  await run(
    db,
    `INSERT INTO bot_admins (chat_id, user_id, role, added_by, created_at) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(chat_id, user_id) DO UPDATE SET role = excluded.role`,
    chatId,
    userId,
    role,
    addedBy,
    Math.floor(Date.now() / 1000),
  );
  botAdminsCache.delete(chatId);
}

export async function removeBotAdmin(db: Db, chatId: number, userId: number): Promise<void> {
  await run(db, `DELETE FROM bot_admins WHERE chat_id = ? AND user_id = ?`, chatId, userId);
  botAdminsCache.delete(chatId);
}

export async function listBotAdmins(
  db: Db,
  chatId: number,
): Promise<Array<{ user_id: number; role: string }>> {
  const map = await getBotAdminsMap(db, chatId);
  return Array.from(map.entries()).map(([user_id, role]) => ({ user_id, role }));
}

// --- action log (used by anti-treason and audit) ---

export interface ActionLogRow {
  id: number;
  actor_id: number;
  action: string;
  target_id: number | null;
  reason: string | null;
  created_at: number;
}

export async function logAction(
  db: Db,
  chatId: number,
  actorId: number,
  action: string,
  targetId: number | null,
  reason: string | null,
  now = Math.floor(Date.now() / 1000),
): Promise<void> {
  await run(
    db,
    `INSERT INTO actions_log (chat_id, actor_id, action, target_id, reason, created_at) VALUES (?, ?, ?, ?, ?, ?)`,
    chatId,
    actorId,
    action,
    targetId,
    reason,
    now,
  );
}

export async function listRecentLogs(db: Db, chatId: number, limit = 15): Promise<ActionLogRow[]> {
  return all<ActionLogRow>(
    db,
    `SELECT id, actor_id, action, target_id, reason, created_at FROM actions_log
     WHERE chat_id = ? ORDER BY created_at DESC LIMIT ?`,
    chatId,
    limit,
  );
}

export async function countRecentBans(
  db: Db,
  chatId: number,
  actorId: number,
  since: number,
): Promise<number> {
  const row = await first<{ c: number }>(
    db,
    `SELECT COUNT(*) AS c FROM actions_log
     WHERE chat_id = ? AND actor_id = ? AND action = 'ban' AND created_at >= ?`,
    chatId,
    actorId,
    since,
  );
  return row?.c ?? 0;
}

export async function countRecentActionsByType(
  db: Db,
  chatId: number,
  action: string,
  since: number,
): Promise<number> {
  const row = await first<{ c: number }>(
    db,
    `SELECT COUNT(*) AS c FROM actions_log
     WHERE chat_id = ? AND action = ? AND created_at >= ?`,
    chatId,
    action,
    since,
  );
  return row?.c ?? 0;
}

export async function cleanupOldLogs(db: Db, before: number): Promise<void> {
  await run(db, `DELETE FROM actions_log WHERE created_at < ?`, before);
  await run(db, `DELETE FROM admin_drafts WHERE updated_at < ?`, before);
}

// --- mutes ---

export interface MuteRow {
  chat_id: number;
  user_id: number;
  until: number;
  reason: string | null;
}

export async function upsertMute(
  db: Db,
  chatId: number,
  userId: number,
  until: number,
  reason: string,
): Promise<void> {
  await run(
    db,
    `INSERT INTO mutes (chat_id, user_id, until, reason) VALUES (?, ?, ?, ?)
     ON CONFLICT(chat_id, user_id) DO UPDATE SET until = excluded.until, reason = excluded.reason`,
    chatId,
    userId,
    until,
    reason,
  );
}

export async function getMute(db: Db, chatId: number, userId: number): Promise<MuteRow | null> {
  return first<MuteRow>(
    db,
    `SELECT chat_id, user_id, until, reason FROM mutes WHERE chat_id = ? AND user_id = ?`,
    chatId,
    userId,
  );
}

export async function deleteMute(db: Db, chatId: number, userId: number): Promise<void> {
  await run(db, `DELETE FROM mutes WHERE chat_id = ? AND user_id = ?`, chatId, userId);
}

export async function listActiveMutes(db: Db, chatId: number, now: number): Promise<MuteRow[]> {
  return all<MuteRow>(
    db,
    `SELECT chat_id, user_id, until, reason FROM mutes WHERE chat_id = ? AND until > ? ORDER BY until ASC LIMIT 50`,
    chatId,
    now,
  );
}

export async function listExpiredMutes(
  db: Db,
  now: number,
): Promise<Array<{ chat_id: number; user_id: number }>> {
  return all(db, `SELECT chat_id, user_id FROM mutes WHERE until > 0 AND until <= ?`, now);
}

// --- timed locks ---

export interface TimedLockRow {
  chat_id: number;
  lock_key: string;
  unlock_at: number;
}

export async function upsertTimedLock(
  db: Db,
  chatId: number,
  lockKey: string,
  unlockAt: number,
  createdBy: number,
): Promise<void> {
  await run(
    db,
    `INSERT INTO timed_locks (chat_id, lock_key, unlock_at, created_by) VALUES (?, ?, ?, ?)
     ON CONFLICT(chat_id, lock_key) DO UPDATE SET unlock_at = excluded.unlock_at, created_by = excluded.created_by`,
    chatId,
    lockKey,
    unlockAt,
    createdBy,
  );
}

export async function deleteTimedLock(db: Db, chatId: number, lockKey: string): Promise<void> {
  await run(db, `DELETE FROM timed_locks WHERE chat_id = ? AND lock_key = ?`, chatId, lockKey);
}

export async function listChatTimedLocks(db: Db, chatId: number): Promise<TimedLockRow[]> {
  return all<TimedLockRow>(
    db,
    `SELECT chat_id, lock_key, unlock_at FROM timed_locks WHERE chat_id = ? ORDER BY unlock_at ASC`,
    chatId,
  );
}

export async function listExpiredTimedLocks(db: Db, now: number): Promise<TimedLockRow[]> {
  return all<TimedLockRow>(
    db,
    `SELECT chat_id, lock_key, unlock_at FROM timed_locks WHERE unlock_at <= ?`,
    now,
  );
}

// --- filters (banned words) ---

export async function addFilter(db: Db, chatId: number, word: string): Promise<void> {
  await run(
    db,
    `INSERT OR IGNORE INTO filters (chat_id, word, created_at) VALUES (?, ?, ?)`,
    chatId,
    word,
    Math.floor(Date.now() / 1000),
  );
  filtersCache.delete(chatId);
}

export async function removeFilter(db: Db, chatId: number, word: string): Promise<void> {
  await run(db, `DELETE FROM filters WHERE chat_id = ? AND word = ?`, chatId, word);
  filtersCache.delete(chatId);
}

export async function listFilters(db: Db, chatId: number): Promise<Array<{ word: string }>> {
  const cached = filtersCache.get(chatId);
  if (cached.hit) return cached.value;
  const rows = await all<{ word: string }>(db, `SELECT word FROM filters WHERE chat_id = ? ORDER BY word ASC`, chatId);
  filtersCache.set(chatId, rows);
  return rows;
}

// --- auto replies ---

export async function setReply(db: Db, chatId: number, keyword: string, response: string): Promise<void> {
  await run(
    db,
    `INSERT INTO auto_replies (chat_id, keyword, response) VALUES (?, ?, ?)
     ON CONFLICT(chat_id, keyword) DO UPDATE SET response = excluded.response`,
    chatId,
    keyword,
    response,
  );
  repliesCache.delete(chatId);
}

export async function removeReply(db: Db, chatId: number, keyword: string): Promise<void> {
  await run(db, `DELETE FROM auto_replies WHERE chat_id = ? AND keyword = ?`, chatId, keyword);
  repliesCache.delete(chatId);
}

export async function listReplies(
  db: Db,
  chatId: number,
): Promise<Array<{ keyword: string; response: string }>> {
  const cached = repliesCache.get(chatId);
  if (cached.hit) return cached.value;
  const rows = await all<{ keyword: string; response: string }>(
    db,
    `SELECT keyword, response FROM auto_replies WHERE chat_id = ? ORDER BY keyword ASC`,
    chatId,
  );
  repliesCache.set(chatId, rows);
  return rows;
}

export async function findAutoReply(db: Db, chatId: number, lowerText: string): Promise<string | null> {
  const rows = await listReplies(db, chatId);
  const found = rows.find((r) => lowerText.includes(r.keyword));
  return found?.response ?? null;
}

// --- stats ---

export async function bumpStat(db: Db, chatId: number, userId: number, now: number): Promise<void> {
  await run(
    db,
    `INSERT INTO stats (chat_id, user_id, messages, last_seen) VALUES (?, ?, 1, ?)
     ON CONFLICT(chat_id, user_id) DO UPDATE SET messages = messages + 1, last_seen = excluded.last_seen`,
    chatId,
    userId,
    now,
  );
}

export async function getUserStat(db: Db, chatId: number, userId: number): Promise<number> {
  const row = await first<{ messages: number }>(
    db,
    `SELECT messages FROM stats WHERE chat_id = ? AND user_id = ?`,
    chatId,
    userId,
  );
  return row?.messages ?? 0;
}

export async function getTopStats(
  db: Db,
  chatId: number,
  limit = 10,
): Promise<Array<{ user_id: number; messages: number }>> {
  return all(
    db,
    `SELECT user_id, messages FROM stats WHERE chat_id = ? AND user_id > 0 ORDER BY messages DESC LIMIT ?`,
    chatId,
    limit,
  );
}

export async function getTotalMessages(db: Db, chatId: number): Promise<number> {
  const row = await first<{ t: number }>(
    db,
    `SELECT COALESCE(SUM(messages), 0) AS t FROM stats WHERE chat_id = ?`,
    chatId,
  );
  return row?.t ?? 0;
}

// --- flood & duplicate ---

export async function trackFlood(
  db: Db,
  chatId: number,
  userId: number,
  nowSeconds: number,
  windowSeconds: number,
): Promise<number> {
  const windowStart = nowSeconds - windowSeconds;
  const row = await first<{ count: number }>(
    db,
    `INSERT INTO flood_tracker (chat_id, user_id, window_start, count) VALUES (?, ?, ?, 1)
     ON CONFLICT(chat_id, user_id) DO UPDATE SET
       count = CASE WHEN window_start <= ? THEN 1 ELSE count + 1 END,
       window_start = CASE WHEN window_start <= ? THEN ? ELSE window_start END
     RETURNING count`,
    chatId,
    userId,
    nowSeconds,
    windowStart,
    windowStart,
    nowSeconds,
  );
  return row?.count ?? 1;
}

export async function trackDuplicate(
  db: Db,
  chatId: number,
  userId: number,
  text: string,
  nowSeconds: number,
): Promise<number> {
  const normalized = text.slice(0, 200).toLowerCase();
  const row = await first<{ streak: number }>(
    db,
    `INSERT INTO duplicate_tracker (chat_id, user_id, last_text, streak, updated_at) VALUES (?, ?, ?, 1, ?)
     ON CONFLICT(chat_id, user_id) DO UPDATE SET
       streak = CASE WHEN last_text = excluded.last_text AND updated_at >= ? THEN streak + 1 ELSE 1 END,
       last_text = excluded.last_text,
       updated_at = excluded.updated_at
     RETURNING streak`,
    chatId,
    userId,
    normalized,
    nowSeconds,
    nowSeconds - 120,
  );
  return row?.streak ?? 1;
}

// --- scheduled messages ---

export async function addScheduled(
  db: Db,
  chatId: number,
  text: string,
  sendAt: number,
  repeatSeconds: number,
  createdBy: number,
): Promise<void> {
  await run(
    db,
    `INSERT INTO scheduled_messages (chat_id, text, send_at, repeat_seconds, created_by, created_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
    chatId,
    text,
    sendAt,
    repeatSeconds,
    createdBy,
    Math.floor(Date.now() / 1000),
  );
}

export interface ScheduledMessage {
  id: number;
  chat_id: number;
  text: string;
  send_at: number;
  repeat_seconds: number;
}

export async function listChatScheduled(db: Db, chatId: number): Promise<ScheduledMessage[]> {
  return all(
    db,
    `SELECT id, chat_id, text, send_at, repeat_seconds FROM scheduled_messages
     WHERE chat_id = ? ORDER BY send_at ASC LIMIT 30`,
    chatId,
  );
}

export async function listDueScheduled(db: Db, now: number): Promise<ScheduledMessage[]> {
  return all(
    db,
    `SELECT id, chat_id, text, send_at, repeat_seconds FROM scheduled_messages
     WHERE send_at <= ? ORDER BY send_at ASC LIMIT 20`,
    now,
  );
}

export async function rescheduleScheduled(db: Db, id: number, nextSendAt: number): Promise<void> {
  await run(db, `UPDATE scheduled_messages SET send_at = ? WHERE id = ?`, nextSendAt, id);
}

export async function deleteScheduled(db: Db, id: number): Promise<void> {
  await run(db, `DELETE FROM scheduled_messages WHERE id = ?`, id);
}

export async function deleteChatScheduled(db: Db, chatId: number, id: number): Promise<boolean> {
  const row = await first<{ id: number }>(
    db,
    `SELECT id FROM scheduled_messages WHERE id = ? AND chat_id = ?`,
    id,
    chatId,
  );
  if (!row) return false;
  await run(db, `DELETE FROM scheduled_messages WHERE id = ? AND chat_id = ?`, id, chatId);
  return true;
}

// --- interactive admin permission drafts ---

export interface AdminDraft {
  id: string;
  chat_id: number;
  target_id: number;
  target_name: string | null;
  owner_id: number;
  rights_json: string;
  updated_at: number;
}

export async function saveAdminDraft(
  db: Db,
  draft: Omit<AdminDraft, 'updated_at'>,
): Promise<void> {
  await run(
    db,
    `INSERT INTO admin_drafts (id, chat_id, target_id, target_name, owner_id, rights_json, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET rights_json = excluded.rights_json, target_name = excluded.target_name, updated_at = excluded.updated_at`,
    draft.id,
    draft.chat_id,
    draft.target_id,
    draft.target_name,
    draft.owner_id,
    draft.rights_json,
    Math.floor(Date.now() / 1000),
  );
}

export async function getAdminDraft(db: Db, id: string): Promise<AdminDraft | null> {
  return first<AdminDraft>(db, `SELECT * FROM admin_drafts WHERE id = ?`, id);
}

export async function deleteAdminDraft(db: Db, id: string): Promise<void> {
  await run(db, `DELETE FROM admin_drafts WHERE id = ?`, id);
}

// --- known users (enables @username lookup and clickable member pickers) ---

export interface KnownUser {
  user_id: number;
  username: string | null;
  first_name: string | null;
  last_seen: number;
}

export async function upsertKnownUser(
  db: Db,
  user: { id: number; username?: string | null; first_name?: string | null; is_bot?: boolean },
  force = false,
): Promise<void> {
  if (!user.id || user.is_bot) return;
  const username = user.username ? user.username.replace(/^@/, '').toLowerCase() : null;
  const firstName = user.first_name ?? null;
  const sig = `${username ?? ''}|${firstName ?? ''}`;
  if (!force && seenUsers.get(user.id) === sig) return;
  await run(
    db,
    `INSERT INTO known_users (user_id, username, first_name, last_seen) VALUES (?, ?, ?, ?)
     ON CONFLICT(user_id) DO UPDATE SET
       username = COALESCE(excluded.username, known_users.username),
       first_name = COALESCE(excluded.first_name, known_users.first_name),
       last_seen = excluded.last_seen`,
    user.id,
    username,
    firstName,
    Math.floor(Date.now() / 1000),
  );
  if (seenUsers.size >= 2000 && !seenUsers.has(user.id)) {
    const oldest = seenUsers.keys().next().value;
    if (oldest !== undefined) seenUsers.delete(oldest);
  }
  seenUsers.set(user.id, sig);
}

export async function getKnownUserByUsername(db: Db, username: string): Promise<KnownUser | null> {
  const clean = username.trim().replace(/^@/, '').toLowerCase();
  if (!clean) return null;
  return first<KnownUser>(
    db,
    `SELECT user_id, username, first_name, last_seen FROM known_users WHERE username = ? ORDER BY last_seen DESC LIMIT 1`,
    clean,
  );
}

export async function getKnownUserById(db: Db, userId: number): Promise<KnownUser | null> {
  return first<KnownUser>(
    db,
    `SELECT user_id, username, first_name, last_seen FROM known_users WHERE user_id = ?`,
    userId,
  );
}

export async function listRecentActiveUsers(
  db: Db,
  chatId: number,
  limit = 10,
): Promise<Array<{ user_id: number; username: string | null; first_name: string | null; messages: number }>> {
  return all(
    db,
    `SELECT s.user_id, k.username, k.first_name, s.messages
     FROM stats s
     LEFT JOIN known_users k ON k.user_id = s.user_id
     WHERE s.chat_id = ? AND s.user_id > 0
     ORDER BY s.last_seen DESC
     LIMIT ?`,
    chatId,
    limit,
  );
}

// --- AI allowed users ---

export interface AiAllowedUser {
  user_id: number;
  username: string | null;
  created_at: number;
}

export async function isAiAllowedUser(db: Db, userId: number): Promise<boolean> {
  const cached = aiAllowedCache.get(userId);
  if (cached.hit) return cached.value;
  const row = await first<{ user_id: number }>(db, `SELECT user_id FROM ai_allowed_users WHERE user_id = ?`, userId);
  const allowed = row !== null;
  aiAllowedCache.set(userId, allowed);
  return allowed;
}

export async function addAiAllowedUser(
  db: Db,
  userId: number,
  username: string | null,
  addedBy: number,
): Promise<void> {
  const clean = username ? username.replace(/^@/, '').toLowerCase() : null;
  await run(
    db,
    `INSERT INTO ai_allowed_users (user_id, username, added_by, created_at) VALUES (?, ?, ?, ?)
     ON CONFLICT(user_id) DO UPDATE SET username = COALESCE(excluded.username, ai_allowed_users.username)`,
    userId,
    clean,
    addedBy,
    Math.floor(Date.now() / 1000),
  );
  aiAllowedCache.set(userId, true);
}

export async function removeAiAllowedUser(db: Db, userId: number): Promise<void> {
  await run(db, `DELETE FROM ai_allowed_users WHERE user_id = ?`, userId);
  aiAllowedCache.set(userId, false);
}

export async function listAiAllowedUsers(db: Db): Promise<AiAllowedUser[]> {
  return all<AiAllowedUser>(
    db,
    `SELECT a.user_id, COALESCE(k.username, a.username) AS username, a.created_at
     FROM ai_allowed_users a
     LEFT JOIN known_users k ON k.user_id = a.user_id
     ORDER BY a.created_at DESC`,
  );
}

// --- recent messages buffer (for /summary) ---

export interface RecentMessageRow {
  sender_name: string | null;
  text: string;
  created_at: number;
}

export async function saveRecentMessage(
  db: Db,
  chatId: number,
  userId: number,
  senderName: string,
  text: string,
  now: number,
): Promise<void> {
  const clean = text.trim().slice(0, 500);
  if (!clean) return;
  await run(
    db,
    `INSERT INTO recent_messages (chat_id, user_id, sender_name, text, created_at) VALUES (?, ?, ?, ?, ?)`,
    chatId,
    userId,
    senderName.slice(0, 60),
    clean,
    now,
  );
}

export async function listRecentMessages(
  db: Db,
  chatId: number,
  limit = 50,
): Promise<RecentMessageRow[]> {
  const rows = await all<RecentMessageRow>(
    db,
    `SELECT sender_name, text, created_at FROM recent_messages
     WHERE chat_id = ? ORDER BY id DESC LIMIT ?`,
    chatId,
    limit,
  );
  return rows.reverse();
}

export async function trimRecentMessages(db: Db): Promise<void> {
  await run(
    db,
    `DELETE FROM recent_messages WHERE created_at < ?`,
    Math.floor(Date.now() / 1000) - 2 * 86400,
  );
  await run(
    db,
    `DELETE FROM recent_messages
     WHERE id NOT IN (
       SELECT id FROM (
         SELECT id, ROW_NUMBER() OVER (PARTITION BY chat_id ORDER BY id DESC) AS rn
         FROM recent_messages
       ) WHERE rn <= 200
     )`,
  );
}

// --- interactive owner prompts (PV wizards for adding admins / AI users) ---

export interface OwnerPrompt {
  owner_id: number;
  kind: string;
  chat_id: number | null;
  updated_at: number;
}

export async function setOwnerPrompt(
  db: Db,
  ownerId: number,
  kind: 'add_admin' | 'add_ai_user',
  chatId: number | null,
): Promise<void> {
  await run(
    db,
    `INSERT INTO owner_prompts (owner_id, kind, chat_id, updated_at) VALUES (?, ?, ?, ?)
     ON CONFLICT(owner_id) DO UPDATE SET kind = excluded.kind, chat_id = excluded.chat_id, updated_at = excluded.updated_at`,
    ownerId,
    kind,
    chatId,
    Math.floor(Date.now() / 1000),
  );
}

export async function getOwnerPrompt(db: Db, ownerId: number): Promise<OwnerPrompt | null> {
  return first<OwnerPrompt>(db, `SELECT * FROM owner_prompts WHERE owner_id = ?`, ownerId);
}

export async function clearOwnerPrompt(db: Db, ownerId: number): Promise<void> {
  await run(db, `DELETE FROM owner_prompts WHERE owner_id = ?`, ownerId);
}
