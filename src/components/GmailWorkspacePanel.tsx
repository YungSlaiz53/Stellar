import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Archive,
  CheckCircle2,
  Copy,
  FolderPlus,
  Inbox,
  LogOut,
  Mail,
  MailOpen,
  PenSquare,
  RefreshCw,
  Reply,
  Search,
  Send,
  Settings,
  ShieldCheck,
  Star,
  Tag,
  Trash2,
  X,
} from 'lucide-react';
import {
  clearGmailAccessToken,
  connectGoogleGmail,
  connectGoogleGmailWithRedirect,
  FIREBASE_OAUTH_CLIENT_ID,
  FIREBASE_PROJECT_ID,
  formatFirebaseAuthError,
  getGmailAccessToken,
  initGmailAuth,
  type FirebaseAuthDiagnostic,
} from '../firebase';
import {
  createGmailLabel,
  deleteGmailMessage,
  getGmailProfile,
  getGmailThread,
  getGmailVacationSettings,
  GmailAuthRequiredError,
  listGmailDrafts,
  listGmailLabels,
  listGmailMessages,
  modifyGmailMessageLabels,
  saveGmailDraft,
  sendGmailMessage,
  trashGmailMessage,
  updateGmailVacationSettings,
  type GmailDraftSummary,
  type GmailLabel,
  type GmailUserProfile,
  type GmailVacationSettings,
} from '../utils/gmailClient';
import {
  buildGmailConfirmationSpec,
  extractBareEmailAddress,
  validateEmailDraftInput,
  type EmailDraftInput,
  type GmailConfirmationSpec,
  type ParsedGmailMessage,
} from '../utils/gmailLogic';
import type { UserRole } from '../types/farmfund';

export interface GmailPartnerContact {
  name: string;
  role: string;
  email?: string;
  contextLabel?: string;
}

interface GmailWorkspacePanelProps {
  userDisplayName: string;
  userRole: UserRole;
  userEmail?: string;
  partnerContacts?: GmailPartnerContact[];
}

interface PendingConfirmedAction {
  spec: GmailConfirmationSpec;
  execute: (token: string) => Promise<void>;
}

const SYSTEM_FOLDERS: Array<{
  id: string;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
}> = [
  { id: 'INBOX', label: 'Inbox', icon: Inbox },
  { id: 'STARRED', label: 'Starred', icon: Star },
  { id: 'SENT', label: 'Sent', icon: Send },
  { id: 'DRAFT', label: 'Drafts', icon: PenSquare },
  { id: 'TRASH', label: 'Trash', icon: Trash2 },
];

