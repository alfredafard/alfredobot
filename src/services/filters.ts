import type { GroupSettings } from '../db/queries';
import type { Message } from '../telegram/types';

export function lockedContentReason(msg: Message, settings: GroupSettings): string | null {
  if (settings.lock_all) return 'The group is fully locked';
  if (settings.lock_photo && msg.photo) return 'Photos are locked';
  if (settings.lock_video && (msg.video || msg.video_note)) return 'Videos are locked';
  if (settings.lock_document && msg.document) return 'Documents are locked';
  if (settings.lock_sticker && msg.sticker) return 'Stickers are locked';
  if (settings.lock_gif && msg.animation) return 'GIFs are locked';
  if (settings.lock_voice && msg.voice) return 'Voice messages are locked';
  if (settings.lock_audio && msg.audio) return 'Audio files are locked';
  if (settings.lock_poll && msg.poll) return 'Polls are locked';
  if (
    settings.lock_text &&
    msg.text &&
    !msg.photo &&
    !msg.video &&
    !msg.document &&
    !msg.sticker &&
    !msg.animation &&
    !msg.voice &&
    !msg.audio &&
    !msg.poll
  ) {
    return 'Text messages are locked';
  }
  return null;
}
