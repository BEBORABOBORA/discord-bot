import test from 'node:test';
import assert from 'node:assert/strict';
import {
  isVoiceAttachment,
  pickVoiceAttachment,
  isVoiceMessage,
  formatVoiceReply,
  normalizeVoiceText,
  isVoiceTooLarge,
  VOICE_MAX_BYTES,
} from '../bot/voice.js';

test('голосовое вложение: audio/ogg', () => {
  assert.equal(isVoiceAttachment({ contentType: 'audio/ogg', name: 'voice-message.ogg' }), true);
  assert.equal(isVoiceAttachment({ contentType: 'audio/ogg; codecs=opus', name: 'x' }), true);
});

test('не голосовое: mp3, mp4, картинка', () => {
  assert.equal(isVoiceAttachment({ contentType: 'audio/mpeg', name: 'track.mp3' }), false);
  assert.equal(isVoiceAttachment({ contentType: 'video/mp4', name: 'clip.mp4' }), false);
  assert.equal(isVoiceAttachment({ contentType: 'image/png', name: 'pic.png' }), false);
});

test('pickVoiceAttachment находит первое голосовое', () => {
  const voice = { contentType: 'audio/ogg', name: 'voice-message.ogg' };
  assert.equal(pickVoiceAttachment([{ contentType: 'image/png' }, voice]), voice);
  assert.equal(pickVoiceAttachment([{ contentType: 'image/png' }]), null);
});

test('isVoiceMessage: флаг или вложение', () => {
  assert.equal(isVoiceMessage({ hasFlag: true, attachments: [] }), true);
  assert.equal(isVoiceMessage({ hasFlag: false, attachments: [{ contentType: 'audio/ogg' }] }), true);
  assert.equal(isVoiceMessage({ hasFlag: false, attachments: [{ contentType: 'image/png' }] }), false);
});

test('isVoiceMessage: флаг без contentType', () => {
  assert.equal(isVoiceMessage({ hasFlag: true, attachments: [{ name: 'voice-message.ogg' }] }), true);
});

test('formatVoiceReply: расшифровка и ответ', () => {
  assert.equal(
    formatVoiceReply('b4ller', 'Сколько будет 62 на 24?', '1488, держи.'),
    '🎤 **b4ller** (гс): Сколько будет 62 на 24?\n1488, держи.',
  );
});

test('normalizeVoiceText: варианты имени', () => {
  assert.equal(normalizeVoiceText('А пьезду лапиз дала пьезду лнега'), 'А опездол лапиз дала опездол лнега');
  assert.equal(normalizeVoiceText('Опесдол, ты тут?'), 'опездол, ты тут?');
  assert.equal(normalizeVoiceText('Опять-два, как дела'), 'опездол, как дела');
  assert.equal(normalizeVoiceText('апиздол'), 'опездол');
  assert.equal(normalizeVoiceText('опездал'), 'опездол');
  assert.equal(normalizeVoiceText('пиздец, опять двадцать'), 'пиздец, опять двадцать');
});

test('isVoiceTooLarge: лимит 25 МБ', () => {
  assert.equal(isVoiceTooLarge(VOICE_MAX_BYTES + 1), true);
  assert.equal(isVoiceTooLarge(VOICE_MAX_BYTES), false);
  assert.equal(isVoiceTooLarge(undefined), false);
});
