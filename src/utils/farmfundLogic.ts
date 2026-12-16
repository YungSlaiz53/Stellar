import {
  AcceptanceFeeRecord,
  BitcoinNetworkType,
  BitcoinTransactionRecord,
  BitcoinWalletRecord,
  MarketplaceOrder,
  PlatformUser,
  ProduceListing,
  ProfileVerificationStatus,
  PublicUserRole,
  RegistrationPayload,
  ShareArrangementType,
  SponsorFundingAgreement,
  SponsorOffer,
  StellarNetworkType,
  SupervisionAssignment,
  SupervisionReport,
  SupervisionRequest,
  SupportFundingAgreementRecord,
  SupportRequest,
  UserRole,
  WorkerAgreement,
  WorkerApplication,
  WorkerPayment,
  WorkerPaymentAgreementRecord,
  WorkerPaymentBasis,
  WorkerRequest,
  WorkerPaymentStatus,
} from '../types/farmfund';
import {
  DEFAULT_NGN_PER_BTC_FALLBACK,
  ngnToSatsWithQuote,
  QUOTE_TTL_MS,
  SATS_PER_BTC,
} from './bitcoinLogic';

// ============================================================================
// HISTORICAL STELLAR / SOROBAN ARCHIVE METADATA (READ-ONLY AFTER BITCOIN MIGRATION)
// ============================================================================

export const OFFICIAL_STELLAR_USDC_CONFIG = {
  assetCode: 'USDC' as const,
  testnetIssuer: 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5',
  mainnetIssuer: 'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN',
  sorobanSupportEscrowContractId:
    'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC',
  sorobanWorkerEscrowContractId:
    'CB64D3G7SM2RTH6JSGG34DDTFTQ5CFDKVDZJZSODMCX4NJ2HV2KN7OHT',
} as const;

export const OFFICIAL_USDC_ISSUER_TESTNET = OFFICIAL_STELLAR_USDC_CONFIG.testnetIssuer;

export function isValidStellarPublicAddress(address: string): boolean {
  if (!address || typeof address !== 'string') return false;
  return /^G[A-Z2-7]{55}$/.test(address.trim());
}

export function validateOfficialStellarAsset(params: {
  assetCode: string;
  assetIssuer: string;
  network: StellarNetworkType;
}): { valid: boolean; reason?: string } {
  const code = params.assetCode.trim().toUpperCase();
  const issuer = params.assetIssuer.trim();

  if (code === 'XLM') {
    if (issuer && issuer !== 'native') {
      return {
        valid: false,
        reason: 'Native XLM must not specify a custom asset issuer.',
      };
    }
    return { valid: true };
  }

  if (code !== OFFICIAL_STELLAR_USDC_CONFIG.assetCode) {
    return {
      valid: false,
      reason: `Unsupported asset "${code}". FarmFund only supports official Circle USDC (and native XLM for network reserves/fees).`,
    };
  }

  const expectedIssuer =
    params.network === 'PUBLIC'
      ? OFFICIAL_STELLAR_USDC_CONFIG.mainnetIssuer
      : OFFICIAL_STELLAR_USDC_CONFIG.testnetIssuer;

  if (issuer !== expectedIssuer) {
    return {
      valid: false,
      reason: `Rejected unverified or fake USDC issuer "${issuer}". Expected official Circle ${params.network} USDC issuer (${expectedIssuer}).`,
    };
  }

  return { valid: true };
}

// ============================================================================
// FOUR-ROLE REGISTRATION & ROLE INTEGRITY GUARDS (SECTIONS 2, 10, 11)
// ============================================================================

export const PUBLIC_REGISTRATION_ROLES = ['Worker', 'Farmer', 'Supervisor', 'Sponsor'] as const;

export function isAllowedPublicRegistrationRole(role: string): boolean {
  return (PUBLIC_REGISTRATION_ROLES as readonly string[]).includes(role);
}

export function validateRegistrationPayload(payload: Partial<RegistrationPayload>): string | null {
  if (!payload.role || !isAllowedPublicRegistrationRole(payload.role)) {
    return 'Please select one of the four public roles: Worker, Farmer, Supervisor, or Sponsor.';
  }

  if (payload.role === 'Sponsor' && payload.sponsorType === 'organisation') {
    if (!payload.organisationName?.trim()) return 'Organisation or company name is required.';
    if (!payload.email?.trim() || !payload.email.includes('@')) {
      return 'A valid official email address is required.';
    }
    if (!payload.password || payload.password.length < 8) {
      return 'Password must be at least 8 characters.';
    }
    if (!payload.phone?.trim()) return 'Phone number is required.';
    if (!payload.officeAddress?.trim()) return 'Office address is required.';
    if (!payload.country?.trim() || !payload.townOrLocation?.trim()) {
      return 'Country and location are required.';
    }
    if (!payload.organisationType?.trim()) return 'Organisation type is required.';
    if (!payload.representativeName?.trim()) return "Representative's full name is required.";
    if (!payload.representativePosition?.trim()) return "Representative's position is required.";
    if (!payload.representativeIdDocument?.trim()) {
      return "Representative's government identification document reference is required.";
    }
    if (!payload.registrationDocuments || payload.registrationDocuments.length === 0) {
      return 'Organisation registration document reference is required.';
    }
    if (!payload.description?.trim()) return 'Organisation description is required.';
    return null;
  }

  if (!payload.fullName?.trim()) return 'Full name is required.';
  if (!payload.email?.trim() || !payload.email.includes('@')) {
    return 'A valid email address is required.';
  }
  if (!payload.password || payload.password.length < 8) {
    return 'Password must be at least 8 characters.';
  }
  if (!payload.phone?.trim()) return 'Phone number with country code is required.';
  if (!payload.country?.trim()) return 'Country is required.';
  if (!payload.state?.trim()) return 'State is required.';
  if (!payload.lga?.trim()) return 'Local government area (LGA) is required.';
  if (!payload.townOrLocation?.trim()) return 'Town or residential/farm location is required.';
  if (!payload.governmentIdDocument?.trim()) {
    return 'A government-issued ID document reference is required for verification.';
  }

  if (payload.role === 'Worker') {
    if (!payload.skills || payload.skills.length === 0) {
      return 'Please list at least one agricultural skill.';
    }
    if (!payload.availableWorkTypes || payload.availableWorkTypes.length === 0) {
      return 'Select at least one type of farm work you can perform.';
    }
    if (!payload.expectedWageNaira || Number(payload.expectedWageNaira) <= 0) {
      return 'Expected wage preference must be greater than ₦0.';
    }
    if (!payload.availability?.trim()) return 'Please specify your availability.';
    if (!payload.bio?.trim()) return 'Please provide a short personal description.';
  }

  if (payload.role === 'Farmer') {
    if (!payload.farmName?.trim()) return 'Farm name is required.';
    if (!payload.farmLocation?.trim()) return 'Farm location is required.';
    if (!payload.farmingType?.trim()) return 'Farming type is required.';
    if (!payload.cropsOrLivestock?.trim()) return 'Crops or livestock details are required.';
    if (!payload.farmSize?.trim()) return 'Farm size is required.';
    if (!payload.yearsOfExperience?.trim()) return 'Years of farming experience is required.';
    if (!payload.farmDescription?.trim()) return 'Farm description is required.';
  }

  if (payload.role === 'Supervisor') {
    if (!payload.professionalQualifications?.trim()) {
      return 'Professional qualifications are required.';
    }
    if (!payload.agriculturalExperience?.trim()) {
      return 'Agricultural experience is required.';
    }
    if (!payload.specialisations || payload.specialisations.length === 0) {
      return 'Select at least one supervision area of specialisation.';
    }
    if (!payload.previousSupervisionExperience?.trim()) {
      return 'Previous supervision experience is required.';
    }
    if (!payload.bio?.trim()) return 'Short professional description is required.';
    if (!payload.availabilityAndServiceLocations?.trim()) {
      return 'Availability and service locations are required.';
    }
  }

  if (payload.role === 'Sponsor') {
    if (!payload.description?.trim()) return 'Personal sponsor description is required.';
    if (!payload.agriculturalInterests || payload.agriculturalInterests.length === 0) {
      return 'Select at least one area of agricultural interest.';
    }
    if (!payload.supportTypesProvided || payload.supportTypesProvided.length === 0) {
      return 'Select at least one type of support you provide.';
    }
  }

  return null;
}

