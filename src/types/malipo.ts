export type UserRole = 'buyer' | 'seller' | 'provider' | 'admin';

export type OrderStatus =
  | 'CREATED'
  | 'PENDING_SHOP_APPROVAL'
  | 'SHOP_APPROVED'
  | 'TRADE_REJECTED'
  | 'ACTIVE'
  | 'INSTALLMENT_PAYMENT'
  | 'FULLY_PAID'
  | 'PAYMENT_COMPLETED'
  | 'SELLER_APPROVED'
  | 'DELIVERY_PENDING'
  | 'GOODS_DELIVERED'
  | 'BUYER_CONFIRMED'
  | 'WAITING_FOR_SHOP'
  | 'WAITING_FOR_CUSTOMER'
  | 'RELEASED'
  | 'DISPUTED'
  | 'UNDER_REVIEW'
  | 'RESOLVED'
  | 'REFUNDED'
  | 'CLOSED';

export type InstallmentFrequency = 'daily' | 'weekly' | 'biweekly' | 'monthly' | 'custom';

export type ProviderStatus = 'PENDING_APPROVAL' | 'ACTIVE' | 'REJECTED' | 'SUSPENDED';

export type FundStatus = 'ACTIVE' | 'PAUSED' | 'CLOSED';

export type EscrowTxType = 'DEPOSIT' | 'WITHDRAWAL';

export type ProviderServiceType = 'CASH_IN' | 'CASH_OUT' | 'BOTH';

export type EscrowTxStatus =
  | 'PENDING'
  | 'PENDING_PROVIDER'
  | 'PROCESSING'
  | 'PROVIDER_APPROVED'
  | 'INFO_REQUESTED'
  | 'PARTIAL_CONFIRMED'
  | 'COMPLETED'
  | 'FAILED'
  | 'CANCELLED'
  | 'REJECTED'
  | 'DISPUTED'
  | 'RESOLVED';

export type DisputeStatus =
  | 'Open'
  | 'Under Review'
  | 'Waiting for Shop Owner'
  | 'Waiting for Customer'
  | 'Resolved'
  | 'Refunded'
  | 'Closed';

export type LedgerTxType =
  | 'MARKETPLACE_PURCHASE'
  | 'INSTALLMENT_PAYMENT'
  | 'WALLET_TRANSFER'
  | 'ESCROW_DEPOSIT'
  | 'ESCROW_WITHDRAWAL'
  | 'ESCROW_RELEASE'
  | 'REFUND'
  | 'TREASURY_REVENUE'
  | 'PROVIDER_REGISTRATION'
  | 'COLLATERAL_PURCHASE'
  | 'DISPUTE_SETTLEMENT'
  | 'WALLET_TOPUP'
  | 'ADMIN_CAP_FUND';

export interface UserProfile {
  uid: string;
  userId: string;
  walletId: string;
  fullName: string;
  email: string;
  phone?: string;
  county?: string;
  town?: string;
  avatarUrl?: string;
  role: UserRole;
  isSeller: boolean;
  isProvider: boolean;
  status: 'ACTIVE' | 'SUSPENDED';
  twoFactorEnabled?: boolean;
  createdAt?: string;
  updatedAt?: string;
}

export interface UserDirectory {
  uid: string;
  userId: string;
  walletId: string;
  displayName: string;
  emailLower?: string;
  isSeller?: boolean;
  isProvider?: boolean;
}

export interface Wallet {
  uid: string;
  walletId: string;
  userId: string;
  currency: 'KSH';
  availableKsh: number;
  lockedKsh: number;
  escrowKsh: number;
  pendingKsh: number;
  updatedAt?: string;
}

export interface Category {
  id: string;
  name: string;
  slug: string;
  subcategories: string[];
  active: boolean;
}

export interface Shop {
  id: string;
  ownerUid: string;
  ownerName?: string;
  name: string;
  description?: string;
  shopCategory?: string;
  county: string;
  town: string;
  address: string;
  phone?: string;
  email?: string;
  businessHours?: string;
  deliveryOptions?: string[];
  paymentOptions?: string[];
  logoUrl?: string;
  bannerUrl?: string;
  rating?: number;
  reviewCount?: number;
  status: 'ACTIVE' | 'SUSPENDED';
  createdAt?: string;
  updatedAt?: string;
}

