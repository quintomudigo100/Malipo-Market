import React, { useMemo, useRef, useState } from 'react';
import { doc, getDoc } from 'firebase/firestore';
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
import {
  CheckCircle2,
  XCircle,
  ShieldAlert,
  RefreshCw,
  FileText,
  Store,
  Package,
  Users,
  Trash2,
  Eye,
  MessageCircleQuestion,
  PauseCircle,
  PlayCircle,
  X,
  Building2,
} from 'lucide-react';
import { toast } from 'sonner';
import { db } from '../lib/firebase';
import { formatKsh, PLATFORM_CAP_KSH, toDecimal } from '../lib/money';
import {
  adminDeleteShop,
  adminManageFundingProvider,
  adminModerateProduct,
  adminResolveEscrowFundDispute,
  adminResolveOrderDispute,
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
  ProviderApplication,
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
  const [providerStatusFilter, setProviderStatusFilter] = useState<
    'PENDING_APPROVAL' | 'ACTIVE' | 'REJECTED' | 'SUSPENDED' | 'ALL'
  >('PENDING_APPROVAL');
  const [reviewProviderTarget, setReviewProviderTarget] = useState<EscrowProvider | null>(null);
  const [reviewAppDetails, setReviewAppDetails] = useState<ProviderApplication | null>(null);
  const [reviewAppLoading, setReviewAppLoading] = useState(false);
  const [providerAdminNote, setProviderAdminNote] = useState('');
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
  const filteredProviders = useMemo(() => {
    if (providerStatusFilter === 'ALL') return providers;
    return providers.filter((p) => p.status === providerStatusFilter);
  }, [providers, providerStatusFilter]);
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

  const openProviderReview = async (prov: EscrowProvider) => {
    setReviewProviderTarget(prov);
    setReviewAppDetails(null);
    setProviderAdminNote(prov.adminNote || '');
    setReviewAppLoading(true);
    try {
      const snap = await getDoc(doc(db, 'providerApplications', prov.uid));
      if (snap.exists()) {
        setReviewAppDetails(snap.data() as ProviderApplication);
      }
    } catch {
      toast.error('Unable to load private verification documents');
    } finally {
      setReviewAppLoading(false);
    }
  };

  const handleProviderManage = async (
    providerUid: string,
    action: 'APPROVE' | 'REJECT' | 'REQUEST_INFO' | 'SUSPEND' | 'REACTIVATE' | 'REMOVE',
    noteOverride?: string
  ) => {
    if (!profile) return;
    const noteToSend = (noteOverride ?? providerAdminNote).trim();
    if ((action === 'REQUEST_INFO' || action === 'REJECT') && !noteToSend) {
      toast.error('Please enter a note or reason before submitting.');
      return;
    }
    setBusyId(providerUid);
    try {
      const txCode = await adminManageFundingProvider({
        adminUid: profile.uid,
        adminLabel: profile.fullName,
        providerUid,
        action,
        note: noteToSend,
      });
      const labels: Record<typeof action, string> = {
        APPROVE: `Provider approved and published (${txCode})`,
        REJECT: `Provider application rejected (${txCode})`,
        REQUEST_INFO: `Requested more information (${txCode})`,
        SUSPEND: `Provider suspended and hidden from directory (${txCode})`,
        REACTIVATE: `Provider reactivated and published (${txCode})`,
        REMOVE: `Provider removed (${txCode})`,
      };
      toast.success(labels[action]);
      if (reviewProviderTarget?.uid === providerUid) {
        setReviewProviderTarget(null);
        setReviewAppDetails(null);
        setProviderAdminNote('');
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Action failed');
    } finally {
      setBusyId(null);
    }
  };

  const safeDocPreviewSrc = (url?: string): string | null => {
    if (!url) return null;
    const trimmed = url.trim();
    if (
      trimmed.startsWith('data:image/jpeg;base64,') ||
      trimmed.startsWith('data:image/png;base64,') ||
      trimmed.startsWith('data:image/webp;base64,') ||
      trimmed.startsWith('https://') ||
      trimmed.startsWith('http://')
    ) {
      return trimmed;
    }
    return null;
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

          {/* Funding Provider Applications & Directory */}
          <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
            <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
              <div>
                <h3 className="text-base font-semibold text-slate-900">
                  Funding Provider Applications & Directory ({providers.length})
                </h3>
                <p className="text-xs text-slate-500">
                  {pendingProviders.length} pending review · Approved providers are published automatically in Cash In / Cash Out.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-100 rounded-lg w-fit">
                {(
                  [
                    ['PENDING_APPROVAL', `Pending (${pendingProviders.length})`],
                    ['ACTIVE', `Active (${providers.filter((p) => p.status === 'ACTIVE').length})`],
                    ['REJECTED', 'Rejected'],
                    ['SUSPENDED', 'Suspended'],
                    ['ALL', 'All'],
                  ] as const
                ).map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    onClick={() => setProviderStatusFilter(key)}
                    className={`px-3 py-1 text-xs font-medium rounded-md whitespace-nowrap ${
                      providerStatusFilter === key
                        ? 'bg-white text-slate-900 shadow-xs'
                        : 'text-slate-600'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>

            {filteredProviders.length === 0 ? (
              <p className="text-xs text-slate-500 py-4">
                No funding providers match this status filter.
              </p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-50 text-slate-500 border-b border-slate-200">
                    <tr>
                      <th className="py-2.5 px-3">Provider</th>
                      <th className="py-2.5 px-3">Services & Fees</th>
                      <th className="py-2.5 px-3">Location / Contact</th>
                      <th className="py-2.5 px-3">Status</th>
                      <th className="py-2.5 px-3 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {filteredProviders.map((p) => (
                      <tr key={p.uid}>
                        <td className="py-3 px-3">
                          <div className="flex items-center gap-2.5">
                            {p.logoUrl ? (
                              <img
                                src={p.logoUrl}
                                alt={p.businessName}
                                className="w-8 h-8 rounded-md object-cover border border-slate-200 shrink-0"
                              />
                            ) : (
                              <div className="w-8 h-8 rounded-md bg-slate-100 border border-slate-200 flex items-center justify-center text-slate-500 shrink-0">
                                <Building2 className="w-4 h-4" />
                              </div>
                            )}
                            <div>
                              <p className="font-semibold text-slate-900">{p.businessName}</p>
                              <p className="text-[11px] text-slate-500">
                                {p.providerType || 'Provider'} · {p.userId}
                              </p>
                            </div>
                          </div>
                        </td>
                        <td className="py-3 px-3 text-slate-700 font-mono-num">
                          <p className="font-medium font-sans">
                            {p.servicesOffered === 'CASH_IN'
                              ? 'Cash In Only'
                              : p.servicesOffered === 'CASH_OUT'
                                ? 'Cash Out Only'
                                : 'Cash In & Cash Out'}
                          </p>
                          <p className="text-[11px] text-slate-500">
                            In {p.cashInFeePercent ?? 0}% · Out {p.cashOutFeePercent ?? 0}%
                          </p>
                        </td>
                        <td className="py-3 px-3 text-slate-600">
                          <p>{p.location || '—'}</p>
                          <p className="text-[11px] text-slate-500">
                            {p.phone || p.email || '—'}
                          </p>
                        </td>
                        <td className="py-3 px-3">
                          <span
                            className={`font-semibold ${
                              p.status === 'ACTIVE'
                                ? 'text-emerald-700'
                                : p.status === 'PENDING_APPROVAL'
                                  ? 'text-amber-700'
                                  : 'text-red-700'
                            }`}
                          >
                            {p.infoRequested ? 'INFO REQUESTED' : p.status.replaceAll('_', ' ')}
                          </span>
                        </td>
                        <td className="py-3 px-3 text-right">
                          <div className="inline-flex flex-wrap justify-end items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => openProviderReview(p)}
                              className="px-2.5 py-1 border border-slate-200 rounded-md text-slate-700 hover:bg-slate-50 inline-flex items-center gap-1"
                            >
                              <Eye className="w-3 h-3" />
                              Review
                            </button>
                            {p.status === 'ACTIVE' && (
                              <button
                                type="button"
                                disabled={busyId === p.uid}
                                onClick={() => handleProviderManage(p.uid, 'SUSPEND')}
                                className="px-2.5 py-1 border border-amber-300 text-amber-800 rounded-md hover:bg-amber-50 inline-flex items-center gap-1 disabled:opacity-50"
                              >
                                <PauseCircle className="w-3 h-3" />
                                Suspend
                              </button>
                            )}
                            {p.status === 'SUSPENDED' && (
                              <button
                                type="button"
                                disabled={busyId === p.uid}
                                onClick={() => handleProviderManage(p.uid, 'REACTIVATE')}
                                className="px-2.5 py-1 bg-emerald-700 text-white rounded-md hover:bg-emerald-800 inline-flex items-center gap-1 disabled:opacity-50"
                              >
                                <PlayCircle className="w-3 h-3" />
                                Reactivate
                              </button>
                            )}
                            <button
                              type="button"
                              disabled={busyId === p.uid}
                              onClick={() => handleProviderManage(p.uid, 'REMOVE')}
                              className="px-2.5 py-1 border border-red-200 text-red-600 rounded-md hover:bg-red-50 inline-flex items-center gap-1 disabled:opacity-50"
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

      {/* Provider Application Review Modal */}
      {reviewProviderTarget && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-xl max-w-2xl w-full max-h-[92vh] overflow-y-auto p-6 space-y-5">
            <div className="flex items-start justify-between gap-4">
              <div>
                <p className="text-xs text-slate-500">Funding Provider Review</p>
                <h3 className="text-xl font-semibold text-slate-900">
                  {reviewProviderTarget.businessName}
                </h3>
                <p className="text-xs text-slate-600 mt-0.5">
                  {reviewProviderTarget.providerType || 'Provider'} · {reviewProviderTarget.userId} ·{' '}
                  <strong className="text-slate-900">{reviewProviderTarget.status}</strong>
                </p>
              </div>
              <button
                type="button"
                onClick={() => setReviewProviderTarget(null)}
                className="p-1.5 border border-slate-200 rounded-lg text-slate-500"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs bg-slate-50 border border-slate-200 rounded-lg p-4">
              <p>
                <span className="text-slate-500">Contact Person:</span>{' '}
                <strong>{reviewProviderTarget.contactPerson || '—'}</strong>
              </p>
              <p>
                <span className="text-slate-500">Phone:</span>{' '}
                <strong>{reviewProviderTarget.phone || '—'}</strong>
              </p>
              <p>
                <span className="text-slate-500">Email:</span>{' '}
                <strong>{reviewProviderTarget.email || '—'}</strong>
              </p>
              <p>
                <span className="text-slate-500">Location:</span>{' '}
                <strong>{reviewProviderTarget.location || '—'}</strong>
              </p>
              <p>
                <span className="text-slate-500">Services:</span>{' '}
                <strong>{reviewProviderTarget.servicesOffered || 'BOTH'}</strong>
              </p>
              <p>
                <span className="text-slate-500">Fees:</span>{' '}
                <strong className="font-mono-num">
                  In {reviewProviderTarget.cashInFeePercent ?? 0}% / Out{' '}
                  {reviewProviderTarget.cashOutFeePercent ?? 0}%
                </strong>
              </p>
              <p>
                <span className="text-slate-500">Limits:</span>{' '}
                <strong className="font-mono-num">
                  {formatKsh(reviewProviderTarget.minAmountKsh ?? 100)} –{' '}
                  {formatKsh(reviewProviderTarget.maxAmountKsh ?? 500000)}
                </strong>
              </p>
              <p>
                <span className="text-slate-500">Payment Methods:</span>{' '}
                <strong>{(reviewProviderTarget.paymentMethods || []).join(', ') || '—'}</strong>
              </p>
              {reviewAppDetails?.settlementAccountMasked && (
                <p className="sm:col-span-2">
                  <span className="text-slate-500">Settlement Account (Masked):</span>{' '}
                  <strong className="font-mono-num">
                    {reviewAppDetails.settlementAccountMasked}
                  </strong>
                </p>
              )}
            </div>

            {reviewProviderTarget.description && (
              <div className="text-xs space-y-1">
                <p className="font-semibold text-slate-900">Description</p>
                <p className="text-slate-600 leading-relaxed">{reviewProviderTarget.description}</p>
              </div>
            )}

            {reviewAppDetails?.additionalInfo && (
              <div className="text-xs space-y-1">
                <p className="font-semibold text-slate-900">Additional Information</p>
                <p className="text-slate-600">{reviewAppDetails.additionalInfo}</p>
              </div>
            )}

            {/* Private Verification Documents */}
            <div className="space-y-2">
              <p className="text-xs font-semibold text-slate-900">
                Private Verification Documents
              </p>
              {reviewAppLoading ? (
                <p className="text-xs text-slate-500">Loading private documents...</p>
              ) : !reviewAppDetails?.verificationDocs?.length ? (
                <p className="text-xs text-slate-500">No verification documents attached.</p>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  {reviewAppDetails.verificationDocs.map((vd, idx) => {
                    const safeSrc = safeDocPreviewSrc(vd.dataUrl);
                    return (
                      <div
                        key={`${vd.name}-${idx}`}
                        className="border border-slate-200 rounded-lg overflow-hidden bg-slate-50"
                      >
                        {safeSrc ? (
                          <img
                            src={safeSrc}
                            alt={vd.name}
                            className="w-full h-32 object-cover"
                          />
                        ) : (
                          <div className="h-32 flex items-center justify-center text-[11px] text-slate-500">
                            Preview unavailable
                          </div>
                        )}
                        <p className="p-2 text-[11px] text-slate-700 truncate">{vd.name}</p>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Administrator Note / Reason (Required for Reject & Request Info)
              </label>
              <textarea
                rows={2}
                value={providerAdminNote}
                onChange={(e) => setProviderAdminNote(e.target.value)}
                placeholder="Enter feedback, approval note, or reason..."
                className="w-full px-3 py-2 text-xs border border-slate-200 rounded-lg"
              />
            </div>

            <div className="flex flex-wrap items-center justify-end gap-2 pt-2 border-t border-slate-100">
              {reviewProviderTarget.status !== 'ACTIVE' && (
                <button
                  type="button"
                  disabled={busyId === reviewProviderTarget.uid}
                  onClick={() =>
                    handleProviderManage(
                      reviewProviderTarget.uid,
                      reviewProviderTarget.status === 'SUSPENDED' ? 'REACTIVATE' : 'APPROVE'
                    )
                  }
                  className="px-4 py-2 bg-emerald-700 text-white text-xs font-medium rounded-lg hover:bg-emerald-800 inline-flex items-center gap-1 disabled:opacity-50"
                >
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  <span>
                    {reviewProviderTarget.status === 'SUSPENDED' ? 'Reactivate' : 'Approve & Publish'}
                  </span>
                </button>
              )}
              {reviewProviderTarget.status === 'PENDING_APPROVAL' && (
                <button
                  type="button"
                  disabled={busyId === reviewProviderTarget.uid}
                  onClick={() => handleProviderManage(reviewProviderTarget.uid, 'REQUEST_INFO')}
                  className="px-3.5 py-2 border border-amber-300 bg-amber-50 text-amber-900 text-xs font-medium rounded-lg hover:bg-amber-100 inline-flex items-center gap-1 disabled:opacity-50"
                >
                  <MessageCircleQuestion className="w-3.5 h-3.5" />
                  <span>Request Info</span>
                </button>
              )}
              {reviewProviderTarget.status !== 'REJECTED' &&
                reviewProviderTarget.status !== 'ACTIVE' && (
                  <button
                    type="button"
                    disabled={busyId === reviewProviderTarget.uid}
                    onClick={() => handleProviderManage(reviewProviderTarget.uid, 'REJECT')}
                    className="px-3.5 py-2 bg-red-600 text-white text-xs font-medium rounded-lg hover:bg-red-700 inline-flex items-center gap-1 disabled:opacity-50"
                  >
                    <XCircle className="w-3.5 h-3.5" />
                    <span>Reject</span>
                  </button>
                )}
              {reviewProviderTarget.status === 'ACTIVE' && (
                <button
                  type="button"
                  disabled={busyId === reviewProviderTarget.uid}
                  onClick={() => handleProviderManage(reviewProviderTarget.uid, 'SUSPEND')}
                  className="px-3.5 py-2 border border-amber-300 text-amber-800 text-xs font-medium rounded-lg hover:bg-amber-50 inline-flex items-center gap-1 disabled:opacity-50"
                >
                  <PauseCircle className="w-3.5 h-3.5" />
                  <span>Suspend</span>
                </button>
              )}
              <button
                type="button"
                disabled={busyId === reviewProviderTarget.uid}
                onClick={() => handleProviderManage(reviewProviderTarget.uid, 'REMOVE')}
                className="px-3.5 py-2 border border-red-200 text-red-700 text-xs font-medium rounded-lg hover:bg-red-50 inline-flex items-center gap-1 disabled:opacity-50"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>Remove</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