/**
 * Ensures users cannot change their own primary role or self-verify their own account.
 * Editing verified identity fields automatically resets verificationStatus to 'Pending Verification'.
 */
export function evaluateProfileUpdatePermissions(params: {
  actorUser: Pick<PlatformUser, 'id' | 'role' | 'verificationStatus'>;
  targetUserId: string;
  attemptedRoleChange?: UserRole;
  attemptedStatusChange?: ProfileVerificationStatus;
  editedVerifiedIdentityFields: boolean;
}): {
  allowed: boolean;
  nextVerificationStatus: ProfileVerificationStatus;
  error?: string;
} {
  const isActorAdmin = params.actorUser.role === 'Admin';
  if (!isActorAdmin && params.actorUser.id !== params.targetUserId) {
    return {
      allowed: false,
      nextVerificationStatus: params.actorUser.verificationStatus,
      error: 'You may only update your own profile.',
    };
  }

  if (!isActorAdmin && params.attemptedRoleChange && params.attemptedRoleChange !== params.actorUser.role) {
    return {
      allowed: false,
      nextVerificationStatus: params.actorUser.verificationStatus,
      error: 'Users cannot change their primary account role after registration.',
    };
  }

  if (
    !isActorAdmin &&
    params.attemptedStatusChange &&
    params.attemptedStatusChange === 'Verified' &&
    params.actorUser.verificationStatus !== 'Verified'
  ) {
    return {
      allowed: false,
      nextVerificationStatus: params.actorUser.verificationStatus,
      error: 'Users cannot approve their own verification. An authorised Admin reviewer must verify the profile.',
    };
  }

  const nextVerificationStatus: ProfileVerificationStatus =
    !isActorAdmin &&
    params.editedVerifiedIdentityFields &&
    params.actorUser.verificationStatus === 'Verified'
      ? 'Pending Verification'
      : params.actorUser.verificationStatus;

  return {
    allowed: true,
    nextVerificationStatus,
  };
}

/**
 * Enforces Section 6 & 8 rule: A Supervisor can ONLY view/act on projects where:
 * 1) Agreement is accepted/active,
 * 2) Supervision was explicitly required/requested, AND
 * 3) This specific supervisor was invited (for invitation response) or assigned (for reporting).
 */
export function canSupervisorAccessProject(params: {
  supervisorId: string;
  assignment?: Pick<SupervisionAssignment, 'supervisorId' | 'status'>;
  invitation?: Pick<SupervisionRequest, 'invitedSupervisorId' | 'status'>;
  agreementAccepted: boolean;
  supervisionRequired: boolean;
}): boolean {
  if (!params.agreementAccepted || !params.supervisionRequired) return false;
  if (params.assignment && params.assignment.supervisorId === params.supervisorId) {
    return true;
  }
  if (
    params.invitation &&
    params.invitation.invitedSupervisorId === params.supervisorId &&
    (params.invitation.status === 'Invited' || params.invitation.status === 'Accepted')
  ) {
    return true;
  }
  return false;
}

/**
 * Dedicated embedded Stellar USDC wallets are active for Worker, Farmer, Sponsor, and Supervisor.
 * Admin holds read-only compliance oversight and never executes wallet transfers.
 */
export function canRoleExecuteWalletTransfer(role: UserRole): boolean {
  return (
    role === 'Worker' ||
    role === 'Farmer' ||
    role === 'Sponsor' ||
    role === 'Supervisor'
  );
}

/**
 * Enforces Section 13/4/5/6/7 rule: A logged-in user is strictly locked to their primary role's dashboard.
 */
export function canAccessRoleDashboard(userRole: UserRole, targetDashboard: UserRole): boolean {
  return userRole === targetDashboard;
}

// ============================================================================
// STELLAR WAGE & SPONSOR 30% SHARE CALCULATIONS (PRESERVED + FLEXIBLE)
// ============================================================================

export interface WorkerUsdcObligationBreakdown {
  workersCount: number;
  wagePerWorkerNaira: number;
  totalWageObligationNaira: number;
  referenceRateNgnPerUsdc: number;
  usdcPerWorker: number;
  totalUsdcObligation: number;
  sponsorShareDeducted: 0;
  individualWorkerObligations: {
    workerIndex: number;
    amountNaira: number;
    amountUsdc: number;
    sponsorShareDeducted: 0;
  }[];
}

export function calculateWorkerWageUsdcObligations(params: {
  workersCount: number;
  wagePerWorkerNaira: number;
  referenceRateNgnPerUsdc: number;
}): WorkerUsdcObligationBreakdown {
  const count = Math.max(0, Math.floor(params.workersCount));
  const wageNgn = Math.max(0, params.wagePerWorkerNaira);
  const rate = params.referenceRateNgnPerUsdc > 0 ? params.referenceRateNgnPerUsdc : 1600;

  const usdcPerWorker = Number((wageNgn / rate).toFixed(4));
  const totalUsdcObligation = Number((usdcPerWorker * count).toFixed(4));
  const totalWageObligationNaira = count * wageNgn;

  const individualWorkerObligations = Array.from({ length: count }, (_, idx) => ({
    workerIndex: idx + 1,
    amountNaira: wageNgn,
    amountUsdc: usdcPerWorker,
    sponsorShareDeducted: 0 as const,
  }));

  return {
    workersCount: count,
    wagePerWorkerNaira: wageNgn,
    totalWageObligationNaira,
    referenceRateNgnPerUsdc: rate,
    usdcPerWorker,
    totalUsdcObligation,
    sponsorShareDeducted: 0,
    individualWorkerObligations,
  };
}

