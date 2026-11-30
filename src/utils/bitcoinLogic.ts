import type {
  AcademyLesson,
  AcceptanceFeeRecord,
  BitcoinAcademyProgress,
  BitcoinMerchant,
  BitcoinNetworkType,
  BitcoinTransactionRecord,
  ExchangeRateQuote,
  ImpactRecord,
  MarketplaceOrder,
  ProduceOrderStatus,
  UserRole,
} from '../types/farmfund';

// ============================================================================
// BITCOIN SATOSHI ARITHMETIC (NO FLOATING-POINT SETTLEMENT)
// ============================================================================

export const SATS_PER_BTC = 100_000_000;
export const DEFAULT_NGN_PER_BTC_FALLBACK = 148_500_000;
export const QUOTE_TTL_MS = 5 * 60 * 1000; // 5-minute quote expiry window

export function btcToSats(btcAmount: number | string): number {
  const str = String(btcAmount).trim();
  if (!/^\d+(\.\d+)?$/.test(str)) return 0;
  const [wholePart, fracPart = ''] = str.split('.');
  const whole = BigInt(wholePart || '0') * BigInt(SATS_PER_BTC);
  const paddedFrac = (fracPart + '00000000').slice(0, 8);
  const frac = BigInt(paddedFrac);
  const total = whole + frac;
  if (total > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new Error('Satoshis exceed safe integer precision.');
  }
  return Number(total);
}

export function satsToBtcString(sats: number): string {
  const safeSats = Math.max(0, Math.round(Number(sats) || 0));
  const whole = Math.floor(safeSats / SATS_PER_BTC);
  const rem = safeSats % SATS_PER_BTC;
  return `${whole}.${String(rem).padStart(8, '0')}`;
}

export function formatSatsAndBtc(sats: number): string {
  const safeSats = Math.max(0, Math.round(Number(sats) || 0));
  return `${safeSats.toLocaleString('en-US')} sats (${satsToBtcString(safeSats)} BTC)`;
}

export function ngnToSatsWithQuote(
  amountNgn: number,
  quote: Pick<ExchangeRateQuote, 'ngnPerBtc' | 'expiresAt'>,
  nowMs: number = Date.now()
): { sats: number; ngnReference: number; quoteExpired: boolean } {
  const safeNgn = Math.max(0, Math.round(Number(amountNgn) || 0));
  const expired = !isQuoteValid(quote, nowMs);
  const rate = Math.max(1, Math.round(Number(quote.ngnPerBtc) || DEFAULT_NGN_PER_BTC_FALLBACK));
  // Integer-safe rounding using BigInt so floating point precision never corrupts satoshi settlement
  const satsBig =
    (BigInt(safeNgn) * BigInt(SATS_PER_BTC) + BigInt(Math.floor(rate / 2))) / BigInt(rate);
  return {
    sats: Number(satsBig),
    ngnReference: safeNgn,
    quoteExpired: expired,
  };
}

export function satsToNgnEstimate(sats: number, ngnPerBtc: number): number {
  const safeSats = Math.max(0, Math.round(Number(sats) || 0));
  const safeRate = Math.max(1, Math.round(Number(ngnPerBtc) || DEFAULT_NGN_PER_BTC_FALLBACK));
  const ngnBig = (BigInt(safeSats) * BigInt(safeRate) + BigInt(SATS_PER_BTC / 2)) / BigInt(SATS_PER_BTC);
  return Number(ngnBig);
}

export function isQuoteValid(
  quote: Pick<ExchangeRateQuote, 'ngnPerBtc' | 'expiresAt'> | null | undefined,
  nowMs: number = Date.now()
): boolean {
  if (!quote || !quote.ngnPerBtc || quote.ngnPerBtc <= 0) return false;
  const exp = Date.parse(quote.expiresAt);
  if (!Number.isFinite(exp)) return false;
  return exp > nowMs;
}

export function assertFreshQuoteOrThrow(
  quote: ExchangeRateQuote | null | undefined,
  nowMs: number = Date.now()
): ExchangeRateQuote {
  if (!quote || !isQuoteValid(quote, nowMs)) {
    throw new Error(
      'Exchange-rate quote has expired or is missing. Refresh the live NGN/BTC quote before creating or confirming payment.'
    );
  }
  return quote;
}

// ============================================================================
// BITCOIN & LIGHTNING ADDRESS / INVOICE / BIP21 VALIDATION
// ============================================================================

