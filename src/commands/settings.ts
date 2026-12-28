import type { Ctx } from '../context';
import { requireRole } from '../context';
import { updateSettings, type GroupSettings } from '../db/queries';
import { escapeHtml } from '../utils/texts';
import { buildPanelMain } from './panel';

async function reply(ctx: Ctx, text: string, extra: Record<string, unknown> = {}): Promise<void> {
  await ctx.api.sendMessage(ctx.chatId, text, { reply_to_message_id: ctx.msg.message_id, ...extra });
}

type ValueType = 'bool' | 'int' | 'action' | 'aimode' | 'lang' | 'text';

interface KeySpec {
  column: string;
  type: ValueType;
}

const SET_KEYS: Record<string, KeySpec> = {
  welcome_enabled: { column: 'welcome_enabled', type: 'bool' },
  welcome_text: { column: 'welcome_text', type: 'text' },
  goodbye_enabled: { column: 'goodbye_enabled', type: 'bool' },
  goodbye_text: { column: 'goodbye_text', type: 'text' },
  rules_text: { column: 'rules_text', type: 'text' },
  anti_link: { column: 'anti_link', type: 'bool' },
  anti_forward: { column: 'anti_forward', type: 'bool' },
  anti_bot: { column: 'anti_bot', type: 'bool' },
  anti_flood: { column: 'anti_flood', type: 'bool' },
  anti_duplicate: { column: 'anti_duplicate', type: 'bool' },
  flood_limit: { column: 'flood_limit', type: 'int' },
  flood_window: { column: 'flood_window', type: 'int' },
  warn_limit: { column: 'warn_limit', type: 'int' },
  warn_action: { column: 'warn_action', type: 'action' },
  warn_mute_seconds: { column: 'warn_mute_seconds', type: 'int' },
  lock_warn: { column: 'lock_warn', type: 'bool' },
  anti_treason_enabled: { column: 'anti_treason_enabled', type: 'bool' },
  anti_treason_promote: { column: 'anti_treason_promote', type: 'bool' },
  treason_limit: { column: 'treason_limit', type: 'int' },
  treason_window: { column: 'treason_window', type: 'int' },
  treason_edit_limit: { column: 'treason_edit_limit', type: 'int' },
  tz_offset_minutes: { column: 'tz_offset_minutes', type: 'int' },
  service_messages_delete: { column: 'service_messages_delete', type: 'bool' },
  ai_stt_enabled: { column: 'ai_stt_enabled', type: 'bool' },
  ai_summary_enabled: { column: 'ai_summary_enabled', type: 'bool' },
  ai_stt_auto: { column: 'ai_stt_auto', type: 'bool' },
  ai_allowed_mode: { column: 'ai_allowed_mode', type: 'aimode' },
  ai_language: { column: 'ai_language', type: 'lang' },
};

function parseBool(value: string): number | null {
  const v = value.trim().toLowerCase();
  if (['on', '1', 'true', 'yes'].includes(v)) return 1;
  if (['off', '0', 'false', 'no'].includes(v)) return 0;
  return null;
}

export async function show(ctx: Ctx): Promise<void> {
  if (!(await requireRole(ctx, 'admin'))) return;
  const s: GroupSettings = ctx.settings;
  const { text, reply_markup } = buildPanelMain(ctx.chatId, s, ctx.msg.chat.title, false, false);
  await reply(ctx, text, { reply_markup });
}

export async function set(ctx: Ctx): Promise<void> {
  if (!(await requireRole(ctx, 'admin'))) return;
  const raw = ctx.args.trim();
  const space = raw.search(/\s/);
  if (space === -1) {
    return reply(ctx, 'Usage: <code>/set &lt;key&gt; &lt;value&gt;</code>\nKeys: ' + Object.keys(SET_KEYS).join(', '));
  }
  const key = raw.slice(0, space).toLowerCase();
  const value = raw.slice(space + 1).trim();
  const spec = SET_KEYS[key];
  if (!spec) return reply(ctx, `Unknown key. Available keys: ${Object.keys(SET_KEYS).join(', ')}`);
  if (!value) return reply(ctx, 'Please provide a value.');

  let parsed: string | number | null;
  if (spec.type === 'bool') {
    const b = parseBool(value);
    if (b === null) return reply(ctx, 'Value must be on or off.');
    parsed = b;
  } else if (spec.type === 'int') {
    const n = Number(value);
    if (!Number.isInteger(n) || n < 0) return reply(ctx, 'Value must be a non-negative integer.');
    parsed = n;
  } else if (spec.type === 'action') {
    const a = value.toLowerCase();
    if (!['mute', 'ban', 'kick'].includes(a)) return reply(ctx, 'Value must be mute, ban, or kick.');
    parsed = a;
  } else if (spec.type === 'aimode') {
    const a = value.toLowerCase();
    if (!['allowlist', 'admins', 'off'].includes(a)) {
      return reply(ctx, 'Value must be allowlist, admins, or off.');
    }
    parsed = a;
  } else if (spec.type === 'lang') {
    const a = value.toLowerCase();
    if (!['fa', 'en', 'auto'].includes(a)) {
      return reply(ctx, 'Value must be fa, en, or auto.');
    }
    parsed = a;
  } else {
    parsed = value;
  }

  await updateSettings(ctx.env.DB, ctx.chatId, { [spec.column]: parsed });
  await reply(ctx, `✅ <code>${escapeHtml(key)}</code> set to <code>${escapeHtml(String(parsed))}</code>.`);
}

export async function setWelcomeText(ctx: Ctx): Promise<void> {
  if (!(await requireRole(ctx, 'admin'))) return;
  const text = ctx.args.trim();
  if (!text) return reply(ctx, 'Usage: <code>/welcome &lt;text&gt;</code>\nPlaceholders: {name}, {mention}, {chat}, {count}');
  await updateSettings(ctx.env.DB, ctx.chatId, { welcome_text: text, welcome_enabled: 1 });
  await reply(ctx, '✅ Welcome message updated.');
}

export async function setGoodbyeText(ctx: Ctx): Promise<void> {
  if (!(await requireRole(ctx, 'admin'))) return;
  const text = ctx.args.trim();
  if (!text) return reply(ctx, 'Usage: <code>/goodbye &lt;text&gt;</code>\nPlaceholders: {name}, {mention}, {chat}, {count}');
  await updateSettings(ctx.env.DB, ctx.chatId, { goodbye_text: text, goodbye_enabled: 1 });
  await reply(ctx, '✅ Goodbye message updated.');
}

export async function setRules(ctx: Ctx): Promise<void> {
  if (!(await requireRole(ctx, 'admin'))) return;
  const text = ctx.args.trim();
  if (!text) return reply(ctx, 'Usage: <code>/setrules &lt;text&gt;</code>');
  await updateSettings(ctx.env.DB, ctx.chatId, { rules_text: text });
  await reply(ctx, '✅ Group rules updated. View them with /rules.');
}
