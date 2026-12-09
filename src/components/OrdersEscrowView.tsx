import React, { useMemo, useState } from 'react';
import { flexRender } from '@tanstack/react-table';
import {
  legacyCreateColumnHelper as createColumnHelper,
  getCoreRowModel,
  useLegacyTable as useReactTable,
  type LegacyColumnDef,
} from '@tanstack/react-table/legacy';
import dayjs from 'dayjs';
import {
  ShieldCheck,
  AlertTriangle,
  CheckCircle2,
  Truck,
  PackageCheck,
  PackageX,
  MessageSquareWarning,
  XCircle,
} from 'lucide-react';
import { toast } from 'sonner';
import { computeMarketplaceSettlement, formatKsh } from '../lib/money';
import {
  advanceOrderEscrowState,
  customerConfirmTrade,
  openOrderDisputeCase,
  payOrderInstallment,
  shopOwnerTradeAction,
} from '../lib/malipoEngine';
import { DropzoneMediaUploader, type ProcessedMediaVariant } from './DropzoneMediaUploader';
import { DisputeDossierModal } from './DisputeDossierModal';
import type { DisputeCase, Order, UserProfile, Wallet } from '../types/malipo';

interface Props {
  orders: Order[];
  disputes: DisputeCase[];
  profile: UserProfile | null;
  wallet: Wallet | null;
  isAdmin: boolean;
  onRequireAuth: () => void;
}

const sellerColHelper = createColumnHelper<Order>();

