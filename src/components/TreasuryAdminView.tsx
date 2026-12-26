import React, { useMemo, useRef, useState } from 'react';
import { flexRender } from '@tanstack/react-table';
import {
  legacyCreateColumnHelper as createColumnHelper,
  getCoreRowModel,
  useLegacyTable as useReactTable,
  type LegacyColumnDef,
} from '@tanstack/react-table/legacy';
import { useVirtualizer } from '@tanstack/react-virtual';
import dayjs from 'dayjs';
import {
  BarChart,
  Bar,
  XAxis,
  YAxis,
  Tooltip,
  ResponsiveContainer,
  CartesianGrid,
} from 'recharts';
import { CheckCircle2, XCircle, ShieldAlert, RefreshCw, FileText, Store, Package, Users, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { formatKsh, PLATFORM_CAP_KSH, toDecimal } from '../lib/money';
import {
  adminDeleteShop,
  adminModerateProduct,
  adminResolveEscrowFundDispute,
  adminResolveOrderDispute,
  adminReviewProvider,
  adminSetShopStatus,
  adminSetUserStatus,
} from '../lib/malipoEngine';
import { DisputeDossierModal } from './DisputeDossierModal';
import type {
  AuditLog,
  DisputeCase,
  EscrowProvider,
  EscrowTransaction,
  LedgerTransaction,
  Order,
  PlatformMonetaryState,
  Product,
  Shop,
  UserProfile,
} from '../types/malipo';

interface Props {
  isAdmin: boolean;
  profile: UserProfile | null;
  monetary: PlatformMonetaryState | null;
  providers: EscrowProvider[];
  allShops?: Shop[];
  allProducts?: Product[];
  allUsers?: UserProfile[];
  orders: Order[];
  disputes: DisputeCase[];
  escrowTxs: EscrowTransaction[];
  transactions: LedgerTransaction[];
  auditLogs: AuditLog[];
  usersCount: number;
  productsCount: number;
}

const auditColHelper = createColumnHelper<AuditLog>();

export const TreasuryAdminView: React.FC<Props> = ({
  isAdmin,
  profile,
  monetary,
  providers,
  allShops = [],
  allProducts = [],
  allUsers = [],
  orders,
  disputes,
  escrowTxs,
  transactions,
  auditLogs,
  usersCount,
  productsCount,
}) => {
  const [resolutionNotes, setResolutionNotes] = useState<Record<string, string>>({});
  const [reconciliationReport, setReconciliationReport] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [activeDispute, setActiveDispute] = useState<DisputeCase | null>(null);
  const [disputeFilter, setDisputeFilter] = useState<string>('ALL');
  const [auditSearch, setAuditSearch] = useState('');
  const auditScrollRef = useRef<HTMLDivElement | null>(null);

  const chartData = useMemo(() => {
    const mkt = monetary?.marketplaceFeeRevenueKsh || 0;
    const reg = monetary?.providerRegRevenueKsh || 0;
    const inc = monetary?.platformIncentivesUsedKsh || 0;
    return [
      { name: '1% Marketplace Fees', ksh: mkt },
      { name: 'Provider Reg Fees', ksh: reg },
      { name: 'Platform 10% Incentives', ksh: inc },
    ];
  }, [monetary]);

  const capUsedPercent = useMemo(() => {
    if (!monetary) return '0.000000';
    return toDecimal(monetary.totalInPlatformKsh)
      .div(PLATFORM_CAP_KSH)
      .times(100)
      .toFixed(6);
  }, [monetary]);

  const pendingProviders = providers.filter((p) => p.status === 'PENDING_APPROVAL');
  const disputedOrders = orders.filter((o) => o.status === 'DISPUTED' || o.status === 'UNDER_REVIEW');
  const disputedEscrows = escrowTxs.filter((e) => e.status === 'DISPUTED');

  const filteredDisputes = useMemo(() => {
    const sorted = [...disputes].sort((a, b) =>
      String(b.updatedAt || b.createdAt).localeCompare(String(a.updatedAt || a.createdAt))
    );
    if (disputeFilter === 'ALL') return sorted;
    return sorted.filter((d) => d.status === disputeFilter);
  }, [disputes, disputeFilter]);

  const filteredAuditLogs = useMemo(() => {
    const q = auditSearch.trim().toLowerCase();
    if (!q) return auditLogs;
    return auditLogs.filter(
      (l) =>
        (l.actorLabel || l.actorUid).toLowerCase().includes(q) ||
        l.action.toLowerCase().includes(q) ||
        (l.orderId || '').toLowerCase().includes(q) ||
        (l.escrowId || '').toLowerCase().includes(q) ||
        (l.summary || '').toLowerCase().includes(q)
    );
  }, [auditLogs, auditSearch]);

  const auditColumns = useMemo(
    () => [
      auditColHelper.accessor('createdAt', {
        header: 'Timestamp',
        cell: (info) => (
          <span className="font-mono-num text-slate-500">
            {info.getValue() ? dayjs(info.getValue()).format('DD MMM HH:mm:ss') : '—'}
          </span>
        ),
      }),
      auditColHelper.display({
        id: 'user',
        header: 'User',
        cell: (info) => (
          <span className="font-medium text-slate-900">
            {info.row.original.actorLabel || info.row.original.actorUid}
          </span>
        ),
      }),
      auditColHelper.accessor('action', {
        header: 'Action',
        cell: (info) => (
          <span className="font-mono-num text-slate-800">{info.getValue()}</span>
        ),
      }),
      auditColHelper.display({
        id: 'transition',
        header: 'Status Change',
        cell: (info) => {
          const prev = info.row.original.previousStatus || '—';
          const next = info.row.original.newStatus || '—';
          return (
            <span className="font-mono-num text-slate-600">
              {prev} → {next}
            </span>
          );
        },
      }),
      auditColHelper.accessor('orderId', {
        header: 'Order ID',
        cell: (info) => (
          <span className="font-mono-num text-slate-600">{info.getValue() || '—'}</span>
        ),
      }),
      auditColHelper.accessor('escrowId', {
        header: 'Escrow ID',
        cell: (info) => (
          <span className="font-mono-num text-slate-600">{info.getValue() || '—'}</span>
        ),
      }),
      auditColHelper.accessor('device', {
        header: 'Device',
        cell: (info) => (
          <span className="text-slate-500 max-w-[140px] truncate block">
            {info.getValue() || 'Web Browser'}
          </span>
        ),
      }),
      auditColHelper.accessor('ip', {
        header: 'IP',
        cell: (info) => (
          <span className="font-mono-num text-slate-500">{info.getValue() || '—'}</span>
        ),
      }),
      auditColHelper.accessor('summary', {
        header: 'Summary',
        cell: (info) => (
          <span className="text-slate-600 max-w-[260px] truncate block" title={info.getValue()}>
            {info.getValue()}
          </span>
        ),
      }),
    ],
    []
  );

  const auditTable = useReactTable({
    data: filteredAuditLogs,
    columns: auditColumns as LegacyColumnDef<AuditLog, unknown>[],
    getCoreRowModel: getCoreRowModel(),
  });

  const auditRows = auditTable.getRowModel().rows;
  const auditVirtualizer = useVirtualizer({
    count: auditRows.length,
    getScrollElement: () => auditScrollRef.current,
    estimateSize: () => 40,
    overscan: 8,
  });

  const runReconciliationCheck = () => {
    if (!monetary) return;
    const sumBuckets =
      (monetary.totalInWalletsKsh || 0) +
      (monetary.totalMarketplaceEscrowKsh || 0) +
      (monetary.totalProviderCollateralKsh || 0) +
      (monetary.totalTreasuryKsh || 0);
    const diff = Math.abs((monetary.totalInPlatformKsh || 0) - sumBuckets);
    setReconciliationReport(
      diff <= 1
        ? `Balanced · Total Platform KSH (${formatKsh(monetary.totalInPlatformKsh)}) matches bucket sum (${formatKsh(sumBuckets)}).`
        : `Variance detected: ${formatKsh(diff)} between global total and ledger buckets.`
    );
    toast.success('Centralized ledger reconciliation completed');
  };

  const handleProviderDecision = async (providerUid: string, approve: boolean) => {
    if (!profile) return;
    setBusyId(providerUid);
    try {
      const txCode = await adminReviewProvider(profile.uid, profile.fullName, providerUid, approve);
      toast.success(
        approve
          ? `Provider approved (${txCode})`
          : `Provider rejected and KSH 10,000 refunded (${txCode})`
      );
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Action failed');
    } finally {
      setBusyId(null);
    }
  };

  const handleOrderDispute = async (
    orderId: string,
    outcome: 'BUYER_WINS' | 'SELLER_WINS' | 'SPLIT'
  ) => {
    if (!profile) return;
    setBusyId(orderId);
    try {
      const note = resolutionNotes[orderId] || `Resolved by Admin (${outcome})`;
      const txCode = await adminResolveOrderDispute({
        adminUid: profile.uid,
        adminLabel: profile.fullName,
        orderId,
        outcome,
        buyerSplitPercent: 50,
        note,
      });
      toast.success(`Order dispute resolved (${txCode})`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to resolve order dispute');
    } finally {
      setBusyId(null);
    }
  };

  const handleEscrowDispute = async (escrowTxId: string, winner: 'USER' | 'PROVIDER') => {
    if (!profile) return;
    setBusyId(escrowTxId);
    try {
      const note = resolutionNotes[escrowTxId] || `Awarded to ${winner}`;
      const txCode = await adminResolveEscrowFundDispute({
        adminUid: profile.uid,
        adminLabel: profile.fullName,
        escrowTxId,
        winner,
        note,
      });
      toast.success(`FloatLink escrow dispute resolved (${txCode})`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to resolve dispute');
    } finally {
      setBusyId(null);
    }
  };

  const handleShopStatus = async (shop: Shop, nextStatus: 'ACTIVE' | 'SUSPENDED') => {
    if (!profile) return;
    setBusyId(shop.id);
    try {
      await adminSetShopStatus(profile.uid, profile.fullName, shop.id, nextStatus);
      toast.success(`Shop "${shop.name}" set to ${nextStatus}`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to update shop status');
    } finally {
      setBusyId(null);
    }
  };

  const handleDeleteShop = async (shop: Shop) => {
    if (!profile) return;
    setBusyId(shop.id);
    try {
      await adminDeleteShop(profile.uid, profile.fullName, shop.id);
      toast.success(`Shop "${shop.name}" removed`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to delete shop');
    } finally {
      setBusyId(null);
    }
  };

  const handleModerateProduct = async (product: Product, action: 'SUSPEND' | 'RESTORE' | 'DELETE') => {
    if (!profile) return;
    setBusyId(product.id);
    try {
      await adminModerateProduct(profile.uid, profile.fullName, product.id, action);
      toast.success(`Product "${product.name}" ${action.toLowerCase()}ed`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to moderate product');
    } finally {
      setBusyId(null);
    }
  };

  const handleUserStatus = async (user: UserProfile, nextStatus: 'ACTIVE' | 'SUSPENDED') => {
    if (!profile) return;
    setBusyId(user.uid);
    try {
      await adminSetUserStatus(profile.uid, profile.fullName, user.uid, nextStatus);
      toast.success(`User "${user.fullName}" set to ${nextStatus}`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to update user status');
    } finally {
      setBusyId(null);
    }
  };

  const liveActiveDispute = activeDispute
    ? disputes.find((d) => d.id === activeDispute.id) || activeDispute
    : null;

  return (
    <div className="space-y-8">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold text-slate-900">Treasury & Platform Accounting</h1>
          <p className="text-sm text-slate-500">
            1% Marketplace Fee + KSH 5,000 Provider Registration Revenue · Hard Cap: KSH 1,000,000,000,000
          </p>
        </div>
        <button
          type="button"
          onClick={runReconciliationCheck}
          className="px-4 py-2 text-xs font-medium bg-slate-900 text-white rounded-lg hover:bg-slate-800 inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
        >
          <RefreshCw className="w-3.5 h-3.5" />
          <span>Run Ledger Reconciliation</span>
        </button>
      </div>

      {reconciliationReport && (
        <div className="bg-emerald-50 border border-emerald-200 rounded-xl p-4 text-xs text-emerald-900 font-medium">
          {reconciliationReport}
        </div>
      )}

      {/* Monetary Cap & Treasury KPIs */}
      <div className="grid grid-cols-2 lg:grid-cols-5 gap-4">
        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <p className="text-xs text-slate-500">Treasury Revenue</p>
          <p className="mt-1.5 text-xl font-semibold font-mono-num text-emerald-700">
            {formatKsh(monetary?.totalTreasuryKsh || 0)}
          </p>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <p className="text-xs text-slate-500">In User Wallets</p>
          <p className="mt-1.5 text-xl font-semibold font-mono-num text-slate-900">
            {formatKsh(monetary?.totalInWalletsKsh || 0)}
          </p>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <p className="text-xs text-slate-500">Marketplace Escrow</p>
          <p className="mt-1.5 text-xl font-semibold font-mono-num text-slate-900">
            {formatKsh(monetary?.totalMarketplaceEscrowKsh || 0)}
          </p>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <p className="text-xs text-slate-500">Provider Collateral</p>
          <p className="mt-1.5 text-xl font-semibold font-mono-num text-slate-900">
            {formatKsh(monetary?.totalProviderCollateralKsh || 0)}
          </p>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <p className="text-xs text-slate-500">1T Cap Utilization</p>
          <p className="mt-1.5 text-xl font-semibold font-mono-num text-slate-900">{capUsedPercent}%</p>
          <p className="text-[11px] text-slate-500 font-mono-num">
            {formatKsh(monetary?.totalInPlatformKsh || 0)}
          </p>
        </div>
      </div>

      {/* Chart + Platform Metrics */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <div className="lg:col-span-7 bg-white border border-slate-200 rounded-xl p-6">
          <h2 className="text-base font-semibold text-slate-900 mb-4">Treasury Revenue & Platform Contributions (KSH)</h2>
          <div className="h-64 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={chartData}>
                <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" />
                <XAxis dataKey="name" tick={{ fontSize: 12 }} />
                <YAxis tick={{ fontSize: 12 }} />
                <Tooltip />
                <Bar dataKey="ksh" fill="#047857" radius={[6, 6, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>

        <div className="lg:col-span-5 bg-white border border-slate-200 rounded-xl p-6 space-y-4">
          <h2 className="text-base font-semibold text-slate-900">System Accounting Summary</h2>
          <div className="space-y-3 text-sm">
            <div className="flex justify-between py-2 border-b border-slate-100">
              <span className="text-slate-600">1% Marketplace Settlement Fees</span>
              <span className="font-mono-num font-semibold">{formatKsh(monetary?.marketplaceFeeRevenueKsh || 0)}</span>
            </div>
            <div className="flex justify-between py-2 border-b border-slate-100">
              <span className="text-slate-600">KSH 5,000 Provider Reg Fees</span>
              <span className="font-mono-num font-semibold">{formatKsh(monetary?.providerRegRevenueKsh || 0)}</span>
            </div>
            <div className="flex justify-between py-2 border-b border-slate-100">
              <span className="text-slate-600">Platform 10% Collateral Incentives</span>
              <span className="font-mono-num font-semibold">{formatKsh(monetary?.platformIncentivesUsedKsh || 0)}</span>
            </div>
            <div className="flex justify-between py-2 border-b border-slate-100">
              <span className="text-slate-600">Ledger Transactions / Products / Accounts</span>
              <span className="font-mono-num font-semibold">
                {transactions.length} · {productsCount} · {usersCount}
              </span>
            </div>
          </div>
        </div>
      </div>

      {/* Admin Governance Section */}
      {isAdmin && (
        <div className="space-y-6 pt-4 border-t border-slate-200">
          <h2 className="text-xl font-semibold text-slate-900">Administrator Governance & Disputes</h2>

          {/* Pending Escrow Providers */}
          <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
            <h3 className="text-base font-semibold text-slate-900">
              Pending Escrow Provider Applications ({pendingProviders.length})
            </h3>
            {pendingProviders.length === 0 ? (
              <p className="text-xs text-slate-500">No provider applications awaiting review.</p>
            ) : (
              <div className="divide-y divide-slate-100">
                {pendingProviders.map((p) => (
                  <div key={p.uid} className="py-3 flex flex-wrap items-center justify-between gap-4 text-sm">
                    <div>
                      <p className="font-semibold text-slate-900">{p.businessName}</p>
                      <p className="text-xs text-slate-500 font-mono-num">
                        {p.userId} · Fee Paid {formatKsh(p.registrationFeeKsh)} · Initial Collateral {formatKsh(p.totalCollateralKsh)}
                      </p>
                    </div>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        disabled={busyId === p.uid}
                        onClick={() => handleProviderDecision(p.uid, true)}
                        className="px-3.5 py-1.5 bg-emerald-700 text-white text-xs font-medium rounded-lg inline-flex items-center gap-1"
                      >
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        <span>Approve</span>
                      </button>
                      <button
                        type="button"
                        disabled={busyId === p.uid}
                        onClick={() => handleProviderDecision(p.uid, false)}
                        className="px-3.5 py-1.5 bg-red-600 text-white text-xs font-medium rounded-lg inline-flex items-center gap-1"
                      >
                        <XCircle className="w-3.5 h-3.5" />
                        <span>Reject & Refund KSH 10,000</span>
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Dispute Cases Management */}
          <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <FileText className="w-4 h-4 text-amber-700" />
                <h3 className="text-base font-semibold text-slate-900">
                  Dispute Dossiers & Evidence Cases ({filteredDisputes.length})
                </h3>
              </div>
              <select
                value={disputeFilter}
                onChange={(e) => setDisputeFilter(e.target.value)}
                className="px-3 py-1.5 text-xs border border-slate-200 rounded-lg bg-white"
              >
                <option value="ALL">All Dispute Statuses</option>
                <option value="Open">Open</option>
                <option value="Under Review">Under Review</option>
                <option value="Waiting for Shop Owner">Waiting for Shop Owner</option>
                <option value="Waiting for Customer">Waiting for Customer</option>
                <option value="Resolved">Resolved</option>
                <option value="Refunded">Refunded</option>
                <option value="Closed">Closed</option>
              </select>
            </div>

            {filteredDisputes.length === 0 ? (
              <p className="text-xs text-slate-500">No dispute dossiers match this filter.</p>
            ) : (
              <div className="divide-y divide-slate-100">
                {filteredDisputes.map((d) => (
                  <div key={d.id} className="py-3 flex flex-wrap items-center justify-between gap-4 text-xs">
                    <div className="space-y-0.5">
                      <p className="font-semibold text-slate-900">
                        {d.orderCode} · {d.productSnapshot?.productName || 'Order'} · {formatKsh(d.escrowAmountKsh)}
                      </p>
                      <p className="text-slate-500">
                        Customer: {d.buyerName} · Shop: {d.shopName} · Status: <span className="font-semibold text-amber-700">{d.status}</span>
                      </p>
                      <p className="text-red-700">{d.reason}</p>
                    </div>
                    <button
                      type="button"
                      onClick={() => setActiveDispute(d)}
                      className="px-3.5 py-2 bg-slate-900 text-white font-medium rounded-lg hover:bg-slate-800 whitespace-nowrap"
                    >
                      Open Dispute Dossier
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Disputed Orders & FloatLink Escrows */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
              <div className="flex items-center gap-2">
                <ShieldAlert className="w-4 h-4 text-red-600" />
                <h3 className="text-base font-semibold text-slate-900">
                  Disputed Marketplace Orders ({disputedOrders.length})
                </h3>
              </div>
              {disputedOrders.length === 0 ? (
                <p className="text-xs text-slate-500">No active marketplace order disputes.</p>
              ) : (
                disputedOrders.map((o) => (
                  <div key={o.id} className="border border-slate-200 rounded-lg p-4 space-y-3 text-xs">
                    <p className="font-semibold text-slate-900">
                      {o.orderCode} · {o.productSnapshot?.productName || o.productName} ({formatKsh(o.escrowBalanceKsh)} frozen)
                    </p>
                    <p className="text-red-700">{o.disputeReason}</p>
                    <input
                      type="text"
                      placeholder="Admin resolution note..."
                      value={resolutionNotes[o.id] || ''}
                      onChange={(e) => setResolutionNotes((prev) => ({ ...prev, [o.id]: e.target.value }))}
                      className="w-full px-3 py-1.5 border border-slate-200 rounded-lg"
                    />
                    <div className="flex flex-wrap gap-2">
                      <button
                        type="button"
                        disabled={busyId === o.id}
                        onClick={() => handleOrderDispute(o.id, 'BUYER_WINS')}
                        className="px-3 py-1.5 bg-slate-900 text-white rounded-lg"
                      >
                        100% Refund Buyer
                      </button>
                      <button
                        type="button"
                        disabled={busyId === o.id}
                        onClick={() => handleOrderDispute(o.id, 'SELLER_WINS')}
                        className="px-3 py-1.5 bg-emerald-700 text-white rounded-lg"
                      >
                        Seller Wins (99% Net)
                      </button>
                      <button
                        type="button"
                        disabled={busyId === o.id}
                        onClick={() => handleOrderDispute(o.id, 'SPLIT')}
                        className="px-3 py-1.5 border border-slate-200 rounded-lg"
                      >
                        50/50 Split
                      </button>
                    </div>
                  </div>
                ))
              )}
            </div>

            <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
              <div className="flex items-center gap-2">
                <ShieldAlert className="w-4 h-4 text-red-600" />
                <h3 className="text-base font-semibold text-slate-900">
                  Disputed FloatLink Escrows ({disputedEscrows.length})
                </h3>
              </div>
              {disputedEscrows.length === 0 ? (
                <p className="text-xs text-slate-500">No active FloatLink escrow disputes.</p>
              ) : (
                disputedEscrows.map((etx) => (
                  <div key={etx.id} className="border border-slate-200 rounded-lg p-4 space-y-3 text-xs">
                    <p className="font-semibold text-slate-900">
                      {etx.escrowCode} · {etx.type} · {formatKsh(etx.netKsh)}
                    </p>
                    <p className="text-red-700">{etx.disputeReason}</p>
                    <input
                      type="text"
                      placeholder="Admin arbitration decision..."
                      value={resolutionNotes[etx.id] || ''}
                      onChange={(e) => setResolutionNotes((prev) => ({ ...prev, [etx.id]: e.target.value }))}
                      className="w-full px-3 py-1.5 border border-slate-200 rounded-lg"
                    />
                    <div className="flex gap-2">
                      <button
                        type="button"
                        disabled={busyId === etx.id}
                        onClick={() => handleEscrowDispute(etx.id, 'USER')}
                        className="px-3 py-1.5 bg-emerald-700 text-white rounded-lg"
                      >
                        Release to User
                      </button>
                      <button
                        type="button"
                        disabled={busyId === etx.id}
                        onClick={() => handleEscrowDispute(etx.id, 'PROVIDER')}
                        className="px-3 py-1.5 bg-slate-900 text-white rounded-lg"
                      >
                        Return to Provider
                      </button>
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>

          {/* Registered Shops Moderation */}
          <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
            <div className="flex items-center gap-2">
              <Store className="w-4 h-4 text-emerald-700" />
              <h3 className="text-base font-semibold text-slate-900">
                Registered Shops ({allShops.length})
              </h3>
            </div>
            {allShops.length === 0 ? (
              <p className="text-xs text-slate-500">No shops registered yet.</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-50 text-slate-500 border-b border-slate-200">
                    <tr>
                      <th className="py-2.5 px-3">Shop</th>
                      <th className="py-2.5 px-3">Owner</th>
                      <th className="py-2.5 px-3">Location</th>
                      <th className="py-2.5 px-3">Status</th>
                      <th className="py-2.5 px-3 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {allShops.map((shop) => (
                      <tr key={shop.id}>
                        <td className="py-2.5 px-3 font-medium text-slate-900">{shop.name}</td>
                        <td className="py-2.5 px-3 text-slate-600">{shop.ownerName || shop.ownerUid}</td>
                        <td className="py-2.5 px-3 text-slate-600">{shop.town}, {shop.county}</td>
                        <td className="py-2.5 px-3">
                          <span className={shop.status === 'ACTIVE' ? 'text-emerald-700 font-medium' : 'text-red-600 font-medium'}>
                            {shop.status}
                          </span>
                        </td>
                        <td className="py-2.5 px-3 text-right">
                          <div className="inline-flex items-center gap-1.5">
                            <button
                              type="button"
                              disabled={busyId === shop.id}
                              onClick={() => handleShopStatus(shop, shop.status === 'ACTIVE' ? 'SUSPENDED' : 'ACTIVE')}
                              className="px-2.5 py-1 border border-slate-200 rounded-md text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                            >
                              {shop.status === 'ACTIVE' ? 'Suspend' : 'Activate'}
                            </button>
                            <button
                              type="button"
                              disabled={busyId === shop.id}
                              onClick={() => handleDeleteShop(shop)}
                              className="px-2.5 py-1 border border-red-200 rounded-md text-red-600 hover:bg-red-50 inline-flex items-center gap-1 disabled:opacity-50"
                            >
                              <Trash2 className="w-3 h-3" />
                              Remove
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          {/* All Product Listings Moderation */}
          <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
            <div className="flex items-center gap-2">
              <Package className="w-4 h-4 text-emerald-700" />
              <h3 className="text-base font-semibold text-slate-900">
                All Product Listings ({allProducts.length})
              </h3>
            </div>
            {allProducts.length === 0 ? (
              <p className="text-xs text-slate-500">No product listings uploaded yet.</p>
            ) : (
              <div className="overflow-x-auto max-h-96">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-50 text-slate-500 border-b border-slate-200 sticky top-0">
                    <tr>
                      <th className="py-2.5 px-3">Product</th>
                      <th className="py-2.5 px-3">Shop</th>
                      <th className="py-2.5 px-3 text-right">Price</th>
                      <th className="py-2.5 px-3">Status</th>
                      <th className="py-2.5 px-3 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {allProducts.map((prod) => (
                      <tr key={prod.id}>
                        <td className="py-2.5 px-3 font-medium text-slate-900">{prod.name}</td>
                        <td className="py-2.5 px-3 text-slate-600">{prod.shopName || prod.shopId}</td>
                        <td className="py-2.5 px-3 text-right font-mono-num">{formatKsh(prod.priceKsh)}</td>
                        <td className="py-2.5 px-3">
                          <span className={prod.status === 'ACTIVE' ? 'text-emerald-700 font-medium' : prod.status === 'SUSPENDED' || prod.status === 'REMOVED' ? 'text-red-600 font-medium' : 'text-slate-600 font-medium'}>
                            {prod.status}
                          </span>
                        </td>
                        <td className="py-2.5 px-3 text-right">
                          <div className="inline-flex items-center gap-1.5">
                            {prod.status === 'SUSPENDED' || prod.status === 'REMOVED' ? (
                              <button
                                type="button"
                                disabled={busyId === prod.id}
                                onClick={() => handleModerateProduct(prod, 'RESTORE')}
                                className="px-2.5 py-1 border border-slate-200 rounded-md text-emerald-700 hover:bg-emerald-50 disabled:opacity-50"
                              >
                                Restore
                              </button>
                            ) : (
                              <button
                                type="button"
                                disabled={busyId === prod.id}
                                onClick={() => handleModerateProduct(prod, 'SUSPEND')}
                                className="px-2.5 py-1 border border-slate-200 rounded-md text-amber-700 hover:bg-amber-50 disabled:opacity-50"
                              >
                                Suspend
                              </button>
                            )}
                            <button
                              type="button"
                              disabled={busyId === prod.id}
                              onClick={() => handleModerateProduct(prod, 'DELETE')}
                              className="px-2.5 py-1 border border-red-200 rounded-md text-red-600 hover:bg-red-50 inline-flex items-center gap-1 disabled:opacity-50"
                            >
                              <Trash2 className="w-3 h-3" />
                              Delete
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          {/* Registered Users Management */}
          <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
            <div className="flex items-center gap-2">
              <Users className="w-4 h-4 text-emerald-700" />
              <h3 className="text-base font-semibold text-slate-900">
                Registered Users ({allUsers.length})
              </h3>
            </div>
            {allUsers.length === 0 ? (
              <p className="text-xs text-slate-500">No user profiles loaded.</p>
            ) : (
              <div className="overflow-x-auto max-h-96">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-50 text-slate-500 border-b border-slate-200 sticky top-0">
                    <tr>
                      <th className="py-2.5 px-3">User</th>
                      <th className="py-2.5 px-3">Email</th>
                      <th className="py-2.5 px-3">Role / Flags</th>
                      <th className="py-2.5 px-3">Status</th>
                      <th className="py-2.5 px-3 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {allUsers.map((u) => (
                      <tr key={u.uid}>
                        <td className="py-2.5 px-3 font-medium text-slate-900">{u.fullName}</td>
                        <td className="py-2.5 px-3 text-slate-600">{u.email}</td>
                        <td className="py-2.5 px-3 text-slate-600">
                          {u.role}
                          {u.isSeller ? ' · Seller' : ''}
                          {u.isProvider ? ' · Provider' : ''}
                        </td>
                        <td className="py-2.5 px-3">
                          <span className={u.status === 'ACTIVE' ? 'text-emerald-700 font-medium' : 'text-red-600 font-medium'}>
                            {u.status}
                          </span>
                        </td>
                        <td className="py-2.5 px-3 text-right">
                          {u.uid !== profile?.uid ? (
                            <button
                              type="button"
                              disabled={busyId === u.uid}
                              onClick={() => handleUserStatus(u, u.status === 'ACTIVE' ? 'SUSPENDED' : 'ACTIVE')}
                              className="px-2.5 py-1 border border-slate-200 rounded-md text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                            >
                              {u.status === 'ACTIVE' ? 'Suspend' : 'Activate'}
                            </button>
                          ) : (
                            <span className="text-slate-400">You</span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          {/* Immutable Forensic Audit Logs (TanStack Table + Virtual) */}
          <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="px-6 py-4 border-b border-slate-100 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <h3 className="text-base font-semibold text-slate-900">
                  Immutable Forensic Audit Logs ({filteredAuditLogs.length})
                </h3>
                <p className="text-xs text-slate-500">
                  Every transaction state change, trade decision, dispute evidence upload, and wallet mutation is permanently logged.
                </p>
              </div>
              <input
                type="text"
                value={auditSearch}
                onChange={(e) => setAuditSearch(e.target.value)}
                placeholder="Filter by User, Action, Order ID, Escrow ID..."
                className="px-3 py-1.5 text-xs border border-slate-200 rounded-lg w-full sm:w-72"
              />
            </div>

            <div ref={auditScrollRef} className="overflow-auto max-h-[460px]">
              <table className="w-full text-left text-xs border-collapse">
                <thead className="bg-slate-50 text-slate-500 border-b border-slate-200 sticky top-0 z-10">
                  {auditTable.getHeaderGroups().map((hg) => (
                    <tr key={hg.id}>
                      {hg.headers.map((header) => (
                        <th key={header.id} className="py-2.5 px-4 font-medium whitespace-nowrap">
                          {header.isPlaceholder
                            ? null
                            : flexRender(header.column.columnDef.header, header.getContext())}
                        </th>
                      ))}
                    </tr>
                  ))}
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {auditVirtualizer.getVirtualItems().length > 0 &&
                    auditVirtualizer.getVirtualItems()[0].start > 0 && (
                      <tr>
                        <td
                          colSpan={auditColumns.length}
                          style={{ height: auditVirtualizer.getVirtualItems()[0].start }}
                        />
                      </tr>
                    )}
                  {auditVirtualizer.getVirtualItems().map((vRow) => {
                    const row = auditRows[vRow.index];
                    return (
                      <tr key={row.id} className="hover:bg-slate-50/70">
                        {row.getVisibleCells().map((cell) => (
                          <td key={cell.id} className="py-2.5 px-4 whitespace-nowrap">
                            {flexRender(cell.column.columnDef.cell, cell.getContext())}
                          </td>
                        ))}
                      </tr>
                    );
                  })}
                  {auditVirtualizer.getVirtualItems().length > 0 && (
                    <tr>
                      <td
                        colSpan={auditColumns.length}
                        style={{
                          height:
                            auditVirtualizer.getTotalSize() -
                            (auditVirtualizer.getVirtualItems()[auditVirtualizer.getVirtualItems().length - 1]
                              ?.end || 0),
                        }}
                      />
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {profile && (
        <DisputeDossierModal
          dispute={liveActiveDispute}
          profile={profile}
          isAdmin={isAdmin}
          onClose={() => setActiveDispute(null)}
        />
      )}
    </div>
  );
};
