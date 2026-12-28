import { getBotName, getOwnerGreeting, getOwnerId, isOwner, type Env } from './config';
import type { Ctx } from './context';
import { TelegramApi } from './telegram/api';
import type { ChatMemberUpdated, Message, TelegramUser, Update } from './telegram/types';
import {
  commandMentionsOtherBot,
  extractLeadingUsername,
  findTargetId,
  getCommand,
  getMessageText,
  hasLink,
  isForwarded,
} from './telegram/parse';
import * as q from './db/queries';
import type { GroupSettings } from './db/queries';
import { checkTreason, handleUnauthorizedAdminChange } from './services/antitreason';
import { getRole, hasRole, isTelegramAdmin, invalidateAdminCache, type Role } from './services/permissions';
import { lockedContentReason } from './services/filters';
import { applyWarn } from './services/warns';
import { sendGoodbye, sendWelcome } from './services/greeting';
import { displayName, escapeHtml, noPermission } from './utils/texts';
import * as adminCmd from './commands/admin';
import * as warnsCmd from './commands/warns';
import * as modCmd from './commands/moderation';
import * as settingsCmd from './commands/settings';
import * as toolsCmd from './commands/tools';
import * as ownerCmd from './commands/owner';
import * as aiCmd from './commands/ai';
import { handleCallbackQuery, openAdminPickerForChat, openManageList } from './commands/panel';

// Telegram system/special bot IDs that must never be deleted or banned by anti_bot:
// 777000 = Telegram (linked channel auto-forward), 1087968824 = GroupAnonymousBot, 136817688 = Channel_Bot
const SYSTEM_BOT_IDS = new Set<number>([777000, 1087968824, 136817688]);

interface BotIdentity {
  id: number;
  username: string | null;
}

let cachedBotIdentity: BotIdentity | null = null;

async function getBotIdentity(api: TelegramApi): Promise<BotIdentity | null> {
  if (!cachedBotIdentity) {
    const me = await api.getMe();
    if (me) {
      cachedBotIdentity = { id: me.id, username: me.username ?? null };
    }
  }
  return cachedBotIdentity;
}

const SERVICE_FIELDS = [
  'new_chat_title',
  'new_chat_photo',
  'delete_chat_photo',
  'group_chat_created',
  'supergroup_chat_created',
  'channel_chat_created',
  'migrate_to_chat_id',
  'migrate_from_chat_id',
  'pinned_message',
  'video_chat_scheduled',
  'video_chat_started',
  'video_chat_ended',
  'video_chat_participants_invited',
  'voice_chat_scheduled',
  'voice_chat_started',
  'voice_chat_ended',
  'message_auto_delete_timer_changed',
  'forum_topic_created',
  'forum_topic_closed',
  'forum_topic_reopened',
  'general_forum_topic_hidden',
  'general_forum_topic_unhidden',
];

function isServiceMessage(msg: Message): boolean {
  const raw = msg as unknown as Record<string, unknown>;
  return SERVICE_FIELDS.some((field) => raw[field] !== undefined);
}

function isAllowGroupPhrase(text: string): boolean {
  const normalized = text
    .toUpperCase()
    .replace(/\s*,\s*/g, ', ')
    .replace(/\s+/g, ' ')
    .replace(/^[,\s]+|[,\s]+$/g, '')
    .trim();
  return normalized === 'AT MY COMMAND, ALLOW THIS GROUP' || normalized === 'AT MY COMMAND ALLOW THIS GROUP';
}

