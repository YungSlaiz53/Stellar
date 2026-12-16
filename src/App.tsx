import React, { useCallback, useEffect, useMemo, useState } from 'react';
import type {
  AcademyLesson,
  AcceptanceFeeRecord,
  AdminAuditLog,
  AssistanceType,
  BitcoinAcademyProgress,
  BitcoinMerchant,
  BitcoinNetworkType,
  Conversation,
  DirectMessage,
  DisputeRecord,
  FarmerProfile,
  MarketplaceOrder,
  MerchantInfoReport,
  MerchantPaymentRequest,
  OrganisationProfile,
  PlatformNotification,
  PlatformSettings,
  PlatformUser,
  ProduceListing,
  ProfileVerificationStatus,
  PublicUserRole,
  ShareArrangementType,
  SponsorFundingAgreement,
  SponsorOffer,
  SponsorProfile,
  SupervisionAssignment,
  SupervisionReport,
  SupervisionRequest,
  SupervisorProfile,
  SupportRequest,
  VerificationApplication,
  WorkerAgreement,
  WorkerApplication,
  WorkerPayment,
  WorkerProfile,
  WorkerRequest,
} from './types/farmfund';
import { formatFirebaseAuthError, logOutUser, signInWithGoogle } from './firebase';
import { apiJson, clearSessionCredentials, setSessionCredentials } from './utils/apiClient';
import { ErrorBoundary } from './components/ErrorBoundary';
import { PublicHomePage } from './components/PublicHomePage';
import { RoleRegistrationFlow } from './components/RoleRegistrationFlow';
import { LoginModal } from './components/LoginModal';
import { WorkerDashboard } from './components/WorkerDashboard';
import { FarmerDashboard } from './components/FarmerDashboard';
import { SupervisorDashboard } from './components/SupervisorDashboard';
import { SponsorDashboard } from './components/SponsorDashboard';
import { AdminDashboard, type AdminTab } from './components/AdminDashboard';
import { SponsorAgreementModal } from './components/SponsorAgreementModal';
import { BitcoinAcademy } from './components/BitcoinAcademy';

const SESSION_STORAGE_KEY = 'farmfund_session_user_id';

interface PlatformSnapshot {
  user: PlatformUser | null;
  users: PlatformUser[];
  workerProfiles: WorkerProfile[];
  farmerProfiles: FarmerProfile[];
  supervisorProfiles: SupervisorProfile[];
  sponsorProfiles: SponsorProfile[];
  organisations: OrganisationProfile[];
  assistanceRequests: SupportRequest[];
  sponsorOffers: SponsorOffer[];
  workerRequests: WorkerRequest[];
  workerApplications: WorkerApplication[];
  supportAgreements: SponsorFundingAgreement[];
  workerAgreements: WorkerAgreement[];
  workerPayments: WorkerPayment[];
  acceptanceFees: AcceptanceFeeRecord[];
  supervisionRequests: SupervisionRequest[];
  supervisionAssignments: SupervisionAssignment[];
  supervisionReports: SupervisionReport[];
  conversations: Conversation[];
  messages: DirectMessage[];
  notifications: PlatformNotification[];
  verificationApplications: VerificationApplication[];
  disputes: DisputeRecord[];
  adminAuditLogs: AdminAuditLog[];
  academyLessons?: AcademyLesson[];
  academyProgress?: BitcoinAcademyProgress[];
  produceListings?: ProduceListing[];
  marketplaceOrders?: MarketplaceOrder[];
  merchants?: BitcoinMerchant[];
  merchantReports?: MerchantInfoReport[];
  merchantPaymentRequests?: MerchantPaymentRequest[];
  platformSettings?: PlatformSettings;
}

type PublicView =
  | { kind: 'home' }
  | { kind: 'academy' }
  | { kind: 'register'; role: PublicUserRole }
  | { kind: 'signin'; mode: 'public' | 'admin' };