const BECH32_CHARSET = 'qpzry9x8gf2tvdw0s3jn54khce6mua7l';
const BECH32_GENERATORS = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3];

function bech32Polymod(values: number[]): number {
  let chk = 1;
  for (const v of values) {
    const top = chk >> 25;
    chk = ((chk & 0x1ffffff) << 5) ^ v;
    for (let i = 0; i < 5; i++) {
      if ((top >> i) & 1) chk ^= BECH32_GENERATORS[i];
    }
  }
  return chk;
}

function bech32HrpExpand(hrp: string): number[] {
  const ret: number[] = [];
  for (let i = 0; i < hrp.length; i++) ret.push(hrp.charCodeAt(i) >> 5);
  ret.push(0);
  for (let i = 0; i < hrp.length; i++) ret.push(hrp.charCodeAt(i) & 31);
  return ret;
}

export function verifyBech32Checksum(address: string): {
  valid: boolean;
  hrp?: string;
  spec?: 'bech32' | 'bech32m';
} {
  const lower = address.trim().toLowerCase();
  if (lower.length < 14 || lower.length > 90) return { valid: false };
  const sep = lower.lastIndexOf('1');
  if (sep < 1 || sep + 7 > lower.length) return { valid: false };
  const hrp = lower.slice(0, sep);
  const dataPart = lower.slice(sep + 1);
  const data: number[] = [];
  for (let i = 0; i < dataPart.length; i++) {
    const idx = BECH32_CHARSET.indexOf(dataPart[i]);
    if (idx === -1) return { valid: false };
    data.push(idx);
  }
  const polymod = bech32Polymod([...bech32HrpExpand(hrp), ...data]);
  if (polymod === 1) return { valid: true, hrp, spec: 'bech32' };
  if (polymod === 0x2bc830a3) return { valid: true, hrp, spec: 'bech32m' };
  return { valid: false };
}

export function encodeBech32WitnessAddress(
  hrp: 'bc' | 'tb',
  witnessVersion: number,
  program: Uint8Array
): string {
  const words: number[] = [witnessVersion];
  let acc = 0;
  let bits = 0;
  for (const byte of program) {
    acc = (acc << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      words.push((acc >> bits) & 31);
    }
  }
  if (bits > 0) {
    words.push((acc << (5 - bits)) & 31);
  }
  const constVal = witnessVersion === 0 ? 1 : 0x2bc830a3;
  const polymod = bech32Polymod([...bech32HrpExpand(hrp), ...words, 0, 0, 0, 0, 0, 0]) ^ constVal;
  const checksum: number[] = [];
  for (let p = 0; p < 6; p++) {
    checksum.push((polymod >> (5 * (5 - p))) & 31);
  }
  return `${hrp}1${[...words, ...checksum].map((d) => BECH32_CHARSET[d]).join('')}`;
}

export function isValidBitcoinAddress(
  address: string,
  network?: BitcoinNetworkType
): boolean {
  const clean = (address || '').trim();
  if (!clean) return false;

  const lower = clean.toLowerCase();
  if (lower.startsWith('bc1') || lower.startsWith('tb1') || lower.startsWith('bcrt1')) {
    const decoded = verifyBech32Checksum(clean);
    if (!decoded.valid || !decoded.hrp) return false;
    if (network === 'mainnet') return decoded.hrp === 'bc';
    if (network === 'testnet' || network === 'signet') {
      return decoded.hrp === 'tb' || decoded.hrp === 'bcrt';
    }
    return true;
  }

  // Legacy P2PKH / P2SH Base58Check length & charset guard
  const base58Mainnet = /^[13][a-km-zA-HJ-NP-Z1-9]{25,34}$/;
  const base58Testnet = /^[mn2][a-km-zA-HJ-NP-Z1-9]{25,34}$/;
  if (network === 'mainnet') return base58Mainnet.test(clean);
  if (network === 'testnet' || network === 'signet') return base58Testnet.test(clean);
  return base58Mainnet.test(clean) || base58Testnet.test(clean);
}

