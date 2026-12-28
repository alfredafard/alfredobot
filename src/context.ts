import type { Env } from './config';
import { isOwner } from './config';
import type { GroupSettings } from './db/queries';
import type { TelegramApi } from './telegram/api';
import type { Message, TelegramUser } from './telegram/types';
import { getRole, hasRole, isGroupAdmin, type RequiredRole, type Role } from './services/permissions';
import { displayName, noPermission } from './utils/texts';

export interface Ctx {
  env: Env;
  api: TelegramApi;
  msg: Message;
  chatId: number;
  from: TelegramUser;
  settings: GroupSettings;
  role: Role;
  command: string;
  args: string;
  targetId: number | null;
  rest: string;
  botId: number | null;
}

export async function requireRole(ctx: Ctx, required: RequiredRole): Promise<boolean> {
  if (!hasRole(ctx.role, required)) {
    await ctx.api.sendMessage(ctx.chatId, noPermission(), { reply_to_message_id: ctx.msg.message_id });
    return false;
  }
  return true;
}

export function targetDisplay(ctx: Ctx, targetId: number): string {
  const replyFrom = ctx.msg.reply_to_message?.from;
  if (replyFrom && replyFrom.id === targetId) return displayName(replyFrom);
  const mentionEntity = ctx.msg.entities?.find((e) => e.type === 'text_mention' && e.user?.id === targetId);
  if (mentionEntity?.user) return displayName(mentionEntity.user);
  return 'User';
}

function findTargetUsername(ctx: Ctx, targetId: number): string | undefined {
  const replyFrom = ctx.msg.reply_to_message?.from;
  if (replyFrom && replyFrom.id === targetId) return replyFrom.username;
  const mentionEntity = ctx.msg.entities?.find((e) => e.type === 'text_mention' && e.user?.id === targetId);
  return mentionEntity?.user?.username;
}

export async function canActOnTarget(ctx: Ctx, targetId: number): Promise<boolean> {
  if (targetId === ctx.from.id) {
    await ctx.api.sendMessage(ctx.chatId, '❌ You cannot run this command on yourself.', {
      reply_to_message_id: ctx.msg.message_id,
    });
    return false;
  }
  if (isOwner(ctx.env, { id: targetId, username: findTargetUsername(ctx, targetId) })) {
    await ctx.api.sendMessage(ctx.chatId, '❌ You cannot run this command on the bot owner.', {
      reply_to_message_id: ctx.msg.message_id,
    });
    return false;
  }
  if (ctx.role !== 'owner') {
    const targetRole = await getRole(ctx.env, ctx.api, ctx.chatId, targetId);
    if (isGroupAdmin(targetRole)) {
      await ctx.api.sendMessage(ctx.chatId, '❌ You cannot run this command on an admin.', {
        reply_to_message_id: ctx.msg.message_id,
      });
      return false;
    }
  }
  return true;
}
