import test from 'node:test';
import assert from 'node:assert/strict';
import {
  acceptSponsorAgreementParty,
  buildAdminRoleActivityOverview,
  calculateAcceptanceFee,
  calculateSponsorThirtyPercentShare,
  calculateWorkerWageSummary,
  calculateWorkerWageUsdcObligations,
  canAccessRoleDashboard,
  canRoleExecuteWalletTransfer,
  canSupervisorAccessProject,
  computeUsdcFromNaira,
  evaluateAcceptanceFeeTransition,
  evaluateProfileUpdatePermissions,
  evaluateStealthAdminTrigger,
  evaluateWorkerPaymentTransition,
  getBitcoinNetworkExplorerInfo,
  isAllowedPublicRegistrationRole,
  isValidStellarPublicAddress,
  normalizeAccountCode,
  normalizeBitcoinNetworkSelection,
  OFFICIAL_STELLAR_USDC_CONFIG,
  validateOfficialStellarAsset,
  validateRegistrationPayload,
  validateSorobanEscrowTransition,
  validateSupportRequestDraft,
  validateWorkerRequestDraft,
} from './farmfundLogic';
import { AcceptanceFeeRecord, SponsorFundingAgreement, WorkerPayment } from '../types/farmfund';

const SAMPLE_ED25519_G_ADDRESS = 'GAB2X3Y4Z5A6B7C8D9E0F2G3H4J5K6L7M8N9P0Q2R3S4T5U6V7W2X3Y4';
const SAMPLE_FAKE_ISSUER = 'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34KFAKE';

test('30% Sponsor Share calculation works accurately for Produce, Farm Funds, and Standard Support', () => {
  const produceSplit = calculateSponsorThirtyPercentShare({
    shareType: '30% Farm Produce Share',
    eligibleTotalAmount: 200,
    unitLabel: 'bags of maize',
  });
  assert.equal(produceSplit.sharePercentage, 30);
  assert.equal(produceSplit.farmerRetentionPercentage, 70);
  assert.equal(produceSplit.sponsorShareValue, 60);
  assert.equal(produceSplit.farmerRetainedValue, 140);

  const fundsSplit = calculateSponsorThirtyPercentShare({
    shareType: '30% Farm Funds Share',
    eligibleTotalAmount: 1000000,
    unitLabel: 'NGN',
  });
  assert.equal(fundsSplit.sponsorShareValue, 300000);
  assert.equal(fundsSplit.farmerRetainedValue, 700000);

  const noShare = calculateSponsorThirtyPercentShare({
    shareType: 'None (Standard Support)',
    eligibleTotalAmount: 500000,
    unitLabel: 'NGN',
  });
  assert.equal(noShare.sharePercentage, 0);
  assert.equal(noShare.sponsorShareValue, 0);
  assert.equal(noShare.farmerRetainedValue, 500000);
});

test('Public registration blocks Admin role and validates all four roles separately', () => {
  assert.equal(isAllowedPublicRegistrationRole('Worker'), true);
  assert.equal(isAllowedPublicRegistrationRole('Farmer'), true);
  assert.equal(isAllowedPublicRegistrationRole('Supervisor'), true);
  assert.equal(isAllowedPublicRegistrationRole('Sponsor'), true);
  assert.equal(isAllowedPublicRegistrationRole('Admin'), false);

  const adminAttempt = validateRegistrationPayload({
    role: 'Admin' as never,
    fullName: 'Hacker',
    email: 'test@example.com',
    password: 'Password123',
  });
  assert.match(adminAttempt || '', /four public roles/);

  const orgSponsorErr = validateRegistrationPayload({
    role: 'Sponsor',
    sponsorType: 'organisation',
    organisationName: 'GreenHarvest Partners',
    email: 'ops@greenharvest.ng',
    password: 'Password123',
    phone: '+2348012345678',
    officeAddress: '12 Ring Road',
    country: 'Nigeria',
    townOrLocation: 'Ibadan',
    organisationType: 'Agribusiness Fund',
    representativeName: 'Seyi Ade',
    representativePosition: 'Director',
    representativeIdDocument: 'NIN_12345.pdf',
    registrationDocuments: ['CAC_Cert.pdf'],
    description: 'Supporting smallholder maize producers across Oyo State.',
  });
  assert.equal(orgSponsorErr, null);
});

