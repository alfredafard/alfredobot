import type { Env } from '../config';
import type { GroupSettings } from '../db/queries';
import type { TelegramApi } from '../telegram/api';
import type { Message, TelegramUser } from '../telegram/types';
import { DEFAULT_GOODBYE, DEFAULT_WELCOME, displayName, escapeHtml } from '../utils/texts';

function renderTemplate(tpl: string, user: TelegramUser, chatTitle: string, count: number | null): string {
  const name = escapeHtml(displayName(user));
  const mentionLink = `<a href="tg://user?id=${user.id}">${name}</a>`;
  return escapeHtml(tpl)
    .replaceAll('{name}', name)
    .replaceAll('{mention}', mentionLink)
    .replaceAll('{chat}', escapeHtml(chatTitle))
    .replaceAll('{count}', count !== null ? String(count) : '');
}

export async function sendWelcome(
  env: Env,
  api: TelegramApi,
  msg: Message,
  settings: GroupSettings,
): Promise<void> {
  const members = (msg.new_chat_members ?? []).filter((u) => !u.is_bot);
  if (!members.length || !settings.welcome_enabled) return;
  const chatTitle = msg.chat.title ?? '';
  const tpl = settings.welcome_text ?? DEFAULT_WELCOME;
  let count: number | null = null;
  if (tpl.includes('{count}')) count = await api.getChatMemberCount(msg.chat.id);
  for (const user of members) {
    await api.sendMessage(msg.chat.id, renderTemplate(tpl, user, chatTitle, count), {
      reply_to_message_id: msg.message_id,
    });
  }
}

export async function sendGoodbye(
  env: Env,
  api: TelegramApi,
  msg: Message,
  settings: GroupSettings,
): Promise<void> {
  const user = msg.left_chat_member;
  if (!user || user.is_bot || !settings.goodbye_enabled) return;
  const chatTitle = msg.chat.title ?? '';
  const tpl = settings.goodbye_text ?? DEFAULT_GOODBYE;
  let count: number | null = null;
  if (tpl.includes('{count}')) count = await api.getChatMemberCount(msg.chat.id);
  await api.sendMessage(msg.chat.id, renderTemplate(tpl, user, chatTitle, count), {
    reply_to_message_id: msg.message_id,
  });
}
