/**
 * Central defaults used when the corresponding environment variables are not set.
 * You can configure these either here or via Wrangler secrets / vars (`OWNER_ID`,
 * `OWNER_USERNAME`, `OWNER_NAME`, `BOT_NAME`, `BOT_USERNAME`, `GEMINI_MODEL`, `GEMINI_CHAT_MODEL`).
 */
export const BOT_DEFAULTS = {
  ownerName: 'Owner',
  ownerUsername: '',
  botName: 'Group Manager Bot',
  botUsername: '',
  geminiModel: 'gemini-3.5-flash-lite',
  geminiChatModel: 'gemini-3.5-flash',
} as const;

export interface Env {
  DB: D1Database;
  BOT_TOKEN: string;
  WEBHOOK_SECRET: string;
  OWNER_ID?: string;
  OWNER_USERNAME?: string;
  OWNER_NAME?: string;
  BOT_NAME?: string;
  BOT_USERNAME?: string;
  GEMINI_API_KEY?: string;
  GEMINI_MODEL?: string;
  GEMINI_CHAT_MODEL?: string;
}

export function getGeminiModel(env: Env): string {
  const m = env.GEMINI_MODEL?.trim();
  return m ? m : BOT_DEFAULTS.geminiModel;
}

export function getGeminiChatModel(env: Env): string {
  const m = env.GEMINI_CHAT_MODEL?.trim();
  return m ? m : BOT_DEFAULTS.geminiChatModel;
}

export function getOwnerId(env: Env): number | null {
  if (!env.OWNER_ID) return null;
  const id = Number(env.OWNER_ID);
  return Number.isFinite(id) && id > 0 ? id : null;
}

export function getOwnerUsername(env: Env): string | null {
  const raw = env.OWNER_USERNAME?.trim() || BOT_DEFAULTS.ownerUsername.trim();
  const username = raw.replace(/^@/, '').toLowerCase();
  return username ? username : null;
}

export function getOwnerName(env: Env): string {
  const name = env.OWNER_NAME?.trim();
  return name ? name : BOT_DEFAULTS.ownerName;
}

export function getBotName(env: Env): string {
  const name = env.BOT_NAME?.trim();
  return name ? name : BOT_DEFAULTS.botName;
}

export function getBotUsername(env: Env): string | null {
  const raw = env.BOT_USERNAME?.trim() || BOT_DEFAULTS.botUsername.trim();
  const username = raw.replace(/^@/, '');
  return username ? username : null;
}

export function getOwnerGreeting(env: Env): string {
  return `Here you go, ${getOwnerName(env)}:\n`;
}

export function isOwner(env: Env, user: { id: number; username?: string }): boolean {
  const id = getOwnerId(env);
  if (id !== null) return id === user.id;
  // Fallback to username only when OWNER_ID is not configured, since usernames can change.
  const username = getOwnerUsername(env);
  if (username && user.username?.toLowerCase() === username) return true;
  return false;
}