export function isValidBolt11Invoice(
  invoice: string,
  network?: BitcoinNetworkType
): boolean {
  const clean = (invoice || '').trim().toLowerCase();
  if (clean.length < 30) return false;
  if (network === 'mainnet') {
    return /^lnbc[0-9munp]*1[qpzry9x8gf2tvdw0s3jn54khce6mua7l]{20,}$/.test(clean);
  }
  if (network === 'testnet') {
    return /^lntb[0-9munp]*1[qpzry9x8gf2tvdw0s3jn54khce6mua7l]{20,}$/.test(clean);
  }
  if (network === 'signet') {
    return /^lntbs[0-9munp]*1[qpzry9x8gf2tvdw0s3jn54khce6mua7l]{20,}$/.test(clean);
  }
  return /^ln(bc|tb|tbs)[0-9munp]*1[qpzry9x8gf2tvdw0s3jn54khce6mua7l]{20,}$/.test(clean);
}

export function buildBip21Uri(params: {
  address: string;
  amountSats?: number;
  label?: string;
  message?: string;
  lightningInvoice?: string;
}): string {
  const query = new URLSearchParams();
  if (params.amountSats && params.amountSats > 0) {
    query.set('amount', satsToBtcString(params.amountSats));
  }
  if (params.label?.trim()) query.set('label', params.label.trim().slice(0, 64));
  if (params.message?.trim()) query.set('message', params.message.trim().slice(0, 120));
  if (params.lightningInvoice?.trim()) {
    query.set('lightning', params.lightningInvoice.trim());
  }
  const qs = query.toString();
  return qs ? `bitcoin:${params.address.trim()}?${qs}` : `bitcoin:${params.address.trim()}`;
}

export function containsForbiddenSecretMaterial(input: string): boolean {
  const trimmed = (input || '').trim();
  if (!trimmed) return false;
  // WIF private keys (mainnet 5/K/L or testnet 9/c)
  if (/^[5KL9c][1-9A-HJ-NP-Za-km-z]{50,51}$/.test(trimmed)) return true;
  // BIP32 extended private keys
  if (/^(xprv|tprv|yprv|zprv|vprv)[1-9A-HJ-NP-Za-km-z]{80,}$/.test(trimmed)) return true;
  // Stellar secret seed
  if (/^S[A-Z2-7]{55}$/.test(trimmed)) return true;
  // 12 or 24 lowercase mnemonic seed words
  const words = trimmed.toLowerCase().split(/\s+/);
  if ((words.length === 12 || words.length === 24) && words.every((w) => /^[a-z]{3,8}$/.test(w))) {
    return true;
  }
  return false;
}

// ============================================================================
// BITCOIN PAYMENT DRAFT & ESCROW VALIDATION
// ============================================================================

export function validateBitcoinSendDraft(params: {
  senderRole: UserRole;
  walletType: 'external' | 'managed' | 'unconfigured';
  senderAddress: string;
  recipientInput: string;
  paymentMethod: 'lightning' | 'onchain';
  amountSats: number;
  availableSats: number;
  network: BitcoinNetworkType;
}): string | null {
  if (params.senderRole === 'Admin') {
    return 'Administrators have read-only oversight permissions and cannot initiate Bitcoin transfers or withdrawals.';
  }
  if (params.walletType === 'unconfigured') {
    return 'Connect an external Bitcoin/Lightning wallet or opt into the managed wallet first.';
  }
  const recipient = (params.recipientInput || '').trim();
  if (!recipient) {
    return 'Enter a destination Bitcoin address or Lightning invoice.';
  }
  if (containsForbiddenSecretMaterial(recipient)) {
    return 'Security block: Never paste private keys, xprv keys, or recovery seed phrases into FarmFund.';
  }
  if (params.paymentMethod === 'onchain') {
    if (!isValidBitcoinAddress(recipient, params.network)) {
      return `Invalid Bitcoin ${params.network} address. Expected ${params.network === 'mainnet' ? 'bc1... / 1... / 3...' : 'tb1... / m... / n... / 2...'}.`;
    }
    if (recipient === params.senderAddress.trim()) {
      return 'Self-payment to your own Bitcoin address is blocked.';
    }
  } else if (!isValidBolt11Invoice(recipient, params.network) && !recipient.includes('@')) {
    return `Enter a valid ${params.network} BOLT11 Lightning invoice or Lightning address.`;
  }

  if (!Number.isInteger(params.amountSats) || params.amountSats <= 0) {
    return 'Payment amount must be a positive integer satoshi amount (> 0 sats).';
  }
  if (params.paymentMethod === 'onchain' && params.amountSats < 546) {
    return 'On-chain Bitcoin outputs must meet the dust threshold (at least 546 sats).';
  }
  if (params.walletType === 'managed' && params.amountSats > params.availableSats) {
    return `Insufficient available balance (${params.availableSats.toLocaleString('en-US')} sats available; ${params.amountSats.toLocaleString('en-US')} sats requested).`;
  }
  return null;
}