export interface Product {
  id: string;
  shopId: string;
  shopName?: string;
  ownerUid: string;
  name: string;
  description?: string;
  priceKsh: number;
  discountPercent?: number;
  category: string;
  subcategory?: string;
  brand?: string;
  model?: string;
  condition?: 'New' | 'Refurbished' | 'Used';
  quantity: number;
  sku?: string;
  warranty?: string;
  specifications?: string;
  deliveryInfo?: string;
  deliveryFeeKsh?: number;
  deliveryRegions?: string[];
  county?: string;
  town?: string;
  images?: string[];
  videos?: string[];
  featured?: boolean;
  trending?: boolean;
  lipaPolePoleEnabled?: boolean;
  minDepositPercent?: number;
  installmentTermsSummary?: string;
  activePolepoleCount?: number;
  pendingEscrowCount?: number;
  pendingDeliveryCount?: number;
  openDisputeCount?: number;
  rating?: number;
  reviewCount?: number;
  status: 'ACTIVE' | 'OUT_OF_STOCK' | 'DRAFT' | 'HIDDEN' | 'SUSPENDED' | 'REMOVED';
  createdAt?: string;
  updatedAt?: string;
}

export interface ProductSnapshot {
  productId: string;
  productName: string;
  productDescription: string;
  images: string[];
  originalPriceKsh: number;
  installmentTerms: {
    purchaseMode: 'LIPA_POLE_POLE' | 'BUY_NOW';
    initialDepositKsh: number;
    installmentAmountKsh: number;
    frequency: InstallmentFrequency;
  };
  shopInfo: {
    shopId: string;
    shopName: string;
    sellerUid: string;
    county?: string;
    town?: string;
  };
  purchaseTimestamp: string;
  orderId: string;
}

export interface PaymentHistoryEntry {
  id: string;
  amountKsh: number;
  txCode: string;
  timestamp: string;
  note: string;
}

export interface ApprovalHistoryEntry {
  actor: string;
  role: string;
  action: string;
  status: string;
  note?: string;
  timestamp: string;
}

export interface Order {
  id: string;
  orderCode: string;
  escrowCode: string;
  buyerUid: string;
  buyerName?: string;
  sellerUid: string;
  shopId?: string;
  shopName?: string;
  productId: string;
  productName?: string;
  productImage?: string;
  productSnapshot?: ProductSnapshot;
  paymentHistory?: PaymentHistoryEntry[];
  approvalHistory?: ApprovalHistoryEntry[];
  shopValidatedAvailable?: boolean;
  disputeId?: string;
  purchaseMode?: 'LIPA_POLE_POLE' | 'BUY_NOW';
  totalPriceKsh: number;
  initialDepositKsh?: number;
  installmentAmountKsh?: number;
  frequency?: InstallmentFrequency;
  paidKsh: number;
  remainingKsh: number;
  escrowBalanceKsh: number;
  installmentCount?: number;
  nextPaymentDate?: string;
  status: OrderStatus;
  deliveryNote?: string;
  disputeReason?: string;
  disputeResolution?: string;
  createdAt?: string;
  updatedAt?: string;
}

export interface ProviderVerificationDoc {
  name: string;
  dataUrl: string;
  docType?: string;
}

export interface ProviderApplication {
  uid: string;
  userId: string;
  businessName: string;
  providerType: string;
  contactPerson: string;
  phone: string;
  email: string;
  location: string;
  description: string;
  servicesOffered: ProviderServiceType;
  cashInFeePercent: number;
  cashOutFeePercent: number;
  feeDescription?: string;
  minAmountKsh: number;
  maxAmountKsh: number;
  paymentMethods: string[];
  logoUrl?: string;
  cashInInstructions?: string;
  cashOutInstructions?: string;
  settlementAccountMasked?: string;
  additionalInfo?: string;
  verificationDocs: ProviderVerificationDoc[];
  status: ProviderStatus;
  infoRequested?: boolean;
  adminNote?: string;
  submittedAt: string;
  updatedAt: string;
}

export interface EscrowProvider {
  uid: string;
  userId: string;
  businessName: string;
  providerType?: string;
  contactPerson?: string;
  phone?: string;
  email?: string;
  location?: string;
  description?: string;
  servicesOffered?: ProviderServiceType;
  cashInFeePercent?: number;
  cashOutFeePercent?: number;
  feeDescription?: string;
  minAmountKsh?: number;
  maxAmountKsh?: number;
  paymentMethods?: string[];
  logoUrl?: string;
  cashInInstructions?: string;
  cashOutInstructions?: string;
  defaultFundId?: string;
  infoRequested?: boolean;
  adminNote?: string;
  status: ProviderStatus;
  registrationFeeKsh: number;
  totalCollateralKsh: number;
  availableCollateralKsh: number;
  lockedCollateralKsh: number;
  platformContributedKsh?: number;
  discountedPurchasedKsh?: number;
  totalVolumeKsh?: number;
  rating?: number;
  registeredAt?: string;
  updatedAt?: string;
}

