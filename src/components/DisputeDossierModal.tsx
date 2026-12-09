import React, { useState } from 'react';
import dayjs from 'dayjs';
import { X, MessageSquare, ShieldAlert, FileCheck2, Send } from 'lucide-react';
import { toast } from 'sonner';
import { formatKsh } from '../lib/money';
import {
  adminResolveOrderDispute,
  postDisputeMessageOrEvidence,
} from '../lib/malipoEngine';
import { DropzoneMediaUploader, type ProcessedMediaVariant } from './DropzoneMediaUploader';
import type { DisputeCase, UserProfile } from '../types/malipo';

interface Props {
  dispute: DisputeCase | null;
  profile: UserProfile;
  isAdmin: boolean;
  onClose: () => void;
}

export const DisputeDossierModal: React.FC<Props> = ({
  dispute,
  profile,
  isAdmin,
  onClose,
}) => {
  const [messageText, setMessageText] = useState('');
  const [evidenceFiles, setEvidenceFiles] = useState<ProcessedMediaVariant[]>([]);
  const [adminNote, setAdminNote] = useState('');
  const [busy, setBusy] = useState(false);

  if (!dispute) return null;

  const isBuyer = dispute.buyerUid === profile.uid;
  const isSeller = dispute.sellerUid === profile.uid;
  const isClosed = ['Resolved', 'Refunded', 'Closed'].includes(dispute.status);
  const senderRole: 'Customer' | 'Shop Owner' | 'Administrator' = isAdmin
    ? 'Administrator'
    : isSeller
      ? 'Shop Owner'
      : 'Customer';

  const handleSendUpdate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!messageText.trim() && evidenceFiles.length === 0) return;
    setBusy(true);
    try {
      await postDisputeMessageOrEvidence({
        disputeId: dispute.id,
        senderUid: profile.uid,
        senderName: profile.fullName,
        role: senderRole,
        text: messageText,
        newEvidenceUrls: evidenceFiles.map((f) => f.thumbnailDataUrl),
      });
      toast.success('Dispute update posted');
      setMessageText('');
      setEvidenceFiles([]);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Unable to post update');
    } finally {
      setBusy(false);
    }
  };

  const handleAdminResolution = async (outcome: 'BUYER_WINS' | 'SELLER_WINS') => {
    setBusy(true);
    try {
      const txCode = await adminResolveOrderDispute({
        adminUid: profile.uid,
        adminLabel: profile.fullName,
        orderId: dispute.orderId,
        disputeId: dispute.id,
        outcome,
        note:
          adminNote.trim() ||
          (outcome === 'BUYER_WINS'
            ? '100% of escrowed KSH refunded to Customer wallet.'
            : 'Escrow released to Shop Owner.'),
      });
      toast.success(
        outcome === 'BUYER_WINS'
          ? `100% Refunded to Customer (${txCode})`
          : `Dispute resolved for Shop Owner (${txCode})`
      );
      onClose();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Resolution failed');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-slate-900/60 flex items-center justify-center p-4">
      <div className="bg-white border border-slate-200 rounded-xl max-w-4xl w-full max-h-[90vh] flex flex-col overflow-hidden">
        {/* Header */}
        <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between gap-4">
          <div>
            <div className="flex items-center gap-2 text-xs text-slate-500 font-mono-num">
              <ShieldAlert className="w-4 h-4 text-red-600" />
              <span className="font-semibold text-slate-900">{dispute.disputeCode}</span>
              <span>·</span>
              <span>Order {dispute.orderCode}</span>
              <span>·</span>
              <span>Escrow {dispute.escrowCode}</span>
            </div>
            <h3 className="mt-1 text-lg font-semibold text-slate-900">
              Dispute Status: <span className="text-emerald-700">{dispute.status}</span>
            </h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-2 text-slate-500 hover:text-slate-900 rounded-lg border border-slate-200"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-6 space-y-6">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {/* Snapshot & Shop Info */}
            <div className="bg-slate-50 border border-slate-200 rounded-xl p-4 space-y-3">
              <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">
                Purchased Product Snapshot (Immutable)
              </p>
              <div className="flex items-start gap-3">
                {dispute.productSnapshot?.images?.[0] && (
                  <img
                    src={dispute.productSnapshot.images[0]}
                    alt={dispute.productSnapshot.productName}
                    className="w-16 h-16 rounded-lg object-cover border border-slate-200 shrink-0"
                  />
                )}
                <div className="text-xs space-y-1">
                  <p className="text-sm font-semibold text-slate-900">
                    {dispute.productSnapshot?.productName || 'Order Item'}
                  </p>
                  <p className="text-slate-600">
                    Shop Owner: <strong>{dispute.shopName}</strong> · Customer:{' '}
                    <strong>{dispute.buyerName}</strong>
                  </p>
                  <p className="font-mono-num text-slate-800">
                    Original Price: {formatKsh(dispute.productSnapshot?.originalPriceKsh || 0)} · Frozen Escrow:{' '}
                    <strong className="text-emerald-700">{formatKsh(dispute.escrowAmountKsh)}</strong>
                  </p>
                  {dispute.productSnapshot?.purchaseTimestamp && (
                    <p className="text-slate-500">
                      Purchased: {dayjs(dispute.productSnapshot.purchaseTimestamp).format('DD MMM YYYY, HH:mm')}
                    </p>
                  )}
                </div>
              </div>
              {dispute.productSnapshot?.productDescription && (
                <p className="text-xs text-slate-600 line-clamp-3">
                  {dispute.productSnapshot.productDescription}
                </p>
              )}
            </div>

            {/* Payment History */}
            <div className="bg-slate-50 border border-slate-200 rounded-xl p-4 space-y-2">
              <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">
                Escrow Payment History ({dispute.paymentHistory?.length || 0})
              </p>
              <div className="max-h-36 overflow-y-auto divide-y divide-slate-200 text-xs">
                {(dispute.paymentHistory || []).map((ph) => (
                  <div key={ph.id} className="py-1.5 flex items-center justify-between gap-2">
                    <div>
                      <p className="font-medium text-slate-800">{ph.note}</p>
                      <p className="font-mono-num text-[11px] text-slate-500">
                        {ph.txCode} · {dayjs(ph.timestamp).format('DD MMM, HH:mm')}
                      </p>
                    </div>
                    <span className="font-mono-num font-semibold text-slate-900">
                      {formatKsh(ph.amountKsh)}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          </div>

          {/* Evidence */}
          {dispute.evidenceUrls && dispute.evidenceUrls.length > 0 && (
            <div className="space-y-2">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-700">
                <FileCheck2 className="w-4 h-4 text-emerald-700" />
                <span>Submitted Evidence ({dispute.evidenceUrls.length})</span>
              </div>
              <div className="grid grid-cols-3 sm:grid-cols-6 gap-3">
                {dispute.evidenceUrls.map((url, idx) => (
                  <a
                    key={`${url.slice(0, 20)}-${idx}`}
                    href={url}
                    target="_blank"
                    rel="noreferrer"
                    className="block border border-slate-200 rounded-lg overflow-hidden bg-slate-50"
                  >
                    <img src={url} alt={`Evidence ${idx + 1}`} className="w-full h-20 object-cover" />
                  </a>
                ))}
              </div>
            </div>
          )}

          {/* Messages Thread */}
          <div className="space-y-3">
            <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-700">
              <MessageSquare className="w-4 h-4 text-slate-700" />
              <span>Dispute Messages ({dispute.messages.length})</span>
            </div>
            <div className="border border-slate-200 rounded-xl divide-y divide-slate-100 max-h-60 overflow-y-auto bg-white">
              {dispute.messages.map((msg) => (
                <div key={msg.id} className="p-3.5 text-xs space-y-1">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-slate-900">
                      {msg.senderName} <span className="text-emerald-700 font-normal">({msg.role})</span>
                    </span>
                    <span className="font-mono-num text-slate-400">
                      {dayjs(msg.timestamp).format('DD MMM, HH:mm')}
                    </span>
                  </div>
                  <p className="text-slate-700">{msg.text}</p>
                </div>
              ))}
            </div>
          </div>

          {/* Reply / Upload Evidence */}
          {!isClosed && (isBuyer || isSeller || isAdmin) && (
            <form onSubmit={handleSendUpdate} className="space-y-3 pt-2 border-t border-slate-200">
              <textarea
                rows={2}
                value={messageText}
                onChange={(e) => setMessageText(e.target.value)}
                placeholder="Write a response or explanation for this dispute..."
                className="w-full px-3.5 py-2 text-sm border border-slate-200 rounded-lg"
              />
              <DropzoneMediaUploader
                label="Attach Dispute Evidence (Screenshots / Delivery Receipts)"
                maxFiles={3}
                onMediaReady={setEvidenceFiles}
              />
              <div className="flex justify-end">
                <button
                  type="submit"
                  disabled={busy}
                  className="px-4 py-2 bg-slate-900 text-white text-xs font-medium rounded-lg hover:bg-slate-800 inline-flex items-center gap-1.5"
                >
                  <Send className="w-3.5 h-3.5" />
                  <span>{busy ? 'Sending...' : 'Post Message & Evidence'}</span>
                </button>
              </div>
            </form>
          )}

          {/* Admin 100% Refund / Settlement Controls */}
          {isAdmin && !isClosed && (
            <div className="bg-slate-50 border border-slate-200 rounded-xl p-4 space-y-3">
              <p className="text-xs font-semibold text-slate-900">
                Administrator Escrow Ruling
              </p>
              <input
                type="text"
                value={adminNote}
                onChange={(e) => setAdminNote(e.target.value)}
                placeholder="Ruling summary (e.g. Product unavailable after 100% payment — 100% refunded to customer)"
                className="w-full px-3 py-2 text-xs border border-slate-200 rounded-lg bg-white"
              />
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => handleAdminResolution('BUYER_WINS')}
                  className="px-4 py-2 bg-emerald-700 text-white text-xs font-medium rounded-lg hover:bg-emerald-800"
                >
                  Refund 100% to Customer Wallet (KSH 0 to Shop)
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => handleAdminResolution('SELLER_WINS')}
                  className="px-4 py-2 bg-slate-900 text-white text-xs font-medium rounded-lg hover:bg-slate-800"
                >
                  Release 99% Net to Shop Owner
                </button>
              </div>
            </div>
          )}

          {dispute.resolutionNote && (
            <p className="text-xs bg-emerald-50 border border-emerald-200 text-emerald-900 rounded-lg p-3">
              Final Ruling: {dispute.resolutionNote}
            </p>
          )}
        </div>
      </div>
    </div>
  );
};