export function calculateWorkerUsdcPaymentObligation(params: {
  workersCount: number;
  wagePerWorkerNaira: number;
  approvedNgnPerUsdcRate: number;
}) {
  const breakdown = calculateWorkerWageUsdcObligations({
    workersCount: params.workersCount,
    wagePerWorkerNaira: params.wagePerWorkerNaira,
    referenceRateNgnPerUsdc: params.approvedNgnPerUsdcRate,
  });
  return {
    workersCount: breakdown.workersCount,
    wagePerWorkerNaira: breakdown.wagePerWorkerNaira,
    totalObligationNaira: breakdown.totalWageObligationNaira,
    perWorkerUsdc: breakdown.usdcPerWorker,
    totalObligationUsdc: breakdown.totalUsdcObligation,
    sponsorShareDeducted: 0 as const,
  };
}

export function validateStellarPaymentDraft(params: {
  senderAddress: string;
  recipientAddress: string;
  assetCode: 'USDC' | 'XLM';
  assetIssuer: string;
  network: StellarNetworkType;
  amount: number;
  availableBalance: number;
  senderActivated: boolean;
  senderHasUsdcTrustline: boolean;
}): string | null {
  if (!params.senderActivated) {
    return 'Your Stellar wallet is not activated yet. Activate your wallet on Stellar Testnet first.';
  }
  if (!isValidStellarPublicAddress(params.recipientAddress)) {
    return 'Please enter a valid Stellar Ed25519 recipient public key starting with G.';
  }
  if (params.senderAddress.trim() === params.recipientAddress.trim()) {
    return 'Self-payment to the same Stellar wallet address is not allowed.';
  }
  const assetCheck = validateOfficialStellarAsset({
    assetCode: params.assetCode,
    assetIssuer: params.assetIssuer,
    network: params.network,
  });
  if (!assetCheck.valid) {
    return assetCheck.reason || 'Invalid Stellar asset configuration.';
  }
  if (params.assetCode === 'USDC' && !params.senderHasUsdcTrustline) {
    return 'Your wallet does not have an active official Circle USDC trustline yet.';
  }
  if (!Number.isFinite(params.amount) || params.amount <= 0) {
    return 'Payment amount must be greater than zero.';
  }
  if (params.amount > params.availableBalance) {
    return `Insufficient available ${params.assetCode} balance (${params.availableBalance.toFixed(2)} ${params.assetCode} available).`;
  }
  return null;
}

export function validateSorobanEscrowTransition(params: {
  escrowDomain: 'SPONSOR_SUPPORT_30_PERCENT' | 'WORKER_WAGE_0_PERCENT';
  currentStatus: SupportFundingAgreementRecord['status'] | WorkerPaymentAgreementRecord['paymentStatus'];
  requestedAction: 'DEPOSIT' | 'RELEASE' | 'REFUND' | 'DISPUTE';
  bothPartiesAccepted: boolean;
  evidenceOrWorkVerified: boolean;
}): { allowed: boolean; nextStatus: string; error?: string } {
  if (!params.bothPartiesAccepted && params.requestedAction !== 'REFUND') {
    return {
      allowed: false,
      nextStatus: params.currentStatus,
      error: 'Both parties must explicitly accept the agreement before escrow funds can be deposited or released.',
    };
  }

  if (params.escrowDomain === 'SPONSOR_SUPPORT_30_PERCENT') {
    if (params.currentStatus === 'Released to Farmer') {
      return {
        allowed: false,
        nextStatus: params.currentStatus,
        error: 'Double-payment prevention: Soroban support escrow has already been released.',
      };
    }
    if (params.requestedAction === 'DEPOSIT') {
      return { allowed: true, nextStatus: 'Funded in Escrow' };
    }
    if (params.requestedAction === 'RELEASE') {
      if (params.currentStatus !== 'Funded in Escrow') {
        return {
          allowed: false,
          nextStatus: params.currentStatus,
          error: 'Escrow must be funded before releasing support to the farmer.',
        };
      }
      return { allowed: true, nextStatus: 'Released to Farmer' };
    }
    if (params.requestedAction === 'REFUND') {
      return { allowed: true, nextStatus: 'Refunded' };
    }
    return { allowed: true, nextStatus: 'Disputed' };
  }

  if (params.currentStatus === 'Confirmed Paid' || params.currentStatus === 'Released to Worker') {
    return {
      allowed: false,
      nextStatus: params.currentStatus,
      error: 'Double-payment prevention: Worker wage escrow has already been released.',
    };
  }
  if (params.requestedAction === 'DEPOSIT') {
    return { allowed: true, nextStatus: 'Escrow Funded' };
  }
  if (params.requestedAction === 'RELEASE') {
    if (!params.evidenceOrWorkVerified) {
      return {
        allowed: false,
        nextStatus: params.currentStatus,
        error: 'Work completion must be confirmed by the hiring party before releasing worker wages from escrow.',
      };
    }
    return { allowed: true, nextStatus: 'Released to Worker' };
  }
  return { allowed: true, nextStatus: params.currentStatus };
}

export interface SponsorReturnCalculationResult {
  sharePercentage: 0 | 30;
  farmerRetentionPercentage: 70 | 100;
  shareType: ShareArrangementType;
  sponsorShareValue: number;
  farmerRetainedValue: number;
  formattedSummary: string;
}

export function calculateSponsorThirtyPercentShare(params: {
  shareType: ShareArrangementType;
  eligibleTotalAmount: number;
  unitLabel: string;
}): SponsorReturnCalculationResult {
  const safeTotal = Math.max(0, Number(params.eligibleTotalAmount) || 0);
  if (params.shareType === 'None (Standard Support)') {
    return {
      sharePercentage: 0,
      farmerRetentionPercentage: 100,
      shareType: params.shareType,
      sponsorShareValue: 0,
      farmerRetainedValue: safeTotal,
      formattedSummary: `No 30% produce/proceeds share applies (${safeTotal.toLocaleString('en-NG')} ${params.unitLabel} retained by farmer; terms defined explicitly in agreement).`,
    };
  }

  const sponsorShareValue = Math.round(safeTotal * 0.3 * 100) / 100;
  const farmerRetainedValue = Math.round(safeTotal * 0.7 * 100) / 100;

  const formattedSummary =
    params.shareType === '30% Farm Produce Share'
      ? `Sponsor receives 30% (${sponsorShareValue.toLocaleString('en-NG')} ${params.unitLabel}) of eligible harvest produce; Farmer retains 70% (${farmerRetainedValue.toLocaleString('en-NG')} ${params.unitLabel}).`
      : `Sponsor receives 30% (₦${sponsorShareValue.toLocaleString('en-NG')}) of eligible farm proceeds; Farmer retains 70% (₦${farmerRetainedValue.toLocaleString('en-NG')}).`;

  return {
    sharePercentage: 30,
    farmerRetentionPercentage: 70,
    shareType: params.shareType,
    sponsorShareValue,
    farmerRetainedValue,
    formattedSummary,
  };
}

