import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildGmailConfirmationSpec,
  buildRawRfc2822Email,
  decodeBase64Url,
  encodeBase64Url,
  extractBareEmailAddress,
  isValidEmailAddressList,
  parseGmailMessage,
  sanitizeEmailHeaderValue,
  validateEmailDraftInput,
} from './gmailLogic';

test('Base64URL encode/decode roundtrips UTF-8 and agricultural Nigerian currency symbols cleanly', () => {
  const original = 'FarmFund Settlement — ₦45,000 (30,000 sats) for Zaria Maize Harvest 🌾';
  const encoded = encodeBase64Url(original);
  assert.equal(encoded.includes('+'), false);
  assert.equal(encoded.includes('/'), false);
  assert.equal(encoded.includes('='), false);
  assert.equal(decodeBase64Url(encoded), original);
});

test('Email header sanitization prevents CRLF injection and validates address lists', () => {
  const dirty = "Farmer Alert\r\nBcc: attacker@evil.test";
  assert.equal(sanitizeEmailHeaderValue(dirty), 'Farmer Alert Bcc: attacker@evil.test');

  assert.equal(extractBareEmailAddress('Amina Musa <amina@farmfund.ng>'), 'amina@farmfund.ng');
  assert.equal(isValidEmailAddressList('amina@farmfund.ng, Sponsor <ops@green.org>'), true);
  assert.equal(isValidEmailAddressList('not-an-email'), false);

  assert.match(
    validateEmailDraftInput({ to: '', subject: 'Hi', body: 'Hello' }) || '',
    /required/i
  );
  assert.match(
    validateEmailDraftInput({ to: 'bad', subject: 'Hi', body: 'Hello' }) || '',
    /valid/i
  );
  assert.equal(
    validateEmailDraftInput({
      to: 'farmer@example.com',
      subject: 'Supervision Report',
      body: 'Irrigation check passed.',
    }),
    null
  );
});

test('buildRawRfc2822Email constructs compliant MIME message and decodes cleanly', () => {
  const rawB64 = buildRawRfc2822Email({
    from: 'sponsor@farmfund.ng',
    to: 'farmer@farmfund.ng',
    cc: 'supervisor@farmfund.ng',
    subject: 'Support Disbursement\r\nInjected: bad',
    body: 'Confirmed 50,000 sats settlement for irrigation pump.',
    inReplyTo: '<msg-1@mail.gmail.com>',
  });
  const decoded = decodeBase64Url(rawB64);
  assert.match(decoded, /^From: sponsor@farmfund\.ng\r\n/);
  assert.match(decoded, /To: farmer@farmfund\.ng\r\n/);
  assert.match(decoded, /Cc: supervisor@farmfund\.ng\r\n/);
  assert.match(decoded, /Subject: Support Disbursement Injected: bad\r\n/);
  assert.doesNotMatch(decoded, /\nInjected:/);
  assert.match(decoded, /Content-Type: text\/plain; charset="UTF-8"/);
  assert.match(decoded, /\r\n\r\nConfirmed 50,000 sats settlement for irrigation pump\.$/);
});

test('parseGmailMessage extracts headers, unread status, and nested text/plain or HTML bodies', () => {
  const parsed = parseGmailMessage({
    id: 'msg-123',
    threadId: 'thr-999',
    labelIds: ['INBOX', 'UNREAD'],
    snippet: 'Harvest schedule updated...',
    internalDate: '1765650000000',
    payload: {
      mimeType: 'multipart/alternative',
      headers: [
        { name: 'From', value: 'Seyi Ade <seyi@greenharvest.ng>' },
        { name: 'To', value: 'amina@farmfund.ng' },
        { name: 'Subject', value: 'Maize Harvest Supervision Confirmation' },
        { name: 'Date', value: 'Sun, 13 Dec 2026 10:00:00 +0100' },
        { name: 'Message-ID', value: '<abc123@gmail.com>' },
      ],
      parts: [
        {
          mimeType: 'text/plain',
          body: { data: encodeBase64Url('Hello Amina,\nHarvest supervision is scheduled for Tuesday.') },
        },
        {
          mimeType: 'text/html',
          body: { data: encodeBase64Url('<p>Hello Amina</p>') },
        },
      ],
    },
  });

  assert.equal(parsed.isUnread, true);
  assert.equal(parsed.subject, 'Maize Harvest Supervision Confirmation');
  assert.equal(parsed.from, 'Seyi Ade <seyi@greenharvest.ng>');
  assert.equal(parsed.messageIdHeader, '<abc123@gmail.com>');
  assert.match(parsed.body, /Harvest supervision is scheduled for Tuesday\./);

  const htmlOnly = parseGmailMessage({
    id: 'msg-html',
    threadId: 'thr-html',
    labelIds: ['INBOX'],
    payload: {
      mimeType: 'text/html',
      headers: [{ name: 'Subject', value: 'Receipt' }],
      body: { data: encodeBase64Url('<div><p>Line 1</p><p>Line 2 &amp; Paid</p></div>') },
    },
  });
  assert.equal(htmlOnly.isUnread, false);
  assert.match(htmlOnly.body, /Line 1/);
  assert.match(htmlOnly.body, /Line 2 & Paid/);
});

test('buildGmailConfirmationSpec returns explicit confirmation descriptions for all mutating/destructive operations', () => {
  const sendSpec = buildGmailConfirmationSpec({
    kind: 'SEND_EMAIL',
    subject: 'Worker Wage Confirmation',
    recipient: 'worker@farmfund.ng',
  });
  assert.equal(sendSpec.isDestructive, false);
  assert.match(sendSpec.description, /Worker Wage Confirmation/);
  assert.match(sendSpec.description, /worker@farmfund\.ng/);

  const delSpec = buildGmailConfirmationSpec({
    kind: 'DELETE_MESSAGE',
    subject: 'Old Notice',
  });
  assert.equal(delSpec.isDestructive, true);
  assert.match(delSpec.description, /cannot be undone/i);
});