export async function handleUpdate(env: Env, update: Update): Promise<void> {
  const api = new TelegramApi(env.BOT_TOKEN);

  if (update.callback_query) {
    const bot = await getBotIdentity(api);
    await handleCallbackQuery(env, api, update.callback_query, bot?.id ?? null);
    return;
  }

  if (update.my_chat_member) {
    await handleMyChatMember(env, api, update.my_chat_member);
    return;
  }

  if (update.chat_member) {
    const bot = await getBotIdentity(api);
    await handleChatMemberUpdate(env, api, update.chat_member, bot);
    return;
  }

  if (update.channel_post || update.edited_channel_post) {
    await handleChannelPost(env, api, update.channel_post ?? update.edited_channel_post!, Boolean(update.edited_channel_post));
    return;
  }

  const isEdit = !update.message && Boolean(update.edited_message);
  const msg = update.message ?? update.edited_message;
  if (!msg || !msg.chat) return;
  const chat = msg.chat;
  const from = msg.from;

  if (chat.type === 'private') {
    if (isEdit || !from) return;
    await handlePrivateMessage(env, api, msg, from);
    return;
  }
  if (chat.type !== 'group' && chat.type !== 'supergroup') return;

  // Owner-only allowlist: the bot works only in groups the owner allowed.
  const allowed = await q.isAllowedGroup(env.DB, chat.id);
  if (!allowed) {
    if (isEdit || !from || !isOwner(env, from)) return;
    const rawText = getMessageText(msg);
    if (rawText && isAllowGroupPhrase(rawText)) {
      await ownerCmd.allowGroupCommand(env, api, chat.id, msg, '');
      return;
    }
    const allowCmd = getCommand(msg);
    if (!allowCmd) return;
    if (allowCmd.command === 'allowgroup') {
      await ownerCmd.allowGroupCommand(env, api, chat.id, msg, allowCmd.args);
    } else if (allowCmd.command === 'disallowgroup') {
      await ownerCmd.disallowGroupCommand(env, api, chat.id, msg, allowCmd.args);
    } else if (allowCmd.command === 'allowedgroups') {
      await ownerCmd.allowedGroupsCommand(env, api, chat.id, msg);
    }
    return;
  }

  await q.ensureGroup(env.DB, chat.id, chat.title ?? null, chat.type, chat.username ?? null);
  const settings = await q.getSettings(env.DB, chat.id);

  if (isEdit) {
    if (!from || from.is_bot) return;
    await moderate(env, api, msg, settings, from, true);
    return;
  }

  const bot = await getBotIdentity(api);
  const botUsername = bot?.username ?? null;

  if (msg.new_chat_members) {
    await handleNewMembers(env, api, msg, settings, bot);
    return;
  }
  if (msg.left_chat_member) {
    await sendGoodbye(env, api, msg, settings);
    return;
  }
  if (!from) return;

  if (from.is_bot) {
    if (bot && from.id === bot.id) return;
    if (SYSTEM_BOT_IDS.has(from.id)) return;
    if (settings.anti_bot) {
      if (await isTelegramAdmin(api, chat.id, from.id)) return;
      await api.deleteMessage(chat.id, msg.message_id);
      await api.banChatMember(chat.id, from.id);
    }
    return;
  }

  if (settings.service_messages_delete && isServiceMessage(msg)) {
    await api.deleteMessage(chat.id, msg.message_id);
    return;
  }

  const cmd = getCommand(msg);
  if (cmd) {
    if (commandMentionsOtherBot(cmd.raw, botUsername)) return;
    await q.upsertKnownUser(env.DB, from);
    if (isOwner(env, from)) {
      api.setOwnerGreeting(chat.id, getOwnerGreeting(env));
    }
    const role: Role = await getRole(env, api, chat.id, from.id, from.username);
    if (settings.lock_all && !hasRole(role, 'moderator')) {
      await api.deleteMessage(chat.id, msg.message_id);
      return;
    }
    let target = findTargetId(msg, cmd.args);
    if (target.targetId === null) {
      const uMatch = extractLeadingUsername(cmd.args);
      if (uMatch) {
        const known = await q.getKnownUserByUsername(env.DB, uMatch.username);
        if (known) {
          target = { targetId: known.user_id, rest: uMatch.rest };
        } else {
          // Fallback: check group administrators and cache them into known_users.
          const admins = await api.getChatAdministrators(chat.id);
          if (admins) {
            for (const a of admins) {
              await q.upsertKnownUser(env.DB, a.user);
              if (a.user.username?.toLowerCase() === uMatch.username) {
                target = { targetId: a.user.id, rest: uMatch.rest };
              }
            }
          }
        }
      }
    }
    const ctx: Ctx = {
      env,
      api,
      msg,
      chatId: chat.id,
      from,
      settings,
      role,
      command: cmd.command,
      args: cmd.args,
      targetId: target.targetId,
      rest: target.rest,
      botId: bot?.id ?? null,
    };
    await dispatch(ctx);
    return;
  }

  const now = Math.floor(Date.now() / 1000);
  await q.upsertKnownUser(env.DB, from);
  await q.bumpStat(env.DB, chat.id, from.id, now);
  const msgText = getMessageText(msg).trim();
  if (msgText && !settings.lock_all) {
    await q.saveRecentMessage(env.DB, chat.id, from.id, displayName(from), msgText, now);
  }

  // Allow owner to re-confirm/authorize via the command phrase inside a group.
  if (isOwner(env, from) && msgText && isAllowGroupPhrase(msgText)) {
    await ownerCmd.allowGroupCommand(env, api, chat.id, msg, '');
    return;
  }

  await moderate(env, api, msg, settings, from, false);

  // Optional auto speech-to-text for AI-allowed users.
  if (
    settings.ai_stt_auto &&
    settings.ai_stt_enabled &&
    !settings.lock_all &&
    (msg.voice || msg.video_note)
  ) {
    const perm = await aiCmd.canUseAi(env, api, from, chat.id, settings, 'stt');
    if (perm.allowed) {
      await aiCmd.transcribeVoiceMessage(
        env,
        api,
        chat.id,
        msg,
        msg.message_id,
        isOwner(env, from),
        settings.ai_language || 'fa',
      );
    }
  }
}

