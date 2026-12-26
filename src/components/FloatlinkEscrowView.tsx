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
  ArrowDownLeft,
  ArrowUpRight,
  Building2,
  MapPin,
  Phone,
  Mail,
  Play,
  Ban,
  Pencil,
  ChevronDown,
  ChevronUp,
  BadgeCheck,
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
  submitFundingProviderApplication,
  updateFundingProviderProfile,
} from '../lib/malipoEngine';
import { PROVIDER_PAYMENT_METHODS, PROVIDER_TYPES } from '../data/kenyaCatalog';
import {
  DropzoneMediaUploader,
  type ProcessedMediaVariant,
} from './DropzoneMediaUploader';
import type {
  CollateralHistory,
  EscrowFund,
  EscrowProvider,
  EscrowTransaction,
  FloatlinkSecret,
  ProviderApplication,
  ProviderServiceType,
  ProviderVerificationDoc,
  UserProfile,
  Wallet,
} from '../types/malipo';

interface Props {
  activeProviders: EscrowProvider[];
  funds: EscrowFund[];
  myProvider: EscrowProvider | null;
  myProviderApp: ProviderApplication | null;
  escrowTxs: EscrowTransaction[];
  collateralHistory: CollateralHistory[];
  profile: UserProfile | null;
  wallet: Wallet | null;
  onRequireAuth: () => void;
}

type EscrowSubTab =
  | 'CASH_IN'
  | 'CASH_OUT'
  | 'MY_REQUESTS'
  | 'BECOME_PROVIDER'
  | 'PROVIDER_DASHBOARD';

type ProviderFilter =
  | 'PENDING_CASH_IN'
  | 'PENDING_CASH_OUT'
  | 'PROCESSING'
  | 'APPROVED'
  | 'DECLINED_FAILED'
  | 'COMPLETED';

type DepositorFilter =
  | 'ALL'
  | 'CASH_IN'
  | 'CASH_OUT'
  | 'PENDING'
  | 'PROCESSING'
  | 'APPROVED'
  | 'COMPLETED'
  | 'FAILED_CANCELLED';

const providerColHelper = createColumnHelper<EscrowTransaction>();

function isPendingStatus(s: string) {
  return ['PENDING', 'PENDING_PROVIDER', 'INFO_REQUESTED'].includes(s);
}

function safeExternalUrl(url?: string): string | null {
  if (!url) return null;
  const trimmed = url.trim();
  if (trimmed.startsWith('https://') || trimmed.startsWith('http://')) {
    return trimmed;
  }
  return null;
}

function formatServiceLabel(service?: ProviderServiceType): string {
  if (service === 'CASH_IN') return 'Cash In Only';
  if (service === 'CASH_OUT') return 'Cash Out Only';
  return 'Cash In & Cash Out';
}

function getStatusTextClass(status: string): string {
  if (status === 'COMPLETED' || status === 'ACTIVE') return 'text-emerald-700';
  if (['REJECTED', 'CANCELLED', 'FAILED', 'DISPUTED', 'SUSPENDED'].includes(status)) {
    return 'text-red-700';
  }
  if (status === 'PROCESSING' || status === 'PROVIDER_APPROVED' || status === 'PARTIAL_CONFIRMED') {
    return 'text-blue-700';
  }
  return 'text-amber-700';
}

function providerSupports(provider: EscrowProvider, mode: 'CASH_IN' | 'CASH_OUT'): boolean {
  if (provider.status !== 'ACTIVE') return false;
  const svc = provider.servicesOffered || 'BOTH';
  return svc === 'BOTH' || svc === mode;
}

