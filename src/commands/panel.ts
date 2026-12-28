import type { Env } from '../config';
import { isOwner } from '../config';
import {
  allowGroup,
  deleteAdminDraft,
  disallowGroup,
  ensureGroup,
  getAdminDraft,
  getGroupInfo,
  getKnownUserById,
  getSettings,
  isAllowedGroup,
  listAiAllowedUsers,
  listManagedChats,
  listRecentActiveUsers,
  logAction,
  removeAiAllowedUser,
  saveAdminDraft,
  setOwnerPrompt,
  updateSettings,
  upsertKnownUser,
  type GroupSettings,
} from '../db/queries';
import { unmuteUser } from '../services/actions';
import { LOCK_FIELDS, setSingleLock } from '../services/locks';
import { getRole, hasRole, invalidateAdminCache } from '../services/permissions';
import { clearWarns, listWarns, removeLastWarn } from '../services/warns';
import type { AdminRights, TelegramApi } from '../telegram/api';
import type { CallbackQuery, InlineKeyboardButton, InlineKeyboardMarkup } from '../telegram/types';
import { escapeHtml, failAction, mention } from '../utils/texts';
import { formatDuration } from '../utils/time';

const onOff = (v: number) => (v ? '✅' : '❌');

interface PermDef {
  short: string;
  key: keyof AdminRights;
  label: string;
  channel?: boolean;
  group?: boolean;
}

const ADMIN_PERMS: PermDef[] = [
  { short: 'mc', key: 'can_manage_chat', label: 'Manage Chat', group: true, channel: true },
  { short: 'dm', key: 'can_delete_messages', label: 'Delete Messages', group: true, channel: true },
  { short: 'rm', key: 'can_restrict_members', label: 'Ban/Mute', group: true },
  { short: 'pm', key: 'can_pin_messages', label: 'Pin Messages', group: true },
  { short: 'iu', key: 'can_invite_users', label: 'Invite Users', group: true, channel: true },
  { short: 'ci', key: 'can_change_info', label: 'Change Info', group: true, channel: true },
  { short: 'vc', key: 'can_manage_video_chats', label: 'Video Chats', group: true, channel: true },
  { short: 'ap', key: 'can_promote_members', label: 'Add Admins', group: true, channel: true },
  { short: 'an', key: 'is_anonymous', label: 'Anonymous', group: true },
  { short: 'po', key: 'can_post_messages', label: 'Post Messages', channel: true },
  { short: 'ed', key: 'can_edit_messages', label: 'Edit Messages', channel: true },
  { short: 'ps', key: 'can_post_stories', label: 'Post Stories', channel: true },
  { short: 'es', key: 'can_edit_stories', label: 'Edit Stories', channel: true },
  { short: 'ds', key: 'can_delete_stories', label: 'Delete Stories', channel: true },
];

export function buildPanelMain(
  chatId: number,
  s: GroupSettings,
  title?: string | null,
  isChannel = false,
  isPrivate = false,
): { text: string; reply_markup: InlineKeyboardMarkup } {
  const header = title ? `<b>⚙️ Management Panel — ${escapeHtml(title)}</b>` : '<b>⚙️ Settings Panel</b>';
  const lines = [
    header,
    `ID: <code>${chatId}</code>`,
    '',
    isChannel
      ? `Anti-treason ban: ${onOff(s.anti_treason_enabled)} (limit ${s.treason_limit} in ${formatDuration(s.treason_window)})`
      : `Full lock: ${onOff(s.lock_all)} | Anti-link: ${onOff(s.anti_link)} | Anti-forward: ${onOff(s.anti_forward)}`,
    isChannel
      ? `Anti-treason admin change: ${onOff(s.anti_treason_promote)} | Edit alert: ${s.treason_edit_limit || 'Off'}`
      : `Anti-bot: ${onOff(s.anti_bot)} | Anti-flood: ${onOff(s.anti_flood)} (${s.flood_limit}/${s.flood_window}s)`,
    isChannel
      ? 'ℹ️ Note: Telegram Bot API does not send channel post deletion events to bots; member bans/kicks, admin changes, and rapid edits are monitored.'
      : `Warns: limit ${s.warn_limit} → <b>${s.warn_action}</b> (${Math.round(s.warn_mute_seconds / 60)}m) | Anti-treason: ${onOff(s.anti_treason_enabled)}`,
  ];

  const rows: InlineKeyboardButton[][] = [];
  if (!isChannel) {
    rows.push([
      { text: '🛡 Protections', callback_data: `p:prot:${chatId}` },
      { text: '🔒 Locks', callback_data: `p:lock:${chatId}` },
    ]);
    rows.push([
      { text: '⏳ Timed Lock', callback_data: `p:tlock:${chatId}` },
      { text: '⚠️ Warns & Flood', callback_data: `p:warn:${chatId}` },
    ]);
  }
  rows.push([
    { text: '🚨 Anti-Treason', callback_data: `p:tr:${chatId}` },
    { text: '👑 Admins', callback_data: `m:admins:${chatId}` },
  ]);
  if (!isChannel) {
    rows.push([{ text: '🤖 AI Settings', callback_data: `p:ai:${chatId}` }]);
  }
  if (isPrivate) {
    rows.push([{ text: `🚪 Leave ${isChannel ? 'Channel' : 'Group'}`, callback_data: `m:leave:${chatId}` }]);
    rows.push([
      { text: '🔙 Chat List', callback_data: 'm:list' },
      { text: '✖️ Close', callback_data: 'close' },
    ]);
  } else {
    rows.push([{ text: '✖️ Close', callback_data: 'close' }]);
  }
  return { text: lines.join('\n'), reply_markup: { inline_keyboard: rows } };
}

function aiModeLabel(mode: string): string {
  if (mode === 'admins') return 'Admins + Allowlist';
  if (mode === 'off') return 'Off';
  return 'Allowlist Only';
}

function aiLangLabel(lang: string): string {
  if (lang === 'en') return 'English (en)';
  if (lang === 'auto') return 'Auto (auto)';
  return 'Persian (fa)';
}