export default function App() {
  const [publicView, setPublicView] = useState<PublicView>({ kind: 'home' });
  const [currentUser, setCurrentUser] = useState<PlatformUser | null>(null);
  const [snapshot, setSnapshot] = useState<PlatformSnapshot | null>(null);
  const [restoringSession, setRestoringSession] = useState<boolean>(true);
  const [adminTab, setAdminTab] = useState<AdminTab>('Verification & Users');
  const [activeAgreementModal, setActiveAgreementModal] =
    useState<SponsorFundingAgreement | null>(null);
  const [globalError, setGlobalError] = useState<string | null>(null);

  const applyAuthPayload = useCallback(
    (user: PlatformUser, rawSnapshot: Record<string, unknown>, sessionToken?: string) => {
      if (sessionToken) {
        setSessionCredentials(user.id, sessionToken);
      } else {
        localStorage.setItem(SESSION_STORAGE_KEY, user.id);
      }
      setCurrentUser(user);
      setSnapshot(rawSnapshot as unknown as PlatformSnapshot);
      setGlobalError(null);
    },
    []
  );

  // Restore session on reload from /api/platform/state
  useEffect(() => {
    let active = true;
    const savedId = localStorage.getItem(SESSION_STORAGE_KEY);
    if (!savedId) {
      setRestoringSession(false);
      return;
    }

    apiJson<{ user?: PlatformUser; snapshot?: Record<string, unknown>; sessionToken?: string }>(
      `/api/platform/state?userId=${encodeURIComponent(savedId)}`
    )
      .then((data) => {
        if (!active) return;
        if (data?.user && data?.snapshot) {
          if (data.sessionToken) {
            setSessionCredentials(data.user.id, data.sessionToken);
          }
          setCurrentUser(data.user);
          setSnapshot(data.snapshot as unknown as PlatformSnapshot);
        } else {
          clearSessionCredentials();
        }
      })
      .catch(() => {
        if (active) {
          clearSessionCredentials();
        }
      })
      .finally(() => {
        if (active) setRestoringSession(false);
      });

    return () => {
      active = false;
    };
  }, []);

  const handleSignOut = useCallback(() => {
    clearSessionCredentials();
    setCurrentUser(null);
    setSnapshot(null);
    setActiveAgreementModal(null);
    setPublicView({ kind: 'home' });
    void logOutUser().catch(() => {});
  }, []);

  const handleGoogleLogin = useCallback(
    async (role: PublicUserRole) => {
      try {
        const cred = await signInWithGoogle();
        const fbUser = cred.user;
        const data = await apiJson<{
          user: PlatformUser;
          sessionToken?: string;
          snapshot: Record<string, unknown>;
        }>('/api/auth/google-sync', {
          method: 'POST',
          body: JSON.stringify({
            uid: fbUser.uid,
            email: fbUser.email,
            displayName: fbUser.displayName,
            role,
          }),
        });
        applyAuthPayload(data.user, data.snapshot, data.sessionToken);
      } catch (err: unknown) {
        const diag = formatFirebaseAuthError(err);
        setGlobalError(
          diag.isDomainBlocked
            ? `${diag.userMessage} Add ${diag.currentHost} to Firebase Authorized domains & ${diag.currentOrigin} to Google OAuth Authorized JavaScript origins.`
            : diag.userMessage
        );
      }
    },
    [applyAuthPayload]
  );

  const unreadCount = useMemo(() => {
    if (!snapshot || !currentUser) return 0;
    const convUnread = (snapshot.conversations || []).reduce(
      (sum, c) => sum + (c.unreadByUser?.[currentUser.id] || 0),
      0
    );
    const notifUnread = (snapshot.notifications || []).filter((n) => !n.read).length;
    return convUnread + notifUnread;
  }, [snapshot, currentUser]);

  // Shared mutations updating live backend + hydrating role-scoped snapshot
  const handleUpdateProfile = async (
    profilePatch: Record<string, unknown>,
    organisationPatch?: Record<string, unknown>
  ) => {
    if (!currentUser) return { reverificationTriggered: false };
    const data = await apiJson<{
      user: PlatformUser;
      reverificationTriggered: boolean;
      snapshot: Record<string, unknown>;
    }>(`/api/profiles/${encodeURIComponent(currentUser.id)}`, {
      method: 'PUT',
      body: JSON.stringify({
        actorId: currentUser.id,
        profilePatch,
        organisationPatch,
      }),
    });
    applyAuthPayload(data.user, data.snapshot);
    return { reverificationTriggered: Boolean(data.reverificationTriggered) };
  };

  const handleSendMessage = async (params: {
    recipientId: string;
    contextType: Conversation['contextType'];
    contextTitle: string;
    body: string;
    attachments?: string[];
    replyToId?: string;
    replyToPreview?: string;
  }) => {
    if (!currentUser) return;
    const data = await apiJson<{ snapshot: Record<string, unknown> }>('/api/messages', {
      method: 'POST',
      body: JSON.stringify({
        senderId: currentUser.id,
        ...params,
      }),
    });
    setSnapshot(data.snapshot as unknown as PlatformSnapshot);
  };

  const handleMarkConversationRead = async (conversationId?: string) => {
    if (!currentUser) return;
    const data = await apiJson<{ snapshot: Record<string, unknown> }>('/api/messages/mark-read', {
      method: 'POST',
      body: JSON.stringify({
        userId: currentUser.id,
        conversationId,
      }),
    });
    setSnapshot(data.snapshot as unknown as PlatformSnapshot);
  };

  // Farmer support requests & agreements
  const handleCreateSupportRequest = async (draft: Partial<SupportRequest>) => {
    if (!currentUser) return;
    const data = await apiJson<{ snapshot: Record<string, unknown> }>('/api/assistance-requests', {
      method: 'POST',
      body: JSON.stringify({
        ...draft,
        farmerId: currentUser.id,
      }),
    });
    setSnapshot(data.snapshot as unknown as PlatformSnapshot);
  };

  const handleSendOfferToFarmer = async (draft: {
    farmerId: string;
    title: string;
    supportCategory: AssistanceType;
    fundingOrMaterialContribution: string;
    contributionValueNaira: number;
    proposedConditions: string;
    usesThirtyPercentShare: boolean;
    shareType: ShareArrangementType;
    supervisionRecommended: boolean;
  }) => {
    if (!currentUser) return;
    const data = await apiJson<{ snapshot: Record<string, unknown> }>('/api/sponsor-offers', {
      method: 'POST',
      body: JSON.stringify({
        sponsorId: currentUser.id,
        ...draft,
      }),
    });
    setSnapshot(data.snapshot as unknown as PlatformSnapshot);
  };

  const handleRespondToSupportRequest = async (
    requestId: string,
    action: 'ACCEPT_AND_DRAFT_AGREEMENT' | 'DECLINE' | 'REQUEST_INFO',
    note?: string,
    supervisionRequired?: boolean
  ) => {
    if (!currentUser) return;
    const data = await apiJson<{
      agreement?: SponsorFundingAgreement;
      snapshot: Record<string, unknown>;
    }>(`/api/assistance-requests/${encodeURIComponent(requestId)}/respond`, {
      method: 'POST',
      body: JSON.stringify({
        actorId: currentUser.id,
        action,
        note,
        supervisionRequired,
      }),
    });
    setSnapshot(data.snapshot as unknown as PlatformSnapshot);
    if (data.agreement) {
      setActiveAgreementModal(data.agreement);
    }
  };

  const handleRespondToSponsorOffer = async (
    offerId: string,
    decision: 'ACCEPT' | 'DECLINE' | 'REQUEST_INFO'
  ) => {
    if (!currentUser) return;
    const data = await apiJson<{
      agreement?: SponsorFundingAgreement;
      snapshot: Record<string, unknown>;
    }>(`/api/sponsor-offers/${encodeURIComponent(offerId)}/respond`, {
      method: 'POST',
      body: JSON.stringify({
        actorId: currentUser.id,
        decision,
      }),
    });
    setSnapshot(data.snapshot as unknown as PlatformSnapshot);
    if (data.agreement) {
      setActiveAgreementModal(data.agreement);
    }
  };

  const handleAcceptAgreement = async (agreementId: string) => {
    if (!currentUser) return;
    const data = await apiJson<{
      agreement: SponsorFundingAgreement;
      snapshot: Record<string, unknown>;
    }>(`/api/agreements/support/${encodeURIComponent(agreementId)}/accept`, {
      method: 'POST',
      body: JSON.stringify({ actorId: currentUser.id }),
    });
    setSnapshot(data.snapshot as unknown as PlatformSnapshot);
    setActiveAgreementModal(data.agreement);
  };

  // Worker job publishing, applying, hiring, wage payments
  const handlePublishWorkerJob = async (draft: Partial<WorkerRequest>) => {
    if (!currentUser) return;
    const data = await apiJson<{ snapshot: Record<string, unknown> }>('/api/worker-requests', {
      method: 'POST',
      body: JSON.stringify({
        ...draft,
        actorId: currentUser.id,
      }),
    });
    setSnapshot(data.snapshot as unknown as PlatformSnapshot);
  };

  const handleApplyForJob = async (params: {
    workerRequestId: string;
    proposedWageNaira: number;
    message: string;
  }) => {
    if (!currentUser) return;
    const data = await apiJson<{ snapshot: Record<string, unknown> }>('/api/worker-applications', {
      method: 'POST',
      body: JSON.stringify({
        workerId: currentUser.id,
        ...params,
      }),
    });
    setSnapshot(data.snapshot as unknown as PlatformSnapshot);
  };

  const handleWithdrawApplication = async (applicationId: string) => {
    if (!currentUser) return;
    const data = await apiJson<{ snapshot: Record<string, unknown> }>(
      `/api/worker-applications/${encodeURIComponent(applicationId)}/respond`,
      {
        method: 'POST',
        body: JSON.stringify({
          actorId: currentUser.id,
          decision: 'WITHDRAW',
        }),
      }
    );
    setSnapshot(data.snapshot as unknown as PlatformSnapshot);
  };

  const handleRespondToWorkerApp = async (
    applicationId: string,
    decision: 'HIRE' | 'DECLINE'
  ) => {
    if (!currentUser) return;
    const data = await apiJson<{ snapshot: Record<string, unknown> }>(
      `/api/worker-applications/${encodeURIComponent(applicationId)}/respond`,
      {
        method: 'POST',
        body: JSON.stringify({
          actorId: currentUser.id,
          decision,
        }),
      }
    );
    setSnapshot(data.snapshot as unknown as PlatformSnapshot);
  };

  const handleTransitionWorkerPayment = async (
    paymentId: string,
    action: 'FARMER_CONFIRM_WORK_AND_INITIATE' | 'WORKER_CONFIRM_RECEIPT'
  ) => {
    if (!currentUser) return;
    const data = await apiJson<{ snapshot: Record<string, unknown> }>(
      `/api/worker-payments/${encodeURIComponent(paymentId)}/transition`,
      {
        method: 'POST',
        body: JSON.stringify({
          actorId: currentUser.id,
          action,
        }),
      }
    );
    setSnapshot(data.snapshot as unknown as PlatformSnapshot);
  };

  const handleLockAcceptanceFee = async (feeId: string) => {
    if (!currentUser) return;
    const data = await apiJson<{ snapshot: Record<string, unknown> }>(
      `/api/acceptance-fees/${encodeURIComponent(feeId)}/lock`,
      {
        method: 'POST',
        body: JSON.stringify({ actorId: currentUser.id }),
      }
    );
    setSnapshot(data.snapshot as unknown as PlatformSnapshot);
  };

  const handleResolveAcceptanceFee = async (
    feeId: string,
    action: 'REFUND_ON_COMPLETION' | 'FORFEIT_ABSCONDED' | 'DISPUTE',
    reason?: string
  ) => {
    if (!currentUser) return;
    const data = await apiJson<{ snapshot: Record<string, unknown> }>(
      `/api/acceptance-fees/${encodeURIComponent(feeId)}/resolve`,
      {
        method: 'POST',
        body: JSON.stringify({
          actorId: currentUser.id,
          action,
          reason,
        }),
      }
    );
    setSnapshot(data.snapshot as unknown as PlatformSnapshot);
  };

  const handleCompleteSupportAgreement = async (agreementId: string, notes?: string) => {
    if (!currentUser) return;
    const data = await apiJson<{ snapshot: Record<string, unknown> }>(
      `/api/agreements/support/${encodeURIComponent(agreementId)}/complete`,
      {
        method: 'POST',
        body: JSON.stringify({
          actorId: currentUser.id,
          notes,
        }),
      }
    );
    setSnapshot(data.snapshot as unknown as PlatformSnapshot);
  };

  const handleRefreshPlatformSnapshot = async () => {
    if (!currentUser) return;
    const data = await apiJson<{ user: PlatformUser; snapshot: Record<string, unknown> }>(
      `/api/platform/state?userId=${encodeURIComponent(currentUser.id)}`
    );
    if (data?.snapshot) {
      setSnapshot(data.snapshot as unknown as PlatformSnapshot);
    }
  };

  // Supervision workflow
  const handleRequestSupervision = async (params: {
    agreementId: string;
    agreementCategory: SupervisionRequest['agreementCategory'];
    invitedSupervisorId: string;
    supervisionInstructions: string;
  }) => {
    if (!currentUser) return;
    const data = await apiJson<{ snapshot: Record<string, unknown> }>('/api/supervision/requests', {
      method: 'POST',
      body: JSON.stringify({
        actorId: currentUser.id,
        ...params,
      }),
    });
    setSnapshot(data.snapshot as unknown as PlatformSnapshot);
  };

  const handleRespondToInvitation = async (
    requestId: string,
    decision: 'ACCEPT' | 'DECLINE',
    note?: string
  ) => {
    if (!currentUser) return;
    const data = await apiJson<{ snapshot: Record<string, unknown> }>(
      `/api/supervision/requests/${encodeURIComponent(requestId)}/respond`,
      {
        method: 'POST',
        body: JSON.stringify({
          supervisorId: currentUser.id,
          decision,
          note,
        }),
      }
    );
    setSnapshot(data.snapshot as unknown as PlatformSnapshot);
  };

  const handleSubmitReport = async (params: {
    assignmentId: string;
    reportType: SupervisionReport['reportType'];
    summary: string;
    observations: string;
    recommendCompletion: boolean;
    evidenceUrls: string[];
  }) => {
    if (!currentUser) return;
    const data = await apiJson<{ snapshot: Record<string, unknown> }>('/api/supervision/reports', {
      method: 'POST',
      body: JSON.stringify({
        supervisorId: currentUser.id,
        ...params,
      }),
    });
    setSnapshot(data.snapshot as unknown as PlatformSnapshot);
  };

  // Admin verification & mediation
  const handleAdminVerifyUser = async (
    targetUserId: string,
    status: ProfileVerificationStatus,
    reviewerNotes?: string
  ) => {
    if (!currentUser || currentUser.role !== 'Admin') return;
    const data = await apiJson<{ snapshot: Record<string, unknown> }>('/api/admin/verification', {
      method: 'POST',
      body: JSON.stringify({
        adminId: currentUser.id,
        targetUserId,
        status,
        reviewerNotes,
      }),
    });
    setSnapshot(data.snapshot as unknown as PlatformSnapshot);
  };

  const handleResolveDispute = async (disputeId: string, resolutionNotes: string) => {
    if (!currentUser || currentUser.role !== 'Admin') return;
    const data = await apiJson<{ snapshot: Record<string, unknown> }>(
      `/api/admin/disputes/${encodeURIComponent(disputeId)}/resolve`,
      {
        method: 'POST',
        body: JSON.stringify({
          adminId: currentUser.id,
          resolutionNotes,
        }),
      }
    );
    setSnapshot(data.snapshot as unknown as PlatformSnapshot);
  };

  const handleSwitchBitcoinNetwork = async (network: BitcoinNetworkType) => {
    if (!currentUser || currentUser.role !== 'Admin') return;
    const data = await apiJson<{ snapshot: Record<string, unknown> }>(
      '/api/admin/bitcoin/network',
      {
        method: 'POST',
        body: JSON.stringify({ network }),
      }
    );
    setSnapshot(data.snapshot as unknown as PlatformSnapshot);
  };

  if (restoringSession) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#F5F8F3] text-sm font-semibold text-[#116B32]">
        Loading FarmFund workspace...
      </div>
    );
  }

  return (
    <ErrorBoundary>
      {globalError && (
        <div
          role="alert"
          className="fixed top-4 right-4 z-50 max-w-md rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-xs font-semibold text-red-900 shadow-lg"
        >
          <div className="flex items-start justify-between gap-3">
            <span>{globalError}</span>
            <button
              type="button"
              onClick={() => setGlobalError(null)}
              className="font-bold text-red-700 hover:underline"
            >
              Dismiss
            </button>
          </div>
        </div>
      )}

      {/* Logged-Out Routing: Public Homepage, Free Bitcoin Academy, Role Registration, or Sign In */}
      {!currentUser || !snapshot ? (
        publicView.kind === 'register' ? (
          <RoleRegistrationFlow
            role={publicView.role}
            onBackToHome={() => setPublicView({ kind: 'home' })}
            onSwitchToSignIn={() => setPublicView({ kind: 'signin', mode: 'public' })}
            onRegistered={applyAuthPayload}
          />
        ) : publicView.kind === 'signin' ? (
          <LoginModal
            initialMode={publicView.mode}
            onBackToHome={() => setPublicView({ kind: 'home' })}
            onGoToRoleRegistration={(role) => setPublicView({ kind: 'register', role })}
            onAuthenticated={applyAuthPayload}
            onGoogleLogin={handleGoogleLogin}
          />
        ) : publicView.kind === 'academy' ? (
          <div className="min-h-screen bg-[#F5F8F3]">
            <header className="sticky top-0 z-30 border-b border-emerald-900/10 bg-white/95 backdrop-blur-sm">
              <div className="mx-auto flex max-w-7xl items-center justify-between gap-4 px-4 py-3.5 sm:px-6 lg:px-8">
                <div className="flex items-center gap-3 min-w-0">
                  <button
                    type="button"
                    onClick={() => setPublicView({ kind: 'home' })}
                    className="font-display text-2xl font-bold tracking-tight text-[#116B32] whitespace-nowrap shrink-0"
                  >
                    FarmFund
                  </button>
                  <span className="hidden sm:inline font-mono text-xs font-semibold text-[#718071] whitespace-nowrap">
                    · Free Bitcoin Academy
                  </span>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => setPublicView({ kind: 'home' })}
                    className="whitespace-nowrap shrink-0 rounded-xl border border-emerald-900/15 bg-white px-3 py-2 text-xs font-bold text-[#243629] hover:bg-[#EAF6EC]"
                  >
                    Back to Home
                  </button>
                  <button
                    type="button"
                    onClick={() => setPublicView({ kind: 'signin', mode: 'public' })}
                    className="whitespace-nowrap shrink-0 rounded-xl bg-[#159B42] px-3.5 py-2 text-xs font-bold text-white hover:bg-[#116B32]"
                  >
                    Sign In
                  </button>
                </div>
              </div>
            </header>
            <main className="mx-auto max-w-7xl px-4 py-6 sm:px-6 lg:px-8">
              <BitcoinAcademy
                onRequestSignUp={() => setPublicView({ kind: 'register', role: 'Farmer' })}
              />
            </main>
          </div>
        ) : (
          <PublicHomePage
            onSelectRegisterRole={(role) => setPublicView({ kind: 'register', role })}
            onOpenSignIn={(mode = 'public') => setPublicView({ kind: 'signin', mode })}
            onOpenAcademy={() => setPublicView({ kind: 'academy' })}
          />
        )
      ) : (
        <>
          {/* Strictly Role-Routed Dashboards */}
          {currentUser.role === 'Worker' && (() => {
            const wp = snapshot.workerProfiles.find((p) => p.userId === currentUser.id);
            if (!wp) return null;
            return (
              <WorkerDashboard
                key={currentUser.id}
                user={currentUser}
                workerProfile={wp}
                workerRequests={snapshot.workerRequests}
                workerApplications={snapshot.workerApplications}
                workerAgreements={snapshot.workerAgreements}
                workerPayments={snapshot.workerPayments}
                acceptanceFees={snapshot.acceptanceFees || []}
                conversations={snapshot.conversations}
                messages={snapshot.messages}
                notifications={snapshot.notifications}
                unreadCount={unreadCount}
                academyLessons={snapshot.academyLessons || []}
                academyProgress={snapshot.academyProgress || []}
                produceListings={snapshot.produceListings || []}
                marketplaceOrders={snapshot.marketplaceOrders || []}
                merchants={snapshot.merchants || []}
                merchantPaymentRequests={snapshot.merchantPaymentRequests || []}
                onRefreshSnapshot={handleRefreshPlatformSnapshot}
                onApplyForJob={handleApplyForJob}
                onWithdrawApplication={handleWithdrawApplication}
                onConfirmWageReceipt={(paymentId) =>
                  handleTransitionWorkerPayment(paymentId, 'WORKER_CONFIRM_RECEIPT')
                }
                onLockAcceptanceFee={handleLockAcceptanceFee}
                onUpdateProfile={(patch) => handleUpdateProfile(patch)}
                onSendMessage={handleSendMessage}
                onMarkConversationRead={handleMarkConversationRead}
                onSignOut={handleSignOut}
              />
            );
          })()}

          {currentUser.role === 'Farmer' && (() => {
            const fp = snapshot.farmerProfiles.find((p) => p.userId === currentUser.id);
            if (!fp) return null;
            return (
              <FarmerDashboard
                key={currentUser.id}
                user={currentUser}
                farmerProfile={fp}
                sponsorProfiles={snapshot.sponsorProfiles}
                organisations={snapshot.organisations}
                supervisorProfiles={snapshot.supervisorProfiles}
                supportRequests={snapshot.assistanceRequests}
                sponsorOffers={snapshot.sponsorOffers}
                sponsorAgreements={snapshot.supportAgreements}
                workerRequests={snapshot.workerRequests}
                workerApplications={snapshot.workerApplications}
                workerAgreements={snapshot.workerAgreements}
                workerPayments={snapshot.workerPayments}
                acceptanceFees={snapshot.acceptanceFees || []}
                supervisionRequests={snapshot.supervisionRequests}
                supervisionAssignments={snapshot.supervisionAssignments}
                supervisionReports={snapshot.supervisionReports}
                conversations={snapshot.conversations}
                messages={snapshot.messages}
                notifications={snapshot.notifications}
                unreadCount={unreadCount}
                academyLessons={snapshot.academyLessons || []}
                academyProgress={snapshot.academyProgress || []}
                produceListings={snapshot.produceListings || []}
                marketplaceOrders={snapshot.marketplaceOrders || []}
                merchants={snapshot.merchants || []}
                merchantPaymentRequests={snapshot.merchantPaymentRequests || []}
                onCreateSupportRequest={handleCreateSupportRequest}
                onRespondToSponsorOffer={handleRespondToSponsorOffer}
                onOpenAgreementModal={setActiveAgreementModal}
                onCreateWorkerJob={handlePublishWorkerJob}
                onRespondToWorkerApp={handleRespondToWorkerApp}
                onInitiateWorkerWagePayment={(paymentId) =>
                  handleTransitionWorkerPayment(paymentId, 'FARMER_CONFIRM_WORK_AND_INITIATE')
                }
                onLockAcceptanceFee={handleLockAcceptanceFee}
                onResolveAcceptanceFee={handleResolveAcceptanceFee}
                onRefreshSnapshot={handleRefreshPlatformSnapshot}
                onRequestSupervision={handleRequestSupervision}
                onUpdateProfile={(patch) => handleUpdateProfile(patch)}
                onSendMessage={handleSendMessage}
                onMarkConversationRead={handleMarkConversationRead}
                onSignOut={handleSignOut}
              />
            );
          })()}

          {currentUser.role === 'Supervisor' && (() => {
            const sp = snapshot.supervisorProfiles.find((p) => p.userId === currentUser.id);
            if (!sp) return null;
            return (
              <SupervisorDashboard
                key={currentUser.id}
                user={currentUser}
                supervisorProfile={sp}
                supervisionRequests={snapshot.supervisionRequests}
                supervisionAssignments={snapshot.supervisionAssignments}
                supervisionReports={snapshot.supervisionReports}
                workerPayments={snapshot.workerPayments}
                conversations={snapshot.conversations}
                messages={snapshot.messages}
                notifications={snapshot.notifications}
                unreadCount={unreadCount}
                academyLessons={snapshot.academyLessons || []}
                academyProgress={snapshot.academyProgress || []}
                produceListings={snapshot.produceListings || []}
                marketplaceOrders={snapshot.marketplaceOrders || []}
                merchants={snapshot.merchants || []}
                merchantPaymentRequests={snapshot.merchantPaymentRequests || []}
                onRefreshSnapshot={handleRefreshPlatformSnapshot}
                onRespondToInvitation={handleRespondToInvitation}
                onSubmitReport={handleSubmitReport}
                onUpdateProfile={(patch) => handleUpdateProfile(patch)}
                onSendMessage={handleSendMessage}
                onMarkConversationRead={handleMarkConversationRead}
                onSignOut={handleSignOut}
              />
            );
          })()}

          {currentUser.role === 'Sponsor' && (() => {
            const sp = snapshot.sponsorProfiles.find((p) => p.userId === currentUser.id);
            if (!sp) return null;
            const org = snapshot.organisations.find((o) => o.userId === currentUser.id);
            return (
              <SponsorDashboard
                key={currentUser.id}
                user={currentUser}
                sponsorProfile={sp}
                organisationProfile={org}
                farmerProfiles={snapshot.farmerProfiles}
                workerProfiles={snapshot.workerProfiles}
                supervisorProfiles={snapshot.supervisorProfiles}
                supportRequests={snapshot.assistanceRequests}
                sponsorOffers={snapshot.sponsorOffers}
                sponsorAgreements={snapshot.supportAgreements}
                workerRequests={snapshot.workerRequests}
                workerApplications={snapshot.workerApplications}
                workerAgreements={snapshot.workerAgreements}
                workerPayments={snapshot.workerPayments}
                acceptanceFees={snapshot.acceptanceFees || []}
                supervisionRequests={snapshot.supervisionRequests}
                supervisionAssignments={snapshot.supervisionAssignments}
                supervisionReports={snapshot.supervisionReports}
                conversations={snapshot.conversations}
                messages={snapshot.messages}
                notifications={snapshot.notifications}
                unreadCount={unreadCount}
                academyLessons={snapshot.academyLessons || []}
                academyProgress={snapshot.academyProgress || []}
                produceListings={snapshot.produceListings || []}
                marketplaceOrders={snapshot.marketplaceOrders || []}
                merchants={snapshot.merchants || []}
                merchantPaymentRequests={snapshot.merchantPaymentRequests || []}
                onSendOfferToFarmer={handleSendOfferToFarmer}
                onRespondToSupportRequest={handleRespondToSupportRequest}
                onOpenAgreementModal={setActiveAgreementModal}
                onCompleteSupportAgreement={handleCompleteSupportAgreement}
                onPublishWorkerJob={handlePublishWorkerJob}
                onRespondToWorkerApp={handleRespondToWorkerApp}
                onInitiateWorkerWagePayment={(paymentId) =>
                  handleTransitionWorkerPayment(paymentId, 'FARMER_CONFIRM_WORK_AND_INITIATE')
                }
                onResolveAcceptanceFee={handleResolveAcceptanceFee}
                onRefreshSnapshot={handleRefreshPlatformSnapshot}
                onRequestSupervision={handleRequestSupervision}
                onUpdateProfile={(patch, orgPatch) => handleUpdateProfile(patch, orgPatch)}
                onSendMessage={handleSendMessage}
                onMarkConversationRead={handleMarkConversationRead}
                onSignOut={handleSignOut}
              />
            );
          })()}

          {currentUser.role === 'Admin' && (
            <AdminDashboard
              key={currentUser.id}
              adminUser={currentUser}
              activeTab={adminTab}
              onSelectTab={setAdminTab}
              users={snapshot.users}
              workerProfiles={snapshot.workerProfiles}
              farmerProfiles={snapshot.farmerProfiles}
              supervisorProfiles={snapshot.supervisorProfiles}
              sponsorProfiles={snapshot.sponsorProfiles}
              organisations={snapshot.organisations}
              verificationApplications={snapshot.verificationApplications}
              supportRequests={snapshot.assistanceRequests}
              sponsorOffers={snapshot.sponsorOffers}
              workerRequests={snapshot.workerRequests}
              workerApplications={snapshot.workerApplications}
              workerAgreements={snapshot.workerAgreements}
              sponsorAgreements={snapshot.supportAgreements}
              supervisionRequests={snapshot.supervisionRequests}
              supervisionAssignments={snapshot.supervisionAssignments}
              supervisionReports={snapshot.supervisionReports}
              workerPayments={snapshot.workerPayments}
              acceptanceFees={snapshot.acceptanceFees || []}
              disputes={snapshot.disputes}
              adminAuditLogs={snapshot.adminAuditLogs}
              academyLessons={snapshot.academyLessons || []}
              produceListings={snapshot.produceListings || []}
              marketplaceOrders={snapshot.marketplaceOrders || []}
              merchants={snapshot.merchants || []}
              merchantReports={snapshot.merchantReports || []}
              activeBitcoinNetwork={snapshot.platformSettings?.bitcoinNetwork}
              onSwitchBitcoinNetwork={handleSwitchBitcoinNetwork}
              onRefreshSnapshot={handleRefreshPlatformSnapshot}
              onReviewSponsorAgreement={setActiveAgreementModal}
              onVerifyUser={handleAdminVerifyUser}
              onResolveDispute={handleResolveDispute}
              onSignOut={handleSignOut}
            />
          )}

          <SponsorAgreementModal
            agreement={activeAgreementModal}
            activeRole={currentUser.role}
            onClose={() => setActiveAgreementModal(null)}
            onAcceptAgreement={(agrId) => void handleAcceptAgreement(agrId)}
          />
        </>
      )}
    </ErrorBoundary>
  );
}
