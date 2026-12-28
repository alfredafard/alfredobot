import { getOwnerGreeting, isOwner, type Env } from '../config';
import {
  addAiAllowedUser,
  getKnownUserByUsername,
  isAiAllowedUser,
  listAiAllowedUsers,
  listRecentMessages,
  removeAiAllowedUser,
  upsertKnownUser,
  type GroupSettings,
} from '../db/queries';
import { chatWithAi, summarizeText, transcribeAudio } from '../services/gemini';
import { getRole, hasRole } from '../services/permissions';
import type { TelegramApi } from '../telegram/api';
import type { Message, TelegramUser } from '../telegram/types';
import { escapeHtml, mention, noPermission } from '../utils/texts';

const MAX_TELEGRAM_AUDIO_BYTES = 8 * 1024 * 1024;

export async function canUseAi(
  env: Env,
  api: TelegramApi,
  from: TelegramUser,
  chatId: number,
  settings: GroupSettings | null,
  feature: 'stt' | 'summary' | 'chat',
): Promise<{ allowed: boolean; reason?: string }> {
  if (isOwner(env, from)) return { allowed: true };

  if (settings) {
    if (feature === 'stt' && !settings.ai_stt_enabled) {
      return { allowed: false, reason: '⛔️ Voice transcription is disabled in this group.' };
    }
    if (feature === 'summary' && !settings.ai_summary_enabled) {
      return { allowed: false, reason: '⛔️ Summarization is disabled in this group.' };
    }
    if (settings.ai_allowed_mode === 'off') {
      return { allowed: false, reason: '⛔️ AI features are disabled in this group.' };
    }
    if (settings.ai_allowed_mode === 'admins') {
      const role = await getRole(env, api, chatId, from.id, from.username);
      if (hasRole(role, 'admin')) return { allowed: true };
    }
  }

  const inAllowlist = await isAiAllowedUser(env.DB, from.id);
  if (inAllowlist) return { allowed: true };
  return { allowed: false, reason: '⛔️ You are not authorized to use AI features.' };
}

function extractAudio(msg: Message): { fileId: string; mimeType: string; fileSize?: number } | null {
  if (msg.voice) {
    return {
      fileId: msg.voice.file_id,
      mimeType: msg.voice.mime_type || 'audio/ogg',
      fileSize: msg.voice.file_size,
    };
  }
  if (msg.video_note) {
    return {
      fileId: msg.video_note.file_id,
      mimeType: 'video/mp4',
      fileSize: msg.video_note.file_size,
    };
  }
  if (msg.audio) {
    return {
      fileId: msg.audio.file_id,
      mimeType: msg.audio.mime_type || 'audio/mp3',
      fileSize: msg.audio.file_size,
    };
  }
  return null;
}

async function replyOrEdit(
  api: TelegramApi,
  chatId: number,
  thinkingMsgId: number | null,
  text: string,
  replyToMessageId: number,
  prefix = '',
): Promise<void> {
  const finalText = prefix && !text.startsWith(prefix.trim()) ? `${prefix}${text}` : text;
  if (thinkingMsgId !== null) {
    const edited = await api.editMessageText(chatId, thinkingMsgId, finalText);
    if (edited !== null) return;
  }
  await api.sendMessage(chatId, text, { reply_to_message_id: replyToMessageId });
}