function buildAiMenu(chatId: number, s: GroupSettings) {
  return {
    text:
      `<b>🤖 AI Settings (Gemini Flash-Lite)</b>\n` +
      `• Voice to text (/stt): <b>${s.ai_stt_enabled ? 'On' : 'Off'}</b>\n` +
      `• Summarization (/summary): <b>${s.ai_summary_enabled ? 'On' : 'Off'}</b>\n` +
      `• Auto-transcribe allowed users' voice: <b>${s.ai_stt_auto ? 'On' : 'Off'}</b>\n` +
      `• Who can use AI: <b>${aiModeLabel(s.ai_allowed_mode)}</b>\n` +
      `• Output language (STT & Summary): <b>${aiLangLabel(s.ai_language || 'fa')}</b>\n` +
      `<i>The bot owner always has access.</i>`,
    reply_markup: {
      inline_keyboard: [
        [
          { text: `${onOff(s.ai_stt_enabled)} Voice to Text`, callback_data: `ai:stt:${chatId}` },
          { text: `${onOff(s.ai_summary_enabled)} Summary`, callback_data: `ai:sum:${chatId}` },
        ],
        [
          { text: `${onOff(s.ai_stt_auto)} Auto-STT`, callback_data: `ai:auto:${chatId}` },
          { text: `Access: ${aiModeLabel(s.ai_allowed_mode)} ↻`, callback_data: `ai:mode:${chatId}` },
        ],
        [{ text: `🌐 Language: ${aiLangLabel(s.ai_language || 'fa')} ↻`, callback_data: `ai:lang:${chatId}` }],
        [{ text: '👥 Manage AI Allowed Users', callback_data: 'aiu:list' }],
        [
          { text: '🔙 Back', callback_data: `p:main:${chatId}` },
          { text: '✖️ Close', callback_data: 'close' },
        ],
      ],
    },
  };
}

async function buildAiUsersView(env: Env) {
  const rows = await listAiAllowedUsers(env.DB);
  const buttons: InlineKeyboardButton[][] = rows.map((r) => [
    {
      text: `❌ ${r.username ? `@${r.username}` : 'User'}`,
      callback_data: `aiu:rm:${r.user_id}`,
    },
  ]);
  buttons.push([{ text: '➕ Add AI Allowed User', callback_data: 'aiu:add' }]);
  buttons.push([
    { text: '🔙 Chat List', callback_data: 'm:list' },
    { text: '✖️ Close', callback_data: 'close' },
  ]);
  const text = rows.length
    ? `<b>🤖 AI Allowed Users (${rows.length})</b>\nThe bot owner always has access. Tap a user to remove them:`
    : '<b>🤖 AI allowlist is empty</b>\nCurrently only the bot owner can use /stt and /summary.';
  return { text, reply_markup: { inline_keyboard: buttons } };
}

function buildProtectionsMenu(chatId: number, s: GroupSettings) {
  const mk = (label: string, key: string, val: number): InlineKeyboardButton => ({
    text: `${onOff(val)} ${label}`,
    callback_data: `pt:${key}:${chatId}`,
  });
  return {
    text: `<b>🛡 Group Protection Settings</b>\nTap any item to toggle on/off:`,
    reply_markup: {
      inline_keyboard: [
        [mk('Welcome', 'welcome_enabled', s.welcome_enabled), mk('Goodbye', 'goodbye_enabled', s.goodbye_enabled)],
        [mk('Anti-Link', 'anti_link', s.anti_link), mk('Anti-Forward', 'anti_forward', s.anti_forward)],
        [mk('Anti-Bot', 'anti_bot', s.anti_bot), mk('Anti-Flood', 'anti_flood', s.anti_flood)],
        [mk('Anti-Duplicate', 'anti_duplicate', s.anti_duplicate), mk('Warn on Lock', 'lock_warn', s.lock_warn)],
        [mk('Delete Service Msgs', 'service_messages_delete', s.service_messages_delete)],
        [
          { text: '🔙 Back', callback_data: `p:main:${chatId}` },
          { text: '✖️ Close', callback_data: 'close' },
        ],
      ],
    },
  };
}

function buildLocksMenu(chatId: number, s: GroupSettings) {
  const mk = (label: string, lockKey: string, val: number): InlineKeyboardButton => ({
    text: `${val ? '🔒' : '🔓'} ${label}`,
    callback_data: `pl:${lockKey}:${chatId}`,
  });
  return {
    text:
      `<b>🔒 Group Locks</b>\n` +
      `"All (Full)" deletes messages and disables sending permissions for all members in Telegram.\n` +
      `For a timed lock: tap "Timed Lock" or use <code>/lock all 30m</code>`,
    reply_markup: {
      inline_keyboard: [
        [mk('All (Full)', 'all', s.lock_all), mk('Plain Text', 'text', s.lock_text)],
        [mk('Photo', 'photo', s.lock_photo), mk('Video', 'video', s.lock_video)],
        [mk('Document', 'document', s.lock_document), mk('Sticker', 'sticker', s.lock_sticker)],
        [mk('GIF', 'gif', s.lock_gif), mk('Voice', 'voice', s.lock_voice)],
        [mk('Audio/Music', 'audio', s.lock_audio), mk('Poll', 'poll', s.lock_poll)],
        [mk('Link', 'link', s.anti_link), mk('Forward', 'forward', s.anti_forward)],
        [
          { text: '⏳ Timed Lock', callback_data: `p:tlock:${chatId}` },
          { text: '🔙 Back', callback_data: `p:main:${chatId}` },
          { text: '✖️ Close', callback_data: 'close' },
        ],
      ],
    },
  };
}

function buildTimedLockMenu(chatId: number, s: GroupSettings) {
  return {
    text:
      `<b>⏳ Timed Full Group Lock</b>\n` +
      `Current status: ${s.lock_all ? '🔒 Fully locked' : '🔓 Unlocked'}\n` +
      `Select a duration to lock the group immediately and unlock it automatically when time expires:`,
    reply_markup: {
      inline_keyboard: [
        [
          { text: '🔒 15 min', callback_data: `tl:900:${chatId}` },
          { text: '🔒 30 min', callback_data: `tl:1800:${chatId}` },
        ],
        [
          { text: '🔒 1 hour', callback_data: `tl:3600:${chatId}` },
          { text: '🔒 2 hours', callback_data: `tl:7200:${chatId}` },
        ],
        [
          { text: '🔒 6 hours', callback_data: `tl:21600:${chatId}` },
          { text: '🔒 12 hours', callback_data: `tl:43200:${chatId}` },
        ],
        [
          { text: '🔒 24 hours', callback_data: `tl:86400:${chatId}` },
          { text: '🔓 Unlock Now', callback_data: `tl:0:${chatId}` },
        ],
        [
          { text: '🔙 Back', callback_data: `p:main:${chatId}` },
          { text: '✖️ Close', callback_data: 'close' },
        ],
      ],
    },
  };
}

