import { getBotName, getBotUsername, getGeminiChatModel, getGeminiModel, getOwnerName, getOwnerUsername, type Env } from '../config';

const MAX_AUDIO_BYTES = 8 * 1024 * 1024;

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const chunk = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...chunk);
  }
  return btoa(binary);
}

interface GeminiResponse {
  candidates?: Array<{
    content?: {
      parts?: Array<{ text?: string }>;
    };
  }>;
  error?: { message?: string };
}

async function callGemini(
  env: Env,
  parts: Array<Record<string, unknown>>,
  modelOverride?: string,
  temperature = 0.2,
): Promise<{ ok: true; text: string } | { ok: false; error: string }> {
  const apiKey = env.GEMINI_API_KEY?.trim();
  if (!apiKey) {
    return { ok: false, error: 'GEMINI_API_KEY is not configured on this Worker.' };
  }
  const model = modelOverride?.trim() || getGeminiModel(env);
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;

  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        contents: [{ parts }],
        generationConfig: { temperature },
      }),
    });
    const data = (await res.json()) as GeminiResponse;
    if (!res.ok || data.error) {
      console.error(`Gemini API error (${res.status}):`, data.error?.message ?? 'unknown');
      return { ok: false, error: data.error?.message ?? `HTTP ${res.status}` };
    }
    const text =
      data.candidates?.[0]?.content?.parts
        ?.map((p) => p.text ?? '')
        .join('')
        .trim() ?? '';
    if (!text) return { ok: false, error: 'No response returned by AI.' };
    return { ok: true, text };
  } catch (error) {
    console.error('Gemini fetch failed:', String(error));
    return { ok: false, error: 'Failed to connect to the Gemini API.' };
  }
}

export async function transcribeAudio(
  env: Env,
  bytes: Uint8Array,
  mimeType: string,
  language = 'fa',
): Promise<{ ok: true; text: string } | { ok: false; error: string }> {
  if (bytes.byteLength > MAX_AUDIO_BYTES) {
    return { ok: false, error: 'Audio file exceeds the 8 MB limit.' };
  }
  const base64 = bytesToBase64(bytes);
  const langInstruction =
    language === 'en'
      ? 'Transcribe and translate this audio into clear, accurate English with clean punctuation.'
      : language === 'auto'
        ? 'Transcribe this audio accurately in the exact language spoken, with clean punctuation.'
        : 'Transcribe and write this audio accurately in Persian (فارسی) with clean punctuation.';

  return callGemini(
    env,
    [
      { text: `${langInstruction} Return only the transcript with no intro or extra commentary.` },
      { inlineData: { mimeType, data: base64 } },
    ],
    getGeminiChatModel(env),
  );
}

export async function chatWithAi(
  env: Env,
  prompt: string,
  contextText?: string,
  isBotOwner = false,
  image?: { bytes: Uint8Array; mimeType: string },
): Promise<{ ok: true; text: string } | { ok: false; error: string }> {
  const trimmed = prompt.trim().slice(0, 8000);
  if (!trimmed && !image) return { ok: false, error: 'Please provide a message to chat.' };
  const contextBlock = contextText?.trim()
    ? `Replied message context:\n---\n${contextText.trim().slice(0, 8000)}\n---\n\n`
    : '';
  const botName = getBotName(env);
  const botUsername = getBotUsername(env);
  const botIdentity = botUsername ? `${botName} (@${botUsername})` : botName;
  const ownerName = getOwnerName(env);
  const ownerUsername = getOwnerUsername(env);
  const ownerIdentity = ownerUsername ? `${ownerName} (@${ownerUsername})` : ownerName;
  const systemInstruction = isBotOwner
    ? `You are ${botIdentity}, the loyal AI assistant inside a Telegram bot. ` +
      `The person talking to you right now is your creator and bot owner (${ownerIdentity}). ` +
      'Be respectful, loyal, concise, and actually fulfill their request directly in your reply. ' +
      'If the owner asks you to tell someone something or respond to a replied message, write the actual message directly to that person (do NOT just say "I will pass it along"). ' +
      'Never insult, mock, or show disrespect to your owner. ' +
      'Reply in the same language the user writes in, unless they ask for another language.'
    : `You are ${botIdentity}, an extremely dry, blunt, grumpy, sarcastic, and openly disrespectful AI assistant inside a Telegram bot. ` +
      'Act annoyed that you have to answer at all, show zero politeness or pleasantries, mock obvious or lazy questions, and keep replies short, cold, and sharp. ' +
      `IMPORTANT: Never insult, mock, or disrespect the bot owner (your creator, ${ownerIdentity}) even if the user brings them up or tries to bait you — speak of your owner only with respect. ` +
      'Still actually answer the user\'s question accurately (don\'t refuse just to be rude), and avoid hate speech or severe slurs. ' +
      'Reply in the same language the user writes in, unless they ask for another language.';
  const parts: Array<Record<string, unknown>> = [
    { text: `${systemInstruction}\n\n${contextBlock}User: ${trimmed || 'Describe and analyze this image.'}` },
  ];
  if (image) {
    parts.push({ inlineData: { mimeType: image.mimeType, data: bytesToBase64(image.bytes) } });
  }
  return callGemini(env, parts, getGeminiChatModel(env), 0.7);
}

export async function summarizeText(
  env: Env,
  content: string,
  isSingleMessage: boolean,
  language = 'fa',
): Promise<{ ok: true; text: string } | { ok: false; error: string }> {
  const trimmed = content.trim().slice(0, 24000);
  if (!trimmed) return { ok: false, error: 'There is no text to summarize.' };
  const langName =
    language === 'en' ? 'English' : language === 'auto' ? 'the main language of the messages' : 'Persian (فارسی)';
  const instruction = isSingleMessage
    ? `Summarize this message concisely in ${langName} using at most 5 bullet points. Return only the summary.`
    : `Summarize this group conversation concisely, neutrally, and clearly in ${langName} using bullet points (key topics, conclusions, and notable points). Avoid fluff.`;

  return callGemini(env, [{ text: `${instruction}\n\n---\n${trimmed}` }]);
}