export async function transcribeVoiceMessage(
  env: Env,
  api: TelegramApi,
  chatId: number,
  targetMsg: Message,
  replyToMessageId: number,
  callerIsOwner = false,
  language = 'fa',
): Promise<void> {
  const audio = extractAudio(targetMsg);
  if (!audio) {
    await api.sendMessage(
      chatId,
      'Reply to a voice message, audio file, or video note with <code>/stt</code>.',
      { reply_to_message_id: replyToMessageId },
    );
    return;
  }
  if (audio.fileSize && audio.fileSize > MAX_TELEGRAM_AUDIO_BYTES) {
    await api.sendMessage(chatId, '❌ Audio file exceeds the 8 MB limit.', {
      reply_to_message_id: replyToMessageId,
    });
    return;
  }

  await api.sendChatAction(chatId, 'typing');
  const thinking = await api.sendMessage(chatId, '⏳ Listening and transcribing...', {
    reply_to_message_id: targetMsg.message_id,
  });
  const thinkingId = thinking?.message_id ?? null;
  const ownerPrefix = callerIsOwner ? getOwnerGreeting(env) : '';

  const fileInfo = await api.getFile(audio.fileId);
  if (!fileInfo?.file_path) {
    await replyOrEdit(api, chatId, thinkingId, '❌ Failed to retrieve audio file info from Telegram.', replyToMessageId, ownerPrefix);
    return;
  }
  const bytes = await api.downloadFile(fileInfo.file_path);
  if (!bytes) {
    await replyOrEdit(api, chatId, thinkingId, '❌ Failed to download audio file.', replyToMessageId, ownerPrefix);
    return;
  }
  const result = await transcribeAudio(env, bytes, audio.mimeType, language);
  if (!result.ok) {
    await replyOrEdit(api, chatId, thinkingId, `❌ ${escapeHtml(result.error)}`, replyToMessageId, ownerPrefix);
    return;
  }
  const body = result.text.slice(0, 3900);
  await replyOrEdit(api, chatId, thinkingId, `🎙 <b>Transcript:</b>\n${escapeHtml(body)}`, targetMsg.message_id, ownerPrefix);
}

export async function sttCommand(
  env: Env,
  api: TelegramApi,
  msg: Message,
  from: TelegramUser,
  settings: GroupSettings | null,
): Promise<void> {
  const perm = await canUseAi(env, api, from, msg.chat.id, settings, 'stt');
  if (!perm.allowed) {
    await api.sendMessage(msg.chat.id, perm.reason ?? noPermission(), { reply_to_message_id: msg.message_id });
    return;
  }
  const target = msg.reply_to_message ?? msg;
  const language = settings?.ai_language || 'fa';
  await transcribeVoiceMessage(env, api, msg.chat.id, target, msg.message_id, isOwner(env, from), language);
}

export async function summaryCommand(
  env: Env,
  api: TelegramApi,
  msg: Message,
  from: TelegramUser,
  args: string,
  settings: GroupSettings | null,
): Promise<void> {
  const perm = await canUseAi(env, api, from, msg.chat.id, settings, 'summary');
  if (!perm.allowed) {
    await api.sendMessage(msg.chat.id, perm.reason ?? noPermission(), { reply_to_message_id: msg.message_id });
    return;
  }

  const ownerPrefix = isOwner(env, from) ? getOwnerGreeting(env) : '';
  const language = settings?.ai_language || 'fa';
  const replyMsg = msg.reply_to_message;
  if (replyMsg) {
    const text = (replyMsg.text ?? replyMsg.caption ?? '').trim();
    if (!text) {
      await api.sendMessage(msg.chat.id, '❌ The replied message has no text.', { reply_to_message_id: msg.message_id });
      return;
    }
    await api.sendChatAction(msg.chat.id, 'typing');
    const thinking = await api.sendMessage(msg.chat.id, '⏳ Thinking and summarizing...', {
      reply_to_message_id: msg.message_id,
    });
    const thinkingId = thinking?.message_id ?? null;
    const res = await summarizeText(env, text, true, language);
    if (!res.ok) {
      await replyOrEdit(api, msg.chat.id, thinkingId, `❌ ${escapeHtml(res.error)}`, msg.message_id, ownerPrefix);
      return;
    }
    await replyOrEdit(
      api,
      msg.chat.id,
      thinkingId,
      `📝 <b>Summary:</b>\n${escapeHtml(res.text.slice(0, 3900))}`,
      msg.message_id,
      ownerPrefix,
    );
    return;
  }

  if (msg.chat.type === 'private') {
    await api.sendMessage(
      msg.chat.id,
      'Reply to a long message with <code>/summary</code>, or use <code>/summary 50</code> inside a group.',
      { reply_to_message_id: msg.message_id },
    );
    return;
  }

  const requested = Number(args.trim());
  const limit = Number.isInteger(requested) && requested > 0 ? Math.min(200, requested) : 50;
  const rows = await listRecentMessages(env.DB, msg.chat.id, limit);
  if (rows.length < 3) {
    await api.sendMessage(
      msg.chat.id,
      'Not enough recent messages recorded yet. Wait for more messages or reply to a specific message.',
      { reply_to_message_id: msg.message_id },
    );
    return;
  }
  await api.sendChatAction(msg.chat.id, 'typing');
  const thinking = await api.sendMessage(msg.chat.id, `⏳ Thinking and summarizing the last ${rows.length} messages...`, {
    reply_to_message_id: msg.message_id,
  });
  const thinkingId = thinking?.message_id ?? null;
  const transcript = rows.map((r) => `${r.sender_name || 'User'}: ${r.text}`).join('\n');
  const res = await summarizeText(env, transcript, false, language);
  if (!res.ok) {
    await replyOrEdit(api, msg.chat.id, thinkingId, `❌ ${escapeHtml(res.error)}`, msg.message_id, ownerPrefix);
    return;
  }
  await replyOrEdit(
    api,
    msg.chat.id,
    thinkingId,
    `📝 <b>Summary of last ${rows.length} messages:</b>\n${escapeHtml(res.text.slice(0, 3900))}`,
    msg.message_id,
    ownerPrefix,
  );
}