async function handlePrivateMessage(
  env: Env,
  api: TelegramApi,
  msg: Message,
  from: TelegramUser,
): Promise<void> {
  await q.upsertKnownUser(env.DB, from);
  const chatId = msg.chat.id;
  const privateCmd = getCommand(msg);

  if (!isOwner(env, from)) {
    const allowed = await q.isAiAllowedUser(env.DB, from.id);
    if (!allowed || !privateCmd) return;
    switch (privateCmd.command) {
      case 'start':
      case 'help':
        await api.sendMessage(
          chatId,
          `You have AI access to ${escapeHtml(getBotName(env))}.\n` +
            '• <code>/chat &lt;message&gt;</code> — Chat with AI (text or reply to a photo)\n' +
            '• <code>/stt</code> (or <code>/voice</code>) — Reply to a voice/audio message to transcribe it\n' +
            '• <code>/summary</code> — Reply to a message to summarize it',
          { reply_to_message_id: msg.message_id },
        );
        return;
      case 'chat':
        await aiCmd.chatCommand(env, api, msg, from, privateCmd.args, null);
        return;
      case 'stt':
      case 'voice':
        await aiCmd.sttCommand(env, api, msg, from, null);
        return;
      case 'summary':
      case 'summery':
      case 'sum':
        await aiCmd.summaryCommand(env, api, msg, from, privateCmd.args, null);
        return;
      default:
        return;
    }
  }

  // Handle interactive owner prompts (add admin / add AI user via forward, @username, or ID).
  const prompt = await q.getOwnerPrompt(env.DB, from.id);
  if (prompt) {
      if (privateCmd?.command === 'cancel') {
        await q.clearOwnerPrompt(env.DB, from.id);
        await api.sendMessage(chatId, '✖️ Operation cancelled.', { reply_to_message_id: msg.message_id });
        return;
      }
      if (!privateCmd) {
        const resolved = await aiCmd.resolveUserInput(env, msg, msg.text ?? '');
        if (!resolved) {
          await api.sendMessage(
            chatId,
            '❌ User not recognized. Forward a message from the user, send a seen <code>@username</code>, or provide a numeric user ID (cancel: <code>/cancel</code>).',
            { reply_to_message_id: msg.message_id },
          );
          return;
        }
        await q.clearOwnerPrompt(env.DB, from.id);
        if (prompt.kind === 'add_ai_user') {
          await q.addAiAllowedUser(env.DB, resolved.userId, resolved.username, from.id);
          await api.sendMessage(
            chatId,
            `✅ ${escapeHtml(resolved.display)} (<code>${resolved.userId}</code>) added to the AI allowlist.`,
            { reply_to_message_id: msg.message_id },
          );
          await aiCmd.aiUsersCommand(env, api, chatId, from);
          return;
        }
        if (prompt.kind === 'add_admin' && prompt.chat_id) {
          const bot = await getBotIdentity(api);
          await openAdminPickerForChat(
            env,
            api,
            chatId,
            prompt.chat_id,
            from.id,
            resolved.userId,
            resolved.display,
            bot?.id ?? null,
            msg.message_id,
          );
          return;
        }
      }
  }

  if (!privateCmd) {
    return;
  }
  api.setOwnerGreeting(chatId, getOwnerGreeting(env));

  switch (privateCmd.command) {
    case 'cancel':
      await q.clearOwnerPrompt(env.DB, from.id);
      await api.sendMessage(chatId, 'Operation cancelled.', { reply_to_message_id: msg.message_id });
      return;
    case 'chat':
      await aiCmd.chatCommand(env, api, msg, from, privateCmd.args, null);
      return;
    case 'stt':
    case 'voice':
      await aiCmd.sttCommand(env, api, msg, from, null);
      return;
    case 'summary':
    case 'summery':
    case 'sum':
      await aiCmd.summaryCommand(env, api, msg, from, privateCmd.args, null);
      return;
    case 'aiallow':
      await aiCmd.aiAllowCommand(env, api, msg, from, privateCmd.args);
      return;
    case 'aideny':
      await aiCmd.aiDenyCommand(env, api, msg, from, privateCmd.args);
      return;
    case 'aiusers':
      await aiCmd.aiUsersCommand(env, api, chatId, from, msg.message_id);
      return;
    case 'allowgroup':
      await ownerCmd.allowGroupCommand(env, api, chatId, msg, privateCmd.args);
      return;
    case 'disallowgroup':
      await ownerCmd.disallowGroupCommand(env, api, chatId, msg, privateCmd.args);
      return;
    case 'allowedgroups':
      await ownerCmd.allowedGroupsCommand(env, api, chatId, msg);
      return;
    case 'manage':
    case 'channels':
    case 'panel':
    case 'settings': {
      if (!isOwner(env, from)) {
        await api.sendMessage(chatId, noPermission(), { reply_to_message_id: msg.message_id });
        return;
      }
      await openManageList(env, api, chatId, msg.message_id);
      return;
    }
    case 'chadmin': {
      if (!isOwner(env, from)) {
        await api.sendMessage(chatId, noPermission(), { reply_to_message_id: msg.message_id });
        return;
      }
      const parts = privateCmd.args.trim().split(/\s+/).filter(Boolean);
      const targetChatRaw = parts[0];
      const targetUserRaw = parts[1] ?? '';
      if (!targetChatRaw || !targetUserRaw) {
        await api.sendMessage(
          chatId,
          'Usage: <code>/chadmin &lt;chat_id or @channel&gt; &lt;@username or user_id&gt;</code>\nExample: <code>/chadmin @mychannel @ali</code>',
          { reply_to_message_id: msg.message_id },
        );
        return;
      }
      const resolvedUser = await aiCmd.resolveUserInput(env, msg, targetUserRaw);
      if (!resolvedUser) {
        await api.sendMessage(
          chatId,
          '❌ User not found. Use <code>/manage</code> → "➕ Add Admin" to forward a message from the user, or provide a numeric ID / seen <code>@username</code>.',
          { reply_to_message_id: msg.message_id },
        );
        return;
      }
      const chatObj = await api.getChat(targetChatRaw);
      if (!chatObj) {
        await api.sendMessage(chatId, '❌ Chat/channel not found or the bot is not a member of it.', { reply_to_message_id: msg.message_id });
        return;
      }
      await q.ensureGroup(env.DB, chatObj.id, chatObj.title ?? null, chatObj.type, chatObj.username ?? null);
      const bot = await getBotIdentity(api);
      await openAdminPickerForChat(
        env,
        api,
        chatId,
        chatObj.id,
        from.id,
        resolvedUser.userId,
        resolvedUser.display,
        bot?.id ?? null,
        msg.message_id,
      );
      return;
    }
    case 'post': {
      if (!isOwner(env, from)) {
        await api.sendMessage(chatId, noPermission(), { reply_to_message_id: msg.message_id });
        return;
      }
      const raw = privateCmd.args.trim();
      const space = raw.search(/\s/);
      if (space === -1) {
        await api.sendMessage(chatId, 'Usage: <code>/post &lt;chat_id&gt; &lt;text&gt;</code>', { reply_to_message_id: msg.message_id });
        return;
      }
      const targetChatId = Number(raw.slice(0, space));
      const postText = raw.slice(space + 1).trim();
      if (!Number.isSafeInteger(targetChatId) || !postText) {
        await api.sendMessage(chatId, 'Usage: <code>/post &lt;chat_id&gt; &lt;text&gt;</code>', { reply_to_message_id: msg.message_id });
        return;
      }
      const res = await api.sendMessage(targetChatId, escapeHtml(postText));
      await api.sendMessage(
        chatId,
        res ? `✅ Post sent to <code>${targetChatId}</code>.` : '❌ Failed to send post.',
        { reply_to_message_id: msg.message_id },
      );
      return;
    }
    case 'id':
      await api.sendMessage(chatId, `<b>Your ID:</b> <code>${from.id}</code>`, { reply_to_message_id: msg.message_id });
      return;
    case 'start':
    case 'help':
      await api.sendMessage(
        chatId,
        'This bot manages groups and channels.\n• Add it to a group or channel and make it an admin.\n• To manage from private chat (owner only): <code>/manage</code>\n• For the full command list: <code>/help</code> (in a group) or <code>/allowgroup</code>',
      );
      return;
    default:
      return;
  }
}