export interface WorkerWageSummary {
  workersCount: number;
  paymentBasis: WorkerPaymentBasis;
  unitAmountNaira: number;
  totalLabourBudgetNaira: number;
  sponsorShareDeducted: 0;
  formattedRuleNotice: string;
}

export function calculateWorkerWageSummary(params: {
  workersNeeded: number;
  paymentAmountNaira: number;
  paymentBasis: WorkerPaymentBasis;
  durationDays?: number;
}): WorkerWageSummary {
  const workersCount = Math.max(1, Math.floor(Number(params.workersNeeded) || 1));
  const unitAmountNaira = Math.max(0, Number(params.paymentAmountNaira) || 0);
  const days = Math.max(1, Math.floor(Number(params.durationDays) || 1));

  let totalLabourBudgetNaira = 0;
  if (params.paymentBasis === 'Per Worker (Total Task)') {
    totalLabourBudgetNaira = workersCount * unitAmountNaira;
  } else if (params.paymentBasis === 'Per Worker (Daily)') {
    totalLabourBudgetNaira = workersCount * unitAmountNaira * days;
  } else {
    totalLabourBudgetNaira = unitAmountNaira;
  }

  return {
    workersCount,
    paymentBasis: params.paymentBasis,
    unitAmountNaira,
    totalLabourBudgetNaira,
    sponsorShareDeducted: 0,
    formattedRuleNotice: `Total Direct Labour Wage: ₦${totalLabourBudgetNaira.toLocaleString('en-NG')} across ${workersCount} worker(s). 0% Sponsor Share Deducted — Farm workers receive 100% of their agreed wages.`,
  };
}

export function acceptSponsorAgreementParty(
  agreement: SponsorFundingAgreement,
  party: 'Farmer' | 'Sponsor',
  timestampIso: string
): SponsorFundingAgreement {
  const updated: SponsorFundingAgreement = {
    ...agreement,
    historyLog: [...agreement.historyLog],
    updatedAt: timestampIso,
  };

  if (party === 'Farmer' && !updated.farmerAccepted) {
    updated.farmerAccepted = true;
    updated.farmerAcceptedAt = timestampIso;
    updated.historyLog.push(
      `Farmer (${updated.farmerName}) explicitly accepted agreement terms (${updated.shareType}) at ${timestampIso}`
    );
  }

  if (party === 'Sponsor' && !updated.sponsorAccepted) {
    updated.sponsorAccepted = true;
    updated.sponsorAcceptedAt = timestampIso;
    updated.historyLog.push(
      `Sponsor (${updated.sponsorName}) explicitly accepted agreement terms (${updated.shareType}) at ${timestampIso}`
    );
  }

  if (updated.farmerAccepted && updated.sponsorAccepted) {
    updated.status = 'Active Agreement';
    updated.historyLog.push(
      `Agreement activated after mutual acceptance by both Farmer and Sponsor at ${timestampIso}`
    );
  } else {
    updated.status = 'Pending Acceptance';
  }

  return updated;
}

export function evaluateWorkerPaymentTransition(
  payment: WorkerPayment,
  action: 'FARMER_CONFIRM_WORK_AND_INITIATE' | 'WORKER_CONFIRM_RECEIPT',
  timestampIso: string
): WorkerPayment {
  const next: WorkerPayment = {
    ...payment,
    sponsorShareDeducted: 0,
    updatedAt: timestampIso,
  };

  if (action === 'FARMER_CONFIRM_WORK_AND_INITIATE') {
    next.workConfirmedByFarmer = true;
  } else if (action === 'WORKER_CONFIRM_RECEIPT') {
    next.paymentConfirmedByWorker = true;
  }

  let nextStatus: WorkerPaymentStatus = 'Pending Work Completion';
  if (next.workConfirmedByFarmer && next.paymentConfirmedByWorker) {
    nextStatus = 'Confirmed Paid';
    next.paidAt = timestampIso;
  } else if (next.workConfirmedByFarmer && !next.paymentConfirmedByWorker) {
    nextStatus = 'Awaiting Payment Confirmation';
  }

  next.status = nextStatus;
  return next;
}

export function validateSupportRequestDraft(draft: Partial<SupportRequest>): string | null {
  if (!draft.title?.trim()) return 'Request title is required.';
  if (!draft.farmName?.trim()) return "Farmer's farm name is required.";
  if (!draft.farmingType?.trim()) return 'Farming type is required.';
  if (!draft.cropOrProduceType?.trim()) return 'Crop or produce type is required.';
  if (!draft.location?.trim()) return 'Farm location is required.';
  if (!draft.farmSize?.trim()) return 'Farm size is required.';
  if (!draft.description?.trim() || draft.description.trim().length < 15) {
    return 'Please provide a clear description of the farming project (at least 15 characters).';
  }
  if (!draft.farmingPeriod?.trim()) return 'Expected farming period is required.';
  if (!draft.expectedHarvestDate?.trim()) return 'Expected harvest date is required.';
  if (!draft.estimatedOutput?.trim()) return 'Estimated harvest or farm output is required.';
  if (!draft.preferredShareModel) {
    return 'Please choose whether this request uses standard support terms or an explicit 30% Produce / Farm Funds arrangement.';
  }
  if (
    draft.preferredShareModel !== 'None (Standard Support)' &&
    !draft.acknowledgedThirtyPercentNotice
  ) {
    return 'You must explicitly confirm and acknowledge the 30% Produce or Farm Funds sharing arrangement before submitting.';
  }
  return null;
}

export function validateWorkerRequestDraft(draft: Partial<WorkerRequest>): string | null {
  if (!draft.jobTitle?.trim()) return 'Job title is required.';
  if (!draft.workCategory?.trim()) return 'Type of farm work is required.';
  if (draft.workCategory === 'Other agricultural work' && !draft.customWorkCategory?.trim()) {
    return 'Please specify the custom agricultural work category.';
  }
  if (!draft.description?.trim() || draft.description.trim().length < 10) {
    return 'Description of the farm work is required.';
  }
  if (!draft.location?.trim()) return 'Farm location is required.';
  if (!draft.workersNeeded || Number(draft.workersNeeded) < 1) {
    return 'Number of workers needed must be at least 1.';
  }
  if (!draft.requiredSkills?.trim()) return 'Required skills or experience is required.';
  if (!draft.startDate?.trim()) return 'Start date is required.';
  if (!draft.expectedDuration?.trim()) return 'Expected duration is required.';
  if (!draft.workingHours?.trim()) return 'Working hours are required.';
  if (!draft.paymentAmountNaira || Number(draft.paymentAmountNaira) <= 0) {
    return 'Agreed payment amount per worker or team must be greater than ₦0.';
  }
  if (!draft.paymentMethod?.trim()) return 'Payment method is required.';
  if (!draft.acknowledgedWageRule) {
    return 'Please confirm that farm workers are paid directly for their labour with 0% sponsor share deduction.';
  }
  return null;
}