export function calculateAcceptanceFeeBitcoin(params: {
  principalNaira: number;
  obligorRole: 'Worker' | 'Farmer';
  quote: ExchangeRateQuote;
  nowMs?: number;
}): {
  agreedPrincipalNaira: number;
  feePercentage: 5;
  feeAmountNaira: number;
  feeAmountSats: number;
  feeAmountBtcDisplay: string;
  ngnPerBtc: number;
  quoteId: string;
  quoteTimestamp: string;
  quoteExpiresAt: string;
  policySummary: string;
} {
  const validQuote = assertFreshQuoteOrThrow(params.quote, params.nowMs);
  const principal = Math.max(0, Math.round(Number(params.principalNaira) || 0));
  const rawFivePercent = Math.round(principal * 0.05);
  const feeAmountNaira = Math.min(25000, Math.max(1000, rawFivePercent || 1000));
  const converted = ngnToSatsWithQuote(feeAmountNaira, validQuote, params.nowMs);
  const roleLabel = params.obligorRole === 'Worker' ? 'Worker' : 'Farmer';

  return {
    agreedPrincipalNaira: principal,
    feePercentage: 5,
    feeAmountNaira,
    feeAmountSats: converted.sats,
    feeAmountBtcDisplay: satsToBtcString(converted.sats),
    ngnPerBtc: validQuote.ngnPerBtc,
    quoteId: validQuote.quoteId,
    quoteTimestamp: validQuote.quotedAt,
    quoteExpiresAt: validQuote.expiresAt,
    policySummary: `${roleLabel} Acceptance Fee: ${converted.sats.toLocaleString('en-US')} sats (₦${feeAmountNaira.toLocaleString('en-NG')}) held as anti-absconding commitment bond. 100% refunded upon completion; forfeited to Sponsor/Hirer only if ${roleLabel.toLowerCase()} goes into hiding or abandons the agreement.`,
  };
}

export function calculateWorkerWageBitcoinObligations(params: {
  workersCount: number;
  wagePerWorkerNaira: number;
  quote: ExchangeRateQuote;
  nowMs?: number;
}) {
  const validQuote = assertFreshQuoteOrThrow(params.quote, params.nowMs);
  const count = Math.max(1, Math.floor(Number(params.workersCount) || 1));
  const wageNgn = Math.max(0, Math.round(Number(params.wagePerWorkerNaira) || 0));
  const perWorker = ngnToSatsWithQuote(wageNgn, validQuote, params.nowMs);
  const totalWageNgn = count * wageNgn;
  const totalSats = perWorker.sats * count;

  return {
    workersCount: count,
    wagePerWorkerNaira: wageNgn,
    totalWageObligationNaira: totalWageNgn,
    satsPerWorker: perWorker.sats,
    totalSatsObligation: totalSats,
    totalBtcDisplay: satsToBtcString(totalSats),
    ngnPerBtc: validQuote.ngnPerBtc,
    quoteId: validQuote.quoteId,
    quoteExpiresAt: validQuote.expiresAt,
    sponsorShareDeducted: 0 as const,
  };
}

export function canAcceptVerifiedPaymentSettlement(params: {
  backendVerified: boolean;
  paymentStatus: BitcoinTransactionRecord['paymentStatus'];
  amountPaidSats: number;
  expectedAmountSats: number;
}): { ok: boolean; reason?: string } {
  if (!params.backendVerified) {
    return {
      ok: false,
      reason: 'Payment cannot be confirmed without server-side Esplora or Lightning provider verification.',
    };
  }
  if (params.paymentStatus !== 'Payment Confirmed') {
    return {
      ok: false,
      reason: `Payment status is "${params.paymentStatus}", not "Payment Confirmed".`,
    };
  }
  if (params.amountPaidSats < params.expectedAmountSats) {
    return {
      ok: false,
      reason: `Underpayment detected: paid ${params.amountPaidSats} sats, expected at least ${params.expectedAmountSats} sats.`,
    };
  }
  return { ok: true };
}

// ============================================================================
// PRODUCE MARKETPLACE ORDER 11-STATE MACHINE (PART 7)
// ============================================================================