export const FloatlinkEscrowView: React.FC<Props> = ({
  activeProviders,
  funds,
  myProvider,
  myProviderApp,
  escrowTxs,
  collateralHistory,
  profile,
  wallet,
  onRequireAuth,
}) => {
  const [subTab, setSubTab] = useState<EscrowSubTab>('CASH_IN');
  const [providerFilter, setProviderFilter] = useState<ProviderFilter>('PENDING_CASH_IN');
  const [depositorFilter, setDepositorFilter] = useState<DepositorFilter>('ALL');

  // Cash In / Cash Out modal
  const [txTarget, setTxTarget] = useState<{
    provider: EscrowProvider;
    fund: EscrowFund;
    mode: 'DEPOSIT' | 'WITHDRAWAL';
  } | null>(null);
  const [amountKsh, setAmountKsh] = useState<number>(1000);
  const [selectedPaymentMethod, setSelectedPaymentMethod] = useState<string>('FloatLink Transfer');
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
    action: 'REJECT' | 'REQUEST_INFO' | 'FAIL';
  } | null>(null);
  const [providerActionNote, setProviderActionNote] = useState('');
  const [historyInspectTarget, setHistoryInspectTarget] = useState<EscrowTransaction | null>(null);
  const [showCollateralTools, setShowCollateralTools] = useState(false);

  // Become a Funding Provider application form
  const [appBusinessName, setAppBusinessName] = useState('');
  const [appProviderType, setAppProviderType] = useState<string>(PROVIDER_TYPES[0]);
  const [appContactPerson, setAppContactPerson] = useState('');
  const [appPhone, setAppPhone] = useState('');
  const [appEmail, setAppEmail] = useState('');
  const [appLocation, setAppLocation] = useState('');
  const [appDescription, setAppDescription] = useState('');
  const [appServices, setAppServices] = useState<ProviderServiceType>('BOTH');
  const [appCashInFee, setAppCashInFee] = useState<number>(0.5);
  const [appCashOutFee, setAppCashOutFee] = useState<number>(0.75);
  const [appFeeDesc, setAppFeeDesc] = useState('');
  const [appMinAmt, setAppMinAmt] = useState<number>(500);
  const [appMaxAmt, setAppMaxAmt] = useState<number>(200000);
  const [appPaymentMethods, setAppPaymentMethods] = useState<string[]>(['FloatLink Transfer']);
  const [appLogoUrl, setAppLogoUrl] = useState('');
  const [appDocs, setAppDocs] = useState<ProviderVerificationDoc[]>([]);
  const [appCashInInstr, setAppCashInInstr] = useState('');
  const [appCashOutInstr, setAppCashOutInstr] = useState('');
  const [appSettlementAcct, setAppSettlementAcct] = useState('');
  const [appSettlementAcctName, setAppSettlementAcctName] = useState('');
  const [appAdditionalInfo, setAppAdditionalInfo] = useState('');
  const [showReapplyForm, setShowReapplyForm] = useState(false);

  // Edit approved provider profile modal
  const [editProfileOpen, setEditProfileOpen] = useState(false);
  const [editName, setEditName] = useState('');
  const [editType, setEditType] = useState<string>(PROVIDER_TYPES[0]);
  const [editContact, setEditContact] = useState('');
  const [editPhone, setEditPhone] = useState('');
  const [editEmail, setEditEmail] = useState('');
  const [editLocation, setEditLocation] = useState('');
  const [editDesc, setEditDesc] = useState('');
  const [editServices, setEditServices] = useState<ProviderServiceType>('BOTH');
  const [editCashInFee, setEditCashInFee] = useState(0.5);
  const [editCashOutFee, setEditCashOutFee] = useState(0.75);
  const [editFeeDesc, setEditFeeDesc] = useState('');
  const [editMinAmt, setEditMinAmt] = useState(500);
  const [editMaxAmt, setEditMaxAmt] = useState(200000);
  const [editPaymentMethods, setEditPaymentMethods] = useState<string[]>(['FloatLink Transfer']);
  const [editLogoUrl, setEditLogoUrl] = useState('');
  const [editCashInInstr, setEditCashInInstr] = useState('');
  const [editCashOutInstr, setEditCashOutInstr] = useState('');

  // Collateral & extra funds forms
  const [collateralAmount, setCollateralAmount] = useState<number>(100000);
  const [collateralMode, setCollateralMode] = useState<'STANDARD_90_10' | 'DISCOUNTED'>('STANDARD_90_10');
  const [reduceAmount, setReduceAmount] = useState<number>(5000);
  const [fundName, setFundName] = useState('');
  const [fundDesc, setFundDesc] = useState('');
  const [depRate, setDepRate] = useState<number>(0.5);
  const [wdRate, setWdRate] = useState<number>(0.75);
  const [minAmt, setMinAmt] = useState<number>(500);
  const [maxAmt, setMaxAmt] = useState<number>(200000);
  const [fundFlAcc, setFundFlAcc] = useState('');
  const [fundFlName, setFundFlName] = useState('');
  const [fundInstr, setFundInstr] = useState('Include your Escrow Code in your payment reference.');

  const [disputeTarget, setDisputeTarget] = useState<EscrowTransaction | null>(null);
  const [disputeReason, setDisputeReason] = useState('');
  const [busy, setBusy] = useState(false);

  // Pre-fill application form from profile or existing application (for infoRequested / reapply)
  useEffect(() => {
    if (profile) {
      setAppContactPerson((prev) => prev || profile.fullName || '');
      setAppEmail((prev) => prev || profile.email || '');
      setAppPhone((prev) => prev || profile.phone || '');
    }
  }, [profile]);

  useEffect(() => {
    if (myProviderApp && showReapplyForm) {
      setAppBusinessName(myProviderApp.businessName || '');
      setAppProviderType(myProviderApp.providerType || PROVIDER_TYPES[0]);
      setAppContactPerson(myProviderApp.contactPerson || '');
      setAppPhone(myProviderApp.phone || '');
      setAppEmail(myProviderApp.email || '');
      setAppLocation(myProviderApp.location || '');
      setAppDescription(myProviderApp.description || '');
      setAppServices(myProviderApp.servicesOffered || 'BOTH');
      setAppCashInFee(myProviderApp.cashInFeePercent ?? 0);
      setAppCashOutFee(myProviderApp.cashOutFeePercent ?? 0);
      setAppFeeDesc(myProviderApp.feeDescription || '');
      setAppMinAmt(myProviderApp.minAmountKsh || 500);
      setAppMaxAmt(myProviderApp.maxAmountKsh || 200000);
      setAppPaymentMethods(
        myProviderApp.paymentMethods?.length ? myProviderApp.paymentMethods : ['FloatLink Transfer']
      );
      setAppLogoUrl(myProviderApp.logoUrl || '');
      setAppDocs(myProviderApp.verificationDocs || []);
      setAppCashInInstr(myProviderApp.cashInInstructions || '');
      setAppCashOutInstr(myProviderApp.cashOutInstructions || '');
      setAppAdditionalInfo(myProviderApp.additionalInfo || '');
    }
  }, [myProviderApp, showReapplyForm]);

  // Fetch private settlement details ONLY for transactions where user/provider is a participant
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

  const cashInProviders = useMemo(
    () => activeProviders.filter((p) => providerSupports(p, 'CASH_IN')),
    [activeProviders]
  );

  const cashOutProviders = useMemo(
    () => activeProviders.filter((p) => providerSupports(p, 'CASH_OUT')),
    [activeProviders]
  );

  const myFunds = profile ? funds.filter((f) => f.providerUid === profile.uid) : [];

  const resolveProviderFund = (provider: EscrowProvider): EscrowFund | null => {
    const byDefault = provider.defaultFundId
      ? funds.find((f) => f.id === provider.defaultFundId && f.status === 'ACTIVE')
      : undefined;
    if (byDefault) return byDefault;
    const byOwner = funds.find((f) => f.providerUid === provider.uid && f.status === 'ACTIVE');
    return byOwner || null;
  };

  const openTransactionModal = (provider: EscrowProvider, mode: 'DEPOSIT' | 'WITHDRAWAL') => {
    if (!profile) {
      onRequireAuth();
      return;
    }
    const fund = resolveProviderFund(provider);
    if (!fund) {
      toast.error('This provider has not published an active settlement desk yet. Please choose another provider or check again shortly.');
      return;
    }
    const methods =
      provider.paymentMethods && provider.paymentMethods.length > 0
        ? provider.paymentMethods
        : ['FloatLink Transfer'];
    setSelectedPaymentMethod(methods[0]);
    const suggested = Math.max(fund.minAmountKsh, Math.min(fund.maxAmountKsh, 1000));
    setAmountKsh(suggested);
    setShopContextName('');
    setDepositRefInitial('');
    setDepositProofInitial('');
    setUserFlAccount('');
    setUserFlName(profile.fullName || '');
    setTxTarget({ provider, fund, mode });
  };

  const myDepositorTxs = useMemo(() => {
    if (!profile) return [];
    const base = escrowTxs
      .filter((t) => t.userUid === profile.uid)
      .sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));
    if (depositorFilter === 'CASH_IN') return base.filter((t) => t.type === 'DEPOSIT');
    if (depositorFilter === 'CASH_OUT') return base.filter((t) => t.type === 'WITHDRAWAL');
    if (depositorFilter === 'PENDING') return base.filter((t) => isPendingStatus(t.status));
    if (depositorFilter === 'PROCESSING') return base.filter((t) => t.status === 'PROCESSING');
    if (depositorFilter === 'APPROVED')
      return base.filter((t) => ['PROVIDER_APPROVED', 'PARTIAL_CONFIRMED'].includes(t.status));
    if (depositorFilter === 'COMPLETED') return base.filter((t) => t.status === 'COMPLETED');
    if (depositorFilter === 'FAILED_CANCELLED')
      return base.filter((t) => ['FAILED', 'CANCELLED', 'REJECTED'].includes(t.status));
    return base;
  }, [escrowTxs, profile, depositorFilter]);

  const myProviderAllTxs = useMemo(
    () =>
      profile
        ? escrowTxs
            .filter((t) => t.providerUid === profile.uid)
            .sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''))
        : [],
    [escrowTxs, profile]
  );

  const myProviderTxs = useMemo(() => {
    if (providerFilter === 'PENDING_CASH_IN')
      return myProviderAllTxs.filter((t) => t.type === 'DEPOSIT' && isPendingStatus(t.status));
    if (providerFilter === 'PENDING_CASH_OUT')
      return myProviderAllTxs.filter((t) => t.type === 'WITHDRAWAL' && isPendingStatus(t.status));
    if (providerFilter === 'PROCESSING')
      return myProviderAllTxs.filter((t) => t.status === 'PROCESSING');
    if (providerFilter === 'APPROVED')
      return myProviderAllTxs.filter((t) =>
        ['PROVIDER_APPROVED', 'PARTIAL_CONFIRMED'].includes(t.status)
      );
    if (providerFilter === 'DECLINED_FAILED')
      return myProviderAllTxs.filter((t) => ['REJECTED', 'FAILED', 'CANCELLED'].includes(t.status));
    if (providerFilter === 'COMPLETED')
      return myProviderAllTxs.filter((t) => t.status === 'COMPLETED');
    return myProviderAllTxs;
  }, [myProviderAllTxs, providerFilter]);

  const providerStats = useMemo(() => {
    const pendingIn = myProviderAllTxs.filter(
      (t) => t.type === 'DEPOSIT' && isPendingStatus(t.status)
    ).length;
    const pendingOut = myProviderAllTxs.filter(
      (t) => t.type === 'WITHDRAWAL' && isPendingStatus(t.status)
    ).length;
    const processing = myProviderAllTxs.filter((t) => t.status === 'PROCESSING').length;
    const completed = myProviderAllTxs.filter((t) => t.status === 'COMPLETED');
    const completedVol = completed.reduce((acc, t) => acc + (t.grossAmountKsh || 0), 0);
    return { pendingIn, pendingOut, processing, completedCount: completed.length, completedVol };
  }, [myProviderAllTxs]);

  const handleProviderQuickAction = async (
    etx: EscrowTransaction,
    action: 'PROCESSING' | 'APPROVE'
  ) => {
    if (!profile) return;
    setBusy(true);
    try {
      const txCode = await providerEscrowAction({
        providerUid: profile.uid,
        providerLabel: profile.fullName,
        escrowTxId: etx.id,
        action,
      });
      toast.success(
        action === 'PROCESSING'
          ? `${etx.escrowCode} marked as Processing`
          : `Approved ${etx.escrowCode} (${txCode}). Awaiting customer confirmation.`
      );
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Action failed');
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
          : providerActionTarget.action === 'FAIL'
            ? `Marked ${providerActionTarget.etx.escrowCode} as Failed (${txCode})`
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
          ? `Confirmed & completed (${txCode})`
          : action === 'CANCEL'
            ? `Request cancelled (${txCode})`
            : 'Updated proof/reference submitted to provider'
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
        header: 'Request ID',
        cell: (info) => (
          <div>
            <span className="font-mono-num font-semibold text-slate-900">{info.getValue()}</span>
            <p className="text-[11px] text-slate-500">
              {info.row.original.type === 'DEPOSIT' ? 'Cash In' : 'Cash Out'} ·{' '}
              {info.row.original.paymentMethod || 'FloatLink'}
            </p>
          </div>
        ),
      }),
      providerColHelper.accessor('userName', {
        header: 'Customer',
        cell: (info) => (
          <div>
            <span className="font-medium text-slate-900">{info.getValue() || 'Member'}</span>
            {info.row.original.payoutDetailsSummary && (
              <p className="text-[11px] font-mono-num text-slate-500">
                {info.row.original.payoutDetailsSummary}
              </p>
            )}
          </div>
        ),
      }),
      providerColHelper.accessor('grossAmountKsh', {
        header: 'Amount',
        cell: (info) => (
          <div className="font-mono-num">
            <p className="font-semibold text-slate-900">{formatKsh(info.getValue())}</p>
            <p className="text-[11px] text-emerald-700">
              Net {formatKsh(info.row.original.netKsh)}
            </p>
          </div>
        ),
      }),
      providerColHelper.display({
        id: 'collateralReserved',
        header: 'Reserved',
        cell: (info) => (
          <span className="font-mono-num text-amber-700 font-medium">
            {formatKsh(info.row.original.collateralReservedKsh ?? 0)}
          </span>
        ),
      }),
      providerColHelper.accessor('createdAt', {
        header: 'Created',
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
            <span className={`font-medium ${getStatusTextClass(st)}`}>
              {st.replaceAll('_', ' ')}
            </span>
          );
        },
      }),
      providerColHelper.display({
        id: 'depositProof',
        header: 'Reference / Proof',
        cell: (info) => {
          const etx = info.row.original;
          const proofHref = safeExternalUrl(etx.depositProofUrl);
          return (
            <div className="text-[11px] space-y-0.5">
              <p className="font-mono-num text-slate-700">
                {etx.floatlinkReference ? `Ref: ${etx.floatlinkReference}` : 'No Ref'}
              </p>
              {proofHref && (
                <a
                  href={proofHref}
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
        header: 'History',
        cell: (info) => {
          const etx = info.row.original;
          return (
            <button
              type="button"
              onClick={() => setHistoryInspectTarget(etx)}
              className="px-2.5 py-1 text-[11px] font-medium border border-slate-200 rounded-md hover:bg-slate-50 inline-flex items-center gap-1"
            >
              <History className="w-3 h-3" />
              <span>{etx.approvalHistory?.length || 1}</span>
            </button>
          );
        },
      }),
      providerColHelper.display({
        id: 'actions',
        header: 'Actions',
        cell: (info) => {
          const etx = info.row.original;
          if (!['PENDING', 'PENDING_PROVIDER', 'INFO_REQUESTED', 'PROCESSING'].includes(etx.status)) {
            return <span className="text-[11px] text-slate-400">—</span>;
          }
          return (
            <div className="flex flex-wrap items-center gap-1.5">
              {etx.status !== 'PROCESSING' && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => handleProviderQuickAction(etx, 'PROCESSING')}
                  className="px-2 py-1 border border-blue-200 bg-blue-50 text-blue-700 text-[11px] font-medium rounded-md hover:bg-blue-100 inline-flex items-center gap-1"
                >
                  <Play className="w-3 h-3" />
                  <span>Process</span>
                </button>
              )}
              <button
                type="button"
                disabled={busy}
                onClick={() => handleProviderQuickAction(etx, 'APPROVE')}
                className="px-2.5 py-1 bg-emerald-700 text-white text-[11px] font-medium rounded-md hover:bg-emerald-800 inline-flex items-center gap-1"
              >
                <CheckCircle2 className="w-3 h-3" />
                <span>{etx.type === 'DEPOSIT' ? 'Confirm' : 'Approve'}</span>
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  setProviderActionTarget({ etx, action: 'REQUEST_INFO' });
                  setProviderActionNote('');
                }}
                className="px-2 py-1 border border-slate-300 text-slate-700 text-[11px] font-medium rounded-md hover:bg-slate-50 inline-flex items-center gap-1"
              >
                <MessageCircleQuestion className="w-3 h-3" />
                <span>Info</span>
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  setProviderActionTarget({ etx, action: 'FAIL' });
                  setProviderActionNote('');
                }}
                className="px-2 py-1 border border-amber-300 text-amber-800 text-[11px] font-medium rounded-md hover:bg-amber-50 inline-flex items-center gap-1"
              >
                <Ban className="w-3 h-3" />
                <span>Fail</span>
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  setProviderActionTarget({ etx, action: 'REJECT' });
                  setProviderActionNote('');
                }}
                className="px-2 py-1 bg-red-600 text-white text-[11px] font-medium rounded-md hover:bg-red-700 inline-flex items-center gap-1"
              >
                <XCircle className="w-3 h-3" />
                <span>Reject</span>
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
    if (!txTarget) return;
    if (txTarget.mode === 'WITHDRAWAL' && amountKsh > (wallet?.availableKsh || 0)) {
      toast.error('Insufficient available KSH balance in your wallet.');
      return;
    }
    setBusy(true);
    try {
      if (txTarget.mode === 'DEPOSIT') {
        const res = await initiateFundDeposit({
          userUid: profile.uid,
          userName: profile.fullName,
          fund: txTarget.fund,
          provider: txTarget.provider,
          grossAmountKsh: amountKsh,
          shopName: shopContextName.trim() || undefined,
          floatlinkReference: depositRefInitial.trim() || undefined,
          depositProofUrl: depositProofInitial.trim() || undefined,
          paymentMethod: selectedPaymentMethod,
        });
        toast.success(
          `Cash In ${res.escrowCode} submitted. Wallet will be credited only after verification.`
        );
      } else {
        const res = await initiateFundWithdrawal({
          userUid: profile.uid,
          userName: profile.fullName,
          fund: txTarget.fund,
          provider: txTarget.provider,
          grossAmountKsh: amountKsh,
          userFloatlinkAccount: userFlAccount,
          userFloatlinkName: userFlName,
          shopName: shopContextName.trim() || undefined,
          paymentMethod: selectedPaymentMethod,
        });
        toast.success(
          `Cash Out ${res.escrowCode} reserved from wallet. Awaiting provider processing.`
        );
      }
      setTxTarget(null);
      setSubTab('MY_REQUESTS');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Unable to submit request');
    } finally {
      setBusy(false);
    }
  };

  const togglePaymentMethod = (
    current: string[],
    setter: (next: string[]) => void,
    method: string
  ) => {
    if (current.includes(method)) {
      if (current.length === 1) return;
      setter(current.filter((m) => m !== method));
    } else {
      setter([...current, method]);
    }
  };

  const handleLogoUpload = (variants: ProcessedMediaVariant[]) => {
    setAppLogoUrl(variants[0]?.thumbnailDataUrl || '');
  };

  const handleDocsUpload = (variants: ProcessedMediaVariant[]) => {
    setAppDocs(
      variants.slice(0, 3).map((v) => ({
        name: v.name,
        dataUrl: v.mediumDataUrl,
        docType: 'Verification Document',
      }))
    );
  };

  const handleSubmitApplication = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!profile) return onRequireAuth();
    if (appPaymentMethods.length === 0) {
      toast.error('Select at least one supported payment method.');
      return;
    }
    setBusy(true);
    try {
      await submitFundingProviderApplication({
        uid: profile.uid,
        userId: profile.userId,
        userLabel: profile.fullName,
        businessName: appBusinessName,
        providerType: appProviderType,
        contactPerson: appContactPerson,
        phone: appPhone,
        email: appEmail,
        location: appLocation,
        description: appDescription,
        servicesOffered: appServices,
        cashInFeePercent: appCashInFee,
        cashOutFeePercent: appCashOutFee,
        feeDescription: appFeeDesc,
        minAmountKsh: appMinAmt,
        maxAmountKsh: appMaxAmt,
        paymentMethods: appPaymentMethods,
        logoUrl: appLogoUrl,
        cashInInstructions: appCashInInstr,
        cashOutInstructions: appCashOutInstr,
        settlementAccount: appSettlementAcct,
        settlementAccountName: appSettlementAcctName,
        additionalInfo: appAdditionalInfo,
        verificationDocs: appDocs,
      });
      toast.success('Funding provider application submitted for administrator review.');
      setShowReapplyForm(false);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Unable to submit application');
    } finally {
      setBusy(false);
    }
  };

  const openEditProfileModal = () => {
    if (!myProvider) return;
    setEditName(myProvider.businessName || '');
    setEditType(myProvider.providerType || PROVIDER_TYPES[0]);
    setEditContact(myProvider.contactPerson || '');
    setEditPhone(myProvider.phone || '');
    setEditEmail(myProvider.email || '');
    setEditLocation(myProvider.location || '');
    setEditDesc(myProvider.description || '');
    setEditServices(myProvider.servicesOffered || 'BOTH');
    setEditCashInFee(myProvider.cashInFeePercent ?? 0);
    setEditCashOutFee(myProvider.cashOutFeePercent ?? 0);
    setEditFeeDesc(myProvider.feeDescription || '');
    setEditMinAmt(myProvider.minAmountKsh || 500);
    setEditMaxAmt(myProvider.maxAmountKsh || 200000);
    setEditPaymentMethods(
      myProvider.paymentMethods?.length ? myProvider.paymentMethods : ['FloatLink Transfer']
    );
    setEditLogoUrl(myProvider.logoUrl || '');
    setEditCashInInstr(myProvider.cashInInstructions || '');
    setEditCashOutInstr(myProvider.cashOutInstructions || '');
    setEditProfileOpen(true);
  };

  const handleSaveProviderProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!profile || !myProvider) return;
    setBusy(true);
    try {
      await updateFundingProviderProfile(profile.uid, profile.fullName, {
        businessName: editName,
        providerType: editType,
        contactPerson: editContact,
        phone: editPhone,
        email: editEmail,
        location: editLocation,
        description: editDesc,
        servicesOffered: editServices,
        cashInFeePercent: editCashInFee,
        cashOutFeePercent: editCashOutFee,
        feeDescription: editFeeDesc,
        minAmountKsh: editMinAmt,
        maxAmountKsh: editMaxAmt,
        paymentMethods: editPaymentMethods,
        logoUrl: editLogoUrl,
        cashInInstructions: editCashInInstr,
        cashOutInstructions: editCashOutInstr,
      });
      toast.success('Business profile updated.');
      setEditProfileOpen(false);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Unable to update profile');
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
      toast.success('Settlement desk published');
      setFundName('');
      setFundDesc('');
      setFundFlAcc('');
      setFundFlName('');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to create settlement desk');
    } finally {
      setBusy(false);
    }
  };

  const toggleFundStatus = async (fund: EscrowFund) => {
    const next = fund.status === 'ACTIVE' ? 'PAUSED' : 'ACTIVE';
    await updateDoc(doc(db, 'escrowFunds', fund.id), { status: next });
    toast.success(`Settlement desk "${fund.name}" is now ${next}`);
  };

  const handleDispute = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!profile || !disputeTarget || !disputeReason.trim()) return;
    setBusy(true);
    try {
      await disputeEscrowFundTransaction(
        profile.uid,
        profile.fullName,
        disputeTarget.id,
        disputeReason.trim()
      );
      toast.success(`Dispute opened on ${disputeTarget.escrowCode}`);
      setDisputeTarget(null);
      setDisputeReason('');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Unable to submit dispute');
    } finally {
      setBusy(false);
    }
  };

  const calcPreview =
    txTarget &&
    computeFundNetKsh(
      amountKsh || 0,
      txTarget.mode === 'DEPOSIT'
        ? txTarget.fund.depositRatePercent
        : txTarget.fund.withdrawalRatePercent,
      txTarget.mode
    );

  const topUpPreview =
    collateralMode === 'STANDARD_90_10'
      ? computeStandardTopUp(collateralAmount)
      : computeDiscountedCollateral(collateralAmount);

  const pendingProviderCount = providerStats.pendingIn + providerStats.pendingOut;

  const renderProviderCard = (provider: EscrowProvider, mode: 'CASH_IN' | 'CASH_OUT') => {
    const fee =
      mode === 'CASH_IN' ? provider.cashInFeePercent ?? 0 : provider.cashOutFeePercent ?? 0;
    const minLimit = provider.minAmountKsh ?? 100;
    const maxLimit = provider.maxAmountKsh ?? 500000;
    const methods =
      provider.paymentMethods && provider.paymentMethods.length > 0
        ? provider.paymentMethods
        : ['FloatLink Transfer'];

    return (
      <div
        key={`${mode}-${provider.uid}`}
        className="bg-white border border-slate-200 rounded-xl p-6 flex flex-col gap-4"
      >
        <div className="flex items-start gap-4">
          {provider.logoUrl ? (
            <img
              src={provider.logoUrl}
              alt={provider.businessName}
              className="w-12 h-12 rounded-lg object-cover border border-slate-200 shrink-0"
            />
          ) : (
            <div className="w-12 h-12 rounded-lg bg-slate-100 border border-slate-200 flex items-center justify-center text-slate-600 shrink-0">
              <Building2 className="w-5 h-5" />
            </div>
          )}

          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-base font-semibold text-slate-900 truncate">
                {provider.businessName}
              </h3>
              <span className="inline-flex items-center gap-1 text-xs font-medium text-emerald-700 shrink-0">
                <BadgeCheck className="w-3.5 h-3.5" />
                <span>Verified</span>
              </span>
            </div>
            <p className="text-xs text-slate-500 mt-0.5">
              {provider.providerType || 'Approved Provider'} ·{' '}
              {formatServiceLabel(provider.servicesOffered)}
            </p>
          </div>
        </div>

        {provider.description && (
          <p className="text-sm text-slate-600 leading-relaxed">{provider.description}</p>
        )}

        <div className="grid grid-cols-3 gap-3 py-3 border-t border-b border-slate-100 text-xs">
          <div>
            <p className="text-slate-500">{mode === 'CASH_IN' ? 'Cash In Fee' : 'Cash Out Fee'}</p>
            <p className="font-mono-num font-semibold text-slate-900 mt-0.5">{fee}%</p>
          </div>
          <div className="col-span-2">
            <p className="text-slate-500">Transaction Limits</p>
            <p className="font-mono-num font-semibold text-slate-900 mt-0.5">
              {formatKsh(minLimit)} – {formatKsh(maxLimit)}
            </p>
          </div>
        </div>

        <div className="space-y-1.5 text-xs text-slate-600">
          <p>
            <span className="text-slate-500">Payment Methods:</span>{' '}
            <span className="font-medium text-slate-800">{methods.join(', ')}</span>
          </p>
          {provider.location && (
            <p className="flex items-center gap-1.5">
              <MapPin className="w-3.5 h-3.5 text-slate-400 shrink-0" />
              <span>{provider.location}</span>
            </p>
          )}
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 pt-0.5">
            {provider.phone && (
              <span className="inline-flex items-center gap-1">
                <Phone className="w-3.5 h-3.5 text-slate-400" />
                {provider.phone}
              </span>
            )}
            {provider.email && (
              <span className="inline-flex items-center gap-1">
                <Mail className="w-3.5 h-3.5 text-slate-400" />
                {provider.email}
              </span>
            )}
          </div>
        </div>

        <button
          type="button"
          onClick={() => openTransactionModal(provider, mode === 'CASH_IN' ? 'DEPOSIT' : 'WITHDRAWAL')}
          className={`mt-auto w-full py-2.5 px-4 text-white text-xs font-medium rounded-lg transition-colors inline-flex items-center justify-center gap-1.5 ${
            mode === 'CASH_IN'
              ? 'bg-emerald-700 hover:bg-emerald-800'
              : 'bg-slate-900 hover:bg-slate-800'
          }`}
        >
          {mode === 'CASH_IN' ? (
            <>
              <ArrowDownLeft className="w-3.5 h-3.5" />
              <span>Request Cash In</span>
            </>
          ) : (
            <>
              <ArrowUpRight className="w-3.5 h-3.5" />
              <span>Request Cash Out</span>
            </>
          )}
        </button>
      </div>
    );
  };

  return (
    <div className="space-y-8">
      <div className="flex flex-col gap-4">
        <div className="flex flex-col md:flex-row md:items-end justify-between gap-4">
          <div>
            <h1 className="text-2xl font-display font-semibold text-slate-900">
              Escrow & Funding Providers
            </h1>
            <p className="text-sm text-slate-500 mt-1">
              Verified KSH Cash In and Cash Out through admin-approved providers · Protected dual-confirmation escrow
            </p>
          </div>
          {profile && myProvider?.status !== 'ACTIVE' && (
            <button
              type="button"
              onClick={() => setSubTab('BECOME_PROVIDER')}
              className="px-4 py-2 text-xs font-medium text-emerald-700 border border-emerald-700 rounded-lg hover:bg-emerald-50 transition-colors whitespace-nowrap shrink-0 self-start md:self-auto"
            >
              Become a Funding Provider
            </button>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-100 rounded-lg w-fit">
          {(
            [
              ['CASH_IN', `Cash In (${cashInProviders.length})`],
              ['CASH_OUT', `Cash Out (${cashOutProviders.length})`],
              ['MY_REQUESTS', `My Requests (${myDepositorTxs.length})`],
              ['BECOME_PROVIDER', 'Become a Funding Provider'],
              [
                'PROVIDER_DASHBOARD',
                `Provider Dashboard${pendingProviderCount > 0 ? ` (${pendingProviderCount})` : ''}`,
              ],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              onClick={() => setSubTab(key)}
              className={`px-3.5 py-1.5 text-xs font-medium rounded-md whitespace-nowrap shrink-0 transition-colors ${
                subTab === key ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {/* CASH IN DIRECTORY */}
      {subTab === 'CASH_IN' && (
        <div className="space-y-4">
          {cashInProviders.length === 0 ? (
            <div className="bg-white border border-slate-200 rounded-xl p-10 text-center max-w-2xl mx-auto space-y-4">
              <div className="w-12 h-12 rounded-lg bg-slate-100 border border-slate-200 mx-auto flex items-center justify-center text-slate-500">
                <ArrowDownLeft className="w-5 h-5" />
              </div>
              <p className="text-base font-medium text-slate-900">
                No approved cash-in providers are currently available. Please check again later.
              </p>
              <p className="text-sm text-slate-500">
                Only administrators can approve funding providers before they appear in the public directory.
              </p>
              <button
                type="button"
                onClick={() => setSubTab('BECOME_PROVIDER')}
                className="px-5 py-2.5 bg-emerald-700 text-white text-xs font-medium rounded-lg hover:bg-emerald-800 transition-colors"
              >
                Become a Funding Provider
              </button>
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
              {cashInProviders.map((provider) => renderProviderCard(provider, 'CASH_IN'))}
            </div>
          )}
        </div>
      )}

      {/* CASH OUT DIRECTORY */}
      {subTab === 'CASH_OUT' && (
        <div className="space-y-4">
          {profile && (
            <div className="bg-white border border-slate-200 rounded-xl px-5 py-3.5 flex flex-wrap items-center justify-between gap-2 text-xs">
              <span className="text-slate-600">Your available wallet balance for Cash Out</span>
              <span className="font-mono-num font-semibold text-slate-900 text-sm">
                {formatKsh(wallet?.availableKsh || 0)}
              </span>
            </div>
          )}
          {cashOutProviders.length === 0 ? (
            <div className="bg-white border border-slate-200 rounded-xl p-10 text-center max-w-2xl mx-auto space-y-4">
              <div className="w-12 h-12 rounded-lg bg-slate-100 border border-slate-200 mx-auto flex items-center justify-center text-slate-500">
                <ArrowUpRight className="w-5 h-5" />
              </div>
              <p className="text-base font-medium text-slate-900">
                No approved cash-out providers are currently available. Please check again later.
              </p>
              <p className="text-sm text-slate-500">
                Apply to offer verified Cash Out payouts and start serving Malipo Market customers after approval.
              </p>
              <button
                type="button"
                onClick={() => setSubTab('BECOME_PROVIDER')}
                className="px-5 py-2.5 bg-emerald-700 text-white text-xs font-medium rounded-lg hover:bg-emerald-800 transition-colors"
              >
                Become a Funding Provider
              </button>
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
              {cashOutProviders.map((provider) => renderProviderCard(provider, 'CASH_OUT'))}
            </div>
          )}
        </div>
      )}

      {/* MY REQUESTS (DEPOSITOR / CUSTOMER TRACKER) */}
      {subTab === 'MY_REQUESTS' && (
        <div className="space-y-5">
          {!profile ? (
            <div className="bg-white border border-slate-200 rounded-xl p-8 text-center">
              <p className="text-sm text-slate-600">
                Sign in to view and track your Cash In and Cash Out requests.
              </p>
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
                    ['CASH_IN', 'Cash In'],
                    ['CASH_OUT', 'Cash Out'],
                    ['PENDING', 'Pending'],
                    ['PROCESSING', 'Processing'],
                    ['APPROVED', 'Awaiting My Confirm'],
                    ['COMPLETED', 'Completed'],
                    ['FAILED_CANCELLED', 'Failed / Cancelled'],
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
                  No matching Cash In or Cash Out requests found.
                </div>
              ) : (
                <div className="space-y-4">
                  {myDepositorTxs.map((etx) => {
                    const secret = revealedSecrets[etx.id];
                    const isTerminalBad = ['REJECTED', 'CANCELLED', 'FAILED', 'DISPUTED'].includes(
                      etx.status
                    );

                    const steps = [
                      { label: 'Submitted', done: true },
                      {
                        label: 'Processing',
                        done:
                          etx.status === 'PROCESSING' ||
                          etx.providerConfirmed ||
                          etx.status === 'COMPLETED',
                      },
                      { label: 'Provider Confirmed', done: etx.providerConfirmed },
                      { label: 'You Confirmed', done: etx.userConfirmed },
                      { label: 'Completed', done: etx.status === 'COMPLETED' },
                    ];

                    return (
                      <div
                        key={etx.id}
                        className="bg-white border border-slate-200 rounded-xl p-6 space-y-5"
                      >
                        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
                          <div>
                            <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
                              <span className="font-mono-num font-semibold text-slate-900">
                                {etx.escrowCode}
                              </span>
                              <span>·</span>
                              <span className="font-medium text-slate-800">
                                {etx.type === 'DEPOSIT' ? 'Cash In' : 'Cash Out'}
                              </span>
                              <span>·</span>
                              <span>{etx.paymentMethod || 'FloatLink'}</span>
                              <span>·</span>
                              <span className="font-mono-num">
                                {etx.createdAt ? dayjs(etx.createdAt).format('DD MMM, HH:mm') : ''}
                              </span>
                            </div>
                            <p className="mt-1 text-sm font-medium text-slate-900">
                              Provider: {etx.providerName}
                            </p>
                            <p className="text-xs text-slate-600 mt-0.5">
                              Status:{' '}
                              <strong className={getStatusTextClass(etx.status)}>
                                {etx.status.replaceAll('_', ' ')}
                              </strong>
                              {etx.infoRequestedNote && ` · Info Requested: ${etx.infoRequestedNote}`}
                              {etx.rejectionReason && ` · Reason: ${etx.rejectionReason}`}
                              {etx.failureReason && ` · Failure Note: ${etx.failureReason}`}
                            </p>
                          </div>

                          <div className="text-left md:text-right">
                            <p className="text-xs text-slate-500">
                              Gross {formatKsh(etx.grossAmountKsh)} ({etx.ratePercent ?? 0}% fee)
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
                              <div
                                key={st.label}
                                className="flex sm:flex-col items-center sm:items-start gap-2"
                              >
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
                              <span>Participant-Only Settlement Details</span>
                            </div>
                            <p className="font-mono-num text-slate-800">
                              Account: <strong>{secret.floatlinkAccount}</strong> (
                              {secret.floatlinkAccountName})
                            </p>
                            {secret.instructions && (
                              <p className="text-slate-600">{secret.instructions}</p>
                            )}
                          </div>
                        )}

                        {![
                          'COMPLETED',
                          'FAILED',
                          'CANCELLED',
                          'REJECTED',
                          'RESOLVED',
                          'DISPUTED',
                        ].includes(etx.status) && (
                          <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-slate-100">
                            <div className="flex flex-wrap items-center gap-2">
                              {etx.type === 'DEPOSIT' && (
                                <>
                                  <input
                                    type="text"
                                    placeholder="Payment Reference"
                                    value={floatlinkRefInput[etx.id] ?? etx.floatlinkReference ?? ''}
                                    onChange={(e) =>
                                      setFloatlinkRefInput((prev) => ({
                                        ...prev,
                                        [etx.id]: e.target.value,
                                      }))
                                    }
                                    className="px-3 py-1.5 text-xs border border-slate-200 rounded-lg"
                                  />
                                  <input
                                    type="url"
                                    placeholder="Proof Receipt URL (optional)"
                                    value={proofUrlInput[etx.id] ?? etx.depositProofUrl ?? ''}
                                    onChange={(e) =>
                                      setProofUrlInput((prev) => ({
                                        ...prev,
                                        [etx.id]: e.target.value,
                                      }))
                                    }
                                    className="px-3 py-1.5 text-xs border border-slate-200 rounded-lg"
                                  />
                                </>
                              )}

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
                                  Confirm & Complete
                                </button>
                              ) : (
                                <span className="text-xs text-slate-500">
                                  Wallet updates only after provider verification and your confirmation.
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
                                Cancel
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

      {/* BECOME A FUNDING PROVIDER APPLICATION */}
      {subTab === 'BECOME_PROVIDER' && (
        <div className="space-y-6">
          {!profile ? (
            <div className="bg-white border border-slate-200 rounded-xl p-8 text-center max-w-xl mx-auto space-y-4">
              <ShieldCheck className="w-7 h-7 text-emerald-700 mx-auto" />
              <h2 className="text-lg font-semibold text-slate-900">Become a Funding Provider</h2>
              <p className="text-sm text-slate-600">
                Sign in or create a Malipo Market account to submit your official Funding Provider application.
              </p>
              <button
                type="button"
                onClick={onRequireAuth}
                className="px-5 py-2.5 bg-emerald-700 text-white text-xs font-medium rounded-lg hover:bg-emerald-800"
              >
                Sign In to Apply
              </button>
            </div>
          ) : myProvider && !showReapplyForm ? (
            <div className="bg-white border border-slate-200 rounded-xl p-6 max-w-2xl space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <p className="text-xs text-slate-500">Application Status</p>
                  <h2 className="text-xl font-semibold text-slate-900 mt-0.5">
                    {myProvider.businessName}
                  </h2>
                </div>
                <span
                  className={`text-xs font-semibold uppercase tracking-wide ${getStatusTextClass(
                    myProvider.status
                  )}`}
                >
                  {myProvider.infoRequested
                    ? 'MORE INFO REQUESTED'
                    : myProvider.status.replaceAll('_', ' ')}
                </span>
              </div>

              {myProvider.status === 'PENDING_APPROVAL' && !myProvider.infoRequested && (
                <p className="text-sm text-slate-600 leading-relaxed">
                  Your application is awaiting administrator review. You will receive a notification as soon as a decision is made. Approved providers are automatically listed in the Cash In and/or Cash Out directory.
                </p>
              )}

              {myProvider.infoRequested && (
                <div className="bg-amber-50 border border-amber-200 rounded-lg p-4 text-xs text-amber-900 space-y-2">
                  <p className="font-semibold">Administrator requested additional information</p>
                  <p>{myProvider.adminNote || 'Please update your application details or verification documents.'}</p>
                  <button
                    type="button"
                    onClick={() => setShowReapplyForm(true)}
                    className="px-3.5 py-1.5 bg-amber-700 text-white font-medium rounded-md hover:bg-amber-800"
                  >
                    Update & Resubmit Application
                  </button>
                </div>
              )}

              {myProvider.status === 'REJECTED' && (
                <div className="bg-red-50 border border-red-200 rounded-lg p-4 text-xs text-red-900 space-y-2">
                  <p className="font-semibold">Application was not approved</p>
                  <p>{myProvider.adminNote || 'Review your information and submit an updated application if eligible.'}</p>
                  <button
                    type="button"
                    onClick={() => setShowReapplyForm(true)}
                    className="px-3.5 py-1.5 bg-slate-900 text-white font-medium rounded-md hover:bg-slate-800"
                  >
                    Edit & Reapply
                  </button>
                </div>
              )}

              {myProvider.status === 'SUSPENDED' && (
                <div className="bg-red-50 border border-red-200 rounded-lg p-4 text-xs text-red-900 space-y-1">
                  <p className="font-semibold">Your provider account is currently suspended</p>
                  <p>{myProvider.adminNote || 'Contact a Malipo Market administrator for reactivation.'}</p>
                </div>
              )}

              {myProvider.status === 'ACTIVE' && (
                <div className="space-y-3">
                  <p className="text-sm text-emerald-800">
                    Your funding provider profile is approved and live in the{' '}
                    <strong>{formatServiceLabel(myProvider.servicesOffered)}</strong> directory.
                  </p>
                  <button
                    type="button"
                    onClick={() => setSubTab('PROVIDER_DASHBOARD')}
                    className="px-4 py-2 bg-emerald-700 text-white text-xs font-medium rounded-lg hover:bg-emerald-800"
                  >
                    Open Provider Dashboard
                  </button>
                </div>
              )}
            </div>
          ) : (
            <form
              onSubmit={handleSubmitApplication}
              className="bg-white border border-slate-200 rounded-xl p-6 md:p-8 max-w-3xl space-y-6"
            >
              <div className="space-y-1">
                <div className="flex items-center gap-2 text-emerald-700 text-xs font-medium">
                  <ShieldCheck className="w-4 h-4" />
                  <span>Official Funding Provider Registration</span>
                </div>
                <h2 className="text-xl font-semibold text-slate-900">
                  Become a Funding Provider
                </h2>
                <p className="text-sm text-slate-600">
                  Applications are reviewed by Malipo Market administrators. Verification documents and full settlement account numbers remain strictly private to you and administrators.
                </p>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Full Name or Registered Business Name *
                  </label>
                  <input
                    type="text"
                    required
                    value={appBusinessName}
                    onChange={(e) => setAppBusinessName(e.target.value)}
                    placeholder="Legal or trading name"
                    className="w-full px-3.5 py-2 text-sm border border-slate-200 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Business / Provider Type *
                  </label>
                  <select
                    value={appProviderType}
                    onChange={(e) => setAppProviderType(e.target.value)}
                    className="w-full px-3.5 py-2 text-sm border border-slate-200 rounded-lg bg-white"
                  >
                    {PROVIDER_TYPES.map((t) => (
                      <option key={t} value={t}>
                        {t}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Contact Person *
                  </label>
                  <input
                    type="text"
                    required
                    value={appContactPerson}
                    onChange={(e) => setAppContactPerson(e.target.value)}
                    placeholder="Authorized representative"
                    className="w-full px-3.5 py-2 text-sm border border-slate-200 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Phone Number *
                  </label>
                  <input
                    type="tel"
                    required
                    value={appPhone}
                    onChange={(e) => setAppPhone(e.target.value)}
                    placeholder="+254 7XX XXX XXX"
                    className="w-full px-3.5 py-2 text-sm border border-slate-200 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Email Address *
                  </label>
                  <input
                    type="email"
                    required
                    value={appEmail}
                    onChange={(e) => setAppEmail(e.target.value)}
                    placeholder="desk@yourbusiness.co.ke"
                    className="w-full px-3.5 py-2 text-sm border border-slate-200 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Business Location *
                  </label>
                  <input
                    type="text"
                    required
                    value={appLocation}
                    onChange={(e) => setAppLocation(e.target.value)}
                    placeholder="Town, County (e.g. Westlands, Nairobi)"
                    className="w-full px-3.5 py-2 text-sm border border-slate-200 rounded-lg"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Provider Description *
                </label>
                <textarea
                  required
                  rows={3}
                  value={appDescription}
                  onChange={(e) => setAppDescription(e.target.value)}
                  placeholder="Describe your settlement service, operating hours, and average turnaround time..."
                  className="w-full px-3.5 py-2 text-sm border border-slate-200 rounded-lg"
                />
              </div>

              <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Services Offered *
                  </label>
                  <select
                    value={appServices}
                    onChange={(e) => setAppServices(e.target.value as ProviderServiceType)}
                    className="w-full px-3.5 py-2 text-sm border border-slate-200 rounded-lg bg-white"
                  >
                    <option value="CASH_IN">Cash In Only</option>
                    <option value="CASH_OUT">Cash Out Only</option>
                    <option value="BOTH">Both Cash In & Cash Out</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Cash In Fee (%)
                  </label>
                  <input
                    type="number"
                    min={0}
                    max={25}
                    step="0.1"
                    value={appCashInFee}
                    onChange={(e) => setAppCashInFee(Number(e.target.value))}
                    className="w-full px-3.5 py-2 text-sm font-mono-num border border-slate-200 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Cash Out Fee (%)
                  </label>
                  <input
                    type="number"
                    min={0}
                    max={25}
                    step="0.1"
                    value={appCashOutFee}
                    onChange={(e) => setAppCashOutFee(Number(e.target.value))}
                    className="w-full px-3.5 py-2 text-sm font-mono-num border border-slate-200 rounded-lg"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Min Limit (KSH) *
                  </label>
                  <input
                    type="number"
                    required
                    min={1}
                    value={appMinAmt}
                    onChange={(e) => setAppMinAmt(Number(e.target.value))}
                    className="w-full px-3.5 py-2 text-sm font-mono-num border border-slate-200 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Max Limit (KSH) *
                  </label>
                  <input
                    type="number"
                    required
                    min={1}
                    value={appMaxAmt}
                    onChange={(e) => setAppMaxAmt(Number(e.target.value))}
                    className="w-full px-3.5 py-2 text-sm font-mono-num border border-slate-200 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Fee Notes (Optional)
                  </label>
                  <input
                    type="text"
                    value={appFeeDesc}
                    onChange={(e) => setAppFeeDesc(e.target.value)}
                    placeholder="e.g. Zero hidden charges"
                    className="w-full px-3.5 py-2 text-sm border border-slate-200 rounded-lg"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-2">
                  Supported Payment Methods *
                </label>
                <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-2">
                  {PROVIDER_PAYMENT_METHODS.map((method) => {
                    const checked = appPaymentMethods.includes(method);
                    return (
                      <label
                        key={method}
                        className={`flex items-center gap-2 px-3 py-2 text-xs border rounded-lg cursor-pointer transition-colors ${
                          checked
                            ? 'border-emerald-600 bg-emerald-50/50 text-emerald-900 font-medium'
                            : 'border-slate-200 text-slate-700 hover:bg-slate-50'
                        }`}
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() =>
                            togglePaymentMethod(appPaymentMethods, setAppPaymentMethods, method)
                          }
                          className="accent-emerald-700"
                        />
                        <span>{method}</span>
                      </label>
                    );
                  })}
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-2 border-t border-slate-100">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Private Settlement Account / Paybill / FloatLink ID *
                  </label>
                  <input
                    type="text"
                    required
                    value={appSettlementAcct}
                    onChange={(e) => setAppSettlementAcct(e.target.value)}
                    placeholder="Stored privately for approved transactions only"
                    className="w-full px-3.5 py-2 text-sm border border-slate-200 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Settlement Account Name *
                  </label>
                  <input
                    type="text"
                    required
                    value={appSettlementAcctName}
                    onChange={(e) => setAppSettlementAcctName(e.target.value)}
                    placeholder="Account holder name"
                    className="w-full px-3.5 py-2 text-sm border border-slate-200 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Cash In Payment Instructions
                  </label>
                  <textarea
                    rows={2}
                    value={appCashInInstr}
                    onChange={(e) => setAppCashInInstr(e.target.value)}
                    placeholder="How customers should send funds & reference their Escrow Code"
                    className="w-full px-3.5 py-2 text-sm border border-slate-200 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Cash Out Payout Instructions
                  </label>
                  <textarea
                    rows={2}
                    value={appCashOutInstr}
                    onChange={(e) => setAppCashOutInstr(e.target.value)}
                    placeholder="Expected payout timing & details customers should provide"
                    className="w-full px-3.5 py-2 text-sm border border-slate-200 rounded-lg"
                  />
                </div>
              </div>

              <div className="space-y-4 pt-2 border-t border-slate-100">
                <DropzoneMediaUploader
                  label="Provider Logo (Optional)"
                  maxFiles={1}
                  onMediaReady={handleLogoUpload}
                />
                <DropzoneMediaUploader
                  label="Private Verification Documents (ID / Business Certificate / Agent License, up to 3 images)"
                  maxFiles={3}
                  onMediaReady={handleDocsUpload}
                />
                <p className="text-xs text-slate-500 flex items-center gap-1.5">
                  <Lock className="w-3.5 h-3.5 text-emerald-700 shrink-0" />
                  <span>
                    Verification documents are strictly private and visible only to you and platform administrators.
                  </span>
                </p>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Additional Information (Optional)
                </label>
                <textarea
                  rows={2}
                  value={appAdditionalInfo}
                  onChange={(e) => setAppAdditionalInfo(e.target.value)}
                  placeholder="Any extra business details for the review team"
                  className="w-full px-3.5 py-2 text-sm border border-slate-200 rounded-lg"
                />
              </div>

              <div className="flex flex-wrap items-center gap-3 pt-2">
                <button
                  type="submit"
                  disabled={busy}
                  className="px-6 py-2.5 bg-emerald-700 text-white text-sm font-medium rounded-lg hover:bg-emerald-800 disabled:opacity-50"
                >
                  {busy ? 'Submitting...' : 'Submit Provider Application'}
                </button>
                {showReapplyForm && (
                  <button
                    type="button"
                    onClick={() => setShowReapplyForm(false)}
                    className="px-4 py-2.5 text-xs font-medium border border-slate-200 rounded-lg text-slate-700 hover:bg-slate-50"
                  >
                    Cancel
                  </button>
                )}
              </div>
            </form>
          )}
        </div>
      )}

      {/* APPROVED PROVIDER DASHBOARD */}
      {subTab === 'PROVIDER_DASHBOARD' && (
        <div className="space-y-6">
          {!profile ? (
            <div className="bg-white border border-slate-200 rounded-xl p-8 text-center">
              <p className="text-sm text-slate-600">
                Sign in to access your Funding Provider Dashboard.
              </p>
              <button
                type="button"
                onClick={onRequireAuth}
                className="mt-4 px-4 py-2 bg-emerald-700 text-white text-xs font-medium rounded-lg"
              >
                Sign In
              </button>
            </div>
          ) : !myProvider || myProvider.status !== 'ACTIVE' ? (
            <div className="bg-white border border-slate-200 rounded-xl p-8 text-center max-w-xl mx-auto space-y-3">
              <h2 className="text-lg font-semibold text-slate-900">
                {myProvider
                  ? `Provider Status: ${myProvider.status.replaceAll('_', ' ')}`
                  : 'Not Registered as a Funding Provider'}
              </h2>
              <p className="text-sm text-slate-600">
                {myProvider
                  ? myProvider.adminNote ||
                    'Your Provider Dashboard unlocks once an administrator approves your application.'
                  : 'Submit an application to start processing Cash In and Cash Out requests on Malipo Market.'}
              </p>
              <button
                type="button"
                onClick={() => setSubTab('BECOME_PROVIDER')}
                className="px-4 py-2 bg-emerald-700 text-white text-xs font-medium rounded-lg hover:bg-emerald-800"
              >
                {myProvider ? 'View Application Status' : 'Become a Funding Provider'}
              </button>
            </div>
          ) : (
            <>
              {/* Profile Summary Bar */}
              <div className="bg-white border border-slate-200 rounded-xl p-6 flex flex-col md:flex-row md:items-center justify-between gap-4">
                <div className="flex items-start gap-4">
                  {myProvider.logoUrl ? (
                    <img
                      src={myProvider.logoUrl}
                      alt={myProvider.businessName}
                      className="w-14 h-14 rounded-lg object-cover border border-slate-200 shrink-0"
                    />
                  ) : (
                    <div className="w-14 h-14 rounded-lg bg-slate-100 border border-slate-200 flex items-center justify-center text-slate-500 shrink-0">
                      <Building2 className="w-6 h-6" />
                    </div>
                  )}
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <h2 className="text-lg font-semibold text-slate-900">
                        {myProvider.businessName}
                      </h2>
                      <span className="inline-flex items-center gap-1 text-xs font-medium text-emerald-700">
                        <BadgeCheck className="w-3.5 h-3.5" />
                        ACTIVE
                      </span>
                    </div>
                    <p className="text-xs text-slate-500 mt-0.5">
                      {formatServiceLabel(myProvider.servicesOffered)} · Cash In{' '}
                      {myProvider.cashInFeePercent ?? 0}% · Cash Out{' '}
                      {myProvider.cashOutFeePercent ?? 0}% ·{' '}
                      {myProvider.location || 'Location not set'}
                    </p>
                  </div>
                </div>

                <button
                  type="button"
                  onClick={openEditProfileModal}
                  className="px-4 py-2 border border-slate-200 rounded-lg text-xs font-medium text-slate-700 hover:bg-slate-50 inline-flex items-center gap-1.5 self-start md:self-auto shrink-0"
                >
                  <Pencil className="w-3.5 h-3.5" />
                  <span>Edit Business Profile</span>
                </button>
              </div>

              {/* KPI Strip */}
              <div className="grid grid-cols-2 lg:grid-cols-6 gap-4">
                <div className="bg-white border border-slate-200 rounded-xl p-4">
                  <p className="text-xs text-slate-500">Pending Cash In</p>
                  <p className="mt-1 text-xl font-semibold font-mono-num text-amber-700">
                    {providerStats.pendingIn}
                  </p>
                </div>
                <div className="bg-white border border-slate-200 rounded-xl p-4">
                  <p className="text-xs text-slate-500">Pending Cash Out</p>
                  <p className="mt-1 text-xl font-semibold font-mono-num text-amber-700">
                    {providerStats.pendingOut}
                  </p>
                </div>
                <div className="bg-white border border-slate-200 rounded-xl p-4">
                  <p className="text-xs text-slate-500">Processing</p>
                  <p className="mt-1 text-xl font-semibold font-mono-num text-blue-700">
                    {providerStats.processing}
                  </p>
                </div>
                <div className="bg-white border border-slate-200 rounded-xl p-4">
                  <p className="text-xs text-slate-500">Completed Volume</p>
                  <p className="mt-1 text-lg font-semibold font-mono-num text-emerald-700">
                    {formatKsh(providerStats.completedVol)}
                  </p>
                </div>
                <div className="bg-white border border-slate-200 rounded-xl p-4">
                  <p className="text-xs text-slate-500">Avail. Collateral</p>
                  <p className="mt-1 text-lg font-semibold font-mono-num text-slate-900">
                    {formatKsh(myProvider.availableCollateralKsh)}
                  </p>
                </div>
                <div className="bg-white border border-slate-200 rounded-xl p-4">
                  <p className="text-xs text-slate-500">Locked Collateral</p>
                  <p className="mt-1 text-lg font-semibold font-mono-num text-amber-700">
                    {formatKsh(myProvider.lockedCollateralKsh)}
                  </p>
                </div>
              </div>

              {/* Filter Tabs */}
              <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-100 rounded-lg w-fit">
                {(
                  [
                    ['PENDING_CASH_IN', `Pending Cash In (${providerStats.pendingIn})`],
                    ['PENDING_CASH_OUT', `Pending Cash Out (${providerStats.pendingOut})`],
                    ['PROCESSING', `Processing (${providerStats.processing})`],
                    ['APPROVED', 'Awaiting Customer'],
                    ['DECLINED_FAILED', 'Declined / Failed'],
                    ['COMPLETED', `Completed (${providerStats.completedCount})`],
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

              {/* Incoming Requests Virtualized Table */}
              <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
                {myProviderTxs.length === 0 ? (
                  <p className="p-8 text-center text-sm text-slate-500">
                    No requests in this queue.
                  </p>
                ) : (
                  <div ref={providerTableParentRef} className="max-h-[540px] overflow-auto">
                    <table className="w-full text-left text-xs border-collapse">
                      <thead className="bg-slate-50 text-slate-500 border-b border-slate-200 sticky top-0 z-10">
                        {providerTable.getHeaderGroups().map((hg) => (
                          <tr key={hg.id}>
                            {hg.headers.map((header) => (
                              <th
                                key={header.id}
                                className="py-3 px-4 font-medium whitespace-nowrap"
                              >
                                {header.isPlaceholder
                                  ? null
                                  : flexRender(
                                      header.column.columnDef.header,
                                      header.getContext()
                                    )}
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
                                <td
                                  key={cell.id}
                                  className="py-3 px-4 align-middle whitespace-nowrap"
                                >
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

              {/* Collapsible Collateral & Custom Settlement Desks */}
              <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
                <button
                  type="button"
                  onClick={() => setShowCollateralTools((prev) => !prev)}
                  className="w-full px-6 py-4 flex items-center justify-between text-left hover:bg-slate-50/70"
                >
                  <div>
                    <h3 className="text-sm font-semibold text-slate-900">
                      Collateral & Settlement Desks ({myFunds.length})
                    </h3>
                    <p className="text-xs text-slate-500">
                      Optional collateral top-ups, unlocked withdrawals, and additional settlement desks.
                    </p>
                  </div>
                  {showCollateralTools ? (
                    <ChevronUp className="w-4 h-4 text-slate-500" />
                  ) : (
                    <ChevronDown className="w-4 h-4 text-slate-500" />
                  )}
                </button>

                {showCollateralTools && (
                  <div className="p-6 border-t border-slate-100 space-y-6">
                    <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                      <div className="space-y-4">
                        <h4 className="text-sm font-semibold text-slate-900">
                          Manage Provider Collateral
                        </h4>
                        <form onSubmit={handleBuyCollateral} className="space-y-3">
                          <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg w-fit">
                            <button
                              type="button"
                              onClick={() => setCollateralMode('STANDARD_90_10')}
                              className={`px-3 py-1.5 text-xs font-medium rounded-md ${
                                collateralMode === 'STANDARD_90_10'
                                  ? 'bg-white text-slate-900 shadow-xs'
                                  : 'text-slate-600'
                              }`}
                            >
                              Standard 90/10
                            </button>
                            <button
                              type="button"
                              onClick={() => setCollateralMode('DISCOUNTED')}
                              className={`px-3 py-1.5 text-xs font-medium rounded-md ${
                                collateralMode === 'DISCOUNTED'
                                  ? 'bg-white text-slate-900 shadow-xs'
                                  : 'text-slate-600'
                              }`}
                            >
                              Discounted (90/100)
                            </button>
                          </div>
                          <input
                            type="number"
                            min={1000}
                            step={1000}
                            value={collateralAmount}
                            onChange={(e) => setCollateralAmount(Number(e.target.value))}
                            className="w-full px-3 py-2 text-sm font-mono-num border border-slate-200 rounded-lg"
                          />
                          <div className="text-xs text-slate-600 bg-slate-50 border border-slate-200 rounded-lg p-3 space-y-1">
                            <p>
                              You pay from wallet:{' '}
                              <strong className="font-mono-num">
                                {formatKsh(topUpPreview.providerPaidKsh)}
                              </strong>
                            </p>
                            <p>
                              Platform contribution:{' '}
                              <strong className="font-mono-num">
                                {formatKsh(topUpPreview.platformContributionKsh)}
                              </strong>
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

                        <form
                          onSubmit={handleReduceCollateral}
                          className="pt-4 border-t border-slate-100 space-y-2"
                        >
                          <label className="block text-xs font-medium text-slate-700">
                            Withdraw Unlocked Collateral to Wallet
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
                              className="px-4 py-2 bg-slate-900 text-white text-xs font-medium rounded-lg hover:bg-slate-800 disabled:opacity-50 whitespace-nowrap"
                            >
                              Withdraw
                            </button>
                          </div>
                        </form>
                      </div>

                      <form onSubmit={handleCreateFund} className="space-y-3">
                        <div className="flex items-center gap-2">
                          <Plus className="w-4 h-4 text-emerald-700" />
                          <h4 className="text-sm font-semibold text-slate-900">
                            Add Settlement Desk
                          </h4>
                        </div>
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                          <input
                            type="text"
                            required
                            value={fundName}
                            onChange={(e) => setFundName(e.target.value)}
                            placeholder="Desk Name"
                            className="px-3 py-2 text-sm border border-slate-200 rounded-lg"
                          />
                          <input
                            type="text"
                            required
                            value={fundFlAcc}
                            onChange={(e) => setFundFlAcc(e.target.value)}
                            placeholder="Account / FloatLink ID (Private)"
                            className="px-3 py-2 text-sm border border-slate-200 rounded-lg"
                          />
                          <input
                            type="text"
                            required
                            value={fundFlName}
                            onChange={(e) => setFundFlName(e.target.value)}
                            placeholder="Account Name"
                            className="px-3 py-2 text-sm border border-slate-200 rounded-lg"
                          />
                          <input
                            type="text"
                            value={fundDesc}
                            onChange={(e) => setFundDesc(e.target.value)}
                            placeholder="Short description"
                            className="px-3 py-2 text-sm border border-slate-200 rounded-lg"
                          />
                        </div>
                        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                          <div>
                            <label className="block text-[11px] text-slate-500">Cash In %</label>
                            <input
                              type="number"
                              step="0.1"
                              value={depRate}
                              onChange={(e) => setDepRate(Number(e.target.value))}
                              className="w-full px-2.5 py-1.5 text-xs font-mono-num border border-slate-200 rounded-lg"
                            />
                          </div>
                          <div>
                            <label className="block text-[11px] text-slate-500">Cash Out %</label>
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
                          placeholder="Payment instructions"
                          className="w-full px-3 py-2 text-xs border border-slate-200 rounded-lg"
                        />
                        <button
                          type="submit"
                          disabled={busy}
                          className="px-4 py-2 bg-emerald-700 text-white text-xs font-medium rounded-lg hover:bg-emerald-800"
                        >
                          Publish Settlement Desk
                        </button>
                      </form>
                    </div>

                    {myFunds.length > 0 && (
                      <div className="border border-slate-200 rounded-lg divide-y divide-slate-100">
                        {myFunds.map((f) => (
                          <div
                            key={f.id}
                            className="p-4 flex flex-wrap items-center justify-between gap-4 text-xs"
                          >
                            <div>
                              <p className="font-semibold text-slate-900">{f.name}</p>
                              <p className="text-slate-500 font-mono-num">
                                Cash In {f.depositRatePercent}% · Cash Out {f.withdrawalRatePercent}% ·{' '}
                                Deposited {formatKsh(f.totalDepositedKsh || 0)} · Withdrawn{' '}
                                {formatKsh(f.totalWithdrawnKsh || 0)}
                              </p>
                            </div>
                            <button
                              type="button"
                              onClick={() => toggleFundStatus(f)}
                              className="px-3 py-1.5 font-medium border border-slate-200 rounded-lg hover:bg-slate-50"
                            >
                              {f.status === 'ACTIVE' ? 'Pause Desk' : 'Reactivate Desk'}
                            </button>
                          </div>
                        ))}
                      </div>
                    )}

                    {collateralHistory.length > 0 && (
                      <div className="overflow-x-auto border border-slate-200 rounded-lg">
                        <table className="w-full text-left text-xs">
                          <thead className="bg-slate-50 text-slate-500 border-b border-slate-200">
                            <tr>
                              <th className="py-2.5 px-4">Type</th>
                              <th className="py-2.5 px-4">TX Code</th>
                              <th className="py-2.5 px-4 text-right">Collateral Delta</th>
                              <th className="py-2.5 px-4 text-right">Provider Paid</th>
                              <th className="py-2.5 px-4 text-right">Platform 10%</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-100">
                            {collateralHistory.map((ch) => (
                              <tr key={ch.id}>
                                <td className="py-2.5 px-4 font-medium text-slate-900">
                                  {ch.kind.replaceAll('_', ' ')}
                                </td>
                                <td className="py-2.5 px-4 font-mono-num text-slate-600">
                                  {ch.txCode}
                                </td>
                                <td className="py-2.5 px-4 text-right font-mono-num font-semibold text-slate-900">
                                  {formatKsh(ch.totalCollateralDeltaKsh)}
                                </td>
                                <td className="py-2.5 px-4 text-right font-mono-num text-slate-700">
                                  {formatKsh(ch.providerPaidKsh)}
                                </td>
                                <td className="py-2.5 px-4 text-right font-mono-num text-emerald-700">
                                  {formatKsh(ch.platformContributionKsh)}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </div>
                )}
              </div>
            </>
          )}
        </div>
      )}

      {/* Cash In / Cash Out Modal */}
      {txTarget && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
          <form
            onSubmit={handleCreateTx}
            className="bg-white border border-slate-200 rounded-xl max-w-lg w-full max-h-[92vh] overflow-y-auto p-6 space-y-4"
          >
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2 text-xs text-emerald-700 font-medium">
                <Lock className="w-3.5 h-3.5" />
                <span>{txTarget.mode === 'DEPOSIT' ? 'Cash In Request' : 'Cash Out Request'}</span>
              </div>
              <button
                type="button"
                onClick={() => setTxTarget(null)}
                className="p-1 text-slate-500 hover:text-slate-800"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div>
              <h3 className="text-lg font-semibold text-slate-900">
                {txTarget.provider.businessName}
              </h3>
              <p className="text-xs text-slate-500">
                {txTarget.provider.location || 'Verified Provider'}
              </p>
            </div>

            {(txTarget.mode === 'DEPOSIT'
              ? txTarget.provider.cashInInstructions
              : txTarget.provider.cashOutInstructions) && (
              <div className="bg-slate-50 border border-slate-200 rounded-lg p-3 text-xs text-slate-700">
                <p className="font-semibold text-slate-900 mb-0.5">Provider Instructions</p>
                <p>
                  {txTarget.mode === 'DEPOSIT'
                    ? txTarget.provider.cashInInstructions
                    : txTarget.provider.cashOutInstructions}
                </p>
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Amount (KSH {txTarget.fund.minAmountKsh.toLocaleString()} –{' '}
                  {txTarget.fund.maxAmountKsh.toLocaleString()})
                </label>
                <input
                  type="number"
                  required
                  min={txTarget.fund.minAmountKsh}
                  max={txTarget.fund.maxAmountKsh}
                  value={amountKsh}
                  onChange={(e) => setAmountKsh(Number(e.target.value))}
                  className="w-full px-3 py-2 text-sm font-mono-num border border-slate-200 rounded-lg"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Payment Method
                </label>
                <select
                  value={selectedPaymentMethod}
                  onChange={(e) => setSelectedPaymentMethod(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg bg-white"
                >
                  {(txTarget.provider.paymentMethods?.length
                    ? txTarget.provider.paymentMethods
                    : ['FloatLink Transfer']
                  ).map((m) => (
                    <option key={m} value={m}>
                      {m}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {txTarget.mode === 'WITHDRAWAL' && (
              <p className="text-xs font-mono-num text-slate-600">
                Available Wallet Balance: <strong>{formatKsh(wallet?.availableKsh || 0)}</strong>
              </p>
            )}

            {txTarget.mode === 'DEPOSIT' ? (
              <div className="space-y-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Payment Reference (if already sent)
                  </label>
                  <input
                    type="text"
                    value={depositRefInitial}
                    onChange={(e) => setDepositRefInitial(e.target.value)}
                    placeholder="Transaction reference code"
                    className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Payment Proof URL (Optional)
                  </label>
                  <input
                    type="url"
                    value={depositProofInitial}
                    onChange={(e) => setDepositProofInitial(e.target.value)}
                    placeholder="https://..."
                    className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg"
                  />
                </div>
                <p className="text-xs text-slate-500">
                  Submitting a Cash In request does not credit your wallet automatically. Funds are credited only after verified confirmation.
                </p>
              </div>
            ) : (
              <div className="space-y-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Payout Account / Phone / FloatLink ID (Private) *
                  </label>
                  <input
                    type="text"
                    required
                    value={userFlAccount}
                    onChange={(e) => setUserFlAccount(e.target.value)}
                    placeholder="Account number or phone"
                    className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Account Holder Name *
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
                <p className="text-xs text-slate-500">
                  Requested KSH is reserved from your wallet immediately to prevent duplicate withdrawals. If rejected, failed, or cancelled, it is refunded automatically.
                </p>
              </div>
            )}

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Purpose / Note (Optional)
              </label>
              <input
                type="text"
                value={shopContextName}
                onChange={(e) => setShopContextName(e.target.value)}
                placeholder="e.g. Wallet funding for order"
                className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg"
              />
            </div>

            {calcPreview && (
              <div className="bg-slate-50 border border-slate-200 rounded-lg p-3 text-xs space-y-1">
                <p>
                  Provider Fee:{' '}
                  <strong>
                    {txTarget.mode === 'DEPOSIT'
                      ? txTarget.fund.depositRatePercent
                      : txTarget.fund.withdrawalRatePercent}
                    %
                  </strong>{' '}
                  ({formatKsh(Math.max(0, (amountKsh || 0) - calcPreview.netKsh))})
                </p>
                <p>
                  Estimated Net {txTarget.mode === 'DEPOSIT' ? 'Wallet Credit' : 'Payout'}:{' '}
                  <strong className="font-mono-num text-emerald-700">
                    {formatKsh(calcPreview.netKsh)}
                  </strong>
                </p>
              </div>
            )}

            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setTxTarget(null)}
                className="px-4 py-2 text-xs font-medium border border-slate-200 rounded-lg"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={busy}
                className="px-4 py-2 text-xs font-medium bg-emerald-700 text-white rounded-lg hover:bg-emerald-800 disabled:opacity-50"
              >
                {busy
                  ? 'Submitting...'
                  : txTarget.mode === 'DEPOSIT'
                    ? 'Submit Cash In Request'
                    : 'Reserve & Request Cash Out'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Edit Approved Provider Profile Modal */}
      {editProfileOpen && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
          <form
            onSubmit={handleSaveProviderProfile}
            className="bg-white border border-slate-200 rounded-xl max-w-2xl w-full max-h-[92vh] overflow-y-auto p-6 space-y-4"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-lg font-semibold text-slate-900">Edit Business Profile</h3>
              <button
                type="button"
                onClick={() => setEditProfileOpen(false)}
                className="p-1 text-slate-500"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <input
                type="text"
                required
                value={editName}
                onChange={(e) => setEditName(e.target.value)}
                placeholder="Business Name"
                className="px-3 py-2 text-sm border border-slate-200 rounded-lg"
              />
              <select
                value={editType}
                onChange={(e) => setEditType(e.target.value)}
                className="px-3 py-2 text-sm border border-slate-200 rounded-lg bg-white"
              >
                {PROVIDER_TYPES.map((t) => (
                  <option key={t} value={t}>
                    {t}
                  </option>
                ))}
              </select>
              <input
                type="text"
                required
                value={editContact}
                onChange={(e) => setEditContact(e.target.value)}
                placeholder="Contact Person"
                className="px-3 py-2 text-sm border border-slate-200 rounded-lg"
              />
              <input
                type="tel"
                required
                value={editPhone}
                onChange={(e) => setEditPhone(e.target.value)}
                placeholder="Phone"
                className="px-3 py-2 text-sm border border-slate-200 rounded-lg"
              />
              <input
                type="email"
                required
                value={editEmail}
                onChange={(e) => setEditEmail(e.target.value)}
                placeholder="Email"
                className="px-3 py-2 text-sm border border-slate-200 rounded-lg"
              />
              <input
                type="text"
                required
                value={editLocation}
                onChange={(e) => setEditLocation(e.target.value)}
                placeholder="Location"
                className="px-3 py-2 text-sm border border-slate-200 rounded-lg"
              />
            </div>

            <textarea
              required
              rows={2}
              value={editDesc}
              onChange={(e) => setEditDesc(e.target.value)}
              placeholder="Business description"
              className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg"
            />

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <select
                value={editServices}
                onChange={(e) => setEditServices(e.target.value as ProviderServiceType)}
                className="px-3 py-2 text-sm border border-slate-200 rounded-lg bg-white"
              >
                <option value="CASH_IN">Cash In Only</option>
                <option value="CASH_OUT">Cash Out Only</option>
                <option value="BOTH">Both Cash In & Out</option>
              </select>
              <input
                type="number"
                step="0.1"
                min={0}
                max={25}
                value={editCashInFee}
                onChange={(e) => setEditCashInFee(Number(e.target.value))}
                placeholder="Cash In %"
                className="px-3 py-2 text-sm font-mono-num border border-slate-200 rounded-lg"
              />
              <input
                type="number"
                step="0.1"
                min={0}
                max={25}
                value={editCashOutFee}
                onChange={(e) => setEditCashOutFee(Number(e.target.value))}
                placeholder="Cash Out %"
                className="px-3 py-2 text-sm font-mono-num border border-slate-200 rounded-lg"
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <input
                type="number"
                min={1}
                value={editMinAmt}
                onChange={(e) => setEditMinAmt(Number(e.target.value))}
                placeholder="Min KSH"
                className="px-3 py-2 text-sm font-mono-num border border-slate-200 rounded-lg"
              />
              <input
                type="number"
                min={1}
                value={editMaxAmt}
                onChange={(e) => setEditMaxAmt(Number(e.target.value))}
                placeholder="Max KSH"
                className="px-3 py-2 text-sm font-mono-num border border-slate-200 rounded-lg"
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              {PROVIDER_PAYMENT_METHODS.map((m) => (
                <label
                  key={m}
                  className="flex items-center gap-2 text-xs px-3 py-1.5 border border-slate-200 rounded-lg cursor-pointer"
                >
                  <input
                    type="checkbox"
                    checked={editPaymentMethods.includes(m)}
                    onChange={() =>
                      togglePaymentMethod(editPaymentMethods, setEditPaymentMethods, m)
                    }
                    className="accent-emerald-700"
                  />
                  <span>{m}</span>
                </label>
              ))}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <textarea
                rows={2}
                value={editCashInInstr}
                onChange={(e) => setEditCashInInstr(e.target.value)}
                placeholder="Cash In Instructions"
                className="px-3 py-2 text-xs border border-slate-200 rounded-lg"
              />
              <textarea
                rows={2}
                value={editCashOutInstr}
                onChange={(e) => setEditCashOutInstr(e.target.value)}
                placeholder="Cash Out Instructions"
                className="px-3 py-2 text-xs border border-slate-200 rounded-lg"
              />
            </div>

            <DropzoneMediaUploader
              label="Replace Logo (Optional)"
              maxFiles={1}
              onMediaReady={(variants) => {
                if (variants[0]?.thumbnailDataUrl) setEditLogoUrl(variants[0].thumbnailDataUrl);
              }}
            />

            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setEditProfileOpen(false)}
                className="px-4 py-2 text-xs border border-slate-200 rounded-lg"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={busy}
                className="px-4 py-2 text-xs font-medium bg-emerald-700 text-white rounded-lg hover:bg-emerald-800 disabled:opacity-50"
              >
                {busy ? 'Saving...' : 'Save Changes'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Provider Reject / Request Info / Fail Modal */}
      {providerActionTarget && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
          <form
            onSubmit={handleProviderModalSubmit}
            className="bg-white border border-slate-200 rounded-xl max-w-md w-full p-6 space-y-4"
          >
            <h3 className="text-lg font-semibold text-slate-900">
              {providerActionTarget.action === 'REJECT'
                ? `Reject ${providerActionTarget.etx.escrowCode}`
                : providerActionTarget.action === 'FAIL'
                  ? `Mark Failed · ${providerActionTarget.etx.escrowCode}`
                  : `Request Info · ${providerActionTarget.etx.escrowCode}`}
            </h3>
            <p className="text-xs text-slate-600">
              {providerActionTarget.action === 'REQUEST_INFO'
                ? 'Notify the customer to provide a clearer payment reference or receipt.'
                : 'Reserved funds or locked customer balance will be automatically restored.'}
            </p>
            <textarea
              rows={3}
              required
              value={providerActionNote}
              onChange={(e) => setProviderActionNote(e.target.value)}
              placeholder="Enter a clear note for the customer..."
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
                  providerActionTarget.action === 'REJECT'
                    ? 'bg-red-600'
                    : providerActionTarget.action === 'FAIL'
                      ? 'bg-amber-700'
                      : 'bg-slate-900'
                }`}
              >
                {busy ? 'Submitting...' : 'Confirm'}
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
                History · {historyInspectTarget.escrowCode}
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
                  <p className="text-emerald-700 font-medium">
                    {h.action} → {h.status}
                  </p>
                  {h.note && <p className="text-slate-600">{h.note}</p>}
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* Dispute Modal */}
      {disputeTarget && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
          <form
            onSubmit={handleDispute}
            className="bg-white border border-slate-200 rounded-xl max-w-md w-full p-6 space-y-4"
          >
            <h3 className="text-lg font-semibold text-slate-900">
              Dispute {disputeTarget.escrowCode}
            </h3>
            <textarea
              rows={3}
              required
              value={disputeReason}
              onChange={(e) => setDisputeReason(e.target.value)}
              placeholder="Provide payment reference and reason for dispute..."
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
              <button
                type="submit"
                disabled={busy}
                className="px-4 py-2 text-xs bg-red-600 text-white rounded-lg"
              >
                Freeze & Submit Dispute
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
