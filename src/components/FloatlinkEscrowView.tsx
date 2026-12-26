import React, { useEffect, useMemo, useRef, useState } from 'react';
import { doc, getDoc, updateDoc } from 'firebase/firestore';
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
  ShieldCheck,
  Lock,
  Eye,
  AlertTriangle,
  Plus,
  CheckCircle2,
  XCircle,
  MessageCircleQuestion,
  History,
  X,
} from 'lucide-react';
import { toast } from 'sonner';
import { db } from '../lib/firebase';
import {
  computeDiscountedCollateral,
  computeFundNetKsh,
  computeStandardTopUp,
  formatKsh,
} from '../lib/money';
import {
  createEscrowFund,
  depositorEscrowAction,
  disputeEscrowFundTransaction,
  initiateFundDeposit,
  initiateFundWithdrawal,
  providerEscrowAction,
  purchaseProviderCollateral,
  reduceProviderCollateral,
  registerAsEscrowProvider,
} from '../lib/malipoEngine';
import type {
  CollateralHistory,
  EscrowFund,
  EscrowProvider,
  EscrowTransaction,
  FloatlinkSecret,
  UserProfile,
  Wallet,
} from '../types/malipo';

interface Props {
  funds: EscrowFund[];
  myProvider: EscrowProvider | null;
  escrowTxs: EscrowTransaction[];
  collateralHistory: CollateralHistory[];
  profile: UserProfile | null;
  wallet: Wallet | null;
  onRequireAuth: () => void;
}

type ProviderFilter = 'PENDING_CASH_IN' | 'PENDING_CASH_OUT' | 'APPROVED' | 'DECLINED' | 'COMPLETED';
type DepositorFilter =
  | 'ALL'
  | 'CASH_IN'
  | 'CASH_OUT'
  | 'PENDING_APPROVAL'
  | 'APPROVED'
  | 'COMPLETED'
  | 'CANCELLED';

const providerColHelper = createColumnHelper<EscrowTransaction>();

function isPendingStatus(s: string) {
  return ['PENDING', 'PENDING_PROVIDER', 'INFO_REQUESTED'].includes(s);
}

