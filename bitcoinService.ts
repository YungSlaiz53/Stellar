import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Express, NextFunction, Request, Response } from 'express';
import type {
  AcceptanceFeeRecord,
  BitcoinMerchant,
  BitcoinNetworkStatus,
  BitcoinNetworkType,
  BitcoinPaymentMethod,
  BitcoinPaymentStatus,
  BitcoinTransactionRecord,
  BitcoinWalletRecord,
  ExchangeRateQuote,
  ImpactRecord,
  MarketplaceOrder,
  MerchantPaymentRequest,
  OrganisationRepresentative,
  ShareArrangementType,
  SponsorType,
  SupportFundingAgreementRecord,
  UserRole,
  UserWallet,
  WalletActivationRecord,
  WalletAuditLog,
  WalletTransaction,
  WorkerPaymentAgreementRecord,
} from './src/types/farmfund';
import {
  DEFAULT_NGN_PER_BTC_FALLBACK,
  QUOTE_TTL_MS,
  containsForbiddenSecretMaterial,
  encodeBech32WitnessAddress,
  isQuoteValid,
  isValidBitcoinAddress,
  isValidBolt11Invoice,
  ngnToSatsWithQuote,
  satsToBtcString,
  validateBitcoinSendDraft,
  buildBip21Uri,
} from './src/utils/bitcoinLogic';
import {
  getBitcoinNetworkExplorerInfo,
  normalizeAccountCode,
  normalizeBitcoinNetworkSelection,
} from './src/utils/farmfundLogic';

// ============================================================================
// SERVER CONFIGURATION (STRICTLY SERVER-SIDE SECRETS & SAFE DEFAULTS)
// ============================================================================

let runtimeBitcoinNetworkOverride: BitcoinNetworkType | null = null;

export function getBitcoinConfig() {
  const networkRaw = (
    runtimeBitcoinNetworkOverride ||
    process.env.BITCOIN_NETWORK ||
    'testnet'
  )
    .trim()
    .toLowerCase();
  const network: BitcoinNetworkType =
    networkRaw === 'mainnet' ? 'mainnet' : networkRaw === 'signet' ? 'signet' : 'testnet';

  const explorerInfo = getBitcoinNetworkExplorerInfo(network);
  const esploraUrl =
    runtimeBitcoinNetworkOverride
      ? explorerInfo.esploraUrl
      : (process.env.BITCOIN_RPC_URL || '').trim() || explorerInfo.esploraUrl;

  const provider = (process.env.BITCOIN_PROVIDER || 'esplora-bip21').trim();
  const providerApiKey = (process.env.BITCOIN_PROVIDER_API_KEY || '').trim();
  const providerWebhookSecret = (process.env.BITCOIN_PROVIDER_WEBHOOK_SECRET || '').trim();

  const lightningEnabled =
    (process.env.LIGHTNING_ENABLED || 'true').trim().toLowerCase() !== 'false';
  const lightningProvider = (process.env.LIGHTNING_PROVIDER || 'bolt11-webln').trim();
  const lightningApiKey = (process.env.LIGHTNING_API_KEY || '').trim();
  const lightningWebhookSecret = (process.env.LIGHTNING_WEBHOOK_SECRET || '').trim();

  const ngnRateProvider = (process.env.NGN_RATE_PROVIDER || 'coingecko').trim();
  const ngnOnrampEnabled =
    (process.env.NGN_ONRAMP_ENABLED || 'false').trim().toLowerCase() === 'true';
  const ngnOnrampProvider = (process.env.NGN_ONRAMP_PROVIDER || '').trim();

  return {
    network,
    esploraUrl,
    provider,
    providerApiKey,
    providerWebhookSecret,
    lightningEnabled,
    lightningProvider,
    lightningApiKey,
    lightningWebhookSecret,
    ngnRateProvider,
    ngnOnrampEnabled,
    ngnOnrampProvider,
  };
}

const VAULT_STORAGE_DIR =
  process.env.VERCEL || process.env.AWS_LAMBDA_FUNCTION_NAME ? os.tmpdir() : process.cwd();
const BITCOIN_VAULT_FILE = path.resolve(VAULT_STORAGE_DIR, '.server-bitcoin-vault.json');
const LEGACY_STELLAR_VAULT_FILE = path.resolve(process.cwd(), '.server-stellar-vault.json');

const MASTER_KEY_MATERIAL =
  process.env.BITCOIN_CUSTODY_MASTER_KEY ||
  process.env.STELLAR_CUSTODY_MASTER_KEY ||
  'farmfund-bitcoin-server-custody-master-key-do-not-expose';

const VAULT_AES_KEY = crypto.createHash('sha256').update(MASTER_KEY_MATERIAL).digest();
const SESSION_HMAC_KEY = crypto
  .createHash('sha256')
  .update(`session:${MASTER_KEY_MATERIAL}`)
  .digest();

// ============================================================================
// CRYPTOGRAPHIC KEY ENCRYPTION, AUTHENTICATION TOKENS & RATE LIMITING
// ============================================================================

function hashPassword(raw: string): string {
  return crypto.createHash('sha256').update(`farmfund-salt:${raw}`).digest('hex');
}

function encryptSecret(plain: string): {
  ivHex: string;
  authTagHex: string;
  cipherTextHex: string;
} {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', VAULT_AES_KEY, iv);
  const encrypted = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  return {
    ivHex: iv.toString('hex'),
    authTagHex: cipher.getAuthTag().toString('hex'),
    cipherTextHex: encrypted.toString('hex'),
  };
}

function generateBech32Keypair(network: BitcoinNetworkType): {
  address: string;
  encryptedWifPlaceholder: { ivHex: string; authTagHex: string; cipherTextHex: string };
} {
  const ecdh = crypto.createECDH('secp256k1');
  ecdh.generateKeys();
  const compressedPub = ecdh.getPublicKey(null, 'compressed');
  const sha = crypto.createHash('sha256').update(compressedPub).digest();
  const hash160 = crypto.createHash('ripemd160').update(sha).digest();
  const hrp: 'bc' | 'tb' = network === 'mainnet' ? 'bc' : 'tb';
  const address = encodeBech32WitnessAddress(hrp, 0, hash160);
  const privHex = ecdh.getPrivateKey('hex');
  return {
    address,
    encryptedWifPlaceholder: encryptSecret(privHex),
  };
}

export interface AuthSessionClaims {
  userId: string;
  role: UserRole;
  iat: number;
  exp: number;
}

export function signAuthToken(userId: string, role: UserRole): string {
  const nowSec = Math.floor(Date.now() / 1000);
  const claims: AuthSessionClaims = {
    userId,
    role,
    iat: nowSec,
    exp: nowSec + 60 * 60 * 24 * 7, // 7 days
  };
  const payload = Buffer.from(JSON.stringify(claims)).toString('base64url');
  const sig = crypto
    .createHmac('sha256', SESSION_HMAC_KEY)
    .update(payload)
    .digest('base64url');
  return `${payload}.${sig}`;
}

export function verifyAuthToken(token: string): AuthSessionClaims | null {
  try {
    const parts = (token || '').trim().split('.');
    if (parts.length !== 2) return null;
    const [payload, sig] = parts;
    const expectedSig = crypto
      .createHmac('sha256', SESSION_HMAC_KEY)
      .update(payload)
      .digest('base64url');
    const sigBuf = Buffer.from(sig);
    const expBuf = Buffer.from(expectedSig);
    if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
      return null;
    }
    const claims = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as AuthSessionClaims;
    if (!claims.userId || !claims.role || !claims.exp) return null;
    if (claims.exp < Math.floor(Date.now() / 1000)) return null;
    return claims;
  } catch {
    return null;
  }
}

export interface AuthenticatedRequest extends Request {
  auth?: AuthSessionClaims;
}

export function extractAuthFromRequest(req: Request): AuthSessionClaims | null {
  const header = req.headers.authorization || '';
  if (!header.startsWith('Bearer ')) return null;
  return verifyAuthToken(header.slice(7));
}

export function requireAuth(req: AuthenticatedRequest, res: Response, next: NextFunction): void {
  const claims = extractAuthFromRequest(req);
  if (!claims) {
    res.status(401).json({
      error: 'Authentication required. Please sign in to obtain an authorised session token.',
    });
    return;
  }
  req.auth = claims;
  next();
}

// Per-IP / route sliding-window rate limiter
const rateBuckets = new Map<string, number[]>();

export function checkRateLimit(key: string, maxRequests: number, windowMs: number): boolean {
  const now = Date.now();
  const prev = (rateBuckets.get(key) || []).filter((ts) => now - ts < windowMs);
  if (prev.length >= maxRequests) {
    rateBuckets.set(key, prev);
    return false;
  }
  prev.push(now);
  rateBuckets.set(key, prev);
  return true;
}

export function rateLimitMiddleware(bucketName: string, maxRequests: number, windowMs: number) {
  return (req: Request, res: Response, next: NextFunction) => {
    const key = `${bucketName}:${req.ip || 'local'}`;
    if (!checkRateLimit(key, maxRequests, windowMs)) {
      res.status(429).json({
        error: 'Too many requests. Please wait a moment before retrying.',
      });
      return;
    }
    next();
  };
}

// ============================================================================
// SERVER VAULT & HISTORICAL STELLAR / SOROBAN ARCHIVE STATE
// ============================================================================

export interface DevAccountEntry {
  code: 'Farm Add' | 'FAMER01' | 'SPON01' | 'COMP01' | 'WORK01' | 'SUPV01';
  userId: string;
  role: UserRole;
  sponsorType?: SponsorType;
  displayName: string;
  email: string;
  passwordHash: string;
  mustChangePasswordOnFirstLogin: boolean;
}

interface EncryptedBitcoinCustodyEntry {
  walletId: string;
  userId: string;
  address: string;
  ivHex: string;
  authTagHex: string;
  cipherTextHex: string;
  createdAt: string;
}

export interface HistoricalStellarRecordsArchive {
  migratedAt: string;
  sourceFileFound: boolean;
  wallets: Record<string, UserWallet>;
  transactions: WalletTransaction[];
  supportEscrows: SupportFundingAgreementRecord[];
  workerEscrows: WorkerPaymentAgreementRecord[];
  activations: WalletActivationRecord[];
  auditLogs: WalletAuditLog[];
}