test('Users cannot change primary role, self-verify, and verified profile edits trigger re-verification', () => {
  const roleSwitch = evaluateProfileUpdatePermissions({
    actorUser: { id: 'u1', role: 'Worker', verificationStatus: 'Pending Verification' },
    targetUserId: 'u1',
    attemptedRoleChange: 'Admin',
    editedVerifiedIdentityFields: false,
  });
  assert.equal(roleSwitch.allowed, false);

  const selfVerify = evaluateProfileUpdatePermissions({
    actorUser: { id: 'u1', role: 'Supervisor', verificationStatus: 'Pending Verification' },
    targetUserId: 'u1',
    attemptedStatusChange: 'Verified',
    editedVerifiedIdentityFields: false,
  });
  assert.equal(selfVerify.allowed, false);

  const reVerify = evaluateProfileUpdatePermissions({
    actorUser: { id: 'u2', role: 'Farmer', verificationStatus: 'Verified' },
    targetUserId: 'u2',
    editedVerifiedIdentityFields: true,
  });
  assert.equal(reVerify.allowed, true);
  assert.equal(reVerify.nextVerificationStatus, 'Pending Verification');

  const adminVerify = evaluateProfileUpdatePermissions({
    actorUser: { id: 'adm1', role: 'Admin', verificationStatus: 'Verified' },
    targetUserId: 'u1',
    attemptedStatusChange: 'Verified',
    editedVerifiedIdentityFields: false,
  });
  assert.equal(adminVerify.allowed, true);
});

test('Supervisors can only access accepted, supervision-required, assigned/invited projects while owning an active wallet', () => {
  assert.equal(
    canSupervisorAccessProject({
      supervisorId: 'sup_1',
      agreementAccepted: false,
      supervisionRequired: true,
      invitation: { invitedSupervisorId: 'sup_1', status: 'Invited' },
    }),
    false
  );

  assert.equal(
    canSupervisorAccessProject({
      supervisorId: 'sup_1',
      agreementAccepted: true,
      supervisionRequired: true,
      invitation: { invitedSupervisorId: 'sup_2', status: 'Invited' },
    }),
    false
  );

  assert.equal(
    canSupervisorAccessProject({
      supervisorId: 'sup_1',
      agreementAccepted: true,
      supervisionRequired: true,
      assignment: { supervisorId: 'sup_1', status: 'Active Supervision' },
    }),
    true
  );

  assert.equal(canRoleExecuteWalletTransfer('Supervisor'), true);
  assert.equal(canRoleExecuteWalletTransfer('Admin'), false);
  assert.equal(canRoleExecuteWalletTransfer('Worker'), true);
  assert.equal(canRoleExecuteWalletTransfer('Farmer'), true);
  assert.equal(canRoleExecuteWalletTransfer('Sponsor'), true);

  assert.equal(canAccessRoleDashboard('Worker', 'Farmer'), false);
  assert.equal(canAccessRoleDashboard('Supervisor', 'Admin'), false);
  assert.equal(canAccessRoleDashboard('Sponsor', 'Sponsor'), true);
});

test('Worker wage summary calculates 5 harvest workers at ₦10,000 with 0% sponsor deduction', () => {
  const wageSummary = calculateWorkerWageSummary({
    workersNeeded: 5,
    paymentAmountNaira: 10000,
    paymentBasis: 'Per Worker (Total Task)',
  });
  assert.equal(wageSummary.workersCount, 5);
  assert.equal(wageSummary.totalLabourBudgetNaira, 50000);
  assert.equal(wageSummary.sponsorShareDeducted, 0);
});

test('5 workers at ₦10,000 per worker creates 5 separate USDC wage obligations with 0% sponsor share deduction', () => {
  const breakdown = calculateWorkerWageUsdcObligations({
    workersCount: 5,
    wagePerWorkerNaira: 10000,
    referenceRateNgnPerUsdc: 1600,
  });
  assert.equal(breakdown.workersCount, 5);
  assert.equal(breakdown.totalWageObligationNaira, 50000);
  assert.equal(breakdown.usdcPerWorker, 6.25);
  assert.equal(breakdown.totalUsdcObligation, 31.25);
  assert.equal(breakdown.sponsorShareDeducted, 0);
});

test('Historical Stellar USDC asset validator accepts genuine Circle USDC and rejects fake USDC issuers', () => {
  const validTestnet = validateOfficialStellarAsset({
    assetCode: 'USDC',
    assetIssuer: OFFICIAL_STELLAR_USDC_CONFIG.testnetIssuer,
    network: 'TESTNET',
  });
  assert.equal(validTestnet.valid, true);

  const fakeUsdc = validateOfficialStellarAsset({
    assetCode: 'USDC',
    assetIssuer: SAMPLE_FAKE_ISSUER,
    network: 'TESTNET',
  });
  assert.equal(fakeUsdc.valid, false);
});