export function computeSeparatedPlatformMetrics(params: {
  supportRequests: SupportRequest[];
  sponsorAgreements: SponsorFundingAgreement[];
  workerRequests: WorkerRequest[];
  workerPayments: WorkerPayment[];
}) {
  const activeSponsorAgreements = params.sponsorAgreements.filter(
    (a) => a.status === 'Active Agreement' || a.status === 'Completed'
  );
  const totalSponsorCommittedNaira = activeSponsorAgreements.reduce(
    (sum, a) => sum + (Number(a.contributionValueNaira) || 0),
    0
  );

  const confirmedWorkerWagesPaidNaira = params.workerPayments
    .filter((p) => p.status === 'Confirmed Paid')
    .reduce((sum, p) => sum + (Number(p.amountNaira) || 0), 0);

  const awaitingConfirmationWagesNaira = params.workerPayments
    .filter((p) => p.status === 'Awaiting Payment Confirmation')
    .reduce((sum, p) => sum + (Number(p.amountNaira) || 0), 0);

  const totalOpenWorkerPositions = params.workerRequests
    .filter((r) => r.status === 'Open' || r.status === 'Hiring in Progress')
    .reduce((sum, r) => sum + Math.max(0, r.workersNeeded - r.workersHired), 0);

  return {
    sponsorSystem: {
      totalSupportRequests: params.supportRequests.length,
      activeSponsorAgreementsCount: activeSponsorAgreements.length,
      pendingSponsorAgreementsCount: params.sponsorAgreements.filter(
        (a) => a.status === 'Pending Acceptance'
      ).length,
      totalSponsorCommittedNaira,
      fixedSponsorSharePercentage: 30 as const,
    },
    workerSystem: {
      totalWorkerRequests: params.workerRequests.length,
      totalOpenWorkerPositions,
      confirmedWorkerWagesPaidNaira,
      awaitingConfirmationWagesNaira,
      sponsorDeductionOnWorkerWages: 0 as const,
    },
  };
}

// ============================================================================
// ACCEPTANCE FEE (ANTI-ABSCONDING COMMITMENT BOND) & BITCOIN SETTLEMENT HELPERS
// ============================================================================

export const DEFAULT_NGN_PER_USDC_RATE = 1600;

export function computeUsdcFromNaira(
  amountNaira: number,
  ngnPerUsdcRate: number = DEFAULT_NGN_PER_USDC_RATE
): number {
  const safeNaira = Math.max(0, Number(amountNaira) || 0);
  const safeRate = ngnPerUsdcRate > 0 ? ngnPerUsdcRate : DEFAULT_NGN_PER_USDC_RATE;
  return Number((safeNaira / safeRate).toFixed(4));
}

export interface AcceptanceFeeCalculation {
  agreedPrincipalNaira: number;
  feePercentage: number;
  feeAmountNaira: number;
  feeAmountUsdc: number;
  feeAmountSats: number;
  ngnPerUsdcRate: number;
  ngnPerBtcRate: number;
  assetCode: 'BTC' | 'USDC';
  policySummary: string;
}

/**
 * Computes a fair anti-absconding commitment Acceptance Fee (5% of agreed wage/sponsorship principal,
 * bounded between ₦1,000 and ₦25,000, converted to integer Bitcoin satoshis).
 * 100% refundable upon verified completion; forfeited to the Sponsor/Hirer only if the Worker or Farmer
 * goes into hiding / absconds without fulfilment.
 */
export function calculateAcceptanceFee(params: {
  principalNaira: number;
  obligorRole: 'Worker' | 'Farmer';
  ngnPerUsdcRate?: number;
  ngnPerBtcRate?: number;
}): AcceptanceFeeCalculation {
  const principal = Math.max(0, Number(params.principalNaira) || 0);
  const rate =
    params.ngnPerUsdcRate && params.ngnPerUsdcRate > 0
      ? params.ngnPerUsdcRate
      : DEFAULT_NGN_PER_USDC_RATE;
  const btcRate =
    params.ngnPerBtcRate && params.ngnPerBtcRate > 0
      ? params.ngnPerBtcRate
      : DEFAULT_NGN_PER_BTC_FALLBACK;
  const rawFivePercent = Math.round(principal * 0.05);
  const feeAmountNaira = Math.min(25000, Math.max(1000, rawFivePercent || 1000));
  const feeAmountUsdc = computeUsdcFromNaira(feeAmountNaira, rate);
  const { sats: feeAmountSats } = ngnToSatsWithQuote(feeAmountNaira, {
    ngnPerBtc: btcRate,
    expiresAt: new Date(Date.now() + QUOTE_TTL_MS).toISOString(),
  });
  const btcDisplay = (feeAmountSats / SATS_PER_BTC).toFixed(8);
  const roleLabel = params.obligorRole === 'Worker' ? 'Worker' : 'Farmer';

  return {
    agreedPrincipalNaira: principal,
    feePercentage: 5,
    feeAmountNaira,
    feeAmountUsdc,
    feeAmountSats,
    ngnPerUsdcRate: rate,
    ngnPerBtcRate: btcRate,
    assetCode: 'BTC',
    policySummary: `${roleLabel} Acceptance Fee: ${feeAmountSats.toLocaleString('en-US')} sats (${btcDisplay} BTC · ₦${feeAmountNaira.toLocaleString('en-NG')}) held as anti-absconding commitment bond. 100% refunded upon completion; forfeited to Sponsor/Hirer if ${roleLabel.toLowerCase()} goes into hiding or abandons the agreement.`,
  };
}