async function handleMyChatMember(env: Env, api: TelegramApi, mcm: ChatMemberUpdated): Promise<void> {
  const chat = mcm.chat;
  if (chat.type !== 'group' && chat.type !== 'supergroup' && chat.type !== 'channel') return;
  invalidateAdminCache(chat.id);
  const newStatus = mcm.new_chat_member.status;
  if (newStatus === 'left' || newStatus === 'kicked') return;

  await q.ensureGroup(env.DB, chat.id, chat.title ?? null, chat.type, chat.username ?? null);
  const ownerId = getOwnerId(env);
  if (ownerId && isOwner(env, mcm.from)) {
    const allowed = await q.isAllowedGroup(env.DB, chat.id);
    const kind = chat.type === 'channel' ? 'channel' : 'group';
    await api.sendMessage(
      ownerId,
      `${chat.type === 'channel' ? '📢' : '👥'} The bot is now ${newStatus === 'administrator' ? 'an admin' : 'a member'} in ${kind} <b>${escapeHtml(chat.title ?? String(chat.id))}</b> (<code>${chat.id}</code>).`,
      {
        reply_markup: {
          inline_keyboard: allowed
            ? [[{ text: '⚙️ Manage', callback_data: `p:main:${chat.id}` }]]
            : [[{ text: `✅ Authorize this ${kind}`, callback_data: `m:allow:${chat.id}` }]],
        },
      },
    );
  }
}

