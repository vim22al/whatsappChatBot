import { describe, expect, it } from 'vitest';
import { extractText, normalizeEvent, parseWebhook, phoneFromJid, resolveJid } from '../src/bot/extract.js';
import { upsert } from './helpers.js';

function one(body: unknown) {
  const results = parseWebhook(body);
  expect(results).toHaveLength(1);
  return results[0]!;
}

describe('event filter', () => {
  it('accepts messages.upsert and MESSAGES_UPSERT', () => {
    expect(normalizeEvent('MESSAGES_UPSERT')).toBe('messages.upsert');
    expect(one(upsert({ event: 'messages.upsert' })).ok).toBe(true);
    expect(one(upsert({ event: 'MESSAGES_UPSERT' })).ok).toBe(true);
  });

  it.each(['messages.update', 'MESSAGES_UPDATE', 'connection.update', 'send.message', ''])('skips %j', (event) => {
    expect(one(upsert({ event }))).toEqual({ ok: false, reason: 'not_messages_upsert' });
  });

  it('skips invalid bodies', () => {
    expect(one(null)).toEqual({ ok: false, reason: 'invalid_payload' });
    expect(one({ event: 'messages.upsert', data: { key: {} } })).toEqual({ ok: false, reason: 'invalid_payload' });
  });
});

describe('chat filters', () => {
  it('skips groups', () => {
    expect(one(upsert({ remoteJid: '120363012345678901@g.us' }))).toEqual({ ok: false, reason: 'group' });
  });
  it('skips status@broadcast', () => {
    expect(one(upsert({ remoteJid: 'status@broadcast' }))).toEqual({ ok: false, reason: 'broadcast' });
  });
  it('skips newsletters', () => {
    expect(one(upsert({ remoteJid: '120363111111111111@newsletter' }))).toEqual({ ok: false, reason: 'newsletter' });
  });
  it('skips reactions, protocol (delete) and edit messages', () => {
    expect(one(upsert({ message: { reactionMessage: { text: '👍' } }, messageType: 'reactionMessage' })).ok).toBe(false);
    expect(one(upsert({ message: { protocolMessage: { type: 0 } }, messageType: 'protocolMessage' })).ok).toBe(false);
    expect(one(upsert({ message: { editedMessage: { message: {} } }, messageType: 'editedMessage' })).ok).toBe(false);
  });
  it('keeps fromMe messages (handled as agent messages later)', () => {
    const r = one(upsert({ fromMe: true, text: 'Hello from the team' }));
    expect(r.ok && r.message.fromMe).toBe(true);
  });
});

describe('text extraction', () => {
  it('conversation', () => {
    expect(extractText({ conversation: '  hi  ' })).toBe('hi');
  });
  it('extendedTextMessage.text', () => {
    expect(extractText({ extendedTextMessage: { text: 'see https://x.y' } })).toBe('see https://x.y');
  });
  it('image caption', () => {
    expect(extractText({ imageMessage: { caption: 'is this ok?', mimetype: 'image/jpeg' } })).toBe('is this ok?');
  });
  it('video caption', () => {
    expect(extractText({ videoMessage: { caption: 'watch' } })).toBe('watch');
  });
  it('conversation wins over the others', () => {
    expect(extractText({ conversation: 'a', extendedTextMessage: { text: 'b' } })).toBe('a');
  });
  it('unwraps disappearing / view-once messages', () => {
    expect(extractText({ ephemeralMessage: { message: { extendedTextMessage: { text: 'secret' } } } })).toBe('secret');
    expect(extractText({ viewOnceMessageV2: { message: { imageMessage: { caption: 'once' } } } })).toBe('once');
  });
  it.each([
    ['audio', { audioMessage: { seconds: 4, ptt: true } }],
    ['sticker', { stickerMessage: { mimetype: 'image/webp' } }],
    ['document', { documentMessage: { fileName: 'a.pdf' } }],
    ['location', { locationMessage: { degreesLatitude: 26.9, degreesLongitude: 75.8 } }],
    ['image without caption', { imageMessage: { mimetype: 'image/jpeg' } }],
  ])('%s -> null (non-text)', (_name, message) => {
    expect(extractText(message)).toBeNull();
  });

  it('parsed non-text keeps its type', () => {
    const r = one(upsert({ message: { audioMessage: { seconds: 3 }, messageContextInfo: {} }, messageType: 'audioMessage' }));
    expect(r.ok && r.message.text).toBeNull();
    expect(r.ok && r.message.messageType).toBe('audioMessage');
  });

  it('metadata keys do not hide the content type', () => {
    const r = one(upsert({ message: { messageContextInfo: {}, conversation: 'hello' }, messageType: 'conversation' }));
    expect(r.ok && r.message.messageType).toBe('conversation');
    expect(r.ok && r.message.text).toBe('hello');
  });
});

