import type { Env } from '../config';
import { isOwner } from '../config';
import type { TelegramApi } from '../telegram/api';
import type { Message } from '../telegram/types';
import { allowGroup, disallowGroup, ensureGroup, listManagedChats } from '../db/queries';
import { escapeHtml, noPermission } from '../utils/texts';

async function reply(api: TelegramApi, msg: Message, text: string): Promise<void> {
  await api.sendMessage(msg.chat.id, text, { reply_to_message_id: msg.message_id });
}

async function resolveChatTarget(
  api: TelegramApi,
  rawArgs: string,
): Promise<{ id: number; title: string | null; type: string; username: string | null } | null> {
  const raw = rawArgs.trim();
  if (/^-?\d+$/.test(raw)) {
    const id = Number(raw);
    if (!Number.isSafeInteger(id) || id === 0) return null;
    const chat = await api.getChat(id);
    return {
      id,
      title: chat?.title ?? null,
      type: chat?.type ?? 'supergroup',
      username: chat?.username ?? null,
    };
  }
  if (/^@?[a-zA-Z0-9_]{4,}$/.test(raw)) {
    const handle = raw.startsWith('@') ? raw : `@${raw}`;
    const chat = await api.getChat(handle);
    if (!chat) return null;
    return {
      id: chat.id,
      title: chat.title ?? null,
      type: chat.type,
      username: chat.username ?? null,
    };
  }
  return null;
}

export async function allowGroupCommand(
  env: Env,
  api: TelegramApi,
  chatId: number,
  msg: Message,
  args: string,
): Promise<void> {
  if (!msg.from || !isOwner(env, msg.from)) {
    await reply(api, msg, noPermission());
    return;
  }
  let targetId: number;
  let title: string | null = null;
  let chatType = 'supergroup';
  let username: string | null = null;

  if (args.trim()) {
    if (msg.chat.type !== 'private') {
      await reply(api, msg, '⛔️ Inside a group you can only authorize the current group (<code>/allowgroup</code>). Manage other groups from private chat.');
      return;
    }
    const resolved = await resolveChatTarget(api, args);
    if (!resolved) {
      await reply(api, msg, '❌ Group/channel not found. Provide a valid numeric ID or <code>@username</code>.');
      return;
    }
    targetId = resolved.id;
    title = resolved.title;
    chatType = resolved.type;
    username = resolved.username;
  } else {
    if (msg.chat.type !== 'group' && msg.chat.type !== 'supergroup') {
      await reply(api, msg, 'In private chat, provide an ID or @username: <code>/allowgroup &lt;id or @username&gt;</code>');
      return;
    }
    targetId = chatId;
    title = msg.chat.title ?? null;
    chatType = msg.chat.type;
    username = msg.chat.username ?? null;
  }
  await allowGroup(env.DB, targetId, title);
  await ensureGroup(env.DB, targetId, title, chatType, username);
  const label = chatType === 'channel' ? 'Channel' : 'Group';
  await reply(
    api,
    msg,
    `Yes, my lord. By your command, this ${label.toLowerCase()} ${title ? `<b>${escapeHtml(title)}</b> ` : ''}(<code>${targetId}</code>) is now authorized.\n` +
      `Manage from private chat with <code>/manage</code>.`,
  );
}

export async function disallowGroupCommand(
  env: Env,
  api: TelegramApi,
  chatId: number,
  msg: Message,
  args: string,
): Promise<void> {
  if (!msg.from || !isOwner(env, msg.from)) {
    await reply(api, msg, noPermission());
    return;
  }
  let targetId: number;
  if (args.trim()) {
    if (msg.chat.type !== 'private') {
      await reply(api, msg, '⛔️ Inside a group you can only remove the current group (<code>/disallowgroup</code>). Manage other groups from private chat.');
      return;
    }
    const resolved = await resolveChatTarget(api, args);
    if (!resolved) {
      await reply(api, msg, 'Usage: <code>/disallowgroup [id or @username]</code>');
      return;
    }
    targetId = resolved.id;
  } else {
    if (msg.chat.type !== 'group' && msg.chat.type !== 'supergroup') {
      await reply(api, msg, 'In private chat, provide an ID or @username: <code>/disallowgroup &lt;id or @username&gt;</code>');
      return;
    }
    targetId = chatId;
  }
  await disallowGroup(env.DB, targetId);
  await reply(api, msg, `✅ <code>${targetId}</code> removed from authorized chats.`);
}

export async function allowedGroupsCommand(
  env: Env,
  api: TelegramApi,
  _chatId: number,
  msg: Message,
): Promise<void> {
  if (!msg.from || !isOwner(env, msg.from)) {
    await reply(api, msg, noPermission());
    return;
  }
  if (msg.chat.type !== 'private') {
    await reply(api, msg, '🔒 To protect the privacy of your other groups and channels, this command only works in private chat.');
    return;
  }
  const rows = await listManagedChats(env.DB);
  if (!rows.length) {
    await reply(api, msg, 'No groups or channels authorized yet. Use /allowgroup to add one.');
    return;
  }
  const lines = rows.map((r) => {
    const icon = r.chat_type === 'channel' ? '📢' : '👥';
    const title = r.title ? escapeHtml(r.title) : 'Unnamed';
    return `${icon} ${title} — <code>${r.chat_id}</code>`;
  });
  await reply(api, msg, `<b>Authorized chats (${rows.length}):</b>\n${lines.join('\n')}\n\nInline panel: /manage`);
}