async function handleChatMemberUpdate(
  env: Env,
  api: TelegramApi,
  cm: ChatMemberUpdated,
  bot: BotIdentity | null,
): Promise<void> {
  const chat = cm.chat;
  if (chat.type !== 'group' && chat.type !== 'supergroup' && chat.type !== 'channel') return;
  if (!(await q.isAllowedGroup(env.DB, chat.id))) return;

  const actor = cm.from;
  const oldStatus = cm.old_chat_member.status;
  const newStatus = cm.new_chat_member.status;
  const targetId = cm.new_chat_member.user.id;
  const isChannel = chat.type === 'channel';

  await q.upsertKnownUser(env.DB, actor);
  await q.upsertKnownUser(env.DB, cm.new_chat_member.user);

  if (oldStatus !== newStatus && (oldStatus === 'administrator' || newStatus === 'administrator')) {
    invalidateAdminCache(chat.id);
  }

  // Ignore actions performed by the bot itself, owner, or Telegram system accounts.
  if (bot && actor.id === bot.id) return;
  if (isOwner(env, actor)) return;
  if (SYSTEM_BOT_IDS.has(actor.id)) return;

  const settings = await q.getSettings(env.DB, chat.id);

  // Real-time anti-treason on manual bans/kicks done directly in Telegram UI!
  if (newStatus === 'kicked' && oldStatus !== 'kicked') {
    await q.logAction(env.DB, chat.id, actor.id, 'ban', targetId, 'via chat_member');
    await checkTreason(env, api, settings, chat.id, actor.id, displayName(actor), isChannel);
    return;
  }

  // Detect unauthorized promote/demote actions.
  if (oldStatus !== 'administrator' && newStatus === 'administrator') {
    await handleUnauthorizedAdminChange(
      env,
      api,
      settings,
      chat.id,
      actor.id,
      displayName(actor),
      targetId,
      'promote',
      isChannel,
    );
  } else if (oldStatus === 'administrator' && newStatus !== 'administrator' && newStatus !== 'creator') {
    await handleUnauthorizedAdminChange(
      env,
      api,
      settings,
      chat.id,
      actor.id,
      displayName(actor),
      targetId,
      'demote',
      isChannel,
    );
  }
}