describe('@lid handling', () => {
  it('uses key.remoteJidAlt for @lid chats', () => {
    expect(resolveJid({ remoteJid: '123456789012345@lid', remoteJidAlt: '919876543210@s.whatsapp.net' })).toBe(
      '919876543210@s.whatsapp.net',
    );
  });
  it('falls back to key.senderPn', () => {
    expect(resolveJid({ remoteJid: '123456789012345@lid', senderPn: '919876543210@s.whatsapp.net' })).toBe(
      '919876543210@s.whatsapp.net',
    );
  });
  it('keeps the @lid when no alternative is given', () => {
    expect(resolveJid({ remoteJid: '123456789012345@lid' })).toBe('123456789012345@lid');
  });
  it('ignores remoteJidAlt for normal chats', () => {
    expect(resolveJid({ remoteJid: '919999999999@s.whatsapp.net', remoteJidAlt: 'x@lid' })).toBe('919999999999@s.whatsapp.net');
  });
  it('strips a device suffix', () => {
    expect(resolveJid({ remoteJid: '1@lid', senderPn: '919876543210:12@s.whatsapp.net' })).toBe('919876543210@s.whatsapp.net');
  });
  it('phone numbers', () => {
    expect(phoneFromJid('919999999999@s.whatsapp.net')).toBe('919999999999');
    expect(phoneFromJid('123456789012345@lid')).toBeNull();
  });
  it('end to end: an @lid webhook resolves to the phone JID and keeps the raw remoteJid', () => {
    const r = one(upsert({ remoteJid: '123456789012345@lid', keyExtra: { remoteJidAlt: '919876543210@s.whatsapp.net' } }));
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.message.jid).toBe('919876543210@s.whatsapp.net');
      expect(r.message.phone).toBe('919876543210');
      expect(r.message.remoteJid).toBe('123456789012345@lid');
    }
  });
});

describe('payload', () => {
  it('parses the spec example and ignores its apikey / server_url', () => {
    const body = {
      event: 'messages.upsert',
      instance: 'vimal test',
      data: {
        key: { remoteJid: '919999999999@s.whatsapp.net', fromMe: false, id: '3EB0ABC123' },
        pushName: 'Ramesh',
        message: { conversation: 'hi' },
        messageType: 'conversation',
        messageTimestamp: 1796467990,
      },
      destination: 'https://bot.avptechsolution.com/webhook/evolution/humara-doctor/<secret>',
      date_time: '2026-12-05T10:15:00.000Z',
      sender: '919999999999@s.whatsapp.net',
      server_url: 'https://evo.avptechsolution.com',
      apikey: '<instance token>',
    };
    const r = one(body);
    expect(r).toEqual({
      ok: true,
      message: {
        messageId: '3EB0ABC123',
        fromMe: false,
        remoteJid: '919999999999@s.whatsapp.net',
        jid: '919999999999@s.whatsapp.net',
        phone: '919999999999',
        pushName: 'Ramesh',
        text: 'hi',
        messageType: 'conversation',
        timestamp: new Date(1796467990 * 1000),
      },
    });
    expect(JSON.stringify(r)).not.toContain('instance token');
  });

  it('accepts data as an array', () => {
    const a = upsert({ text: 'a' });
    const b = upsert({ text: 'b' });
    expect(parseWebhook({ ...a, data: [a.data, b.data] })).toHaveLength(2);
  });
});