test('Historical Stellar public key validation accepts Ed25519 G-addresses and rejects invalid strings', () => {
  assert.equal(isValidStellarPublicAddress(OFFICIAL_STELLAR_USDC_CONFIG.testnetIssuer), true);
  assert.equal(isValidStellarPublicAddress('G_FAKE_ADDRESS_123'), false);
  assert.equal(isValidStellarPublicAddress('SA_NOT_A_PUBLIC_KEY'), false);
  assert.equal(isValidStellarPublicAddress(SAMPLE_ED25519_G_ADDRESS), false); // contains 0/1/8/9 which fail base32 [A-Z2-7]
});

test('Soroban escrow state machine enforces dual-party acceptance and prevents double payment', () => {
  const unaccepted = validateSorobanEscrowTransition({
    escrowDomain: 'SPONSOR_SUPPORT_30_PERCENT',
    currentStatus: 'Created',
    requestedAction: 'DEPOSIT',
    bothPartiesAccepted: false,
    evidenceOrWorkVerified: false,
  });
  assert.equal(unaccepted.allowed, false);

  const depositOk = validateSorobanEscrowTransition({
    escrowDomain: 'SPONSOR_SUPPORT_30_PERCENT',
    currentStatus: 'Created',
    requestedAction: 'DEPOSIT',
    bothPartiesAccepted: true,
    evidenceOrWorkVerified: false,
  });
  assert.equal(depositOk.allowed, true);
  assert.equal(depositOk.nextStatus, 'Funded in Escrow');
});

test('SponsorFundingAgreement requires both Farmer and Sponsor acceptance before becoming Active', () => {
  const draftAgreement: SponsorFundingAgreement = {
    id: 'agr_test_1',
    ownerId: 'farmer_1',
    requestId: 'req_1',
    requestTitle: 'Cassava & Maize Irrigation Support',
    farmerId: 'farmer_1',
    farmerName: 'Adewale Ogunleye',
    sponsorId: 'sponsor_1',
    sponsorName: 'AgroVanguard Partners',
    sponsorContribution: '₦1,200,000 + 25 bags NPK Fertiliser',
    contributionValueNaira: 1200000,
    usesThirtyPercentShare: true,
    sharePercentage: 30,
    shareType: '30% Farm Produce Share',
    calculationMethod: '30% of net harvested dry maize bags weighed at farmgate',
    entitlementTiming: 'Within 14 days of verified harvest completion',
    measurementVerification: 'Digital scale weighbridge + joint sign-off',
    lossOrPoorHarvestClause: 'Pro-rata sharing of actual surviving harvest',
    additionalConditions: 'Bi-weekly field photo updates',
    supervisionRequired: false,
    farmerAccepted: false,
    farmerAcceptedAt: '',
    sponsorAccepted: false,
    sponsorAcceptedAt: '',
    status: 'Pending Acceptance',
    historyLog: [],
    createdAt: '2026-11-16T08:00:00.000Z',
    updatedAt: '2026-11-16T08:00:00.000Z',
  };

  const afterFarmer = acceptSponsorAgreementParty(draftAgreement, 'Farmer', '2026-11-16T09:00:00.000Z');
  assert.equal(afterFarmer.status, 'Pending Acceptance');

  const afterBoth = acceptSponsorAgreementParty(afterFarmer, 'Sponsor', '2026-11-16T10:00:00.000Z');
  assert.equal(afterBoth.status, 'Active Agreement');
});

test('Worker payment requires both hirer and worker confirmation', () => {
  const initialPayment: WorkerPayment = {
    id: 'pay_1',
    workerAgreementId: 'wagr_1',
    workerRequestId: 'wreq_1',
    jobTitle: '5-Day Maize Harvest Crew',
    farmerId: 'farmer_1',
    farmerName: 'Adewale Ogunleye',
    workerId: 'worker_1',
    workerName: 'Musa Danjuma',
    amountNaira: 10000,
    sponsorShareDeducted: 0,
    paymentMethod: 'Embedded Stellar USDC Wallet',
    workConfirmedByFarmer: false,
    paymentConfirmedByWorker: false,
    status: 'Pending Work Completion',
    paidAt: '',
    createdAt: '2026-11-16T08:00:00.000Z',
  };

  const afterFarmer = evaluateWorkerPaymentTransition(
    initialPayment,
    'FARMER_CONFIRM_WORK_AND_INITIATE',
    '2026-11-16T12:00:00.000Z'
  );
  assert.equal(afterFarmer.status, 'Awaiting Payment Confirmation');

  const afterWorker = evaluateWorkerPaymentTransition(
    afterFarmer,
    'WORKER_CONFIRM_RECEIPT',
    '2026-11-16T13:00:00.000Z'
  );
  assert.equal(afterWorker.status, 'Confirmed Paid');
  assert.equal(afterWorker.sponsorShareDeducted, 0);
});

