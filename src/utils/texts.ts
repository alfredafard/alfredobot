export function escapeHtml(input: string): string {
  return input
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

export function displayName(user: { first_name?: string; username?: string; id?: number }): string {
  if (user.username) return `@${user.username.replace(/^@/, '')}`;
  return user.first_name || 'User';
}

export function mention(id: number, name: string): string {
  return `<a href="tg://user?id=${id}">${escapeHtml(name)}</a>`;
}

export const DEFAULT_WELCOME = '👋 Welcome {name} to {chat}!';
export const DEFAULT_GOODBYE = '👋 {name} left the group.';

export function noPermission(): string {
  return '⛔️ You do not have permission to do that.';
}

export function failAction(action: string): string {
  return `❌ Failed to ${action}. Make sure the bot is an admin with the required permissions.`;
}

export function warnMessage(userName: string, count: number, limit: number, reason: string): string {
  return `⚠️ <b>${escapeHtml(userName)}</b> received a warning (${count}/${limit}).\nReason: ${escapeHtml(reason)}`;
}

export function warnLimitMessage(
  userName: string,
  limit: number,
  action: string,
  muteSeconds: number,
): string {
  const what =
    action === 'ban'
      ? 'has been banned'
      : action === 'kick'
        ? 'has been kicked'
        : `has been muted for ${Math.round(muteSeconds / 60)}m`;
  return `🚫 <b>${escapeHtml(userName)}</b> reached ${limit} warnings and ${what}.`;
}

export function treasonMessage(userName: string, count: number, windowSeconds: number): string {
  return (
    `🚨 <b>Anti-Treason:</b> <b>${escapeHtml(userName)}</b> performed ${count} bans in ${windowSeconds}s. ` +
    'Their admin rights were revoked and they have been banned.'
  );
}

export function helpText(botName = 'Group Manager Bot'): string {
  return [
    `<b>${escapeHtml(botName)} — Group & Channel Manager</b>`,
    '',
    '<b>Inline Panel</b>',
    '/settings or /panel — Interactive settings, locks, and AI menu',
    '/manage — Manage all groups & channels in private chat (owner only)',
    '',
    '<b>Moderation</b>',
    '/mute &lt;duration&gt; [reason] — Timed mute (min 30s)',
    '/unmute | /mutelist — Unmute or list muted users',
    '/ban [reason] | /tban &lt;duration&gt; [reason] | /unban | /kick',
    '/promote — Interactive permission checklist (owner only)',
    '/demote — Revoke admin rights (owner only)',
    '/purge [count] | /del — Bulk or single delete',
    '/pin | /unpin | /unpinall — Pin management',
    '',
    '<b>Warnings</b>',
    '/warn [reason] | /warns | /unwarn (remove 1) | /clearwarns (clear all)',
    '',
    '<b>Locks & Anti-Spam</b>',
    '/lock &lt;type|all|media&gt; [duration] — Permanent or timed lock',
    '/unlock &lt;type|all|media&gt; | /locks — View active locks',
    '/nightmode HH:MM HH:MM | /nightmode off — Daily auto-lock',
    '/filter | /unfilter | /filters — Banned words',
    '/setreply word | response | /delreply | /replies — Auto-replies',
    '',
    '<b>AI (Gemini)</b>',
    '/chat &lt;message&gt; — Chat with AI (also works as a reply)',
    '/stt (or /voice) — Transcribe voice/audio/video note',
    '/summary [count] — Summarize a replied message or recent chat',
    '/aiallow | /aideny | /aiusers — Manage AI allowlist (owner only)',
    'Language for AI output can be set in /settings → AI Settings.',
    '',
    '<b>Utilities</b>',
    '/id | /info | /stats | /logs | /report | /rules',
    '/poll question | opt1 | opt2',
    '/remind &lt;duration&gt; &lt;text&gt; | /repeat &lt;interval&gt; &lt;text&gt;',
    '/schedules | /delschedule &lt;id&gt;',
    '',
    '<b>Settings</b>',
    '/set &lt;key&gt; &lt;value&gt; | /welcome | /goodbye | /setrules',
    '/setadmin | /deladmin | /botadmins — Delegated bot admins (owner only)',
    '',
    '<b>Owner Only</b>',
    '/allowgroup [id or @username] | /disallowgroup | /allowedgroups',
    '/chadmin &lt;chat_id or @ch&gt; &lt;@user or id&gt; — Admin checklist',
    '/post &lt;chat_id&gt; &lt;text&gt; — Send a post from private chat',
  ].join('\n');
}
