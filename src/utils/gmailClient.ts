import { clearGmailAccessToken } from '../firebase';
import {
  buildRawRfc2822Email,
  parseGmailMessage,
  type EmailDraftInput,
  type ParsedGmailMessage,
  type RawGmailMessage,
} from './gmailLogic';

const GMAIL_API_BASE = 'https://gmail.googleapis.com/gmail/v1/users/me';

export class GmailAuthRequiredError extends Error {
  constructor(message = 'Your Gmail session expired or lacks permission. Please sign in with Google again.') {
    super(message);
    this.name = 'GmailAuthRequiredError';
  }
}

export interface GmailUserProfile {
  emailAddress: string;
  messagesTotal: number;
  threadsTotal: number;
  historyId?: string;
}

export interface GmailLabel {
  id: string;
  name: string;
  type?: 'system' | 'user';
  messagesTotal?: number;
  messagesUnread?: number;
}

export interface GmailDraftSummary {
  id: string;
  message?: ParsedGmailMessage;
}

export interface GmailVacationSettings {
  enableAutoReply: boolean;
  responseSubject?: string;
  responseBodyPlainText?: string;
  restrictToContacts?: boolean;
  restrictToDomain?: boolean;
}

async function gmailFetch<T>(
  accessToken: string,
  path: string,
  init: RequestInit = {}
): Promise<T> {
  if (!accessToken) {
    throw new GmailAuthRequiredError();
  }

  const res = await fetch(`${GMAIL_API_BASE}${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${accessToken}`,
      ...(init.body ? { 'Content-Type': 'application/json' } : {}),
      ...(init.headers || {}),
    },
  });

  if (res.status === 401 || res.status === 403) {
    clearGmailAccessToken();
    let msg = 'Gmail authorization expired or missing required scope. Please reconnect your Google account.';
    try {
      const errBody = (await res.json()) as { error?: { message?: string } };
      if (errBody?.error?.message) {
        msg = `${errBody.error.message} Please reconnect Gmail.`;
      }
    } catch {
      // Ignore parse failure
    }
    throw new GmailAuthRequiredError(msg);
  }

  if (res.status === 204) {
    return undefined as T;
  }

  const text = await res.text();
  const payload = text ? (JSON.parse(text) as Record<string, unknown>) : {};

  if (!res.ok) {
    const errMessage =
      (payload as { error?: { message?: string } })?.error?.message ||
      `Gmail API request failed (${res.status}).`;
    throw new Error(errMessage);
  }

  return payload as T;
}

export async function getGmailProfile(accessToken: string): Promise<GmailUserProfile> {
  return gmailFetch<GmailUserProfile>(accessToken, '/profile');
}

export async function listGmailLabels(accessToken: string): Promise<GmailLabel[]> {
  const data = await gmailFetch<{ labels?: GmailLabel[] }>(accessToken, '/labels');
  return data.labels || [];
}

export async function createGmailLabel(accessToken: string, name: string): Promise<GmailLabel> {
  return gmailFetch<GmailLabel>(accessToken, '/labels', {
    method: 'POST',
    body: JSON.stringify({
      name: name.trim(),
      labelListVisibility: 'labelShow',
      messageListVisibility: 'show',
    }),
  });
}

export async function listGmailMessages(
  accessToken: string,
  options: {
    query?: string;
    labelId?: string;
    maxResults?: number;
  } = {}
): Promise<ParsedGmailMessage[]> {
  const params = new URLSearchParams();
  params.set('maxResults', String(options.maxResults ?? 20));
  if (options.query && options.query.trim()) {
    params.set('q', options.query.trim());
  }
  if (options.labelId && options.labelId !== 'ALL') {
    params.append('labelIds', options.labelId);
  }

  const listData = await gmailFetch<{
    messages?: Array<{ id: string; threadId: string }>;
  }>(accessToken, `/messages?${params.toString()}`);

  const refs = listData.messages || [];
  if (refs.length === 0) return [];

  const detailed = await Promise.all(
    refs.slice(0, 20).map((ref) =>
      gmailFetch<RawGmailMessage>(accessToken, `/messages/${encodeURIComponent(ref.id)}?format=full`)
    )
  );

  return detailed.map(parseGmailMessage);
}

export async function getGmailThread(
  accessToken: string,
  threadId: string
): Promise<ParsedGmailMessage[]> {
  const data = await gmailFetch<{ messages?: RawGmailMessage[] }>(
    accessToken,
    `/threads/${encodeURIComponent(threadId)}?format=full`
  );
  return (data.messages || []).map(parseGmailMessage);
}

export async function sendGmailMessage(
  accessToken: string,
  draft: EmailDraftInput,
  threadId?: string
): Promise<{ id: string; threadId: string }> {
  const raw = buildRawRfc2822Email(draft);
  return gmailFetch<{ id: string; threadId: string }>(accessToken, '/messages/send', {
    method: 'POST',
    body: JSON.stringify({
      raw,
      ...(threadId ? { threadId } : {}),
    }),
  });
}

export async function saveGmailDraft(
  accessToken: string,
  draft: EmailDraftInput,
  threadId?: string
): Promise<{ id: string }> {
  const raw = buildRawRfc2822Email(draft);
  return gmailFetch<{ id: string }>(accessToken, '/drafts', {
    method: 'POST',
    body: JSON.stringify({
      message: {
        raw,
        ...(threadId ? { threadId } : {}),
      },
    }),
  });
}

export async function listGmailDrafts(accessToken: string): Promise<GmailDraftSummary[]> {
  const data = await gmailFetch<{ drafts?: Array<{ id: string; message?: { id: string } }> }>(
    accessToken,
    '/drafts?maxResults=15'
  );
  const refs = data.drafts || [];
  if (refs.length === 0) return [];

  const fullDrafts = await Promise.all(
    refs.map(async (d) => {
      const full = await gmailFetch<{ id: string; message?: RawGmailMessage }>(
        accessToken,
        `/drafts/${encodeURIComponent(d.id)}`
      );
      return {
        id: full.id,
        message: full.message ? parseGmailMessage(full.message) : undefined,
      };
    })
  );
  return fullDrafts;
}

export async function modifyGmailMessageLabels(
  accessToken: string,
  messageId: string,
  changes: { addLabelIds?: string[]; removeLabelIds?: string[] }
): Promise<void> {
  await gmailFetch(accessToken, `/messages/${encodeURIComponent(messageId)}/modify`, {
    method: 'POST',
    body: JSON.stringify(changes),
  });
}

export async function trashGmailMessage(accessToken: string, messageId: string): Promise<void> {
  await gmailFetch(accessToken, `/messages/${encodeURIComponent(messageId)}/trash`, {
    method: 'POST',
  });
}

export async function deleteGmailMessage(accessToken: string, messageId: string): Promise<void> {
  await gmailFetch(accessToken, `/messages/${encodeURIComponent(messageId)}`, {
    method: 'DELETE',
  });
}

export async function getGmailVacationSettings(
  accessToken: string
): Promise<GmailVacationSettings> {
  return gmailFetch<GmailVacationSettings>(accessToken, '/settings/vacation');
}

export async function updateGmailVacationSettings(
  accessToken: string,
  settings: GmailVacationSettings
): Promise<GmailVacationSettings> {
  return gmailFetch<GmailVacationSettings>(accessToken, '/settings/vacation', {
    method: 'PUT',
    body: JSON.stringify(settings),
  });
}