const ALLOWED_ORDER_TRANSITIONS: Record<ProduceOrderStatus, ProduceOrderStatus[]> = {
  Draft: ['Pending Payment', 'Cancelled'],
  'Pending Payment': ['Payment Detected', 'Payment Confirmed', 'Cancelled'],
  'Payment Detected': ['Payment Confirmed', 'Disputed', 'Refunded'],
  'Payment Confirmed': ['Processing', 'Ready for Collection', 'Shipped', 'Disputed', 'Refunded'],
  Processing: ['Ready for Collection', 'Shipped', 'Disputed', 'Refunded'],
  'Ready for Collection': ['Delivered', 'Disputed', 'Refunded'],
  Shipped: ['Delivered', 'Disputed', 'Refunded'],
  Delivered: ['Disputed', 'Refunded'],
  Cancelled: [],
  Disputed: ['Refunded', 'Delivered'],
  Refunded: [],
};

export function validateMarketplaceOrderTransition(params: {
  order: MarketplaceOrder;
  nextStatus: ProduceOrderStatus;
  actorId: string;
  actorRole: UserRole;
  backendPaymentVerified: boolean;
}): { allowed: boolean; error?: string } {
  const { order, nextStatus, actorId, actorRole, backendPaymentVerified } = params;
  const allowedNext = ALLOWED_ORDER_TRANSITIONS[order.deliveryStatus] || [];
  if (!allowedNext.includes(nextStatus)) {
    return {
      allowed: false,
      error: `Invalid order state transition from "${order.deliveryStatus}" to "${nextStatus}".`,
    };
  }

  if (
    (nextStatus === 'Payment Confirmed' ||
      nextStatus === 'Processing' ||
      nextStatus === 'Ready for Collection' ||
      nextStatus === 'Shipped' ||
      nextStatus === 'Delivered') &&
    !backendPaymentVerified &&
    order.paymentStatus !== 'Payment Confirmed'
  ) {
    return {
      allowed: false,
      error: 'Unpaid or unverified orders cannot advance past payment verification.',
    };
  }

  if (nextStatus === 'Delivered' && actorId !== order.buyerId && actorRole !== 'Admin') {
    return {
      allowed: false,
      error: 'Only the buyer (collection/delivery confirmation) or an Admin can mark the order Delivered.',
    };
  }

  if (
    (nextStatus === 'Processing' ||
      nextStatus === 'Ready for Collection' ||
      nextStatus === 'Shipped') &&
    actorId !== order.farmerId &&
    actorRole !== 'Admin'
  ) {
    return {
      allowed: false,
      error: 'Only the selling farmer or an Admin can update fulfilment progress.',
    };
  }

  if (nextStatus === 'Refunded' && actorRole !== 'Admin' && actorId !== order.farmerId) {
    return {
      allowed: false,
      error: 'Only the farmer or an Admin can record a verified refund.',
    };
  }

  return { allowed: true };
}

// ============================================================================
// BITCOIN MERCHANT VALIDATION (PART 8)
// ============================================================================

export function canConfirmMerchantPayment(params: {
  actorRole: UserRole;
  verifiedByBackend: boolean;
  blockchainTransactionHash?: string;
}): { allowed: boolean; error?: string } {
  if (!params.verifiedByBackend || !params.blockchainTransactionHash?.trim()) {
    return {
      allowed: false,
      error:
        'Merchants cannot manually mark an unverified payment as received. Wait for backend Esplora or Lightning provider settlement verification.',
    };
  }
  return { allowed: true };
}

export function validateMerchantDraft(draft: Partial<BitcoinMerchant>, network: BitcoinNetworkType): string | null {
  if (!draft.businessName?.trim()) return 'Business name is required.';
  if (!draft.category?.trim()) return 'Business category is required.';
  if (!draft.location?.trim()) return 'Business location is required.';
  if (!draft.contact?.trim()) return 'Contact details are required.';
  if (!draft.description?.trim() || draft.description.trim().length < 12) {
    return 'Please describe your agricultural goods or services (min 12 characters).';
  }
  if (containsForbiddenSecretMaterial(draft.bitcoinAddress || '') || containsForbiddenSecretMaterial(draft.lightningAddress || '')) {
    return 'Security block: Never enter private keys or seed phrases.';
  }
  if (!draft.bitcoinAddress?.trim() || !isValidBitcoinAddress(draft.bitcoinAddress, network)) {
    return `Enter a valid Bitcoin ${network} receiving address (${network === 'mainnet' ? 'bc1... / 1... / 3...' : 'tb1... / m... / n...'}).`;
  }
  return null;
}

