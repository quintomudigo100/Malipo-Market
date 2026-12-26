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
import { Search, FileSpreadsheet } from 'lucide-react';
import { formatKsh } from '../lib/money';
import type { LedgerTransaction } from '../types/malipo';

interface Props {
  transactions: LedgerTransaction[];
  signedIn: boolean;
  onRequireAuth: () => void;
}

const columnHelper = createColumnHelper<LedgerTransaction>();

export const ExplorerView: React.FC<Props> = ({ transactions, signedIn, onRequireAuth }) => {
  const [search, setSearch] = useState('');
  const [typeFilter, setTypeFilter] = useState<string>('ALL');
  const tableContainerRef = useRef<HTMLDivElement | null>(null);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return transactions.filter((tx) => {
      if (typeFilter !== 'ALL' && tx.type !== typeFilter) return false;
      if (!q) return true;
      return (
        tx.txCode.toLowerCase().includes(q) ||
        tx.senderLabel.toLowerCase().includes(q) ||
        tx.receiverLabel.toLowerCase().includes(q) ||
        (tx.orderId || '').toLowerCase().includes(q) ||
        (tx.escrowId || '').toLowerCase().includes(q) ||
        (tx.reference || '').toLowerCase().includes(q)
      );
    });
  }, [transactions, search, typeFilter]);

  const columns = useMemo(
    () => [
      columnHelper.accessor('txCode', {
        header: 'Transaction ID',
        cell: (info) => (
          <span className="font-mono-num font-semibold text-slate-900">{info.getValue()}</span>
        ),
      }),
      columnHelper.accessor('type', {
        header: 'Type',
        cell: (info) => (
          <span className="text-slate-700">{info.getValue().replaceAll('_', ' ')}</span>
        ),
      }),
      columnHelper.accessor('senderLabel', {
        header: 'Sender',
        cell: (info) => <span className="text-slate-700">{info.getValue()}</span>,
      }),
      columnHelper.accessor('receiverLabel', {
        header: 'Receiver',
        cell: (info) => <span className="text-slate-700">{info.getValue()}</span>,
      }),
      columnHelper.display({
        id: 'linkedRef',
        header: 'Order / Escrow',
        cell: (info) => (
          <span className="font-mono-num text-slate-500">
            {info.row.original.orderId || info.row.original.escrowId || '—'}
          </span>
        ),
      }),
      columnHelper.accessor('amountKsh', {
        header: () => <div className="text-right">Amount</div>,
        cell: (info) => (
          <div className="text-right font-mono-num font-semibold text-slate-900">
            {formatKsh(info.getValue())}
          </div>
        ),
      }),
      columnHelper.accessor('feeKsh', {
        header: () => <div className="text-right">Fee</div>,
        cell: (info) => (
          <div className="text-right font-mono-num text-slate-600">
            {formatKsh(info.getValue())}
          </div>
        ),
      }),
      columnHelper.accessor('status', {
        header: 'Status',
        cell: (info) => {
          const val = info.getValue();
          const cls =
            val === 'FROZEN' || val === 'DISPUTED'
              ? 'text-red-700'
              : val === 'REFUNDED'
                ? 'text-amber-700'
                : 'text-emerald-700';
          return <span className={`font-medium ${cls}`}>{val}</span>;
        },
      }),
      columnHelper.accessor('createdAt', {
        header: 'Timestamp',
        cell: (info) => {
          const val = info.getValue();
          return (
            <span className="font-mono-num text-slate-500">
              {val ? dayjs(val).format('DD MMM YYYY HH:mm') : '—'}
            </span>
          );
        },
      }),
    ],
    []
  );

  const table = useReactTable({
    data: filtered,
    columns: columns as LegacyColumnDef<LedgerTransaction, unknown>[],
    getCoreRowModel: getCoreRowModel(),
  });

  const { rows } = table.getRowModel();
  const rowVirtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => tableContainerRef.current,
    estimateSize: () => 44,
    overscan: 8,
  });

  return (
    <div className="space-y-6">
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold text-slate-900">Centralized Transaction & Audit Explorer</h1>
          <p className="text-sm text-slate-500">
            Auditable centralized KSH ledger tracking marketplace purchases, installments, escrow settlements, FloatLink corridors, and Treasury revenue.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <div className="relative w-64">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search TX ID, Order ID, Escrow ID..."
              className="w-full pl-9 pr-3 py-2 text-sm bg-white border border-slate-200 rounded-lg"
            />
          </div>
          <select
            value={typeFilter}
            onChange={(e) => setTypeFilter(e.target.value)}
            className="px-3 py-2 text-sm bg-white border border-slate-200 rounded-lg"
          >
            <option value="ALL">All Types</option>
            <option value="MARKETPLACE_PURCHASE">Marketplace Purchase</option>
            <option value="INSTALLMENT_PAYMENT">Installment Payment</option>
            <option value="WALLET_TRANSFER">Wallet Transfer</option>
            <option value="ESCROW_DEPOSIT">Escrow Deposit</option>
            <option value="ESCROW_WITHDRAWAL">Escrow Withdrawal</option>
            <option value="ESCROW_RELEASE">Escrow Release</option>
            <option value="REFUND">Refund</option>
            <option value="TREASURY_REVENUE">Treasury Revenue</option>
            <option value="ADMIN_CAP_FUND">Admin Cap Fund</option>
            <option value="PROVIDER_REGISTRATION">Provider Registration</option>
            <option value="COLLATERAL_PURCHASE">Collateral Purchase</option>
            <option value="DISPUTE_SETTLEMENT">Dispute Settlement</option>
          </select>
        </div>
      </div>

      {!signedIn ? (
        <div className="bg-white border border-slate-200 rounded-xl p-10 text-center">
          <FileSpreadsheet className="w-7 h-7 mx-auto text-slate-400" />
          <p className="mt-2 text-base font-medium text-slate-900">Sign in to inspect the centralized KSH ledger</p>
          <button
            type="button"
            onClick={onRequireAuth}
            className="mt-4 px-5 py-2 bg-emerald-700 text-white text-xs font-medium rounded-lg"
          >
            Sign In
          </button>
        </div>
      ) : filtered.length === 0 ? (
        <div className="bg-white border border-slate-200 rounded-xl p-10 text-center text-sm text-slate-500">
          No ledger records match your search criteria yet.
        </div>
      ) : (
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div ref={tableContainerRef} className="overflow-auto max-h-[540px]">
            <table className="w-full text-left text-xs border-collapse">
              <thead className="bg-slate-50 text-slate-500 border-b border-slate-200 sticky top-0 z-10">
                {table.getHeaderGroups().map((headerGroup) => (
                  <tr key={headerGroup.id}>
                    {headerGroup.headers.map((header) => (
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
                {rowVirtualizer.getVirtualItems().length > 0 && rowVirtualizer.getVirtualItems()[0].start > 0 && (
                  <tr>
                    <td colSpan={columns.length} style={{ height: rowVirtualizer.getVirtualItems()[0].start }} />
                  </tr>
                )}
                {rowVirtualizer.getVirtualItems().map((virtualRow) => {
                  const row = rows[virtualRow.index];
                  return (
                    <tr key={row.id} className="hover:bg-slate-50/70">
                      {row.getVisibleCells().map((cell) => (
                        <td key={cell.id} className="py-3 px-4 whitespace-nowrap">
                          {flexRender(cell.column.columnDef.cell, cell.getContext())}
                        </td>
                      ))}
                    </tr>
                  );
                })}
                {rowVirtualizer.getVirtualItems().length > 0 && (
                  <tr>
                    <td
                      colSpan={columns.length}
                      style={{
                        height:
                          rowVirtualizer.getTotalSize() -
                          (rowVirtualizer.getVirtualItems()[rowVirtualizer.getVirtualItems().length - 1]?.end || 0),
                      }}
                    />
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
};
