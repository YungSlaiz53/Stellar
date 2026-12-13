import React, { useCallback, useEffect, useMemo, useState } from 'react';
import QRCode from 'qrcode';
import {
  AlertTriangle,
  Archive,
  ArrowDownLeft,
  ArrowUpRight,
  Building2,
  CheckCircle2,
  Copy,
  ExternalLink,
  KeyRound,
  Lock,
  QrCode,
  RefreshCw,
  Send,
  ShieldCheck,
  Wallet,
  Zap,
} from 'lucide-react';
import type {
  AcceptanceFeeRecord,
  BitcoinNetworkStatus,
  BitcoinTransactionRecord,
  BitcoinWalletRecord,
  ExchangeRateQuote,
  ShareArrangementType,
  SponsorType,
  SupportFundingAgreementRecord,
  SupportRequest,
  UserRole,
  UserWallet,
  WalletTransaction,
  WorkerPaymentAgreementRecord,
  WorkerRequest,
} from '../types/farmfund';
import {
  DEFAULT_NGN_PER_BTC_FALLBACK,
  buildBip21Uri,
  calculateWorkerWageBitcoinObligations,
  containsForbiddenSecretMaterial,
  ngnToSatsWithQuote,
  satsToBtcString,
  satsToNgnEstimate,
  validateBitcoinSendDraft,
} from '../utils/bitcoinLogic';
import { apiFetch, apiJson } from '../utils/apiClient';

export interface WalletPaymentPrefill {
  recipientUserId?: string;
  recipientAddress?: string;
  recipientName?: string;
  amountUsdc?: string;
  amountNaira?: number;
  amountSats?: number;
  assetCode?: 'BTC' | 'USDC' | 'XLM';
  transactionType?: BitcoinTransactionRecord['transactionType'];
  memoReference?: string;
  purpose?:
    | 'FARM_SPONSORSHIP'
    | 'POST_WORK_FARMER_SETTLEMENT'
    | 'POST_WORK_WORKER_WAGE'
    | 'SUPERVISION_FEE';
  relatedAgreementId?: string;
  relatedWorkerPaymentId?: string;
}

export interface BitcoinDirectoryEntry {
  userId: string;
  displayName: string;
  role: UserRole;
  sponsorType?: SponsorType;
  walletAddress: string;
  lightningAddressOrPubkey?: string;
  walletType: string;
  connectionStatus: string;
}

interface HistoricalArchivePayload {
  readOnlyArchive: boolean;
  migratedAt: string;
  wallets: UserWallet[];
  transactions: WalletTransaction[];
  supportEscrows: SupportFundingAgreementRecord[];
  workerEscrows: WorkerPaymentAgreementRecord[];
}

interface BitcoinWalletDashboardProps {
  userId: string;
  userName: string;
  role: UserRole;
  sponsorType?: SponsorType;
  supportRequests: SupportRequest[];
  workerRequests: WorkerRequest[];
  acceptanceFees?: AcceptanceFeeRecord[];
  prefillPayment?: WalletPaymentPrefill | null;
  onClearPrefill?: () => void;
  onPaymentRecorded?: () => Promise<void> | void;
  onLockAcceptanceFee?: (feeId: string) => Promise<void>;
}

declare global {
  interface Window {
    webln?: {
      enable: () => Promise<void>;
      getInfo?: () => Promise<{ node?: { pubkey?: string; alias?: string } }>;
      sendPayment?: (paymentRequest: string) => Promise<{ preimage: string }>;
    };
    unisat?: {
      getAccounts?: () => Promise<string[]>;
      requestAccounts: () => Promise<string[]>;
    };
  }
}