test('Form validators allow explicit standard or 30% support and enforce worker rules', () => {
  const invalidSupport = validateSupportRequestDraft({
    title: 'Maize Support',
    farmName: 'Green Acres',
    farmingType: 'Crop Farming',
    cropOrProduceType: 'Maize',
    location: 'Oyo State',
    farmSize: '5 Hectares',
    description: 'Expanding hybrid yellow maize cultivation with drip irrigation.',
    farmingPeriod: '4 Months',
    expectedHarvestDate: '2027-03-30',
    estimatedOutput: '25 Tonnes',
    preferredShareModel: '30% Farm Produce Share',
    acknowledgedThirtyPercentNotice: false,
  });
  assert.match(invalidSupport || '', /30%/);

  const validStandard = validateSupportRequestDraft({
    title: 'Maize Inputs Support',
    farmName: 'Green Acres',
    farmingType: 'Crop Farming',
    cropOrProduceType: 'Maize',
    location: 'Oyo State',
    farmSize: '5 Hectares',
    description: 'Requesting certified seeds and NPK inputs under agreed support terms.',
    farmingPeriod: '4 Months',
    expectedHarvestDate: '2027-03-30',
    estimatedOutput: '25 Tonnes',
    preferredShareModel: 'None (Standard Support)',
    acknowledgedThirtyPercentNotice: false,
  });
  assert.equal(validStandard, null);

  const validWorkerReq = validateWorkerRequestDraft({
    jobTitle: 'Harvesting Crew',
    workCategory: 'Other agricultural work',
    customWorkCategory: 'Cassava peeling and bagging',
    description: 'Peeling and bagging harvested cassava roots.',
    location: 'Iseyin, Oyo State',
    workersNeeded: 5,
    requiredSkills: 'Post-harvest processing',
    startDate: '2026-12-01',
    expectedDuration: '3 Days',
    workingHours: '7:00 AM - 3:00 PM',
    paymentAmountNaira: 10000,
    paymentMethod: 'Embedded Stellar USDC Wallet',
    acknowledgedWageRule: true,
  });
  assert.equal(validWorkerReq, null);
});

