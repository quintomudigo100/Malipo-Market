import type { DisputeCase, Order, OrderStatus, Product } from '../types/malipo';

export const POLEPOLE_LOCK_MESSAGE =
  'This product currently has customers paying through the Pay Polepole installment plan. Product editing or removal is temporarily locked until all active installment contracts have been completed, cancelled, or refunded.';

export const SAFE_DELETE_CONFIRM_MESSAGE =
  'This product has no active customer installment plans. Are you sure you want to remove it from your shop?';

export const TERMINAL_ORDER_STATUSES: ReadonlySet<OrderStatus> = new Set([
  'RELEASED',
  'TRADE_REJECTED',
  'RESOLVED',
  'REFUNDED',
  'CLOSED',
]);

export const PENDING_DELIVERY_STATUSES: ReadonlySet<OrderStatus> = new Set([
  'FULLY_PAID',
  'PAYMENT_COMPLETED',
  'SELLER_APPROVED',
  'DELIVERY_PENDING',
  'GOODS_DELIVERED',
  'WAITING_FOR_SHOP',
  'WAITING_FOR_CUSTOMER',
]);

export const UNRESOLVED_DISPUTE_STATUSES: ReadonlySet<string> = new Set([
  'Open',
  'Under Review',
  'Waiting for Shop Owner',
  'Waiting for Customer',
]);

export interface ProductProtectionState {
  isLocked: boolean;
  canEdit: boolean;
  canDelete: boolean;
  canUnpublish: boolean;
  activePolepoleCount: number;
  pendingEscrowCount: number;
  pendingDeliveryCount: number;
  openDisputeCount: number;
  reasons: string[];
  lockMessage: string | null;
}

export function isActivePolepoleOrder(order: Order): boolean {
  if (TERMINAL_ORDER_STATUSES.has(order.status)) return false;
  return true;
}

export function isPendingDeliveryOrder(order: Order): boolean {
  return PENDING_DELIVERY_STATUSES.has(order.status);
}

export function isOrderDisputed(order: Order): boolean {
  return order.status === 'DISPUTED' || order.status === 'UNDER_REVIEW';
}

export function computeProductProtection(
  product: Product,
  orders: Order[] = [],
  disputes: DisputeCase[] = []
): ProductProtectionState {
  const productOrders = orders.filter((o) => o.productId === product.id);
  const productOrderIds = new Set(productOrders.map((o) => o.id));

  const liveActiveOrders = productOrders.filter(isActivePolepoleOrder);
  const livePendingEscrow = productOrders.filter(
    (o) => !TERMINAL_ORDER_STATUSES.has(o.status) && (o.escrowBalanceKsh || 0) > 0
  );
  const livePendingDeliveries = productOrders.filter(isPendingDeliveryOrder);
  const liveOpenOrderDisputes = productOrders.filter(isOrderDisputed);
  const liveOpenCaseDisputes = disputes.filter(
    (d) =>
      (d.productSnapshot?.productId === product.id || productOrderIds.has(d.orderId)) &&
      UNRESOLVED_DISPUTE_STATUSES.has(d.status)
  );

  // Merge live computed counts with transactional lock counters stored on the product doc.
  // Use the live count when orders are present, and fall back to max with stored counter
  // so another customer's active contract not yet visible to a non-owner still protects the item.
  const activePolepoleCount = Math.max(
    liveActiveOrders.length,
    Number(product.activePolepoleCount || 0)
  );
  const pendingEscrowCount = Math.max(
    livePendingEscrow.length,
    Number(product.pendingEscrowCount || 0)
  );
  const pendingDeliveryCount = Math.max(
    livePendingDeliveries.length,
    Number(product.pendingDeliveryCount || 0)
  );
  const openDisputeCount = Math.max(
    liveOpenOrderDisputes.length,
    liveOpenCaseDisputes.length,
    Number(product.openDisputeCount || 0)
  );

  const reasons: string[] = [];
  if (activePolepoleCount > 0) {
    reasons.push(`${activePolepoleCount} active Pay Polepole contract${activePolepoleCount > 1 ? 's' : ''}`);
  }
  if (pendingEscrowCount > 0) {
    reasons.push(`${pendingEscrowCount} pending escrow transaction${pendingEscrowCount > 1 ? 's' : ''}`);
  }
  if (pendingDeliveryCount > 0) {
    reasons.push(`${pendingDeliveryCount} pending deliver${pendingDeliveryCount > 1 ? 'ies' : 'y'}`);
  }
  if (openDisputeCount > 0) {
    reasons.push(`${openDisputeCount} unresolved dispute${openDisputeCount > 1 ? 's' : ''}`);
  }

  const isLocked =
    activePolepoleCount > 0 ||
    pendingEscrowCount > 0 ||
    pendingDeliveryCount > 0 ||
    openDisputeCount > 0;

  return {
    isLocked,
    canEdit: !isLocked,
    canDelete: !isLocked,
    canUnpublish: !isLocked,
    activePolepoleCount,
    pendingEscrowCount,
    pendingDeliveryCount,
    openDisputeCount,
    reasons,
    lockMessage: isLocked ? POLEPOLE_LOCK_MESSAGE : null,
  };
}
