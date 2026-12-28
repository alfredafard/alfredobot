import type { ChatMember, ChatPermissions, InlineKeyboardMarkup, Message, TelegramChat, TelegramFile, TelegramUser } from './types';

export interface AdminRights {
  is_anonymous?: boolean;
  can_manage_chat?: boolean;
  can_delete_messages?: boolean;
  can_manage_video_chats?: boolean;
  can_restrict_members?: boolean;
  can_promote_members?: boolean;
  can_change_info?: boolean;
  can_invite_users?: boolean;
  can_post_messages?: boolean;
  can_edit_messages?: boolean;
  can_post_stories?: boolean;
  can_edit_stories?: boolean;
  can_delete_stories?: boolean;
  can_pin_messages?: boolean;
  can_manage_topics?: boolean;
}

export const LOCKED_CHAT_PERMISSIONS: ChatPermissions = {
  can_send_messages: false,
  can_send_audios: false,
  can_send_documents: false,
  can_send_photos: false,
  can_send_videos: false,
  can_send_video_notes: false,
  can_send_voice_notes: false,
  can_send_polls: false,
  can_send_other_messages: false,
  can_add_web_page_previews: false,
  can_change_info: false,
  can_invite_users: false,
  can_pin_messages: false,
};

export const DEFAULT_RESTORE_PERMISSIONS: ChatPermissions = {
  can_send_messages: true,
  can_send_audios: true,
  can_send_documents: true,
  can_send_photos: true,
  can_send_videos: true,
  can_send_video_notes: true,
  can_send_voice_notes: true,
  can_send_polls: true,
  can_send_other_messages: true,
  can_add_web_page_previews: true,
  can_change_info: false,
  can_invite_users: false,
  can_pin_messages: false,
};

const DEFAULT_PROMOTE_RIGHTS: AdminRights = {
  can_manage_chat: true,
  can_delete_messages: true,
  can_restrict_members: true,
  can_invite_users: true,
  can_pin_messages: true,
  can_manage_video_chats: true,
};

const DEMOTE_RIGHTS: AdminRights = {
  is_anonymous: false,
  can_manage_chat: false,
  can_delete_messages: false,
  can_manage_video_chats: false,
  can_restrict_members: false,
  can_promote_members: false,
  can_change_info: false,
  can_invite_users: false,
  can_post_messages: false,
  can_edit_messages: false,
  can_post_stories: false,
  can_edit_stories: false,
  can_delete_stories: false,
  can_pin_messages: false,
  can_manage_topics: false,
};

export class TelegramApi {
  private ownerGreeting: { chatId: number; prefix: string } | null = null;

  constructor(private readonly token: string) {}

  setOwnerGreeting(chatId: number, prefix: string): void {
    this.ownerGreeting = { chatId, prefix };
  }

  private applyGreeting(chatId: number, text: string): string {
    if (!this.ownerGreeting || this.ownerGreeting.chatId !== chatId) return text;
    if (
      text.startsWith(this.ownerGreeting.prefix.trim()) ||
      text.startsWith('Yes, my lord')
    ) {
      return text;
    }
    return `${this.ownerGreeting.prefix}${text}`;
  }