function buildWarnsMenu(chatId: number, s: GroupSettings) {
  return {
    text:
      `<b>⚠️ Warn & Anti-Flood Settings</b>\n` +
      `• Warn limit: <b>${s.warn_limit}</b>\n` +
      `• Action at limit: <b>${s.warn_action}</b>\n` +
      `• Warn mute duration: <b>${formatDuration(s.warn_mute_seconds)}</b>\n` +
      `• Flood limit: <b>${s.flood_limit}</b> messages in <b>${s.flood_window}</b> seconds`,
    reply_markup: {
      inline_keyboard: [
        [
          { text: '➖ Warn Limit', callback_data: `pw:wl-:${chatId}` },
          { text: `${s.warn_limit}`, callback_data: `pw:noop:${chatId}` },
          { text: '➕ Warn Limit', callback_data: `pw:wl+:${chatId}` },
        ],
        [
          { text: `Action: ${s.warn_action} ↻`, callback_data: `pw:wa:${chatId}` },
          { text: `Mute: ${Math.round(s.warn_mute_seconds / 60)}m ↻`, callback_data: `pw:wm:${chatId}` },
        ],
        [
          { text: '➖ Flood', callback_data: `pw:fl-:${chatId}` },
          { text: `${s.flood_limit}/${s.flood_window}s`, callback_data: `pw:fw:${chatId}` },
          { text: '➕ Flood', callback_data: `pw:fl+:${chatId}` },
        ],
        [
          { text: '🔙 Back', callback_data: `p:main:${chatId}` },
          { text: '✖️ Close', callback_data: 'close' },
        ],
      ],
    },
  };
}

function buildTreasonMenu(chatId: number, s: GroupSettings, isChannel: boolean) {
  return {
    text:
      `<b>🚨 Anti-Treason Settings (${isChannel ? 'Channel' : 'Group'})</b>\n` +
      `• Ban/kick anti-treason: <b>${s.anti_treason_enabled ? 'On' : 'Off'}</b> (limit ${s.treason_limit} in ${formatDuration(s.treason_window)})\n` +
      `• Promote/demote anti-treason: <b>${s.anti_treason_promote ? 'On' : 'Off'}</b>\n` +
      (isChannel
        ? `• Rapid post edit alert: <b>${s.treason_edit_limit || 'Off'}</b> edits per window\n\n` +
          `<i>Note: Bot API does not provide channel post deletion events by admins; member bans/kicks and admin changes are countered automatically.</i>`
        : `<i>Anti-treason also monitors real-time Telegram events (chat_member), even if an admin bans manually via the Telegram UI.</i>`),
    reply_markup: {
      inline_keyboard: [
        [
          { text: `${onOff(s.anti_treason_enabled)} Ban Guard`, callback_data: `tr:en:${chatId}` },
          { text: `${onOff(s.anti_treason_promote)} Admin Guard`, callback_data: `tr:pr:${chatId}` },
        ],
        [
          { text: '➖ Ban Limit', callback_data: `tr:l-:${chatId}` },
          { text: `${s.treason_limit} bans`, callback_data: `tr:noop:${chatId}` },
          { text: '➕ Ban Limit', callback_data: `tr:l+:${chatId}` },
        ],
        [
          { text: `Window: ${formatDuration(s.treason_window)} ↻`, callback_data: `tr:w:${chatId}` },
          ...(isChannel
            ? [{ text: `Edits: ${s.treason_edit_limit || 'off'} ↻`, callback_data: `tr:ed:${chatId}` }]
            : []),
        ],
        [
          { text: '🔙 Back', callback_data: `p:main:${chatId}` },
          { text: '✖️ Close', callback_data: 'close' },
        ],
      ],
    },
  };
}

function buildAdminPickerMarkup(draftId: string, rights: AdminRights, isChannel: boolean): InlineKeyboardMarkup {
  const defs = ADMIN_PERMS.filter((p) => (isChannel ? p.channel : p.group));
  const rows: InlineKeyboardButton[][] = [];
  for (let i = 0; i < defs.length; i += 2) {
    const row: InlineKeyboardButton[] = [];
    for (const d of defs.slice(i, i + 2)) {
      const enabled = Boolean(rights[d.key]);
      row.push({ text: `${enabled ? '✅' : '❌'} ${d.label}`, callback_data: `adm:t:${draftId}:${d.short}` });
    }
    rows.push(row);
  }
  rows.push([
    { text: '💾 Apply Rights', callback_data: `adm:save:${draftId}` },
    { text: '⬇️ Demote Admin', callback_data: `adm:dm:${draftId}` },
  ]);
  rows.push([{ text: '✖️ Cancel', callback_data: `adm:x:${draftId}` }]);
  return { inline_keyboard: rows };
}

function makeDraftId(): string {
  return crypto.randomUUID().replaceAll('-', '').slice(0, 12);
}

export async function openAdminPickerForChat(
  env: Env,
  api: TelegramApi,
  replyChatId: number,
  targetChatId: number,
  actorId: number,
  targetId: number,
  targetName: string,
  botId: number | null,
  replyToMessageId?: number,
): Promise<void> {
  const chat = await api.getChat(targetChatId);
  const isChannel = chat?.type === 'channel';
  const existing = await api.getChatMember(targetChatId, targetId);
  const botMember = botId ? await api.getChatMember(targetChatId, botId) : null;

  const rights: AdminRights = {};
  for (const def of ADMIN_PERMS) {
    if (isChannel ? !def.channel : !def.group) continue;
    const fromExisting = existing && existing.status === 'administrator' ? Boolean(existing[def.key]) : undefined;
    if (fromExisting !== undefined) {
      rights[def.key] = fromExisting;
    } else if (def.key === 'can_manage_chat' || def.key === 'can_delete_messages') {
      rights[def.key] = botMember ? Boolean(botMember[def.key]) : true;
    } else if (isChannel && def.key === 'can_post_messages') {
      rights[def.key] = botMember ? Boolean(botMember.can_post_messages) : true;
    } else {
      rights[def.key] = false;
    }
  }

  const draftId = makeDraftId();
  await saveAdminDraft(env.DB, {
    id: draftId,
    chat_id: targetChatId,
    target_id: targetId,
    target_name: targetName,
    owner_id: actorId,
    rights_json: JSON.stringify(rights),
  });

  const text =
    `<b>👑 Configure Admin Rights</b>\n` +
    `Chat: ${chat?.title ? `<b>${escapeHtml(chat.title)}</b> ` : ''}(<code>${targetChatId}</code>)\n` +
    `User: ${mention(targetId, targetName)}\n\n` +
    `Select the desired permissions and tap "Apply Rights":`;

  await api.sendMessage(replyChatId, text, {
    reply_to_message_id: replyToMessageId,
    reply_markup: buildAdminPickerMarkup(draftId, rights, isChannel),
  });
}