export interface EscrowFund {
  id: string;
  providerUid: string;
  providerName: string;
  name: string;
  description?: string;
  depositRatePercent: number;
  withdrawalRatePercent: number;
  minAmountKsh: number;
  maxAmountKsh: number;
  floatlinkMasked?: string;
  totalDepositedKsh?: number;
  totalWithdrawnKsh?: number;
  status: FundStatus;
  createdAt?: string;
}

export interface EscrowTransaction {
  id: string;
  escrowCode: string;
  fundId: string;
  fundName?: string;
  providerUid: string;
  providerName?: string;
  userUid: string;
  userName?: string;
  shopId?: string;
  shopName?: string;
  customerWalletBalanceKsh?: number;
  collateralReservedKsh?: number;
  depositProofUrl?: string;
  infoRequestedNote?: string;
  rejectionReason?: string;
  approvalHistory?: ApprovalHistoryEntry[];
  type: EscrowTxType;
  grossAmountKsh: number;
  ratePercent?: number;
  netKsh: number;
  floatlinkReference?: string;
  userConfirmed: boolean;
  providerConfirmed: boolean;
  payoutDetailsSummary?: string;
  paymentMethod?: string;
  failureReason?: string;
  status: EscrowTxStatus;
  disputeReason?: string;
  resolutionNote?: string;
  createdAt?: string;
  updatedAt?: string;
}

export interface DisputeMessage {
  id: string;
  senderUid: string;
  senderName: string;
  role: string;
  text: string;
  timestamp: string;
}

export interface DisputeCase {
  id: string;
  disputeCode: string;
  orderId: string;
  orderCode: string;
  escrowCode: string;
  buyerUid: string;
  buyerName: string;
  sellerUid: string;
  shopName: string;
  productSnapshot?: ProductSnapshot;
  paymentHistory?: PaymentHistoryEntry[];
  escrowAmountKsh: number;
  reason: string;
  status: DisputeStatus;
  messages: DisputeMessage[];
  evidenceUrls: string[];
  resolutionNote?: string;
  createdAt: string;
  updatedAt: string;
}

export interface FloatlinkSecret {
  id: string;
  ownerUid: string;
  counterpartyUid?: string;
  fundId?: string;
  escrowTxId?: string;
  floatlinkAccount: string;
  floatlinkAccountName: string;
  instructions?: string;
}

export interface CollateralHistory {
  id: string;
  providerUid: string;
  kind: 'INITIAL_COLLATERAL' | 'STANDARD_90_10_TOPUP' | 'DISCOUNTED_PURCHASE' | 'REDUCTION' | 'REFUND';
  totalCollateralDeltaKsh: number;
  providerPaidKsh: number;
  platformContributionKsh: number;
  txCode: string;
  createdAt?: string;
}

export interface LedgerTransaction {
  id: string;
  txCode: string;
  type: LedgerTxType;
  senderUid?: string;
  senderLabel: string;
  receiverUid?: string;
  receiverLabel: string;
  amountKsh: number;
  feeKsh: number;
  currency: 'KSH';
  status: 'COMPLETED' | 'PENDING' | 'FROZEN' | 'DISPUTED' | 'REFUNDED';
  reference?: string;
  orderId?: string;
  escrowId?: string;
  createdAt?: string;
}

export interface PlatformMonetaryState {
  capLimitKsh: number;
  totalInPlatformKsh: number;
  totalInWalletsKsh: number;
  totalMarketplaceEscrowKsh: number;
  totalProviderCollateralKsh: number;
  totalTreasuryKsh: number;
  marketplaceFeeRevenueKsh?: number;
  providerRegRevenueKsh?: number;
  platformIncentivesUsedKsh?: number;
  updatedAt?: string;
}

export interface AuditLog {
  id: string;
  actorUid: string;
  actorLabel?: string;
  action: string;
  targetType: string;
  targetId: string;
  summary: string;
  previousStatus?: string;
  newStatus?: string;
  device?: string;
  ip?: string;
  orderId?: string;
  escrowId?: string;
  txCode?: string;
  createdAt?: string;
}

export interface NotificationItem {
  id: string;
  recipientUid: string;
  title: string;
  body: string;
  category?: string;
  read: boolean;
  createdAt?: string;
}

export interface ReviewItem {
  id: string;
  productId: string;
  shopId: string;
  authorUid: string;
  authorName?: string;
  rating: number;
  comment: string;
  createdAt?: string;
}

export interface WishlistItem {
  id: string;
  uid: string;
  productId: string;
  createdAt?: string;
}

export interface CapFundTransfer {
  id: string;
  txCode: string;
  recipientUid: string;
  recipientUserId: string;
  recipientName: string;
  recipientEmail?: string;
  recipientPhone?: string;
  amountKsh: number;
  reason?: string;
  adminUid: string;
  adminName: string;
  adminEmail?: string;
  status: 'COMPLETED' | 'FAILED';
  createdAt: string;
}
