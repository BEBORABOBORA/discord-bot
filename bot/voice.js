export const VOICE_MAX_BYTES = 25 * 1024 * 1024;

export function isVoiceAttachment(attachment) {
  const type = String(attachment?.contentType || '').toLowerCase();
  const name = String(attachment?.name || '').toLowerCase();
  return type.startsWith('audio/ogg') || type === 'audio/opus' || name.endsWith('.ogg');
}

export function pickVoiceAttachment(attachments = []) {
  return [...attachments].find((a) => isVoiceAttachment(a)) || null;
}

export function isVoiceMessage({ hasFlag = false, attachments = [] } = {}) {
  return Boolean(hasFlag) || Boolean(pickVoiceAttachment(attachments));
}

const NAME_VARIANTS = [
  [/(?<![\p{L}])[оа]п[еи]?[сз]д[оа]л[\p{L}]*/giu, 'опездол'],
  [/(?<![\p{L}])пьезд[\p{L}]*/giu, 'опездол'],
  [/(?<![\p{L}])опять[\s-]*два(?![\p{L}])/giu, 'опездол'],
];

export function normalizeVoiceText(text) {
  let t = String(text ?? '');
  for (const [re, replacement] of NAME_VARIANTS) t = t.replace(re, replacement);
  return t;
}

export function formatVoiceReply(name, heard, answer) {
  return `🎤 **${name}** (гс): ${heard}\n${answer}`;
}

export function isVoiceTooLarge(size) {
  return Number(size) > VOICE_MAX_BYTES;
}
