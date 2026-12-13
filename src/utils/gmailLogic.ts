export interface EmailDraftInput {
  from?: string;
  to: string;
  cc?: string;
  subject: string;
  body: string;
  inReplyTo?: string;
  references?: string;
}

export interface GmailHeaderEntry {
  name?: string;
  value?: string;
}

export interface GmailMessagePart {
  mimeType?: string;
  filename?: string;
  headers?: GmailHeaderEntry[];
  body?: {
    size?: number;
    data?: string;
  };
  parts?: GmailMessagePart[];
}

export interface RawGmailMessage {
  id: string;
  threadId: string;
  labelIds?: string[];
  snippet?: string;
  internalDate?: string;
  payload?: GmailMessagePart;
}

export interface ParsedGmailMessage {
  id: string;
  threadId: string;
  subject: string;
  from: string;
  to: string;
  date: string;
  messageIdHeader: string;
  snippet: string;
  body: string;
  labelIds: string[];
  isUnread: boolean;
  internalTimestampMs: number;
}

export type GmailMutationKind =
  | 'SEND_EMAIL'
  | 'SAVE_DRAFT'
  | 'TRASH_MESSAGE'
  | 'DELETE_MESSAGE'
  | 'ARCHIVE_MESSAGE'
  | 'MODIFY_LABELS'
  | 'CREATE_LABEL'
  | 'UPDATE_VACATION';

export interface GmailConfirmationSpec {
  kind: GmailMutationKind;
  title: string;
  description: string;
  confirmLabel: string;
  isDestructive: boolean;
}

const EMAIL_PATTERN = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/;

/**
 * Strips CR and LF characters to prevent RFC 2822 header injection.
 */
export function sanitizeEmailHeaderValue(value: string): string {
  return value.replace(/[\r\n]+/g, ' ').trim();
}

export function extractBareEmailAddress(addressOrFormatted: string): string {
  const cleaned = sanitizeEmailHeaderValue(addressOrFormatted);
  const bracketMatch = cleaned.match(/<([^<>]+)>/);
  return (bracketMatch ? bracketMatch[1] : cleaned).trim();
}

export function isValidEmailAddressList(raw: string): boolean {
  const parts = raw
    .split(',')
    .map((p) => extractBareEmailAddress(p))
    .filter(Boolean);
  if (parts.length === 0) return false;
  return parts.every((addr) => EMAIL_PATTERN.test(addr));
}

export function validateEmailDraftInput(input: EmailDraftInput): string | null {
  if (!input.to.trim()) {
    return 'Recipient email address ("To") is required.';
  }
  if (!isValidEmailAddressList(input.to)) {
    return 'Enter one or more valid comma-separated recipient email addresses.';
  }
  if (input.cc && input.cc.trim() && !isValidEmailAddressList(input.cc)) {
    return 'Enter valid comma-separated email addresses in "Cc".';
  }
  if (!input.subject.trim()) {
    return 'Email subject is required.';
  }
  if (!input.body.trim()) {
    return 'Email message body cannot be empty.';
  }
  return null;
}

/**
 * Encodes a UTF-8 string into URL-safe Base64 (RFC 4648 §5) without padding.
 * Works identically in Node.js and browser environments.
 */