async function handleChannelPost(
  env: Env,
  api: TelegramApi,
  post: Message,
  isEdit: boolean,
): Promise<void> {
  const chat = post.chat;
  if (chat.type !== 'channel') return;
  if (!(await q.isAllowedGroup(env.DB, chat.id))) return;

  await q.ensureGroup(env.DB, chat.id, chat.title ?? null, 'channel', chat.username ?? null);
  const now = Math.floor(Date.now() / 1000);

  if (!isEdit) {
    await q.bumpStat(env.DB, chat.id, 0, now);
    return;
  }

  // Channel post edit monitoring (Telegram Bot API does not expose which admin edited/deleted channel posts).
  await q.logAction(env.DB, chat.id, 0, 'channel_edit', post.message_id, null, now);
  const settings = await q.getSettings(env.DB, chat.id);
  if (settings.treason_edit_limit > 0) {
    const edits = await q.countRecentActionsByType(
      env.DB,
      chat.id,
      'channel_edit',
      now - settings.treason_window,
    );
    if (edits >= settings.treason_edit_limit) {
      const ownerId = getOwnerId(env);
      if (ownerId) {
        await api.sendMessage(
          ownerId,
          `⚠️ <b>Channel Alert: ${escapeHtml(chat.title ?? String(chat.id))}</b>\n` +
            `<b>${edits}</b> post edits were recorded in the last ${settings.treason_window}s. Please check the channel's Recent Actions.`,
        );
      }
    }
  }
}

async function handleNewMembers(
  env: Env,
  api: TelegramApi,
  msg: Message,
  settings: GroupSettings,
  bot: BotIdentity | null,
): Promise<void> {
  const chatId = msg.chat.id;
  const adder = msg.from;

  if (settings.anti_bot) {
    let adderRole: Role | null = null;
    for (const user of msg.new_chat_members ?? []) {
      await q.upsertKnownUser(env.DB, user);
      if (!user.is_bot) continue;
      if (bot && user.id === bot.id) continue;
      if (SYSTEM_BOT_IDS.has(user.id)) continue;
      if (adderRole === null && adder) {
        adderRole = await getRole(env, api, chatId, adder.id, adder.username);
      }
      if (!adderRole || !hasRole(adderRole, 'admin')) {
        await api.banChatMember(chatId, user.id);
        await api.unbanChatMember(chatId, user.id);
      }
    }
  }

  await sendWelcome(env, api, msg, settings);
}

