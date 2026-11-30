import React, { useMemo, useState } from 'react';
import QRCode from 'qrcode';
import {
  CheckCircle2,
  Flag,
  MapPin,
  Phone,
  PlusCircle,
  QrCode,
  Search,
  ShieldCheck,
  Store,
} from 'lucide-react';
import {
  MERCHANT_CATEGORIES,
  type BitcoinMerchant,
  type MerchantCategory,
  type MerchantPaymentRequest,
  type UserRole,
} from '../types/farmfund';
import { apiJson } from '../utils/apiClient';

interface BitcoinMerchantNetworkProps {
  userId: string;
  role: UserRole;
  merchants: BitcoinMerchant[];
  paymentRequests: MerchantPaymentRequest[];
  onRefresh: () => Promise<void> | void;
}

export const BitcoinMerchantNetwork: React.FC<BitcoinMerchantNetworkProps> = ({
  userId,
  role,
  merchants,
  paymentRequests,
  onRefresh,
}) => {
  const isAdmin = role === 'Admin';
  const [viewMode, setViewMode] = useState<'Directory' | 'Payment Requests' | 'Register Business'>(
    'Directory'
  );
  const [searchTerm, setSearchTerm] = useState('');
  const [categoryFilter, setCategoryFilter] = useState<'All' | MerchantCategory>('All');
  const [verifiedOnly, setVerifiedOnly] = useState(false);

  // Registration Form State
  const [businessName, setBusinessName] = useState('');
  const [category, setCategory] = useState<MerchantCategory>(MERCHANT_CATEGORIES[0]);
  const [location, setLocation] = useState('');
  const [contact, setContact] = useState('');
  const [description, setDescription] = useState('');
  const [bitcoinAddress, setBitcoinAddress] = useState('');
  const [lightningAddress, setLightningAddress] = useState('');

  // Report Modal State
  const [reportTarget, setReportTarget] = useState<BitcoinMerchant | null>(null);
  const [reportReason, setReportReason] = useState('');

  // Payment Request Modal State
  const [payTarget, setPayTarget] = useState<BitcoinMerchant | null>(null);
  const [payAmountNgn, setPayAmountNgn] = useState('12000');
  const [payMemo, setPayMemo] = useState('');
  const [generatedQr, setGeneratedQr] = useState<{
    req: MerchantPaymentRequest;
    qrDataUrl: string;
  } | null>(null);

  const [txHashByReq, setTxHashByReq] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  const filteredMerchants = useMemo(
    () =>
      merchants.filter((m) => {
        if (verifiedOnly && m.verificationStatus !== 'Verified') return false;
        if (categoryFilter !== 'All' && m.category !== categoryFilter) return false;
        const q = searchTerm.trim().toLowerCase();
        if (
          q &&
          !m.businessName.toLowerCase().includes(q) &&
          !m.location.toLowerCase().includes(q) &&
          !m.description.toLowerCase().includes(q)
        ) {
          return false;
        }
        return true;
      }),
    [merchants, verifiedOnly, categoryFilter, searchTerm]
  );

  const handleRegisterMerchant = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setSuccessMsg(null);
    setBusy(true);
    try {
      await apiJson('/api/merchants', {
        method: 'POST',
        body: JSON.stringify({
          businessName,
          category,
          location,
          contact,
          description,
          bitcoinAddress,
          lightningAddress,
        }),
      });
      setBusinessName('');
      setDescription('');
      setBitcoinAddress('');
      setLightningAddress('');
      setSuccessMsg('Business submitted to Bitcoin Merchant Network (Pending Admin Verification).');
      await onRefresh();
      setViewMode('Directory');
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to register merchant.');
    } finally {
      setBusy(false);
    }
  };

  const handleReportMerchant = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!reportTarget) return;
    setBusy(true);
    setErrorMsg(null);
    try {
      await apiJson(`/api/merchants/${encodeURIComponent(reportTarget.merchantId)}/report`, {
        method: 'POST',
        body: JSON.stringify({ reason: reportReason }),
      });
      setReportTarget(null);
      setReportReason('');
      setSuccessMsg('Incorrect info report logged for Administrator review.');
      await onRefresh();
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to submit report.');
    } finally {
      setBusy(false);
    }
  };

  const handleCreatePayRequest = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!payTarget) return;
    setBusy(true);
    setErrorMsg(null);
    try {
      const res = await apiJson<{ paymentRequest: MerchantPaymentRequest }>(
        `/api/merchants/${encodeURIComponent(payTarget.merchantId)}/payment-request`,
        {
          method: 'POST',
          body: JSON.stringify({
            amountNgn: Number(payAmountNgn),
            memo: payMemo,
            paymentMethod: 'onchain',
          }),
        }
      );
      const qrDataUrl = await QRCode.toDataURL(res.paymentRequest.bip21Uri, {
        width: 220,
        margin: 1,
        color: { dark: '#116B32', light: '#FFFFFF' },
      });
      setGeneratedQr({ req: res.paymentRequest, qrDataUrl });
      setPayTarget(null);
      await onRefresh();
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : 'Could not create payment QR.');
    } finally {
      setBusy(false);
    }
  };

  const handleVerifyMerchantPayment = async (requestId: string) => {
    setErrorMsg(null);
    setBusy(true);
    try {
      await apiJson(`/api/merchants/payment-requests/${encodeURIComponent(requestId)}/verify`, {
        method: 'POST',
        body: JSON.stringify({ txHash: (txHashByReq[requestId] || '').trim() }),
      });
      setSuccessMsg('Backend confirmed merchant settlement via Esplora Bitcoin verification.');
      await onRefresh();
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : 'Verification failed.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-[#E2EAE0] bg-white p-5">
        <div>
          <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-[#159B42]">
            <Store className="h-4 w-4" /> Agricultural Bitcoin Merchant Network
          </div>
          <h2 className="mt-1 text-xl font-bold text-[#142218]">
            Local Suppliers, Equipment, Produce Buyers &amp; Agro-Services Accepting Bitcoin
          </h2>
          <p className="mt-0.5 text-xs text-[#4A5D4E]">
            Merchants only show Verified status after Administrator review, and payments require backend blockchain/Lightning confirmation.
          </p>
        </div>

        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => setViewMode('Directory')}
            className={`rounded-lg px-3.5 py-2 text-xs font-semibold ${
              viewMode === 'Directory'
                ? 'bg-[#159B42] text-white'
                : 'bg-[#F5F8F3] text-[#314436]'
            }`}
          >
            Directory ({filteredMerchants.length})
          </button>
          <button
            type="button"
            onClick={() => setViewMode('Payment Requests')}
            className={`rounded-lg px-3.5 py-2 text-xs font-semibold ${
              viewMode === 'Payment Requests'
                ? 'bg-[#159B42] text-white'
                : 'bg-[#F5F8F3] text-[#314436]'
            }`}
          >
            Payment QRs ({paymentRequests.length})
          </button>
          {!isAdmin && (
            <button
              type="button"
              onClick={() => setViewMode('Register Business')}
              className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-semibold ${
                viewMode === 'Register Business'
                  ? 'bg-[#159B42] text-white'
                  : 'bg-[#F5F8F3] text-[#116B32]'
              }`}
            >
              <PlusCircle className="h-3.5 w-3.5" /> Register Agro Business
            </button>
          )}
        </div>
      </div>

      {errorMsg && (
        <div className="rounded-lg border border-red-200 bg-red-50 px-4 py-2.5 text-xs font-semibold text-red-800">
          {errorMsg}
        </div>
      )}
      {successMsg && (
        <div className="rounded-lg border border-[#BBE5C8] bg-[#F2FBF5] px-4 py-2.5 text-xs font-semibold text-[#116B32]">
          {successMsg}
        </div>
      )}

      {/* DIRECTORY VIEW */}
      {viewMode === 'Directory' && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center gap-3 rounded-xl border border-[#E2EAE0] bg-white p-3.5 text-xs">
            <div className="relative flex-1 min-w-[200px]">
              <Search className="absolute left-3 top-2.5 h-4 w-4 text-[#5C7060]" />
              <input
                type="text"
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                placeholder="Search fertilizer, seeds, transport, location..."
                className="w-full rounded-lg border border-[#CBD8C9] bg-[#F5F8F3] py-2 pl-9 pr-3 text-xs"
              />
            </div>
            <select
              value={categoryFilter}
              onChange={(e) => setCategoryFilter(e.target.value as 'All' | MerchantCategory)}
              className="rounded-lg border border-[#CBD8C9] bg-white px-3 py-2 text-xs"
            >
              <option value="All">All 8 Merchant Categories</option>
              {MERCHANT_CATEGORIES.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
            <label className="flex items-center gap-1.5 font-semibold text-[#314436]">
              <input
                type="checkbox"
                checked={verifiedOnly}
                onChange={(e) => setVerifiedOnly(e.target.checked)}
                className="accent-[#159B42]"
              />
              Verified Only
            </label>
          </div>

          {filteredMerchants.length === 0 ? (
            <div className="rounded-xl border border-[#E2EAE0] bg-white p-10 text-center text-xs text-[#4A5D4E]">
              <Store className="mx-auto mb-2 h-8 w-8 text-[#159B42]" />
              <div className="font-bold text-[#142218]">No merchants registered in this filter yet</div>
              <p className="mt-1">
                Seed suppliers, fertilizer dealers, equipment providers, and transporters can register above to accept Bitcoin.
              </p>
            </div>
          ) : (
            <div className="grid gap-4 md:grid-cols-2">
              {filteredMerchants.map((m) => (
                <div key={m.merchantId} className="rounded-xl border border-[#E2EAE0] bg-white p-4 text-xs">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <div className="text-[11px] font-bold uppercase tracking-wider text-[#159B42]">
                        {m.category}
                      </div>
                      <h3 className="mt-0.5 text-base font-bold text-[#142218]">{m.businessName}</h3>
                    </div>
                    <span
                      className={`inline-flex items-center gap-1 rounded border px-2 py-0.5 text-[11px] font-bold ${
                        m.verificationStatus === 'Verified'
                          ? 'border-[#BBE5C8] bg-[#F2FBF5] text-[#116B32]'
                          : 'border-amber-200 bg-amber-50 text-amber-800'
                      }`}
                    >
                      {m.verificationStatus === 'Verified' && <ShieldCheck className="h-3 w-3" />}
                      {m.verificationStatus}
                    </span>
                  </div>

                  <p className="mt-2 text-[#4A5D4E]">{m.description}</p>
                  <div className="mt-3 space-y-1 text-[#314436]">
                    <div className="flex items-center gap-1.5">
                      <MapPin className="h-3.5 w-3.5 text-[#5C7060]" /> {m.location}
                    </div>
                    <div className="flex items-center gap-1.5">
                      <Phone className="h-3.5 w-3.5 text-[#5C7060]" /> {m.contact}
                    </div>
                    <div className="truncate font-mono text-[11px] text-[#5C7060]">
                      BTC: {m.bitcoinAddress}
                    </div>
                  </div>

                  <div className="mt-4 flex flex-wrap gap-2 border-t border-[#E2EAE0] pt-3">
                    {!isAdmin && (
                      <button
                        type="button"
                        onClick={() => setPayTarget(m)}
                        className="inline-flex items-center gap-1 rounded-lg bg-[#159B42] px-3 py-1.5 font-bold text-white hover:bg-[#116B32]"
                      >
                        <QrCode className="h-3.5 w-3.5" /> Generate Payment QR
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => setReportTarget(m)}
                      className="inline-flex items-center gap-1 rounded-lg border border-[#CBD8C9] px-3 py-1.5 font-semibold text-[#4A5D4E] hover:bg-[#F5F8F3]"
                    >
                      <Flag className="h-3.5 w-3.5" /> Report Incorrect Info
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* PAYMENT REQUESTS VERIFICATION VIEW */}
      {viewMode === 'Payment Requests' && (
        <div className="space-y-3">
          {paymentRequests.length === 0 ? (
            <div className="rounded-xl border border-[#E2EAE0] bg-white p-8 text-center text-xs text-[#4A5D4E]">
              No merchant payment QR requests generated yet.
            </div>
          ) : (
            paymentRequests.map((req) => (
              <div key={req.requestId} className="rounded-xl border border-[#E2EAE0] bg-white p-4 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div className="font-bold text-[#142218]">
                      {req.merchantName} · #{req.requestId.slice(-6)}
                    </div>
                    <div className="text-[#4A5D4E]">
                      {req.memo || 'Agricultural supply payment'} · {new Date(req.createdAt).toLocaleString()}
                    </div>
                  </div>
                  <div className="text-right tabular-nums">
                    <div className="font-bold text-[#116B32]">
                      {req.amountSats.toLocaleString('en-US')} sats (₦{req.amountNgnReference.toLocaleString('en-NG')})
                    </div>
                    <div className="font-semibold text-[#314436]">
                      {req.verifiedByBackend ? (
                        <span className="inline-flex items-center gap-1 text-[#159B42]">
                          <CheckCircle2 className="h-3.5 w-3.5" /> Verified Paid by Backend
                        </span>
                      ) : (
                        `Awaiting Backend Verification (${req.paymentStatus})`
                      )}
                    </div>
                  </div>
                </div>

                {!req.verifiedByBackend && (
                  <div className="mt-3 flex flex-wrap gap-2 rounded-lg border border-[#E2EAE0] bg-[#F5F8F3] p-3">
                    <input
                      type="text"
                      value={txHashByReq[req.requestId] || ''}
                      onChange={(e) =>
                        setTxHashByReq((prev) => ({ ...prev, [req.requestId]: e.target.value }))
                      }
                      placeholder="Paste 64-hex Bitcoin txid for strict Esplora settlement check"
                      className="flex-1 rounded-lg border border-[#CBD8C9] bg-white px-3 py-1.5 font-mono text-xs"
                    />
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleVerifyMerchantPayment(req.requestId)}
                      className="rounded-lg bg-[#159B42] px-3 py-1.5 font-bold text-white"
                    >
                      Verify Payment on Chain
                    </button>
                  </div>
                )}
              </div>
            ))
          )}
        </div>
      )}

      {/* REGISTER BUSINESS VIEW */}
      {viewMode === 'Register Business' && !isAdmin && (
        <form
          onSubmit={(e) => void handleRegisterMerchant(e)}
          className="space-y-4 rounded-xl border border-[#E2EAE0] bg-white p-5 text-xs"
        >
          <h3 className="text-sm font-bold text-[#142218]">Register Your Agricultural Business for Bitcoin Payments</h3>
          <div className="grid gap-3 sm:grid-cols-2">
            <input
              type="text"
              required
              value={businessName}
              onChange={(e) => setBusinessName(e.target.value)}
              placeholder="Business / Cooperative Name"
              className="rounded-lg border border-[#CBD8C9] px-3 py-2"
            />
            <select
              value={category}
              onChange={(e) => setCategory(e.target.value as MerchantCategory)}
              className="rounded-lg border border-[#CBD8C9] px-3 py-2"
            >
              {MERCHANT_CATEGORIES.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
            <input
              type="text"
              required
              value={location}
              onChange={(e) => setLocation(e.target.value)}
              placeholder="Town, LGA, State (e.g. Iseyin, Oyo State)"
              className="rounded-lg border border-[#CBD8C9] px-3 py-2"
            />
            <input
              type="text"
              required
              value={contact}
              onChange={(e) => setContact(e.target.value)}
              placeholder="Phone or WhatsApp contact"
              className="rounded-lg border border-[#CBD8C9] px-3 py-2"
            />
            <input
              type="text"
              required
              value={bitcoinAddress}
              onChange={(e) => setBitcoinAddress(e.target.value)}
              placeholder="Public Bitcoin Address (tb1q... or bc1q...)"
              className="rounded-lg border border-[#CBD8C9] px-3 py-2 font-mono"
            />
            <input
              type="text"
              value={lightningAddress}
              onChange={(e) => setLightningAddress(e.target.value)}
              placeholder="Optional Lightning Address (e.g. shop@getalby.com)"
              className="rounded-lg border border-[#CBD8C9] px-3 py-2"
            />
          </div>
          <textarea
            rows={3}
            required
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="Describe seeds, fertilizers, tools, transport, or farm goods available..."
            className="w-full rounded-lg border border-[#CBD8C9] px-3 py-2"
          />
          <button
            type="submit"
            disabled={busy}
            className="rounded-lg bg-[#159B42] px-5 py-2.5 font-bold text-white hover:bg-[#116B32]"
          >
            Submit Merchant for Verification
          </button>
        </form>
      )}

      {/* PAYMENT REQUEST COMPOSER MODAL */}
      {payTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <form
            onSubmit={(e) => void handleCreatePayRequest(e)}
            className="w-full max-w-md rounded-xl border border-[#E2EAE0] bg-white p-6 text-xs shadow-xl"
          >
            <h3 className="text-base font-bold text-[#142218]">
              Pay {payTarget.businessName} via Bitcoin
            </h3>
            <div className="mt-3 space-y-3">
              <div>
                <label className="font-semibold text-[#314436]">Purchase Amount (₦ NGN Reference)</label>
                <input
                  type="number"
                  min={100}
                  required
                  value={payAmountNgn}
                  onChange={(e) => setPayAmountNgn(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-[#CBD8C9] px-3 py-2 tabular-nums"
                />
              </div>
              <input
                type="text"
                value={payMemo}
                onChange={(e) => setPayMemo(e.target.value)}
                placeholder="Items note (e.g. 2 bags NPK Fertilizer)"
                className="w-full rounded-lg border border-[#CBD8C9] px-3 py-2"
              />
            </div>
            <div className="mt-4 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setPayTarget(null)}
                className="rounded-lg border border-[#CBD8C9] px-4 py-2 font-semibold"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={busy}
                className="rounded-lg bg-[#159B42] px-4 py-2 font-bold text-white"
              >
                Generate BIP21 QR
              </button>
            </div>
          </form>
        </div>
      )}

      {/* QR DISPLAY MODAL */}
      {generatedQr && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div className="w-full max-w-md rounded-xl border border-[#E2EAE0] bg-white p-6 text-center text-xs shadow-xl">
            <h3 className="text-base font-bold text-[#142218]">
              Scan to Pay {generatedQr.req.merchantName}
            </h3>
            <div className="mt-2 text-sm font-bold text-[#116B32] tabular-nums">
              {generatedQr.req.amountSats.toLocaleString('en-US')} sats (₦
              {generatedQr.req.amountNgnReference.toLocaleString('en-NG')})
            </div>
            <img
              src={generatedQr.qrDataUrl}
              alt="Merchant BIP21 QR"
              className="mx-auto mt-3 h-48 w-48 rounded-lg border border-[#E2EAE0] p-2"
            />
            <div className="mt-2 break-all rounded bg-[#F5F8F3] p-2 font-mono text-[11px]">
              {generatedQr.req.bip21Uri}
            </div>
            <button
              type="button"
              onClick={() => {
                setGeneratedQr(null);
                setViewMode('Payment Requests');
              }}
              className="mt-4 w-full rounded-lg bg-[#159B42] px-4 py-2 font-bold text-white"
            >
              View in Payment Requests
            </button>
          </div>
        </div>
      )}

      {/* REPORT MERCHANT MODAL */}
      {reportTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <form
            onSubmit={(e) => void handleReportMerchant(e)}
            className="w-full max-w-md rounded-xl border border-[#E2EAE0] bg-white p-6 text-xs shadow-xl"
          >
            <h3 className="text-base font-bold text-[#142218]">
              Report Inaccurate Info: {reportTarget.businessName}
            </h3>
            <textarea
              rows={3}
              required
              value={reportReason}
              onChange={(e) => setReportReason(e.target.value)}
              placeholder="Explain incorrect Bitcoin address, closed shop, or wrong contact..."
              className="mt-3 w-full rounded-lg border border-[#CBD8C9] px-3 py-2"
            />
            <div className="mt-4 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setReportTarget(null)}
                className="rounded-lg border border-[#CBD8C9] px-4 py-2 font-semibold"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={busy}
                className="rounded-lg bg-red-700 px-4 py-2 font-bold text-white"
              >
                Submit Report
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