export async function chatCommand(
  env: Env,
  api: TelegramApi,
  msg: Message,
  from: TelegramUser,
  args: string,
  settings: GroupSettings | null,
): Promise<void> {
  const perm = await canUseAi(env, api, from, msg.chat.id, settings, 'chat');
  if (!perm.allowed) {
    await api.sendMessage(msg.chat.id, perm.reason ?? noPermission(), { reply_to_message_id: msg.message_id });
    return;
  }
  const prompt = args.trim();
  const replyContext = (msg.reply_to_message?.text ?? msg.reply_to_message?.caption ?? '').trim();
  const photos = msg.reply_to_message?.photo ?? msg.photo;
  const largestPhoto = photos && photos.length > 0 ? photos[photos.length - 1] : null;
  if (!prompt && !replyContext && !largestPhoto) {
    await api.sendMessage(
      msg.chat.id,
      'Usage: <code>/chat &lt;your message&gt;</code> (you can also reply to a text or photo).',
      { reply_to_message_id: msg.message_id },
    );
    return;
  }
  const callerIsOwner = isOwner(env, from);
  const ownerPrefix = callerIsOwner ? getOwnerGreeting(env) : '';
  const replyToId = msg.reply_to_message?.message_id ?? msg.message_id;
  await api.sendChatAction(msg.chat.id, 'typing');
  const thinking = await api.sendMessage(msg.chat.id, '⏳ Thinking...', {
    reply_to_message_id: replyToId,
  });
  const thinkingId = thinking?.message_id ?? null;

  let image: { bytes: Uint8Array; mimeType: string } | undefined;
  if (largestPhoto) {
    if (largestPhoto.file_size && largestPhoto.file_size > MAX_TELEGRAM_AUDIO_BYTES) {
      await replyOrEdit(api, msg.chat.id, thinkingId, '❌ Image exceeds the 8 MB limit.', replyToId, ownerPrefix);
      return;
    }
    const fileInfo = await api.getFile(largestPhoto.file_id);
    if (!fileInfo?.file_path) {
      await replyOrEdit(api, msg.chat.id, thinkingId, '❌ Failed to retrieve image info from Telegram.', replyToId, ownerPrefix);
      return;
    }
    const bytes = await api.downloadFile(fileInfo.file_path);
    if (!bytes) {
      await replyOrEdit(api, msg.chat.id, thinkingId, '❌ Failed to download image.', replyToId, ownerPrefix);
      return;
    }
    image = { bytes, mimeType: 'image/jpeg' };
  }

  const res = await chatWithAi(
    env,
    prompt || (image ? 'Describe and analyze this image.' : 'Respond to or explain this message.'),
    replyContext || undefined,
    callerIsOwner,
    image,
  );
  if (!res.ok) {
    await replyOrEdit(api, msg.chat.id, thinkingId, `❌ ${escapeHtml(res.error)}`, replyToId, ownerPrefix);
    return;
  }
  await replyOrEdit(api, msg.chat.id, thinkingId, escapeHtml(res.text.slice(0, 3900)), replyToId, ownerPrefix);
}