export interface BitcoinServerVaultState {
  activeBitcoinNetwork?: BitcoinNetworkType;
  custodyEntries: Record<string, EncryptedBitcoinCustodyEntry>;
  wallets: Record<string, BitcoinWalletRecord>;
  transactions: BitcoinTransactionRecord[];
  supportEscrows: SupportFundingAgreementRecord[];
  workerEscrows: WorkerPaymentAgreementRecord[];
  auditLogs: WalletAuditLog[];
  idempotencyKeys: Record<string, string>;
  devAccounts: Record<string, DevAccountEntry>;
  escrowVaultAddress?: string;
  escrowVaultEncryptedSecret?: {
    ivHex: string;
    authTagHex: string;
    cipherTextHex: string;
  };
  historicalStellarRecords: HistoricalStellarRecordsArchive;
}

function createInitialDevAccounts(): Record<string, DevAccountEntry> {
  const initialDevPassword =
    process.env.DEV_TEMP_ACCOUNT_PASSWORD ||
    process.env.FARMFUND_DEV_INITIAL_PASSWORD ||
    'FarmFundTemp#2026';
  const initialHash = hashPassword(initialDevPassword);

  const adminPassword =
    (process.env.FARMFUND_ADMIN_PASSWORD_OVERRIDE || '').trim() || '1234567890';
  const adminHash = hashPassword(adminPassword);

  return {
    'FARM ADD': {
      code: 'Farm Add',
      userId: 'dev_admin_famad01',
      role: 'Admin',
      displayName: 'FarmFund Chief Administrator (Farm Add)',
      email: 'admin.farmadd@farmfund.ng',
      passwordHash: adminHash,
      mustChangePasswordOnFirstLogin: false,
    },
    WORK01: {
      code: 'WORK01',
      userId: 'dev_worker_work01',
      role: 'Worker',
      displayName: 'Musa Danjuma (WORK01)',
      email: 'worker.work01@farmfund.ng',
      passwordHash: initialHash,
      mustChangePasswordOnFirstLogin: true,
    },
    FAMER01: {
      code: 'FAMER01',
      userId: 'dev_farmer_famer01',
      role: 'Farmer',
      displayName: 'Adewale Ogunleye (FAMER01)',
      email: 'farmer.famer01@farmfund.ng',
      passwordHash: initialHash,
      mustChangePasswordOnFirstLogin: true,
    },
    SUPV01: {
      code: 'SUPV01',
      userId: 'dev_supervisor_supv01',
      role: 'Supervisor',
      displayName: 'Ibrahim Bello · Field Supervisor (SUPV01)',
      email: 'supervisor.supv01@farmfund.ng',
      passwordHash: initialHash,
      mustChangePasswordOnFirstLogin: true,
    },
    SPON01: {
      code: 'SPON01',
      userId: 'dev_sponsor_spon01',
      role: 'Sponsor',
      sponsorType: 'individual',
      displayName: 'Chukwuma Okafor · Individual Sponsor (SPON01)',
      email: 'sponsor.spon01@farmfund.ng',
      passwordHash: initialHash,
      mustChangePasswordOnFirstLogin: true,
    },
    COMP01: {
      code: 'COMP01',
      userId: 'dev_company_comp01',
      role: 'Sponsor',
      sponsorType: 'organisation',
      displayName: 'AgroVanguard Capital NG Ltd (COMP01)',
      email: 'treasury.comp01@agrovanguard.ng',
      passwordHash: initialHash,
      mustChangePasswordOnFirstLogin: true,
    },
  };
}

function readLegacyStellarArchive(): {
  archive: HistoricalStellarRecordsArchive;
  devAccounts?: Record<string, DevAccountEntry>;
} {
  try {
    if (fs.existsSync(LEGACY_STELLAR_VAULT_FILE)) {
      const raw = JSON.parse(fs.readFileSync(LEGACY_STELLAR_VAULT_FILE, 'utf8')) as {
        wallets?: Record<string, UserWallet>;
        transactions?: WalletTransaction[];
        supportEscrows?: SupportFundingAgreementRecord[];
        workerEscrows?: WorkerPaymentAgreementRecord[];
        activations?: WalletActivationRecord[];
        auditLogs?: WalletAuditLog[];
        devAccounts?: Record<string, DevAccountEntry>;
      };
      return {
        archive: {
          migratedAt: new Date().toISOString(),
          sourceFileFound: true,
          wallets: raw.wallets || {},
          transactions: raw.transactions || [],
          supportEscrows: raw.supportEscrows || [],
          workerEscrows: raw.workerEscrows || [],
          activations: raw.activations || [],
          auditLogs: raw.auditLogs || [],
        },
        devAccounts: raw.devAccounts,
      };
    }
  } catch {
    // Ignore parse error on legacy file
  }
  return {
    archive: {
      migratedAt: new Date().toISOString(),
      sourceFileFound: false,
      wallets: {},
      transactions: [],
      supportEscrows: [],
      workerEscrows: [],
      activations: [],
      auditLogs: [],
    },
  };
}

function loadBitcoinVaultState(): BitcoinServerVaultState {
  const cfg = getBitcoinConfig();
  const initialDevs = createInitialDevAccounts();

  try {
    if (fs.existsSync(BITCOIN_VAULT_FILE)) {
      const parsed = JSON.parse(
        fs.readFileSync(BITCOIN_VAULT_FILE, 'utf8')
      ) as Partial<BitcoinServerVaultState>;
      const mergedDevs = { ...initialDevs, ...(parsed.devAccounts || {}) };
      delete mergedDevs.FAMAD01;
      mergedDevs['FARM ADD'] = {
        ...initialDevs['FARM ADD'],
        code: 'Farm Add',
        displayName: initialDevs['FARM ADD'].displayName,
        email: initialDevs['FARM ADD'].email,
        passwordHash: initialDevs['FARM ADD'].passwordHash,
        mustChangePasswordOnFirstLogin: false,
      };
      const savedNetwork = parsed.activeBitcoinNetwork
        ? normalizeBitcoinNetworkSelection(parsed.activeBitcoinNetwork)
        : null;
      if (savedNetwork) {
        runtimeBitcoinNetworkOverride = savedNetwork;
      }
      if (!parsed.historicalStellarRecords || !parsed.historicalStellarRecords.sourceFileFound) {
        const legacy = readLegacyStellarArchive();
        if (legacy.archive.sourceFileFound) {
          parsed.historicalStellarRecords = legacy.archive;
        }
      }
      return {
        activeBitcoinNetwork: savedNetwork || undefined,
        custodyEntries: parsed.custodyEntries || {},
        wallets: parsed.wallets || {},
        transactions: parsed.transactions || [],
        supportEscrows: parsed.supportEscrows || [],
        workerEscrows: parsed.workerEscrows || [],
        auditLogs: parsed.auditLogs || [],
        idempotencyKeys: parsed.idempotencyKeys || {},
        devAccounts: mergedDevs,
        escrowVaultAddress: parsed.escrowVaultAddress,
        escrowVaultEncryptedSecret: parsed.escrowVaultEncryptedSecret,
        historicalStellarRecords: parsed.historicalStellarRecords || {
          migratedAt: new Date().toISOString(),
          sourceFileFound: false,
          wallets: {},
          transactions: [],
          supportEscrows: [],
          workerEscrows: [],
          activations: [],
          auditLogs: [],
        },
      };
    }
  } catch {
    // Fallback to clean init
  }

  const legacy = readLegacyStellarArchive();
  const escrowKeys = generateBech32Keypair(cfg.network);

  const fresh: BitcoinServerVaultState = {
    custodyEntries: {},
    wallets: {},
    transactions: [],
    supportEscrows: [],
    workerEscrows: [],
    auditLogs: [],
    idempotencyKeys: {},
    devAccounts: { ...initialDevs, ...(legacy.devAccounts || {}) },
    escrowVaultAddress: escrowKeys.address,
    escrowVaultEncryptedSecret: escrowKeys.encryptedWifPlaceholder,
    historicalStellarRecords: legacy.archive,
  };
  saveBitcoinVaultState(fresh);
  return fresh;
}

export const bitcoinVaultState: BitcoinServerVaultState = loadBitcoinVaultState();

export function saveBitcoinVaultState(stateToSave: BitcoinServerVaultState = bitcoinVaultState): void {
  try {
    fs.writeFileSync(BITCOIN_VAULT_FILE, JSON.stringify(stateToSave, null, 2), { mode: 0o600 });
  } catch {
    // Non-fatal in read-only filesystems
  }
}

export async function setRuntimeBitcoinNetwork(
  targetNetwork: BitcoinNetworkType,
  actorId: string
): Promise<BitcoinNetworkStatus> {
  const prevNetwork = getBitcoinConfig().network;
  runtimeBitcoinNetworkOverride = targetNetwork;
  bitcoinVaultState.activeBitcoinNetwork = targetNetwork;

  const nowIso = new Date().toISOString();
  for (const wallet of Object.values(bitcoinVaultState.wallets)) {
    const canSyncSameAddressPrefix =
      wallet.walletType === 'unconfigured' ||
      wallet.role === 'Admin' ||
      (prevNetwork !== 'mainnet' && targetNetwork !== 'mainnet');
    if (canSyncSameAddressPrefix) {
      wallet.network = targetNetwork;
      wallet.updatedAt = nowIso;
    }
  }

  appendBitcoinAuditLog({
    actorId,
    action: `BITCOIN_NETWORK_SWITCHED (${prevNetwork} -> ${targetNetwork})`,
    targetUserId: 'platform',
    walletId: 'PLATFORM_NETWORK',
    result: `Active Bitcoin network switched from ${prevNetwork} to ${targetNetwork}`,
  });

  saveBitcoinVaultState();
  return fetchBitcoinNetworkStatus();
}