export const GmailWorkspacePanel: React.FC<GmailWorkspacePanelProps> = ({
  userDisplayName,
  userRole,
  userEmail,
  partnerContacts = [],
}) => {
  const [accessToken, setAccessToken] = useState<string | null>(() => getGmailAccessToken());
  const [needsAuth, setNeedsAuth] = useState<boolean>(() => !getGmailAccessToken());
  const [isConnecting, setIsConnecting] = useState<boolean>(false);

  const [profile, setProfile] = useState<GmailUserProfile | null>(null);
  const [labels, setLabels] = useState<GmailLabel[]>([]);
  const [messages, setMessages] = useState<ParsedGmailMessage[]>([]);
  const [activeFolderId, setActiveFolderId] = useState<string>('INBOX');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [appliedQuery, setAppliedQuery] = useState<string>('');

  const [selectedMessage, setSelectedMessage] = useState<ParsedGmailMessage | null>(null);
  const [threadMessages, setThreadMessages] = useState<ParsedGmailMessage[]>([]);
  const [loadingMailbox, setLoadingMailbox] = useState<boolean>(false);
  const [loadingThread, setLoadingThread] = useState<boolean>(false);
  const [executingMutation, setExecutingMutation] = useState<boolean>(false);

  // Compose state
  const [composerOpen, setComposerOpen] = useState<boolean>(false);
  const [composeTo, setComposeTo] = useState<string>('');
  const [composeCc, setComposeCc] = useState<string>('');
  const [composeSubject, setComposeSubject] = useState<string>('');
  const [composeBody, setComposeBody] = useState<string>('');
  const [replyThreadId, setReplyThreadId] = useState<string | undefined>(undefined);
  const [replyInReplyTo, setReplyInReplyTo] = useState<string | undefined>(undefined);

  // New label creator
  const [newLabelName, setNewLabelName] = useState<string>('');

  // Settings modal (Vacation auto-responder)
  const [settingsOpen, setSettingsOpen] = useState<boolean>(false);
  const [vacationSettings, setVacationSettings] = useState<GmailVacationSettings>({
    enableAutoReply: false,
    responseSubject: 'Out of farm / temporarily unavailable',
    responseBodyPlainText:
      'Thank you for your email via FarmFund. I am currently away from the field and will respond shortly.',
    restrictToContacts: false,
  });

  // Explicit user confirmation modal (required for all mutating / destructive operations)
  const [pendingAction, setPendingAction] = useState<PendingConfirmedAction | null>(null);

  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  const [authDiagnostic, setAuthDiagnostic] = useState<FirebaseAuthDiagnostic | null>(null);
  const [copiedOrigin, setCopiedOrigin] = useState<boolean>(false);

  const validContacts = useMemo(
    () =>
      partnerContacts.filter(
        (c) => Boolean(c.email && c.email.includes('@'))
      ),
    [partnerContacts]
  );

  const userLabels = useMemo(
    () => labels.filter((l) => l.type === 'user'),
    [labels]
  );

  useEffect(() => {
    const unsubscribe = initGmailAuth(
      (_user, token) => {
        setAccessToken(token);
        setNeedsAuth(false);
        setAuthDiagnostic(null);
      },
      () => {
        const current = getGmailAccessToken();
        setAccessToken(current);
        setNeedsAuth(!current);
      },
      (diag) => {
        setAuthDiagnostic(diag);
        setFeedback({ type: 'err', text: diag.userMessage });
      }
    );
    return () => unsubscribe();
  }, []);

  const handleAuthError = useCallback((err: unknown) => {
    if (err instanceof GmailAuthRequiredError) {
      setAccessToken(null);
      setNeedsAuth(true);
    }
    setFeedback({
      type: 'err',
      text: err instanceof Error ? err.message : 'Unable to complete Gmail operation.',
    });
  }, []);

  const refreshMailbox = useCallback(
    async (tokenOverride?: string, folderOverride?: string, queryOverride?: string) => {
      const token = tokenOverride || getGmailAccessToken() || accessToken;
      if (!token) {
        setNeedsAuth(true);
        return;
      }
      const targetFolder = folderOverride ?? activeFolderId;
      const targetQuery = queryOverride ?? appliedQuery;

      setLoadingMailbox(true);
      try {
        const [prof, lbls, msgs, drfts] = await Promise.all([
          getGmailProfile(token),
          listGmailLabels(token),
          targetFolder === 'DRAFT'
            ? Promise.resolve([])
            : listGmailMessages(token, {
                labelId: targetFolder,
                query: targetQuery,
                maxResults: 20,
              }),
          targetFolder === 'DRAFT' ? listGmailDrafts(token) : Promise.resolve<GmailDraftSummary[]>([]),
        ]);

        setProfile(prof);
        setLabels(lbls);
        if (targetFolder === 'DRAFT') {
          setMessages(
            drfts
              .map((d) => d.message)
              .filter((m): m is ParsedGmailMessage => Boolean(m))
          );
        } else {
          setMessages(msgs);
        }
        setNeedsAuth(false);
      } catch (err) {
        handleAuthError(err);
      } finally {
        setLoadingMailbox(false);
      }
    },
    [accessToken, activeFolderId, appliedQuery, handleAuthError]
  );

  useEffect(() => {
    if (accessToken && !needsAuth) {
      void refreshMailbox(accessToken, activeFolderId, appliedQuery);
    }
  }, [accessToken, needsAuth, activeFolderId, appliedQuery, refreshMailbox]);

  const handleConnectGoogle = async () => {
    setFeedback(null);
    setAuthDiagnostic(null);
    setIsConnecting(true);
    try {
      const { accessToken: freshToken } = await connectGoogleGmail();
      setAccessToken(freshToken);
      setNeedsAuth(false);
      setAuthDiagnostic(null);
      setFeedback({
        type: 'ok',
        text: 'Gmail connected for this active session.',
      });
      await refreshMailbox(freshToken, activeFolderId, appliedQuery);
    } catch (err) {
      const diag = formatFirebaseAuthError(err);
      setAuthDiagnostic(diag);
      setFeedback({
        type: 'err',
        text: diag.userMessage,
      });
    } finally {
      setIsConnecting(false);
    }
  };

  const handleConnectGoogleRedirect = async () => {
    setFeedback(null);
    try {
      await connectGoogleGmailWithRedirect();
    } catch (err) {
      const diag = formatFirebaseAuthError(err);
      setAuthDiagnostic(diag);
      setFeedback({ type: 'err', text: diag.userMessage });
    }
  };

  const copyOriginToClipboard = async (value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedOrigin(true);
      setTimeout(() => setCopiedOrigin(false), 2000);
    } catch {
      // Clipboard unavailable
    }
  };

  const handleDisconnectGmail = () => {
    clearGmailAccessToken();
    setAccessToken(null);
    setNeedsAuth(true);
    setProfile(null);
    setLabels([]);
    setMessages([]);
    setSelectedMessage(null);
    setThreadMessages([]);
    setFeedback({ type: 'ok', text: 'Gmail disconnected from this session.' });
  };

  const handleOpenMessage = async (msg: ParsedGmailMessage) => {
    setSelectedMessage(msg);
    const token = getGmailAccessToken() || accessToken;
    if (!token) {
      setNeedsAuth(true);
      return;
    }
    setLoadingThread(true);
    try {
      const thr = await getGmailThread(token, msg.threadId);
      setThreadMessages(thr.length > 0 ? thr : [msg]);
    } catch (err) {
      setThreadMessages([msg]);
      handleAuthError(err);
    } finally {
      setLoadingThread(false);
    }
  };

  const openReplyComposer = (msg: ParsedGmailMessage) => {
    const replyRecipient = extractBareEmailAddress(msg.from);
    setComposeTo(replyRecipient);
    setComposeCc('');
    setComposeSubject(msg.subject.startsWith('Re:') ? msg.subject : `Re: ${msg.subject}`);
    setComposeBody('');
    setReplyThreadId(msg.threadId);
    setReplyInReplyTo(msg.messageIdHeader || undefined);
    setComposerOpen(true);
  };

  const openBlankComposer = (prefillTo = '', prefillSubject = '', prefillBody = '') => {
    setComposeTo(prefillTo);
    setComposeCc('');
    setComposeSubject(prefillSubject);
    setComposeBody(prefillBody);
    setReplyThreadId(undefined);
    setReplyInReplyTo(undefined);
    setComposerOpen(true);
  };

  const applyRoleTemplate = (templateId: 'support' | 'wage' | 'supervision') => {
    if (templateId === 'support') {
      setComposeSubject(`FarmFund Support Update (${userRole})`);
      setComposeBody(
        `Hello,\n\nI am writing from my FarmFund ${userRole} account (${userDisplayName}) regarding our farm sponsorship arrangement.\n\nBest regards,\n${userDisplayName}`
      );
    } else if (templateId === 'wage') {
      setComposeSubject('FarmFund Worker Wage & Schedule Confirmation');
      setComposeBody(
        `Hello,\n\nPlease find the latest update on the farm work schedule and Bitcoin/Lightning wage settlement on FarmFund.\n\nBest regards,\n${userDisplayName}`
      );
    } else {
      setComposeSubject('FarmFund Field Supervision Report Summary');
      setComposeBody(
        `Hello,\n\nHere is the latest verified field inspection note and crop progress update.\n\nBest regards,\n${userDisplayName}`
      );
    }
  };

  const requestSendEmail = () => {
    setFeedback(null);
    const draft: EmailDraftInput = {
      from: profile?.emailAddress || userEmail,
      to: composeTo.trim(),
      cc: composeCc.trim() || undefined,
      subject: composeSubject.trim(),
      body: composeBody.trim(),
      inReplyTo: replyInReplyTo,
      references: replyInReplyTo,
    };
    const err = validateEmailDraftInput(draft);
    if (err) {
      setFeedback({ type: 'err', text: err });
      return;
    }

    setPendingAction({
      spec: buildGmailConfirmationSpec({
        kind: 'SEND_EMAIL',
        subject: draft.subject,
        recipient: draft.to,
      }),
      execute: async (token) => {
        await sendGmailMessage(token, draft, replyThreadId);
        setComposerOpen(false);
        setComposeTo('');
        setComposeCc('');
        setComposeSubject('');
        setComposeBody('');
        setReplyThreadId(undefined);
        setReplyInReplyTo(undefined);
        setFeedback({ type: 'ok', text: `Email sent to ${draft.to} via Gmail.` });
        await refreshMailbox(token, activeFolderId, appliedQuery);
      },
    });
  };

  const requestSaveDraft = () => {
    setFeedback(null);
    const draft: EmailDraftInput = {
      from: profile?.emailAddress || userEmail,
      to: composeTo.trim(),
      cc: composeCc.trim() || undefined,
      subject: composeSubject.trim() || '(Draft)',
      body: composeBody.trim() || ' ',
      inReplyTo: replyInReplyTo,
      references: replyInReplyTo,
    };
    const err = validateEmailDraftInput(draft);
    if (err) {
      setFeedback({ type: 'err', text: err });
      return;
    }

    setPendingAction({
      spec: buildGmailConfirmationSpec({
        kind: 'SAVE_DRAFT',
        subject: draft.subject,
        recipient: draft.to,
      }),
      execute: async (token) => {
        await saveGmailDraft(token, draft, replyThreadId);
        setComposerOpen(false);
        setFeedback({ type: 'ok', text: `Draft "${draft.subject}" saved in Gmail Drafts.` });
        await refreshMailbox(token, activeFolderId, appliedQuery);
      },
    });
  };

  const requestTrashMessage = (msg: ParsedGmailMessage) => {
    setPendingAction({
      spec: buildGmailConfirmationSpec({
        kind: 'TRASH_MESSAGE',
        subject: msg.subject,
      }),
      execute: async (token) => {
        await trashGmailMessage(token, msg.id);
        if (selectedMessage?.id === msg.id) {
          setSelectedMessage(null);
          setThreadMessages([]);
        }
        setFeedback({ type: 'ok', text: `Moved "${msg.subject}" to Gmail Trash.` });
        await refreshMailbox(token, activeFolderId, appliedQuery);
      },
    });
  };

  const requestPermanentDeleteMessage = (msg: ParsedGmailMessage) => {
    setPendingAction({
      spec: buildGmailConfirmationSpec({
        kind: 'DELETE_MESSAGE',
        subject: msg.subject,
      }),
      execute: async (token) => {
        await deleteGmailMessage(token, msg.id);
        if (selectedMessage?.id === msg.id) {
          setSelectedMessage(null);
          setThreadMessages([]);
        }
        setFeedback({ type: 'ok', text: `Permanently deleted "${msg.subject}" from Gmail.` });
        await refreshMailbox(token, activeFolderId, appliedQuery);
      },
    });
  };

  const requestArchiveMessage = (msg: ParsedGmailMessage) => {
    setPendingAction({
      spec: buildGmailConfirmationSpec({
        kind: 'ARCHIVE_MESSAGE',
        subject: msg.subject,
      }),
      execute: async (token) => {
        await modifyGmailMessageLabels(token, msg.id, { removeLabelIds: ['INBOX'] });
        setSelectedMessage(null);
        setThreadMessages([]);
        setFeedback({ type: 'ok', text: `Archived "${msg.subject}" from Inbox.` });
        await refreshMailbox(token, activeFolderId, appliedQuery);
      },
    });
  };

  const requestToggleRead = (msg: ParsedGmailMessage) => {
    const markingRead = msg.isUnread;
    setPendingAction({
      spec: buildGmailConfirmationSpec({
        kind: 'MODIFY_LABELS',
        subject: msg.subject,
        labelName: markingRead ? 'Mark as Read' : 'Mark as Unread',
      }),
      execute: async (token) => {
        await modifyGmailMessageLabels(
          token,
          msg.id,
          markingRead ? { removeLabelIds: ['UNREAD'] } : { addLabelIds: ['UNREAD'] }
        );
        setFeedback({
          type: 'ok',
          text: `"${msg.subject}" marked as ${markingRead ? 'read' : 'unread'}.`,
        });
        await refreshMailbox(token, activeFolderId, appliedQuery);
      },
    });
  };

  const requestCreateLabel = (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = newLabelName.trim();
    if (!cleaned) return;
    setPendingAction({
      spec: buildGmailConfirmationSpec({
        kind: 'CREATE_LABEL',
        labelName: cleaned,
      }),
      execute: async (token) => {
        await createGmailLabel(token, cleaned);
        setNewLabelName('');
        setFeedback({ type: 'ok', text: `Created Gmail label "${cleaned}".` });
        await refreshMailbox(token, activeFolderId, appliedQuery);
      },
    });
  };

  const handleOpenSettings = async () => {
    setSettingsOpen(true);
    const token = getGmailAccessToken() || accessToken;
    if (!token) return;
    try {
      const current = await getGmailVacationSettings(token);
      setVacationSettings({
        enableAutoReply: Boolean(current.enableAutoReply),
        responseSubject: current.responseSubject || 'Out of farm / temporarily unavailable',
        responseBodyPlainText: current.responseBodyPlainText || '',
        restrictToContacts: Boolean(current.restrictToContacts),
      });
    } catch {
      // Non-fatal fallback to defaults
    }
  };

  const requestSaveVacationSettings = (e: React.FormEvent) => {
    e.preventDefault();
    setPendingAction({
      spec: buildGmailConfirmationSpec({ kind: 'UPDATE_VACATION' }),
      execute: async (token) => {
        await updateGmailVacationSettings(token, vacationSettings);
        setSettingsOpen(false);
        setFeedback({ type: 'ok', text: 'Updated Gmail auto-responder settings.' });
      },
    });
  };

  const confirmAndRunPendingAction = async () => {
    if (!pendingAction) return;
    const token = getGmailAccessToken() || accessToken;
    if (!token) {
      setPendingAction(null);
      setNeedsAuth(true);
      return;
    }

    setExecutingMutation(true);
    try {
      await pendingAction.execute(token);
      setPendingAction(null);
    } catch (err) {
      setPendingAction(null);
      handleAuthError(err);
    } finally {
      setExecutingMutation(false);
    }
  };

  // Unauthenticated / Token Missing View with Official Google Sign-In Button
  if (needsAuth || !accessToken) {
    return (
      <div className="space-y-6">
        <div className="rounded-3xl border border-emerald-900/15 bg-white p-6 sm:p-10">
          <div className="mx-auto max-w-xl text-center">
            <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-[#EAF6EC] text-[#159B42]">
              <Mail className="h-7 w-7" />
            </div>
            <h2 className="mt-4 font-display text-2xl font-bold text-[#243629]">
              Connect Gmail to Your {userRole} Workspace
            </h2>
            <p className="mt-2 text-sm leading-relaxed text-[#718071]">
              Read threads, send farm support or wage notifications, organize mailbox labels, and
              manage drafts directly from FarmFund. Access tokens stay strictly in memory for your
              active browser session and require confirmation before sending or deleting any email.
            </p>

            {feedback && (
              <div
                role={feedback.type === 'err' ? 'alert' : 'status'}
                className={`mt-5 rounded-xl px-4 py-3 text-xs font-semibold ${
                  feedback.type === 'err'
                    ? 'border border-red-200 bg-red-50 text-red-800'
                    : 'border border-emerald-200 bg-[#EAF6EC] text-[#116B32]'
                }`}
              >
                {feedback.text}
              </div>
            )}

            <div className="mt-6 flex flex-col items-center justify-center gap-3">
              <button
                type="button"
                onClick={() => void handleConnectGoogle()}
                disabled={isConnecting}
                className="gsi-material-button inline-flex items-center justify-center gap-3 rounded-xl border border-[#747775] bg-white px-5 py-2.5 text-sm font-semibold text-[#1F1F1F] shadow-xs transition-colors hover:bg-slate-50 focus:outline-2 focus:outline-[#159B42] disabled:opacity-60"
              >
                <div className="gsi-material-button-state" />
                <div className="gsi-material-button-content-wrapper flex items-center gap-3">
                  <div className="gsi-material-button-icon h-5 w-5 shrink-0">
                    <svg
                      version="1.1"
                      xmlns="http://www.w3.org/2000/svg"
                      viewBox="0 0 48 48"
                      className="block h-5 w-5"
                    >
                      <path
                        fill="#EA4335"
                        d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"
                      />
                      <path
                        fill="#4285F4"
                        d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"
                      />
                      <path
                        fill="#FBBC05"
                        d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"
                      />
                      <path
                        fill="#34A853"
                        d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"
                      />
                      <path fill="none" d="M0 0h48v48H0z" />
                    </svg>
                  </div>
                  <span className="gsi-material-button-contents">
                    {isConnecting ? 'Connecting Google Account...' : 'Sign in with Google'}
                  </span>
                </div>
              </button>

              {authDiagnostic?.isPopupBlocked && (
                <button
                  type="button"
                  onClick={() => void handleConnectGoogleRedirect()}
                  className="text-xs font-bold text-[#159B42] hover:underline"
                >
                  Popup blocked? Continue with Full-Page Google Redirect
                </button>
              )}
            </div>

            {authDiagnostic?.isConfigurationNotFound && (
              <div className="mt-5 rounded-2xl border border-red-200 bg-red-50 p-4 text-left text-xs text-red-950">
                <div className="flex items-center gap-2 font-bold text-red-900">
                  <AlertTriangle className="h-4 w-4 shrink-0" />
                  <span>Firebase Authentication Not Enabled in Console</span>
                </div>
                <p className="mt-1.5 leading-relaxed">
                  Project{' '}
                  <code className="rounded bg-white px-1.5 py-0.5 font-mono font-bold">
                    {FIREBASE_PROJECT_ID || 'farmfund-1e9cb'}
                  </code>{' '}
                  returned <strong>auth/configuration-not-found</strong>. Open{' '}
                  <strong>Firebase Console → Authentication → Get started</strong>, enable the{' '}
                  <strong>Google</strong> sign-in provider, and add{' '}
                  <code className="rounded bg-white px-1.5 py-0.5 font-mono font-bold">
                    {authDiagnostic.currentHost}
                  </code>{' '}
                  under <strong>Settings → Authorized domains</strong>.
                </p>
              </div>
            )}

            {authDiagnostic?.isDomainBlocked && (
              <div className="mt-5 rounded-2xl border border-amber-300 bg-amber-50 p-4 text-left text-xs text-amber-950">
                <div className="flex items-center gap-2 font-bold text-amber-900">
                  <AlertTriangle className="h-4 w-4 shrink-0" />
                  <span>Vercel / Custom Domain Allowlist Required</span>
                </div>
                <p className="mt-1.5 leading-relaxed">
                  To authorize Google Sign-In &amp; Gmail on this host, add{' '}
                  <code className="rounded bg-white px-1.5 py-0.5 font-mono font-bold">
                    {authDiagnostic.currentHost}
                  </code>{' '}
                  in <strong>Firebase Console ({FIREBASE_PROJECT_ID}) → Authentication → Settings → Authorized domains</strong>, and add{' '}
                  <code className="rounded bg-white px-1.5 py-0.5 font-mono font-bold">
                    {authDiagnostic.currentOrigin}
                  </code>{' '}
                  under <strong>Google Cloud Credentials{FIREBASE_OAUTH_CLIENT_ID ? ` (${FIREBASE_OAUTH_CLIENT_ID.slice(0, 18)}...)` : ''} → Authorized JavaScript origins</strong>.
                </p>
                <div className="mt-2.5 flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => void copyOriginToClipboard(authDiagnostic.currentHost)}
                    className="inline-flex items-center gap-1 rounded-lg border border-amber-300 bg-white px-2.5 py-1 font-bold text-amber-900 hover:bg-amber-100"
                  >
                    <Copy className="h-3 w-3" />
                    <span>{copiedOrigin ? 'Copied Host!' : `Copy ${authDiagnostic.currentHost}`}</span>
                  </button>
                </div>
              </div>
            )}

            <div className="mt-6 grid grid-cols-1 gap-3 text-left sm:grid-cols-3">
              <div className="rounded-xl border border-slate-200 bg-[#F5F8F3] p-3.5 text-xs">
                <p className="font-bold text-[#243629]">Read &amp; Search</p>
                <p className="mt-1 text-[#718071]">
                  Browse Inbox, Sent, Drafts, and search partner threads instantly.
                </p>
              </div>
              <div className="rounded-xl border border-slate-200 bg-[#F5F8F3] p-3.5 text-xs">
                <p className="font-bold text-[#243629]">Guided Compose</p>
                <p className="mt-1 text-[#718071]">
                  Email Farmers, Workers, Supervisors, or Sponsors with one click.
                </p>
              </div>
              <div className="rounded-xl border border-slate-200 bg-[#F5F8F3] p-3.5 text-xs">
                <p className="font-bold text-[#243629]">Explicit Confirmation</p>
                <p className="mt-1 text-[#718071]">
                  Every send, label change, archive, or delete requires approval.
                </p>
              </div>
            </div>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-5">
      {/* Gmail Header Strip */}
      <div className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-emerald-900/15 bg-white p-5">
        <div className="flex items-center gap-3 min-w-0">
          <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-[#EAF6EC] text-[#159B42]">
            <Mail className="h-5 w-5" />
          </div>
          <div className="min-w-0">
            <h2 className="truncate text-lg font-bold text-[#243629]">
              Gmail Workspace
            </h2>
            <p className="truncate text-xs text-[#718071]">
              Connected as{' '}
              <strong className="font-mono text-[#116B32]">
                {profile?.emailAddress || userEmail || 'Google Account'}
              </strong>{' '}
              {profile
                ? `· ${profile.messagesTotal.toLocaleString('en-US')} messages`
                : ''}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => openBlankComposer()}
            className="inline-flex items-center gap-1.5 rounded-xl bg-[#159B42] px-4 py-2 text-xs font-bold text-white transition-colors hover:bg-[#116B32]"
          >
            <PenSquare className="h-3.5 w-3.5" />
            <span>Compose Email</span>
          </button>
          <button
            type="button"
            onClick={() => void refreshMailbox()}
            disabled={loadingMailbox}
            className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-[#F5F8F3] px-3 py-2 text-xs font-bold text-[#243629] hover:bg-[#EAF6EC] disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 text-[#159B42] ${loadingMailbox ? 'animate-spin' : ''}`} />
            <span>Refresh</span>
          </button>
          <button
            type="button"
            onClick={() => void handleOpenSettings()}
            className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-bold text-[#243629] hover:bg-slate-50"
          >
            <Settings className="h-3.5 w-3.5 text-[#718071]" />
            <span>Auto-Responder</span>
          </button>
          <button
            type="button"
            onClick={handleDisconnectGmail}
            className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-bold text-[#718071] hover:bg-red-50 hover:text-red-700"
          >
            <LogOut className="h-3.5 w-3.5" />
            <span>Disconnect</span>
          </button>
        </div>
      </div>

      {feedback && (
        <div
          role={feedback.type === 'err' ? 'alert' : 'status'}
          className={`flex items-center justify-between gap-3 rounded-xl px-4 py-3 text-xs font-semibold ${
            feedback.type === 'err'
              ? 'border border-red-200 bg-red-50 text-red-800'
              : 'border border-emerald-200 bg-[#EAF6EC] text-[#116B32]'
          }`}
        >
          <span>{feedback.text}</span>
          <button
            type="button"
            onClick={() => setFeedback(null)}
            className="font-bold hover:underline"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Main Split Workspace */}
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
        {/* Folders & Labels Rail */}
        <aside className="space-y-4 lg:col-span-3">
          <div className="rounded-2xl border border-slate-200 bg-white p-4">
            <p className="text-[11px] font-bold uppercase tracking-wider text-[#718071]">
              Mailboxes
            </p>
            <div className="mt-2.5 space-y-1">
              {SYSTEM_FOLDERS.map(({ id, label, icon: Icon }) => {
                const labelMeta = labels.find((l) => l.id === id);
                const unread = labelMeta?.messagesUnread || 0;
                const active = activeFolderId === id;
                return (
                  <button
                    key={id}
                    type="button"
                    onClick={() => {
                      setActiveFolderId(id);
                      setSelectedMessage(null);
                      setThreadMessages([]);
                    }}
                    className={`flex w-full items-center justify-between rounded-xl px-3 py-2 text-xs font-semibold transition-colors ${
                      active
                        ? 'bg-[#EAF6EC] font-bold text-[#116B32]'
                        : 'text-[#243629] hover:bg-[#F5F8F3]'
                    }`}
                  >
                    <span className="flex items-center gap-2">
                      <Icon className="h-3.5 w-3.5" />
                      <span>{label}</span>
                    </span>
                    {unread > 0 && (
                      <span className="font-mono text-[11px] font-bold text-[#159B42] tabular-nums">
                        {unread}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>

            {userLabels.length > 0 && (
              <div className="mt-4 border-t border-slate-100 pt-3">
                <p className="text-[11px] font-bold uppercase tracking-wider text-[#718071]">
                  Custom Labels
                </p>
                <div className="mt-2 max-h-40 space-y-1 overflow-y-auto">
                  {userLabels.map((lbl) => (
                    <button
                      key={lbl.id}
                      type="button"
                      onClick={() => {
                        setActiveFolderId(lbl.id);
                        setSelectedMessage(null);
                        setThreadMessages([]);
                      }}
                      className={`flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left text-xs font-medium ${
                        activeFolderId === lbl.id
                          ? 'bg-[#EAF6EC] font-bold text-[#116B32]'
                          : 'text-[#243629] hover:bg-[#F5F8F3]'
                      }`}
                    >
                      <span className="flex items-center gap-1.5 truncate">
                        <Tag className="h-3 w-3 shrink-0 text-[#159B42]" />
                        <span className="truncate">{lbl.name}</span>
                      </span>
                    </button>
                  ))}
                </div>
              </div>
            )}

            <form onSubmit={requestCreateLabel} className="mt-4 border-t border-slate-100 pt-3">
              <label className="block text-[11px] font-bold text-[#718071]">
                Create Label
              </label>
              <div className="mt-1.5 flex gap-1.5">
                <input
                  type="text"
                  value={newLabelName}
                  onChange={(e) => setNewLabelName(e.target.value)}
                  placeholder="e.g. Harvest 2027"
                  className="min-w-0 flex-1 rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs focus:border-[#159B42] focus:outline-hidden"
                />
                <button
                  type="submit"
                  disabled={!newLabelName.trim()}
                  aria-label="Create Gmail Label"
                  className="rounded-lg bg-[#159B42] p-1.5 text-white hover:bg-[#116B32] disabled:opacity-40"
                >
                  <FolderPlus className="h-4 w-4" />
                </button>
              </div>
            </form>
          </div>

          {validContacts.length > 0 && (
            <div className="rounded-2xl border border-slate-200 bg-white p-4">
              <p className="text-[11px] font-bold uppercase tracking-wider text-[#718071]">
                FarmFund Contacts ({validContacts.length})
              </p>
              <div className="mt-2 max-h-48 space-y-1.5 overflow-y-auto">
                {validContacts.slice(0, 8).map((c, idx) => (
                  <button
                    key={`${c.email}-${idx}`}
                    type="button"
                    onClick={() =>
                      openBlankComposer(
                        c.email || '',
                        c.contextLabel ? `FarmFund: ${c.contextLabel}` : ''
                      )
                    }
                    className="w-full rounded-xl border border-slate-200 bg-[#F5F8F3] p-2.5 text-left text-xs transition-colors hover:border-[#159B42]/40 hover:bg-[#EAF6EC]"
                  >
                    <p className="truncate font-bold text-[#243629]">{c.name}</p>
                    <p className="truncate text-[11px] text-[#718071]">
                      {c.role} · {c.email}
                    </p>
                  </button>
                ))}
              </div>
            </div>
          )}
        </aside>

        {/* Message List & Reader */}
        <div className="space-y-4 lg:col-span-9">
          {/* Search Bar */}
          <form
            onSubmit={(e) => {
              e.preventDefault();
              setAppliedQuery(searchQuery);
            }}
            className="flex flex-wrap items-center gap-2 rounded-2xl border border-slate-200 bg-white p-3"
          >
            <div className="relative min-w-0 flex-1">
              <Search className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-[#718071]" />
              <input
                type="search"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search Gmail (e.g. from:sponsor is:unread harvest)..."
                className="w-full rounded-xl border border-slate-200 bg-[#F5F8F3] py-2 pr-3 pl-9 text-xs text-[#243629] focus:border-[#159B42] focus:bg-white focus:outline-hidden"
              />
            </div>
            <button
              type="submit"
              className="rounded-xl bg-[#159B42] px-4 py-2 text-xs font-bold text-white hover:bg-[#116B32]"
            >
              Search
            </button>
            {appliedQuery && (
              <button
                type="button"
                onClick={() => {
                  setSearchQuery('');
                  setAppliedQuery('');
                }}
                className="rounded-xl border border-slate-200 px-3 py-2 text-xs font-semibold text-[#718071] hover:bg-slate-50"
              >
                Clear
              </button>
            )}
          </form>

          {/* Two-Column List + Thread Viewer */}
          <div className="grid grid-cols-1 gap-4 xl:grid-cols-12">
            <div className="rounded-2xl border border-slate-200 bg-white p-4 xl:col-span-5">
              <div className="flex items-center justify-between border-b border-slate-100 pb-2.5">
                <span className="text-xs font-bold text-[#243629]">
                  {SYSTEM_FOLDERS.find((f) => f.id === activeFolderId)?.label || 'Messages'} (
                  {messages.length})
                </span>
                <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#116B32]">
                  <ShieldCheck className="h-3.5 w-3.5" />
                  Live Gmail
                </span>
              </div>

              {loadingMailbox ? (
                <p className="py-10 text-center text-xs text-[#718071]">
                  Loading messages from Gmail...
                </p>
              ) : messages.length === 0 ? (
                <div className="my-4 rounded-xl border border-dashed border-slate-200 p-6 text-center text-xs text-[#718071]">
                  No emails matched this folder or search query.
                </div>
              ) : (
                <div className="mt-3 max-h-[520px] space-y-2 overflow-y-auto pr-1">
                  {messages.map((msg) => {
                    const isSelected = selectedMessage?.id === msg.id;
                    return (
                      <button
                        key={msg.id}
                        type="button"
                        onClick={() => void handleOpenMessage(msg)}
                        className={`w-full rounded-xl border p-3 text-left transition-colors ${
                          isSelected
                            ? 'border-[#159B42] bg-[#EAF6EC]'
                            : msg.isUnread
                              ? 'border-emerald-200 bg-[#F5F8F3] hover:bg-[#EAF6EC]/60'
                              : 'border-slate-200 bg-white hover:bg-[#F5F8F3]'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="truncate text-xs font-bold text-[#243629]">
                            {msg.from}
                          </span>
                          {msg.isUnread && (
                            <span className="h-2 w-2 shrink-0 rounded-full bg-[#159B42]" />
                          )}
                        </div>
                        <p className="mt-0.5 truncate text-xs font-semibold text-[#116B32]">
                          {msg.subject}
                        </p>
                        <p className="mt-1 line-clamp-2 text-[11px] text-[#718071]">
                          {msg.snippet || msg.body}
                        </p>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>

            <div className="rounded-2xl border border-slate-200 bg-white p-5 xl:col-span-7">
              {!selectedMessage ? (
                <div className="flex h-full min-h-[320px] flex-col items-center justify-center text-center text-xs text-[#718071]">
                  <MailOpen className="h-8 w-8 text-[#159B42]/60" />
                  <p className="mt-2 font-semibold text-[#243629]">
                    Select an email to read the full thread
                  </p>
                  <p className="mt-1 max-w-xs">
                    Or click &ldquo;Compose Email&rdquo; above to send a message via your connected
                    Gmail account.
                  </p>
                </div>
              ) : (
                <div className="space-y-4">
                  <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-100 pb-4">
                    <div className="min-w-0 flex-1">
                      <h3 className="break-words text-base font-bold text-[#243629]">
                        {selectedMessage.subject}
                      </h3>
                      <p className="mt-1 text-xs text-[#718071]">
                        Thread messages: {threadMessages.length}
                      </p>
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => openReplyComposer(selectedMessage)}
                        className="inline-flex items-center gap-1 rounded-lg bg-[#159B42] px-3 py-1.5 text-xs font-bold text-white hover:bg-[#116B32]"
                      >
                        <Reply className="h-3.5 w-3.5" />
                        <span>Reply</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => requestToggleRead(selectedMessage)}
                        className="rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-semibold text-[#243629] hover:bg-slate-50"
                      >
                        {selectedMessage.isUnread ? 'Mark Read' : 'Mark Unread'}
                      </button>
                      {activeFolderId === 'INBOX' && (
                        <button
                          type="button"
                          onClick={() => requestArchiveMessage(selectedMessage)}
                          className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-semibold text-[#243629] hover:bg-slate-50"
                        >
                          <Archive className="h-3.5 w-3.5" />
                          <span>Archive</span>
                        </button>
                      )}
                      {activeFolderId !== 'TRASH' ? (
                        <button
                          type="button"
                          onClick={() => requestTrashMessage(selectedMessage)}
                          className="inline-flex items-center gap-1 rounded-lg border border-red-200 bg-red-50 px-2.5 py-1.5 text-xs font-semibold text-red-800 hover:bg-red-100"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                          <span>Trash</span>
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() => requestPermanentDeleteMessage(selectedMessage)}
                          className="inline-flex items-center gap-1 rounded-lg border border-red-300 bg-red-600 px-2.5 py-1.5 text-xs font-bold text-white hover:bg-red-700"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                          <span>Delete Forever</span>
                        </button>
                      )}
                    </div>
                  </div>

                  {loadingThread ? (
                    <p className="py-6 text-xs text-[#718071]">Loading full conversation...</p>
                  ) : (
                    <div className="max-h-[440px] space-y-3 overflow-y-auto pr-1">
                      {threadMessages.map((tm) => (
                        <div
                          key={tm.id}
                          className="rounded-xl border border-slate-200 bg-[#F5F8F3] p-4 text-xs"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200/70 pb-2">
                            <span className="font-bold text-[#243629]">{tm.from}</span>
                            <span className="font-mono text-[11px] text-[#718071]">{tm.date}</span>
                          </div>
                          {tm.to && (
                            <p className="mt-1 text-[11px] text-[#718071]">To: {tm.to}</p>
                          )}
                          <pre className="mt-3 whitespace-pre-wrap font-sans text-xs leading-relaxed text-[#243629]">
                            {tm.body}
                          </pre>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* Compose / Reply Modal */}
      {composerOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="gmail-composer-title"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4"
        >
          <div className="w-full max-w-2xl rounded-2xl border border-slate-200 bg-white p-6 shadow-xl">
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <h3 id="gmail-composer-title" className="text-base font-bold text-[#243629]">
                {replyThreadId ? 'Reply via Gmail' : 'Compose New Email'}
              </h3>
              <button
                type="button"
                onClick={() => setComposerOpen(false)}
                aria-label="Close Composer"
                className="rounded-lg p-1 text-[#718071] hover:bg-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="mt-4 space-y-3 text-xs">
              {validContacts.length > 0 && (
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-semibold text-[#718071]">Quick recipient:</span>
                  <select
                    aria-label="Select FarmFund partner email"
                    value=""
                    onChange={(e) => {
                      if (e.target.value) setComposeTo(e.target.value);
                    }}
                    className="rounded-lg border border-slate-300 bg-[#F5F8F3] px-2.5 py-1.5 text-xs"
                  >
                    <option value="">Choose FarmFund partner...</option>
                    {validContacts.map((c, idx) => (
                      <option key={`${c.email}-${idx}`} value={c.email || ''}>
                        {c.name} ({c.role}) — {c.email}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              <div className="flex flex-wrap items-center gap-2">
                <span className="font-semibold text-[#718071]">Templates:</span>
                <button
                  type="button"
                  onClick={() => applyRoleTemplate('support')}
                  className="rounded-lg border border-slate-200 bg-[#F5F8F3] px-2.5 py-1 font-semibold text-[#243629] hover:bg-[#EAF6EC]"
                >
                  Support Update
                </button>
                <button
                  type="button"
                  onClick={() => applyRoleTemplate('wage')}
                  className="rounded-lg border border-slate-200 bg-[#F5F8F3] px-2.5 py-1 font-semibold text-[#243629] hover:bg-[#EAF6EC]"
                >
                  Wage &amp; Schedule
                </button>
                <button
                  type="button"
                  onClick={() => applyRoleTemplate('supervision')}
                  className="rounded-lg border border-slate-200 bg-[#F5F8F3] px-2.5 py-1 font-semibold text-[#243629] hover:bg-[#EAF6EC]"
                >
                  Supervision Summary
                </button>
              </div>

              <div>
                <label className="block font-semibold text-[#243629]">To *</label>
                <input
                  type="text"
                  value={composeTo}
                  onChange={(e) => setComposeTo(e.target.value)}
                  placeholder="recipient@example.com"
                  className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-2 text-xs focus:border-[#159B42] focus:outline-hidden"
                />
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label className="block font-semibold text-[#243629]">Cc</label>
                  <input
                    type="text"
                    value={composeCc}
                    onChange={(e) => setComposeCc(e.target.value)}
                    placeholder="optional@example.com"
                    className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-2 text-xs focus:border-[#159B42] focus:outline-hidden"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-[#243629]">Subject *</label>
                  <input
                    type="text"
                    value={composeSubject}
                    onChange={(e) => setComposeSubject(e.target.value)}
                    placeholder="Subject line"
                    className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-2 text-xs focus:border-[#159B42] focus:outline-hidden"
                  />
                </div>
              </div>

              <div>
                <label className="block font-semibold text-[#243629]">Message Body *</label>
                <textarea
                  rows={6}
                  value={composeBody}
                  onChange={(e) => setComposeBody(e.target.value)}
                  placeholder="Write your email message..."
                  className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-2 text-xs focus:border-[#159B42] focus:outline-hidden"
                />
              </div>
            </div>

            <div className="mt-5 flex flex-wrap items-center justify-end gap-2 border-t border-slate-100 pt-4">
              <button
                type="button"
                onClick={() => setComposerOpen(false)}
                className="rounded-xl border border-slate-300 px-4 py-2 text-xs font-bold text-[#718071] hover:bg-slate-50"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={requestSaveDraft}
                className="rounded-xl border border-[#159B42]/40 bg-[#EAF6EC] px-4 py-2 text-xs font-bold text-[#116B32] hover:bg-[#dff1e2]"
              >
                Save Draft
              </button>
              <button
                type="button"
                onClick={requestSendEmail}
                className="inline-flex items-center gap-1.5 rounded-xl bg-[#159B42] px-5 py-2 text-xs font-bold text-white hover:bg-[#116B32]"
              >
                <Send className="h-3.5 w-3.5" />
                <span>Send via Gmail</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Vacation Auto-Responder Settings Modal */}
      {settingsOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="gmail-settings-title"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4"
        >
          <form
            onSubmit={requestSaveVacationSettings}
            className="w-full max-w-lg space-y-4 rounded-2xl border border-slate-200 bg-white p-6 shadow-xl"
          >
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <h3 id="gmail-settings-title" className="text-base font-bold text-[#243629]">
                Gmail Auto-Responder Settings
              </h3>
              <button
                type="button"
                onClick={() => setSettingsOpen(false)}
                className="rounded-lg p-1 text-[#718071] hover:bg-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <label className="flex items-center gap-2.5 text-xs font-semibold text-[#243629]">
              <input
                type="checkbox"
                checked={vacationSettings.enableAutoReply}
                onChange={(e) =>
                  setVacationSettings((prev) => ({ ...prev, enableAutoReply: e.target.checked }))
                }
                className="h-4 w-4 accent-[#159B42]"
              />
              <span>Enable automatic out-of-office / field reply</span>
            </label>

            <div>
              <label className="block text-xs font-semibold text-[#243629]">Reply Subject</label>
              <input
                type="text"
                value={vacationSettings.responseSubject || ''}
                onChange={(e) =>
                  setVacationSettings((prev) => ({ ...prev, responseSubject: e.target.value }))
                }
                className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-2 text-xs"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-[#243629]">Auto-Reply Text</label>
              <textarea
                rows={4}
                value={vacationSettings.responseBodyPlainText || ''}
                onChange={(e) =>
                  setVacationSettings((prev) => ({
                    ...prev,
                    responseBodyPlainText: e.target.value,
                  }))
                }
                className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-2 text-xs"
              />
            </div>

            <div className="flex justify-end gap-2 border-t border-slate-100 pt-3">
              <button
                type="button"
                onClick={() => setSettingsOpen(false)}
                className="rounded-xl border border-slate-300 px-4 py-2 text-xs font-bold text-[#718071]"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="rounded-xl bg-[#159B42] px-4 py-2 text-xs font-bold text-white hover:bg-[#116B32]"
              >
                Save Settings
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Explicit User Confirmation Modal (Required for Every Mutating / Destructive Gmail Action) */}
      {pendingAction && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="gmail-confirm-title"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
        >
          <div className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-6 shadow-2xl">
            <div className="flex items-start gap-3">
              <div
                className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl ${
                  pendingAction.spec.isDestructive
                    ? 'bg-red-100 text-red-700'
                    : 'bg-[#EAF6EC] text-[#159B42]'
                }`}
              >
                <CheckCircle2 className="h-5 w-5" />
              </div>
              <div>
                <h3 id="gmail-confirm-title" className="text-base font-bold text-[#243629]">
                  {pendingAction.spec.title}
                </h3>
                <p className="mt-1.5 text-xs leading-relaxed text-[#718071]">
                  {pendingAction.spec.description}
                </p>
              </div>
            </div>

            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                disabled={executingMutation}
                onClick={() => setPendingAction(null)}
                className="rounded-xl border border-slate-300 px-4 py-2 text-xs font-bold text-[#718071] hover:bg-slate-50"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={executingMutation}
                onClick={() => void confirmAndRunPendingAction()}
                className={`rounded-xl px-4 py-2 text-xs font-bold text-white disabled:opacity-60 ${
                  pendingAction.spec.isDestructive
                    ? 'bg-red-600 hover:bg-red-700'
                    : 'bg-[#159B42] hover:bg-[#116B32]'
                }`}
              >
                {executingMutation ? 'Applying...' : pendingAction.spec.confirmLabel}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