async function moderate(
  env: Env,
  api: TelegramApi,
  msg: Message,
  settings: GroupSettings,
  from: TelegramUser,
  isEdit: boolean,
): Promise<void> {
  const chatId = msg.chat.id;
  const text = getMessageText(msg).trim();
  const now = Math.floor(Date.now() / 1000);

  if (!isEdit && !settings.lock_all && text) {
    const autoReply = await q.findAutoReply(env.DB, chatId, text.toLowerCase());
    if (autoReply) {
      await api.sendMessage(chatId, escapeHtml(autoReply), { reply_to_message_id: msg.message_id });
    }
  }

  const role = await getRole(env, api, chatId, from.id, from.username);
  if (hasRole(role, 'moderator') || (await isTelegramAdmin(api, chatId, from.id))) return;

  // Full group lockdown deletes everything immediately without spamming warns.
  if (settings.lock_all) {
    await api.deleteMessage(chatId, msg.message_id);
    return;
  }

  if (!isEdit && settings.anti_flood) {
    const count = await q.trackFlood(env.DB, chatId, from.id, now, settings.flood_window);
    if (count > settings.flood_limit) {
      await api.deleteMessage(chatId, msg.message_id);
      await applyWarn(
        env,
        api,
        settings,
        chatId,
        from.id,
        displayName(from),
        `Sent ${count} messages in ${settings.flood_window}s (Flood)`,
        0,
      );
      return;
    }
  }

  if (!isEdit && settings.anti_duplicate && text.length >= 3) {
    const streak = await q.trackDuplicate(env.DB, chatId, from.id, text, now);
    if (streak >= 3) {
      await api.deleteMessage(chatId, msg.message_id);
      if (settings.lock_warn) {
        await applyWarn(env, api, settings, chatId, from.id, displayName(from), 'Sending duplicate messages', 0);
      }
      return;
    }
  }

  let violation: string | null = null;
  let isLockViolation = false;
  if (settings.anti_link && hasLink(msg)) {
    violation = 'Links are not allowed';
  } else if (settings.anti_forward && isForwarded(msg)) {
    violation = 'Forwarded messages are not allowed';
  } else {
    violation = lockedContentReason(msg, settings);
    if (violation) {
      isLockViolation = true;
    } else if (text) {
      const filters = await q.listFilters(env.DB, chatId);
      const lower = text.toLowerCase();
      const bad = filters.find((w) => lower.includes(w.word));
      if (bad) violation = `Used banned word "${bad.word}"`;
    }
  }

  if (violation) {
    await api.deleteMessage(chatId, msg.message_id);
    if (!isLockViolation || settings.lock_warn) {
      await applyWarn(env, api, settings, chatId, from.id, displayName(from), violation, 0);
    }
  }
}