export async function openManageList(env: Env, api: TelegramApi, chatId: number, replyTo?: number): Promise<void> {
  const chats = await listManagedChats(env.DB);
  if (!chats.length) {
    await api.sendMessage(
      chatId,
      'No groups or channels registered yet.\nAdd the bot to a group/channel and make it an admin, or run: <code>/allowgroup &lt;id or @username&gt;</code>',
      { reply_to_message_id: replyTo },
    );
    return;
  }
  const rows: InlineKeyboardButton[][] = chats.map((c) => {
    const icon = c.chat_type === 'channel' ? '📢' : '👥';
    const label = `${icon} ${c.title || c.chat_id}`.slice(0, 40);
    return [{ text: label, callback_data: `p:main:${c.chat_id}` }];
  });
  rows.push([
    { text: '🤖 AI Allowed Users', callback_data: 'aiu:list' },
    { text: '✖️ Close', callback_data: 'close' },
  ]);
  await api.sendMessage(
    chatId,
    `<b>🗂 Manage Groups & Channels (${chats.length})</b>\nSelect one for settings, anti-treason, and admin management:`,
    { reply_to_message_id: replyTo, reply_markup: { inline_keyboard: rows } },
  );
}

const MUTE_STEPS = [900, 3600, 21600, 86400, 604800];
const FLOOD_WINDOWS = [5, 10, 30, 60];
const TREASON_WINDOWS = [60, 300, 600, 1800];
const EDIT_LIMITS = [0, 5, 10, 20];
const WARN_ACTIONS = ['mute', 'kick', 'ban'];

