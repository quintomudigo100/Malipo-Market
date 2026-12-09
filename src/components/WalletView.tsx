import React, { useMemo, useState } from 'react';
import { flexRender } from '@tanstack/react-table';
import {
  legacyCreateColumnHelper as createColumnHelper,
  getCoreRowModel,
  useLegacyTable as useReactTable,
  type LegacyColumnDef,
} from '@tanstack/react-table/legacy';
import dayjs from 'dayjs';
import { ArrowUpRight, ShieldCheck } from 'lucide-react';
import { toast } from 'sonner';
import { formatKsh } from '../lib/money';
import { transferWalletKsh } from '../lib/malipoEngine';
import type { LedgerTransaction, UserProfile, Wallet } from '../types/malipo';

interface Props {
  profile: UserProfile | null;
  wallet: Wallet | null;
  transactions: LedgerTransaction[];
  onRequireAuth: () => void;
  onOpenEscrow: () => void;
}

const colHelper = createColumnHelper<LedgerTransaction>();

export const WalletView: React.FC<Props> = ({
  profile,
  wallet,
  transactions,
  onRequireAuth,
  onOpenEscrow,
}) => {
  const [recipient, setRecipient] = useState('');
  const [amount, setAmount] = useState<number>(2500);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);

  const myLedger = useMemo(
    () =>
      profile
        ? transactions.filter(
            (t) => t.senderUid === profile.uid || t.receiverUid === profile.uid
          )
        : [],
    [profile, transactions]
  );

  const columns = useMemo(
    () => [
      colHelper.accessor('txCode', {
        header: 'TX ID',
        cell: (info) => (
          <span className="font-mono-num font-medium text-slate-900">{info.getValue()}</span>
        ),
      }),
      colHelper.accessor('type', {
        header: 'Type',
        cell: (info) => (
          <span className="text-slate-600">{info.getValue().replaceAll('_', ' ')}</span>
        ),
      }),
      colHelper.display({
        id: 'counterparty',
        header: 'Counterparty',
        cell: (info) => {
          const tx = info.row.original;
          return (
            <span className="text-slate-700">
              {tx.senderUid === profile?.uid
                ? `To ${tx.receiverLabel}`
                : `From ${tx.senderLabel}`}
            </span>
          );
        },
      }),
      colHelper.accessor('reference', {
        header: 'Reference',
        cell: (info) => (
          <span className="text-slate-500 max-w-xs truncate block">{info.getValue() || '—'}</span>
        ),
      }),
      colHelper.accessor('createdAt', {
        header: 'Time',
        cell: (info) => (
          <span className="font-mono-num text-slate-500">
            {info.getValue() ? dayjs(info.getValue()).format('DD MMM, HH:mm') : '—'}
          </span>
        ),
      }),
      colHelper.accessor('amountKsh', {
        header: () => <div className="text-right">Amount</div>,
        cell: (info) => (
          <div className="text-right font-mono-num font-semibold text-slate-900">
            {formatKsh(info.getValue())}
          </div>
        ),
      }),
      colHelper.accessor('status', {
        header: 'Status',
        cell: (info) => {
          const st = info.getValue();
          return (
            <span
              className={`font-medium ${
                st === 'REFUNDED'
                  ? 'text-amber-700'
                  : st === 'DISPUTED' || st === 'FROZEN'
                    ? 'text-red-700'
                    : 'text-emerald-700'
              }`}
            >
              {st}
            </span>
          );
        },
      }),
    ],
    [profile?.uid]
  );

  const table = useReactTable({
    data: myLedger,
    columns: columns as LegacyColumnDef<LedgerTransaction, unknown>[],
    getCoreRowModel: getCoreRowModel(),
  });

  if (!profile || !wallet) {
    return (
      <div className="bg-white border border-slate-200 rounded-xl p-10 text-center max-w-lg mx-auto">
        <h2 className="text-xl font-semibold text-slate-900">Sign in to open your KSH Wallet</h2>
        <p className="mt-2 text-sm text-slate-600">
          View available, locked, and escrowed KSH balances, send KSH internally, and audit activity.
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

  const totalKsh =
    (wallet.availableKsh || 0) +
    (wallet.lockedKsh || 0) +
    (wallet.escrowKsh || 0) +
    (wallet.pendingKsh || 0);

  const handleTransfer = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      const txCode = await transferWalletKsh(
        profile.uid,
        `${profile.fullName} (${profile.userId})`,
        recipient,
        amount,
        note
      );
      toast.success(`Transfer completed (${txCode})`);
      setRecipient('');
      setNote('');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Transfer failed');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-8">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold text-slate-900">KSH Wallet</h1>
          <p className="text-xs text-slate-500 font-mono-num">
            User ID: {profile.userId} · Wallet ID: {wallet.walletId} · Currency: KSH
          </p>
        </div>
        <button
          type="button"
          onClick={onOpenEscrow}
          className="px-4 py-2 text-xs font-medium bg-emerald-700 text-white rounded-lg hover:bg-emerald-800 whitespace-nowrap shrink-0"
        >
          Cash In / Cash Out via Escrow
        </button>
      </div>

      {/* Balance Grid */}
      <div className="grid grid-cols-2 lg:grid-cols-5 gap-4">
        {[
          { label: 'Available Balance', val: wallet.availableKsh, accent: 'text-emerald-700' },
          { label: 'In Marketplace Escrow', val: wallet.escrowKsh, accent: 'text-slate-900' },
          { label: 'Locked Balance', val: wallet.lockedKsh, accent: 'text-slate-900' },
          { label: 'Pending Settlement', val: wallet.pendingKsh, accent: 'text-amber-700' },
          { label: 'Total KSH', val: totalKsh, accent: 'text-slate-900' },
        ].map((item) => (
          <div key={item.label} className="bg-white border border-slate-200 rounded-xl p-5">
            <p className="text-xs text-slate-500">{item.label}</p>
            <p className={`mt-2 text-xl font-semibold font-mono-num ${item.accent}`}>
              {formatKsh(item.val)}
            </p>
          </div>
        ))}
      </div>

      {/* Internal Transfer + Escrow-Only Funding Policy */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <form onSubmit={handleTransfer} className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
          <div className="flex items-center gap-2">
            <ArrowUpRight className="w-4 h-4 text-emerald-700" />
            <h2 className="text-base font-semibold text-slate-900">Send KSH Internally</h2>
          </div>
          <p className="text-xs text-slate-500">
            Instant zero-fee KSH transfer to any Malipo Market account by email, User ID, or Wallet ID.
          </p>
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">
              Recipient Email, User ID, or Wallet ID
            </label>
            <input
              type="text"
              required
              value={recipient}
              onChange={(e) => setRecipient(e.target.value)}
              placeholder="USR-ML-... or user@domain.co.ke"
              className="w-full px-3.5 py-2 text-sm border border-slate-200 rounded-lg"
            />
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Amount (KSH)</label>
              <input
                type="number"
                required
                min={1}
                value={amount}
                onChange={(e) => setAmount(Number(e.target.value))}
                className="w-full px-3.5 py-2 text-sm font-mono-num border border-slate-200 rounded-lg"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Reference</label>
              <input
                type="text"
                value={note}
                onChange={(e) => setNote(e.target.value)}
                placeholder="Invoice or note"
                className="w-full px-3.5 py-2 text-sm border border-slate-200 rounded-lg"
              />
            </div>
          </div>
          <button
            type="submit"
            disabled={busy}
            className="px-4 py-2 bg-emerald-700 text-white text-sm font-medium rounded-lg hover:bg-emerald-800 disabled:opacity-60"
          >
            {busy ? 'Sending...' : 'Send KSH'}
          </button>
        </form>

        <div className="bg-white border border-slate-200 rounded-xl p-6 flex flex-col justify-between space-y-4">
          <div className="space-y-3">
            <div className="flex items-center gap-2">
              <ShieldCheck className="w-4 h-4 text-emerald-700" />
              <h2 className="text-base font-semibold text-slate-900">Escrow-Only Wallet Funding</h2>
            </div>
            <p className="text-sm text-slate-600 leading-relaxed">
              Every Malipo Market account opens at <strong className="font-mono-num">KSH 0.00</strong> with zero automatic credit. Wallet funding and withdrawals originate strictly from dual-approved FloatLink <strong>Cash In</strong> and <strong>Cash Out</strong> requests on the Escrow page.
            </p>
            <div className="bg-slate-50 border border-slate-200 rounded-lg p-4 text-xs text-slate-600 space-y-1.5">
              <p>1. Initiate a FloatLink Cash In request on the Escrow page.</p>
              <p>2. Funding Provider approves and reserves collateral.</p>
              <p>3. Confirm receipt to release escrowed funds into your Available KSH balance.</p>
            </div>
          </div>
          <div>
            <button
              type="button"
              onClick={onOpenEscrow}
              className="px-4 py-2.5 bg-slate-900 text-white text-xs font-medium rounded-lg hover:bg-slate-800"
            >
              Open Escrow Cash In & Cash Out
            </button>
          </div>
        </div>
      </div>

      {/* Wallet Ledger Table (TanStack Table) */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-100">
          <h2 className="text-base font-semibold text-slate-900">Wallet Activity ({myLedger.length})</h2>
        </div>
        {myLedger.length === 0 ? (
          <p className="p-6 text-sm text-slate-500">No wallet transactions recorded yet.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 text-slate-500 border-b border-slate-200">
                {table.getHeaderGroups().map((hg) => (
                  <tr key={hg.id}>
                    {hg.headers.map((header) => (
                      <th key={header.id} className="py-3 px-4 font-medium">
                        {header.isPlaceholder
                          ? null
                          : flexRender(header.column.columnDef.header, header.getContext())}
                      </th>
                    ))}
                  </tr>
                ))}
              </thead>
              <tbody className="divide-y divide-slate-100">
                {table.getRowModel().rows.map((row) => (
                  <tr key={row.id} className="hover:bg-slate-50/70">
                    {row.getVisibleCells().map((cell) => (
                      <td key={cell.id} className="py-3 px-4">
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
    </div>
  );
};