export function appendBitcoinAuditLog(params: {
  actorId: string;
  action: string;
  targetUserId: string;
  walletId: string;
  transactionReference?: string;
  result: string;
}): WalletAuditLog {
  const entry: WalletAuditLog = {
    logId: `baud_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    actorId: params.actorId,
    action: params.action,
    targetUserId: params.targetUserId,
    walletId: params.walletId,
    transactionReference: params.transactionReference || 'N/A',
    timestamp: new Date().toISOString(),
    result: params.result,
  };
  bitcoinVaultState.auditLogs.unshift(entry);
  saveBitcoinVaultState();
  return entry;
}

// ============================================================================
// LIVE NGN / BTC EXCHANGE RATE QUOTE ENGINE (COINGECKO + 5-MIN QUOTE LOCK)
// ============================================================================

let cachedQuote: ExchangeRateQuote | null = null;
const issuedQuotes = new Map<string, ExchangeRateQuote>();

export async function getLiveNgnBtcQuote(forceRefresh = false): Promise<ExchangeRateQuote> {
  const nowMs = Date.now();
  if (!forceRefresh && cachedQuote && isQuoteValid(cachedQuote, nowMs)) {
    return cachedQuote;
  }

  let ngnPerBtc = DEFAULT_NGN_PER_BTC_FALLBACK;
  let source = 'CoinGecko Live BTC/NGN';
  let isFallback = false;

  try {
    const res = await fetch(
      'https://api.coingecko.com/api/v3/simple/price?ids=bitcoin&vs_currencies=ngn',
      { signal: AbortSignal.timeout(3500) }
    );
    if (res.ok) {
      const json = (await res.json()) as { bitcoin?: { ngn?: number } };
      if (json.bitcoin?.ngn && Number.isFinite(json.bitcoin.ngn) && json.bitcoin.ngn > 1_000_000) {
        ngnPerBtc = Math.round(json.bitcoin.ngn);
      } else {
        source = 'Cached NGN/BTC Reference Fallback';
        isFallback = true;
      }
    } else {
      source = `Cached NGN/BTC Reference (HTTP ${res.status})`;
      isFallback = true;
    }
  } catch {
    source = 'Cached NGN/BTC Reference (Provider Unreachable)';
    isFallback = true;
  }

  const quote: ExchangeRateQuote = {
    quoteId: `q_${nowMs}_${Math.random().toString(36).slice(2, 6)}`,
    baseCurrency: 'BTC',
    quoteCurrency: 'NGN',
    ngnPerBtc,
    source,
    quotedAt: new Date(nowMs).toISOString(),
    expiresAt: new Date(nowMs + QUOTE_TTL_MS).toISOString(),
    isFallback,
  };
  cachedQuote = quote;
  issuedQuotes.set(quote.quoteId, quote);
  return quote;
}

export function getRegisteredQuoteOrNull(quoteId?: string): ExchangeRateQuote | null {
  if (!quoteId) return null;
  const q = issuedQuotes.get(quoteId) || null;
  if (!q || !isQuoteValid(q)) return null;
  return q;
}

// ============================================================================
// ESPLORA / MEMPOOL BITCOIN NETWORK & TRANSACTION VERIFICATION
// ============================================================================

export async function fetchBitcoinNetworkStatus(): Promise<BitcoinNetworkStatus> {
  const cfg = getBitcoinConfig();
  let reachable = false;
  let blockHeight: number | undefined;
  try {
    const res = await fetch(`${cfg.esploraUrl}/blocks/tip/height`, {
      signal: AbortSignal.timeout(3000),
    });
    if (res.ok) {
      const txt = await res.text();
      const parsed = Number(txt.trim());
      if (Number.isFinite(parsed)) {
        blockHeight = parsed;
      }
      reachable = true;
    }
  } catch {
    reachable = false;
  }

  return {
    network: cfg.network,
    provider: cfg.provider,
    lightningEnabled: cfg.lightningEnabled,
    lightningProvider: cfg.lightningProvider,
    ngnOnrampEnabled: cfg.ngnOnrampEnabled,
    ngnOnrampProvider: cfg.ngnOnrampProvider || 'Disabled (External Partner Needed)',
    esploraUrl: cfg.esploraUrl,
    blockHeight,
    reachable,
    mainnetAutoEnabled: false,
    checkedAt: new Date().toISOString(),
  };
}

export async function fetchAddressEsploraBalances(address: string): Promise<{
  reachable: boolean;
  confirmedSats: number;
  pendingSats: number;
}> {
  if (!address) {
    return { reachable: true, confirmedSats: 0, pendingSats: 0 };
  }
  const cfg = getBitcoinConfig();
  try {
    const res = await fetch(`${cfg.esploraUrl}/address/${encodeURIComponent(address)}`, {
      signal: AbortSignal.timeout(3500),
    });
    if (!res.ok) {
      return { reachable: false, confirmedSats: 0, pendingSats: 0 };
    }
    const json = (await res.json()) as {
      chain_stats?: { funded_txo_sum?: number; spent_txo_sum?: number };
      mempool_stats?: { funded_txo_sum?: number; spent_txo_sum?: number };
    };
    const confirmed = Math.max(
      0,
      (json.chain_stats?.funded_txo_sum || 0) - (json.chain_stats?.spent_txo_sum || 0)
    );
    const pending = Math.max(
      0,
      (json.mempool_stats?.funded_txo_sum || 0) - (json.mempool_stats?.spent_txo_sum || 0)
    );
    return { reachable: true, confirmedSats: confirmed, pendingSats: pending };
  } catch {
    return { reachable: false, confirmedSats: 0, pendingSats: 0 };
  }
}

export async function verifyTxHashOnEsplora(
  txHash: string,
  expectedRecipientAddress?: string
): Promise<{
  verified: boolean;
  confirmed: boolean;
  confirmations: number;
  receivedSatsForRecipient?: number;
  explorerUrl: string;
}> {
  const cfg = getBitcoinConfig();
  const baseExplorer =
    cfg.network === 'mainnet'
      ? `https://mempool.space/tx/${txHash}`
      : cfg.network === 'signet'
        ? `https://mempool.space/signet/tx/${txHash}`
        : `https://mempool.space/testnet/tx/${txHash}`;

  const cleanHash = (txHash || '').trim();
  if (!/^[a-fA-F0-9]{64}$/.test(cleanHash)) {
    return { verified: false, confirmed: false, confirmations: 0, explorerUrl: baseExplorer };
  }

  try {
    const res = await fetch(`${cfg.esploraUrl}/tx/${cleanHash}`, {
      signal: AbortSignal.timeout(3500),
    });
    if (!res.ok) {
      return { verified: false, confirmed: false, confirmations: 0, explorerUrl: baseExplorer };
    }
    const tx = (await res.json()) as {
      txid?: string;
      status?: { confirmed?: boolean; block_height?: number };
      vout?: { scriptpubkey_address?: string; value?: number }[];
    };
    let receivedSatsForRecipient = 0;
    if (expectedRecipientAddress && Array.isArray(tx.vout)) {
      for (const out of tx.vout) {
        if (out.scriptpubkey_address === expectedRecipientAddress) {
          receivedSatsForRecipient += Number(out.value || 0);
        }
      }
    }
    const confirmed = Boolean(tx.status?.confirmed);
    return {
      verified: Boolean(tx.txid),
      confirmed,
      confirmations: confirmed ? 1 : 0,
      receivedSatsForRecipient: expectedRecipientAddress ? receivedSatsForRecipient : undefined,
      explorerUrl: baseExplorer,
    };
  } catch {
    return { verified: false, confirmed: false, confirmations: 0, explorerUrl: baseExplorer };
  }
}

// ============================================================================
// HYBRID WALLET PROVISIONING, EXTERNAL CONNECT & OPT-IN MANAGED CUSTODY
// ============================================================================

function buildDefaultCompanyRepresentatives(displayName: string): OrganisationRepresentative[] {
  return [
    {
      repId: 'rep_primary_1',
      fullName: displayName || 'Treasury Director',
      email: 'treasury@agrovanguard.ng',
      roleTitle: 'Primary Authorised Signatory',
      canApproveTransfers: true,
    },
    {
      repId: 'rep_compliance_2',
      fullName: 'Amina Bello',
      email: 'compliance@agrovanguard.ng',
      roleTitle: 'Agri-Finance Compliance Officer',
      canApproveTransfers: true,
    },
  ];
}

export function ensureBitcoinWalletRecord(params: {
  userId: string;
  role: UserRole;
  sponsorType?: SponsorType;
  displayName?: string;
  organisationName?: string;
}): BitcoinWalletRecord {
  const existing = bitcoinVaultState.wallets[params.userId];
  if (existing) return existing;

  const cfg = getBitcoinConfig();
  const nowIso = new Date().toISOString();
  const isAdmin = params.role === 'Admin';
  const isOrgSponsor = params.role === 'Sponsor' && params.sponsorType === 'organisation';
  const walletId = `ff_btc_${params.userId.replace(/[^a-zA-Z0-9]/g, '_').slice(0, 24)}`;

  const wallet: BitcoinWalletRecord = {
    walletId,
    userId: params.userId,
    role: params.role,
    sponsorType: params.sponsorType,
    displayName: params.displayName || params.userId,
    organisationName: isOrgSponsor
      ? params.organisationName || params.displayName || 'Partner Organisation'
      : undefined,
    authorisedRepresentatives: isOrgSponsor
      ? buildDefaultCompanyRepresentatives(params.displayName || 'Treasury Director')
      : undefined,
    walletType: 'unconfigured',
    custodyModel: isAdmin ? 'read-only-monitor' : 'external-self-custody',
    provider: 'Hybrid (External Self-Custody Default / Opt-In Managed)',
    lightningEnabled: cfg.lightningEnabled,
    walletAddress: '',
    network: cfg.network,
    connectionStatus: isAdmin ? 'Restricted (Admin Read-Only)' : 'Not Connected',
    consentAccepted: false,
    custodyExplanation: isAdmin
      ? 'Administrators monitor wallets read-only and never send or custody commercial funds.'
      : 'Connect your own WebLN / Bitcoin wallet (recommended — you keep your keys) OR explicitly opt into a FarmFund managed custody wallet.',
    confirmedSats: 0,
    pendingSats: 0,
    escrowedSats: 0,
    availableSats: 0,
    esploraReachable: true,
    createdAt: nowIso,
    updatedAt: nowIso,
    lastVerifiedAt: nowIso,
  };

  bitcoinVaultState.wallets[params.userId] = wallet;
  saveBitcoinVaultState();
  return wallet;
}

export async function syncBitcoinWalletBalances(
  wallet: BitcoinWalletRecord,
  acceptanceFeesPendingSats = 0
): Promise<BitcoinWalletRecord> {
  const nowIso = new Date().toISOString();
  const lockedSupportSats = bitcoinVaultState.supportEscrows
    .filter((e) => e.sponsorId === wallet.userId && e.status === 'Funded in Escrow')
    .reduce((sum, e) => sum + (e.contributionAmountSats || 0), 0);
  const lockedWorkerSats = bitcoinVaultState.workerEscrows
    .filter((e) => e.farmerId === wallet.userId && e.paymentStatus === 'Escrow Funded')
    .reduce((sum, e) => sum + (e.paymentAmountSats || 0), 0);

  const escrowedSats = lockedSupportSats + lockedWorkerSats + acceptanceFeesPendingSats;

  if (!wallet.walletAddress) {
    wallet.escrowedSats = escrowedSats;
    wallet.updatedAt = nowIso;
    saveBitcoinVaultState();
    return wallet;
  }

  const esplora = await fetchAddressEsploraBalances(wallet.walletAddress);
  const updated: BitcoinWalletRecord = {
    ...wallet,
    confirmedSats: esplora.confirmedSats,
    pendingSats: esplora.pendingSats,
    escrowedSats,
    availableSats: Math.max(0, esplora.confirmedSats - (wallet.walletType === 'managed' ? escrowedSats : 0)),
    esploraReachable: esplora.reachable,
    updatedAt: nowIso,
    lastVerifiedAt: nowIso,
  };
  bitcoinVaultState.wallets[wallet.userId] = updated;
  saveBitcoinVaultState();
  return updated;
}

export async function executeAcceptanceFeeBitcoinSettlement(params: {
  action: 'LOCK' | 'REFUND' | 'FORFEIT';
  fee: AcceptanceFeeRecord;
}): Promise<{ transactionHash: string; onChain: boolean }> {
  const cfg = getBitcoinConfig();
  const quote = await getLiveNgnBtcQuote();
  const nowIso = new Date().toISOString();
  const targetUserId = params.action === 'LOCK' ? params.fee.obligorId : params.fee.beneficiaryId;
  const recipientUserId = params.action === 'REFUND' ? params.fee.obligorId : params.fee.beneficiaryId;

  const targetWallet = bitcoinVaultState.wallets[targetUserId];
  const recipientWallet = bitcoinVaultState.wallets[recipientUserId];
  const amountSats =
    params.fee.feeAmountSats || ngnToSatsWithQuote(params.fee.feeAmountNaira, quote).sats;

  const refHash = `btc_bond_${params.action.toLowerCase()}_${Date.now().toString(36)}_${crypto
    .randomBytes(6)
    .toString('hex')}`;

  const txTypeMap: Record<'LOCK' | 'REFUND' | 'FORFEIT', BitcoinTransactionRecord['transactionType']> = {
    LOCK: 'Acceptance Fee Deposit',
    REFUND: 'Acceptance Fee Refund',
    FORFEIT: 'Acceptance Fee Forfeit',
  };

  if (targetWallet) {
    bitcoinVaultState.transactions.unshift({
      transactionId: `btx_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      userId: params.action === 'LOCK' ? params.fee.obligorId : recipientUserId,
      recipientId: recipientUserId,
      recipientName: params.action === 'REFUND' ? params.fee.obligorName : params.fee.beneficiaryName,
      walletId: targetWallet.walletId,
      transactionType: txTypeMap[params.action],
      paymentMethod: 'onchain',
      network: cfg.network,
      isSimulatedOrTestnet: cfg.network !== 'mainnet',
      amountSats,
      amountBtcDisplay: satsToBtcString(amountSats),
      amountNgnReference: params.fee.feeAmountNaira,
      exchangeRate: quote.ngnPerBtc,
      quoteId: quote.quoteId,
      quoteTimestamp: quote.quotedAt,
      quoteExpiresAt: quote.expiresAt,
      providerReference: refHash,
      senderAddress:
        params.action === 'LOCK'
          ? targetWallet.walletAddress || 'EXTERNAL_SIGNER'
          : bitcoinVaultState.escrowVaultAddress || 'ESCROW_VAULT',
      recipientAddress:
        params.action === 'LOCK'
          ? bitcoinVaultState.escrowVaultAddress || 'ESCROW_VAULT'
          : recipientWallet?.walletAddress || 'RECIPIENT_BTC',
      blockchainTransactionHash: refHash,
      confirmations: 0,
      paymentStatus: 'Pending Payment',
      ngnSettlementStatus: 'Not Requested (BTC Only)',
      memoReference: `Bond ${params.action} (${params.fee.escrowReference})`,
      relatedAgreementId: params.fee.agreementId,
      createdAt: nowIso,
    });
    saveBitcoinVaultState();
  }

  return {
    transactionHash: refHash,
    onChain: false,
  };
}

// ============================================================================
// EXPRESS ROUTE REGISTRATION
// ============================================================================

export interface BitcoinRouteHooks {
  getUserById: (userId: string) => {
    id: string;
    role: UserRole;
    sponsorType?: SponsorType;
    fullName: string;
    email: string;
  } | null;
  ensureDevUser: (params: {
    userId: string;
    role: UserRole;
    sponsorType?: SponsorType;
    displayName: string;
    email: string;
    accountCode: string;
    mustChangePasswordOnFirstLogin: boolean;
  }) => unknown;
  getLockedAcceptanceSatsForUser: (userId: string) => number;
  onWebhookConfirmOrderOrMerchant?: (params: {
    providerReference: string;
    txHash: string;
    confirmedAt: string;
    amountSats?: number;
  }) => void;
}

export function registerBitcoinRoutes(app: Express, hooks: BitcoinRouteHooks): void {
  // --------------------------------------------------------------------------
  // 1. DEV ACCOUNT CODE AUTHENTICATION (CANONICAL + LEGACY ALIAS)
  // --------------------------------------------------------------------------
  const handleDevLogin = (req: Request, res: Response) => {
    const { accountCode, password } = req.body as {
      accountCode?: string;
      password?: string;
    };

    const normalizedCode = normalizeAccountCode(accountCode || '');
    const devAccount = bitcoinVaultState.devAccounts[normalizedCode];
    if (!devAccount) {
      res.status(404).json({
        error:
          'Unknown development account code. Supported codes: Farm Add, WORK01, FAMER01, SUPV01, SPON01, COMP01.',
      });
      return;
    }

    const providedPassword = (password || '').trim();
    const defaultFallback =
      process.env.DEV_TEMP_ACCOUNT_PASSWORD ||
      process.env.FARMFUND_DEV_INITIAL_PASSWORD ||
      'FarmFundTemp#2026';

    const matchesStored = hashPassword(providedPassword) === devAccount.passwordHash;
    const matchesInitialEnv =
      devAccount.mustChangePasswordOnFirstLogin && providedPassword === defaultFallback;

    if (!matchesStored && !matchesInitialEnv) {
      appendBitcoinAuditLog({
        actorId: devAccount.userId,
        action: `DEV_LOGIN_FAILED (${normalizedCode})`,
        targetUserId: devAccount.userId,
        walletId: 'N/A',
        result: 'Invalid credentials',
      });
      res.status(401).json({
        error: 'Invalid password for development account code.',
      });
      return;
    }

    const platformUser = hooks.ensureDevUser({
      userId: devAccount.userId,
      role: devAccount.role,
      sponsorType: devAccount.sponsorType,
      displayName: devAccount.displayName,
      email: devAccount.email,
      accountCode: devAccount.code,
      mustChangePasswordOnFirstLogin: devAccount.mustChangePasswordOnFirstLogin,
    });

    const wallet = ensureBitcoinWalletRecord({
      userId: devAccount.userId,
      role: devAccount.role,
      sponsorType: devAccount.sponsorType,
      displayName: devAccount.displayName,
    });

    const sessionToken = signAuthToken(devAccount.userId, devAccount.role);

    appendBitcoinAuditLog({
      actorId: devAccount.userId,
      action: `DEV_LOGIN_SUCCESS (${normalizedCode})`,
      targetUserId: devAccount.userId,
      walletId: wallet.walletId,
      result: devAccount.mustChangePasswordOnFirstLogin
        ? 'Authenticated — Password change required on first login'
        : 'Authenticated',
    });

    res.json({
      authenticated: true,
      sessionToken,
      accountCode: devAccount.code,
      userId: devAccount.userId,
      role: devAccount.role,
      sponsorType: devAccount.sponsorType,
      displayName: devAccount.displayName,
      email: devAccount.email,
      mustChangePasswordOnFirstLogin: devAccount.mustChangePasswordOnFirstLogin,
      user: platformUser,
    });
  };

  const handleChangeDevPassword = (req: Request, res: Response) => {
    const { accountCode, newPassword } = req.body as {
      accountCode?: string;
      newPassword?: string;
    };
    const normalizedCode = normalizeAccountCode(accountCode || '');
    const devAccount = bitcoinVaultState.devAccounts[normalizedCode];
    if (!devAccount) {
      res.status(404).json({ error: 'Development account not found.' });
      return;
    }
    if (!newPassword || newPassword.trim().length < 8) {
      res.status(400).json({
        error: 'New password must be at least 8 characters long.',
      });
      return;
    }

    devAccount.passwordHash = hashPassword(newPassword.trim());
    devAccount.mustChangePasswordOnFirstLogin = false;
    saveBitcoinVaultState();

    appendBitcoinAuditLog({
      actorId: devAccount.userId,
      action: `DEV_PASSWORD_CHANGED (${normalizedCode})`,
      targetUserId: devAccount.userId,
      walletId: bitcoinVaultState.wallets[devAccount.userId]?.walletId || 'N/A',
      result: 'First-login password updated',
    });

    res.json({
      updated: true,
      accountCode: devAccount.code,
      mustChangePasswordOnFirstLogin: false,
    });
  };

  app.post('/api/auth/dev-account', rateLimitMiddleware('auth-dev', 30, 60_000), handleDevLogin);
  app.post('/api/stellar/auth/dev-account', rateLimitMiddleware('auth-dev', 30, 60_000), handleDevLogin);
  app.post('/api/auth/change-password', handleChangeDevPassword);
  app.post('/api/stellar/auth/change-password', handleChangeDevPassword);

  // --------------------------------------------------------------------------
  // 2. LIVE NGN/BTC EXCHANGE RATE & BITCOIN NETWORK STATUS (PUBLIC SAFE METADATA)
  // --------------------------------------------------------------------------
  app.get('/api/bitcoin/rate/ngn', async (req: Request, res: Response) => {
    const force = req.query.refresh === 'true';
    const quote = await getLiveNgnBtcQuote(force);
    res.json({ quote });
  });

  app.get('/api/bitcoin/network/status', async (_req: Request, res: Response) => {
    const status = await fetchBitcoinNetworkStatus();
    res.json(status);
  });

  // --------------------------------------------------------------------------
  // 3. HYBRID BITCOIN WALLET PROVISION, EXTERNAL CONNECT & OPT-IN MANAGED
  // --------------------------------------------------------------------------
  app.post('/api/bitcoin/wallet/provision', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
    const { userId, role, sponsorType, displayName, organisationName } = req.body as {
      userId?: string;
      role?: UserRole;
      sponsorType?: SponsorType;
      displayName?: string;
      organisationName?: string;
    };

    const targetUserId = userId || req.auth!.userId;
    if (req.auth!.userId !== targetUserId && req.auth!.role !== 'Admin') {
      res.status(403).json({ error: 'Cannot provision a wallet for another user.' });
      return;
    }

    const authoritativeUser = hooks.getUserById(targetUserId);
    const wallet = ensureBitcoinWalletRecord({
      userId: targetUserId,
      role: authoritativeUser?.role || role || req.auth!.role,
      sponsorType: authoritativeUser?.sponsorType || sponsorType,
      displayName: authoritativeUser?.fullName || displayName || targetUserId,
      organisationName,
    });
    const synced = await syncBitcoinWalletBalances(
      wallet,
      hooks.getLockedAcceptanceSatsForUser(targetUserId)
    );
    res.json({ wallet: synced });
  });

  // Option 1 (Preferred): User connects their own external wallet (WebLN / Unisat / Xverse / BTC Address)
  app.post('/api/bitcoin/wallet/connect', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
    const { userId, walletAddress, lightningAddressOrPubkey, connector } = req.body as {
      userId?: string;
      walletAddress?: string;
      lightningAddressOrPubkey?: string;
      connector?: BitcoinWalletRecord['externalWalletConnector'];
    };

    const targetUserId = userId || req.auth!.userId;
    if (req.auth!.userId !== targetUserId) {
      res.status(403).json({ error: 'You can only connect a Bitcoin wallet to your own account.' });
      return;
    }
    const authUser = hooks.getUserById(targetUserId);
    if (authUser?.role === 'Admin' || req.auth!.role === 'Admin') {
      res.status(403).json({
        error: 'Administrators have read-only monitoring permissions and cannot connect commercial payment wallets.',
      });
      return;
    }

    const cleanAddr = (walletAddress || '').trim();
    const cleanLn = (lightningAddressOrPubkey || '').trim();
    if (!cleanAddr && !cleanLn) {
      res.status(400).json({
        error: 'Provide a public Bitcoin receiving address or a Lightning pubkey/address.',
      });
      return;
    }
    if (containsForbiddenSecretMaterial(cleanAddr) || containsForbiddenSecretMaterial(cleanLn)) {
      res.status(400).json({
        error:
          'Security violation blocked: Never paste WIF keys, extended private keys (xprv), or 12/24-word recovery seed phrases.',
      });
      return;
    }

    const cfg = getBitcoinConfig();
    if (cleanAddr && !isValidBitcoinAddress(cleanAddr, cfg.network)) {
      res.status(400).json({
        error: `Invalid Bitcoin ${cfg.network} address. Expected ${cfg.network === 'mainnet' ? 'bc1q... / 1... / 3...' : 'tb1q... / m... / n... / 2...'}.`,
      });
      return;
    }

    const wallet = ensureBitcoinWalletRecord({
      userId: targetUserId,
      role: authUser?.role || req.auth!.role,
      sponsorType: authUser?.sponsorType,
      displayName: authUser?.fullName || targetUserId,
    });

    const nowIso = new Date().toISOString();
    wallet.walletType = 'external';
    wallet.custodyModel = 'external-self-custody';
    wallet.provider = `External Self-Custody (${connector || 'webln'})`;
    wallet.externalWalletConnector = connector || 'manual-address';
    wallet.walletAddress = cleanAddr || wallet.walletAddress;
    wallet.lightningAddressOrPubkey = cleanLn || wallet.lightningAddressOrPubkey;
    wallet.connectionStatus = 'External Wallet Connected';
    wallet.consentAccepted = true;
    wallet.consentAcceptedAt = wallet.consentAcceptedAt || nowIso;
    wallet.custodyExplanation =
      'Self-custodial external wallet: you control your private keys in your own app/extension; FarmFund only stores your public receiving address.';

    const synced = await syncBitcoinWalletBalances(
      wallet,
      hooks.getLockedAcceptanceSatsForUser(targetUserId)
    );

    appendBitcoinAuditLog({
      actorId: targetUserId,
      action: 'WALLET_CONNECTED_EXTERNAL',
      targetUserId,
      walletId: synced.walletId,
      transactionReference: synced.walletAddress || synced.lightningAddressOrPubkey || 'N/A',
      result: `Connected external self-custody wallet via ${connector || 'manual-address'}`,
    });

    res.json({ wallet: synced });
  });

  // Option 2 (Opt-In): User explicitly opts into a FarmFund Managed Custody Wallet
  app.post('/api/bitcoin/wallet/opt-in-managed', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
    const { userId, consentAccepted } = req.body as {
      userId?: string;
      consentAccepted?: boolean;
    };

    const targetUserId = userId || req.auth!.userId;
    if (req.auth!.userId !== targetUserId) {
      res.status(403).json({ error: 'Only the account owner can opt into managed custody.' });
      return;
    }
    if (req.auth!.role === 'Admin') {
      res.status(403).json({
        error: 'Administrators have restricted read-only permissions and cannot activate commercial custody wallets.',
      });
      return;
    }
    if (consentAccepted !== true) {
      res.status(400).json({
        error: 'Explicit user consent is required to opt into FarmFund managed Bitcoin custody.',
      });
      return;
    }

    const cfg = getBitcoinConfig();
    const authUser = hooks.getUserById(targetUserId);
    const wallet = ensureBitcoinWalletRecord({
      userId: targetUserId,
      role: authUser?.role || req.auth!.role,
      sponsorType: authUser?.sponsorType,
      displayName: authUser?.fullName || targetUserId,
    });

    let custodyEntry = bitcoinVaultState.custodyEntries[targetUserId];
    if (!custodyEntry) {
      const generated = generateBech32Keypair(cfg.network);
      custodyEntry = {
        walletId: wallet.walletId,
        userId: targetUserId,
        address: generated.address,
        ...generated.encryptedWifPlaceholder,
        createdAt: new Date().toISOString(),
      };
      bitcoinVaultState.custodyEntries[targetUserId] = custodyEntry;
    }

    const nowIso = new Date().toISOString();
    wallet.walletType = 'managed';
    wallet.custodyModel = 'opt-in-managed-provider';
    wallet.provider =
      cfg.providerApiKey || cfg.lightningApiKey
        ? `Managed Provider (${cfg.provider})`
        : `Managed Server Vault (${cfg.network} P2WPKH · AES-256-GCM)`;
    wallet.walletAddress = custodyEntry.address;
    wallet.connectionStatus = 'Managed Wallet Active';
    wallet.consentAccepted = true;
    wallet.consentAcceptedAt = nowIso;
    wallet.custodyExplanation =
      'Opt-In Managed Custody: private keys are encrypted in FarmFund AES-256-GCM server custody. You can withdraw your available sats to any external self-custody Bitcoin address at any time.';

    const synced = await syncBitcoinWalletBalances(
      wallet,
      hooks.getLockedAcceptanceSatsForUser(targetUserId)
    );

    appendBitcoinAuditLog({
      actorId: targetUserId,
      action: 'WALLET_OPTED_IN_MANAGED',
      targetUserId,
      walletId: synced.walletId,
      transactionReference: synced.walletAddress,
      result: `User explicitly consented and activated Managed Bitcoin ${cfg.network} wallet ${synced.walletAddress}`,
    });

    res.json({ wallet: synced });
  });

  app.get('/api/bitcoin/wallets/directory', requireAuth, (req: AuthenticatedRequest, res: Response) => {
    const dir = Object.values(bitcoinVaultState.wallets)
      .filter((w) => w.role !== 'Admin')
      .map((w) => ({
        userId: w.userId,
        displayName: hooks.getUserById(w.userId)?.fullName || w.displayName || w.userId,
        role: w.role,
        sponsorType: w.sponsorType,
        walletAddress: w.walletAddress,
        lightningAddressOrPubkey: w.lightningAddressOrPubkey,
        walletType: w.walletType,
        connectionStatus: w.connectionStatus,
      }));
    res.json({ wallets: dir });
  });

  app.get('/api/bitcoin/wallet/:userId', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
    const { userId } = req.params;
    if (req.auth!.userId !== userId && req.auth!.role !== 'Admin') {
      res.status(403).json({ error: 'Access denied: you may only inspect your own wallet.' });
      return;
    }

    const authUser = hooks.getUserById(userId);
    const wallet =
      bitcoinVaultState.wallets[userId] ||
      (authUser
        ? ensureBitcoinWalletRecord({
            userId: authUser.id,
            role: authUser.role,
            sponsorType: authUser.sponsorType,
            displayName: authUser.fullName,
          })
        : null);

    if (!wallet) {
      res.status(404).json({ error: 'User wallet not found.' });
      return;
    }

    const synced = await syncBitcoinWalletBalances(
      wallet,
      hooks.getLockedAcceptanceSatsForUser(userId)
    );
    const userTxs = bitcoinVaultState.transactions.filter(
      (t) =>
        t.userId === userId ||
        t.recipientId === userId ||
        (synced.walletAddress &&
          (t.senderAddress === synced.walletAddress ||
            t.recipientAddress === synced.walletAddress))
    );
    const userSupportEscrows = bitcoinVaultState.supportEscrows.filter(
      (e) => e.farmerId === userId || e.sponsorId === userId || req.auth!.role === 'Admin'
    );
    const userWorkerEscrows = bitcoinVaultState.workerEscrows.filter(
      (e) => e.farmerId === userId || e.workerId === userId || req.auth!.role === 'Admin'
    );
    const quote = await getLiveNgnBtcQuote();
    const networkStatus = await fetchBitcoinNetworkStatus();

    res.json({
      wallet: synced,
      quote,
      networkStatus,
      transactions: userTxs,
      supportEscrows: userSupportEscrows,
      workerEscrows: userWorkerEscrows,
      historicalStellarAvailable:
        bitcoinVaultState.historicalStellarRecords.transactions.length > 0 ||
        Object.keys(bitcoinVaultState.historicalStellarRecords.wallets).length > 0,
    });
  });

  // --------------------------------------------------------------------------
  // 4. PAYMENT REQUEST CREATION (BIP21 + OPTIONAL LIGHTNING INVOICE)
  // --------------------------------------------------------------------------
  app.post(
    '/api/bitcoin/payment/create',
    requireAuth,
    rateLimitMiddleware('btc-pay-create', 40, 60_000),
    async (req: AuthenticatedRequest, res: Response) => {
      const {
        recipientUserId,
        amountSats,
        amountNgn,
        quoteId,
        paymentMethod,
        memoReference,
        relatedAgreementId,
        relatedOrderId,
        relatedMerchantId,
        transactionType,
      } = req.body as {
        recipientUserId?: string;
        amountSats?: number;
        amountNgn?: number;
        quoteId?: string;
        paymentMethod?: BitcoinPaymentMethod;
        memoReference?: string;
        relatedAgreementId?: string;
        relatedOrderId?: string;
        relatedMerchantId?: string;
        transactionType?: BitcoinTransactionRecord['transactionType'];
      };

      const cfg = getBitcoinConfig();
      const targetRecipientId = recipientUserId || req.auth!.userId;
      const recipientWallet = bitcoinVaultState.wallets[targetRecipientId];
      if (!recipientWallet || !recipientWallet.walletAddress) {
        res.status(400).json({
          error:
            'Recipient does not have an active Bitcoin receiving address connected yet. Ask them to connect or opt in via the Bitcoin Wallet panel.',
        });
        return;
      }

      const quote = getRegisteredQuoteOrNull(quoteId) || (await getLiveNgnBtcQuote(true));
      const finalSats =
        Number.isInteger(Number(amountSats)) && Number(amountSats) > 0
          ? Number(amountSats)
          : ngnToSatsWithQuote(Number(amountNgn) || 0, quote).sats;

      if (!Number.isInteger(finalSats) || finalSats <= 0) {
        res.status(400).json({ error: 'A positive integer satoshi amount is required.' });
        return;
      }

      const finalNgn =
        Number(amountNgn) > 0
          ? Math.round(Number(amountNgn))
          : Math.round((finalSats * quote.ngnPerBtc) / 100_000_000);

      const method: BitcoinPaymentMethod =
        paymentMethod === 'lightning' && cfg.lightningEnabled ? 'lightning' : 'onchain';

      const providerRef = `ff_pay_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
      const bip21Uri = buildBip21Uri({
        address: recipientWallet.walletAddress,
        amountSats: finalSats,
        label: 'FarmFund',
        message: memoReference || 'FarmFund Agricultural Bitcoin Payment',
      });

      const nowIso = new Date().toISOString();
      const record: BitcoinTransactionRecord = {
        transactionId: `btx_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
        userId: req.auth!.userId,
        recipientId: targetRecipientId,
        recipientName: recipientWallet.displayName,
        walletId: recipientWallet.walletId,
        transactionType: transactionType || 'Direct Transfer',
        paymentMethod: method,
        network: cfg.network,
        isSimulatedOrTestnet: cfg.network !== 'mainnet',
        amountSats: finalSats,
        amountBtcDisplay: satsToBtcString(finalSats),
        amountNgnReference: finalNgn,
        exchangeRate: quote.ngnPerBtc,
        quoteId: quote.quoteId,
        quoteTimestamp: quote.quotedAt,
        quoteExpiresAt: quote.expiresAt,
        providerReference: providerRef,
        bip21Uri,
        senderAddress: bitcoinVaultState.wallets[req.auth!.userId]?.walletAddress || 'EXTERNAL_PAYER',
        recipientAddress: recipientWallet.walletAddress,
        blockchainTransactionHash: '',
        confirmations: 0,
        paymentStatus: 'Pending Payment',
        ngnSettlementStatus: 'Not Requested (BTC Only)',
        memoReference: (memoReference || '').trim(),
        relatedAgreementId,
        relatedOrderId,
        relatedMerchantId,
        createdAt: nowIso,
      };

      bitcoinVaultState.transactions.unshift(record);
      saveBitcoinVaultState();

      res.status(201).json({
        paymentRequest: record,
        quote,
        lightningGatewayConfigured: Boolean(cfg.lightningApiKey),
      });
    }
  );

  // --------------------------------------------------------------------------
  // 5. SEND BITCOIN / LIGHTNING PAYMENT (STRICT AUTH + ESPLORA VERIFICATION)
  // --------------------------------------------------------------------------
  app.post(
    '/api/bitcoin/payment/send',
    requireAuth,
    rateLimitMiddleware('btc-pay-send', 25, 60_000),
    async (req: AuthenticatedRequest, res: Response) => {
      const {
        userId,
        recipientId,
        recipientAddress,
        amountSats,
        amountNgnReference,
        quoteId,
        paymentMethod,
        transactionType,
        memoReference,
        relatedRequestId,
        relatedAgreementId,
        relatedOrderId,
        relatedMerchantId,
        idempotencyKey,
        externalTxHash,
        lightningPreimage,
      } = req.body as {
        userId?: string;
        recipientId?: string;
        recipientAddress?: string;
        amountSats?: number;
        amountNgnReference?: number;
        quoteId?: string;
        paymentMethod?: BitcoinPaymentMethod;
        transactionType?: BitcoinTransactionRecord['transactionType'];
        memoReference?: string;
        relatedRequestId?: string;
        relatedAgreementId?: string;
        relatedOrderId?: string;
        relatedMerchantId?: string;
        idempotencyKey?: string;
        externalTxHash?: string;
        lightningPreimage?: string;
      };

      const actorId = userId || req.auth!.userId;
      if (req.auth!.userId !== actorId) {
        res.status(403).json({ error: 'Authenticated sender mismatch.' });
        return;
      }

      if (idempotencyKey && bitcoinVaultState.idempotencyKeys[idempotencyKey]) {
        const existingId = bitcoinVaultState.idempotencyKeys[idempotencyKey];
        const existingTx = bitcoinVaultState.transactions.find(
          (t) => t.transactionId === existingId
        );
        res.status(409).json({
          error: 'Duplicate Bitcoin payment prevented by idempotency key.',
          transaction: existingTx,
        });
        return;
      }

      const cfg = getBitcoinConfig();
      const senderWallet = bitcoinVaultState.wallets[actorId];
      if (!senderWallet) {
        res.status(404).json({ error: 'Sender Bitcoin wallet not initialized.' });
        return;
      }

      const syncedSender = await syncBitcoinWalletBalances(
        senderWallet,
        hooks.getLockedAcceptanceSatsForUser(actorId)
      );

      const method: BitcoinPaymentMethod = paymentMethod || 'onchain';
      const numericSats = Math.round(Number(amountSats) || 0);
      const validationErr = validateBitcoinSendDraft({
        senderRole: req.auth!.role,
        walletType: syncedSender.walletType,
        senderAddress: syncedSender.walletAddress,
        recipientInput: recipientAddress || '',
        paymentMethod: method,
        amountSats: numericSats,
        availableSats: syncedSender.availableSats,
        network: cfg.network,
      });

      if (validationErr) {
        res.status(400).json({ error: validationErr });
        return;
      }

      const cleanRecipient = (recipientAddress || '').trim();
      const matchedRecipientWallet = Object.values(bitcoinVaultState.wallets).find(
        (w) =>
          w.walletAddress === cleanRecipient ||
          w.lightningAddressOrPubkey === cleanRecipient ||
          (recipientId && w.userId === recipientId)
      );

      const quote = getRegisteredQuoteOrNull(quoteId) || (await getLiveNgnBtcQuote());
      const ngnRef =
        Number(amountNgnReference) > 0
          ? Math.round(Number(amountNgnReference))
          : Math.round((numericSats * quote.ngnPerBtc) / 100_000_000);

      let paymentStatus: BitcoinPaymentStatus = 'Pending Payment';
      let confirmations = 0;
      let txHash = (externalTxHash || '').trim();
      let explorerUrl = '';
      let confirmedAt: string | undefined;

      // Verify on-chain txHash strictly via Esplora if provided
      if (txHash && method === 'onchain') {
        const esploraCheck = await verifyTxHashOnEsplora(txHash, cleanRecipient);
        explorerUrl = esploraCheck.explorerUrl;
        if (!esploraCheck.verified) {
          res.status(400).json({
            error:
              'Transaction hash was not found on the Bitcoin Esplora mempool/chain yet. Wait for broadcast or double-check your txid.',
          });
          return;
        }
        if (
          esploraCheck.receivedSatsForRecipient !== undefined &&
          esploraCheck.receivedSatsForRecipient < numericSats
        ) {
          res.status(400).json({
            error: `On-chain output to recipient is ${esploraCheck.receivedSatsForRecipient} sats, less than the expected ${numericSats} sats.`,
          });
          return;
        }
        confirmations = esploraCheck.confirmations;
        paymentStatus = esploraCheck.confirmed ? 'Payment Confirmed' : 'Payment Detected';
        if (esploraCheck.confirmed) confirmedAt = new Date().toISOString();
      } else if (method === 'lightning' && lightningPreimage && /^[a-fA-F0-9]{64}$/.test(lightningPreimage.trim())) {
        // Real WebLN preimage proof returned by browser Lightning wallet
        txHash = lightningPreimage.trim();
        confirmations = 1;
        paymentStatus = 'Payment Confirmed';
        confirmedAt = new Date().toISOString();
      } else {
        // Pending payment request awaiting broadcast / webhook / manual external verification
        txHash = txHash || `pending_${crypto.randomBytes(8).toString('hex')}`;
        paymentStatus = 'Pending Payment';
      }

      const nowIso = new Date().toISOString();
      const txId = `btx_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
      const txRecord: BitcoinTransactionRecord = {
        transactionId: txId,
        userId: actorId,
        recipientId: matchedRecipientWallet?.userId || recipientId || 'external',
        recipientName: matchedRecipientWallet?.displayName || cleanRecipient.slice(0, 18),
        walletId: syncedSender.walletId,
        transactionType: transactionType || 'Direct Transfer',
        paymentMethod: method,
        network: cfg.network,
        isSimulatedOrTestnet: cfg.network !== 'mainnet',
        amountSats: numericSats,
        amountBtcDisplay: satsToBtcString(numericSats),
        amountNgnReference: ngnRef,
        exchangeRate: quote.ngnPerBtc,
        quoteId: quote.quoteId,
        quoteTimestamp: quote.quotedAt,
        quoteExpiresAt: quote.expiresAt,
        providerReference: `ff_send_${txId}`,
        bolt11Invoice: isValidBolt11Invoice(cleanRecipient) ? cleanRecipient : undefined,
        bip21Uri:
          method === 'onchain'
            ? buildBip21Uri({
                address: cleanRecipient,
                amountSats: numericSats,
                message: memoReference,
              })
            : undefined,
        senderAddress: syncedSender.walletAddress || 'EXTERNAL_WALLET',
        recipientAddress: cleanRecipient,
        blockchainTransactionHash: txHash,
        confirmations,
        paymentStatus,
        ngnSettlementStatus: 'Not Requested (BTC Only)',
        memoReference: (memoReference || '').trim(),
        relatedRequestId,
        relatedAgreementId,
        relatedOrderId,
        relatedMerchantId,
        explorerUrl,
        idempotencyKey,
        createdAt: nowIso,
        confirmedAt,
      };

      bitcoinVaultState.transactions.unshift(txRecord);
      if (idempotencyKey) {
        bitcoinVaultState.idempotencyKeys[idempotencyKey] = txId;
      }
      saveBitcoinVaultState();

      appendBitcoinAuditLog({
        actorId,
        action: `BTC_PAYMENT_${paymentStatus.toUpperCase().replace(/\s+/g, '_')}`,
        targetUserId: txRecord.recipientId,
        walletId: syncedSender.walletId,
        transactionReference: txHash,
        result: `${numericSats} sats (${method}) on ${cfg.network} -> ${cleanRecipient.slice(0, 20)}`,
      });

      res.json({
        transaction: txRecord,
        wallet: syncedSender,
      });
    }
  );

  // Managed Wallet Withdrawal to user's own external Bitcoin address
  app.post(
    '/api/bitcoin/payment/withdraw',
    requireAuth,
    rateLimitMiddleware('btc-withdraw', 15, 60_000),
    async (req: AuthenticatedRequest, res: Response) => {
      const { userId, destinationAddress, amountSats } = req.body as {
        userId?: string;
        destinationAddress?: string;
        amountSats?: number;
      };
      const actorId = userId || req.auth!.userId;
      if (req.auth!.userId !== actorId || req.auth!.role === 'Admin') {
        res.status(403).json({ error: 'Only non-Admin wallet owners can request withdrawals.' });
        return;
      }
      const cfg = getBitcoinConfig();
      const cleanDest = (destinationAddress || '').trim();
      if (!isValidBitcoinAddress(cleanDest, cfg.network)) {
        res.status(400).json({ error: `Enter a valid ${cfg.network} external Bitcoin address.` });
        return;
      }
      const wallet = bitcoinVaultState.wallets[actorId];
      if (!wallet || wallet.walletType !== 'managed') {
        res.status(400).json({ error: 'Withdrawals apply only to Opt-In Managed custody wallets.' });
        return;
      }
      const synced = await syncBitcoinWalletBalances(
        wallet,
        hooks.getLockedAcceptanceSatsForUser(actorId)
      );
      const sats = Math.round(Number(amountSats) || 0);
      if (sats < 546 || sats > synced.availableSats) {
        res.status(400).json({
          error: `Withdrawal amount must be between 546 sats and your available balance (${synced.availableSats.toLocaleString('en-US')} sats).`,
        });
        return;
      }

      const quote = await getLiveNgnBtcQuote();
      const nowIso = new Date().toISOString();
      const reqId = `wdr_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
      const record: BitcoinTransactionRecord = {
        transactionId: `btx_${Date.now()}`,
        userId: actorId,
        recipientId: actorId,
        recipientName: 'External Self-Custody Withdrawal',
        walletId: synced.walletId,
        transactionType: 'Managed Wallet Withdrawal',
        paymentMethod: 'onchain',
        network: cfg.network,
        isSimulatedOrTestnet: cfg.network !== 'mainnet',
        amountSats: sats,
        amountBtcDisplay: satsToBtcString(sats),
        amountNgnReference: Math.round((sats * quote.ngnPerBtc) / 100_000_000),
        exchangeRate: quote.ngnPerBtc,
        quoteId: quote.quoteId,
        quoteTimestamp: quote.quotedAt,
        providerReference: reqId,
        senderAddress: synced.walletAddress,
        recipientAddress: cleanDest,
        blockchainTransactionHash: reqId,
        confirmations: 0,
        paymentStatus: 'Withdrawal Requested',
        ngnSettlementStatus: 'Not Requested (BTC Only)',
        memoReference: 'User-initiated withdrawal from Opt-In Managed Wallet',
        createdAt: nowIso,
      };
      bitcoinVaultState.transactions.unshift(record);
      saveBitcoinVaultState();

      appendBitcoinAuditLog({
        actorId,
        action: 'MANAGED_WALLET_WITHDRAWAL_REQUESTED',
        targetUserId: actorId,
        walletId: synced.walletId,
        transactionReference: reqId,
        result: `Withdrawal request for ${sats} sats to external address ${cleanDest}`,
      });

      res.json({ withdrawal: record, wallet: synced });
    }
  );

  // Payment status verification endpoint (queries Esplora cleanly)
  app.get('/api/bitcoin/payment/:paymentId', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
    const tx = bitcoinVaultState.transactions.find(
      (t) => t.transactionId === req.params.paymentId || t.providerReference === req.params.paymentId
    );
    if (!tx) {
      res.status(404).json({ error: 'Payment record not found.' });
      return;
    }
    if (
      tx.userId !== req.auth!.userId &&
      tx.recipientId !== req.auth!.userId &&
      req.auth!.role !== 'Admin'
    ) {
      res.status(403).json({ error: 'Access denied for this payment record.' });
      return;
    }

    if (
      tx.paymentMethod === 'onchain' &&
      /^[a-fA-F0-9]{64}$/.test(tx.blockchainTransactionHash || '')
    ) {
      const check = await verifyTxHashOnEsplora(tx.blockchainTransactionHash, tx.recipientAddress);
      if (check.verified) {
        tx.confirmations = check.confirmations;
        tx.explorerUrl = check.explorerUrl;
        tx.paymentStatus = check.confirmed ? 'Payment Confirmed' : 'Payment Detected';
        if (check.confirmed && !tx.confirmedAt) {
          tx.confirmedAt = new Date().toISOString();
        }
        saveBitcoinVaultState();
      }
    }

    res.json({ payment: tx });
  });

  app.get('/api/bitcoin/transactions/:userId', requireAuth, (req: AuthenticatedRequest, res: Response) => {
    const { userId } = req.params;
    if (req.auth!.userId !== userId && req.auth!.role !== 'Admin') {
      res.status(403).json({ error: 'Cannot view another user’s transaction ledger.' });
      return;
    }
    const items = bitcoinVaultState.transactions.filter(
      (t) => t.userId === userId || t.recipientId === userId
    );
    res.json({ transactions: items });
  });

  // --------------------------------------------------------------------------
  // 6. AUTHENTICATED WEBHOOK VERIFICATION (BTCPAY / OPENNODE / LNBITS / GENERIC)
  // --------------------------------------------------------------------------
  app.post('/api/bitcoin/webhooks/:provider', (req: Request, res: Response) => {
    const cfg = getBitcoinConfig();
    const secret = cfg.lightningWebhookSecret || cfg.providerWebhookSecret;
    if (!secret) {
      res.status(503).json({
        error: 'Webhook secret not configured on server (BITCOIN_PROVIDER_WEBHOOK_SECRET / LIGHTNING_WEBHOOK_SECRET).',
      });
      return;
    }

    const sigHeader = String(
      req.headers['x-webhook-signature'] ||
        req.headers['btcpay-sig'] ||
        req.headers['x-lnbits-sig'] ||
        ''
    ).replace(/^sha256=/i, '');

    const rawBody = JSON.stringify(req.body || {});
    const expectedHmac = crypto.createHmac('sha256', secret).update(rawBody).digest('hex');
    const a = Buffer.from(sigHeader, 'utf8');
    const b = Buffer.from(expectedHmac, 'utf8');
    if (!sigHeader || a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
      res.status(401).json({ error: 'Invalid webhook HMAC signature.' });
      return;
    }

    const { providerReference, txHash, status, amountSats } = req.body as {
      providerReference?: string;
      txHash?: string;
      status?: 'detected' | 'confirmed' | 'expired' | 'failed';
      amountSats?: number;
    };

    const tx = bitcoinVaultState.transactions.find(
      (t) => t.providerReference === providerReference
    );
    const nowIso = new Date().toISOString();
    if (tx) {
      if (txHash) tx.blockchainTransactionHash = txHash;
      if (status === 'confirmed') {
        tx.paymentStatus = 'Payment Confirmed';
        tx.confirmations = Math.max(1, tx.confirmations);
        tx.confirmedAt = nowIso;
      } else if (status === 'detected') {
        tx.paymentStatus = 'Payment Detected';
      } else if (status === 'expired') {
        tx.paymentStatus = 'Expired';
      } else if (status === 'failed') {
        tx.paymentStatus = 'Failed';
      }
      saveBitcoinVaultState();
    }

    if (status === 'confirmed' && providerReference && txHash) {
      hooks.onWebhookConfirmOrderOrMerchant?.({
        providerReference,
        txHash,
        confirmedAt: nowIso,
        amountSats,
      });
    }

    res.json({ acknowledged: true, matchedTransaction: Boolean(tx) });
  });

  // --------------------------------------------------------------------------
  // 7. BITCOIN 30% SPONSOR SUPPORT ESCROW & 0%-DEDUCTION WORKER WAGE ESCROW
  // --------------------------------------------------------------------------
  app.post('/api/bitcoin/escrow/support', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
    const {
      action,
      agreementId,
      sponsorId,
      sponsorName,
      farmerId,
      farmerName,
      requestId,
      requestTitle,
      contributionAmountNgn,
      contributionAmountSats,
      shareType,
      conditions,
    } = req.body as {
      action: 'CREATE_AND_FUND' | 'RELEASE_TO_FARMER' | 'REFUND_TO_SPONSOR';
      agreementId?: string;
      sponsorId?: string;
      sponsorName?: string;
      farmerId?: string;
      farmerName?: string;
      requestId?: string;
      requestTitle?: string;
      contributionAmountNgn?: number;
      contributionAmountSats?: number;
      shareType?: ShareArrangementType;
      conditions?: string;
    };

    const nowIso = new Date().toISOString();
    const quote = await getLiveNgnBtcQuote();

    if (action === 'CREATE_AND_FUND') {
      const sId = sponsorId || req.auth!.userId;
      if (req.auth!.userId !== sId && req.auth!.role !== 'Admin') {
        res.status(403).json({ error: 'Sponsor session mismatch.' });
        return;
      }
      if (!farmerId || !requestId || (!contributionAmountNgn && !contributionAmountSats)) {
        res.status(400).json({ error: 'farmerId, requestId, and contribution amount are required.' });
        return;
      }
      if (sId === farmerId) {
        res.status(400).json({ error: 'Self-funding a sponsor support escrow is prohibited.' });
        return;
      }

      const amountNgn = Math.round(Number(contributionAmountNgn) || 0);
      const sats =
        contributionAmountSats && contributionAmountSats > 0
          ? Math.round(contributionAmountSats)
          : ngnToSatsWithQuote(amountNgn, quote).sats;

      const refHash = `btc_sup_esc_${Date.now().toString(36)}_${crypto.randomBytes(5).toString('hex')}`;
      const escrow: SupportFundingAgreementRecord = {
        agreementId: agreementId || `sfa_btc_${Date.now()}`,
        farmerId,
        farmerName: farmerName || 'Partner Farmer',
        sponsorId: sId,
        sponsorName: sponsorName || 'Partner Sponsor',
        requestId,
        requestTitle: requestTitle || 'Farm Support Agreement (30% Harvest Share)',
        contributionAmount: Number(satsToBtcString(sats)),
        contributionAmountSats: sats,
        amountNgnReference: amountNgn,
        exchangeRateNgnPerBtc: quote.ngnPerBtc,
        asset: 'BTC',
        shareType: shareType || '30% Farm Produce Share',
        agreedSharePercentage: 30,
        conditions:
          conditions ||
          '30% share applies only to verified harvest output/proceeds; 0% deduction from farm worker wages.',
        acceptanceRecords: `Sponsor (${sId}) & Farmer (${farmerId}) accepted 30% terms`,
        escrowAddress: bitcoinVaultState.escrowVaultAddress || 'SERVER_COORDINATED_BTC_ESCROW',
        custodyArchitecture:
          'Server-coordinated Bitcoin Escrow Record (honest testnet/custody scope — upgrades cleanly to multisig/PSBT)',
        transactionHash: refHash,
        status: 'Funded in Escrow',
        createdAt: nowIso,
        updatedAt: nowIso,
      };

      bitcoinVaultState.supportEscrows.unshift(escrow);
      saveBitcoinVaultState();

      appendBitcoinAuditLog({
        actorId: sId,
        action: 'BTC_SUPPORT_ESCROW_FUNDED',
        targetUserId: farmerId,
        walletId: bitcoinVaultState.wallets[sId]?.walletId || 'N/A',
        transactionReference: refHash,
        result: `Recorded ${sats.toLocaleString('en-US')} sats (~₦${amountNgn.toLocaleString('en-NG')}) in 30% Support Escrow`,
      });

      res.json({ escrow });
      return;
    }

    const target = bitcoinVaultState.supportEscrows.find((e) => e.agreementId === agreementId);
    if (!target) {
      res.status(404).json({ error: 'Support escrow record not found.' });
      return;
    }
    if (req.auth!.userId !== target.sponsorId && req.auth!.role !== 'Admin') {
      res.status(403).json({ error: 'Only the Sponsor or Admin can transition support escrow.' });
      return;
    }

    target.status = action === 'RELEASE_TO_FARMER' ? 'Released to Farmer' : 'Refunded';
    target.updatedAt = nowIso;
    saveBitcoinVaultState();
    res.json({ escrow: target });
  });

  app.post('/api/bitcoin/escrow/worker', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
    const {
      action,
      agreementId,
      farmerId,
      farmerName,
      workerId,
      workerName,
      workerWalletAddress,
      workerRequestId,
      jobTitle,
      agreedWageNgn,
      paymentAmountSats,
    } = req.body as {
      action: 'FUND_WORKER_ESCROW' | 'RELEASE_WORKER_WAGE';
      agreementId?: string;
      farmerId?: string;
      farmerName?: string;
      workerId?: string;
      workerName?: string;
      workerWalletAddress?: string;
      workerRequestId?: string;
      jobTitle?: string;
      agreedWageNgn?: number;
      paymentAmountSats?: number;
    };

    const nowIso = new Date().toISOString();
    const quote = await getLiveNgnBtcQuote();

    if (action === 'FUND_WORKER_ESCROW') {
      const fId = farmerId || req.auth!.userId;
      if (req.auth!.userId !== fId && req.auth!.role !== 'Admin') {
        res.status(403).json({ error: 'Hirer session mismatch.' });
        return;
      }
      if (!workerId || !workerRequestId || (!agreedWageNgn && !paymentAmountSats)) {
        res.status(400).json({ error: 'workerId, workerRequestId, and wage amount are required.' });
        return;
      }

      const wageNgn = Math.round(Number(agreedWageNgn) || 0);
      const sats =
        paymentAmountSats && paymentAmountSats > 0
          ? Math.round(paymentAmountSats)
          : ngnToSatsWithQuote(wageNgn, quote).sats;

      const refHash = `btc_wage_${Date.now().toString(36)}_${crypto.randomBytes(5).toString('hex')}`;
      const record: WorkerPaymentAgreementRecord = {
        agreementId: agreementId || `wpa_btc_${Date.now()}`,
        farmerId: fId,
        farmerName: farmerName || 'Hiring Farmer',
        workerId,
        workerName: workerName || 'Farm Worker',
        workerWalletAddress: workerWalletAddress || '',
        workerRequestId,
        jobTitle: jobTitle || 'Farm Labour Assignment (100% Agreed Wage · 0% Sponsor Share)',
        agreedWage: wageNgn,
        paymentAsset: 'BTC',
        paymentAmount: Number(satsToBtcString(sats)),
        paymentAmountSats: sats,
        exchangeRateNgnPerBtc: quote.ngnPerBtc,
        sponsorShareDeducted: 0,
        workStatus: 'In Progress',
        paymentStatus: 'Escrow Funded',
        transactionHash: refHash,
        createdAt: nowIso,
        updatedAt: nowIso,
      };

      bitcoinVaultState.workerEscrows.unshift(record);
      saveBitcoinVaultState();
      res.json({ workerEscrow: record });
      return;
    }

    const target = bitcoinVaultState.workerEscrows.find((e) => e.agreementId === agreementId);
    if (!target) {
      res.status(404).json({ error: 'Worker wage escrow record not found.' });
      return;
    }
    if (req.auth!.userId !== target.farmerId && req.auth!.role !== 'Admin') {
      res.status(403).json({ error: 'Only the hiring farmer/sponsor or Admin can release worker wages.' });
      return;
    }
    target.workStatus = 'Work Confirmed';
    target.paymentStatus = 'Confirmed Paid';
    target.updatedAt = nowIso;
    saveBitcoinVaultState();
    res.json({ workerEscrow: target });
  });

  // --------------------------------------------------------------------------
  // 8. ADMIN READ-ONLY BITCOIN MONITORING & HISTORICAL STELLAR / SOROBAN ARCHIVE
  // --------------------------------------------------------------------------
  app.get('/api/bitcoin/historical-stellar', requireAuth, (req: AuthenticatedRequest, res: Response) => {
    const isAdmin = req.auth!.role === 'Admin';
    const uid = req.auth!.userId;
    const hist = bitcoinVaultState.historicalStellarRecords;

    res.json({
      readOnlyArchive: true,
      migratedAt: hist.migratedAt,
      wallets: isAdmin
        ? Object.values(hist.wallets)
        : hist.wallets[uid]
          ? [hist.wallets[uid]]
          : [],
      transactions: isAdmin
        ? hist.transactions.slice(0, 100)
        : hist.transactions.filter((t) => t.userId === uid),
      supportEscrows: isAdmin
        ? hist.supportEscrows
        : hist.supportEscrows.filter((e) => e.farmerId === uid || e.sponsorId === uid),
      workerEscrows: isAdmin
        ? hist.workerEscrows
        : hist.workerEscrows.filter((e) => e.farmerId === uid || e.workerId === uid),
      activations: isAdmin
        ? hist.activations
        : hist.activations.filter((a) => a.userId === uid),
    });
  });

  app.get('/api/bitcoin/admin/overview', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
    if (req.auth!.role !== 'Admin') {
      res.status(403).json({ error: 'Admin role required.' });
      return;
    }
    const status = await fetchBitcoinNetworkStatus();
    const quote = await getLiveNgnBtcQuote();
    res.json({
      networkStatus: status,
      quote,
      wallets: Object.values(bitcoinVaultState.wallets),
      transactions: bitcoinVaultState.transactions.slice(0, 100),
      supportEscrows: bitcoinVaultState.supportEscrows,
      workerEscrows: bitcoinVaultState.workerEscrows,
      auditLogs: bitcoinVaultState.auditLogs.slice(0, 120),
      historicalStellarRecords: bitcoinVaultState.historicalStellarRecords,
    });
  });

  // --------------------------------------------------------------------------
  // 9. LEGACY STELLAR ROUTE DEPRECATION (410 GONE WITH BITCOIN MIGRATION NOTICE)
  // --------------------------------------------------------------------------
  const deprecatedStellarHandler = (_req: Request, res: Response) => {
    res.status(410).json({
      error:
        'Legacy Stellar/Circle USDC endpoints have been retired. FarmFund now operates natively on Bitcoin & Lightning (/api/bitcoin/*). Historical Stellar records remain readable under /api/bitcoin/historical-stellar.',
    });
  };

  app.all('/api/stellar/payment/*', deprecatedStellarHandler);
  app.post('/api/stellar/wallet/activate', deprecatedStellarHandler);
  app.post('/api/stellar/wallet/swap-testnet-usdc', deprecatedStellarHandler);
  app.all('/api/stellar/escrow/*', deprecatedStellarHandler);
}

// Helper for Impact Dashboard & Platform Store queries
export function getBitcoinVaultSnapshot(): {
  wallets: BitcoinWalletRecord[];
  transactions: BitcoinTransactionRecord[];
  impactRecords: ImpactRecord[];
} {
  return {
    wallets: Object.values(bitcoinVaultState.wallets),
    transactions: bitcoinVaultState.transactions,
    impactRecords: [],
  };
}