export async function handleCallbackQuery(
  env: Env,
  api: TelegramApi,
  cb: CallbackQuery,
  botId: number | null,
): Promise<void> {
  const data = cb.data ?? '';
  const msg = cb.message;
  if (!msg || !data) {
    await api.answerCallbackQuery(cb.id);
    return;
  }
  if (msg.chat.type === 'private' && !isOwner(env, cb.from)) {
    await api.answerCallbackQuery(cb.id);
    return;
  }
  // Bind every group menu strictly to the user who originally opened it (via reply_to_message).
  if (msg.chat.type !== 'private') {
    const openerId = msg.reply_to_message?.from?.id;
    if (openerId !== undefined && cb.from.id !== openerId) {
      await api.answerCallbackQuery(cb.id, '⛔️ Only the user who opened this menu can use its buttons.', true);
      return;
    }
  }
  const parts = data.split(':');
  const prefix = parts[0];

  // --- No-op info button ---
  if (prefix === 'noop') {
    await api.answerCallbackQuery(cb.id, parts[1] === 'owner' ? '👑 Group owner rights cannot be modified.' : undefined);
    return;
  }

  // --- Close panel button ---
  if (prefix === 'close') {
    if (msg.chat.type !== 'private') {
      const role = await getRole(env, api, msg.chat.id, cb.from.id, cb.from.username);
      if (!hasRole(role, 'admin')) {
        await api.answerCallbackQuery(cb.id, '⛔️ Only group admins or the owner can close this panel.', true);
        return;
      }
    }
    const deleted = await api.deleteMessage(msg.chat.id, msg.message_id);
    if (deleted === null) {
      await api.editMessageText(msg.chat.id, msg.message_id, '✖️ Panel closed.');
    }
    await api.answerCallbackQuery(cb.id, 'Closed.');
    return;
  }

  // --- Owner quick allow button (PV only) ---
  if (prefix === 'm' && parts[1] === 'allow') {
    if (msg.chat.type !== 'private' || !isOwner(env, cb.from)) {
      await api.answerCallbackQuery(cb.id, 'Only the bot owner in private chat is allowed.', true);
      return;
    }
    const targetChatId = Number(parts[2]);
    if (!Number.isSafeInteger(targetChatId) || targetChatId === 0) {
      await api.answerCallbackQuery(cb.id);
      return;
    }
    const info = await api.getChat(targetChatId);
    await allowGroup(env.DB, targetChatId, info?.title ?? null);
    await ensureGroup(env.DB, targetChatId, info?.title ?? null, info?.type ?? 'supergroup', info?.username ?? null);
    const settings = await getSettings(env.DB, targetChatId);
    const panel = buildPanelMain(targetChatId, settings, info?.title, info?.type === 'channel', true);
    await api.editMessageText(msg.chat.id, msg.message_id, panel.text, panel.reply_markup);
    await api.answerCallbackQuery(cb.id, 'Authorized!');
    return;
  }

  // --- AI allowlist callbacks (owner + PV only) ---
  if (prefix === 'aiu') {
    if (!isOwner(env, cb.from)) {
      await api.answerCallbackQuery(cb.id, 'Only the bot owner is allowed.', true);
      return;
    }
    if (msg.chat.type !== 'private') {
      await api.answerCallbackQuery(cb.id, 'The AI allowlist can only be managed in private chat (/manage or /aiusers).', true);
      return;
    }
    const action = parts[1];
    if (action === 'rm') {
      const uid = Number(parts[2]);
      if (Number.isSafeInteger(uid) && uid > 0) {
        await removeAiAllowedUser(env.DB, uid);
      }
      const view = await buildAiUsersView(env);
      await api.editMessageText(msg.chat.id, msg.message_id, view.text, view.reply_markup);
      await api.answerCallbackQuery(cb.id, 'Removed.');
      return;
    }
    if (action === 'add') {
      await setOwnerPrompt(env.DB, cb.from.id, 'add_ai_user', null);
      await api.sendMessage(
        msg.chat.id,
        '➕ To add a user to the AI allowlist:\n' +
          '• <b>Forward</b> a message from them, or\n' +
          '• Send their <b>@username</b> (if seen by the bot before) or <b>numeric ID</b>.\n' +
          'Cancel: <code>/cancel</code>',
      );
      await api.answerCallbackQuery(cb.id);
      return;
    }
    const view = await buildAiUsersView(env);
    await api.editMessageText(msg.chat.id, msg.message_id, view.text, view.reply_markup);
    await api.answerCallbackQuery(cb.id);
    return;
  }

  // --- Owner manage chat list (PV only — never leak private groups/channels inside a group!) ---
  if (prefix === 'm' && parts[1] === 'list') {
    if (!isOwner(env, cb.from) || msg.chat.type !== 'private') {
      await api.answerCallbackQuery(cb.id, 'Managing the chat list is only allowed in the owner\'s private chat.', true);
      return;
    }
    const chats = await listManagedChats(env.DB);
    const rows: InlineKeyboardButton[][] = chats.map((c) => {
      const icon = c.chat_type === 'channel' ? '📢' : '👥';
      return [{ text: `${icon} ${c.title || c.chat_id}`.slice(0, 40), callback_data: `p:main:${c.chat_id}` }];
    });
    rows.push([
      { text: '🤖 AI Allowed Users', callback_data: 'aiu:list' },
      { text: '✖️ Close', callback_data: 'close' },
    ]);
    await api.editMessageText(
      msg.chat.id,
      msg.message_id,
      `<b>🗂 Manage Groups & Channels (${chats.length})</b>\nSelect one:`,
      { inline_keyboard: rows },
    );
    await api.answerCallbackQuery(cb.id);
    return;
  }

  // --- Interactive Admin Permission Picker ---
  if (prefix === 'adm') {
    const action = parts[1];
    const draftId = parts[2];
    const draft = await getAdminDraft(env.DB, draftId);
    if (!draft) {
      await api.answerCallbackQuery(cb.id, 'This form has expired; please run the command again.', true);
      return;
    }
    // Cross-chat isolation: inside a group, only drafts belonging to THAT exact group may be acted on.
    if (msg.chat.type !== 'private' && draft.chat_id !== msg.chat.id) {
      await api.answerCallbackQuery(cb.id, 'You cannot manage another group/channel from this group.', true);
      return;
    }
    if (!(await isAllowedGroup(env.DB, draft.chat_id))) {
      await deleteAdminDraft(env.DB, draftId);
      await api.answerCallbackQuery(cb.id, 'This group/channel is no longer authorized.', true);
      return;
    }
    // Strictly owner-only AND bound to the user who opened the draft.
    if (!isOwner(env, cb.from) || cb.from.id !== draft.owner_id) {
      await api.answerCallbackQuery(cb.id, '⛔️ Only the bot owner who opened this menu is allowed.', true);
      return;
    }
    const callerIsOwner = true;
    if (draft.target_id === botId) {
      await api.answerCallbackQuery(cb.id, 'You cannot modify the bot\'s own rights.', true);
      return;
    }
    if (!callerIsOwner && isOwner(env, { id: draft.target_id })) {
      await api.answerCallbackQuery(cb.id, 'You cannot modify the bot owner\'s rights.', true);
      return;
    }
    const info = await getGroupInfo(env.DB, draft.chat_id);
    const isChannel = info?.chat_type === 'channel';
    const rights = JSON.parse(draft.rights_json) as AdminRights;

    if (action === 't') {
      const short = parts[3];
      const def = ADMIN_PERMS.find((d) => d.short === short);
      if (def) {
        rights[def.key] = !rights[def.key];
        await saveAdminDraft(env.DB, { ...draft, rights_json: JSON.stringify(rights) });
        const text =
          `<b>👑 Configure Admin Rights</b>\n` +
          `Chat: ${info?.title ? `<b>${escapeHtml(info.title)}</b> ` : ''}(<code>${draft.chat_id}</code>)\n` +
          `User: ${mention(draft.target_id, draft.target_name ?? 'User')}\n\n` +
          `Select the desired permissions and tap "Apply Rights":`;
        await api.editMessageText(msg.chat.id, msg.message_id, text, buildAdminPickerMarkup(draftId, rights, isChannel));
      }
      await api.answerCallbackQuery(cb.id);
      return;
    }

    if (action === 'save') {
      if (!callerIsOwner) {
        const targetMember = await api.getChatMember(draft.chat_id, draft.target_id);
        if (targetMember && (targetMember.status === 'creator' || targetMember.status === 'administrator')) {
          await api.answerCallbackQuery(cb.id, 'Only the bot owner can change other admins\' rights.', true);
          return;
        }
      }
      const botMember = botId ? await api.getChatMember(draft.chat_id, botId) : null;
      const safeRights: AdminRights = {};
      for (const def of ADMIN_PERMS) {
        if (isChannel ? !def.channel : !def.group) continue;
        if (!rights[def.key]) {
          safeRights[def.key] = false;
          continue;
        }
        if (def.key === 'is_anonymous') {
          safeRights.is_anonymous = true;
        } else if (botMember && botMember.status === 'administrator') {
          safeRights[def.key] = Boolean(botMember[def.key]);
        } else {
          safeRights[def.key] = true;
        }
      }
      const res = await api.promoteChatMember(draft.chat_id, draft.target_id, safeRights);
      if (res === null) {
        await api.answerCallbackQuery(cb.id, 'Failed to apply! Check the bot\'s "Add Admins" permission.', true);
        return;
      }
      invalidateAdminCache(draft.chat_id);
      await logAction(env.DB, draft.chat_id, cb.from.id, 'promote', draft.target_id, 'interactive');
      await deleteAdminDraft(env.DB, draftId);
      const granted = ADMIN_PERMS.filter((d) => safeRights[d.key]).map((d) => `• ${d.label}`);
      await api.editMessageText(
        msg.chat.id,
        msg.message_id,
        `✅ Admin rights applied for ${mention(draft.target_id, draft.target_name ?? 'User')}:\n` +
          (granted.length ? granted.join('\n') : '• No rights (demoted)'),
      );
      await api.answerCallbackQuery(cb.id, 'Saved!');
      return;
    }

    if (action === 'dm') {
      if (!callerIsOwner) {
        const targetMember = await api.getChatMember(draft.chat_id, draft.target_id);
        if (targetMember && (targetMember.status === 'creator' || targetMember.status === 'administrator')) {
          await api.answerCallbackQuery(cb.id, 'Only the bot owner can demote other admins.', true);
          return;
        }
      }
      const res = await api.demoteChatMember(draft.chat_id, draft.target_id);
      if (res === null) {
        await api.answerCallbackQuery(cb.id, failAction('demote admin'), true);
        return;
      }
      invalidateAdminCache(draft.chat_id);
      await logAction(env.DB, draft.chat_id, cb.from.id, 'demote', draft.target_id, 'interactive');
      await deleteAdminDraft(env.DB, draftId);
      await api.editMessageText(
        msg.chat.id,
        msg.message_id,
        `⬇️ Admin rights revoked from ${mention(draft.target_id, draft.target_name ?? 'User')}.`,
      );
      await api.answerCallbackQuery(cb.id, 'Demoted.');
      return;
    }

    if (action === 'x') {
      await deleteAdminDraft(env.DB, draftId);
      await api.editMessageText(msg.chat.id, msg.message_id, 'Cancelled.');
      await api.answerCallbackQuery(cb.id);
      return;
    }
  }

  // --- Inline unmute button (from /mutelist) ---
  if (prefix === 'u' && parts[1] === 'um') {
    const targetChatId = Number(parts[2]);
    const targetUserId = Number(parts[3]);
    if (!Number.isSafeInteger(targetChatId) || !Number.isSafeInteger(targetUserId)) {
      await api.answerCallbackQuery(cb.id);
      return;
    }
    if (msg.chat.type !== 'private' && targetChatId !== msg.chat.id) {
      await api.answerCallbackQuery(cb.id, 'This button does not belong to this group.', true);
      return;
    }
    if (!(await isAllowedGroup(env.DB, targetChatId))) {
      await api.answerCallbackQuery(cb.id, 'This group is not authorized.', true);
      return;
    }
    const role = await getRole(env, api, targetChatId, cb.from.id, cb.from.username);
    if (!hasRole(role, 'moderator')) {
      await api.answerCallbackQuery(cb.id, '⛔️ Only the owner or a registered admin is allowed.', true);
      return;
    }
    const ok = await unmuteUser(env, api, targetChatId, cb.from.id, targetUserId);
    if (!ok) {
      await api.answerCallbackQuery(cb.id, failAction('unmute'), true);
      return;
    }
    const known = await getKnownUserById(env.DB, targetUserId);
    const label = known?.username ? `@${known.username}` : known?.first_name || 'User';
    await api.answerCallbackQuery(cb.id, '🔊 Unmuted!');
    await api.sendMessage(msg.chat.id, `🔊 ${mention(targetUserId, label)} has been unmuted.`);
    return;
  }

  // --- Warn inline actions ---
  if (prefix === 'w') {
    const action = parts[1];
    const targetChatId = Number(parts[2]);
    const targetUserId = Number(parts[3]);
    if (!Number.isSafeInteger(targetChatId) || !Number.isSafeInteger(targetUserId)) {
      await api.answerCallbackQuery(cb.id);
      return;
    }
    if (msg.chat.type !== 'private' && targetChatId !== msg.chat.id) {
      await api.answerCallbackQuery(cb.id, 'This button does not belong to this group.', true);
      return;
    }
    if (!(await isAllowedGroup(env.DB, targetChatId))) {
      await api.answerCallbackQuery(cb.id, 'This group is not authorized.', true);
      return;
    }
    const role = await getRole(env, api, targetChatId, cb.from.id, cb.from.username);
    if (!hasRole(role, 'moderator')) {
      await api.answerCallbackQuery(cb.id, 'Only admins/moderators are allowed.', true);
      return;
    }
    if (action === 'rm') {
      await removeLastWarn(env.DB, targetChatId, targetUserId);
      const left = await listWarns(env.DB, targetChatId, targetUserId);
      const known = await getKnownUserById(env.DB, targetUserId);
      const label = known?.username ? `@${known.username}` : known?.first_name || 'User';
      await api.editMessageText(
        msg.chat.id,
        msg.message_id,
        `✅ Removed 1 warning from ${mention(targetUserId, label)} (remaining: ${left.length}).`,
      );
      await api.answerCallbackQuery(cb.id, 'Removed.');
    } else if (action === 'cl') {
      await clearWarns(env.DB, targetChatId, targetUserId);
      const known = await getKnownUserById(env.DB, targetUserId);
      const label = known?.username ? `@${known.username}` : known?.first_name || 'User';
      await api.editMessageText(
        msg.chat.id,
        msg.message_id,
        `✅ Cleared all warnings for ${mention(targetUserId, label)}.`,
      );
      await api.answerCallbackQuery(cb.id, 'Cleared.');
    }
    return;
  }

  // --- Panel & admin-list callbacks (strict cross-chat isolation + admin/owner check) ---
  const targetChatId = Number(parts[2]);
  if (!Number.isSafeInteger(targetChatId) || targetChatId === 0) {
    await api.answerCallbackQuery(cb.id);
    return;
  }
  const isPrivate = msg.chat.type === 'private';
  if (!isPrivate && targetChatId !== msg.chat.id) {
    await api.answerCallbackQuery(cb.id, 'You cannot manage another group or channel from inside a group.', true);
    return;
  }
  if (!(await isAllowedGroup(env.DB, targetChatId))) {
    await api.answerCallbackQuery(cb.id, 'This group/channel is not on the allowlist.', true);
    return;
  }
  const role = await getRole(env, api, targetChatId, cb.from.id, cb.from.username);
  if (!hasRole(role, 'admin')) {
    await api.answerCallbackQuery(cb.id, 'Only group admins or the owner are allowed.', true);
    return;
  }

  const info = await getGroupInfo(env.DB, targetChatId);
  const isChannel = info?.chat_type === 'channel';
  let s = await getSettings(env.DB, targetChatId);

  if (prefix === 'm' && parts[1] === 'leave') {
    if (!isOwner(env, cb.from)) {
      await api.answerCallbackQuery(cb.id, '⛔️ Only the bot owner can make the bot leave a chat.', true);
      return;
    }
    const kind = isChannel ? 'channel' : 'group';
    const title = info?.title ? `<b>${escapeHtml(info.title)}</b>` : `<code>${targetChatId}</code>`;
    await api.editMessageText(
      msg.chat.id,
      msg.message_id,
      `⚠️ Are you sure you want the bot to leave ${kind} ${title} and remove it from authorized chats?`,
      {
        inline_keyboard: [
          [
            { text: `✅ Yes, Leave ${isChannel ? 'Channel' : 'Group'}`, callback_data: `m:leaveyes:${targetChatId}` },
            { text: '🔙 Cancel', callback_data: `p:main:${targetChatId}` },
          ],
        ],
      },
    );
    await api.answerCallbackQuery(cb.id);
    return;
  }

  if (prefix === 'm' && parts[1] === 'leaveyes') {
    if (!isOwner(env, cb.from)) {
      await api.answerCallbackQuery(cb.id, '⛔️ Only the bot owner can make the bot leave a chat.', true);
      return;
    }
    const kind = isChannel ? 'channel' : 'group';
    const title = info?.title ? `<b>${escapeHtml(info.title)}</b>` : `<code>${targetChatId}</code>`;
    await disallowGroup(env.DB, targetChatId);
    const left = await api.leaveChat(targetChatId);
    await api.editMessageText(
      msg.chat.id,
      msg.message_id,
      left !== null
        ? `🚪 Left ${kind} ${title} and removed it from authorized chats.`
        : `⚠️ Removed ${kind} ${title} from authorized chats, but leaving via Telegram failed (it may already have been removed).`,
      {
        inline_keyboard: [
          [
            { text: '🔙 Chat List', callback_data: 'm:list' },
            { text: '✖️ Close', callback_data: 'close' },
          ],
        ],
      },
    );
    await api.answerCallbackQuery(cb.id, left !== null ? 'Left chat.' : 'Removed from list.');
    return;
  }

  if (prefix === 'm' && parts[1] === 'admins') {
    if (!isOwner(env, cb.from)) {
      await api.answerCallbackQuery(cb.id, '⛔️ Only the bot owner can manage admins.', true);
      return;
    }
    const admins = await api.getChatAdministrators(targetChatId);
    if (!admins) {
      await api.answerCallbackQuery(cb.id, 'Failed to fetch admin list.', true);
      return;
    }
    const buttons: InlineKeyboardButton[][] = [];
    for (const a of admins) {
      await upsertKnownUser(env.DB, a.user);
      const icon = a.status === 'creator' ? '👑' : '🛡';
      const label = a.user.username
        ? `${icon} @${a.user.username}`
        : `${icon} ${a.user.first_name || 'User'}`;
      if (a.status === 'creator') {
        buttons.push([{ text: `${label} (Owner)`, callback_data: 'noop:owner' }]);
      } else {
        buttons.push([{ text: label.slice(0, 48), callback_data: `m:adm:${targetChatId}:${a.user.id}` }]);
      }
    }
    buttons.push([{ text: '➕ Add New Admin', callback_data: `m:addadm:${targetChatId}` }]);
    if (!isChannel) {
      buttons.push([{ text: '👥 Pick from Recent Active Members', callback_data: `m:pickusr:${targetChatId}` }]);
    }
    buttons.push([
      { text: '🔙 Back', callback_data: `p:main:${targetChatId}` },
      { text: '✖️ Close', callback_data: 'close' },
    ]);

    const text =
      `<b>👑 Admins of ${escapeHtml(info?.title ?? String(targetChatId))} (${admins.length})</b>\n` +
      `Tap an admin to edit their rights or demote them directly:`;
    await api.editMessageText(msg.chat.id, msg.message_id, text, { inline_keyboard: buttons });
    await api.answerCallbackQuery(cb.id);
    return;
  }

  if (prefix === 'm' && parts[1] === 'adm') {
    if (!isOwner(env, cb.from)) {
      await api.answerCallbackQuery(cb.id, '⛔️ Only the bot owner can configure admin rights.', true);
      return;
    }
    const targetUserId = Number(parts[3]);
    if (!Number.isSafeInteger(targetUserId) || targetUserId <= 0) {
      await api.answerCallbackQuery(cb.id);
      return;
    }
    if (targetUserId === botId) {
      await api.answerCallbackQuery(cb.id, 'You cannot modify the bot\'s own rights.', true);
      return;
    }
    if (!isOwner(env, cb.from) && isOwner(env, { id: targetUserId })) {
      await api.answerCallbackQuery(cb.id, 'You cannot modify the bot owner\'s rights.', true);
      return;
    }
    const member = await api.getChatMember(targetChatId, targetUserId);
    if (!isOwner(env, cb.from) && member && (member.status === 'creator' || member.status === 'administrator')) {
      await api.answerCallbackQuery(cb.id, 'Only the bot owner can change other admins\' rights.', true);
      return;
    }
    const known = await getKnownUserById(env.DB, targetUserId);
    const name = member
      ? member.user.username ? `@${member.user.username}` : member.user.first_name || 'User'
      : known?.username ? `@${known.username}` : known?.first_name || 'User';
    await openAdminPickerForChat(env, api, msg.chat.id, targetChatId, cb.from.id, targetUserId, name, botId);
    await api.answerCallbackQuery(cb.id);
    return;
  }

  if (prefix === 'm' && parts[1] === 'addadm') {
    if (!isOwner(env, cb.from)) {
      await api.answerCallbackQuery(cb.id, '⛔️ Only the bot owner is allowed.', true);
      return;
    }
    if (msg.chat.type !== 'private') {
      await api.answerCallbackQuery(cb.id, 'To add an admin by forward/username, open /manage in private chat.', true);
      return;
    }
    await setOwnerPrompt(env.DB, cb.from.id, 'add_admin', targetChatId);
    await api.sendMessage(
      msg.chat.id,
      `➕ Add admin for <b>${escapeHtml(info?.title ?? String(targetChatId))}</b>:\n` +
        `• <b>Forward</b> a message from the user, or\n` +
        `• Send their <b>@username</b> (if seen by the bot before) or <b>numeric ID</b>.\n` +
        `Cancel: <code>/cancel</code>`,
    );
    await api.answerCallbackQuery(cb.id);
    return;
  }

  if (prefix === 'm' && parts[1] === 'pickusr') {
    if (!isOwner(env, cb.from)) {
      await api.answerCallbackQuery(cb.id, '⛔️ Only the bot owner is allowed.', true);
      return;
    }
    const users = await listRecentActiveUsers(env.DB, targetChatId, 10);
    if (!users.length) {
      await api.answerCallbackQuery(cb.id, 'No recent active users recorded yet.', true);
      return;
    }
    const buttons: InlineKeyboardButton[][] = users.map((u) => {
      const label = u.username
        ? `@${u.username}`
        : u.first_name || 'User';
      return [{ text: `👤 ${label}`.slice(0, 48), callback_data: `m:adm:${targetChatId}:${u.user_id}` }];
    });
    buttons.push([
      { text: '🔙 Back to Admins', callback_data: `m:admins:${targetChatId}` },
      { text: '✖️ Close', callback_data: 'close' },
    ]);
    await api.editMessageText(
      msg.chat.id,
      msg.message_id,
      `<b>👥 Recent Active Members (${escapeHtml(info?.title ?? String(targetChatId))})</b>\nTap a user to open their admin rights menu:`,
      { inline_keyboard: buttons },
    );
    await api.answerCallbackQuery(cb.id);
    return;
  }

  if (prefix === 'p') {
    const view = parts[1];
    const rendered =
      view === 'prot'
        ? buildProtectionsMenu(targetChatId, s)
        : view === 'lock'
          ? buildLocksMenu(targetChatId, s)
          : view === 'tlock'
            ? buildTimedLockMenu(targetChatId, s)
            : view === 'warn'
              ? buildWarnsMenu(targetChatId, s)
              : view === 'tr'
                ? buildTreasonMenu(targetChatId, s, isChannel)
                : view === 'ai'
                  ? buildAiMenu(targetChatId, s)
                  : buildPanelMain(targetChatId, s, info?.title, isChannel, isPrivate);
    await api.editMessageText(msg.chat.id, msg.message_id, rendered.text, rendered.reply_markup);
    await api.answerCallbackQuery(cb.id);
    return;
  }

  if (prefix === 'ai') {
    const act = parts[1];
    if (act === 'stt') await updateSettings(env.DB, targetChatId, { ai_stt_enabled: s.ai_stt_enabled ? 0 : 1 });
    else if (act === 'sum') await updateSettings(env.DB, targetChatId, { ai_summary_enabled: s.ai_summary_enabled ? 0 : 1 });
    else if (act === 'auto') await updateSettings(env.DB, targetChatId, { ai_stt_auto: s.ai_stt_auto ? 0 : 1 });
    else if (act === 'mode') {
      const modes = ['allowlist', 'admins', 'off'];
      const next = modes[(modes.indexOf(s.ai_allowed_mode) + 1) % modes.length];
      await updateSettings(env.DB, targetChatId, { ai_allowed_mode: next });
    } else if (act === 'lang') {
      const langs = ['fa', 'en', 'auto'];
      const cur = langs.includes(s.ai_language) ? s.ai_language : 'fa';
      const next = langs[(langs.indexOf(cur) + 1) % langs.length];
      await updateSettings(env.DB, targetChatId, { ai_language: next });
    }
    s = await getSettings(env.DB, targetChatId);
    const rendered = buildAiMenu(targetChatId, s);
    await api.editMessageText(msg.chat.id, msg.message_id, rendered.text, rendered.reply_markup);
    await api.answerCallbackQuery(cb.id, 'Saved');
    return;
  }

  if (prefix === 'pt') {
    const field = parts[1];
    const allowed = new Set([
      'welcome_enabled',
      'goodbye_enabled',
      'anti_link',
      'anti_forward',
      'anti_bot',
      'anti_flood',
      'anti_duplicate',
      'lock_warn',
      'service_messages_delete',
    ]);
    if (allowed.has(field)) {
      const cur = (s as unknown as Record<string, number>)[field] ? 1 : 0;
      await updateSettings(env.DB, targetChatId, { [field]: cur ? 0 : 1 });
      s = await getSettings(env.DB, targetChatId);
    }
    const rendered = buildProtectionsMenu(targetChatId, s);
    await api.editMessageText(msg.chat.id, msg.message_id, rendered.text, rendered.reply_markup);
    await api.answerCallbackQuery(cb.id, 'Saved');
    return;
  }

  if (prefix === 'pl') {
    const lockKey = parts[1];
    const field = LOCK_FIELDS[lockKey];
    if (field) {
      const cur = Boolean((s as unknown as Record<string, number>)[field]);
      await setSingleLock(env, api, targetChatId, cb.from.id, lockKey, !cur);
      s = await getSettings(env.DB, targetChatId);
    }
    const rendered = buildLocksMenu(targetChatId, s);
    await api.editMessageText(msg.chat.id, msg.message_id, rendered.text, rendered.reply_markup);
    await api.answerCallbackQuery(cb.id, 'Saved');
    return;
  }

  if (prefix === 'tl') {
    const seconds = Number(parts[1]);
    if (seconds > 0) {
      await setSingleLock(env, api, targetChatId, cb.from.id, 'all', true, seconds);
      await api.answerCallbackQuery(cb.id, `Group locked for ${formatDuration(seconds)}.`);
    } else {
      await setSingleLock(env, api, targetChatId, cb.from.id, 'all', false);
      await api.answerCallbackQuery(cb.id, 'Full group lock lifted.');
    }
    s = await getSettings(env.DB, targetChatId);
    const rendered = buildTimedLockMenu(targetChatId, s);
    await api.editMessageText(msg.chat.id, msg.message_id, rendered.text, rendered.reply_markup);
    return;
  }

  if (prefix === 'pw') {
    const act = parts[1];
    if (act === 'noop') {
      await api.answerCallbackQuery(cb.id);
      return;
    }
    if (act === 'wl+') await updateSettings(env.DB, targetChatId, { warn_limit: Math.min(20, s.warn_limit + 1) });
    else if (act === 'wl-') await updateSettings(env.DB, targetChatId, { warn_limit: Math.max(1, s.warn_limit - 1) });
    else if (act === 'wa') {
      const next = WARN_ACTIONS[(WARN_ACTIONS.indexOf(s.warn_action) + 1) % WARN_ACTIONS.length];
      await updateSettings(env.DB, targetChatId, { warn_action: next });
    } else if (act === 'wm') {
      const idx = MUTE_STEPS.indexOf(s.warn_mute_seconds);
      await updateSettings(env.DB, targetChatId, { warn_mute_seconds: MUTE_STEPS[(idx + 1) % MUTE_STEPS.length] });
    } else if (act === 'fl+') await updateSettings(env.DB, targetChatId, { flood_limit: Math.min(30, s.flood_limit + 1) });
    else if (act === 'fl-') await updateSettings(env.DB, targetChatId, { flood_limit: Math.max(2, s.flood_limit - 1) });
    else if (act === 'fw') {
      const idx = FLOOD_WINDOWS.indexOf(s.flood_window);
      await updateSettings(env.DB, targetChatId, { flood_window: FLOOD_WINDOWS[(idx + 1) % FLOOD_WINDOWS.length] });
    }
    s = await getSettings(env.DB, targetChatId);
    const rendered = buildWarnsMenu(targetChatId, s);
    await api.editMessageText(msg.chat.id, msg.message_id, rendered.text, rendered.reply_markup);
    await api.answerCallbackQuery(cb.id);
    return;
  }

  if (prefix === 'tr') {
    const act = parts[1];
    if (act === 'noop') {
      await api.answerCallbackQuery(cb.id);
      return;
    }
    if (act === 'en') await updateSettings(env.DB, targetChatId, { anti_treason_enabled: s.anti_treason_enabled ? 0 : 1 });
    else if (act === 'pr') await updateSettings(env.DB, targetChatId, { anti_treason_promote: s.anti_treason_promote ? 0 : 1 });
    else if (act === 'l+') await updateSettings(env.DB, targetChatId, { treason_limit: Math.min(20, s.treason_limit + 1) });
    else if (act === 'l-') await updateSettings(env.DB, targetChatId, { treason_limit: Math.max(1, s.treason_limit - 1) });
    else if (act === 'w') {
      const idx = TREASON_WINDOWS.indexOf(s.treason_window);
      await updateSettings(env.DB, targetChatId, { treason_window: TREASON_WINDOWS[(idx + 1) % TREASON_WINDOWS.length] });
    } else if (act === 'ed') {
      const idx = EDIT_LIMITS.indexOf(s.treason_edit_limit);
      await updateSettings(env.DB, targetChatId, { treason_edit_limit: EDIT_LIMITS[(idx + 1) % EDIT_LIMITS.length] });
    }
    s = await getSettings(env.DB, targetChatId);
    const rendered = buildTreasonMenu(targetChatId, s, isChannel);
    await api.editMessageText(msg.chat.id, msg.message_id, rendered.text, rendered.reply_markup);
    await api.answerCallbackQuery(cb.id);
  }
}