export const OrdersEscrowView: React.FC<Props> = ({
  orders,
  disputes,
  profile,
  wallet,
  isAdmin,
  onRequireAuth,
}) => {
  const [roleTab, setRoleTab] = useState<'BUYER' | 'SELLER'>('BUYER');
  const [installmentInput, setInstallmentInput] = useState<Record<string, number>>({});
  const [disputeModalOrder, setDisputeModalOrder] = useState<Order | null>(null);
  const [disputeReason, setDisputeReason] = useState('');
  const [disputeEvidence, setDisputeEvidence] = useState<ProcessedMediaVariant[]>([]);
  const [activeDossier, setActiveDossier] = useState<DisputeCase | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const buyerOrders = useMemo(
    () =>
      profile
        ? orders
            .filter((o) => o.buyerUid === profile.uid)
            .sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''))
        : [],
    [orders, profile]
  );

  const sellerOrders = useMemo(
    () =>
      profile
        ? orders
            .filter((o) => o.sellerUid === profile.uid)
            .sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''))
        : [],
    [orders, profile]
  );

  const handlePayInstallment = async (order: Order) => {
    if (!profile) return;
    const amount = installmentInput[order.id] || Math.min(order.installmentAmountKsh || 10000, order.remainingKsh);
    setBusyId(order.id);
    try {
      const txCode = await payOrderInstallment(profile.uid, profile.fullName, order.id, amount);
      toast.success(`Installment paid (${txCode})`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Payment failed');
    } finally {
      setBusyId(null);
    }
  };

  const handleCustomerConfirmTrade = async (order: Order) => {
    if (!profile) return;
    setBusyId(order.id);
    try {
      const txCode = await customerConfirmTrade({
        buyerUid: profile.uid,
        buyerName: profile.fullName,
        orderId: order.id,
      });
      toast.success(`Trade confirmed (${txCode}). Escrow & installments active.`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Confirmation failed');
    } finally {
      setBusyId(null);
    }
  };

  const handleShopTradeAction = async (
    order: Order,
    action: 'APPROVE_TRADE' | 'REJECT_TRADE' | 'CONFIRM_AVAILABLE' | 'MARK_UNAVAILABLE'
  ) => {
    if (!profile) return;
    setBusyId(order.id);
    try {
      const txCode = await shopOwnerTradeAction({
        sellerUid: profile.uid,
        sellerLabel: profile.fullName,
        orderId: order.id,
        action,
      });
      const msgMap = {
        APPROVE_TRADE: `Trade ${order.orderCode} approved (${txCode})`,
        REJECT_TRADE: `Trade ${order.orderCode} rejected & buyer refunded (${txCode})`,
        CONFIRM_AVAILABLE: `Confirmed product available for ${order.orderCode}`,
        MARK_UNAVAILABLE: `Marked ${order.orderCode} unavailable — customer notified to open dispute`,
      };
      toast.success(msgMap[action]);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Shop action failed');
    } finally {
      setBusyId(null);
    }
  };

  const handleStateAction = async (
    order: Order,
    action: 'PAYMENT_COMPLETED' | 'SELLER_APPROVED' | 'GOODS_DELIVERED' | 'GOODS_RECEIVED'
  ) => {
    if (!profile) return;
    setBusyId(order.id);
    try {
      const txCode = await advanceOrderEscrowState({
        actorUid: profile.uid,
        actorLabel: profile.fullName,
        orderId: order.id,
        action,
      });
      toast.success(
        action === 'GOODS_RECEIVED'
          ? `Escrow released to seller (${txCode})`
          : `Order ${order.orderCode} updated`
      );
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Unable to update order state');
    } finally {
      setBusyId(null);
    }
  };

  const handleOpenDisputeCase = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!profile || !disputeModalOrder || !disputeReason.trim()) return;
    setBusyId(disputeModalOrder.id);
    try {
      const res = await openOrderDisputeCase({
        actorUid: profile.uid,
        actorLabel: profile.fullName,
        order: disputeModalOrder,
        reason: disputeReason.trim(),
        evidenceUrls: disputeEvidence.map((ev) => ev.thumbnailDataUrl),
      });
      toast.success(`Dispute ${res.disputeCode} opened. Escrow frozen for resolution.`);
      setDisputeModalOrder(null);
      setDisputeReason('');
      setDisputeEvidence([]);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to open dispute');
    } finally {
      setBusyId(null);
    }
  };

  const sellerColumns = useMemo(
    () => [
      sellerColHelper.accessor('orderCode', {
        header: 'Order / Trade ID',
        cell: (info) => (
          <div>
            <p className="font-mono-num font-semibold text-slate-900">{info.getValue()}</p>
            <p className="font-mono-num text-[11px] text-slate-500">{info.row.original.escrowCode}</p>
          </div>
        ),
      }),
      sellerColHelper.accessor('buyerName', {
        header: 'Customer',
        cell: (info) => (
          <div>
            <p className="font-medium text-slate-900">{info.getValue() || 'Customer'}</p>
            <p className="text-[11px] text-slate-500">
              {info.row.original.createdAt ? dayjs(info.row.original.createdAt).format('DD MMM, HH:mm') : ''}
            </p>
          </div>
        ),
      }),
      sellerColHelper.display({
        id: 'productSnapshot',
        header: 'Product (Snapshot)',
        cell: (info) => {
          const o = info.row.original;
          const snapName = o.productSnapshot?.productName || o.productName || 'Product';
          return (
            <div className="max-w-xs">
              <p className="font-medium text-slate-900 truncate">{snapName}</p>
              <p className="font-mono-num text-[11px] text-slate-500">
                Original Price {formatKsh(o.productSnapshot?.originalPriceKsh || o.totalPriceKsh)}
              </p>
            </div>
          );
        },
      }),
      sellerColHelper.display({
        id: 'installmentProgress',
        header: 'Installment Progress',
        cell: (info) => {
          const o = info.row.original;
          const pct = o.totalPriceKsh > 0 ? Math.min(100, Math.round((o.paidKsh / o.totalPriceKsh) * 100)) : 100;
          return (
            <div className="w-36 space-y-1">
              <div className="flex justify-between text-[11px] font-mono-num">
                <span>{formatKsh(o.paidKsh)}</span>
                <span>{pct}%</span>
              </div>
              <div className="w-full h-1.5 bg-slate-100 rounded-full overflow-hidden">
                <div className="h-full bg-emerald-600" style={{ width: `${pct}%` }} />
              </div>
            </div>
          );
        },
      }),
      sellerColHelper.accessor('remainingKsh', {
        header: 'Remaining Balance',
        cell: (info) => (
          <span className="font-mono-num font-semibold text-slate-900">
            {formatKsh(info.getValue())}
          </span>
        ),
      }),
      sellerColHelper.accessor('status', {
        header: 'Escrow Status',
        cell: (info) => (
          <div>
            <p className="font-medium text-emerald-700">{info.getValue().replaceAll('_', ' ')}</p>
            <p className="font-mono-num text-[11px] text-slate-500">
              Locked: {formatKsh(info.row.original.escrowBalanceKsh)}
            </p>
          </div>
        ),
      }),
      sellerColHelper.display({
        id: 'actions',
        header: 'Shop Owner Actions',
        cell: (info) => {
          const o = info.row.original;
          const isBusy = busyId === o.id;
          const linkedDispute = disputes.find((d) => d.id === o.disputeId || d.orderId === o.id);

          return (
            <div className="flex flex-wrap items-center gap-1.5">
              {o.status === 'PENDING_SHOP_APPROVAL' && (
                <>
                  <button
                    type="button"
                    disabled={isBusy}
                    onClick={() => handleShopTradeAction(o, 'APPROVE_TRADE')}
                    className="px-2.5 py-1 bg-emerald-700 text-white text-[11px] font-medium rounded-md hover:bg-emerald-800 inline-flex items-center gap-1"
                  >
                    <CheckCircle2 className="w-3 h-3" />
                    <span>Approve Trade</span>
                  </button>
                  <button
                    type="button"
                    disabled={isBusy}
                    onClick={() => handleShopTradeAction(o, 'REJECT_TRADE')}
                    className="px-2.5 py-1 bg-red-600 text-white text-[11px] font-medium rounded-md hover:bg-red-700 inline-flex items-center gap-1"
                  >
                    <XCircle className="w-3 h-3" />
                    <span>Reject Trade</span>
                  </button>
                </>
              )}

              {['FULLY_PAID', 'PAYMENT_COMPLETED'].includes(o.status) && (
                <>
                  <button
                    type="button"
                    disabled={isBusy}
                    onClick={() => handleShopTradeAction(o, 'CONFIRM_AVAILABLE')}
                    className="px-2.5 py-1 bg-emerald-700 text-white text-[11px] font-medium rounded-md hover:bg-emerald-800 inline-flex items-center gap-1"
                  >
                    <PackageCheck className="w-3 h-3" />
                    <span>Available</span>
                  </button>
                  <button
                    type="button"
                    disabled={isBusy}
                    onClick={() => handleShopTradeAction(o, 'MARK_UNAVAILABLE')}
                    className="px-2.5 py-1 bg-amber-600 text-white text-[11px] font-medium rounded-md hover:bg-amber-700 inline-flex items-center gap-1"
                  >
                    <PackageX className="w-3 h-3" />
                    <span>Unavailable</span>
                  </button>
                </>
              )}

              {['SELLER_APPROVED', 'DELIVERY_PENDING'].includes(o.status) && (
                <button
                  type="button"
                  disabled={isBusy}
                  onClick={() => handleStateAction(o, 'GOODS_DELIVERED')}
                  className="px-2.5 py-1 bg-slate-900 text-white text-[11px] font-medium rounded-md hover:bg-slate-800 inline-flex items-center gap-1"
                >
                  <Truck className="w-3 h-3" />
                  <span>Mark Delivered</span>
                </button>
              )}

              {linkedDispute && (
                <button
                  type="button"
                  onClick={() => setActiveDossier(linkedDispute)}
                  className="px-2.5 py-1 border border-red-300 text-red-700 text-[11px] font-medium rounded-md hover:bg-red-50 inline-flex items-center gap-1"
                >
                  <MessageSquareWarning className="w-3 h-3" />
                  <span>Dispute ({linkedDispute.status})</span>
                </button>
              )}
            </div>
          );
        },
      }),
    ],
    [busyId, disputes]
  );

  const sellerTable = useReactTable({
    data: sellerOrders,
    columns: sellerColumns as LegacyColumnDef<Order, unknown>[],
    getCoreRowModel: getCoreRowModel(),
  });

  if (!profile) {
    return (
      <div className="bg-white border border-slate-200 rounded-xl p-10 text-center max-w-lg mx-auto">
        <h2 className="text-xl font-semibold text-slate-900">Sign in to view Orders & Escrow</h2>
        <p className="mt-2 text-sm text-slate-600">
          Track your Lipa Pole Pole installment schedules, immutable purchase snapshots, and Shop Owner trades.
        </p>
        <button
          type="button"
          onClick={onRequireAuth}
          className="mt-5 px-5 py-2.5 bg-emerald-700 text-white text-sm font-medium rounded-lg hover:bg-emerald-800"
        >
          Sign In
        </button>
      </div>
    );
  }

  const pendingShopTradesCount = sellerOrders.filter((o) => o.status === 'PENDING_SHOP_APPROVAL').length;

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold text-slate-900">Orders, Trades & Lipa Pole Pole Escrow</h1>
          <p className="text-sm text-slate-500">
            Wallet Available: <span className="font-mono-num font-medium text-slate-900">{formatKsh(wallet?.availableKsh || 0)}</span> · In Marketplace Escrow: <span className="font-mono-num font-medium text-emerald-700">{formatKsh(wallet?.escrowKsh || 0)}</span>
          </p>
        </div>

        <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg w-fit">
          <button
            type="button"
            onClick={() => setRoleTab('BUYER')}
            className={`px-4 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
              roleTab === 'BUYER' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
            }`}
          >
            Customer Purchases ({buyerOrders.length})
          </button>
          <button
            type="button"
            onClick={() => setRoleTab('SELLER')}
            className={`px-4 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
              roleTab === 'SELLER' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
            }`}
          >
            Shop Owner Trade Console ({sellerOrders.length}
            {pendingShopTradesCount > 0 ? ` · ${pendingShopTradesCount} new` : ''})
          </button>
        </div>
      </div>

      {/* SHOP OWNER TRADE CONSOLE */}
      {roleTab === 'SELLER' && (
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="px-6 py-4 border-b border-slate-100 flex items-center justify-between">
            <div>
              <h2 className="text-base font-semibold text-slate-900">
                Shop Owner Trade Console ({sellerOrders.length})
              </h2>
              <p className="text-xs text-slate-500">
                Approve or reject new trades, monitor installment progress, and validate availability after 100% payment.
              </p>
            </div>
          </div>
          {sellerOrders.length === 0 ? (
            <p className="p-8 text-center text-sm text-slate-500">
              No incoming trades for your shops yet. Newly created trades synchronize here immediately.
            </p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 text-slate-500 border-b border-slate-200">
                  {sellerTable.getHeaderGroups().map((hg) => (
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
                <tbody className="divide-y divide-slate-100">
                  {sellerTable.getRowModel().rows.map((row) => (
                    <tr key={row.id} className="hover:bg-slate-50/70">
                      {row.getVisibleCells().map((cell) => (
                        <td key={cell.id} className="py-3.5 px-4 align-middle">
                          {flexRender(cell.column.columnDef.cell, cell.getContext())}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* CUSTOMER PURCHASES VIEW (WITH IMMUTABLE PRODUCT SNAPSHOT & DISPUTE DOSSIER) */}
      {roleTab === 'BUYER' && (
        <>
          {buyerOrders.length === 0 ? (
            <div className="bg-white border border-slate-200 rounded-xl p-10 text-center">
              <p className="text-base font-medium text-slate-900">No marketplace orders yet</p>
              <p className="mt-1 text-sm text-slate-500">
                Orders created with Buy Pole Pole or Buy Now store a permanent product snapshot and track escrow in real time.
              </p>
            </div>
          ) : (
            <div className="space-y-4">
              {buyerOrders.map((order) => {
                const snap = order.productSnapshot;
                const displayName = snap?.productName || order.productName || 'Product';
                const displayImg = snap?.images?.[0] || order.productImage;
                const displayShop = snap?.shopInfo?.shopName || order.shopName;
                const displayDesc = snap?.productDescription;
                const pct =
                  order.totalPriceKsh > 0
                    ? Math.min(100, Math.round((order.paidKsh / order.totalPriceKsh) * 100))
                    : 100;
                const settlement = computeMarketplaceSettlement(order.totalPriceKsh);
                const isBusy = busyId === order.id;
                const linkedDispute = disputes.find(
                  (d) => d.id === order.disputeId || d.orderId === order.id
                );

                return (
                  <div key={order.id} className="bg-white border border-slate-200 rounded-xl p-6 space-y-5">
                    <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
                      <div className="flex items-start gap-4">
                        {displayImg && (
                          <img
                            src={displayImg}
                            alt={displayName}
                            className="w-16 h-16 rounded-lg object-cover border border-slate-200 shrink-0"
                          />
                        )}
                        <div>
                          <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
                            <span className="font-mono-num font-medium text-slate-900">{order.orderCode}</span>
                            <span>·</span>
                            <span className="font-mono-num">{order.escrowCode}</span>
                            <span>·</span>
                            <span>{displayShop}</span>
                            {snap && (
                              <span className="text-[11px] text-emerald-700 font-medium">
                                · Snapshot Locked ({dayjs(snap.purchaseTimestamp).format('DD MMM YYYY')})
                              </span>
                            )}
                          </div>
                          <h3 className="mt-1 text-base font-semibold text-slate-900">{displayName}</h3>
                          {displayDesc && (
                            <p className="text-xs text-slate-500 line-clamp-1 max-w-xl">{displayDesc}</p>
                          )}
                          <p className="mt-0.5 text-xs text-slate-600">
                            Status: <strong className="text-emerald-700">{order.status.replaceAll('_', ' ')}</strong>
                            {order.nextPaymentDate && order.remainingKsh > 0 && ` · Next installment: ${order.nextPaymentDate}`}
                          </p>
                        </div>
                      </div>

                      <div className="grid grid-cols-3 gap-5 text-right text-sm shrink-0">
                        <div>
                          <p className="text-xs text-slate-500">Snapshot Price</p>
                          <p className="font-mono-num font-semibold text-slate-900">
                            {formatKsh(snap?.originalPriceKsh || order.totalPriceKsh)}
                          </p>
                        </div>
                        <div>
                          <p className="text-xs text-slate-500">Paid / Escrow</p>
                          <p className="font-mono-num font-semibold text-emerald-700">{formatKsh(order.paidKsh)}</p>
                        </div>
                        <div>
                          <p className="text-xs text-slate-500">Remaining</p>
                          <p className="font-mono-num font-semibold text-slate-900">{formatKsh(order.remainingKsh)}</p>
                        </div>
                      </div>
                    </div>

                    {/* Progress Bar */}
                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between text-xs text-slate-600">
                        <span>
                          Lipa Pole Pole Progress ({order.installmentCount || 1} payments ·{' '}
                          {snap?.installmentTerms?.frequency || order.frequency || 'monthly'})
                        </span>
                        <span className="font-mono-num font-medium">{pct}%</span>
                      </div>
                      <div className="w-full h-2 bg-slate-100 rounded-full overflow-hidden">
                        <div className="h-full bg-emerald-600 transition-all" style={{ width: `${pct}%` }} />
                      </div>
                    </div>

                    {/* Two-party action bar */}
                    <div className="pt-3 border-t border-slate-100 flex flex-wrap items-center justify-between gap-3">
                      <div className="text-xs text-slate-500 flex items-center gap-2">
                        <ShieldCheck className="w-4 h-4 text-emerald-700" />
                        <span>
                          Settlement split on release: Seller {formatKsh(settlement.sellerNetKsh)} · 1% Treasury Fee{' '}
                          {formatKsh(settlement.feeKsh)}
                        </span>
                      </div>

                      <div className="flex flex-wrap items-center gap-2">
                        {order.status === 'PENDING_SHOP_APPROVAL' && (
                          <span className="text-xs text-amber-700 font-medium">
                            Awaiting Shop Owner trade approval
                          </span>
                        )}

                        {order.status === 'SHOP_APPROVED' && (
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => handleCustomerConfirmTrade(order)}
                            className="px-4 py-1.5 bg-emerald-700 text-white text-xs font-medium rounded-lg hover:bg-emerald-800 inline-flex items-center gap-1.5"
                          >
                            <CheckCircle2 className="w-3.5 h-3.5" />
                            <span>Confirm Trade & Begin Schedule</span>
                          </button>
                        )}

                        {['CREATED', 'ACTIVE', 'INSTALLMENT_PAYMENT'].includes(order.status) &&
                          order.remainingKsh > 0 && (
                            <div className="flex items-center gap-2">
                              <input
                                type="number"
                                min={100}
                                max={order.remainingKsh}
                                value={
                                  installmentInput[order.id] ??
                                  Math.min(order.installmentAmountKsh || 10000, order.remainingKsh)
                                }
                                onChange={(e) =>
                                  setInstallmentInput((prev) => ({
                                    ...prev,
                                    [order.id]: Number(e.target.value),
                                  }))
                                }
                                className="w-28 px-2.5 py-1.5 text-xs font-mono-num border border-slate-200 rounded-lg"
                              />
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => handlePayInstallment(order)}
                                className="px-3.5 py-1.5 bg-emerald-700 text-white text-xs font-medium rounded-lg hover:bg-emerald-800"
                              >
                                Pay Installment
                              </button>
                            </div>
                          )}

                        {order.status === 'FULLY_PAID' && (
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => handleStateAction(order, 'PAYMENT_COMPLETED')}
                            className="px-3.5 py-1.5 bg-emerald-700 text-white text-xs font-medium rounded-lg hover:bg-emerald-800 inline-flex items-center gap-1.5"
                          >
                            <CheckCircle2 className="w-3.5 h-3.5" />
                            <span>Request Shop Stock Validation</span>
                          </button>
                        )}

                        {order.status === 'WAITING_FOR_CUSTOMER' && (
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => {
                              setDisputeModalOrder(order);
                              setDisputeReason(
                                'Product marked unavailable by Shop Owner after 100% payment. Requesting 100% escrow refund.'
                              );
                            }}
                            className="px-4 py-1.5 bg-red-600 text-white text-xs font-medium rounded-lg hover:bg-red-700 inline-flex items-center gap-1.5"
                          >
                            <AlertTriangle className="w-3.5 h-3.5" />
                            <span>Product Unavailable · Raise Dispute for 100% Refund</span>
                          </button>
                        )}

                        {order.status === 'GOODS_DELIVERED' && (
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => handleStateAction(order, 'GOODS_RECEIVED')}
                            className="px-3.5 py-1.5 bg-emerald-700 text-white text-xs font-medium rounded-lg hover:bg-emerald-800 inline-flex items-center gap-1.5"
                          >
                            <CheckCircle2 className="w-3.5 h-3.5" />
                            <span>Goods Received (Release Escrow)</span>
                          </button>
                        )}

                        {linkedDispute ? (
                          <button
                            type="button"
                            onClick={() => setActiveDossier(linkedDispute)}
                            className="px-3.5 py-1.5 bg-slate-900 text-white text-xs font-medium rounded-lg hover:bg-slate-800 inline-flex items-center gap-1.5"
                          >
                            <MessageSquareWarning className="w-3.5 h-3.5" />
                            <span>Open Dispute Dossier ({linkedDispute.status})</span>
                          </button>
                        ) : (
                          !['RELEASED', 'DISPUTED', 'RESOLVED', 'REFUNDED', 'TRADE_REJECTED', 'WAITING_FOR_CUSTOMER'].includes(
                            order.status
                          ) && (
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => {
                                setDisputeModalOrder(order);
                                setDisputeReason('');
                              }}
                              className="px-3 py-1.5 text-xs font-medium text-red-700 border border-red-200 rounded-lg hover:bg-red-50 inline-flex items-center gap-1"
                            >
                              <AlertTriangle className="w-3.5 h-3.5" />
                              <span>Raise Dispute</span>
                            </button>
                          )
                        )}
                      </div>
                    </div>

                    {order.disputeReason && (
                      <p
                        className={`text-xs border rounded-lg p-3 ${
                          order.status === 'REFUNDED'
                            ? 'text-emerald-900 bg-emerald-50 border-emerald-200'
                            : 'text-red-700 bg-red-50 border-red-200'
                        }`}
                      >
                        {order.status === 'REFUNDED' ? '100% Refunded: ' : 'Dispute Notice: '}
                        {order.disputeReason}
                        {order.disputeResolution ? ` · Ruling: ${order.disputeResolution}` : ''}
                      </p>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </>
      )}

      {/* Raise Dispute Modal (Creates DisputeCase + Evidence Upload) */}
      {disputeModalOrder && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
          <form
            onSubmit={handleOpenDisputeCase}
            className="bg-white border border-slate-200 rounded-xl max-w-lg w-full p-6 space-y-4 max-h-[90vh] overflow-y-auto"
          >
            <h3 className="text-lg font-semibold text-slate-900">
              Raise Dispute · {disputeModalOrder.orderCode}
            </h3>
            <p className="text-xs text-slate-600">
              Freezes {formatKsh(disputeModalOrder.escrowBalanceKsh)} in escrow, attaches your immutable product snapshot & payment history, and opens a tracked dispute dossier.
            </p>
            <textarea
              rows={3}
              required
              value={disputeReason}
              onChange={(e) => setDisputeReason(e.target.value)}
              placeholder="Explain why you are raising this dispute..."
              className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg"
            />
            <DropzoneMediaUploader
              label="Upload Supporting Evidence (Optional screenshots / receipts)"
              maxFiles={4}
              onMediaReady={setDisputeEvidence}
            />
            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => {
                  setDisputeModalOrder(null);
                  setDisputeEvidence([]);
                }}
                className="px-4 py-2 text-xs font-medium border border-slate-200 rounded-lg"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={busyId === disputeModalOrder.id}
                className="px-4 py-2 text-xs font-medium bg-red-600 text-white rounded-lg hover:bg-red-700"
              >
                Freeze Escrow & Submit Dispute
              </button>
            </div>
          </form>
        </div>
      )}

      {activeDossier && (
        <DisputeDossierModal
          dispute={disputes.find((d) => d.id === activeDossier.id) || activeDossier}
          profile={profile}
          isAdmin={isAdmin}
          onClose={() => setActiveDossier(null)}
        />
      )}
    </div>
  );
};