  async call<T = unknown>(method: string, params: Record<string, unknown> = {}): Promise<T | null> {
    try {
      const res = await fetch(`https://api.telegram.org/bot${this.token}/${method}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(params),
      });
      const data = (await res.json()) as { ok: boolean; result?: T; description?: string };
      if (!data.ok) {
        console.error(`Telegram ${method}: ${data.description ?? 'unknown error'}`);
        return null;
      }
      return data.result ?? null;
    } catch (error) {
      console.error(`Telegram ${method}: ${String(error)}`);
      return null;
    }
  }

  getMe(): Promise<TelegramUser | null> {
    return this.call<TelegramUser>('getMe');
  }

  sendMessage(chatId: number, text: string, extra: Record<string, unknown> = {}): Promise<Message | null> {
    const finalText = this.applyGreeting(chatId, text);
    return this.call<Message>('sendMessage', { chat_id: chatId, text: finalText, parse_mode: 'HTML', ...extra });
  }

  sendChatAction(chatId: number, action: 'typing' | 'record_voice' | 'upload_document' = 'typing') {
    return this.call('sendChatAction', { chat_id: chatId, action });
  }

  editMessageText(
    chatId: number,
    messageId: number,
    text: string,
    replyMarkup?: InlineKeyboardMarkup,
    extra: Record<string, unknown> = {},
  ) {
    const params: Record<string, unknown> = {
      chat_id: chatId,
      message_id: messageId,
      text,
      parse_mode: 'HTML',
      ...extra,
    };
    if (replyMarkup) params.reply_markup = replyMarkup;
    return this.call('editMessageText', params);
  }

  answerCallbackQuery(callbackQueryId: string, text?: string, showAlert = false) {
    const params: Record<string, unknown> = { callback_query_id: callbackQueryId };
    if (text) params.text = text;
    if (showAlert) params.show_alert = true;
    return this.call('answerCallbackQuery', params);
  }

  deleteMessage(chatId: number, messageId: number) {
    return this.call('deleteMessage', { chat_id: chatId, message_id: messageId });
  }

  deleteMessages(chatId: number, messageIds: number[]) {
    if (!messageIds.length) return Promise.resolve(true);
    return this.call('deleteMessages', { chat_id: chatId, message_ids: messageIds });
  }

  banChatMember(chatId: number, userId: number, untilDate?: number) {
    const params: Record<string, unknown> = { chat_id: chatId, user_id: userId };
    if (untilDate && untilDate > 0) params.until_date = untilDate;
    return this.call('banChatMember', params);
  }

  unbanChatMember(chatId: number, userId: number) {
    return this.call('unbanChatMember', { chat_id: chatId, user_id: userId, only_if_banned: true });
  }

  restrictChatMember(chatId: number, userId: number, untilDate?: number) {
    const params: Record<string, unknown> = {
      chat_id: chatId,
      user_id: userId,
      permissions: LOCKED_CHAT_PERMISSIONS,
      use_independent_chat_permissions: true,
    };
    if (untilDate && untilDate > 0) params.until_date = untilDate;
    return this.call('restrictChatMember', params);
  }

  restoreChatMember(chatId: number, userId: number, permissions?: ChatPermissions) {
    return this.call('restrictChatMember', {
      chat_id: chatId,
      user_id: userId,
      permissions: permissions ?? DEFAULT_RESTORE_PERMISSIONS,
      use_independent_chat_permissions: true,
    });
  }

  setChatPermissions(chatId: number, permissions: ChatPermissions) {
    return this.call('setChatPermissions', {
      chat_id: chatId,
      permissions,
      use_independent_chat_permissions: true,
    });
  }

  promoteChatMember(chatId: number, userId: number, rights: AdminRights = DEFAULT_PROMOTE_RIGHTS) {
    return this.call('promoteChatMember', {
      chat_id: chatId,
      user_id: userId,
      ...rights,
    });
  }

  demoteChatMember(chatId: number, userId: number) {
    // Telegram Bot API has no demoteChatMember method; demote by revoking all admin rights.
    return this.call('promoteChatMember', {
      chat_id: chatId,
      user_id: userId,
      ...DEMOTE_RIGHTS,
    });
  }

  getChat(chatId: number | string) {
    return this.call<TelegramChat>('getChat', { chat_id: chatId });
  }

  leaveChat(chatId: number) {
    return this.call<boolean>('leaveChat', { chat_id: chatId });
  }

  getChatAdministrators(chatId: number) {
    return this.call<ChatMember[]>('getChatAdministrators', { chat_id: chatId });
  }

  getChatMember(chatId: number, userId: number) {
    return this.call<ChatMember>('getChatMember', { chat_id: chatId, user_id: userId });
  }

  getChatMemberCount(chatId: number) {
    return this.call<number>('getChatMemberCount', { chat_id: chatId });
  }

  sendPoll(chatId: number, question: string, options: string[]) {
    return this.call('sendPoll', { chat_id: chatId, question, options, is_anonymous: true });
  }

  pinChatMessage(chatId: number, messageId: number) {
    return this.call('pinChatMessage', { chat_id: chatId, message_id: messageId, disable_notification: true });
  }

  unpinChatMessage(chatId: number, messageId?: number) {
    const params: Record<string, unknown> = { chat_id: chatId };
    if (messageId) params.message_id = messageId;
    return this.call('unpinChatMessage', params);
  }

  unpinAllChatMessages(chatId: number) {
    return this.call('unpinAllChatMessages', { chat_id: chatId });
  }

  getFile(fileId: string): Promise<TelegramFile | null> {
    return this.call<TelegramFile>('getFile', { file_id: fileId });
  }

  async downloadFile(filePath: string): Promise<Uint8Array | null> {
    try {
      const res = await fetch(`https://api.telegram.org/file/bot${this.token}/${filePath}`);
      if (!res.ok) {
        console.error(`Telegram downloadFile HTTP ${res.status}`);
        return null;
      }
      const buf = await res.arrayBuffer();
      return new Uint8Array(buf);
    } catch (error) {
      console.error(`Telegram downloadFile: ${String(error)}`);
      return null;
    }
  }
}