export async function resolveUserInput(
  env: Env,
  msg: Message,
  args: string,
): Promise<{ userId: number; username: string | null; display: string } | null> {
  if (msg.reply_to_message?.from) {
    const u = msg.reply_to_message.from;
    await upsertKnownUser(env.DB, u, true);
    return { userId: u.id, username: u.username ?? null, display: u.username ? `@${u.username}` : u.first_name || 'User' };
  }
  if (msg.forward_origin?.type === 'user' && msg.forward_origin.sender_user) {
    const u = msg.forward_origin.sender_user;
    await upsertKnownUser(env.DB, u, true);
    return { userId: u.id, username: u.username ?? null, display: u.username ? `@${u.username}` : u.first_name || 'User' };
  }
  const mentionEnt = msg.entities?.find((e) => e.type === 'text_mention' && e.user);
  if (mentionEnt?.user) {
    const u = mentionEnt.user;
    await upsertKnownUser(env.DB, u, true);
    return { userId: u.id, username: u.username ?? null, display: u.username ? `@${u.username}` : u.first_name || 'User' };
  }
  const raw = args.trim().split(/\s+/)[0] ?? '';
  if (/^\d+$/.test(raw)) {
    const id = Number(raw);
    if (Number.isSafeInteger(id) && id > 0) {
      return { userId: id, username: null, display: 'User' };
    }
  }
  if (raw.startsWith('@') && raw.length >= 4) {
    const known = await getKnownUserByUsername(env.DB, raw);
    if (known) {
      return {
        userId: known.user_id,
        username: known.username,
        display: known.username ? `@${known.username}` : known.first_name || 'User',
      };
    }
  }
  return null;
}

export async function aiAllowCommand(
  env: Env,
  api: TelegramApi,
  msg: Message,
  from: TelegramUser,
  args: string,
): Promise<void> {
  if (!isOwner(env, from)) {
    await api.sendMessage(msg.chat.id, noPermission(), { reply_to_message_id: msg.message_id });
    return;
  }
  const resolved = await resolveUserInput(env, msg, args);
  if (!resolved) {
    await api.sendMessage(
      msg.chat.id,
      '❌ User not found. Reply to their message, provide a numeric user ID, or pass a seen <code>@username</code>.',
      { reply_to_message_id: msg.message_id },
    );
    return;
  }
  await addAiAllowedUser(env.DB, resolved.userId, resolved.username, from.id);
  await api.sendMessage(
    msg.chat.id,
    `✅ ${mention(resolved.userId, resolved.display)} added to the AI allowlist.`,
    { reply_to_message_id: msg.message_id },
  );
}

export async function aiDenyCommand(
  env: Env,
  api: TelegramApi,
  msg: Message,
  from: TelegramUser,
  args: string,
): Promise<void> {
  if (!isOwner(env, from)) {
    await api.sendMessage(msg.chat.id, noPermission(), { reply_to_message_id: msg.message_id });
    return;
  }
  const resolved = await resolveUserInput(env, msg, args);
  if (!resolved) {
    await api.sendMessage(
      msg.chat.id,
      '❌ User not found. Reply to their message, provide a numeric user ID, or pass a <code>@username</code>.',
      { reply_to_message_id: msg.message_id },
    );
    return;
  }
  await removeAiAllowedUser(env.DB, resolved.userId);
  await api.sendMessage(
    msg.chat.id,
    `✅ Removed AI access for ${mention(resolved.userId, resolved.display)}.`,
    { reply_to_message_id: msg.message_id },
  );
}

export async function aiUsersCommand(
  env: Env,
  api: TelegramApi,
  chatId: number,
  from: TelegramUser,
  replyToMessageId?: number,
): Promise<void> {
  if (!isOwner(env, from)) {
    await api.sendMessage(chatId, noPermission(), { reply_to_message_id: replyToMessageId });
    return;
  }
  const rows = await listAiAllowedUsers(env.DB);
  const buttons = rows.map((r) => [
    {
      text: `❌ ${r.username ? `@${r.username}` : 'User'}`,
      callback_data: `aiu:rm:${r.user_id}`,
    },
  ]);
  buttons.push([{ text: '➕ Add AI User', callback_data: 'aiu:add' }]);

  const text = rows.length
    ? `<b>🤖 AI Allowed Users (${rows.length})</b>\nThe bot owner always has access. Tap a user to remove them:`
    : '<b>🤖 AI allowlist is empty</b>\nCurrently only the bot owner can use /stt and /summary.';
  await api.sendMessage(chatId, text, {
    reply_to_message_id: replyToMessageId,
    reply_markup: { inline_keyboard: buttons },
  });
}
