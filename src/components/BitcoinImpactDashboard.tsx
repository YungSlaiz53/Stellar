import React, { useCallback, useEffect, useState } from 'react';
import {
  BarChart3,
  BookOpen,
  Download,
  Filter,
  RefreshCw,
  ShieldAlert,
  Sprout,
  Users,
} from 'lucide-react';
import type { CommunityImpactSummary } from '../utils/bitcoinLogic';
import { apiFetch, apiJson } from '../utils/apiClient';

export const BitcoinImpactDashboard: React.FC = () => {
  const [summary, setSummary] = useState<CommunityImpactSummary | null>(null);
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [community, setCommunity] = useState('');
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const loadOverview = useCallback(async () => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const qs = new URLSearchParams();
      if (dateFrom) qs.set('dateFrom', dateFrom);
      if (dateTo) qs.set('dateTo', dateTo);
      if (community.trim()) qs.set('community', community.trim());
      const res = await apiJson<{ summary: CommunityImpactSummary }>(
        `/api/impact/overview?${qs.toString()}`
      );
      setSummary(res.summary);
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to load Community Impact report.');
    } finally {
      setLoading(false);
    }
  }, [dateFrom, dateTo, community]);

  useEffect(() => {
    void loadOverview();
  }, [loadOverview]);

  const handleExportCsv = async () => {
    try {
      const qs = new URLSearchParams();
      if (dateFrom) qs.set('dateFrom', dateFrom);
      if (dateTo) qs.set('dateTo', dateTo);
      if (community.trim()) qs.set('community', community.trim());
      const res = await apiFetch(`/api/impact/export.csv?${qs.toString()}`);
      if (!res.ok) throw new Error('CSV export denied');
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'farmfund-bitcoin-impact-report.csv';
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : 'CSV export failed.');
    }
  };

  return (
    <div className="space-y-5">
      {/* Header + CSV Export */}
      <div className="rounded-xl border border-[#E2EAE0] bg-white p-5">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-[#159B42]">
              <BarChart3 className="h-4 w-4" /> Real-World Bitcoin Impact Reporting (Admin Only)
            </div>
            <h2 className="mt-1 text-xl font-bold text-[#142218]">
              Agricultural Bitcoin Education, Adoption &amp; Circular Economy Metrics
            </h2>
            <p className="mt-1 text-xs text-[#4A5D4E]">
              Measures real community adoption strictly from verified data. Wallet provisioning counts and testnet transactions are strictly excluded from economic adoption totals.
            </p>
          </div>

          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => void loadOverview()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[#D4E2D1] bg-white px-3 py-2 text-xs font-semibold text-[#116B32]"
            >
              <RefreshCw className="h-3.5 w-3.5" /> Refresh
            </button>
            <button
              type="button"
              onClick={() => void handleExportCsv()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#159B42] px-3.5 py-2 text-xs font-bold text-white hover:bg-[#116B32]"
            >
              <Download className="h-3.5 w-3.5" /> Export Impact CSV
            </button>
          </div>
        </div>

        {/* Filters */}
        <div className="mt-4 flex flex-wrap items-end gap-3 border-t border-[#E2EAE0] pt-4 text-xs">
          <div>
            <label className="block font-semibold text-[#314436]">Date From</label>
            <input
              type="date"
              value={dateFrom}
              onChange={(e) => setDateFrom(e.target.value)}
              className="mt-1 rounded-lg border border-[#CBD8C9] px-3 py-1.5"
            />
          </div>
          <div>
            <label className="block font-semibold text-[#314436]">Date To</label>
            <input
              type="date"
              value={dateTo}
              onChange={(e) => setDateTo(e.target.value)}
              className="mt-1 rounded-lg border border-[#CBD8C9] px-3 py-1.5"
            />
          </div>
          <div className="min-w-[180px] flex-1">
            <label className="block font-semibold text-[#314436]">Community / State Filter</label>
            <input
              type="text"
              value={community}
              onChange={(e) => setCommunity(e.target.value)}
              placeholder="e.g. Oyo State, Iseyin..."
              className="mt-1 w-full rounded-lg border border-[#CBD8C9] px-3 py-1.5"
            />
          </div>
          <button
            type="button"
            onClick={() => void loadOverview()}
            className="inline-flex items-center gap-1.5 rounded-lg bg-[#142218] px-4 py-2 text-xs font-semibold text-white"
          >
            <Filter className="h-3.5 w-3.5" /> Apply Filters
          </button>
        </div>
      </div>

      {errorMsg && (
        <div className="rounded-lg border border-red-200 bg-red-50 px-4 py-2.5 text-xs font-semibold text-red-800">
          {errorMsg}
        </div>
      )}

      {loading && !summary ? (
        <div className="rounded-xl border border-[#E2EAE0] bg-white p-8 text-center text-xs text-[#4A5D4E]">
          Aggregating verified impact records...
        </div>
      ) : summary ? (
        <>
          {/* Integrity Notice */}
          <div className="flex items-center justify-between gap-3 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-xs text-amber-900">
            <div className="flex items-center gap-2 font-semibold">
              <ShieldAlert className="h-4 w-4 shrink-0" />
              <span>
                Audit Integrity Filter Active: Testnet, Signet, and simulated practice transactions are excluded from real-world mainnet economic totals.
              </span>
            </div>
            <span className="font-bold tabular-nums">
              Excluded Testnet/Sim TXs: {summary.excludedTestnetOrSimulatedCount}
            </span>
          </div>

          {/* 1. Education Metrics */}
          <div className="rounded-xl border border-[#E2EAE0] bg-white p-5">
            <h3 className="flex items-center gap-2 text-sm font-bold text-[#142218]">
              <BookOpen className="h-4 w-4 text-[#159B42]" /> 1. Bitcoin Academy &amp; Practical Literacy
            </h3>
            <div className="mt-3 grid grid-cols-2 gap-3 lg:grid-cols-4">
              <MetricBox
                label="Unique Users Enrolled"
                value={summary.education.enrolledUniqueUsers}
                target={50}
              />
              <MetricBox
                label="Total Lessons Completed"
                value={summary.education.lessonsCompletedCount}
                target={200}
              />
              <MetricBox
                label="Wallet Safety Graduates"
                value={summary.education.walletSafetyCompletedUsers}
                target={40}
              />
              <MetricBox
                label="Payment Quiz Passed"
                value={summary.education.paymentProcedureUnderstoodUsers}
                target={40}
              />
            </div>
          </div>

          {/* 2. Real-World Bitcoin Adoption */}
          <div className="rounded-xl border border-[#E2EAE0] bg-white p-5">
            <h3 className="flex items-center gap-2 text-sm font-bold text-[#142218]">
              <Users className="h-4 w-4 text-[#159B42]" /> 2. Real-World Mainnet Bitcoin Adoption
            </h3>
            <div className="mt-3 grid grid-cols-2 gap-3 lg:grid-cols-5">
              <MetricBox
                label="Connected Wallet Users"
                value={summary.adoption.activeConnectedWalletUsers}
                target={50}
              />
              <MetricBox
                label="Unique Real BTC Recipients"
                value={summary.adoption.uniqueUsersReceivedBtcReal}
                target={30}
              />
              <MetricBox
                label="Unique Real BTC Senders"
                value={summary.adoption.uniqueUsersSentBtcReal}
                target={25}
              />
              <MetricBox
                label="Repeat Participants (>=2)"
                value={summary.adoption.repeatEconomicParticipants}
                target={15}
              />
              <MetricBox
                label="Confirmed Mainnet TXs"
                value={summary.adoption.totalRealTransactionsCount}
                target={100}
              />
            </div>
          </div>

          {/* 3. Agricultural Circular Economy */}
          <div className="rounded-xl border border-[#E2EAE0] bg-white p-5">
            <h3 className="flex items-center gap-2 text-sm font-bold text-[#142218]">
              <Sprout className="h-4 w-4 text-[#159B42]" /> 3. Circular Agricultural Economy Volume
            </h3>
            <div className="mt-3 grid grid-cols-2 gap-3 lg:grid-cols-4">
              <MetricBox
                label="Farmers Receiving BTC"
                value={summary.agriculturalEconomy.farmersReceivingBtcCount}
                target={20}
              />
              <MetricBox
                label="Workers Paid Wages (BTC)"
                value={summary.agriculturalEconomy.workersReceivingBtcWagesCount}
                target={30}
              />
              <MetricBox
                label="Verified BTC Merchants"
                value={summary.agriculturalEconomy.verifiedMerchantsCount}
                target={20}
              />
              <MetricBox
                label="Completed Produce Orders"
                value={summary.agriculturalEconomy.completedBuyerOrdersCount}
                target={40}
              />
            </div>
            <div className="mt-3 rounded-lg border border-[#D4E2D1] bg-[#F5F8F3] p-3 text-xs font-bold text-[#116B32] tabular-nums">
              Total Verified Mainnet Agricultural Volume:{' '}
              {summary.agriculturalEconomy.totalVerifiedEconomicSats.toLocaleString('en-US')} sats · Est. ₦
              {summary.agriculturalEconomy.totalVerifiedEconomicNgnReference.toLocaleString('en-NG')}
            </div>
          </div>
        </>
      ) : null}
    </div>
  );
};

const MetricBox: React.FC<{ label: string; value: number; target: number }> = ({
  label,
  value,
  target,
}) => {
  const pct = Math.min(100, Math.round((value / Math.max(1, target)) * 100));
  return (
    <div className="rounded-lg border border-[#E2EAE0] bg-[#F5F8F3] p-3">
      <div className="text-[11px] font-semibold text-[#5C7060]">{label}</div>
      <div className="mt-1 flex items-baseline justify-between tabular-nums">
        <span className="text-xl font-bold text-[#142218]">{value}</span>
        <span className="text-[11px] text-[#5C7060]">Target: {target}</span>
      </div>
      <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-[#D4E2D1]">
        <div className="h-full bg-[#159B42]" style={{ width: `${pct}%` }} />
      </div>
    </div>
  );
};