async function dispatch(ctx: Ctx): Promise<void> {
  switch (ctx.command) {
    case 'start':
    case 'help':
      await toolsCmd.help(ctx);
      break;
    case 'id':
      await toolsCmd.idCommand(ctx);
      break;
    case 'info':
      await toolsCmd.info(ctx);
      break;
    case 'report':
      await toolsCmd.report(ctx);
      break;
    case 'stats':
      await toolsCmd.stats(ctx);
      break;
    case 'rules':
      await toolsCmd.rules(ctx);
      break;
    case 'poll':
      await toolsCmd.poll(ctx);
      break;
    case 'remind':
      await toolsCmd.remind(ctx);
      break;
    case 'repeat':
      await toolsCmd.repeat(ctx);
      break;
    case 'schedules':
      await toolsCmd.schedules(ctx);
      break;
    case 'delschedule':
      await toolsCmd.delSchedule(ctx);
      break;
    case 'pin':
      await toolsCmd.pin(ctx);
      break;
    case 'unpin':
      await adminCmd.unpin(ctx);
      break;
    case 'unpinall':
      await adminCmd.unpinAll(ctx);
      break;
    case 'purge':
      await adminCmd.purge(ctx);
      break;
    case 'del':
      await adminCmd.delMessage(ctx);
      break;
    case 'logs':
      await adminCmd.logs(ctx);
      break;
    case 'mute':
      await adminCmd.mute(ctx);
      break;
    case 'unmute':
      await adminCmd.unmute(ctx);
      break;
    case 'mutelist':
      await adminCmd.muteList(ctx);
      break;
    case 'ban':
      await adminCmd.ban(ctx);
      break;
    case 'tban':
      await adminCmd.tban(ctx);
      break;
    case 'unban':
      await adminCmd.unban(ctx);
      break;
    case 'kick':
      await adminCmd.kick(ctx);
      break;
    case 'promote':
      await adminCmd.promote(ctx);
      break;
    case 'demote':
      await adminCmd.demote(ctx);
      break;
    case 'setadmin':
      await adminCmd.setAdmin(ctx);
      break;
    case 'deladmin':
      await adminCmd.delAdmin(ctx);
      break;
    case 'botadmins':
      await adminCmd.listAdmins(ctx);
      break;
    case 'warn':
      await warnsCmd.warn(ctx);
      break;
    case 'warns':
      await warnsCmd.warns(ctx);
      break;
    case 'unwarn':
      await warnsCmd.unwarn(ctx);
      break;
    case 'clearwarns':
      await warnsCmd.clearWarnsCmd(ctx);
      break;
    case 'lock':
      await modCmd.lock(ctx);
      break;
    case 'unlock':
      await modCmd.unlock(ctx);
      break;
    case 'locks':
      await modCmd.locks(ctx);
      break;
    case 'nightmode':
      await modCmd.nightmode(ctx);
      break;
    case 'filter':
      await modCmd.addFilterWord(ctx);
      break;
    case 'unfilter':
      await modCmd.removeFilterWord(ctx);
      break;
    case 'filters':
      await modCmd.filters(ctx);
      break;
    case 'setreply':
      await modCmd.setAutoReply(ctx);
      break;
    case 'delreply':
      await modCmd.delAutoReply(ctx);
      break;
    case 'replies':
      await modCmd.replies(ctx);
      break;
    case 'settings':
    case 'panel':
      await settingsCmd.show(ctx);
      break;
    case 'set':
      await settingsCmd.set(ctx);
      break;
    case 'welcome':
      await settingsCmd.setWelcomeText(ctx);
      break;
    case 'goodbye':
      await settingsCmd.setGoodbyeText(ctx);
      break;
    case 'setrules':
      await settingsCmd.setRules(ctx);
      break;
    case 'manage':
    case 'channels':
      if (!isOwner(ctx.env, ctx.from)) {
        await ctx.api.sendMessage(ctx.chatId, noPermission(), { reply_to_message_id: ctx.msg.message_id });
        break;
      }
      await ctx.api.sendMessage(
        ctx.chatId,
        '🔒 To protect the privacy of your other groups and channels, multi-chat management (<code>/manage</code> and <code>/channels</code>) is only available in private chat.\n' +
          'To manage this group, use: <code>/settings</code>',
        { reply_to_message_id: ctx.msg.message_id },
      );
      break;
    case 'chat':
      await aiCmd.chatCommand(ctx.env, ctx.api, ctx.msg, ctx.from, ctx.args, ctx.settings);
      break;
    case 'stt':
    case 'voice':
      await aiCmd.sttCommand(ctx.env, ctx.api, ctx.msg, ctx.from, ctx.settings);
      break;
    case 'summary':
    case 'summery':
    case 'sum':
      await aiCmd.summaryCommand(ctx.env, ctx.api, ctx.msg, ctx.from, ctx.args, ctx.settings);
      break;
    case 'aiallow':
      await aiCmd.aiAllowCommand(ctx.env, ctx.api, ctx.msg, ctx.from, ctx.args);
      break;
    case 'aideny':
      await aiCmd.aiDenyCommand(ctx.env, ctx.api, ctx.msg, ctx.from, ctx.args);
      break;
    case 'aiusers':
      if (ctx.msg.chat.type !== 'private') {
        await ctx.api.sendMessage(ctx.chatId, '🔒 The AI allowlist is only shown in private chat with the bot.', {
          reply_to_message_id: ctx.msg.message_id,
        });
        break;
      }
      await aiCmd.aiUsersCommand(ctx.env, ctx.api, ctx.chatId, ctx.from, ctx.msg.message_id);
      break;
    case 'allowgroup':
      await ownerCmd.allowGroupCommand(ctx.env, ctx.api, ctx.chatId, ctx.msg, ctx.args);
      break;
    case 'disallowgroup':
      await ownerCmd.disallowGroupCommand(ctx.env, ctx.api, ctx.chatId, ctx.msg, ctx.args);
      break;
    case 'allowedgroups':
      await ownerCmd.allowedGroupsCommand(ctx.env, ctx.api, ctx.chatId, ctx.msg);
      break;
    default:
      break;
  }
}
