import type { Message, MessageEntity } from './types';

export interface ParsedCommand {
  command: string;
  raw: string;
  args: string;
}

export function getCommand(msg: Message): ParsedCommand | null {
  const text = msg.text;
  if (!text || !text.startsWith('/')) return null;
  const entity = msg.entities?.find((e) => e.type === 'bot_command' && e.offset === 0);
  if (!entity) return null;
  const raw = text.slice(0, entity.length);
  const command = raw.slice(1).split('@')[0].toLowerCase();
  const args = text.slice(entity.length).trim();
  return { command, raw, args };
}

export function commandMentionsOtherBot(raw: string, botUsername: string | null): boolean {
  const at = raw.indexOf('@');
  if (at === -1) return false;
  if (!botUsername) return false;
  return raw.slice(at + 1).toLowerCase() !== botUsername.toLowerCase();
}

export interface ParsedTarget {
  targetId: number | null;
  rest: string;
}

export function findTargetId(msg: Message, args: string): ParsedTarget {
  if (msg.reply_to_message?.from) {
    return { targetId: msg.reply_to_message.from.id, rest: args };
  }
  const mention = msg.entities?.find((e) => e.type === 'text_mention' && e.user);
  if (mention?.user && msg.text) {
    const mentionText = msg.text.slice(mention.offset, mention.offset + mention.length);
    return { targetId: mention.user.id, rest: args.replace(mentionText, '').trim() };
  }
  const match = args.match(/^(\d+)(?:\s+([\s\S]*))?$/);
  if (match) return { targetId: Number(match[1]), rest: (match[2] ?? '').trim() };
  return { targetId: null, rest: args };
}

export function extractLeadingUsername(args: string): { username: string; rest: string } | null {
  const match = args.match(/^@([a-zA-Z0-9_]{4,})(?:\s+([\s\S]*))?$/);
  if (!match) return null;
  return { username: match[1].toLowerCase(), rest: (match[2] ?? '').trim() };
}

export function getMessageText(msg: Message): string {
  return msg.text ?? msg.caption ?? '';
}

export function getEntities(msg: Message): MessageEntity[] {
  return msg.entities ?? msg.caption_entities ?? [];
}

export function hasLink(msg: Message): boolean {
  const entities = getEntities(msg);
  if (entities.some((e) => e.type === 'url' || e.type === 'text_link')) return true;
  return /(https?:\/\/|t\.me\/|www\.|tg:\/\/)/i.test(getMessageText(msg));
}

export function isForwarded(msg: Message): boolean {
  return Boolean(msg.forward_origin) || typeof msg.forward_date === 'number';
}