export const BitcoinWalletDashboard: React.FC<BitcoinWalletDashboardProps> = ({
  userId,
  userName,
  role,
  sponsorType,
  supportRequests,
  workerRequests,
  acceptanceFees = [],
  prefillPayment,
  onClearPrefill,
  onPaymentRecorded,
  onLockAcceptanceFee,
}) => {
  const isReadOnlyAdmin = role === 'Admin';
  const isOrgSponsor = role === 'Sponsor' && sponsorType === 'organisation';

  const [wallet, setWallet] = useState<BitcoinWalletRecord | null>(null);
  const [quote, setQuote] = useState<ExchangeRateQuote>({
    quoteId: 'init_quote',
    baseCurrency: 'BTC',
    quoteCurrency: 'NGN',
    ngnPerBtc: DEFAULT_NGN_PER_BTC_FALLBACK,
    source: 'Initial Reference Rate',
    quotedAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + 300_000).toISOString(),
  });
  const [networkStatus, setNetworkStatus] = useState<BitcoinNetworkStatus | null>(null);
  const [directoryWallets, setDirectoryWallets] = useState<BitcoinDirectoryEntry[]>([]);
  const [transactions, setTransactions] = useState<BitcoinTransactionRecord[]>([]);
  const [supportEscrows, setSupportEscrows] = useState<SupportFundingAgreementRecord[]>([]);
  const [workerEscrows, setWorkerEscrows] = useState<WorkerPaymentAgreementRecord[]>([]);
  const [historicalArchive, setHistoricalArchive] = useState<HistoricalArchivePayload | null>(null);

  const [loading, setLoading] = useState(true);
  const [busyAction, setBusyAction] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);
  const [copiedAddr, setCopiedAddr] = useState(false);

  const [activeSubTab, setActiveSubTab] = useState<
    'Overview & Send' | 'Receive & QR' | 'Escrows & Acceptance Fees' | 'Transactions & Archive'
  >('Overview & Send');

  // External Connect State (Option 1)
  const [externalAddrInput, setExternalAddrInput] = useState('');
  const [externalLnInput, setExternalLnInput] = useState('');
  const [externalConnector, setExternalConnector] =
    useState<BitcoinWalletRecord['externalWalletConnector']>('manual-address');

  // Managed Custody Consent Modal (Option 2)
  const [showConsentModal, setShowConsentModal] = useState(false);
  const [consentCheckbox, setConsentCheckbox] = useState(false);

  // Withdrawal Modal
  const [showWithdrawModal, setShowWithdrawModal] = useState(false);
  const [withdrawAddr, setWithdrawAddr] = useState('');
  const [withdrawSats, setWithdrawSats] = useState('');

  // Send Payment State
  const [selectedDirectoryUserId, setSelectedDirectoryUserId] = useState('');
  const [recipientAddress, setRecipientAddress] = useState('');
  const [paymentMethod, setPaymentMethod] = useState<'onchain' | 'lightning'>('onchain');
  const [sendNgnInput, setSendNgnInput] = useState('15000');
  const [sendSatsInput, setSendSatsInput] = useState('10101');
  const [externalTxHashInput, setExternalTxHashInput] = useState('');
  const [memoRef, setMemoRef] = useState('FarmFund Bitcoin Payment');

  // Receive QR Generator State
  const [receiveAmountNgn, setReceiveAmountNgn] = useState('10000');
  const [receiveMemo, setReceiveMemo] = useState('FarmFund Payment Request');
  const [qrDataUrl, setQrDataUrl] = useState('');

  // Escrows & Calculator
  const [calcWorkersCount, setCalcWorkersCount] = useState(5);
  const [calcWageNgn, setCalcWageNgn] = useState(10000);
  const [selectedWorkerReqId, setSelectedWorkerReqId] = useState(workerRequests[0]?.id || '');
  const [selectedSupportReqId, setSelectedSupportReqId] = useState(supportRequests[0]?.id || '');
  const [escrowContributionNgn, setEscrowContributionNgn] = useState('250000');
  const [escrowShareType, setEscrowShareType] =
    useState<ShareArrangementType>('30% Farm Produce Share');

  // Archive toggle
  const [showHistoricalArchive, setShowHistoricalArchive] = useState(false);

  const loadWalletData = useCallback(async () => {
    setLoading(true);
    setErrorMsg(null);
    try {
      await apiJson('/api/bitcoin/wallet/provision', {
        method: 'POST',
        body: JSON.stringify({
          userId,
          role,
          sponsorType,
          displayName: userName,
          organisationName: isOrgSponsor ? userName : undefined,
        }),
      });

      const [detail, dirRes, histRes] = await Promise.all([
        apiJson<{
          wallet: BitcoinWalletRecord;
          quote: ExchangeRateQuote;
          networkStatus: BitcoinNetworkStatus;
          transactions: BitcoinTransactionRecord[];
          supportEscrows: SupportFundingAgreementRecord[];
          workerEscrows: WorkerPaymentAgreementRecord[];
        }>(`/api/bitcoin/wallet/${encodeURIComponent(userId)}`),
        apiFetch('/api/bitcoin/wallets/directory'),
        apiFetch('/api/bitcoin/historical-stellar'),
      ]);

      setWallet(detail.wallet);
      if (detail.quote) setQuote(detail.quote);
      setNetworkStatus(detail.networkStatus);
      setTransactions(detail.transactions || []);
      setSupportEscrows(detail.supportEscrows || []);
      setWorkerEscrows(detail.workerEscrows || []);

      if (dirRes.ok) {
        const d = (await dirRes.json()) as { wallets?: BitcoinDirectoryEntry[] };
        setDirectoryWallets((d.wallets || []).filter((w) => w.userId !== userId));
      }
      if (histRes.ok) {
        setHistoricalArchive((await histRes.json()) as HistoricalArchivePayload);
      }
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to load Bitcoin wallet.');
    } finally {
      setLoading(false);
    }
  }, [userId, userName, role, sponsorType, isOrgSponsor]);

  useEffect(() => {
    void loadWalletData();
  }, [loadWalletData]);

  // Apply prefill payments from dashboards (Farmer wage payout, Sponsor funding, etc.)
  useEffect(() => {
    if (!prefillPayment) return;
    setActiveSubTab('Overview & Send');
    if (prefillPayment.memoReference) setMemoRef(prefillPayment.memoReference);
    if (prefillPayment.amountNaira) {
      setSendNgnInput(String(prefillPayment.amountNaira));
      const conv = ngnToSatsWithQuote(prefillPayment.amountNaira, quote);
      setSendSatsInput(String(conv.sats));
    } else if (prefillPayment.amountSats) {
      setSendSatsInput(String(prefillPayment.amountSats));
      setSendNgnInput(String(satsToNgnEstimate(prefillPayment.amountSats, quote.ngnPerBtc)));
    }
    if (prefillPayment.recipientUserId) {
      setSelectedDirectoryUserId(prefillPayment.recipientUserId);
      const match = directoryWallets.find((w) => w.userId === prefillPayment.recipientUserId);
      if (match?.walletAddress) setRecipientAddress(match.walletAddress);
    } else if (prefillPayment.recipientAddress) {
      setRecipientAddress(prefillPayment.recipientAddress);
    }
  }, [prefillPayment, directoryWallets, quote]);

  // Generate BIP21 Receive QR
  const receiveSats = useMemo(() => {
    const ngn = Math.max(0, Number(receiveAmountNgn) || 0);
    return ngn > 0 ? ngnToSatsWithQuote(ngn, quote).sats : 0;
  }, [receiveAmountNgn, quote]);

  const receiveBip21 = useMemo(() => {
    if (!wallet?.walletAddress) return '';
    return buildBip21Uri({
      address: wallet.walletAddress,
      amountSats: receiveSats > 0 ? receiveSats : undefined,
      label: userName,
      message: receiveMemo,
      lightningInvoice: wallet.lightningAddressOrPubkey || undefined,
    });
  }, [wallet?.walletAddress, wallet?.lightningAddressOrPubkey, receiveSats, userName, receiveMemo]);

  useEffect(() => {
    if (!receiveBip21) {
      setQrDataUrl('');
      return;
    }
    void QRCode.toDataURL(receiveBip21, {
      width: 220,
      margin: 1,
      color: { dark: '#116B32', light: '#FFFFFF' },
    }).then(setQrDataUrl);
  }, [receiveBip21]);

  const handleRefreshQuote = async () => {
    try {
      const data = await apiJson<{ quote: ExchangeRateQuote }>('/api/bitcoin/rate/ngn?refresh=true');
      setQuote(data.quote);
      const ngn = Number(sendNgnInput) || 0;
      if (ngn > 0) {
        setSendSatsInput(String(ngnToSatsWithQuote(ngn, data.quote).sats));
      }
      setSuccessMsg(`Live NGN/BTC quote refreshed: 1 BTC = ₦${data.quote.ngnPerBtc.toLocaleString('en-NG')}.`);
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to refresh NGN/BTC rate.');
    }
  };

  const formatExternalWalletError = (err: unknown, fallback: string): string => {
    const rawMsg =
      err instanceof Error
        ? err.message
        : typeof err === 'object' && err !== null && 'message' in err
          ? String((err as { message?: unknown }).message || '')
          : typeof err === 'string'
            ? err
            : '';
    if (rawMsg.toLowerCase().includes('at least one account')) {
      return 'Your browser wallet extension does not have an active account yet. Create or unlock an account in the extension, or paste your public Bitcoin address below.';
    }
    return rawMsg || fallback;
  };

  const handleConnectWebLn = async () => {
    setErrorMsg(null);
    setSuccessMsg(null);
    if (!window.webln) {
      setErrorMsg('No WebLN browser extension detected (e.g., Alby). Paste your public Bitcoin address below or opt into the managed wallet.');
      return;
    }
    try {
      await window.webln.enable();
      const info = window.webln.getInfo ? await window.webln.getInfo() : undefined;
      const pubkey = info?.node?.pubkey || '';
      if (pubkey) {
        setExternalLnInput(pubkey);
        setExternalConnector('webln');
        setSuccessMsg('WebLN wallet detected. Confirm your public receiving Bitcoin address below to link it cleanly.');
      }
    } catch (err: unknown) {
      setErrorMsg(formatExternalWalletError(err, 'WebLN connection cancelled.'));
    }
  };

  const handleConnectUnisat = async () => {
    setErrorMsg(null);
    if (!window.unisat) {
      setErrorMsg('Unisat wallet extension not found in browser. Paste your public address below.');
      return;
    }
    try {
      let accounts: string[] = [];
      if (typeof window.unisat.getAccounts === 'function') {
        try {
          accounts = await Promise.resolve(window.unisat.getAccounts());
        } catch {
          accounts = [];
        }
      }
      if (!accounts || accounts.length === 0) {
        accounts = await Promise.resolve(window.unisat.requestAccounts());
      }
      if (accounts[0]) {
        setExternalAddrInput(accounts[0]);
        setExternalConnector('unisat');
      } else {
        setErrorMsg('No Bitcoin account was returned by Unisat. Create or unlock an account in the extension, or paste your address below.');
      }
    } catch (err: unknown) {
      setErrorMsg(formatExternalWalletError(err, 'Unisat connection cancelled.'));
    }
  };

  const handleSaveExternalWallet = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setSuccessMsg(null);
    if (containsForbiddenSecretMaterial(externalAddrInput) || containsForbiddenSecretMaterial(externalLnInput)) {
      setErrorMsg('Security block: Never paste private keys, xprv keys, or recovery seed phrases.');
      return;
    }
    setBusyAction(true);
    try {
      const res = await apiJson<{ wallet: BitcoinWalletRecord }>('/api/bitcoin/wallet/connect', {
        method: 'POST',
        body: JSON.stringify({
          userId,
          walletAddress: externalAddrInput.trim(),
          lightningAddressOrPubkey: externalLnInput.trim(),
          connector: externalConnector,
        }),
      });
      setWallet(res.wallet);
      setSuccessMsg('External self-custody Bitcoin wallet connected. You keep 100% control of your private keys.');
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : 'Could not connect external wallet.');
    } finally {
      setBusyAction(false);
    }
  };

  const handleConfirmManagedOptIn = async () => {
    if (!consentCheckbox) {
      setErrorMsg('Tick the custody consent confirmation box before creating a managed wallet.');
      return;
    }
    setBusyAction(true);
    setErrorMsg(null);
    try {
      const res = await apiJson<{ wallet: BitcoinWalletRecord }>('/api/bitcoin/wallet/opt-in-managed', {
        method: 'POST',
        body: JSON.stringify({ userId, consentAccepted: true }),
      });
      setWallet(res.wallet);
      setShowConsentModal(false);
      setConsentCheckbox(false);
      setSuccessMsg(`Managed Bitcoin ${res.wallet.network} wallet created (${res.wallet.walletAddress}). You can withdraw to self-custody anytime.`);
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : 'Managed wallet opt-in failed.');
    } finally {
      setBusyAction(false);
    }
  };

  const handleSendPayment = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setSuccessMsg(null);
    if (!wallet) return;

    const sats = Math.round(Number(sendSatsInput) || 0);
    const validationErr = validateBitcoinSendDraft({
      senderRole: role,
      walletType: wallet.walletType,
      senderAddress: wallet.walletAddress,
      recipientInput: recipientAddress,
      paymentMethod,
      amountSats: sats,
      availableSats: wallet.availableSats,
      network: wallet.network,
    });
    if (validationErr) {
      setErrorMsg(validationErr);
      return;
    }

    setBusyAction(true);
    try {
      let preimage: string | undefined;
      if (paymentMethod === 'lightning' && window.webln?.sendPayment && recipientAddress.toLowerCase().startsWith('ln')) {
        await window.webln.enable();
        const paid = await window.webln.sendPayment(recipientAddress.trim());
        preimage = paid.preimage;
      }

      const idempotencyKey = `btc_send_${userId}_${Date.now()}`;
      const res = await apiJson<{ transaction: BitcoinTransactionRecord; wallet: BitcoinWalletRecord }>(
        '/api/bitcoin/payment/send',
        {
          method: 'POST',
          body: JSON.stringify({
            userId,
            recipientId: selectedDirectoryUserId || prefillPayment?.recipientUserId,
            recipientAddress: recipientAddress.trim(),
            amountSats: sats,
            amountNgnReference: Math.round(Number(sendNgnInput) || satsToNgnEstimate(sats, quote.ngnPerBtc)),
            quoteId: quote.quoteId,
            paymentMethod,
            transactionType: prefillPayment?.transactionType || 'Direct Transfer',
            memoReference: memoRef.trim(),
            relatedAgreementId: prefillPayment?.relatedAgreementId,
            idempotencyKey,
            externalTxHash: externalTxHashInput.trim() || undefined,
            lightningPreimage: preimage,
          }),
        }
      );

      setWallet(res.wallet);
      setTransactions((prev) => [res.transaction, ...prev]);

      if (prefillPayment?.purpose && prefillPayment.recipientUserId) {
        await apiJson('/api/sponsor-payments/record', {
          method: 'POST',
          body: JSON.stringify({
            sponsorId: userId,
            recipientId: prefillPayment.recipientUserId,
            purpose: prefillPayment.purpose,
            amountUsdc: 0,
            amountNaira: res.transaction.amountNgnReference,
            transactionHash: res.transaction.blockchainTransactionHash,
            relatedAgreementId: prefillPayment.relatedAgreementId,
            relatedWorkerPaymentId: prefillPayment.relatedWorkerPaymentId,
            note: memoRef.trim(),
          }),
        });
      }

      onClearPrefill?.();
      if (onPaymentRecorded) await onPaymentRecorded();
      setSuccessMsg(
        `Bitcoin ${paymentMethod === 'lightning' ? 'Lightning' : 'on-chain'} record created (${sats.toLocaleString('en-US')} sats · Status: ${res.transaction.paymentStatus}).`
      );
      setExternalTxHashInput('');
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : 'Bitcoin payment failed.');
    } finally {
      setBusyAction(false);
    }
  };

  const handleRequestWithdrawal = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setBusyAction(true);
    try {
      const res = await apiJson<{ withdrawal: BitcoinTransactionRecord; wallet: BitcoinWalletRecord }>(
        '/api/bitcoin/payment/withdraw',
        {
          method: 'POST',
          body: JSON.stringify({
            userId,
            destinationAddress: withdrawAddr.trim(),
            amountSats: Math.round(Number(withdrawSats) || 0),
          }),
        }
      );
      setWallet(res.wallet);
      setTransactions((prev) => [res.withdrawal, ...prev]);
      setShowWithdrawModal(false);
      setWithdrawAddr('');
      setWithdrawSats('');
      setSuccessMsg('Withdrawal to external Bitcoin address recorded cleanly.');
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : 'Withdrawal failed.');
    } finally {
      setBusyAction(false);
    }
  };

  const handleCreateSupportEscrow = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    const req = supportRequests.find((r) => r.id === selectedSupportReqId) || supportRequests[0];
    if (!req) {
      setErrorMsg('No active support request selected.');
      return;
    }
    setBusyAction(true);
    try {
      const res = await apiJson<{ escrow: SupportFundingAgreementRecord }>('/api/bitcoin/escrow/support', {
        method: 'POST',
        body: JSON.stringify({
          action: 'CREATE_AND_FUND',
          sponsorId: userId,
          sponsorName: userName,
          farmerId: req.farmerId,
          farmerName: req.farmerName,
          requestId: req.id,
          requestTitle: req.title,
          contributionAmountNgn: Math.round(Number(escrowContributionNgn) || 0),
          shareType: escrowShareType,
        }),
      });
      setSupportEscrows((prev) => [res.escrow, ...prev]);
      setSuccessMsg(`Support escrow created (${(res.escrow.contributionAmountSats || 0).toLocaleString('en-US')} sats · 30% harvest share).`);
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to fund support escrow.');
    } finally {
      setBusyAction(false);
    }
  };

  const handleCreateWorkerEscrow = async () => {
    setErrorMsg(null);
    const job = workerRequests.find((w) => w.id === selectedWorkerReqId) || workerRequests[0];
    if (!job) {
      setErrorMsg('Select a published farm labour job first.');
      return;
    }
    setBusyAction(true);
    try {
      const calc = calculateWorkerWageBitcoinObligations({
        workersCount: calcWorkersCount,
        wagePerWorkerNaira: calcWageNgn,
        quote,
      });
      const res = await apiJson<{ workerEscrow: WorkerPaymentAgreementRecord }>('/api/bitcoin/escrow/worker', {
        method: 'POST',
        body: JSON.stringify({
          action: 'FUND_WORKER_ESCROW',
          farmerId: userId,
          farmerName: userName,
          workerId: directoryWallets.find((w) => w.role === 'Worker')?.userId || 'dev_worker_work01',
          workerName: 'Farm Worker Escrow Allocation',
          workerRequestId: job.id,
          jobTitle: job.jobTitle,
          agreedWageNgn: calc.totalWageObligationNaira,
          paymentAmountSats: calc.totalSatsObligation,
        }),
      });
      setWorkerEscrows((prev) => [res.workerEscrow, ...prev]);
      setSuccessMsg(`Worker wage escrow recorded (${calc.totalSatsObligation.toLocaleString('en-US')} sats · 0% sponsor deduction).`);
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to create worker wage escrow.');
    } finally {
      setBusyAction(false);
    }
  };

  const wagePreview = useMemo(() => {
    try {
      return calculateWorkerWageBitcoinObligations({
        workersCount: calcWorkersCount,
        wagePerWorkerNaira: calcWageNgn,
        quote,
      });
    } catch {
      return null;
    }
  }, [calcWorkersCount, calcWageNgn, quote]);

  if (loading && !wallet) {
    return (
      <div className="rounded-xl border border-[#E2EAE0] bg-white p-8 text-center text-sm text-[#4A5D4E]">
        Loading Bitcoin &amp; Lightning wallet workspace...
      </div>
    );
  }

  return (
    <div className="space-y-5">
      {/* Header + Network & NGN Rate Bar */}
      <div className="rounded-xl border border-[#E2EAE0] bg-white p-5">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-[#159B42]">
              <Wallet className="h-4 w-4" />
              <span>Bitcoin &amp; Lightning Hybrid Wallet ({wallet?.network || 'testnet'})</span>
            </div>
            <h2 className="mt-1 text-xl font-bold text-[#142218]">
              {isReadOnlyAdmin
                ? 'Administrator Bitcoin Monitoring Overview (Read-Only)'
                : isOrgSponsor
                  ? `${wallet?.organisationName || userName} · Organisation Treasury`
                  : `${userName} · Bitcoin Wallet`}
            </h2>
            <p className="mt-1 text-xs text-[#4A5D4E]">
              {wallet?.custodyExplanation}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="rounded-lg border border-[#D4E2D1] bg-[#F5F8F3] px-3 py-2 text-xs">
              <div className="font-semibold text-[#142218] tabular-nums">
                1 BTC = ₦{quote.ngnPerBtc.toLocaleString('en-NG')}
              </div>
              <div className="text-[11px] text-[#5C7060]">{quote.source}</div>
            </div>
            <button
              type="button"
              onClick={() => void handleRefreshQuote()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[#D4E2D1] bg-white px-3 py-2 text-xs font-semibold text-[#116B32] hover:bg-[#F5F8F3]"
            >
              <RefreshCw className="h-3.5 w-3.5" /> Refresh Quote
            </button>
            <button
              type="button"
              onClick={() => void loadWalletData()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#159B42] px-3 py-2 text-xs font-semibold text-white hover:bg-[#116B32]"
            >
              <RefreshCw className="h-3.5 w-3.5" /> Sync Esplora
            </button>
          </div>
        </div>

        {/* Network & NGN On-Ramp Honesty Notice */}
        <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-[#E2EAE0] bg-[#F5F8F3] px-3.5 py-2.5 text-xs text-[#314436]">
          <div className="flex items-center gap-2">
            <Zap className="h-4 w-4 text-[#159B42]" />
            <span>
              <strong>Network:</strong> {networkStatus?.network?.toUpperCase() || 'TESTNET'} ·{' '}
              Esplora {networkStatus?.reachable ? `Online (Block #${networkStatus.blockHeight ?? '—'})` : 'Offline Fallback'} ·{' '}
              <strong>Lightning:</strong> {networkStatus?.lightningEnabled ? networkStatus.lightningProvider : 'Disabled'}
            </span>
          </div>
          <span className="font-medium text-[#5C7060]">
            NGN Bank On/Off-Ramp: {networkStatus?.ngnOnrampEnabled ? networkStatus.ngnOnrampProvider : 'Not Configured (Direct BTC/Lightning Only)'}
          </span>
        </div>

        {/* Wallet Mode Banner when Unconfigured */}
        {!isReadOnlyAdmin && wallet?.walletType === 'unconfigured' && (
          <div className="mt-4 grid gap-4 md:grid-cols-2">
            <div className="rounded-xl border border-[#159B42]/40 bg-[#F2FBF5] p-4">
              <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-[#116B32]">
                <KeyRound className="h-4 w-4" /> Option 1 (Preferred · Self-Custody)
              </div>
              <h3 className="mt-1 text-sm font-bold text-[#142218]">
                Connect Your Own Bitcoin / Lightning Wallet
              </h3>
              <p className="mt-1 text-xs text-[#314436]">
                Keep 100% control of your private keys in WebLN (Alby), Unisat, Xverse, Phoenix, or Breez. Never enter private keys or seed phrases here.
              </p>
              <div className="mt-3 flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => void handleConnectWebLn()}
                  className="rounded-lg bg-[#159B42] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#116B32]"
                >
                  Detect WebLN
                </button>
                <button
                  type="button"
                  onClick={() => void handleConnectUnisat()}
                  className="rounded-lg border border-[#159B42] bg-white px-3 py-1.5 text-xs font-semibold text-[#116B32] hover:bg-[#F5F8F3]"
                >
                  Detect Unisat
                </button>
              </div>
              <form onSubmit={(e) => void handleSaveExternalWallet(e)} className="mt-3 space-y-2">
                <input
                  type="text"
                  value={externalAddrInput}
                  onChange={(e) => setExternalAddrInput(e.target.value)}
                  placeholder={`Public BTC address (${wallet.network === 'mainnet' ? 'bc1q...' : 'tb1q...'})`}
                  className="w-full rounded-lg border border-[#CBD8C9] bg-white px-3 py-2 text-xs text-[#142218]"
                />
                <input
                  type="text"
                  value={externalLnInput}
                  onChange={(e) => setExternalLnInput(e.target.value)}
                  placeholder="Optional Lightning address or pubkey (e.g. musa@getalby.com)"
                  className="w-full rounded-lg border border-[#CBD8C9] bg-white px-3 py-2 text-xs text-[#142218]"
                />
                <button
                  type="submit"
                  disabled={busyAction}
                  className="w-full rounded-lg bg-[#142218] px-3 py-2 text-xs font-semibold text-white hover:bg-[#233929] disabled:opacity-60"
                >
                  Link Self-Custody Receiving Wallet
                </button>
              </form>
            </div>

            <div className="rounded-xl border border-[#E2EAE0] bg-white p-4">
              <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-[#5C7060]">
                <Lock className="h-4 w-4" /> Option 2 (Opt-In · Managed Wallet)
              </div>
              <h3 className="mt-1 text-sm font-bold text-[#142218]">
                Create a Managed FarmFund Bitcoin Wallet
              </h3>
              <p className="mt-1 text-xs text-[#314436]">
                For users who do not yet have an external Bitcoin app. Keys are isolated in AES-256-GCM server custody and you can withdraw your sats to self-custody at any time. Requires explicit consent.
              </p>
              <button
                type="button"
                onClick={() => setShowConsentModal(true)}
                className="mt-4 inline-flex items-center gap-2 rounded-lg border border-[#159B42] bg-[#F5F8F3] px-4 py-2 text-xs font-semibold text-[#116B32] hover:bg-[#E7F3EA]"
              >
                <ShieldCheck className="h-4 w-4" /> Review Custody Terms &amp; Opt In
              </button>
            </div>
          </div>
        )}

        {/* Balance Metrics (Dual Units: BTC + Sats + Separate NGN Estimate) */}
        <div className="mt-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
          <div className="rounded-lg border border-[#E2EAE0] bg-[#F5F8F3] p-3.5">
            <div className="text-[11px] font-semibold uppercase tracking-wider text-[#5C7060]">
              Available Balance
            </div>
            <div className="mt-1 text-lg font-bold text-[#116B32] tabular-nums">
              {(wallet?.availableSats || 0).toLocaleString('en-US')} sats
            </div>
            <div className="text-[11px] text-[#4A5D4E] tabular-nums">
              {satsToBtcString(wallet?.availableSats || 0)} BTC · Est. ₦
              {satsToNgnEstimate(wallet?.availableSats || 0, quote.ngnPerBtc).toLocaleString('en-NG')}
            </div>
          </div>

          <div className="rounded-lg border border-[#E2EAE0] bg-white p-3.5">
            <div className="text-[11px] font-semibold uppercase tracking-wider text-[#5C7060]">
              Pending Unconfirmed
            </div>
            <div className="mt-1 text-lg font-bold text-[#142218] tabular-nums">
              {(wallet?.pendingSats || 0).toLocaleString('en-US')} sats
            </div>
            <div className="text-[11px] text-[#5C7060] tabular-nums">
              Mempool unconfirmed delta
            </div>
          </div>

          <div className="rounded-lg border border-[#E2EAE0] bg-white p-3.5">
            <div className="text-[11px] font-semibold uppercase tracking-wider text-[#5C7060]">
              Locked in Escrow
            </div>
            <div className="mt-1 text-lg font-bold text-[#142218] tabular-nums">
              {(wallet?.escrowedSats || 0).toLocaleString('en-US')} sats
            </div>
            <div className="text-[11px] text-[#5C7060] tabular-nums">
              30% Support / Wages / Bonds
            </div>
          </div>

          <div className="rounded-lg border border-[#E2EAE0] bg-white p-3.5">
            <div className="text-[11px] font-semibold uppercase tracking-wider text-[#5C7060]">
              Wallet Mode &amp; Address
            </div>
            <div className="mt-1 text-sm font-bold text-[#142218]">
              {wallet?.connectionStatus || 'Not Connected'}
            </div>
            {wallet?.walletAddress ? (
              <div className="mt-1 flex items-center gap-1.5 text-[11px] font-mono text-[#314436]">
                <span className="truncate">{wallet.walletAddress}</span>
                <button
                  type="button"
                  onClick={() => {
                    void navigator.clipboard.writeText(wallet.walletAddress);
                    setCopiedAddr(true);
                    setTimeout(() => setCopiedAddr(false), 1800);
                  }}
                  aria-label="Copy Bitcoin address"
                  className="shrink-0 text-[#159B42] hover:text-[#116B32]"
                >
                  <Copy className="h-3.5 w-3.5" />
                </button>
              </div>
            ) : (
              <div className="text-[11px] text-[#5C7060]">No public address linked yet</div>
            )}
            {copiedAddr && <div className="text-[10px] font-semibold text-[#159B42]">Copied!</div>}
          </div>
        </div>

        {/* Alerts */}
        {errorMsg && (
          <div className="mt-3 flex items-center gap-2 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs font-semibold text-red-800">
            <AlertTriangle className="h-4 w-4 shrink-0" />
            <span>{errorMsg}</span>
          </div>
        )}
        {successMsg && (
          <div className="mt-3 flex items-center gap-2 rounded-lg border border-[#BBE5C8] bg-[#F2FBF5] px-3 py-2 text-xs font-semibold text-[#116B32]">
            <CheckCircle2 className="h-4 w-4 shrink-0" />
            <span>{successMsg}</span>
          </div>
        )}

        {/* Sub-Tabs */}
        <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-[#E2EAE0] pt-3">
          <div className="flex flex-wrap gap-1.5">
            {(
              [
                'Overview & Send',
                'Receive & QR',
                'Escrows & Acceptance Fees',
                'Transactions & Archive',
              ] as const
            ).map((tab) => (
              <button
                key={tab}
                type="button"
                onClick={() => setActiveSubTab(tab)}
                className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors ${
                  activeSubTab === tab
                    ? 'bg-[#159B42] text-white'
                    : 'bg-[#F5F8F3] text-[#314436] hover:bg-[#E7F3EA]'
                }`}
              >
                {tab}
              </button>
            ))}
          </div>

          {!isReadOnlyAdmin && wallet?.walletType === 'managed' && (
            <button
              type="button"
              onClick={() => setShowWithdrawModal(true)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[#159B42] bg-white px-3 py-1.5 text-xs font-semibold text-[#116B32] hover:bg-[#F5F8F3]"
            >
              <ArrowUpRight className="h-3.5 w-3.5" /> Withdraw to External BTC
            </button>
          )}
        </div>
      </div>

      {/* TAB 1: OVERVIEW & SEND */}
      {activeSubTab === 'Overview & Send' && (
        <div className="grid gap-5 lg:grid-cols-5">
          <div className="rounded-xl border border-[#E2EAE0] bg-white p-5 lg:col-span-3">
            <h3 className="flex items-center gap-2 text-sm font-bold text-[#142218]">
              <Send className="h-4 w-4 text-[#159B42]" />
              {isReadOnlyAdmin ? 'Transfer Controls Disabled for Admin' : 'Send Bitcoin / Lightning Payment'}
            </h3>
            {isReadOnlyAdmin ? (
              <p className="mt-3 text-xs text-[#4A5D4E]">
                Administrators hold read-only audit privileges across FarmFund and cannot send or withdraw commercial funds.
              </p>
            ) : (
              <form onSubmit={(e) => void handleSendPayment(e)} className="mt-4 space-y-3">
                <div>
                  <label className="block text-xs font-semibold text-[#314436]">
                    FarmFund Recipient Directory (Optional)
                  </label>
                  <select
                    value={selectedDirectoryUserId}
                    onChange={(e) => {
                      const uid = e.target.value;
                      setSelectedDirectoryUserId(uid);
                      const match = directoryWallets.find((w) => w.userId === uid);
                      if (match?.walletAddress) {
                        setRecipientAddress(match.walletAddress);
                      }
                    }}
                    className="mt-1 w-full rounded-lg border border-[#CBD8C9] bg-white px-3 py-2 text-xs text-[#142218]"
                  >
                    <option value="">-- Select Registered Participant --</option>
                    {directoryWallets.map((w) => (
                      <option key={w.userId} value={w.userId}>
                        {w.displayName} ({w.role}) — {w.walletAddress ? w.walletAddress.slice(0, 14) + '...' : 'Wallet Pending'}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="grid gap-3 sm:grid-cols-2">
                  <div>
                    <label className="block text-xs font-semibold text-[#314436]">Payment Rail</label>
                    <div className="mt-1 flex gap-2">
                      <button
                        type="button"
                        onClick={() => setPaymentMethod('onchain')}
                        className={`flex-1 rounded-lg border px-3 py-2 text-xs font-semibold ${
                          paymentMethod === 'onchain'
                            ? 'border-[#159B42] bg-[#F2FBF5] text-[#116B32]'
                            : 'border-[#CBD8C9] bg-white text-[#4A5D4E]'
                        }`}
                      >
                        On-Chain BTC
                      </button>
                      <button
                        type="button"
                        onClick={() => setPaymentMethod('lightning')}
                        className={`flex-1 rounded-lg border px-3 py-2 text-xs font-semibold ${
                          paymentMethod === 'lightning'
                            ? 'border-[#159B42] bg-[#F2FBF5] text-[#116B32]'
                            : 'border-[#CBD8C9] bg-white text-[#4A5D4E]'
                        }`}
                      >
                        Lightning BOLT11
                      </button>
                    </div>
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-[#314436]">
                      NGN Reference Converter
                    </label>
                    <input
                      type="number"
                      min={0}
                      value={sendNgnInput}
                      onChange={(e) => {
                        setSendNgnInput(e.target.value);
                        const ngn = Math.max(0, Number(e.target.value) || 0);
                        setSendSatsInput(String(ngnToSatsWithQuote(ngn, quote).sats));
                      }}
                      className="mt-1 w-full rounded-lg border border-[#CBD8C9] px-3 py-2 text-xs tabular-nums"
                      placeholder="Amount in ₦ NGN"
                    />
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-[#314436]">
                    {paymentMethod === 'onchain'
                      ? 'Destination Bitcoin Address (tb1q... / bc1q...)'
                      : 'Lightning BOLT11 Invoice or Lightning Address'}
                  </label>
                  <input
                    type="text"
                    required
                    value={recipientAddress}
                    onChange={(e) => setRecipientAddress(e.target.value)}
                    placeholder={paymentMethod === 'onchain' ? 'tb1q... or bc1q...' : 'lnbc... / lntb... or user@domain'}
                    className="mt-1 w-full rounded-lg border border-[#CBD8C9] px-3 py-2 font-mono text-xs"
                  />
                </div>

                <div className="grid gap-3 sm:grid-cols-2">
                  <div>
                    <label className="block text-xs font-semibold text-[#314436]">
                      Exact Amount (satoshis)
                    </label>
                    <input
                      type="number"
                      min={1}
                      required
                      value={sendSatsInput}
                      onChange={(e) => {
                        setSendSatsInput(e.target.value);
                        const s = Math.max(0, Number(e.target.value) || 0);
                        setSendNgnInput(String(satsToNgnEstimate(s, quote.ngnPerBtc)));
                      }}
                      className="mt-1 w-full rounded-lg border border-[#CBD8C9] px-3 py-2 text-xs font-semibold tabular-nums"
                    />
                    <div className="mt-1 text-[11px] text-[#5C7060] tabular-nums">
                      = {satsToBtcString(Number(sendSatsInput) || 0)} BTC
                    </div>
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-[#314436]">Memo / Purpose</label>
                    <input
                      type="text"
                      value={memoRef}
                      onChange={(e) => setMemoRef(e.target.value)}
                      className="mt-1 w-full rounded-lg border border-[#CBD8C9] px-3 py-2 text-xs"
                    />
                  </div>
                </div>

                {wallet?.walletType === 'external' && paymentMethod === 'onchain' && (
                  <div>
                    <label className="block text-xs font-semibold text-[#314436]">
                      Broadcast Transaction Hash (txid from your external wallet for Esplora check, optional)
                    </label>
                    <input
                      type="text"
                      value={externalTxHashInput}
                      onChange={(e) => setExternalTxHashInput(e.target.value)}
                      placeholder="64-hex character Bitcoin transaction hash"
                      className="mt-1 w-full rounded-lg border border-[#CBD8C9] px-3 py-2 font-mono text-xs"
                    />
                  </div>
                )}

                <button
                  type="submit"
                  disabled={busyAction || wallet?.walletType === 'unconfigured'}
                  className="inline-flex w-full items-center justify-center gap-2 rounded-lg bg-[#159B42] px-4 py-2.5 text-xs font-bold text-white hover:bg-[#116B32] disabled:opacity-50"
                >
                  <Send className="h-4 w-4" />
                  {busyAction ? 'Processing Bitcoin Verification...' : 'Create / Record Bitcoin Payment'}
                </button>
              </form>
            )}
          </div>

          <div className="rounded-xl border border-[#E2EAE0] bg-white p-5 lg:col-span-2">
            <h3 className="flex items-center gap-2 text-sm font-bold text-[#142218]">
              <Building2 className="h-4 w-4 text-[#159B42]" />
              Custody &amp; Role Separation Summary
            </h3>
            <ul className="mt-3 space-y-2.5 text-xs text-[#314436]">
              <li className="rounded-lg bg-[#F5F8F3] p-2.5">
                <strong>Self-Custody Default:</strong> FarmFund never requests private keys, xprv keys, or recovery seed phrases.
              </li>
              <li className="rounded-lg bg-[#F5F8F3] p-2.5">
                <strong>Worker Wages (0% Share):</strong> Workers receive 100% of their agreed wage sats without sponsor deductions.
              </li>
              <li className="rounded-lg bg-[#F5F8F3] p-2.5">
                <strong>Sponsor Support (30% Model):</strong> Applies strictly to Sponsor-Farmer agreements when mutually accepted.
              </li>
              {isOrgSponsor && wallet?.authorisedRepresentatives && (
                <li className="rounded-lg border border-[#D4E2D1] bg-white p-2.5">
                  <div className="font-bold text-[#116B32]">Authorised Company Signatories</div>
                  {wallet.authorisedRepresentatives.map((r) => (
                    <div key={r.repId} className="mt-1 text-[11px] text-[#4A5D4E]">
                      {r.fullName} — {r.roleTitle}
                    </div>
                  ))}
                </li>
              )}
            </ul>
          </div>
        </div>
      )}

      {/* TAB 2: RECEIVE & QR */}
      {activeSubTab === 'Receive & QR' && (
        <div className="grid gap-5 rounded-xl border border-[#E2EAE0] bg-white p-5 md:grid-cols-2">
          <div className="space-y-3">
            <h3 className="flex items-center gap-2 text-sm font-bold text-[#142218]">
              <QrCode className="h-4 w-4 text-[#159B42]" /> Receive Bitcoin (BIP21 &amp; Lightning QR)
            </h3>
            <p className="text-xs text-[#4A5D4E]">
              Enter an NGN amount to generate an up-to-date satoshi BIP21 payment QR code for payers, buyers, or sponsors.
            </p>
            <div>
              <label className="block text-xs font-semibold text-[#314436]">Requested Amount (₦ NGN Reference)</label>
              <input
                type="number"
                min={0}
                value={receiveAmountNgn}
                onChange={(e) => setReceiveAmountNgn(e.target.value)}
                className="mt-1 w-full rounded-lg border border-[#CBD8C9] px-3 py-2 text-xs tabular-nums"
              />
              <div className="mt-1 text-xs font-semibold text-[#116B32] tabular-nums">
                = {receiveSats.toLocaleString('en-US')} sats ({satsToBtcString(receiveSats)} BTC)
              </div>
            </div>
            <div>
              <label className="block text-xs font-semibold text-[#314436]">Payment Label / Note</label>
              <input
                type="text"
                value={receiveMemo}
                onChange={(e) => setReceiveMemo(e.target.value)}
                className="mt-1 w-full rounded-lg border border-[#CBD8C9] px-3 py-2 text-xs"
              />
            </div>
            {receiveBip21 && (
              <div className="rounded-lg border border-[#E2EAE0] bg-[#F5F8F3] p-3">
                <div className="text-[11px] font-bold uppercase text-[#5C7060]">BIP21 Payment URI</div>
                <div className="mt-1 break-all font-mono text-[11px] text-[#142218]">{receiveBip21}</div>
              </div>
            )}
          </div>

          <div className="flex flex-col items-center justify-center rounded-xl border border-[#E2EAE0] bg-[#F5F8F3] p-6">
            {qrDataUrl ? (
              <>
                <img src={qrDataUrl} alt="Bitcoin BIP21 QR Code" className="h-52 w-52 rounded-lg border border-[#E2EAE0] bg-white p-2" />
                <p className="mt-3 text-center text-xs font-semibold text-[#142218]">
                  Scan with any Bitcoin or Lightning wallet
                </p>
              </>
            ) : (
              <div className="text-center text-xs text-[#4A5D4E]">
                Connect an external wallet or opt into a managed wallet first to display your Bitcoin QR code.
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB 3: ESCROWS & ACCEPTANCE FEES */}
      {activeSubTab === 'Escrows & Acceptance Fees' && (
        <div className="space-y-5">
          <div className="grid gap-5 lg:grid-cols-2">
            {/* Worker Wage BTC Calculator & Escrow */}
            <div className="rounded-xl border border-[#E2EAE0] bg-white p-5">
              <h3 className="text-sm font-bold text-[#142218]">
                Farmer / Hirer Worker Wage Bitcoin Calculator (0% Deduction)
              </h3>
              <div className="mt-3 grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-[#314436]">Workers Count</label>
                  <input
                    type="number"
                    min={1}
                    value={calcWorkersCount}
                    onChange={(e) => setCalcWorkersCount(Math.max(1, Number(e.target.value) || 1))}
                    className="mt-1 w-full rounded-lg border border-[#CBD8C9] px-3 py-2 text-xs tabular-nums"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-[#314436]">Wage / Worker (₦)</label>
                  <input
                    type="number"
                    min={1000}
                    value={calcWageNgn}
                    onChange={(e) => setCalcWageNgn(Math.max(0, Number(e.target.value) || 0))}
                    className="mt-1 w-full rounded-lg border border-[#CBD8C9] px-3 py-2 text-xs tabular-nums"
                  />
                </div>
              </div>
              {wagePreview && (
                <div className="mt-3 rounded-lg border border-[#D4E2D1] bg-[#F5F8F3] p-3 text-xs">
                  <div className="flex justify-between font-semibold text-[#142218]">
                    <span>Total Wage Obligation:</span>
                    <span className="tabular-nums">
                      {wagePreview.totalSatsObligation.toLocaleString('en-US')} sats (₦
                      {wagePreview.totalWageObligationNaira.toLocaleString('en-NG')})
                    </span>
                  </div>
                  <div className="mt-1 flex justify-between text-[#116B32]">
                    <span>Per Worker (0% Sponsor Share Deducted):</span>
                    <span className="tabular-nums">{wagePreview.satsPerWorker.toLocaleString('en-US')} sats</span>
                  </div>
                </div>
              )}
              {!isReadOnlyAdmin && workerRequests.length > 0 && (
                <div className="mt-3 space-y-2">
                  <select
                    value={selectedWorkerReqId}
                    onChange={(e) => setSelectedWorkerReqId(e.target.value)}
                    className="w-full rounded-lg border border-[#CBD8C9] px-3 py-2 text-xs"
                  >
                    {workerRequests.map((w) => (
                      <option key={w.id} value={w.id}>
                        {w.jobTitle} ({w.location})
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    disabled={busyAction}
                    onClick={() => void handleCreateWorkerEscrow()}
                    className="w-full rounded-lg bg-[#159B42] px-4 py-2 text-xs font-bold text-white hover:bg-[#116B32]"
                  >
                    Record Worker Wage Bitcoin Escrow
                  </button>
                </div>
              )}
            </div>

            {/* Sponsor 30% Support Escrow */}
            <div className="rounded-xl border border-[#E2EAE0] bg-white p-5">
              <h3 className="text-sm font-bold text-[#142218]">
                Sponsor-to-Farmer 30% Harvest Share Bitcoin Escrow
              </h3>
              <form onSubmit={(e) => void handleCreateSupportEscrow(e)} className="mt-3 space-y-3">
                <select
                  value={selectedSupportReqId}
                  onChange={(e) => setSelectedSupportReqId(e.target.value)}
                  className="w-full rounded-lg border border-[#CBD8C9] px-3 py-2 text-xs"
                >
                  {supportRequests.length === 0 ? (
                    <option value="">No active farm support requests yet</option>
                  ) : (
                    supportRequests.map((r) => (
                      <option key={r.id} value={r.id}>
                        {r.title} — {r.farmerName}
                      </option>
                    ))
                  )}
                </select>
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-semibold text-[#314436]">Support Value (₦ NGN)</label>
                    <input
                      type="number"
                      min={1000}
                      value={escrowContributionNgn}
                      onChange={(e) => setEscrowContributionNgn(e.target.value)}
                      className="mt-1 w-full rounded-lg border border-[#CBD8C9] px-3 py-2 text-xs tabular-nums"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-[#314436]">Share Model</label>
                    <select
                      value={escrowShareType}
                      onChange={(e) => setEscrowShareType(e.target.value as ShareArrangementType)}
                      className="mt-1 w-full rounded-lg border border-[#CBD8C9] px-3 py-2 text-xs"
                    >
                      <option value="30% Farm Produce Share">30% Farm Produce Share</option>
                      <option value="30% Net Sales Proceeds Share">30% Net Sales Proceeds Share</option>
                      <option value="None (Standard Support)">None (Standard Support)</option>
                    </select>
                  </div>
                </div>
                {!isReadOnlyAdmin && (
                  <button
                    type="submit"
                    disabled={busyAction || supportRequests.length === 0}
                    className="w-full rounded-lg bg-[#142218] px-4 py-2 text-xs font-bold text-white hover:bg-[#24382A] disabled:opacity-50"
                  >
                    Create Sponsor 30% Bitcoin Escrow Record
                  </button>
                )}
              </form>
            </div>
          </div>

          {/* Acceptance Fees in BTC Sats + NGN */}
          <div className="rounded-xl border border-[#E2EAE0] bg-white p-5">
            <h3 className="text-sm font-bold text-[#142218]">
              Acceptance Fee Commitment Bonds (5% Anti-Absconding · Denominated in BTC Sats + NGN)
            </h3>
            {acceptanceFees.length === 0 ? (
              <p className="mt-2 text-xs text-[#4A5D4E]">No acceptance fee bonds active on your account.</p>
            ) : (
              <div className="mt-3 space-y-2.5">
                {acceptanceFees.map((f) => {
                  const sats =
                    f.feeAmountSats || ngnToSatsWithQuote(f.feeAmountNaira, quote).sats;
                  return (
                    <div
                      key={f.id}
                      className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-[#E2EAE0] bg-[#F5F8F3] p-3 text-xs"
                    >
                      <div>
                        <div className="font-bold text-[#142218]">{f.agreementTitle}</div>
                        <div className="text-[#4A5D4E] tabular-nums">
                          {sats.toLocaleString('en-US')} sats ({satsToBtcString(sats)} BTC) · Est. ₦
                          {f.feeAmountNaira.toLocaleString('en-NG')} · Obligor: {f.obligorName} ({f.obligorRole})
                        </div>
                      </div>
                      <div className="flex items-center gap-2">
                        <span className="rounded border border-[#CBD8C9] bg-white px-2.5 py-1 text-[11px] font-bold text-[#116B32]">
                          {f.status}
                        </span>
                        {onLockAcceptanceFee && f.status === 'Pending Deposit' && f.obligorId === userId && (
                          <button
                            type="button"
                            onClick={() => void onLockAcceptanceFee(f.id)}
                            className="rounded-lg bg-[#159B42] px-3 py-1 text-xs font-semibold text-white hover:bg-[#116B32]"
                          >
                            Lock Commitment Bond
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB 4: TRANSACTIONS & HISTORICAL STELLAR ARCHIVE */}
      {activeSubTab === 'Transactions & Archive' && (
        <div className="space-y-4">
          <div className="rounded-xl border border-[#E2EAE0] bg-white p-5">
            <h3 className="text-sm font-bold text-[#142218]">Bitcoin &amp; Lightning Ledger</h3>
            {transactions.length === 0 ? (
              <p className="mt-2 text-xs text-[#4A5D4E]">No Bitcoin transactions recorded yet.</p>
            ) : (
              <div className="mt-3 space-y-2">
                {transactions.map((tx) => (
                  <div
                    key={tx.transactionId}
                    className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-[#E2EAE0] bg-[#F5F8F3] p-3 text-xs"
                  >
                    <div className="flex items-center gap-2.5">
                      {tx.userId === userId ? (
                        <ArrowUpRight className="h-4 w-4 text-[#142218]" />
                      ) : (
                        <ArrowDownLeft className="h-4 w-4 text-[#159B42]" />
                      )}
                      <div>
                        <div className="font-bold text-[#142218]">
                          {tx.transactionType} ({tx.paymentMethod.toUpperCase()} · {tx.network})
                        </div>
                        <div className="text-[11px] text-[#4A5D4E]">
                          To: {tx.recipientName || tx.recipientAddress} · {new Date(tx.createdAt).toLocaleString()}
                        </div>
                      </div>
                    </div>

                    <div className="text-right tabular-nums">
                      <div className="font-bold text-[#116B32]">
                        {tx.amountSats.toLocaleString('en-US')} sats
                      </div>
                      <div className="text-[11px] text-[#5C7060]">
                        ₦{tx.amountNgnReference.toLocaleString('en-NG')} · {tx.paymentStatus}
                      </div>
                      {tx.explorerUrl && (
                        <a
                          href={tx.explorerUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#159B42] hover:underline"
                        >
                          Mempool <ExternalLink className="h-3 w-3" />
                        </a>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Read-Only Historical Stellar / Soroban Audit Archive */}
          <div className="rounded-xl border border-[#E2EAE0] bg-white p-5">
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <Archive className="h-4 w-4 text-[#5C7060]" />
                <h3 className="text-sm font-bold text-[#142218]">
                  Historical Stellar / Soroban Audit Archive (Read-Only)
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setShowHistoricalArchive((v) => !v)}
                className="rounded-lg border border-[#D4E2D1] px-3 py-1 text-xs font-semibold text-[#314436] hover:bg-[#F5F8F3]"
              >
                {showHistoricalArchive ? 'Hide Archive' : 'View Preserved Records'}
              </button>
            </div>
            {showHistoricalArchive && (
              <div className="mt-3 space-y-2 text-xs text-[#4A5D4E]">
                <p>
                  Preserved legacy Stellar wallets: {historicalArchive?.wallets.length || 0} · Legacy transactions:{' '}
                  {historicalArchive?.transactions.length || 0} · Legacy Soroban support escrows:{' '}
                  {historicalArchive?.supportEscrows.length || 0}
                </p>
                {historicalArchive?.transactions.slice(0, 10).map((htx) => (
                  <div key={htx.transactionId} className="rounded border border-[#E2EAE0] bg-[#F5F8F3] p-2 font-mono text-[11px]">
                    [{htx.assetCode}] {htx.transactionType} — {htx.amount} — Hash: {htx.transactionHash.slice(0, 18)}...
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* OPT-IN MANAGED WALLET EXPLICIT CONSENT MODAL */}
      {showConsentModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div className="w-full max-w-md rounded-xl border border-[#E2EAE0] bg-white p-6 shadow-xl">
            <h3 className="text-base font-bold text-[#142218]">
              Managed Bitcoin Wallet — Explicit Custody Consent
            </h3>
            <p className="mt-2 text-xs leading-relaxed text-[#314436]">
              By opting into a FarmFund Managed Wallet instead of connecting an external self-custody wallet, you acknowledge:
            </p>
            <ul className="mt-2 list-disc space-y-1 pl-4 text-xs text-[#4A5D4E]">
              <li>FarmFund encrypts and safeguards this wallet key on the server (AES-256-GCM).</li>
              <li>You may withdraw your available sats to your own external Bitcoin address at any time.</li>
              <li>Active network is currently <strong>{wallet?.network}</strong>; test funds hold zero mainnet value.</li>
            </ul>
            <label className="mt-4 flex items-start gap-2 rounded-lg border border-[#D4E2D1] bg-[#F5F8F3] p-3 text-xs font-medium text-[#142218]">
              <input
                type="checkbox"
                checked={consentCheckbox}
                onChange={(e) => setConsentCheckbox(e.target.checked)}
                className="mt-0.5"
              />
              <span>I understand the custody trade-offs and explicitly opt into a FarmFund managed Bitcoin wallet.</span>
            </label>
            <div className="mt-4 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowConsentModal(false)}
                className="rounded-lg border border-[#CBD8C9] px-4 py-2 text-xs font-semibold text-[#314436]"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={busyAction || !consentCheckbox}
                onClick={() => void handleConfirmManagedOptIn()}
                className="rounded-lg bg-[#159B42] px-4 py-2 text-xs font-bold text-white hover:bg-[#116B32] disabled:opacity-50"
              >
                Accept &amp; Create Managed Wallet
              </button>
            </div>
          </div>
        </div>
      )}

      {/* MANAGED WALLET WITHDRAWAL MODAL */}
      {showWithdrawModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <form
            onSubmit={(e) => void handleRequestWithdrawal(e)}
            className="w-full max-w-md rounded-xl border border-[#E2EAE0] bg-white p-6 shadow-xl"
          >
            <h3 className="text-base font-bold text-[#142218]">Withdraw to External Bitcoin Wallet</h3>
            <p className="mt-1 text-xs text-[#4A5D4E]">
              Available: {(wallet?.availableSats || 0).toLocaleString('en-US')} sats
            </p>
            <div className="mt-3 space-y-3">
              <input
                type="text"
                required
                value={withdrawAddr}
                onChange={(e) => setWithdrawAddr(e.target.value)}
                placeholder={`Your external ${wallet?.network || 'testnet'} Bitcoin address`}
                className="w-full rounded-lg border border-[#CBD8C9] px-3 py-2 font-mono text-xs"
              />
              <input
                type="number"
                min={546}
                required
                value={withdrawSats}
                onChange={(e) => setWithdrawSats(e.target.value)}
                placeholder="Amount in sats (min 546)"
                className="w-full rounded-lg border border-[#CBD8C9] px-3 py-2 text-xs tabular-nums"
              />
            </div>
            <div className="mt-4 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowWithdrawModal(false)}
                className="rounded-lg border border-[#CBD8C9] px-4 py-2 text-xs font-semibold text-[#314436]"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={busyAction}
                className="rounded-lg bg-[#159B42] px-4 py-2 text-xs font-bold text-white hover:bg-[#116B32]"
              >
                Submit Withdrawal
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
