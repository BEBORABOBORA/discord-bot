import test from 'node:test';
import assert from 'node:assert/strict';
import { parseVoiceCommand } from '../bot/voicecommand.js';

test('parseVoiceCommand: «опездол скип» → !скип', () => {
  assert.equal(parseVoiceCommand('опездол скип'), '!скип');
});

test('parseVoiceCommand: «не опездол, скип» → !скип', () => {
  assert.equal(parseVoiceCommand('не опездол, скип'), '!скип');
});

test('parseVoiceCommand: «эй бот пропусти» → !скип', () => {
  assert.equal(parseVoiceCommand('эй бот пропусти'), '!скип');
});

test('parseVoiceCommand: одиночное «скип» → !скип', () => {
  assert.equal(parseVoiceCommand('скип'), '!скип');
});

test('parseVoiceCommand: «опездол скажи привет» сохраняет текст', () => {
  assert.equal(parseVoiceCommand('опездол скажи Привет, как дела?'), '!скажи Привет, как дела?');
});

test('parseVoiceCommand: «опездол звук трахай» → !звук', () => {
  assert.equal(parseVoiceCommand('опездол звук трахай'), '!звук трахай');
});

test('parseVoiceCommand: «опездол кто это» → !кто это', () => {
  assert.equal(parseVoiceCommand('опездол кто это'), '!кто это');
});

test('parseVoiceCommand: «опездол помощь» → !help', () => {
  assert.equal(parseVoiceCommand('опездол помощь'), '!help');
});

test('parseVoiceCommand: обычная фраза без обращения → null', () => {
  assert.equal(parseVoiceCommand('надо бы сегодня поспать'), null);
});

test('parseVoiceCommand: обращение без команды → null', () => {
  assert.equal(parseVoiceCommand('опездол ты где'), null);
});

test('parseVoiceCommand: одиночное «звук» не запускает случайный звук', () => {
  assert.equal(parseVoiceCommand('звук'), null);
});

test('parseVoiceCommand: пустая строка → null', () => {
  assert.equal(parseVoiceCommand('   '), null);
});