export function evaluateAcceptanceFeeTransition(params: {
  record: AcceptanceFeeRecord;
  action:
    | 'LOCK_FEE'
    | 'REFUND_ON_COMPLETION'
    | 'REPORT_ABSCONDED_AND_FORFEIT'
    | 'DISPUTE';
  actorId: string;
  actorRole: UserRole;
  timestampIso: string;
  reason?: string;
  settlementHash?: string;
}): { allowed: boolean; nextRecord: AcceptanceFeeRecord; error?: string } {
  const { record, action, actorId, actorRole, timestampIso, reason, settlementHash } = params;

  if (record.status === 'Refunded' || record.status === 'Forfeited (Absconded)') {
    return {
      allowed: false,
      nextRecord: record,
      error: `Acceptance fee has already been finalised as "${record.status}".`,
    };
  }

  if (action === 'LOCK_FEE') {
    if (actorId !== record.obligorId && actorRole !== 'Admin') {
      return {
        allowed: false,
        nextRecord: record,
        error: `Only the assigned ${record.obligorRole} (${record.obligorName}) can lock their acceptance fee.`,
      };
    }
    if (record.status !== 'Pending Deposit') {
      return {
        allowed: false,
        nextRecord: record,
        error: `Acceptance fee cannot be locked from status "${record.status}".`,
      };
    }
    return {
      allowed: true,
      nextRecord: {
        ...record,
        status: 'Locked in Escrow',
        transactionHash: settlementHash || record.transactionHash,
        updatedAt: timestampIso,
      },
    };
  }

  if (action === 'REFUND_ON_COMPLETION') {
    if (actorId !== record.beneficiaryId && actorRole !== 'Admin') {
      return {
        allowed: false,
        nextRecord: record,
        error: 'Only the Sponsor/Hirer beneficiary or an Admin can authorise completion refund.',
      };
    }
    if (record.status !== 'Locked in Escrow' && record.status !== 'Disputed') {
      return {
        allowed: false,
        nextRecord: record,
        error: 'Acceptance fee must be locked in escrow before it can be refunded.',
      };
    }
    return {
      allowed: true,
      nextRecord: {
        ...record,
        status: 'Refunded',
        settlementHash: settlementHash || record.settlementHash,
        updatedAt: timestampIso,
        resolvedAt: timestampIso,
      },
    };
  }

  if (action === 'REPORT_ABSCONDED_AND_FORFEIT') {
    if (actorId !== record.beneficiaryId && actorRole !== 'Admin') {
      return {
        allowed: false,
        nextRecord: record,
        error: 'Only the aggrieved Sponsor/Hirer beneficiary or an Admin can report absconding and claim acceptance fee forfeiture.',
      };
    }
    if (record.status !== 'Locked in Escrow' && record.status !== 'Disputed') {
      return {
        allowed: false,
        nextRecord: record,
        error: 'Acceptance fee must be locked in escrow before forfeiture can be claimed.',
      };
    }
    const cleanReason = (reason || '').trim();
    if (cleanReason.length < 10) {
      return {
        allowed: false,
        nextRecord: record,
        error: 'Please provide clear details (at least 10 characters) describing how the worker/farmer absconded or went into hiding.',
      };
    }
    return {
      allowed: true,
      nextRecord: {
        ...record,
        status: 'Forfeited (Absconded)',
        abscondedReason: cleanReason,
        reportedById: actorId,
        settlementHash: settlementHash || record.settlementHash,
        updatedAt: timestampIso,
        resolvedAt: timestampIso,
      },
    };
  }

  // DISPUTE
  if (
    actorId !== record.obligorId &&
    actorId !== record.beneficiaryId &&
    actorRole !== 'Admin'
  ) {
    return {
      allowed: false,
      nextRecord: record,
      error: 'Only agreement participants or an Admin can raise a dispute on this acceptance fee.',
    };
  }
  return {
    allowed: true,
    nextRecord: {
      ...record,
      status: 'Disputed',
      abscondedReason: reason?.trim() || record.abscondedReason,
      updatedAt: timestampIso,
    },
  };
}

export function normalizeAccountCode(raw: string): string {
  return (raw || '').trim().replace(/\s+/g, ' ').toUpperCase();
}

export function evaluateStealthAdminTrigger(params: {
  recentClickTimestampsMs: number[];
  nowMs: number;
  requiredClicks?: number;
  windowMs?: number;
}): { triggered: boolean; nextTimestampsMs: number[]; clickCount: number } {
  const requiredClicks = params.requiredClicks ?? 3;
  const windowMs = params.windowMs ?? 3000;
  const recent = params.recentClickTimestampsMs.filter(
    (ts) => Number.isFinite(ts) && params.nowMs - ts <= windowMs && params.nowMs >= ts
  );
  const next = [...recent, params.nowMs];
  if (next.length >= requiredClicks) {
    return {
      triggered: true,
      nextTimestampsMs: [],
      clickCount: requiredClicks,
    };
  }
  return {
    triggered: false,
    nextTimestampsMs: next,
    clickCount: next.length,
  };
}

export function normalizeBitcoinNetworkSelection(raw: string): BitcoinNetworkType | null {
  const clean = (raw || '').trim().toLowerCase();
  if (clean === 'testnet' || clean === 'signet' || clean === 'mainnet') {
    return clean;
  }
  return null;
}

export function getBitcoinNetworkExplorerInfo(network: BitcoinNetworkType): {
  network: BitcoinNetworkType;
  label: string;
  esploraUrl: string;
  explorerBaseUrl: string;
  addressPrefixHint: string;
  isProductionMainnet: boolean;
} {
  if (network === 'mainnet') {
    return {
      network: 'mainnet',
      label: 'Bitcoin Mainnet',
      esploraUrl: 'https://mempool.space/api',
      explorerBaseUrl: 'https://mempool.space',
      addressPrefixHint: 'bc1q... / 1... / 3...',
      isProductionMainnet: true,
    };
  }
  if (network === 'signet') {
    return {
      network: 'signet',
      label: 'Bitcoin Signet',
      esploraUrl: 'https://mempool.space/signet/api',
      explorerBaseUrl: 'https://mempool.space/signet',
      addressPrefixHint: 'tb1q... (Signet)',
      isProductionMainnet: false,
    };
  }
  return {
    network: 'testnet',
    label: 'Bitcoin Testnet',
    esploraUrl: 'https://mempool.space/testnet/api',
    explorerBaseUrl: 'https://mempool.space/testnet',
    addressPrefixHint: 'tb1q... / m... / n...',
    isProductionMainnet: false,
  };
}

export interface AdminUserActivitySummary {
  userId: string;
  fullName: string;
  email: string;
  role: PublicUserRole;
  sponsorType?: 'individual' | 'organisation';
  verificationStatus: ProfileVerificationStatus;
  location: string;
  totalActions: number;
  metrics: { label: string; value: number }[];
  latestActivityAt: string;
  walletStatus: string;
  walletConfirmedSats: number;
}

export interface AdminRoleActivityEvent {
  id: string;
  actorId: string;
  actorName: string;
  actorRole: PublicUserRole;
  category:
    | 'Support Request'
    | 'Sponsor Offer'
    | 'Support Agreement'
    | 'Worker Job'
    | 'Job Application'
    | 'Work Agreement'
    | 'Worker Wage'
    | 'Supervision'
    | 'Supervision Report'
    | 'Marketplace'
    | 'Acceptance Bond'
    | 'Bitcoin Tx';
  title: string;
  detail: string;
  status: string;
  timestamp: string;
}

export interface AdminRoleActivityOverview {
  roleCounts: Record<PublicUserRole, { accounts: number; actions: number }>;
  userSummaries: AdminUserActivitySummary[];
  events: AdminRoleActivityEvent[];
}