// ============================================================================
// BITCOIN ACADEMY GRADING & SUMMARY (PART 6)
// ============================================================================

export function evaluateAcademyQuizAttempt(
  lesson: AcademyLesson,
  selectedAnswers: Record<string, number>
): { score: number; passed: boolean; correctCount: number; totalCount: number } {
  const totalCount = lesson.quiz.length;
  if (totalCount === 0) {
    return { score: 100, passed: true, correctCount: 0, totalCount: 0 };
  }
  let correctCount = 0;
  for (const q of lesson.quiz) {
    if (selectedAnswers[q.id] === q.correctOptionIndex) {
      correctCount += 1;
    }
  }
  const score = Math.round((correctCount / totalCount) * 100);
  return {
    score,
    passed: score >= 70,
    correctCount,
    totalCount,
  };
}

// ============================================================================
// COMMUNITY IMPACT REPORTING AGGREGATOR (PART 9)
// ============================================================================

export interface CommunityImpactSummary {
  education: {
    enrolledUniqueUsers: number;
    lessonsCompletedCount: number;
    walletSafetyCompletedUsers: number;
    paymentProcedureUnderstoodUsers: number;
  };
  adoption: {
    activeConnectedWalletUsers: number;
    uniqueUsersReceivedBtcReal: number;
    uniqueUsersSentBtcReal: number;
    uniqueUsersCompletedEconomicPaymentsReal: number;
    repeatEconomicParticipants: number;
    totalRealTransactionsCount: number;
  };
  agriculturalEconomy: {
    farmersReceivingBtcCount: number;
    workersReceivingBtcWagesCount: number;
    suppliersReceivingBtcCount: number;
    verifiedMerchantsCount: number;
    completedBuyerOrdersCount: number;
    totalVerifiedEconomicSats: number;
    totalVerifiedEconomicNgnReference: number;
  };
  excludedTestnetOrSimulatedCount: number;
}