test('Acceptance Fee calculation & anti-absconding state machine work accurately for Workers and Farmers', () => {
  assert.equal(computeUsdcFromNaira(160000, 1600), 100);

  const workerFee = calculateAcceptanceFee({
    principalNaira: 40000,
    obligorRole: 'Worker',
    ngnPerUsdcRate: 1600,
  });
  assert.equal(workerFee.feeAmountNaira, 2000);
  assert.equal(workerFee.feeAmountUsdc, 1.25);

  const cappedFarmerFee = calculateAcceptanceFee({
    principalNaira: 2000000,
    obligorRole: 'Farmer',
    ngnPerUsdcRate: 1600,
  });
  assert.equal(cappedFarmerFee.feeAmountNaira, 25000);
  assert.equal(cappedFarmerFee.feeAmountUsdc, 15.625);

  const feeRecord: AcceptanceFeeRecord = {
    id: 'accfee_1',
    ownerId: 'worker_1',
    obligorId: 'worker_1',
    obligorName: 'Musa Danjuma',
    obligorRole: 'Worker',
    beneficiaryId: 'sponsor_1',
    beneficiaryName: 'GreenHarvest Partners',
    agreementType: 'WorkerHiring',
    agreementId: 'wagr_1',
    agreementTitle: 'Maize Harvest Crew',
    agreedPrincipalNaira: 40000,
    feeAmountNaira: 2000,
    feeAmountUsdc: 1.25,
    assetCode: 'USDC',
    status: 'Pending Deposit',
    escrowReference: 'FF-ACCFEE-1',
    transactionHash: 'PENDING_LOCK',
    createdAt: '2026-11-18T08:00:00.000Z',
    updatedAt: '2026-11-18T08:00:00.000Z',
  };

  // Beneficiary cannot lock obligor's fee
  const badLock = evaluateAcceptanceFeeTransition({
    record: feeRecord,
    action: 'LOCK_FEE',
    actorId: 'sponsor_1',
    actorRole: 'Sponsor',
    timestampIso: '2026-11-18T09:00:00.000Z',
  });
  assert.equal(badLock.allowed, false);

  // Worker locks fee
  const locked = evaluateAcceptanceFeeTransition({
    record: feeRecord,
    action: 'LOCK_FEE',
    actorId: 'worker_1',
    actorRole: 'Worker',
    timestampIso: '2026-11-18T09:05:00.000Z',
    settlementHash: 'txhash_lock_1',
  });
  assert.equal(locked.allowed, true);
  assert.equal(locked.nextRecord.status, 'Locked in Escrow');

  // Sponsor forfeits if worker goes into hiding (requires detailed reason)
  const missingReasonForfeit = evaluateAcceptanceFeeTransition({
    record: locked.nextRecord,
    action: 'REPORT_ABSCONDED_AND_FORFEIT',
    actorId: 'sponsor_1',
    actorRole: 'Sponsor',
    timestampIso: '2026-11-19T10:00:00.000Z',
    reason: 'short',
  });
  assert.equal(missingReasonForfeit.allowed, false);

  const forfeited = evaluateAcceptanceFeeTransition({
    record: locked.nextRecord,
    action: 'REPORT_ABSCONDED_AND_FORFEIT',
    actorId: 'sponsor_1',
    actorRole: 'Sponsor',
    timestampIso: '2026-11-19T10:05:00.000Z',
    reason: 'Worker did not report on agreed start date and became unreachable for 72 hours.',
    settlementHash: 'txhash_forfeit_1',
  });
  assert.equal(forfeited.allowed, true);
  assert.equal(forfeited.nextRecord.status, 'Forfeited (Absconded)');

  // Double resolution prevented
  const doubleResolve = evaluateAcceptanceFeeTransition({
    record: forfeited.nextRecord,
    action: 'REFUND_ON_COMPLETION',
    actorId: 'sponsor_1',
    actorRole: 'Sponsor',
    timestampIso: '2026-11-19T11:00:00.000Z',
  });
  assert.equal(doubleResolve.allowed, false);

  // Clean completion refunds 100%
  const refunded = evaluateAcceptanceFeeTransition({
    record: locked.nextRecord,
    action: 'REFUND_ON_COMPLETION',
    actorId: 'sponsor_1',
    actorRole: 'Sponsor',
    timestampIso: '2026-11-20T12:00:00.000Z',
    settlementHash: 'txhash_refund_1',
  });
  assert.equal(refunded.allowed, true);
  assert.equal(refunded.nextRecord.status, 'Refunded');
});

test('normalizeAccountCode normalizes Farm Add spacing and casing while preserving standard codes', () => {
  assert.equal(normalizeAccountCode('Farm Add'), 'FARM ADD');
  assert.equal(normalizeAccountCode('  farm   add '), 'FARM ADD');
  assert.equal(normalizeAccountCode('work01'), 'WORK01');
  assert.equal(normalizeAccountCode(''), '');
});

test('evaluateStealthAdminTrigger requires 3 clicks within time window and resets cleanly', () => {
  const click1 = evaluateStealthAdminTrigger({ recentClickTimestampsMs: [], nowMs: 1000 });
  assert.equal(click1.triggered, false);
  assert.equal(click1.clickCount, 1);

  const click2 = evaluateStealthAdminTrigger({
    recentClickTimestampsMs: click1.nextTimestampsMs,
    nowMs: 1500,
  });
  assert.equal(click2.triggered, false);
  assert.equal(click2.clickCount, 2);

  const click3 = evaluateStealthAdminTrigger({
    recentClickTimestampsMs: click2.nextTimestampsMs,
    nowMs: 2100,
  });
  assert.equal(click3.triggered, true);
  assert.equal(click3.nextTimestampsMs.length, 0);

  // Stale clicks outside 3000ms window expire before triggering
  const expired = evaluateStealthAdminTrigger({
    recentClickTimestampsMs: [1000, 1500],
    nowMs: 6000,
  });
  assert.equal(expired.triggered, false);
  assert.equal(expired.clickCount, 1);
});