export function buildAdminRoleActivityOverview(params: {
  users: PlatformUser[];
  supportRequests: SupportRequest[];
  sponsorOffers: SponsorOffer[];
  workerRequests: WorkerRequest[];
  workerApplications: WorkerApplication[];
  sponsorAgreements: SponsorFundingAgreement[];
  workerAgreements?: WorkerAgreement[];
  workerPayments: WorkerPayment[];
  supervisionRequests: SupervisionRequest[];
  supervisionAssignments: SupervisionAssignment[];
  supervisionReports: SupervisionReport[];
  produceListings?: ProduceListing[];
  marketplaceOrders?: MarketplaceOrder[];
  acceptanceFees?: AcceptanceFeeRecord[];
  btcWallets?: BitcoinWalletRecord[];
  btcTxs?: BitcoinTransactionRecord[];
  roleFilter?: 'All' | PublicUserRole;
  searchQuery?: string;
  selectedUserId?: string;
}): AdminRoleActivityOverview {
  const publicUsers = params.users.filter(
    (u): u is PlatformUser & { role: PublicUserRole } =>
      u.role === 'Farmer' || u.role === 'Sponsor' || u.role === 'Supervisor' || u.role === 'Worker'
  );
  const roleByUserId = new Map<string, PublicUserRole>();
  const nameByUserId = new Map<string, string>();
  for (const u of publicUsers) {
    roleByUserId.set(u.id, u.role);
    nameByUserId.set(u.id, u.fullName);
  }

  const allEvents: AdminRoleActivityEvent[] = [];

  for (const sr of params.supportRequests) {
    allEvents.push({
      id: `act_sr_${sr.id}`,
      actorId: sr.farmerId,
      actorName: sr.farmerName,
      actorRole: 'Farmer',
      category: 'Support Request',
      title: sr.title,
      detail: `${sr.farmName} · ${sr.assistanceType} · ₦${sr.fundingAmount.toLocaleString('en-NG')} (${sr.preferredShareModel})`,
      status: sr.status,
      timestamp: sr.updatedAt || sr.createdAt,
    });
  }

  for (const offer of params.sponsorOffers) {
    allEvents.push({
      id: `act_offer_${offer.id}`,
      actorId: offer.sponsorId,
      actorName: offer.sponsorName,
      actorRole: 'Sponsor',
      category: 'Sponsor Offer',
      title: offer.title,
      detail: `Offered to ${offer.farmerName} · ${offer.fundingOrMaterialContribution} (${offer.shareType})`,
      status: offer.status,
      timestamp: offer.updatedAt || offer.createdAt,
    });
  }

  for (const agr of params.sponsorAgreements) {
    allEvents.push({
      id: `act_agr_sp_${agr.id}`,
      actorId: agr.sponsorId,
      actorName: agr.sponsorName,
      actorRole: 'Sponsor',
      category: 'Support Agreement',
      title: agr.requestTitle,
      detail: `Sponsor agreement with ${agr.farmerName} · ${agr.sponsorContribution}`,
      status: agr.status,
      timestamp: agr.updatedAt || agr.createdAt,
    });
    allEvents.push({
      id: `act_agr_fm_${agr.id}`,
      actorId: agr.farmerId,
      actorName: agr.farmerName,
      actorRole: 'Farmer',
      category: 'Support Agreement',
      title: agr.requestTitle,
      detail: `Farmer support agreement with ${agr.sponsorName} · ${agr.shareType}`,
      status: agr.status,
      timestamp: agr.updatedAt || agr.createdAt,
    });
  }

  for (const wreq of params.workerRequests) {
    const actorRole: PublicUserRole = wreq.hirerRole === 'Sponsor' ? 'Sponsor' : 'Farmer';
    allEvents.push({
      id: `act_wreq_${wreq.id}`,
      actorId: wreq.hirerId || wreq.farmerId,
      actorName: wreq.hirerName,
      actorRole,
      category: 'Worker Job',
      title: wreq.jobTitle,
      detail: `${wreq.workCategory} · ${wreq.location} · ₦${wreq.paymentAmountNaira.toLocaleString('en-NG')} (${wreq.workersHired}/${wreq.workersNeeded} hired)`,
      status: wreq.status,
      timestamp: wreq.updatedAt || wreq.createdAt,
    });
  }

  for (const app of params.workerApplications) {
    allEvents.push({
      id: `act_wapp_${app.id}`,
      actorId: app.workerId,
      actorName: app.workerName,
      actorRole: 'Worker',
      category: 'Job Application',
      title: app.jobTitle,
      detail: `Applied to ${app.hirerName} (${app.hirerRole}) · Proposed ₦${app.proposedWageNaira.toLocaleString('en-NG')}`,
      status: app.status,
      timestamp: app.updatedAt || app.createdAt,
    });
  }

  for (const wagr of params.workerAgreements || []) {
    allEvents.push({
      id: `act_wagr_${wagr.id}`,
      actorId: wagr.workerId,
      actorName: wagr.workerName,
      actorRole: 'Worker',
      category: 'Work Agreement',
      title: wagr.jobTitle,
      detail: `Work agreement with ${wagr.hirerName || wagr.farmerName} · ₦${wagr.agreedWageNaira.toLocaleString('en-NG')}`,
      status: wagr.status,
      timestamp: wagr.updatedAt || wagr.createdAt,
    });
  }

  for (const pay of params.workerPayments) {
    allEvents.push({
      id: `act_pay_wk_${pay.id}`,
      actorId: pay.workerId,
      actorName: pay.workerName,
      actorRole: 'Worker',
      category: 'Worker Wage',
      title: `Wage: ${pay.jobTitle}`,
      detail: `₦${pay.amountNaira.toLocaleString('en-NG')} from ${pay.hirerName || pay.farmerName} (0% deduction)`,
      status: pay.status,
      timestamp: pay.paidAt || pay.createdAt,
    });
  }

  for (const supReq of params.supervisionRequests) {
    allEvents.push({
      id: `act_supreq_${supReq.id}`,
      actorId: supReq.invitedSupervisorId,
      actorName: supReq.invitedSupervisorName,
      actorRole: 'Supervisor',
      category: 'Supervision',
      title: `Supervision Invitation: ${supReq.projectTitle}`,
      detail: `Requested by ${supReq.requestedByName} (${supReq.requestedByRole})`,
      status: supReq.status,
      timestamp: supReq.updatedAt || supReq.createdAt,
    });
  }

  for (const rep of params.supervisionReports) {
    allEvents.push({
      id: `act_suprep_${rep.id}`,
      actorId: rep.supervisorId,
      actorName: rep.supervisorName,
      actorRole: 'Supervisor',
      category: 'Supervision Report',
      title: `${rep.reportType}: ${rep.summary}`,
      detail: rep.observations,
      status: rep.reportType,
      timestamp: rep.createdAt,
    });
  }

  for (const listing of params.produceListings || []) {
    allEvents.push({
      id: `act_list_${listing.id}`,
      actorId: listing.farmerId,
      actorName: listing.farmerName,
      actorRole: 'Farmer',
      category: 'Marketplace',
      title: `Produce Listing: ${listing.title}`,
      detail: `${listing.availableQuantity} ${listing.unitLabel} · ₦${listing.priceNgn.toLocaleString('en-NG')}`,
      status: listing.isAvailable ? 'Available' : 'Unavailable',
      timestamp: listing.updatedAt || listing.createdAt,
    });
  }

  for (const ord of params.marketplaceOrders || []) {
    const buyerRole = roleByUserId.get(ord.buyerId) || 'Sponsor';
    allEvents.push({
      id: `act_ord_${ord.orderId}`,
      actorId: ord.buyerId,
      actorName: ord.buyerName,
      actorRole: buyerRole,
      category: 'Marketplace',
      title: `Produce Order from ${ord.farmerName}`,
      detail: `${ord.totalSats.toLocaleString('en-US')} sats (₦${ord.totalNgnReference.toLocaleString('en-NG')})`,
      status: `${ord.paymentStatus} / ${ord.deliveryStatus}`,
      timestamp: ord.updatedAt || ord.createdAt,
    });
  }

  for (const fee of params.acceptanceFees || []) {
    allEvents.push({
      id: `act_fee_${fee.id}`,
      actorId: fee.obligorId,
      actorName: fee.obligorName,
      actorRole: fee.obligorRole,
      category: 'Acceptance Bond',
      title: `Acceptance Bond: ${fee.agreementTitle}`,
      detail: `${(fee.feeAmountSats ?? 0).toLocaleString('en-US')} sats (₦${fee.feeAmountNaira.toLocaleString('en-NG')})`,
      status: fee.status,
      timestamp: fee.updatedAt || fee.createdAt,
    });
  }

  for (const tx of params.btcTxs || []) {
    const actorRole = roleByUserId.get(tx.userId);
    if (!actorRole) continue;
    allEvents.push({
      id: `act_tx_${tx.transactionId}`,
      actorId: tx.userId,
      actorName: nameByUserId.get(tx.userId) || tx.userId,
      actorRole,
      category: 'Bitcoin Tx',
      title: `${tx.transactionType} (${tx.paymentMethod.toUpperCase()})`,
      detail: `${tx.amountSats.toLocaleString('en-US')} sats on ${tx.network}${tx.recipientName ? ` → ${tx.recipientName}` : ''}`,
      status: tx.paymentStatus,
      timestamp: tx.confirmedAt || tx.createdAt,
    });
  }

  allEvents.sort((a, b) => (b.timestamp || '').localeCompare(a.timestamp || ''));

  const roleCounts: AdminRoleActivityOverview['roleCounts'] = {
    Farmer: { accounts: 0, actions: 0 },
    Sponsor: { accounts: 0, actions: 0 },
    Supervisor: { accounts: 0, actions: 0 },
    Worker: { accounts: 0, actions: 0 },
  };
  for (const u of publicUsers) {
    roleCounts[u.role].accounts += 1;
  }
  for (const ev of allEvents) {
    roleCounts[ev.actorRole].actions += 1;
  }

  const walletByUser = new Map<string, BitcoinWalletRecord>();
  for (const w of params.btcWallets || []) {
    walletByUser.set(w.userId, w);
  }

  const query = (params.searchQuery || '').trim().toLowerCase();
  const roleFilter = params.roleFilter || 'All';

  const allUserSummaries: AdminUserActivitySummary[] = publicUsers.map((u) => {
    const userEvents = allEvents.filter((e) => e.actorId === u.id);
    const wallet = walletByUser.get(u.id);
    const metrics: { label: string; value: number }[] =
      u.role === 'Farmer'
        ? [
            {
              label: 'Support Reqs',
              value: params.supportRequests.filter((r) => r.farmerId === u.id).length,
            },
            {
              label: 'Agreements',
              value: params.sponsorAgreements.filter((a) => a.farmerId === u.id).length,
            },
            {
              label: 'Jobs Posted',
              value: params.workerRequests.filter((w) => w.farmerId === u.id || w.hirerId === u.id).length,
            },
            {
              label: 'Produce',
              value: (params.produceListings || []).filter((l) => l.farmerId === u.id).length,
            },
          ]
        : u.role === 'Sponsor'
          ? [
              {
                label: 'Offers Sent',
                value: params.sponsorOffers.filter((o) => o.sponsorId === u.id).length,
              },
              {
                label: 'Agreements',
                value: params.sponsorAgreements.filter((a) => a.sponsorId === u.id).length,
              },
              {
                label: 'Jobs Posted',
                value: params.workerRequests.filter((w) => w.hirerId === u.id).length,
              },
              {
                label: 'BTC Txs',
                value: (params.btcTxs || []).filter((t) => t.userId === u.id).length,
              },
            ]
          : u.role === 'Supervisor'
            ? [
                {
                  label: 'Invitations',
                  value: params.supervisionRequests.filter((r) => r.invitedSupervisorId === u.id).length,
                },
                {
                  label: 'Assignments',
                  value: params.supervisionAssignments.filter((a) => a.supervisorId === u.id).length,
                },
                {
                  label: 'Reports Filed',
                  value: params.supervisionReports.filter((r) => r.supervisorId === u.id).length,
                },
              ]
            : [
                {
                  label: 'Applications',
                  value: params.workerApplications.filter((a) => a.workerId === u.id).length,
                },
                {
                  label: 'Agreements',
                  value: (params.workerAgreements || []).filter((a) => a.workerId === u.id).length,
                },
                {
                  label: 'Wage Records',
                  value: params.workerPayments.filter((p) => p.workerId === u.id).length,
                },
              ];

    return {
      userId: u.id,
      fullName: u.fullName,
      email: u.email,
      role: u.role,
      sponsorType: u.sponsorType,
      verificationStatus: u.verificationStatus,
      location: `${u.townOrLocation}, ${u.state}`,
      totalActions: userEvents.length,
      metrics,
      latestActivityAt: userEvents[0]?.timestamp || u.updatedAt || u.createdAt,
      walletStatus: wallet?.connectionStatus || 'Not Connected',
      walletConfirmedSats: wallet?.confirmedSats || 0,
    };
  });

  const userSummaries = allUserSummaries
    .filter((s) => (roleFilter === 'All' ? true : s.role === roleFilter))
    .filter((s) =>
      !query
        ? true
        : s.fullName.toLowerCase().includes(query) ||
          s.email.toLowerCase().includes(query) ||
          s.location.toLowerCase().includes(query) ||
          s.role.toLowerCase().includes(query)
    )
    .sort((a, b) => b.totalActions - a.totalActions || b.latestActivityAt.localeCompare(a.latestActivityAt));

  const events = allEvents
    .filter((e) => (roleFilter === 'All' ? true : e.actorRole === roleFilter))
    .filter((e) => (params.selectedUserId ? e.actorId === params.selectedUserId : true))
    .filter((e) =>
      !query
        ? true
        : e.actorName.toLowerCase().includes(query) ||
          e.title.toLowerCase().includes(query) ||
          e.detail.toLowerCase().includes(query) ||
          e.category.toLowerCase().includes(query)
    );

  return {
    roleCounts,
    userSummaries,
    events,
  };
}