export function computeCommunityImpactReport(params: {
  lessons: AcademyLesson[];
  progressRecords: BitcoinAcademyProgress[];
  wallets: { userId: string; connectionStatus: string; network: BitcoinNetworkType }[];
  transactions: BitcoinTransactionRecord[];
  orders: MarketplaceOrder[];
  merchants: BitcoinMerchant[];
  impactRecords: ImpactRecord[];
  dateFrom?: string;
  dateTo?: string;
  communityFilter?: string;
}): CommunityImpactSummary {
  const fromMs = params.dateFrom ? Date.parse(params.dateFrom) : null;
  const toMs = params.dateTo ? Date.parse(params.dateTo) + 86400000 - 1 : null;

  const inDateRange = (iso?: string) => {
    if (!iso) return true;
    const ms = Date.parse(iso);
    if (!Number.isFinite(ms)) return true;
    if (fromMs !== null && ms < fromMs) return false;
    if (toMs !== null && ms > toMs) return false;
    return true;
  };

  // Education metrics (non-financial learning counts all real user completions)
  const filteredProgress = params.progressRecords.filter((p) => inDateRange(p.updatedAt));
  const enrolledUsers = new Set(filteredProgress.map((p) => p.userId));
  const completedLessons = filteredProgress.filter((p) => p.completionStatus === 'Completed');
  const safetyLessonIds = new Set(
    params.lessons
      .filter((l) => l.category === 'Wallets & Keys' || l.slug.includes('security') || l.slug.includes('scam'))
      .map((l) => l.id)
  );
  const paymentLessonIds = new Set(
    params.lessons
      .filter((l) => l.category === 'Lightning & Payments' || l.slug.includes('sending') || l.slug.includes('receiving'))
      .map((l) => l.id)
  );
  const walletSafetyUsers = new Set(
    completedLessons.filter((p) => safetyLessonIds.has(p.lessonId)).map((p) => p.userId)
  );
  const paymentUnderstoodUsers = new Set(
    completedLessons.filter((p) => paymentLessonIds.has(p.lessonId)).map((p) => p.userId)
  );

  // Real economic adoption strictly EXCLUDES testnet, signet, simulated txs, and wallet creation
  const excludedTestnetOrSimulatedCount = params.transactions.filter(
    (tx) => tx.network !== 'mainnet' || tx.isSimulatedOrTestnet
  ).length;

  const realConfirmedTxs = params.transactions.filter(
    (tx) =>
      tx.network === 'mainnet' &&
      !tx.isSimulatedOrTestnet &&
      tx.paymentStatus === 'Payment Confirmed' &&
      inDateRange(tx.confirmedAt || tx.createdAt)
  );

  const realSenders = new Set(realConfirmedTxs.map((tx) => tx.userId));
  const realRecipients = new Set(
    realConfirmedTxs.map((tx) => tx.recipientId).filter((id) => Boolean(id))
  );
  const economicUserTxCounts = new Map<string, number>();
  for (const tx of realConfirmedTxs) {
    if (
      tx.transactionType === 'Produce Marketplace Order' ||
      tx.transactionType === 'Worker Wage Payment' ||
      tx.transactionType === 'Merchant Payment' ||
      tx.transactionType === 'Sponsor Support Release'
    ) {
      economicUserTxCounts.set(tx.userId, (economicUserTxCounts.get(tx.userId) || 0) + 1);
      if (tx.recipientId) {
        economicUserTxCounts.set(tx.recipientId, (economicUserTxCounts.get(tx.recipientId) || 0) + 1);
      }
    }
  }
  const repeatParticipants = Array.from(economicUserTxCounts.values()).filter((c) => c >= 2).length;

  const activeConnectedWallets = new Set(
    params.wallets
      .filter(
        (w) =>
          w.connectionStatus === 'External Wallet Connected' ||
          w.connectionStatus === 'Managed Wallet Active'
      )
      .map((w) => w.userId)
  );

  const realFarmers = new Set(
    realConfirmedTxs
      .filter((t) => t.transactionType === 'Produce Marketplace Order' || t.transactionType === 'Sponsor Support Release')
      .map((t) => t.recipientId)
      .filter(Boolean)
  );
  const realWorkers = new Set(
    realConfirmedTxs
      .filter((t) => t.transactionType === 'Worker Wage Payment')
      .map((t) => t.recipientId)
      .filter(Boolean)
  );
  const realSuppliers = new Set(
    realConfirmedTxs
      .filter((t) => t.transactionType === 'Merchant Payment')
      .map((t) => t.recipientId)
      .filter(Boolean)
  );

  const realCompletedOrders = params.orders.filter(
    (o) =>
      o.paymentStatus === 'Payment Confirmed' &&
      (o.deliveryStatus === 'Delivered' || o.deliveryStatus === 'Payment Confirmed') &&
      inDateRange(o.confirmedAt || o.createdAt) &&
      realConfirmedTxs.some((tx) => tx.relatedOrderId === o.orderId)
  );

  const verifiedMerchants = params.merchants.filter(
    (m) =>
      m.verificationStatus === 'Verified' &&
      (!params.communityFilter ||
        params.communityFilter === 'All' ||
        m.location.toLowerCase().includes(params.communityFilter.toLowerCase()))
  );

  const totalVerifiedEconomicSats = realConfirmedTxs.reduce((sum, t) => sum + t.amountSats, 0);
  const totalVerifiedEconomicNgnReference = realConfirmedTxs.reduce(
    (sum, t) => sum + t.amountNgnReference,
    0
  );

  return {
    education: {
      enrolledUniqueUsers: enrolledUsers.size,
      lessonsCompletedCount: completedLessons.length,
      walletSafetyCompletedUsers: walletSafetyUsers.size,
      paymentProcedureUnderstoodUsers: paymentUnderstoodUsers.size,
    },
    adoption: {
      activeConnectedWalletUsers: activeConnectedWallets.size,
      uniqueUsersReceivedBtcReal: realRecipients.size,
      uniqueUsersSentBtcReal: realSenders.size,
      uniqueUsersCompletedEconomicPaymentsReal: economicUserTxCounts.size,
      repeatEconomicParticipants: repeatParticipants,
      totalRealTransactionsCount: realConfirmedTxs.length,
    },
    agriculturalEconomy: {
      farmersReceivingBtcCount: realFarmers.size,
      workersReceivingBtcWagesCount: realWorkers.size,
      suppliersReceivingBtcCount: realSuppliers.size,
      verifiedMerchantsCount: verifiedMerchants.length,
      completedBuyerOrdersCount: realCompletedOrders.length,
      totalVerifiedEconomicSats,
      totalVerifiedEconomicNgnReference,
    },
    excludedTestnetOrSimulatedCount,
  };
}