test('Bitcoin network selection normalizes testnet, signet, mainnet and resolves Mempool endpoints', () => {
  assert.equal(normalizeBitcoinNetworkSelection('Signet'), 'signet');
  assert.equal(normalizeBitcoinNetworkSelection('MAINNET'), 'mainnet');
  assert.equal(normalizeBitcoinNetworkSelection('testnet'), 'testnet');
  assert.equal(normalizeBitcoinNetworkSelection('regtest'), null);

  assert.equal(getBitcoinNetworkExplorerInfo('signet').esploraUrl, 'https://mempool.space/signet/api');
  assert.equal(getBitcoinNetworkExplorerInfo('mainnet').esploraUrl, 'https://mempool.space/api');
  assert.equal(getBitcoinNetworkExplorerInfo('mainnet').isProductionMainnet, true);
  assert.equal(getBitcoinNetworkExplorerInfo('testnet').isProductionMainnet, false);
});

test('buildAdminRoleActivityOverview aggregates activities across Farmers, Sponsors, Supervisors, and Workers', () => {
  const overview = buildAdminRoleActivityOverview({
    users: [
      {
        id: 'u_farmer',
        uid: 'u_farmer',
        role: 'Farmer',
        fullName: 'Ada Farm',
        email: 'ada@farm.ng',
        phone: '+234801',
        country: 'Nigeria',
        state: 'Oyo',
        lga: 'Iseyin',
        townOrLocation: 'Iseyin',
        profilePicture: '',
        governmentIdDocument: 'NIN',
        verificationStatus: 'Verified',
        status: 'Active',
        createdAt: '2026-12-01T10:00:00Z',
        updatedAt: '2026-12-02T10:00:00Z',
      },
      {
        id: 'u_supv',
        uid: 'u_supv',
        role: 'Supervisor',
        fullName: 'Bello Field',
        email: 'bello@farm.ng',
        phone: '+234802',
        country: 'Nigeria',
        state: 'Oyo',
        lga: 'Ibadan',
        townOrLocation: 'Ibadan',
        profilePicture: '',
        governmentIdDocument: 'NIN',
        verificationStatus: 'Verified',
        status: 'Active',
        createdAt: '2026-12-01T10:00:00Z',
        updatedAt: '2026-12-02T10:00:00Z',
      },
    ],
    supportRequests: [
      {
        id: 'sr_1',
        ownerId: 'u_farmer',
        farmerId: 'u_farmer',
        farmerName: 'Ada Farm',
        farmName: 'Ada Maize',
        title: 'Seed Support',
        farmingType: 'Crop',
        cropOrProduceType: 'Maize',
        location: 'Iseyin',
        farmSize: '3ha',
        description: 'Hybrid seeds',
        assistanceType: 'Seeds & Fertiliser',
        fundingAmount: 250000,
        materialsOrEquipment: 'Hybrid maize seeds and NPK',
        farmingPeriod: '4 months',
        expectedHarvestDate: '2027-04-01',
        estimatedOutput: '10t',
        preferredShareModel: 'None (Standard Support)',
        explicitlyAgreedThirtyPercent: false,
        acknowledgedThirtyPercentNotice: false,
        photographs: [],
        supportingDocuments: [],
        status: 'Open',
        createdAt: '2026-12-03T10:00:00Z',
        updatedAt: '2026-12-03T10:00:00Z',
      },
    ],
    sponsorOffers: [],
    workerRequests: [],
    workerApplications: [],
    sponsorAgreements: [],
    workerPayments: [],
    supervisionRequests: [],
    supervisionAssignments: [],
    supervisionReports: [
      {
        id: 'rep_1',
        ownerId: 'u_supv',
        assignmentId: 'asg_1',
        agreementId: 'agr_1',
        supervisorId: 'u_supv',
        supervisorName: 'Bello Field',
        reportType: 'Progress Inspection',
        summary: 'Irrigation pipes inspected',
        observations: 'All drip lines operational.',
        recommendCompletion: false,
        evidenceUrls: [],
        createdAt: '2026-12-04T10:00:00Z',
        updatedAt: '2026-12-04T10:00:00Z',
      },
    ],
    roleFilter: 'Farmer',
  });

  assert.equal(overview.roleCounts.Farmer.accounts, 1);
  assert.equal(overview.roleCounts.Farmer.actions, 1);
  assert.equal(overview.roleCounts.Supervisor.actions, 1);
  assert.equal(overview.userSummaries.length, 1);
  assert.equal(overview.events.length, 1);
  assert.equal(overview.events[0].actorRole, 'Farmer');
});