export const FloatlinkEscrowView: React.FC<Props> = ({
  funds,
  myProvider,
  escrowTxs,
  collateralHistory,
  profile,
  wallet,
  onRequireAuth,
}) => {
  const [subTab, setSubTab] = useState<'BROWSE' | 'DEPOSITOR' | 'PROVIDER_DESK' | 'COLLATERAL'>('BROWSE');
  const [providerFilter, setProviderFilter] = useState<ProviderFilter>('PENDING_CASH_IN');
  const [depositorFilter, setDepositorFilter] = useState<DepositorFilter>('ALL');

  const [selectedFund, setSelectedFund] = useState<EscrowFund | null>(null);
  const [txMode, setTxMode] = useState<'DEPOSIT' | 'WITHDRAWAL'>('DEPOSIT');
  const [amountKsh, setAmountKsh] = useState<number>(5000);
  const [shopContextName, setShopContextName] = useState('');
  const [depositRefInitial, setDepositRefInitial] = useState('');
  const [depositProofInitial, setDepositProofInitial] = useState('');
  const [userFlAccount, setUserFlAccount] = useState('');
  const [userFlName, setUserFlName] = useState('');
  const [floatlinkRefInput, setFloatlinkRefInput] = useState<Record<string, string>>({});
  const [proofUrlInput, setProofUrlInput] = useState<Record<string, string>>({});
  const [revealedSecrets, setRevealedSecrets] = useState<Record<string, FloatlinkSecret>>({});

  // Provider action modals
  const [providerActionTarget, setProviderActionTarget] = useState<{
    etx: EscrowTransaction;
    action: 'REJECT' | 'REQUEST_INFO';
  } | null>(null);
  const [providerActionNote, setProviderActionNote] = useState('');
  const [historyInspectTarget, setHistoryInspectTarget] = useState<EscrowTransaction | null>(null);

  // Provider application & collateral forms
  const [providerBizName, setProviderBizName] = useState('');
  const [collateralAmount, setCollateralAmount] = useState<number>(100000);
  const [collateralMode, setCollateralMode] = useState<'STANDARD_90_10' | 'DISCOUNTED'>('STANDARD_90_10');
  const [reduceAmount, setReduceAmount] = useState<number>(5000);

  // Create Fund form
  const [fundName, setFundName] = useState('');
  const [fundDesc, setFundDesc] = useState('');
  const [depRate, setDepRate] = useState<number>(0.5);
  const [wdRate, setWdRate] = useState<number>(0.75);
  const [minAmt, setMinAmt] = useState<number>(500);
  const [maxAmt, setMaxAmt] = useState<number>(200000);
  const [fundFlAcc, setFundFlAcc] = useState('');
  const [fundFlName, setFundFlName] = useState('');
  const [fundInstr, setFundInstr] = useState('Include your Escrow Code in FloatLink payment reference.');

  const [disputeTarget, setDisputeTarget] = useState<EscrowTransaction | null>(null);
  const [disputeReason, setDisputeReason] = useState('');
  const [busy, setBusy] = useState(false);

  // Fetch private FloatLink details ONLY for transactions where user/provider is participant
  useEffect(() => {
    if (!profile) return;
    escrowTxs.forEach(async (etx) => {
      const secretId = etx.type === 'DEPOSIT' ? `fund_${etx.fundId}` : `tx_${etx.id}`;
      if (revealedSecrets[etx.id]) return;
      try {
        const snap = await getDoc(doc(db, 'floatlinkSecrets', secretId));
        if (snap.exists()) {
          setRevealedSecrets((prev) => ({ ...prev, [etx.id]: snap.data() as FloatlinkSecret }));
        }
      } catch {
        // Not authorized or secret missing
      }
    });
  }, [escrowTxs, profile, revealedSecrets]);

  const activeFunds = funds.filter((f) => f.status === 'ACTIVE');
  const myFunds = profile ? funds.filter((f) => f.providerUid === profile.uid) : [];

  const myDepositorTxs = useMemo(() => {
    if (!profile) return [];
    const base = escrowTxs
      .filter((t) => t.userUid === profile.uid)
      .sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));
    if (depositorFilter === 'CASH_IN') return base.filter((t) => t.type === 'DEPOSIT');
    if (depositorFilter === 'CASH_OUT') return base.filter((t) => t.type === 'WITHDRAWAL');
    if (depositorFilter === 'PENDING_APPROVAL') return base.filter((t) => isPendingStatus(t.status));
    if (depositorFilter === 'APPROVED')
      return base.filter((t) => ['PROVIDER_APPROVED', 'PARTIAL_CONFIRMED'].includes(t.status));
    if (depositorFilter === 'COMPLETED') return base.filter((t) => t.status === 'COMPLETED');
    if (depositorFilter === 'CANCELLED')
      return base.filter((t) => ['CANCELLED', 'REJECTED'].includes(t.status));
    return base;
  }, [escrowTxs, profile, depositorFilter]);

  const myProviderTxs = useMemo(() => {
    if (!profile) return [];
    const base = escrowTxs
      .filter((t) => t.providerUid === profile.uid)
      .sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));
    if (providerFilter === 'PENDING_CASH_IN')
      return base.filter((t) => t.type === 'DEPOSIT' && isPendingStatus(t.status));
    if (providerFilter === 'PENDING_CASH_OUT')
      return base.filter((t) => t.type === 'WITHDRAWAL' && isPendingStatus(t.status));
    if (providerFilter === 'APPROVED')
      return base.filter((t) => ['PROVIDER_APPROVED', 'PARTIAL_CONFIRMED'].includes(t.status));
    if (providerFilter === 'DECLINED')
      return base.filter((t) => ['REJECTED', 'CANCELLED'].includes(t.status));
    if (providerFilter === 'COMPLETED') return base.filter((t) => t.status === 'COMPLETED');
    return base;
  }, [escrowTxs, profile, providerFilter]);

  const handleProviderApprove = async (etx: EscrowTransaction) => {
    if (!profile) return;
    setBusy(true);
    try {
      const txCode = await providerEscrowAction({
        providerUid: profile.uid,
        providerLabel: profile.fullName,
        escrowTxId: etx.id,
        action: 'APPROVE',
      });
      toast.success(`Approved ${etx.escrowCode} (${txCode}). Awaiting Depositor confirmation.`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Approval failed');
    } finally {
      setBusy(false);
    }
  };

  const handleProviderModalSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!profile || !providerActionTarget) return;
    setBusy(true);
    try {
      const txCode = await providerEscrowAction({
        providerUid: profile.uid,
        providerLabel: profile.fullName,
        escrowTxId: providerActionTarget.etx.id,
        action: providerActionTarget.action,
        note: providerActionNote.trim(),
      });
      toast.success(
        providerActionTarget.action === 'REJECT'
          ? `Rejected ${providerActionTarget.etx.escrowCode} (${txCode})`
          : `Requested more info on ${providerActionTarget.etx.escrowCode}`
      );
      setProviderActionTarget(null);
      setProviderActionNote('');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Action failed');
    } finally {
      setBusy(false);
    }
  };

  const handleDepositorAction = async (
    etx: EscrowTransaction,
    action: 'CONFIRM' | 'CANCEL' | 'SUBMIT_INFO'
  ) => {
    if (!profile) return;
    setBusy(true);
    try {
      const txCode = await depositorEscrowAction({
        userUid: profile.uid,
        userLabel: profile.fullName,
        escrowTxId: etx.id,
        action,
        floatlinkReference: floatlinkRefInput[etx.id] || etx.floatlinkReference,
        depositProofUrl: proofUrlInput[etx.id] || etx.depositProofUrl,
      });
      toast.success(
        action === 'CONFIRM'
          ? `Funds released & completed (${txCode})`
          : action === 'CANCEL'
            ? `Request cancelled (${txCode})`
            : `Updated info submitted to Funding Provider`
      );
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Action failed');
    } finally {
      setBusy(false);
    }
  };

  const providerColumns = useMemo(
    () => [
      providerColHelper.accessor('escrowCode', {
        header: 'Transaction ID',
        cell: (info) => (
          <div>
            <span className="font-mono-num font-semibold text-slate-900">{info.getValue()}</span>
            <p className="text-[11px] text-slate-500">
              {info.row.original.type === 'DEPOSIT' ? 'Cash In' : 'Cash Out'}
            </p>
          </div>
        ),
      }),
      providerColHelper.accessor('userName', {
        header: 'Customer',
        cell: (info) => <span className="font-medium text-slate-900">{info.getValue() || 'Member'}</span>,
      }),
      providerColHelper.accessor('shopName', {
        header: 'Shop',
        cell: (info) => (
          <span className="text-slate-600">{info.getValue() || info.row.original.fundName || '—'}</span>
        ),
      }),
      providerColHelper.accessor('grossAmountKsh', {
        header: 'Amount',
        cell: (info) => (
          <div className="font-mono-num">
            <p className="font-semibold text-slate-900">{formatKsh(info.getValue())}</p>
            <p className="text-[11px] text-emerald-700">Net {formatKsh(info.row.original.netKsh)}</p>
          </div>
        ),
      }),
      providerColHelper.display({
        id: 'collateralReserved',
        header: 'Collateral Reserved',
        cell: (info) => (
          <span className="font-mono-num text-amber-700 font-medium">
            {formatKsh(info.row.original.collateralReservedKsh ?? info.row.original.netKsh)}
          </span>
        ),
      }),
      providerColHelper.accessor('customerWalletBalanceKsh', {
        header: 'Wallet Balance',
        cell: (info) => (
          <span className="font-mono-num text-slate-700">{formatKsh(info.getValue() || 0)}</span>
        ),
      }),
      providerColHelper.accessor('createdAt', {
        header: 'Time Created',
        cell: (info) => (
          <span className="font-mono-num text-slate-500">
            {info.getValue() ? dayjs(info.getValue()).format('DD MMM, HH:mm') : '—'}
          </span>
        ),
      }),
      providerColHelper.accessor('status', {
        header: 'Status',
        cell: (info) => {
          const st = info.getValue();
          return (
            <span
              className={`font-medium ${
                st === 'COMPLETED'
                  ? 'text-emerald-700'
                  : st === 'REJECTED' || st === 'CANCELLED'
                    ? 'text-red-700'
                    : st === 'PROVIDER_APPROVED'
                      ? 'text-blue-700'
                      : 'text-amber-700'
              }`}
            >
              {st.replaceAll('_', ' ')}
            </span>
          );
        },
      }),
      providerColHelper.display({
        id: 'depositProof',
        header: 'Deposit Proof',
        cell: (info) => {
          const etx = info.row.original;
          return (
            <div className="text-[11px] space-y-0.5">
              <p className="font-mono-num text-slate-700">
                {etx.floatlinkReference ? `Ref: ${etx.floatlinkReference}` : 'No Ref'}
              </p>
              {etx.depositProofUrl && (
                <a
                  href={etx.depositProofUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="text-emerald-700 underline"
                >
                  View Proof
                </a>
              )}
            </div>
          );
        },
      }),
      providerColHelper.display({
        id: 'approvalHistory',
        header: 'Approval History',
        cell: (info) => {
          const etx = info.row.original;
          return (
            <button
              type="button"
              onClick={() => setHistoryInspectTarget(etx)}
              className="px-2.5 py-1 text-[11px] font-medium border border-slate-200 rounded-md hover:bg-slate-50 inline-flex items-center gap-1"
            >
              <History className="w-3 h-3" />
              <span>{etx.approvalHistory?.length || 1} logs</span>
            </button>
          );
        },
      }),
      providerColHelper.display({
        id: 'actions',
        header: 'Actions',
        cell: (info) => {
          const etx = info.row.original;
          if (!isPendingStatus(etx.status)) {
            return <span className="text-[11px] text-slate-400">—</span>;
          }
          return (
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                disabled={busy}
                onClick={() => handleProviderApprove(etx)}
                className="px-2.5 py-1 bg-emerald-700 text-white text-[11px] font-medium rounded-md hover:bg-emerald-800 inline-flex items-center gap-1"
              >
                <CheckCircle2 className="w-3 h-3" />
                <span>Approve</span>
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  setProviderActionTarget({ etx, action: 'REJECT' });
                  setProviderActionNote('');
                }}
                className="px-2.5 py-1 bg-red-600 text-white text-[11px] font-medium rounded-md hover:bg-red-700 inline-flex items-center gap-1"
              >
                <XCircle className="w-3 h-3" />
                <span>Reject</span>
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  setProviderActionTarget({ etx, action: 'REQUEST_INFO' });
                  setProviderActionNote('');
                }}
                className="px-2.5 py-1 border border-slate-300 text-slate-700 text-[11px] font-medium rounded-md hover:bg-slate-50 inline-flex items-center gap-1"
              >
                <MessageCircleQuestion className="w-3 h-3" />
                <span>Request Info</span>
              </button>
            </div>
          );
        },
      }),
    ],
    [busy]
  );

  const providerTable = useReactTable({
    data: myProviderTxs,
    columns: providerColumns as LegacyColumnDef<EscrowTransaction, unknown>[],
    getCoreRowModel: getCoreRowModel(),
  });

  const providerTableParentRef = useRef<HTMLDivElement>(null);
  const { rows: providerRows } = providerTable.getRowModel();
  const rowVirtualizer = useVirtualizer({
    count: providerRows.length,
    getScrollElement: () => providerTableParentRef.current,
    estimateSize: () => 68,
    overscan: 8,
  });

  const handleCreateTx = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!profile) return onRequireAuth();
    if (!selectedFund) return;
    setBusy(true);
    try {
      if (txMode === 'DEPOSIT') {
        const res = await initiateFundDeposit({
          userUid: profile.uid,
          userName: profile.fullName,
          fund: selectedFund,
          grossAmountKsh: amountKsh,
          shopName: shopContextName.trim() || undefined,
          floatlinkReference: depositRefInitial.trim() || undefined,
          depositProofUrl: depositProofInitial.trim() || undefined,
        });
        toast.success(`Cash In ${res.escrowCode} created. Awaiting Funding Provider approval.`);
      } else {
        const res = await initiateFundWithdrawal({
          userUid: profile.uid,
          userName: profile.fullName,
          fund: selectedFund,
          grossAmountKsh: amountKsh,
          userFloatlinkAccount: userFlAccount,
          userFloatlinkName: userFlName,
          shopName: shopContextName.trim() || undefined,
        });
        toast.success(`Cash Out ${res.escrowCode} locked. Awaiting Funding Provider approval.`);
      }
      setSelectedFund(null);
      setShopContextName('');
      setDepositRefInitial('');
      setDepositProofInitial('');
      setSubTab('DEPOSITOR');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Unable to create escrow request');
    } finally {
      setBusy(false);
    }
  };

  const handleApplyProvider = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!profile) return onRequireAuth();
    setBusy(true);
    try {
      const txCode = await registerAsEscrowProvider(
        profile.uid,
        profile.userId,
        profile.fullName,
        providerBizName
      );
      toast.success(`Application submitted (${txCode}). KSH 5,000 fee + KSH 5,000 collateral locked. Pending Admin approval.`);
      setProviderBizName('');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Provider application failed');
    } finally {
      setBusy(false);
    }
  };

  const handleBuyCollateral = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!profile) return;
    setBusy(true);
    try {
      const txCode = await purchaseProviderCollateral(
        profile.uid,
        profile.fullName,
        collateralAmount,
        collateralMode
      );
      toast.success(`Collateral added (${txCode})`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Collateral purchase failed');
    } finally {
      setBusy(false);
    }
  };

  const handleReduceCollateral = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!profile) return;
    setBusy(true);
    try {
      const txCode = await reduceProviderCollateral(profile.uid, profile.fullName, reduceAmount);
      toast.success(`Unlocked collateral withdrawn to wallet (${txCode})`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Unable to reduce collateral');
    } finally {
      setBusy(false);
    }
  };

  const handleCreateFund = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!profile || !myProvider) return;
    setBusy(true);
    try {
      await createEscrowFund({
        providerUid: profile.uid,
        providerName: myProvider.businessName,
        name: fundName,
        description: fundDesc,
        depositRatePercent: depRate,
        withdrawalRatePercent: wdRate,
        minAmountKsh: minAmt,
        maxAmountKsh: maxAmt,
        floatlinkAccount: fundFlAcc,
        floatlinkAccountName: fundFlName,
        instructions: fundInstr,
      });
      toast.success('Escrow fund published');
      setFundName('');
      setFundDesc('');
      setFundFlAcc('');
      setFundFlName('');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to create fund');
    } finally {
      setBusy(false);
    }
  };

  const toggleFundStatus = async (fund: EscrowFund) => {
    const next = fund.status === 'ACTIVE' ? 'PAUSED' : 'ACTIVE';
    await updateDoc(doc(db, 'escrowFunds', fund.id), { status: next });
    toast.success(`Fund ${fund.name} is now ${next}`);
  };

  const handleDispute = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!profile || !disputeTarget || !disputeReason.trim()) return;
    await disputeEscrowFundTransaction(profile.uid, profile.fullName, disputeTarget.id, disputeReason.trim());
    toast.success(`Dispute opened on ${disputeTarget.escrowCode}`);
    setDisputeTarget(null);
    setDisputeReason('');
  };

  const calcPreview =
    selectedFund &&
    computeFundNetKsh(
      amountKsh,
      txMode === 'DEPOSIT' ? selectedFund.depositRatePercent : selectedFund.withdrawalRatePercent,
      txMode
    );

  const topUpPreview =
    collateralMode === 'STANDARD_90_10'
      ? computeStandardTopUp(collateralAmount)
      : computeDiscountedCollateral(collateralAmount);

  const pendingProviderCount = escrowTxs.filter(
    (t) => profile && t.providerUid === profile.uid && isPendingStatus(t.status)
  ).length;

  return (
    <div className="space-y-8">
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold text-slate-900">Escrow & FloatLink Settlement</h1>
          <p className="text-sm text-slate-500">
            Two-party escrow approval · Funds never leave escrow unless both required parties approve
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-100 rounded-lg w-fit">
          {(
            [
              ['BROWSE', `Browse Funds (${activeFunds.length})`],
              ['DEPOSITOR', `Depositor Dashboard (${myDepositorTxs.length})`],
              ['PROVIDER_DESK', `Funding Provider Desk${pendingProviderCount > 0 ? ` (${pendingProviderCount} pending)` : ''}`],
              ['COLLATERAL', 'Collateral & My Funds'],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              onClick={() => setSubTab(key)}
              className={`px-3.5 py-1.5 text-xs font-medium rounded-md whitespace-nowrap shrink-0 ${
                subTab === key ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
              }`}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {/* BROWSE FUNDS */}
      {subTab === 'BROWSE' && (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
          {activeFunds.map((fund) => (
            <div key={fund.id} className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
              <div className="flex items-start justify-between gap-4">
                <div>
                  <p className="text-xs text-slate-500">{fund.providerName} · FloatLink {fund.floatlinkMasked}</p>
                  <h3 className="mt-1 text-lg font-semibold text-slate-900">{fund.name}</h3>
                </div>
                <span className="text-xs font-medium text-emerald-700">{fund.status}</span>
              </div>

              <p className="text-sm text-slate-600">{fund.description}</p>

              <div className="grid grid-cols-3 gap-3 py-3 border-t border-b border-slate-100 text-xs">
                <div>
                  <p className="text-slate-500">Cash In Rate</p>
                  <p className="font-mono-num font-semibold text-slate-900">{fund.depositRatePercent}%</p>
                </div>
                <div>
                  <p className="text-slate-500">Cash Out Rate</p>
                  <p className="font-mono-num font-semibold text-slate-900">{fund.withdrawalRatePercent}%</p>
                </div>
                <div>
                  <p className="text-slate-500">Transaction Limits</p>
                  <p className="font-mono-num font-semibold text-slate-900">
                    {formatKsh(fund.minAmountKsh)} – {formatKsh(fund.maxAmountKsh)}
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-3">
                <button
                  type="button"
                  onClick={() => {
                    setSelectedFund(fund);
                    setTxMode('DEPOSIT');
                  }}
                  className="flex-1 py-2 px-4 bg-emerald-700 text-white text-xs font-medium rounded-lg hover:bg-emerald-800"
                >
                  Cash In via FloatLink
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setSelectedFund(fund);
                    setTxMode('WITHDRAWAL');
                  }}
                  className="flex-1 py-2 px-4 bg-slate-900 text-white text-xs font-medium rounded-lg hover:bg-slate-800"
                >
                  Cash Out via FloatLink
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* DEPOSITOR DASHBOARD */}
      {subTab === 'DEPOSITOR' && (
        <div className="space-y-5">
          {!profile ? (
            <div className="bg-white border border-slate-200 rounded-xl p-8 text-center">
              <p className="text-sm text-slate-600">Sign in to view your Cash In and Cash Out escrow requests.</p>
              <button
                type="button"
                onClick={onRequireAuth}
                className="mt-4 px-4 py-2 bg-emerald-700 text-white text-xs font-medium rounded-lg"
              >
                Sign In
              </button>
            </div>
          ) : (
            <>
              <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-100 rounded-lg w-fit">
                {(
                  [
                    ['ALL', 'All'],
                    ['CASH_IN', 'Created Cash In'],
                    ['CASH_OUT', 'Created Cash Out'],
                    ['PENDING_APPROVAL', 'Pending Approval'],
                    ['APPROVED', 'Approved'],
                    ['COMPLETED', 'Completed'],
                    ['CANCELLED', 'Cancelled'],
                  ] as const
                ).map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    onClick={() => setDepositorFilter(key)}
                    className={`px-3 py-1.5 text-xs font-medium rounded-md whitespace-nowrap shrink-0 ${
                      depositorFilter === key ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>

              {myDepositorTxs.length === 0 ? (
                <div className="bg-white border border-slate-200 rounded-xl p-8 text-center text-sm text-slate-500">
                  No matching Cash In or Cash Out requests found. Browse Funds to initiate one.
                </div>
              ) : (
                <div className="space-y-4">
                  {myDepositorTxs.map((etx) => {
                    const secret = revealedSecrets[etx.id];
                    const isTerminalBad = ['REJECTED', 'CANCELLED', 'DISPUTED'].includes(etx.status);

                    // 5-Step Progress Timeline state
                    const step1Done = true;
                    const step2Done = etx.providerConfirmed;
                    const step3Done = etx.userConfirmed;
                    const step4Done = etx.status === 'COMPLETED';
                    const step5Done = etx.status === 'COMPLETED';

                    const steps = [
                      { label: 'Created', done: step1Done },
                      { label: 'Funding Provider Approved', done: step2Done },
                      { label: 'Depositor Approved', done: step3Done },
                      { label: 'Funds Released', done: step4Done },
                      { label: 'Completed', done: step5Done },
                    ];

                    return (
                      <div key={etx.id} className="bg-white border border-slate-200 rounded-xl p-6 space-y-5">
                        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
                          <div>
                            <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
                              <span className="font-mono-num font-semibold text-slate-900">{etx.escrowCode}</span>
                              <span>·</span>
                              <span className="font-medium text-slate-800">
                                {etx.type === 'DEPOSIT' ? 'Cash In' : 'Cash Out'}
                              </span>
                              <span>·</span>
                              <span>{etx.fundName}</span>
                              <span>·</span>
                              <span className="font-mono-num">
                                {etx.createdAt ? dayjs(etx.createdAt).format('DD MMM, HH:mm') : ''}
                              </span>
                            </div>
                            <p className="mt-1 text-sm font-medium text-slate-900">
                              Funding Provider: {etx.providerName}
                            </p>
                            <p className="text-xs text-slate-600">
                              Status: <strong className="text-emerald-700">{etx.status.replaceAll('_', ' ')}</strong>
                              {etx.infoRequestedNote && ` · Provider Note: ${etx.infoRequestedNote}`}
                              {etx.rejectionReason && ` · Rejection Reason: ${etx.rejectionReason}`}
                            </p>
                          </div>

                          <div className="text-right">
                            <p className="text-xs text-slate-500">
                              Gross {formatKsh(etx.grossAmountKsh)} ({etx.ratePercent}% rate)
                            </p>
                            <p className="text-lg font-mono-num font-semibold text-slate-900">
                              Net {formatKsh(etx.netKsh)}
                            </p>
                          </div>
                        </div>

                        {/* 5-Step Progress Timeline */}
                        <div className="bg-slate-50 border border-slate-200 rounded-lg p-4">
                          <div className="grid grid-cols-1 sm:grid-cols-5 gap-3">
                            {steps.map((st, idx) => (
                              <div key={st.label} className="flex sm:flex-col items-center sm:items-start gap-2">
                                <div className="flex items-center gap-2 w-full">
                                  <span
                                    className={`w-6 h-6 rounded-md text-xs font-mono-num font-semibold flex items-center justify-center shrink-0 ${
                                      isTerminalBad && !st.done
                                        ? 'bg-red-100 text-red-700 border border-red-200'
                                        : st.done
                                          ? 'bg-emerald-700 text-white'
                                          : 'bg-white text-slate-400 border border-slate-200'
                                    }`}
                                  >
                                    {idx + 1}
                                  </span>
                                  {idx < steps.length - 1 && (
                                    <div
                                      className={`hidden sm:block h-0.5 flex-1 ${
                                        st.done ? 'bg-emerald-600' : 'bg-slate-200'
                                      }`}
                                    />
                                  )}
                                </div>
                                <span
                                  className={`text-xs ${
                                    st.done ? 'font-medium text-slate-900' : 'text-slate-500'
                                  }`}
                                >
                                  {st.label}
                                </span>
                              </div>
                            ))}
                          </div>
                        </div>

                        {secret && (
                          <div className="bg-slate-50 border border-slate-200 rounded-lg p-4 text-xs space-y-1">
                            <div className="flex items-center gap-1.5 font-medium text-slate-900">
                              <Eye className="w-3.5 h-3.5 text-emerald-700" />
                              <span>Participant-Only FloatLink Settlement Details</span>
                            </div>
                            <p className="font-mono-num text-slate-800">
                              Account: <strong>{secret.floatlinkAccount}</strong> ({secret.floatlinkAccountName})
                            </p>
                            {secret.instructions && <p className="text-slate-600">{secret.instructions}</p>}
                          </div>
                        )}

                        {!['COMPLETED', 'CANCELLED', 'REJECTED', 'RESOLVED', 'DISPUTED'].includes(etx.status) && (
                          <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-slate-100">
                            <div className="flex flex-wrap items-center gap-2">
                              <input
                                type="text"
                                placeholder="FloatLink Ref (e.g. FL-88412)"
                                value={floatlinkRefInput[etx.id] ?? etx.floatlinkReference ?? ''}
                                onChange={(e) =>
                                  setFloatlinkRefInput((prev) => ({ ...prev, [etx.id]: e.target.value }))
                                }
                                className="px-3 py-1.5 text-xs border border-slate-200 rounded-lg"
                              />
                              <input
                                type="url"
                                placeholder="Deposit Proof URL (optional)"
                                value={proofUrlInput[etx.id] ?? etx.depositProofUrl ?? ''}
                                onChange={(e) =>
                                  setProofUrlInput((prev) => ({ ...prev, [etx.id]: e.target.value }))
                                }
                                className="px-3 py-1.5 text-xs border border-slate-200 rounded-lg"
                              />

                              {etx.status === 'INFO_REQUESTED' && (
                                <button
                                  type="button"
                                  disabled={busy}
                                  onClick={() => handleDepositorAction(etx, 'SUBMIT_INFO')}
                                  className="px-4 py-1.5 bg-amber-600 text-white text-xs font-medium rounded-lg hover:bg-amber-700"
                                >
                                  Submit Proof / Info
                                </button>
                              )}

                              {etx.providerConfirmed && !etx.userConfirmed ? (
                                <button
                                  type="button"
                                  disabled={busy}
                                  onClick={() => handleDepositorAction(etx, 'CONFIRM')}
                                  className="px-4 py-1.5 bg-emerald-700 text-white text-xs font-medium rounded-lg hover:bg-emerald-800"
                                >
                                  Confirm & Release Funds
                                </button>
                              ) : (
                                <span className="text-xs text-slate-500">
                                  Awaiting Funding Provider approval before release confirmation
                                </span>
                              )}
                            </div>

                            <div className="flex items-center gap-2">
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => handleDepositorAction(etx, 'CANCEL')}
                                className="px-3 py-1.5 text-xs font-medium text-slate-700 border border-slate-200 rounded-lg hover:bg-slate-50"
                              >
                                Cancel Request
                              </button>
                              <button
                                type="button"
                                onClick={() => setDisputeTarget(etx)}
                                className="px-3 py-1.5 text-xs font-medium text-red-700 border border-red-200 rounded-lg hover:bg-red-50 inline-flex items-center gap-1"
                              >
                                <AlertTriangle className="w-3.5 h-3.5" />
                                <span>Dispute</span>
                              </button>
                            </div>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </>
          )}
        </div>
      )}

      {/* FUNDING PROVIDER DASHBOARD (TanStack Table + TanStack Virtual) */}
      {subTab === 'PROVIDER_DESK' && (
        <div className="space-y-5">
          {!profile ? (
            <div className="bg-white border border-slate-200 rounded-xl p-8 text-center">
              <p className="text-sm text-slate-600">Sign in to access your Funding Provider request desk.</p>
              <button
                type="button"
                onClick={onRequireAuth}
                className="mt-4 px-4 py-2 bg-emerald-700 text-white text-xs font-medium rounded-lg"
              >
                Sign In
              </button>
            </div>
          ) : (
            <>
              <div className="flex flex-wrap items-center justify-between gap-4">
                <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-100 rounded-lg w-fit">
                  {(
                    [
                      ['PENDING_CASH_IN', 'Pending Cash In'],
                      ['PENDING_CASH_OUT', 'Pending Cash Out'],
                      ['APPROVED', 'Approved'],
                      ['DECLINED', 'Declined'],
                      ['COMPLETED', 'Completed'],
                    ] as const
                  ).map(([key, label]) => (
                    <button
                      key={key}
                      type="button"
                      onClick={() => setProviderFilter(key)}
                      className={`px-3 py-1.5 text-xs font-medium rounded-md whitespace-nowrap shrink-0 ${
                        providerFilter === key ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>

                {myProvider && (
                  <div className="text-xs font-mono-num text-slate-600">
                    Available Collateral:{' '}
                    <strong className="text-emerald-700">{formatKsh(myProvider.availableCollateralKsh)}</strong> · Locked:{' '}
                    <strong className="text-amber-700">{formatKsh(myProvider.lockedCollateralKsh)}</strong>
                  </div>
                )}
              </div>

              <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
                {myProviderTxs.length === 0 ? (
                  <p className="p-8 text-center text-sm text-slate-500">
                    No escrow requests in this category.
                  </p>
                ) : (
                  <div ref={providerTableParentRef} className="max-h-[540px] overflow-auto">
                    <table className="w-full text-left text-xs border-collapse">
                      <thead className="bg-slate-50 text-slate-500 border-b border-slate-200 sticky top-0 z-10">
                        {providerTable.getHeaderGroups().map((hg) => (
                          <tr key={hg.id}>
                            {hg.headers.map((header) => (
                              <th key={header.id} className="py-3 px-4 font-medium whitespace-nowrap">
                                {header.isPlaceholder
                                  ? null
                                  : flexRender(header.column.columnDef.header, header.getContext())}
                              </th>
                            ))}
                          </tr>
                        ))}
                      </thead>
                      <tbody
                        className="divide-y divide-slate-100 relative"
                        style={{ height: `${rowVirtualizer.getTotalSize()}px` }}
                      >
                        {rowVirtualizer.getVirtualItems().map((virtualRow) => {
                          const row = providerRows[virtualRow.index];
                          return (
                            <tr key={row.id} className="hover:bg-slate-50/70">
                              {row.getVisibleCells().map((cell) => (
                                <td key={cell.id} className="py-3 px-4 align-middle whitespace-nowrap">
                                  {flexRender(cell.column.columnDef.cell, cell.getContext())}
                                </td>
                              ))}
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </>
          )}
        </div>
      )}

      {/* COLLATERAL & MY FUNDS */}
      {subTab === 'COLLATERAL' && (
        <div className="space-y-8">
          {!profile ? (
            <div className="bg-white border border-slate-200 rounded-xl p-8 text-center">
              <p className="text-sm text-slate-600">Sign in to apply as an Escrow (Fund) Provider or manage collateral.</p>
              <button
                type="button"
                onClick={onRequireAuth}
                className="mt-4 px-4 py-2 bg-emerald-700 text-white text-xs font-medium rounded-lg"
              >
                Sign In
              </button>
            </div>
          ) : !myProvider || myProvider.status === 'REJECTED' ? (
            <form onSubmit={handleApplyProvider} className="bg-white border border-slate-200 rounded-xl p-6 max-w-xl space-y-4">
              <div className="flex items-center gap-2 text-emerald-700 text-xs font-medium">
                <ShieldCheck className="w-4 h-4" />
                <span>Escrow (Fund) Provider Registration</span>
              </div>
              <h2 className="text-xl font-semibold text-slate-900">Become a Verified FloatLink Provider</h2>
              <p className="text-sm text-slate-600 leading-relaxed">
                Applying deducts <strong>KSH 10,000</strong> atomically from your wallet: <strong>KSH 5,000 registration fee</strong> (Treasury) + <strong>KSH 5,000 initial locked collateral</strong>. If rejected by Admin, the full KSH 10,000 is refunded to your wallet.
              </p>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Provider Desk / Business Name</label>
                <input
                  type="text"
                  required
                  value={providerBizName}
                  onChange={(e) => setProviderBizName(e.target.value)}
                  placeholder="e.g. Rift Valley FloatLink Desk"
                  className="w-full px-3.5 py-2 text-sm border border-slate-200 rounded-lg"
                />
              </div>
              <p className="text-xs text-slate-500 font-mono-num">
                Wallet Available: {formatKsh(wallet?.availableKsh || 0)} (Minimum required: KSH 10,000)
              </p>
              <button
                type="submit"
                disabled={busy || (wallet?.availableKsh || 0) < 10000}
                className="px-5 py-2.5 bg-emerald-700 text-white text-sm font-medium rounded-lg hover:bg-emerald-800 disabled:opacity-50"
              >
                {busy ? 'Submitting...' : 'Pay KSH 10,000 & Apply'}
              </button>
            </form>
          ) : (
            <>
              <div className="grid grid-cols-2 lg:grid-cols-5 gap-4">
                <div className="bg-white border border-slate-200 rounded-xl p-5">
                  <p className="text-xs text-slate-500">Provider Status</p>
                  <p className="mt-1.5 text-lg font-semibold text-emerald-700">{myProvider.status}</p>
                  <p className="text-xs text-slate-500 truncate">{myProvider.businessName}</p>
                </div>
                <div className="bg-white border border-slate-200 rounded-xl p-5">
                  <p className="text-xs text-slate-500">Total Collateral</p>
                  <p className="mt-1.5 text-lg font-semibold font-mono-num text-slate-900">
                    {formatKsh(myProvider.totalCollateralKsh)}
                  </p>
                </div>
                <div className="bg-white border border-slate-200 rounded-xl p-5">
                  <p className="text-xs text-slate-500">Available (Unlocked)</p>
                  <p className="mt-1.5 text-lg font-semibold font-mono-num text-emerald-700">
                    {formatKsh(myProvider.availableCollateralKsh)}
                  </p>
                </div>
                <div className="bg-white border border-slate-200 rounded-xl p-5">
                  <p className="text-xs text-slate-500">Locked in Escrows</p>
                  <p className="mt-1.5 text-lg font-semibold font-mono-num text-amber-700">
                    {formatKsh(myProvider.lockedCollateralKsh)}
                  </p>
                </div>
                <div className="bg-white border border-slate-200 rounded-xl p-5">
                  <p className="text-xs text-slate-500">Settled Volume</p>
                  <p className="mt-1.5 text-lg font-semibold font-mono-num text-slate-900">
                    {formatKsh(myProvider.totalVolumeKsh || 0)}
                  </p>
                </div>
              </div>

              {myProvider.status === 'ACTIVE' && (
                <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                  <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-5">
                    <h3 className="text-base font-semibold text-slate-900">Manage Provider Collateral</h3>

                    <form onSubmit={handleBuyCollateral} className="space-y-3">
                      <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg w-fit">
                        <button
                          type="button"
                          onClick={() => setCollateralMode('STANDARD_90_10')}
                          className={`px-3 py-1.5 text-xs font-medium rounded-md ${
                            collateralMode === 'STANDARD_90_10' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
                          }`}
                        >
                          Standard 90/10 Top-Up
                        </button>
                        <button
                          type="button"
                          onClick={() => setCollateralMode('DISCOUNTED')}
                          className={`px-3 py-1.5 text-xs font-medium rounded-md ${
                            collateralMode === 'DISCOUNTED' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
                          }`}
                        >
                          Discounted (KSH 90 / 100)
                        </button>
                      </div>

                      <div>
                        <label className="block text-xs font-medium text-slate-700 mb-1">
                          Collateral Credit Amount (KSH)
                        </label>
                        <input
                          type="number"
                          min={1000}
                          step={1000}
                          value={collateralAmount}
                          onChange={(e) => setCollateralAmount(Number(e.target.value))}
                          className="w-full px-3 py-2 text-sm font-mono-num border border-slate-200 rounded-lg"
                        />
                      </div>

                      <div className="text-xs text-slate-600 bg-slate-50 border border-slate-200 rounded-lg p-3 space-y-1">
                        <p>
                          You pay from wallet: <strong className="font-mono-num">{formatKsh(topUpPreview.providerPaidKsh)}</strong>
                        </p>
                        <p>
                          Platform contribution (KSH 1T cap):{' '}
                          <strong className="font-mono-num">{formatKsh(topUpPreview.platformContributionKsh)}</strong>
                        </p>
                      </div>

                      <button
                        type="submit"
                        disabled={busy}
                        className="px-4 py-2 bg-emerald-700 text-white text-xs font-medium rounded-lg hover:bg-emerald-800"
                      >
                        Purchase Collateral
                      </button>
                    </form>

                    <form onSubmit={handleReduceCollateral} className="pt-4 border-t border-slate-100 space-y-3">
                      <label className="block text-xs font-medium text-slate-700">
                        Reduce Unlocked Collateral (Back to Wallet)
                      </label>
                      <div className="flex items-center gap-2">
                        <input
                          type="number"
                          min={500}
                          max={myProvider.availableCollateralKsh}
                          value={reduceAmount}
                          onChange={(e) => setReduceAmount(Number(e.target.value))}
                          className="flex-1 px-3 py-2 text-sm font-mono-num border border-slate-200 rounded-lg"
                        />
                        <button
                          type="submit"
                          disabled={busy || myProvider.availableCollateralKsh < 500}
                          className="px-4 py-2 bg-slate-900 text-white text-xs font-medium rounded-lg hover:bg-slate-800 whitespace-nowrap shrink-0"
                        >
                          Withdraw Unlocked
                        </button>
                      </div>
                    </form>
                  </div>

                  <form onSubmit={handleCreateFund} className="bg-white border border-slate-200 rounded-xl p-6 space-y-3">
                    <div className="flex items-center gap-2">
                      <Plus className="w-4 h-4 text-emerald-700" />
                      <h3 className="text-base font-semibold text-slate-900">Create New Escrow Fund</h3>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <input
                        type="text"
                        required
                        value={fundName}
                        onChange={(e) => setFundName(e.target.value)}
                        placeholder="Fund Name (e.g. Eldoret Express)"
                        className="px-3 py-2 text-sm border border-slate-200 rounded-lg"
                      />
                      <input
                        type="text"
                        required
                        value={fundFlAcc}
                        onChange={(e) => setFundFlAcc(e.target.value)}
                        placeholder="FloatLink Account ID (Private)"
                        className="px-3 py-2 text-sm border border-slate-200 rounded-lg"
                      />
                      <input
                        type="text"
                        required
                        value={fundFlName}
                        onChange={(e) => setFundFlName(e.target.value)}
                        placeholder="FloatLink Account Name"
                        className="px-3 py-2 text-sm border border-slate-200 rounded-lg"
                      />
                      <input
                        type="text"
                        value={fundDesc}
                        onChange={(e) => setFundDesc(e.target.value)}
                        placeholder="Short fund description"
                        className="px-3 py-2 text-sm border border-slate-200 rounded-lg"
                      />
                    </div>

                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                      <div>
                        <label className="block text-[11px] text-slate-500">Deposit %</label>
                        <input
                          type="number"
                          step="0.1"
                          value={depRate}
                          onChange={(e) => setDepRate(Number(e.target.value))}
                          className="w-full px-2.5 py-1.5 text-xs font-mono-num border border-slate-200 rounded-lg"
                        />
                      </div>
                      <div>
                        <label className="block text-[11px] text-slate-500">Withdraw %</label>
                        <input
                          type="number"
                          step="0.1"
                          value={wdRate}
                          onChange={(e) => setWdRate(Number(e.target.value))}
                          className="w-full px-2.5 py-1.5 text-xs font-mono-num border border-slate-200 rounded-lg"
                        />
                      </div>
                      <div>
                        <label className="block text-[11px] text-slate-500">Min KSH</label>
                        <input
                          type="number"
                          value={minAmt}
                          onChange={(e) => setMinAmt(Number(e.target.value))}
                          className="w-full px-2.5 py-1.5 text-xs font-mono-num border border-slate-200 rounded-lg"
                        />
                      </div>
                      <div>
                        <label className="block text-[11px] text-slate-500">Max KSH</label>
                        <input
                          type="number"
                          value={maxAmt}
                          onChange={(e) => setMaxAmt(Number(e.target.value))}
                          className="w-full px-2.5 py-1.5 text-xs font-mono-num border border-slate-200 rounded-lg"
                        />
                      </div>
                    </div>

                    <input
                      type="text"
                      value={fundInstr}
                      onChange={(e) => setFundInstr(e.target.value)}
                      placeholder="FloatLink payment instructions"
                      className="w-full px-3 py-2 text-xs border border-slate-200 rounded-lg"
                    />

                    <button
                      type="submit"
                      disabled={busy}
                      className="px-4 py-2 bg-emerald-700 text-white text-xs font-medium rounded-lg hover:bg-emerald-800"
                    >
                      Publish Escrow Fund
                    </button>
                  </form>
                </div>
              )}

              {myFunds.length > 0 && (
                <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
                  <div className="px-6 py-4 border-b border-slate-100">
                    <h3 className="text-base font-semibold text-slate-900">My Funds Panel ({myFunds.length})</h3>
                  </div>
                  <div className="divide-y divide-slate-100">
                    {myFunds.map((f) => (
                      <div key={f.id} className="p-5 flex flex-wrap items-center justify-between gap-4 text-sm">
                        <div>
                          <p className="font-semibold text-slate-900">{f.name}</p>
                          <p className="text-xs text-slate-500 font-mono-num">
                            Deposit {f.depositRatePercent}% · Withdrawal {f.withdrawalRatePercent}% · Deposited{' '}
                            {formatKsh(f.totalDepositedKsh || 0)} · Withdrawn {formatKsh(f.totalWithdrawnKsh || 0)}
                          </p>
                        </div>
                        <button
                          type="button"
                          onClick={() => toggleFundStatus(f)}
                          className="px-3 py-1.5 text-xs font-medium border border-slate-200 rounded-lg hover:bg-slate-50"
                        >
                          {f.status === 'ACTIVE' ? 'Pause Fund' : 'Reactivate Fund'}
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
                <div className="px-6 py-4 border-b border-slate-100">
                  <h3 className="text-base font-semibold text-slate-900">
                    Collateral Purchase & Adjustment History ({collateralHistory.length})
                  </h3>
                </div>
                {collateralHistory.length === 0 ? (
                  <p className="p-6 text-sm text-slate-500">No collateral adjustments yet.</p>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-xs">
                      <thead className="bg-slate-50 text-slate-500 border-b border-slate-200">
                        <tr>
                          <th className="py-3 px-4">Type</th>
                          <th className="py-3 px-4">TX Code</th>
                          <th className="py-3 px-4 text-right">Collateral Delta</th>
                          <th className="py-3 px-4 text-right">Provider Paid</th>
                          <th className="py-3 px-4 text-right">Platform 10%</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {collateralHistory.map((ch) => (
                          <tr key={ch.id}>
                            <td className="py-3 px-4 font-medium text-slate-900">{ch.kind.replaceAll('_', ' ')}</td>
                            <td className="py-3 px-4 font-mono-num text-slate-600">{ch.txCode}</td>
                            <td className="py-3 px-4 text-right font-mono-num font-semibold text-slate-900">
                              {formatKsh(ch.totalCollateralDeltaKsh)}
                            </td>
                            <td className="py-3 px-4 text-right font-mono-num text-slate-700">
                              {formatKsh(ch.providerPaidKsh)}
                            </td>
                            <td className="py-3 px-4 text-right font-mono-num text-emerald-700">
                              {formatKsh(ch.platformContributionKsh)}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </>
          )}
        </div>
      )}

      {/* Transact Against Selected Fund Modal */}
      {selectedFund && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
          <form
            onSubmit={handleCreateTx}
            className="bg-white border border-slate-200 rounded-xl max-w-md w-full p-6 space-y-4"
          >
            <div className="flex items-center gap-2 text-xs text-emerald-700 font-medium">
              <Lock className="w-3.5 h-3.5" />
              <span>FloatLink Only · {txMode === 'DEPOSIT' ? 'Cash In' : 'Cash Out'}</span>
            </div>
            <h3 className="text-lg font-semibold text-slate-900">{selectedFund.name}</h3>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Amount (KSH {selectedFund.minAmountKsh.toLocaleString()} – {selectedFund.maxAmountKsh.toLocaleString()})
              </label>
              <input
                type="number"
                required
                min={selectedFund.minAmountKsh}
                max={selectedFund.maxAmountKsh}
                value={amountKsh}
                onChange={(e) => setAmountKsh(Number(e.target.value))}
                className="w-full px-3 py-2 text-sm font-mono-num border border-slate-200 rounded-lg"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Shop / Purpose Label (Optional)
              </label>
              <input
                type="text"
                value={shopContextName}
                onChange={(e) => setShopContextName(e.target.value)}
                placeholder="e.g. Enter shop name or deposit purpose"
                className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg"
              />
            </div>

            {txMode === 'DEPOSIT' ? (
              <div className="space-y-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    FloatLink Reference (Optional now, can add later)
                  </label>
                  <input
                    type="text"
                    value={depositRefInitial}
                    onChange={(e) => setDepositRefInitial(e.target.value)}
                    placeholder="FL-KE-2026-..."
                    className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Deposit Proof Receipt URL (Optional)
                  </label>
                  <input
                    type="url"
                    value={depositProofInitial}
                    onChange={(e) => setDepositProofInitial(e.target.value)}
                    placeholder="https://..."
                    className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg"
                  />
                </div>
              </div>
            ) : (
              <div className="space-y-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Your FloatLink Account ID (Private to Provider & Admin)
                  </label>
                  <input
                    type="text"
                    required
                    value={userFlAccount}
                    onChange={(e) => setUserFlAccount(e.target.value)}
                    placeholder="FL-KE-..."
                    className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Your FloatLink Account Name
                  </label>
                  <input
                    type="text"
                    required
                    value={userFlName}
                    onChange={(e) => setUserFlName(e.target.value)}
                    placeholder="Full registered name"
                    className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg"
                  />
                </div>
              </div>
            )}

            {calcPreview && (
              <div className="bg-slate-50 border border-slate-200 rounded-lg p-3 text-xs space-y-1">
                <p>
                  Applicable Rate:{' '}
                  <strong>
                    {txMode === 'DEPOSIT' ? selectedFund.depositRatePercent : selectedFund.withdrawalRatePercent}%
                  </strong>
                </p>
                <p>
                  Net {txMode === 'DEPOSIT' ? 'Wallet Credit' : 'FloatLink Payout'}:{' '}
                  <strong className="font-mono-num text-emerald-700">{formatKsh(calcPreview.netKsh)}</strong>
                </p>
              </div>
            )}

            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setSelectedFund(null)}
                className="px-4 py-2 text-xs font-medium border border-slate-200 rounded-lg"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={busy}
                className="px-4 py-2 text-xs font-medium bg-emerald-700 text-white rounded-lg hover:bg-emerald-800"
              >
                {busy ? 'Creating...' : `Create ${txMode === 'DEPOSIT' ? 'Cash In' : 'Cash Out'} Escrow`}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Provider Reject / Request Info Modal */}
      {providerActionTarget && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
          <form
            onSubmit={handleProviderModalSubmit}
            className="bg-white border border-slate-200 rounded-xl max-w-md w-full p-6 space-y-4"
          >
            <h3 className="text-lg font-semibold text-slate-900">
              {providerActionTarget.action === 'REJECT'
                ? `Reject ${providerActionTarget.etx.escrowCode}`
                : `Request More Information · ${providerActionTarget.etx.escrowCode}`}
            </h3>
            <p className="text-xs text-slate-600">
              {providerActionTarget.action === 'REJECT'
                ? 'Rejecting cancels settlement and restores reserved collateral / locked customer KSH cleanly.'
                : 'Funds remain safely locked in escrow while the customer provides updated FloatLink proof.'}
            </p>
            <textarea
              rows={3}
              required
              value={providerActionNote}
              onChange={(e) => setProviderActionNote(e.target.value)}
              placeholder={
                providerActionTarget.action === 'REJECT'
                  ? 'Reason for declining request...'
                  : 'Specify what FloatLink reference or receipt screenshot is needed...'
              }
              className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg"
            />
            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setProviderActionTarget(null)}
                className="px-4 py-2 text-xs border border-slate-200 rounded-lg"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={busy}
                className={`px-4 py-2 text-xs text-white rounded-lg ${
                  providerActionTarget.action === 'REJECT' ? 'bg-red-600' : 'bg-slate-900'
                }`}
              >
                {busy
                  ? 'Submitting...'
                  : providerActionTarget.action === 'REJECT'
                    ? 'Confirm Reject'
                    : 'Send Info Request'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Approval History Modal */}
      {historyInspectTarget && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-xl max-w-lg w-full p-6 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-semibold text-slate-900">
                Approval History · {historyInspectTarget.escrowCode}
              </h3>
              <button
                type="button"
                onClick={() => setHistoryInspectTarget(null)}
                className="p-1.5 border border-slate-200 rounded-lg text-slate-500"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="divide-y divide-slate-100 max-h-80 overflow-y-auto">
              {(historyInspectTarget.approvalHistory || []).map((h, i) => (
                <div key={`${h.timestamp}-${i}`} className="py-3 text-xs space-y-1">
                  <div className="flex items-center justify-between">
                    <span className="font-semibold text-slate-900">
                      {h.actor} ({h.role})
                    </span>
                    <span className="font-mono-num text-slate-400">
                      {dayjs(h.timestamp).format('DD MMM, HH:mm:ss')}
                    </span>
                  </div>
                  <p className="text-emerald-700 font-medium">{h.action} → {h.status}</p>
                  {h.note && <p className="text-slate-600">{h.note}</p>}
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {disputeTarget && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
          <form
            onSubmit={handleDispute}
            className="bg-white border border-slate-200 rounded-xl max-w-md w-full p-6 space-y-4"
          >
            <h3 className="text-lg font-semibold text-slate-900">Dispute {disputeTarget.escrowCode}</h3>
            <textarea
              rows={3}
              required
              value={disputeReason}
              onChange={(e) => setDisputeReason(e.target.value)}
              placeholder="Provide FloatLink reference and reason for dispute..."
              className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg"
            />
            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setDisputeTarget(null)}
                className="px-4 py-2 text-xs border border-slate-200 rounded-lg"
              >
                Cancel
              </button>
              <button type="submit" className="px-4 py-2 text-xs bg-red-600 text-white rounded-lg">
                Freeze & Submit Dispute
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