export function encodeBase64Url(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  const base64 = btoa(binary);
  return base64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/**
 * Decodes a URL-safe Base64 string (RFC 4648 §5) back into UTF-8 text.
 */
export function decodeBase64Url(encoded: string): string {
  if (!encoded) return '';
  const normalized = encoded.replace(/-/g, '+').replace(/_/g, '/');
  const paddingNeeded = (4 - (normalized.length % 4)) % 4;
  const padded = normalized + '='.repeat(paddingNeeded);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new TextDecoder('utf-8', { fatal: false }).decode(bytes);
}

/**
 * Builds a base64url-encoded RFC 2822 MIME message suitable for Gmail messages.send / drafts.create.
 */
export function buildRawRfc2822Email(input: EmailDraftInput): string {
  const validationError = validateEmailDraftInput(input);
  if (validationError) {
    throw new Error(validationError);
  }

  const lines: string[] = [];
  if (input.from && input.from.trim()) {
    lines.push(`From: ${sanitizeEmailHeaderValue(input.from)}`);
  }
  lines.push(`To: ${sanitizeEmailHeaderValue(input.to)}`);
  if (input.cc && input.cc.trim()) {
    lines.push(`Cc: ${sanitizeEmailHeaderValue(input.cc)}`);
  }
  lines.push(`Subject: ${sanitizeEmailHeaderValue(input.subject)}`);
  if (input.inReplyTo && input.inReplyTo.trim()) {
    lines.push(`In-Reply-To: ${sanitizeEmailHeaderValue(input.inReplyTo)}`);
  }
  if (input.references && input.references.trim()) {
    lines.push(`References: ${sanitizeEmailHeaderValue(input.references)}`);
  }
  lines.push('MIME-Version: 1.0');
  lines.push('Content-Type: text/plain; charset="UTF-8"');
  lines.push('Content-Transfer-Encoding: 8bit');
  lines.push('');
  lines.push(input.body.replace(/\r\n/g, '\n'));

  return encodeBase64Url(lines.join('\r\n'));
}

export function extractHeader(
  headers: GmailHeaderEntry[] | undefined,
  headerName: string
): string {
  if (!headers || headers.length === 0) return '';
  const target = headerName.toLowerCase();
  const match = headers.find((h) => (h.name || '').toLowerCase() === target);
  return match?.value || '';
}

function stripBasicHtml(html: string): string {
  return html
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|tr|h[1-6])>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function extractPlainTextBody(payload?: GmailMessagePart): string {
  if (!payload) return '';

  const findPartByMime = (part: GmailMessagePart, mimePrefix: string): string | null => {
    if ((part.mimeType || '').toLowerCase() === mimePrefix && part.body?.data) {
      return decodeBase64Url(part.body.data);
    }
    if (part.parts && part.parts.length > 0) {
      for (const child of part.parts) {
        const found = findPartByMime(child, mimePrefix);
        if (found) return found;
      }
    }
    return null;
  };

  const plain = findPartByMime(payload, 'text/plain');
  if (plain) return plain.trim();

  const html = findPartByMime(payload, 'text/html');
  if (html) return stripBasicHtml(html);

  if (payload.body?.data) {
    return decodeBase64Url(payload.body.data).trim();
  }
  return '';
}

export function parseGmailMessage(raw: RawGmailMessage): ParsedGmailMessage {
  const headers = raw.payload?.headers;
  const labelIds = raw.labelIds || [];
  const extractedBody = extractPlainTextBody(raw.payload);

  return {
    id: raw.id,
    threadId: raw.threadId,
    subject: extractHeader(headers, 'Subject') || '(No Subject)',
    from: extractHeader(headers, 'From') || 'Unknown Sender',
    to: extractHeader(headers, 'To') || '',
    date: extractHeader(headers, 'Date') || '',
    messageIdHeader: extractHeader(headers, 'Message-ID') || extractHeader(headers, 'Message-Id'),
    snippet: raw.snippet || '',
    body: extractedBody || raw.snippet || '',
    labelIds,
    isUnread: labelIds.includes('UNREAD'),
    internalTimestampMs: Number(raw.internalDate || 0) || 0,
  };
}

/**
 * Generates clear, specific user-facing confirmation copy before any mutating or destructive Gmail action.
 */
export function buildGmailConfirmationSpec(params: {
  kind: GmailMutationKind;
  subject?: string;
  recipient?: string;
  labelName?: string;
  count?: number;
}): GmailConfirmationSpec {
  const subjectLabel = params.subject ? `"${params.subject}"` : 'this message';
  switch (params.kind) {
    case 'SEND_EMAIL':
      return {
        kind: 'SEND_EMAIL',
        title: 'Confirm Sending Email via Gmail',
        description: `Send email ${subjectLabel} to ${params.recipient || 'the specified recipient'} from your connected Gmail account?`,
        confirmLabel: 'Send Email',
        isDestructive: false,
      };
    case 'SAVE_DRAFT':
      return {
        kind: 'SAVE_DRAFT',
        title: 'Confirm Saving Gmail Draft',
        description: `Save ${subjectLabel} (${params.recipient || 'no recipient'}) to your Gmail Drafts folder?`,
        confirmLabel: 'Save Draft',
        isDestructive: false,
      };
    case 'TRASH_MESSAGE':
      return {
        kind: 'TRASH_MESSAGE',
        title: 'Move Email to Gmail Trash?',
        description: `Move ${subjectLabel} to Trash? You can restore it from Trash in Gmail within 30 days.`,
        confirmLabel: 'Move to Trash',
        isDestructive: true,
      };
    case 'DELETE_MESSAGE':
      return {
        kind: 'DELETE_MESSAGE',
        title: 'Permanently Delete Email?',
        description: `Permanently delete ${subjectLabel} from your Gmail account? This cannot be undone.`,
        confirmLabel: 'Delete Permanently',
        isDestructive: true,
      };
    case 'ARCHIVE_MESSAGE':
      return {
        kind: 'ARCHIVE_MESSAGE',
        title: 'Archive Email from Inbox?',
        description: `Remove ${subjectLabel} from your Gmail Inbox label while keeping it in All Mail?`,
        confirmLabel: 'Archive Email',
        isDestructive: false,
      };
    case 'MODIFY_LABELS':
      return {
        kind: 'MODIFY_LABELS',
        title: 'Update Gmail Message Labels?',
        description: `Apply label update (${params.labelName || 'label change'}) to ${subjectLabel}?`,
        confirmLabel: 'Update Labels',
        isDestructive: false,
      };
    case 'CREATE_LABEL':
      return {
        kind: 'CREATE_LABEL',
        title: 'Create New Gmail Label?',
        description: `Create custom Gmail label "${params.labelName || 'New Label'}" in your mailbox?`,
        confirmLabel: 'Create Label',
        isDestructive: false,
      };
    case 'UPDATE_VACATION':
      return {
        kind: 'UPDATE_VACATION',
        title: 'Update Gmail Auto-Responder Settings?',
        description: 'Save these vacation auto-responder settings to your Gmail account?',
        confirmLabel: 'Save Settings',
        isDestructive: false,
      };
  }
}
