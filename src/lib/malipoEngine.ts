import Decimal from 'decimal.js';
import type { User as FirebaseUser } from 'firebase/auth';
import {
  doc,
  getDoc,
  runTransaction,
  setDoc,
  updateDoc,
  writeBatch,
} from 'firebase/firestore';
import {
  ADMIN_BOOTSTRAP_EMAIL,
  db,
  handleFirestoreError,
  OperationType,
} from './firebase';
import { emitRealtimeEvent, fetchClientMeta } from './apiClient';
import {
  computeDiscountedCollateral,
  computeFundNetKsh,
  computeMarketplaceSettlement,
  computeStandardTopUp,
  generateMalipoCode,
  maskFloatlinkAccount,
  PLATFORM_CAP_KSH,
  PROVIDER_INIT_COLLATERAL_KSH,
  PROVIDER_REG_FEE_KSH,
  PROVIDER_TOTAL_ENTRY_KSH,
  toDecimal,
  toNumber,
} from './money';
import {
  buildSeedProducts,
  buildSeedProviderAndFunds,
  buildSeedShops,
  INITIAL_CATEGORIES,
} from '../data/kenyaCatalog';
import type {
  ApprovalHistoryEntry,
  DisputeCase,
  DisputeMessage,
  DisputeStatus,
  EscrowFund,
  EscrowProvider,
  EscrowTransaction,
  EscrowTxStatus,
  InstallmentFrequency,
  LedgerTxType,
  Order,
  OrderStatus,
  PaymentHistoryEntry,
  PlatformMonetaryState,
  Product,
  ProductSnapshot,
  Shop,
  UserProfile,
  Wallet,
} from '../types/malipo';

function nowIso() {
  return new Date().toISOString();
}

function uidSuffix() {
  return `${Date.now()}_${Math.floor(Math.random() * 10000)}`;
}

function encodeEmailLookupId(email: string): string {
  const clean = email.trim().toLowerCase();
  const encoded = btoa(clean).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  return `em_${encoded}`;
}

export function isBootstrapAdminEmail(email?: string | null): boolean {
  return Boolean(email && email.toLowerCase() === ADMIN_BOOTSTRAP_EMAIL.toLowerCase());
}

export async function ensureUserAccount(user: FirebaseUser): Promise<{
  profile: UserProfile;
  wallet: Wallet;
}> {
  const userRef = doc(db, 'users', user.uid);
  const walletRef = doc(db, 'wallets', user.uid);
  const dirRef = doc(db, 'userDirectory', user.uid);
  const adminRole = isBootstrapAdminEmail(user.email);

  try {
    const existingSnap = await getDoc(userRef);
    const walletSnap = await getDoc(walletRef);

    if (existingSnap.exists() && walletSnap.exists()) {
      const profile = existingSnap.data() as UserProfile;
      const wallet = walletSnap.data() as Wallet;
      return { profile, wallet };
    }

    const userId = existingSnap.exists()
      ? (existingSnap.data() as UserProfile).userId
      : generateMalipoCode('USR-ML');
    const walletId = walletSnap.exists()
      ? (walletSnap.data() as Wallet).walletId
      : generateMalipoCode('WLT-ML');
    const timestamp = nowIso();

    const profile: UserProfile = existingSnap.exists()
      ? (existingSnap.data() as UserProfile)
      : {
          uid: user.uid,
          userId,
          walletId,
          fullName: user.displayName || user.email?.split('@')[0] || 'Malipo Member',
          email: user.email || '',
          phone: '',
          county: 'Nairobi',
          town: 'Westlands',
          avatarUrl: user.photoURL || '',
          role: 'buyer',
          isSeller: false,
          isProvider: false,
          status: 'ACTIVE',
          twoFactorEnabled: false,
          createdAt: timestamp,
          updatedAt: timestamp,
        };

    // Strict rule: Every newly created account ALWAYS starts with Wallet Balance = 0
    const wallet: Wallet = walletSnap.exists()
      ? (walletSnap.data() as Wallet)
      : {
          uid: user.uid,
          walletId,
          userId,
          currency: 'KSH',
          availableKsh: 0,
          lockedKsh: 0,
          escrowKsh: 0,
          pendingKsh: 0,
          updatedAt: timestamp,
        };

    const batch = writeBatch(db);
    if (!existingSnap.exists()) {
      batch.set(userRef, profile);
    }
    if (!walletSnap.exists()) {
      batch.set(walletRef, wallet);
    }
    const dirPayload = {
      uid: user.uid,
      userId,
      walletId,
      displayName: profile.fullName,
      emailLower: (user.email || '').toLowerCase(),
      isSeller: profile.isSeller,
      isProvider: profile.isProvider,
    };
    batch.set(dirRef, dirPayload, { merge: true });
    batch.set(doc(db, 'userDirectory', userId), dirPayload, { merge: true });
    batch.set(doc(db, 'userDirectory', walletId), dirPayload, { merge: true });
    if (user.email) {
      batch.set(doc(db, 'userDirectory', encodeEmailLookupId(user.email)), dirPayload, { merge: true });
    }
    if (adminRole) {
      batch.set(doc(db, 'admins', user.uid), { uid: user.uid, email: user.email, active: true });
    }
    await batch.commit();

    return { profile, wallet };
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `users/${user.uid}`);
  }
}

export async function initializePlatformCatalogOnce(adminUser: FirebaseUser): Promise<boolean> {
  if (!isBootstrapAdminEmail(adminUser.email)) return false;

  const monRef = doc(db, 'platformMonetaryState', 'global');
  try {
    const monSnap = await getDoc(monRef);
    if (monSnap.exists()) return false;

    const meta = await fetchClientMeta();
    const batch = writeBatch(db);
    const now = nowIso();
    const { provider, funds } = buildSeedProviderAndFunds(adminUser.uid);

    for (const cat of INITIAL_CATEGORIES) {
      batch.set(doc(db, 'categories', cat.id), cat);
    }
    for (const shop of buildSeedShops(adminUser.uid)) {
      batch.set(doc(db, 'shops', shop.id), shop);
    }
    for (const product of buildSeedProducts(adminUser.uid)) {
      batch.set(doc(db, 'products', product.id), product);
    }

    batch.set(doc(db, 'escrowProviders', adminUser.uid), provider);
    for (const fund of funds) {
      batch.set(doc(db, 'escrowFunds', fund.id), fund);
      batch.set(doc(db, 'floatlinkSecrets', `fund_${fund.id}`), {
        id: `fund_${fund.id}`,
        ownerUid: adminUser.uid,
        fundId: fund.id,
        floatlinkAccount: fund.id === 'fund_savannah_express' ? 'FL-NBO-7749-882' : 'FL-MBA-3021-419',
        floatlinkAccountName: 'Savannah FloatLink Settlement Desk Ltd',
        instructions:
          'Send exact KSH amount via FloatLink Transfer using your Escrow Code as payment reference, then upload proof or confirm.',
      });
    }

    const monetary: PlatformMonetaryState = {
      capLimitKsh: 1_000_000_000_000,
      totalInPlatformKsh: 505000,
      totalInWalletsKsh: 0,
      totalMarketplaceEscrowKsh: 0,
      totalProviderCollateralKsh: 500000,
      totalTreasuryKsh: 5000,
      marketplaceFeeRevenueKsh: 0,
      providerRegRevenueKsh: 5000,
      platformIncentivesUsedKsh: 50000,
      updatedAt: now,
    };
    batch.set(monRef, monetary);

    batch.set(doc(db, 'users', adminUser.uid), { isSeller: true, isProvider: true, updatedAt: now }, { merge: true });
    batch.set(doc(db, 'auditLogs', `log_init_${Date.now()}`), {
      id: `log_init_${Date.now()}`,
      actorUid: adminUser.uid,
      actorLabel: adminUser.email || 'Admin',
      action: 'PLATFORM_CATALOG_INITIALIZED',
      targetType: 'PLATFORM',
      targetId: 'global',
      summary: 'Initialized 14 marketplace categories, 4 Kenyan shops, 6 products, and FloatLink treasury baseline.',
      previousStatus: 'UNINITIALIZED',
      newStatus: 'ACTIVE',
      device: meta.device,
      ip: meta.ip,
      txCode: 'TX-MALIPO-000000001',
      createdAt: now,
    });

    await batch.commit();
    return true;
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, 'platformMonetaryState/global');
  }
}

export async function transferWalletKsh(
  senderUid: string,
  senderLabel: string,
  recipientQuery: string,
  amountKsh: number,
  referenceNote: string
): Promise<string> {
  if (amountKsh <= 0) throw new Error('Transfer amount must be greater than KSH 0.');
  const clean = recipientQuery.trim();
  if (!clean) throw new Error('Enter recipient email, User ID, or Wallet ID.');

  try {
    const candidates = clean.includes('@') ? [encodeEmailLookupId(clean)] : [clean];

    let foundData: { uid: string; userId: string; displayName: string } | null = null;
    for (const key of candidates) {
      if (/^[a-zA-Z0-9_\-]+$/.test(key)) {
        const snap = await getDoc(doc(db, 'userDirectory', key));
        if (snap.exists()) {
          foundData = snap.data() as { uid: string; userId: string; displayName: string };
          break;
        }
      }
    }
    if (!foundData) {
      throw new Error('Recipient not found on Malipo Market. Check email, User ID, or Wallet ID.');
    }

    const receiverDir = foundData;
    if (receiverDir.uid === senderUid) {
      throw new Error('You cannot transfer KSH to your own wallet.');
    }

    const meta = await fetchClientMeta();
    const txCode = generateMalipoCode('TX-MALIPO');
    const txId = `tx_${uidSuffix()}`;
    const now = nowIso();

    await runTransaction(db, async (tx) => {
      const sWalletRef = doc(db, 'wallets', senderUid);
      const rWalletRef = doc(db, 'wallets', receiverDir.uid);
      const [sSnap, rSnap] = await Promise.all([tx.get(sWalletRef), tx.get(rWalletRef)]);
      if (!sSnap.exists() || !rSnap.exists()) throw new Error('Wallet record missing.');

      const sWallet = sSnap.data() as Wallet;
      const rWallet = rSnap.data() as Wallet;
      const amt = toDecimal(amountKsh);
      if (toDecimal(sWallet.availableKsh).lt(amt)) {
        throw new Error('Insufficient available KSH wallet balance.');
      }

      tx.update(sWalletRef, {
        availableKsh: toNumber(toDecimal(sWallet.availableKsh).minus(amt)),
        updatedAt: now,
      });
      tx.update(rWalletRef, {
        availableKsh: toNumber(toDecimal(rWallet.availableKsh).plus(amt)),
        updatedAt: now,
      });

      tx.set(doc(db, 'ledgerTransactions', txId), {
        id: txId,
        txCode,
        type: 'WALLET_TRANSFER' as LedgerTxType,
        senderUid,
        senderLabel,
        receiverUid: receiverDir.uid,
        receiverLabel: `${receiverDir.displayName} (${receiverDir.userId})`,
        amountKsh: toNumber(amt),
        feeKsh: 0,
        currency: 'KSH',
        status: 'COMPLETED',
        reference: referenceNote || 'Internal KSH Transfer',
        createdAt: now,
      });

      const n1 = `ntf_${uidSuffix()}_s`;
      const n2 = `ntf_${uidSuffix()}_r`;
      tx.set(doc(db, 'notifications', n1), {
        id: n1,
        recipientUid: senderUid,
        title: 'KSH Sent',
        body: `Sent KSH ${toNumber(amt).toLocaleString()} to ${receiverDir.displayName} (${txCode}).`,
        category: 'WALLET',
        read: false,
        createdAt: now,
      });
      tx.set(doc(db, 'notifications', n2), {
        id: n2,
        recipientUid: receiverDir.uid,
        title: 'KSH Received',
        body: `Received KSH ${toNumber(amt).toLocaleString()} from ${senderLabel} (${txCode}).`,
        category: 'WALLET',
        read: false,
        createdAt: now,
      });

      const logId = `log_${uidSuffix()}`;
      tx.set(doc(db, 'auditLogs', logId), {
        id: logId,
        actorUid: senderUid,
        actorLabel: senderLabel,
        action: 'WALLET_TRANSFER',
        targetType: 'WALLET',
        targetId: receiverDir.uid,
        summary: `Transferred KSH ${toNumber(amt)} to ${receiverDir.userId}.`,
        previousStatus: 'COMPLETED',
        newStatus: 'COMPLETED',
        device: meta.device,
        ip: meta.ip,
        txCode,
        createdAt: now,
      });
    });

    void emitRealtimeEvent({
      topic: 'wallet',
      event: 'wallet:updated',
      actorUid: senderUid,
      targetUids: [senderUid, receiverDir.uid],
      payload: { txCode, amountKsh },
    });

    return txCode;
  } catch (error) {
    if (error instanceof Error && !error.message.includes('permission')) throw error;
    handleFirestoreError(error, OperationType.WRITE, `wallets/${senderUid}`);
  }
}

// --- MARKETPLACE TRADE WORKFLOW (TWO-PARTY ESCROW + PRODUCT SNAPSHOT) ---

export async function createMarketplaceOrder(params: {
  buyerUid: string;
  buyerName: string;
  product: Product;
  purchaseMode: 'LIPA_POLE_POLE' | 'BUY_NOW';
  initialDepositKsh: number;
  installmentAmountKsh: number;
  frequency: InstallmentFrequency;
}): Promise<{ orderId: string; orderCode: string; txCode: string }> {
  const { buyerUid, buyerName, product, purchaseMode, initialDepositKsh, installmentAmountKsh, frequency } = params;
  const total = toDecimal(product.priceKsh);
  const deposit = purchaseMode === 'BUY_NOW' ? total : toDecimal(initialDepositKsh);

  if (deposit.lte(0) || deposit.gt(total)) {
    throw new Error('Initial deposit must be between KSH 1 and the product price.');
  }

  const meta = await fetchClientMeta();
  const orderId = `ord_${uidSuffix()}`;
  const orderCode = generateMalipoCode('ORD-ML');
  const escrowCode = generateMalipoCode('ESC-ML');
  const txCode = generateMalipoCode('TX-MALIPO');
  const txId = `tx_${uidSuffix()}`;
  const now = nowIso();

  try {
    await runTransaction(db, async (tx) => {
      const buyerWalletRef = doc(db, 'wallets', buyerUid);
      const productRef = doc(db, 'products', product.id);
      const monRef = doc(db, 'platformMonetaryState', 'global');
      const [wSnap, pSnap, mSnap] = await Promise.all([
        tx.get(buyerWalletRef),
        tx.get(productRef),
        tx.get(monRef),
      ]);

      if (!wSnap.exists()) throw new Error('Buyer wallet missing.');
      if (!pSnap.exists()) throw new Error('Product no longer exists.');

      const wallet = wSnap.data() as Wallet;
      const liveProd = pSnap.data() as Product;
      if (liveProd.status === 'REMOVED' || liveProd.status === 'SUSPENDED') {
        throw new Error('This product listing is no longer available for new orders.');
      }
      if (liveProd.quantity < 1) throw new Error('Product is out of stock.');
      if (toDecimal(wallet.availableKsh).lt(deposit)) {
        throw new Error(`Insufficient wallet KSH. Need KSH ${toNumber(deposit).toLocaleString()} for initial escrow lock.`);
      }

      const remaining = total.minus(deposit);
      const nextAvail = toDecimal(wallet.availableKsh).minus(deposit);
      const nextEscrow = toDecimal(wallet.escrowKsh).plus(deposit);

      tx.update(buyerWalletRef, {
        availableKsh: toNumber(nextAvail),
        escrowKsh: toNumber(nextEscrow),
        updatedAt: now,
      });

      tx.update(productRef, {
        quantity: liveProd.quantity - 1,
        status: liveProd.quantity - 1 === 0 ? 'OUT_OF_STOCK' : liveProd.status,
      });

      if (mSnap.exists()) {
        const mon = mSnap.data() as PlatformMonetaryState;
        tx.update(monRef, {
          totalInWalletsKsh: toNumber(Decimal.max(0, toDecimal(mon.totalInWalletsKsh).minus(deposit))),
          totalMarketplaceEscrowKsh: toNumber(toDecimal(mon.totalMarketplaceEscrowKsh).plus(deposit)),
          updatedAt: now,
        });
      }

      const daysMap: Record<InstallmentFrequency, number> = {
        daily: 1,
        weekly: 7,
        biweekly: 14,
        monthly: 30,
        custom: 10,
      };
      const nextPaymentDate =
        remaining.eq(0)
          ? 'Completed'
          : new Date(Date.now() + daysMap[frequency] * 86400_000).toISOString().slice(0, 10);

      // Immutable Product Snapshot saved at purchase time
      const productSnapshot: ProductSnapshot = {
        productId: liveProd.id,
        productName: liveProd.name,
        productDescription: liveProd.description || '',
        images: (liveProd.images && liveProd.images.length > 0 ? liveProd.images : []).slice(0, 8),
        originalPriceKsh: liveProd.priceKsh,
        installmentTerms: {
          purchaseMode,
          initialDepositKsh: toNumber(deposit),
          installmentAmountKsh: toNumber(toDecimal(installmentAmountKsh)),
          frequency,
        },
        shopInfo: {
          shopId: liveProd.shopId,
          shopName: liveProd.shopName || 'Verified Shop',
          sellerUid: liveProd.ownerUid,
          county: liveProd.county || '',
          town: liveProd.town || '',
        },
        purchaseTimestamp: now,
        orderId,
      };

      const initialPayment: PaymentHistoryEntry = {
        id: txId,
        amountKsh: toNumber(deposit),
        txCode,
        timestamp: now,
        note: purchaseMode === 'BUY_NOW' ? 'Full Payment Escrowed' : 'Initial Lipa Pole Pole Deposit Escrowed',
      };

      const initialApproval: ApprovalHistoryEntry = {
        actor: buyerName,
        role: 'Customer',
        action: 'TRADE_CREATED',
        status: 'PENDING_SHOP_APPROVAL',
        note: `Locked KSH ${toNumber(deposit).toLocaleString()} into escrow ${escrowCode}; awaiting Shop Owner approval.`,
        timestamp: now,
      };

      const orderDoc: Order = {
        id: orderId,
        orderCode,
        escrowCode,
        buyerUid,
        buyerName,
        sellerUid: liveProd.ownerUid,
        shopId: liveProd.shopId,
        shopName: liveProd.shopName || 'Verified Shop',
        productId: liveProd.id,
        productName: liveProd.name,
        productImage: liveProd.images?.[0] || '',
        productSnapshot,
        paymentHistory: [initialPayment],
        approvalHistory: [initialApproval],
        purchaseMode,
        totalPriceKsh: toNumber(total),
        initialDepositKsh: toNumber(deposit),
        installmentAmountKsh: toNumber(toDecimal(installmentAmountKsh)),
        frequency,
        paidKsh: toNumber(deposit),
        remainingKsh: toNumber(remaining),
        escrowBalanceKsh: toNumber(deposit),
        installmentCount: 1,
        nextPaymentDate,
        status: 'PENDING_SHOP_APPROVAL',
        createdAt: now,
        updatedAt: now,
      };

      tx.set(doc(db, 'orders', orderId), orderDoc);

      tx.set(doc(db, 'ledgerTransactions', txId), {
        id: txId,
        txCode,
        type: (purchaseMode === 'BUY_NOW' ? 'MARKETPLACE_PURCHASE' : 'INSTALLMENT_PAYMENT') as LedgerTxType,
        senderUid: buyerUid,
        senderLabel: buyerName,
        receiverUid: liveProd.ownerUid,
        receiverLabel: `Escrow (${orderCode})`,
        amountKsh: toNumber(deposit),
        feeKsh: 0,
        currency: 'KSH',
        status: 'COMPLETED',
        reference: `${liveProd.name} · Trade Created (Pending Shop Approval)`,
        orderId: orderCode,
        escrowId: escrowCode,
        createdAt: now,
      });

      const nBuyer = `ntf_${uidSuffix()}_b`;
      const nSeller = `ntf_${uidSuffix()}_s`;
      tx.set(doc(db, 'notifications', nBuyer), {
        id: nBuyer,
        recipientUid: buyerUid,
        title: 'Trade Created — Awaiting Shop Owner',
        body: `${orderCode}: KSH ${toNumber(deposit).toLocaleString()} locked in escrow for ${liveProd.name}.`,
        category: 'ORDER',
        read: false,
        createdAt: now,
      });
      tx.set(doc(db, 'notifications', nSeller), {
        id: nSeller,
        recipientUid: liveProd.ownerUid,
        title: 'New Trade Request Received',
        body: `${buyerName} requested ${orderCode} for ${liveProd.name}. Approve or reject in Orders.`,
        category: 'ORDER',
        read: false,
        createdAt: now,
      });

      const logId = `log_${uidSuffix()}`;
      tx.set(doc(db, 'auditLogs', logId), {
        id: logId,
        actorUid: buyerUid,
        actorLabel: buyerName,
        action: 'TRADE_CREATED',
        targetType: 'ORDER',
        targetId: orderCode,
        summary: `Locked KSH ${toNumber(deposit)} into marketplace escrow ${escrowCode} with product snapshot.`,
        previousStatus: 'NONE',
        newStatus: 'PENDING_SHOP_APPROVAL',
        device: meta.device,
        ip: meta.ip,
        orderId: orderCode,
        escrowId: escrowCode,
        txCode,
        createdAt: now,
      });
    });

    void emitRealtimeEvent({
      topic: 'trade',
      event: 'trade:updated',
      actorUid: buyerUid,
      targetUids: [buyerUid, product.ownerUid],
      broadcastMarket: true,
      payload: { orderId, orderCode, status: 'PENDING_SHOP_APPROVAL', shopId: product.shopId },
    });

    return { orderId, orderCode, txCode };
  } catch (error) {
    if (error instanceof Error && !error.message.includes('permission')) throw error;
    handleFirestoreError(error, OperationType.WRITE, `orders/${orderId}`);
  }
}

export async function shopOwnerTradeAction(params: {
  sellerUid: string;
  sellerLabel: string;
  orderId: string;
  action: 'APPROVE_TRADE' | 'REJECT_TRADE' | 'CONFIRM_AVAILABLE' | 'MARK_UNAVAILABLE';
  note?: string;
}): Promise<string> {
  const { sellerUid, sellerLabel, orderId, action, note } = params;
  const meta = await fetchClientMeta();
  const txCode = generateMalipoCode('TX-MALIPO');
  const now = nowIso();
  let buyerUidToNotify = '';
  let shopIdToNotify = '';
  let newStatusOut: OrderStatus = 'PENDING_SHOP_APPROVAL';

  try {
    await runTransaction(db, async (tx) => {
      const orderRef = doc(db, 'orders', orderId);
      const oSnap = await tx.get(orderRef);
      if (!oSnap.exists()) throw new Error('Order not found.');
      const order = oSnap.data() as Order;
      if (order.sellerUid !== sellerUid) throw new Error('Only the Shop Owner can manage this trade.');

      buyerUidToNotify = order.buyerUid;
      shopIdToNotify = order.shopId || '';
      const prevStatus = order.status;
      const history = [...(order.approvalHistory || [])];

      if (action === 'APPROVE_TRADE') {
        if (order.status !== 'PENDING_SHOP_APPROVAL') {
          throw new Error('Trade is not awaiting Shop Owner approval.');
        }
        newStatusOut = 'SHOP_APPROVED';
        history.push({
          actor: sellerLabel,
          role: 'Shop Owner',
          action: 'APPROVE_TRADE',
          status: newStatusOut,
          note: note || 'Shop Owner approved trade; awaiting customer confirmation.',
          timestamp: now,
        });
        tx.update(orderRef, {
          status: newStatusOut,
          approvalHistory: history,
          updatedAt: now,
        });
        const nId = `ntf_${uidSuffix()}_sa`;
        tx.set(doc(db, 'notifications', nId), {
          id: nId,
          recipientUid: order.buyerUid,
          title: 'Shop Owner Approved Trade',
          body: `${order.shopName} approved ${order.orderCode}. Confirm trade to activate escrow & installments.`,
          category: 'ORDER',
          read: false,
          createdAt: now,
        });
      } else if (action === 'REJECT_TRADE') {
        if (order.status !== 'PENDING_SHOP_APPROVAL') {
          throw new Error('Only trades pending Shop Owner approval can be rejected.');
        }
        const buyerWalletRef = doc(db, 'wallets', order.buyerUid);
        const productRef = doc(db, 'products', order.productId);
        const monRef = doc(db, 'platformMonetaryState', 'global');
        const [bwSnap, pSnap, mSnap] = await Promise.all([
          tx.get(buyerWalletRef),
          tx.get(productRef),
          tx.get(monRef),
        ]);
        if (!bwSnap.exists()) throw new Error('Buyer wallet missing.');

        const bw = bwSnap.data() as Wallet;
        const refundAmt = toDecimal(order.escrowBalanceKsh);
        tx.update(buyerWalletRef, {
          escrowKsh: toNumber(Decimal.max(0, toDecimal(bw.escrowKsh).minus(refundAmt))),
          availableKsh: toNumber(toDecimal(bw.availableKsh).plus(refundAmt)),
          updatedAt: now,
        });

        if (pSnap.exists()) {
          const prod = pSnap.data() as Product;
          if (prod.status !== 'REMOVED') {
            tx.update(productRef, {
              quantity: prod.quantity + 1,
              status: prod.status === 'OUT_OF_STOCK' ? 'ACTIVE' : prod.status,
            });
          }
        }

        if (mSnap.exists()) {
          const mon = mSnap.data() as PlatformMonetaryState;
          tx.update(monRef, {
            totalMarketplaceEscrowKsh: toNumber(
              Decimal.max(0, toDecimal(mon.totalMarketplaceEscrowKsh).minus(refundAmt))
            ),
            totalInWalletsKsh: toNumber(toDecimal(mon.totalInWalletsKsh).plus(refundAmt)),
            updatedAt: now,
          });
        }

        newStatusOut = 'TRADE_REJECTED';
        history.push({
          actor: sellerLabel,
          role: 'Shop Owner',
          action: 'REJECT_TRADE',
          status: newStatusOut,
          note: note || 'Shop Owner declined trade; escrowed KSH returned to buyer.',
          timestamp: now,
        });
        tx.update(orderRef, {
          status: newStatusOut,
          escrowBalanceKsh: 0,
          disputeReason: note || 'Shop Owner rejected trade',
          approvalHistory: history,
          updatedAt: now,
        });

        const txId = `tx_${uidSuffix()}_rej`;
        tx.set(doc(db, 'ledgerTransactions', txId), {
          id: txId,
          txCode,
          type: 'REFUND' as LedgerTxType,
          senderUid: order.escrowCode,
          senderLabel: `Escrow (${order.orderCode})`,
          receiverUid: order.buyerUid,
          receiverLabel: order.buyerName || 'Customer',
          amountKsh: toNumber(refundAmt),
          feeKsh: 0,
          currency: 'KSH',
          status: 'REFUNDED',
          reference: `Trade Rejected by Shop Owner: ${note || 'Escrow refunded'}`,
          orderId: order.orderCode,
          escrowId: order.escrowCode,
          createdAt: now,
        });

        const nId = `ntf_${uidSuffix()}_srj`;
        tx.set(doc(db, 'notifications', nId), {
          id: nId,
          recipientUid: order.buyerUid,
          title: 'Trade Rejected & Escrow Refunded',
          body: `${order.shopName} rejected ${order.orderCode}. KSH ${toNumber(refundAmt).toLocaleString()} returned to your wallet.`,
          category: 'ORDER',
          read: false,
          createdAt: now,
        });
      } else if (action === 'CONFIRM_AVAILABLE') {
        if (!['FULLY_PAID', 'PAYMENT_COMPLETED'].includes(order.status)) {
          throw new Error('Order must be 100% paid before confirming availability.');
        }
        newStatusOut = 'SELLER_APPROVED';
        history.push({
          actor: sellerLabel,
          role: 'Shop Owner',
          action: 'CONFIRM_AVAILABLE',
          status: newStatusOut,
          note: note || 'Shop Owner verified item is in stock and ready for dispatch.',
          timestamp: now,
        });
        tx.update(orderRef, {
          status: newStatusOut,
          shopValidatedAvailable: true,
          approvalHistory: history,
          updatedAt: now,
        });
        const nId = `ntf_${uidSuffix()}_ava`;
        tx.set(doc(db, 'notifications', nId), {
          id: nId,
          recipientUid: order.buyerUid,
          title: 'Product Availability Confirmed',
          body: `${order.shopName} confirmed availability for ${order.orderCode} and is preparing delivery.`,
          category: 'DELIVERY',
          read: false,
          createdAt: now,
        });
      } else if (action === 'MARK_UNAVAILABLE') {
        if (!['FULLY_PAID', 'PAYMENT_COMPLETED'].includes(order.status)) {
          throw new Error('Availability validation applies after full payment.');
        }
        newStatusOut = 'WAITING_FOR_CUSTOMER';
        history.push({
          actor: sellerLabel,
          role: 'Shop Owner',
          action: 'MARK_UNAVAILABLE',
          status: newStatusOut,
          note: note || 'Shop Owner reported product unavailable after full payment.',
          timestamp: now,
        });
        tx.update(orderRef, {
          status: newStatusOut,
          shopValidatedAvailable: false,
          disputeReason: note || 'Product marked unavailable by Shop Owner after 100% payment.',
          approvalHistory: history,
          updatedAt: now,
        });
        const nId = `ntf_${uidSuffix()}_unv`;
        tx.set(doc(db, 'notifications', nId), {
          id: nId,
          recipientUid: order.buyerUid,
          title: 'Product Unavailable — Raise Dispute',
          body: `${order.shopName} reported ${order.orderCode} unavailable. Click Raise Dispute to claim a 100% escrow refund.`,
          category: 'DISPUTE',
          read: false,
          createdAt: now,
        });
      }

      const logId = `log_${uidSuffix()}`;
      tx.set(doc(db, 'auditLogs', logId), {
        id: logId,
        actorUid: sellerUid,
        actorLabel: sellerLabel,
        action: `SHOP_${action}`,
        targetType: 'ORDER',
        targetId: order.orderCode,
        summary: `Shop Owner executed ${action} on ${order.orderCode}${note ? ` (${note})` : ''}.`,
        previousStatus: prevStatus,
        newStatus: newStatusOut,
        device: meta.device,
        ip: meta.ip,
        orderId: order.orderCode,
        escrowId: order.escrowCode,
        txCode,
        createdAt: now,
      });
    });

    void emitRealtimeEvent({
      topic: 'trade',
      event: 'trade:updated',
      actorUid: sellerUid,
      targetUids: [sellerUid, buyerUidToNotify],
      payload: { orderId, shopId: shopIdToNotify, status: newStatusOut },
    });
    if (action === 'REJECT_TRADE') {
      void emitRealtimeEvent({
        topic: 'wallet',
        event: 'wallet:updated',
        actorUid: sellerUid,
        targetUids: [buyerUidToNotify],
        payload: { orderId },
      });
    }

    return txCode;
  } catch (error) {
    if (error instanceof Error && !error.message.includes('permission')) throw error;
    handleFirestoreError(error, OperationType.UPDATE, `orders/${orderId}`);
  }
}

export async function customerConfirmTrade(params: {
  buyerUid: string;
  buyerName: string;
  orderId: string;
}): Promise<string> {
  const { buyerUid, buyerName, orderId } = params;
  const meta = await fetchClientMeta();
  const txCode = generateMalipoCode('TX-MALIPO');
  const now = nowIso();
  let sellerUidToNotify = '';
  let nextStatus: OrderStatus = 'INSTALLMENT_PAYMENT';

  try {
    await runTransaction(db, async (tx) => {
      const orderRef = doc(db, 'orders', orderId);
      const oSnap = await tx.get(orderRef);
      if (!oSnap.exists()) throw new Error('Order not found.');
      const order = oSnap.data() as Order;
      if (order.buyerUid !== buyerUid) throw new Error('Only the customer can confirm this trade.');
      if (order.status !== 'SHOP_APPROVED') {
        throw new Error('Shop Owner approval is required before customer confirmation.');
      }

      sellerUidToNotify = order.sellerUid;
      nextStatus = order.remainingKsh === 0 ? 'FULLY_PAID' : 'INSTALLMENT_PAYMENT';
      const history = [...(order.approvalHistory || [])];
      history.push({
        actor: buyerName,
        role: 'Customer',
        action: 'CONFIRM_TRADE',
        status: nextStatus,
        note:
          order.remainingKsh === 0
            ? 'Customer confirmed trade; 100% payment locked in escrow.'
            : 'Customer confirmed trade; Lipa Pole Pole installment schedule is now active.',
        timestamp: now,
      });

      tx.update(orderRef, {
        status: nextStatus,
        approvalHistory: history,
        updatedAt: now,
      });

      const nId = `ntf_${uidSuffix()}_cc`;
      tx.set(doc(db, 'notifications', nId), {
        id: nId,
        recipientUid: order.sellerUid,
        title: 'Customer Confirmed Trade',
        body: `${buyerName} confirmed ${order.orderCode}. ${
          order.remainingKsh === 0 ? 'Full payment is locked in escrow.' : 'Installments are now active.'
        }`,
        category: 'ORDER',
        read: false,
        createdAt: now,
      });

      const logId = `log_${uidSuffix()}`;
      tx.set(doc(db, 'auditLogs', logId), {
        id: logId,
        actorUid: buyerUid,
        actorLabel: buyerName,
        action: 'CUSTOMER_CONFIRM_TRADE',
        targetType: 'ORDER',
        targetId: order.orderCode,
        summary: `Customer confirmed ${order.orderCode}; transitioned to ${nextStatus}.`,
        previousStatus: order.status,
        newStatus: nextStatus,
        device: meta.device,
        ip: meta.ip,
        orderId: order.orderCode,
        escrowId: order.escrowCode,
        txCode,
        createdAt: now,
      });
    });

    void emitRealtimeEvent({
      topic: 'trade',
      event: 'trade:updated',
      actorUid: buyerUid,
      targetUids: [buyerUid, sellerUidToNotify],
      payload: { orderId, status: nextStatus },
    });

    return txCode;
  } catch (error) {
    if (error instanceof Error && !error.message.includes('permission')) throw error;
    handleFirestoreError(error, OperationType.UPDATE, `orders/${orderId}`);
  }
}

export async function payOrderInstallment(
  buyerUid: string,
  buyerName: string,
  orderId: string,
  payAmountKsh: number
): Promise<string> {
  if (payAmountKsh <= 0) throw new Error('Installment payment must exceed KSH 0.');
  const meta = await fetchClientMeta();
  const txCode = generateMalipoCode('TX-MALIPO');
  const txId = `tx_${uidSuffix()}`;
  const now = nowIso();
  let sellerUidToNotify = '';

  try {
    await runTransaction(db, async (tx) => {
      const orderRef = doc(db, 'orders', orderId);
      const walletRef = doc(db, 'wallets', buyerUid);
      const monRef = doc(db, 'platformMonetaryState', 'global');
      const [oSnap, wSnap, mSnap] = await Promise.all([tx.get(orderRef), tx.get(walletRef), tx.get(monRef)]);
      if (!oSnap.exists() || !wSnap.exists()) throw new Error('Order or wallet not found.');

      const order = oSnap.data() as Order;
      const wallet = wSnap.data() as Wallet;
      sellerUidToNotify = order.sellerUid;

      if (order.buyerUid !== buyerUid) throw new Error('Only the buyer can pay installments.');
      if (!['CREATED', 'ACTIVE', 'INSTALLMENT_PAYMENT'].includes(order.status)) {
        throw new Error('Confirm trade with Shop Owner first before paying installments.');
      }

      const amt = Decimal.min(toDecimal(payAmountKsh), toDecimal(order.remainingKsh));
      if (amt.lte(0)) throw new Error('Order is already fully paid.');
      if (toDecimal(wallet.availableKsh).lt(amt)) {
        throw new Error('Insufficient KSH wallet balance for this installment.');
      }

      const nextPaid = toDecimal(order.paidKsh).plus(amt);
      const nextRemaining = toDecimal(order.totalPriceKsh).minus(nextPaid);
      const nextEscrow = toDecimal(order.escrowBalanceKsh).plus(amt);
      const nextStatus: OrderStatus = nextRemaining.eq(0) ? 'FULLY_PAID' : 'INSTALLMENT_PAYMENT';

      const nextPayments: PaymentHistoryEntry[] = [
        ...(order.paymentHistory || []),
        {
          id: txId,
          amountKsh: toNumber(amt),
          txCode,
          timestamp: now,
          note: `Installment #${(order.installmentCount || 1) + 1}`,
        },
      ];

      tx.update(walletRef, {
        availableKsh: toNumber(toDecimal(wallet.availableKsh).minus(amt)),
        escrowKsh: toNumber(toDecimal(wallet.escrowKsh).plus(amt)),
        updatedAt: now,
      });

      tx.update(orderRef, {
        paidKsh: toNumber(nextPaid),
        remainingKsh: toNumber(nextRemaining),
        escrowBalanceKsh: toNumber(nextEscrow),
        installmentCount: (order.installmentCount || 1) + 1,
        paymentHistory: nextPayments,
        status: nextStatus,
        nextPaymentDate: nextRemaining.eq(0) ? 'Completed' : order.nextPaymentDate,
        updatedAt: now,
      });

      if (mSnap.exists()) {
        const mon = mSnap.data() as PlatformMonetaryState;
        tx.update(monRef, {
          totalInWalletsKsh: toNumber(Decimal.max(0, toDecimal(mon.totalInWalletsKsh).minus(amt))),
          totalMarketplaceEscrowKsh: toNumber(toDecimal(mon.totalMarketplaceEscrowKsh).plus(amt)),
          updatedAt: now,
        });
      }

      tx.set(doc(db, 'ledgerTransactions', txId), {
        id: txId,
        txCode,
        type: 'INSTALLMENT_PAYMENT' as LedgerTxType,
        senderUid: buyerUid,
        senderLabel: buyerName,
        receiverUid: order.sellerUid,
        receiverLabel: `Escrow (${order.orderCode})`,
        amountKsh: toNumber(amt),
        feeKsh: 0,
        currency: 'KSH',
        status: 'COMPLETED',
        reference: `Installment #${(order.installmentCount || 1) + 1} for ${order.productSnapshot?.productName || order.productName}`,
        orderId: order.orderCode,
        escrowId: order.escrowCode,
        createdAt: now,
      });

      const nBuyer = `ntf_${uidSuffix()}_ib`;
      tx.set(doc(db, 'notifications', nBuyer), {
        id: nBuyer,
        recipientUid: buyerUid,
        title: nextRemaining.eq(0) ? 'Lipa Pole Pole 100% Paid' : 'Installment Recorded',
        body: `${order.orderCode}: Paid KSH ${toNumber(amt).toLocaleString()}. Remaining: KSH ${toNumber(nextRemaining).toLocaleString()}.`,
        category: 'INSTALLMENT',
        read: false,
        createdAt: now,
      });

      if (nextRemaining.eq(0)) {
        const nSeller = `ntf_${uidSuffix()}_is`;
        tx.set(doc(db, 'notifications', nSeller), {
          id: nSeller,
          recipientUid: order.sellerUid,
          title: 'Order 100% Paid — Validate Stock',
          body: `${order.orderCode} reached 100% payment. Confirm product availability in Orders.`,
          category: 'ORDER',
          read: false,
          createdAt: now,
        });
      }

      const logId = `log_${uidSuffix()}`;
      tx.set(doc(db, 'auditLogs', logId), {
        id: logId,
        actorUid: buyerUid,
        actorLabel: buyerName,
        action: 'INSTALLMENT_PAID',
        targetType: 'ORDER',
        targetId: order.orderCode,
        summary: `Installment payment KSH ${toNumber(amt)} locked into escrow.`,
        previousStatus: order.status,
        newStatus: nextStatus,
        device: meta.device,
        ip: meta.ip,
        orderId: order.orderCode,
        escrowId: order.escrowCode,
        txCode,
        createdAt: now,
      });
    });

    void emitRealtimeEvent({
      topic: 'trade',
      event: 'trade:updated',
      actorUid: buyerUid,
      targetUids: [buyerUid, sellerUidToNotify],
      payload: { orderId, txCode },
    });

    return txCode;
  } catch (error) {
    if (error instanceof Error && !error.message.includes('permission')) throw error;
    handleFirestoreError(error, OperationType.UPDATE, `orders/${orderId}`);
  }
}

export async function advanceOrderEscrowState(params: {
  actorUid: string;
  actorLabel: string;
  orderId: string;
  action:
    | 'PAYMENT_COMPLETED'
    | 'SELLER_APPROVED'
    | 'GOODS_DELIVERED'
    | 'GOODS_RECEIVED'
    | 'OPEN_DISPUTE';
  note?: string;
}): Promise<string> {
  const { actorUid, actorLabel, orderId, action, note } = params;
  const meta = await fetchClientMeta();
  const txCode = generateMalipoCode('TX-MALIPO');
  const now = nowIso();
  let buyerUidOut = '';
  let sellerUidOut = '';

  try {
    await runTransaction(db, async (tx) => {
      const orderRef = doc(db, 'orders', orderId);
      const oSnap = await tx.get(orderRef);
      if (!oSnap.exists()) throw new Error('Order not found.');
      const order = oSnap.data() as Order;
      buyerUidOut = order.buyerUid;
      sellerUidOut = order.sellerUid;
      const prevStatus = order.status;
      let nextStatus: OrderStatus = order.status;
      const history = [...(order.approvalHistory || [])];

      if (action === 'PAYMENT_COMPLETED') {
        if (order.buyerUid !== actorUid) throw new Error('Only buyer can mark payment completed.');
        if (order.remainingKsh > 0) throw new Error('Order still has remaining balance.');
        nextStatus = 'PAYMENT_COMPLETED';
        history.push({
          actor: actorLabel,
          role: 'Customer',
          action,
          status: nextStatus,
          note: '100% paid; awaiting Shop Owner availability validation.',
          timestamp: now,
        });
        tx.update(orderRef, { status: nextStatus, approvalHistory: history, updatedAt: now });
        const nId = `ntf_${uidSuffix()}_pc`;
        tx.set(doc(db, 'notifications', nId), {
          id: nId,
          recipientUid: order.sellerUid,
          title: 'Payment Completed — Validate Availability',
          body: `Buyer marked ${order.orderCode} 100% paid. Confirm product is available or report unavailable.`,
          category: 'ORDER',
          read: false,
          createdAt: now,
        });
      } else if (action === 'SELLER_APPROVED') {
        if (order.sellerUid !== actorUid) throw new Error('Only seller can approve payment.');
        if (!['PAYMENT_COMPLETED', 'FULLY_PAID'].includes(order.status)) {
          throw new Error('Buyer must complete 100% payment first.');
        }
        nextStatus = 'SELLER_APPROVED';
        history.push({
          actor: actorLabel,
          role: 'Shop Owner',
          action,
          status: nextStatus,
          note: 'Payment approved and product confirmed available.',
          timestamp: now,
        });
        tx.update(orderRef, {
          status: nextStatus,
          shopValidatedAvailable: true,
          approvalHistory: history,
          updatedAt: now,
        });
        const nId = `ntf_${uidSuffix()}_sa`;
        tx.set(doc(db, 'notifications', nId), {
          id: nId,
          recipientUid: order.buyerUid,
          title: 'Shop Approved Payment & Availability',
          body: `${order.shopName} approved ${order.orderCode}. Preparing delivery.`,
          category: 'DELIVERY',
          read: false,
          createdAt: now,
        });
      } else if (action === 'GOODS_DELIVERED') {
        if (order.sellerUid !== actorUid) throw new Error('Only seller can confirm delivery.');
        if (!['SELLER_APPROVED', 'DELIVERY_PENDING'].includes(order.status)) {
          throw new Error('Order must be availability-approved before confirming delivery.');
        }
        nextStatus = 'GOODS_DELIVERED';
        history.push({
          actor: actorLabel,
          role: 'Shop Owner',
          action,
          status: nextStatus,
          note: note || 'Goods dispatched / delivered to customer.',
          timestamp: now,
        });
        tx.update(orderRef, {
          status: nextStatus,
          deliveryNote: note || 'Delivered to buyer',
          approvalHistory: history,
          updatedAt: now,
        });
        const nId = `ntf_${uidSuffix()}_gd`;
        tx.set(doc(db, 'notifications', nId), {
          id: nId,
          recipientUid: order.buyerUid,
          title: 'Goods Delivered — Inspect & Confirm',
          body: `${order.shopName} marked ${order.orderCode} delivered. Inspect and click Goods Received to release escrow.`,
          category: 'DELIVERY',
          read: false,
          createdAt: now,
        });
      } else if (action === 'GOODS_RECEIVED') {
        if (order.buyerUid !== actorUid) throw new Error('Only buyer can confirm goods received.');
        if (order.status !== 'GOODS_DELIVERED') {
          throw new Error('Seller must confirm delivery first.');
        }

        const buyerWalletRef = doc(db, 'wallets', order.buyerUid);
        const sellerWalletRef = doc(db, 'wallets', order.sellerUid);
        const monRef = doc(db, 'platformMonetaryState', 'global');
        const [bwSnap, swSnap, mSnap] = await Promise.all([
          tx.get(buyerWalletRef),
          tx.get(sellerWalletRef),
          tx.get(monRef),
        ]);
        if (!bwSnap.exists() || !swSnap.exists()) throw new Error('Participant wallet missing.');

        const buyerWallet = bwSnap.data() as Wallet;
        const sellerWallet = swSnap.data() as Wallet;
        const { grossKsh, feeKsh, sellerNetKsh } = computeMarketplaceSettlement(order.escrowBalanceKsh);

        tx.update(buyerWalletRef, {
          escrowKsh: toNumber(Decimal.max(0, toDecimal(buyerWallet.escrowKsh).minus(grossKsh))),
          updatedAt: now,
        });

        tx.update(sellerWalletRef, {
          availableKsh: toNumber(toDecimal(sellerWallet.availableKsh).plus(sellerNetKsh)),
          updatedAt: now,
        });

        if (mSnap.exists()) {
          const mon = mSnap.data() as PlatformMonetaryState;
          tx.update(monRef, {
            totalMarketplaceEscrowKsh: toNumber(
              Decimal.max(0, toDecimal(mon.totalMarketplaceEscrowKsh).minus(grossKsh))
            ),
            totalInWalletsKsh: toNumber(toDecimal(mon.totalInWalletsKsh).plus(sellerNetKsh)),
            totalTreasuryKsh: toNumber(toDecimal(mon.totalTreasuryKsh).plus(feeKsh)),
            marketplaceFeeRevenueKsh: toNumber(
              toDecimal(mon.marketplaceFeeRevenueKsh || 0).plus(feeKsh)
            ),
            updatedAt: now,
          });
        }

        nextStatus = 'RELEASED';
        history.push({
          actor: actorLabel,
          role: 'Customer',
          action,
          status: nextStatus,
          note: `Customer confirmed receipt; released KSH ${sellerNetKsh.toLocaleString()} net to shop.`,
          timestamp: now,
        });
        tx.update(orderRef, {
          status: nextStatus,
          escrowBalanceKsh: 0,
          approvalHistory: history,
          updatedAt: now,
        });

        const txRelId = `tx_${uidSuffix()}_rel`;
        const txFeeId = `tx_${uidSuffix()}_fee`;
        tx.set(doc(db, 'ledgerTransactions', txRelId), {
          id: txRelId,
          txCode,
          type: 'ESCROW_RELEASE' as LedgerTxType,
          senderUid: order.buyerUid,
          senderLabel: `Escrow (${order.orderCode})`,
          receiverUid: order.sellerUid,
          receiverLabel: order.shopName || 'Seller',
          amountKsh: sellerNetKsh,
          feeKsh,
          currency: 'KSH',
          status: 'COMPLETED',
          reference: `99% Net Settlement after 1% Marketplace Fee (${order.productSnapshot?.productName || order.productName})`,
          orderId: order.orderCode,
          escrowId: order.escrowCode,
          createdAt: now,
        });
        tx.set(doc(db, 'ledgerTransactions', txFeeId), {
          id: txFeeId,
          txCode: `${txCode}-FEE`,
          type: 'TREASURY_REVENUE' as LedgerTxType,
          senderUid: order.buyerUid,
          senderLabel: order.orderCode,
          receiverUid: 'TREASURY',
          receiverLabel: 'Malipo Treasury (1% Fee)',
          amountKsh: feeKsh,
          feeKsh: 0,
          currency: 'KSH',
          status: 'COMPLETED',
          reference: '1% Marketplace Settlement Fee',
          orderId: order.orderCode,
          escrowId: order.escrowCode,
          createdAt: now,
        });

        const nSeller = `ntf_${uidSuffix()}_sr`;
        tx.set(doc(db, 'notifications', nSeller), {
          id: nSeller,
          recipientUid: order.sellerUid,
          title: 'Escrow Released to Wallet',
          body: `${order.orderCode} settled: KSH ${sellerNetKsh.toLocaleString()} credited (KSH ${feeKsh.toLocaleString()} 1% fee to Treasury).`,
          category: 'ESCROW',
          read: false,
          createdAt: now,
        });
      } else if (action === 'OPEN_DISPUTE') {
        if (order.buyerUid !== actorUid && order.sellerUid !== actorUid) {
          throw new Error('Unauthorized to dispute this order.');
        }
        nextStatus = 'DISPUTED';
        history.push({
          actor: actorLabel,
          role: actorUid === order.buyerUid ? 'Customer' : 'Shop Owner',
          action,
          status: nextStatus,
          note: note || 'Dispute opened; escrow frozen.',
          timestamp: now,
        });
        tx.update(orderRef, {
          status: nextStatus,
          disputeReason: note || 'Dispute opened by participant; escrow frozen for Admin review.',
          approvalHistory: history,
          updatedAt: now,
        });
      }

      const logId = `log_${uidSuffix()}`;
      tx.set(doc(db, 'auditLogs', logId), {
        id: logId,
        actorUid,
        actorLabel,
        action: `ORDER_${action}`,
        targetType: 'ORDER',
        targetId: order.orderCode,
        summary: `Transitioned order ${order.orderCode} via ${action}${note ? ` (${note})` : ''}.`,
        previousStatus: prevStatus,
        newStatus: nextStatus,
        device: meta.device,
        ip: meta.ip,
        orderId: order.orderCode,
        escrowId: order.escrowCode,
        txCode,
        createdAt: now,
      });
    });

    void emitRealtimeEvent({
      topic: 'trade',
      event: 'trade:updated',
      actorUid,
      targetUids: [buyerUidOut, sellerUidOut],
      payload: { orderId, action, txCode },
    });

    return txCode;
  } catch (error) {
    if (error instanceof Error && !error.message.includes('permission')) throw error;
    handleFirestoreError(error, OperationType.UPDATE, `orders/${orderId}`);
  }
}

// --- STRUCTURED DISPUTE SYSTEM & 100% ESCROW REFUND LOGIC ---

export async function openOrderDisputeCase(params: {
  actorUid: string;
  actorLabel: string;
  order: Order;
  reason: string;
  evidenceUrls: string[];
}): Promise<{ disputeId: string; disputeCode: string }> {
  const { actorUid, actorLabel, order, reason, evidenceUrls } = params;
  if (!reason.trim()) throw new Error('Provide a clear reason for opening this dispute.');
  if (order.buyerUid !== actorUid && order.sellerUid !== actorUid) {
    throw new Error('Unauthorized to open a dispute on this order.');
  }

  const meta = await fetchClientMeta();
  const disputeId = `dsp_${uidSuffix()}`;
  const disputeCode = generateMalipoCode('DSP-ML');
  const now = nowIso();
  const roleLabel = actorUid === order.buyerUid ? 'Customer' : 'Shop Owner';
  const initialStatus: DisputeStatus = 'Open';

  const initialMsg: DisputeMessage = {
    id: `msg_${uidSuffix()}`,
    senderUid: actorUid,
    senderName: actorLabel,
    role: roleLabel,
    text: reason.trim(),
    timestamp: now,
  };

  try {
    await runTransaction(db, async (tx) => {
      const orderRef = doc(db, 'orders', order.id);
      const oSnap = await tx.get(orderRef);
      if (!oSnap.exists()) throw new Error('Order not found.');
      const liveOrder = oSnap.data() as Order;
      if (['RELEASED', 'REFUNDED', 'RESOLVED', 'TRADE_REJECTED'].includes(liveOrder.status)) {
        throw new Error('Cannot open a dispute on a settled or refunded order.');
      }

      const disputeDoc: DisputeCase = {
        id: disputeId,
        disputeCode,
        orderId: liveOrder.id,
        orderCode: liveOrder.orderCode,
        escrowCode: liveOrder.escrowCode,
        buyerUid: liveOrder.buyerUid,
        buyerName: liveOrder.buyerName || 'Customer',
        sellerUid: liveOrder.sellerUid,
        shopName: liveOrder.shopName || 'Shop Owner',
        productSnapshot: liveOrder.productSnapshot,
        paymentHistory: liveOrder.paymentHistory || [],
        escrowAmountKsh: liveOrder.escrowBalanceKsh,
        reason: reason.trim(),
        status: initialStatus,
        messages: [initialMsg],
        evidenceUrls: evidenceUrls.slice(0, 10),
        createdAt: now,
        updatedAt: now,
      };

      tx.set(doc(db, 'disputes', disputeId), disputeDoc);

      const history = [
        ...(liveOrder.approvalHistory || []),
        {
          actor: actorLabel,
          role: roleLabel,
          action: 'RAISE_DISPUTE',
          status: 'DISPUTED',
          note: `${disputeCode}: ${reason.trim()}`,
          timestamp: now,
        },
      ];

      tx.update(orderRef, {
        status: 'DISPUTED',
        disputeId,
        disputeReason: reason.trim(),
        approvalHistory: history,
        updatedAt: now,
      });

      const recipientUid = actorUid === liveOrder.buyerUid ? liveOrder.sellerUid : liveOrder.buyerUid;
      const nId = `ntf_${uidSuffix()}_dp`;
      tx.set(doc(db, 'notifications', nId), {
        id: nId,
        recipientUid,
        title: `Dispute Opened (${disputeCode})`,
        body: `${liveOrder.orderCode} escrow (KSH ${liveOrder.escrowBalanceKsh.toLocaleString()}) is frozen pending dispute review.`,
        category: 'DISPUTE',
        read: false,
        createdAt: now,
      });

      const logId = `log_${uidSuffix()}`;
      tx.set(doc(db, 'auditLogs', logId), {
        id: logId,
        actorUid,
        actorLabel,
        action: 'DISPUTE_OPENED',
        targetType: 'DISPUTE',
        targetId: disputeCode,
        summary: `Opened dispute ${disputeCode} on ${liveOrder.orderCode}: ${reason.trim()}`,
        previousStatus: liveOrder.status,
        newStatus: 'DISPUTED',
        device: meta.device,
        ip: meta.ip,
        orderId: liveOrder.orderCode,
        escrowId: liveOrder.escrowCode,
        createdAt: now,
      });
    });

    void emitRealtimeEvent({
      topic: 'dispute',
      event: 'dispute:updated',
      actorUid,
      targetUids: [order.buyerUid, order.sellerUid],
      payload: { disputeId, disputeCode, orderId: order.id },
    });

    return { disputeId, disputeCode };
  } catch (error) {
    if (error instanceof Error && !error.message.includes('permission')) throw error;
    handleFirestoreError(error, OperationType.CREATE, `disputes/${disputeId}`);
  }
}

export async function postDisputeMessageOrEvidence(params: {
  disputeId: string;
  senderUid: string;
  senderName: string;
  role: 'Customer' | 'Shop Owner' | 'Administrator';
  text?: string;
  newEvidenceUrls?: string[];
  nextStatus?: DisputeStatus;
}): Promise<void> {
  const { disputeId, senderUid, senderName, role, text, newEvidenceUrls = [], nextStatus } = params;
  const meta = await fetchClientMeta();
  const now = nowIso();
  let buyerUid = '';
  let sellerUid = '';

  try {
    await runTransaction(db, async (tx) => {
      const ref = doc(db, 'disputes', disputeId);
      const snap = await tx.get(ref);
      if (!snap.exists()) throw new Error('Dispute case not found.');
      const d = snap.data() as DisputeCase;
      buyerUid = d.buyerUid;
      sellerUid = d.sellerUid;

      if (['Resolved', 'Refunded', 'Closed'].includes(d.status)) {
        throw new Error('Dispute case is already closed.');
      }

      const nextMessages = [...(d.messages || [])];
      if (text && text.trim()) {
        nextMessages.push({
          id: `msg_${uidSuffix()}`,
          senderUid,
          senderName,
          role,
          text: text.trim(),
          timestamp: now,
        });
      }

      const mergedEvidence = Array.from(new Set([...(d.evidenceUrls || []), ...newEvidenceUrls])).slice(0, 20);
      const resolvedNextStatus: DisputeStatus =
        nextStatus ||
        (role === 'Customer'
          ? 'Waiting for Shop Owner'
          : role === 'Shop Owner'
            ? 'Waiting for Customer'
            : 'Under Review');

      tx.update(ref, {
        messages: nextMessages,
        evidenceUrls: mergedEvidence,
        status: resolvedNextStatus,
        updatedAt: now,
      });

      const logId = `log_${uidSuffix()}`;
      tx.set(doc(db, 'auditLogs', logId), {
        id: logId,
        actorUid: senderUid,
        actorLabel: senderName,
        action: 'DISPUTE_UPDATED',
        targetType: 'DISPUTE',
        targetId: d.disputeCode,
        summary: `${role} added update/evidence to ${d.disputeCode}.`,
        previousStatus: d.status,
        newStatus: resolvedNextStatus,
        device: meta.device,
        ip: meta.ip,
        orderId: d.orderCode,
        escrowId: d.escrowCode,
        createdAt: now,
      });
    });

    void emitRealtimeEvent({
      topic: 'dispute',
      event: 'dispute:updated',
      actorUid: senderUid,
      targetUids: [buyerUid, sellerUid],
      payload: { disputeId },
    });
  } catch (error) {
    if (error instanceof Error && !error.message.includes('permission')) throw error;
    handleFirestoreError(error, OperationType.UPDATE, `disputes/${disputeId}`);
  }
}

export async function adminResolveOrderDispute(params: {
  adminUid: string;
  adminLabel: string;
  orderId: string;
  outcome: 'BUYER_WINS' | 'SELLER_WINS' | 'SPLIT';
  buyerSplitPercent?: number;
  note: string;
  disputeId?: string;
}): Promise<string> {
  const { adminUid, adminLabel, orderId, outcome, buyerSplitPercent = 50, note, disputeId } = params;
  const meta = await fetchClientMeta();
  const txCode = generateMalipoCode('TX-MALIPO');
  const now = nowIso();
  let buyerUidOut = '';
  let sellerUidOut = '';

  try {
    await runTransaction(db, async (tx) => {
      const orderRef = doc(db, 'orders', orderId);
      const oSnap = await tx.get(orderRef);
      if (!oSnap.exists()) throw new Error('Order not found.');
      const order = oSnap.data() as Order;
      buyerUidOut = order.buyerUid;
      sellerUidOut = order.sellerUid;
      const targetDisputeId = disputeId || order.disputeId;

      const buyerWalletRef = doc(db, 'wallets', order.buyerUid);
      const sellerWalletRef = doc(db, 'wallets', order.sellerUid);
      const monRef = doc(db, 'platformMonetaryState', 'global');
      const [bwSnap, swSnap, mSnap] = await Promise.all([
        tx.get(buyerWalletRef),
        tx.get(sellerWalletRef),
        tx.get(monRef),
      ]);
      if (!bwSnap.exists() || !swSnap.exists()) throw new Error('Wallets missing.');

      const bw = bwSnap.data() as Wallet;
      const sw = swSnap.data() as Wallet;
      const esc = toDecimal(order.escrowBalanceKsh);

      let buyerRefund = toDecimal(0);
      let sellerCredit = toDecimal(0);
      let treasuryFee = toDecimal(0);

      if (outcome === 'BUYER_WINS') {
        // 100% escrowed funds returned to customer's wallet; shop owner receives KSH 0
        buyerRefund = esc;
      } else if (outcome === 'SELLER_WINS') {
        const s = computeMarketplaceSettlement(toNumber(esc));
        sellerCredit = toDecimal(s.sellerNetKsh);
        treasuryFee = toDecimal(s.feeKsh);
      } else {
        const pct = Math.max(0, Math.min(100, buyerSplitPercent));
        buyerRefund = esc.times(pct).div(100).toDecimalPlaces(2);
        const sellerGross = esc.minus(buyerRefund);
        const s = computeMarketplaceSettlement(toNumber(sellerGross));
        sellerCredit = toDecimal(s.sellerNetKsh);
        treasuryFee = toDecimal(s.feeKsh);
      }

      tx.update(buyerWalletRef, {
        escrowKsh: toNumber(Decimal.max(0, toDecimal(bw.escrowKsh).minus(esc))),
        availableKsh: toNumber(toDecimal(bw.availableKsh).plus(buyerRefund)),
        updatedAt: now,
      });

      if (sellerCredit.gt(0)) {
        tx.update(sellerWalletRef, {
          availableKsh: toNumber(toDecimal(sw.availableKsh).plus(sellerCredit)),
          updatedAt: now,
        });
      }

      if (mSnap.exists()) {
        const mon = mSnap.data() as PlatformMonetaryState;
        tx.update(monRef, {
          totalMarketplaceEscrowKsh: toNumber(
            Decimal.max(0, toDecimal(mon.totalMarketplaceEscrowKsh).minus(esc))
          ),
          totalInWalletsKsh: toNumber(
            toDecimal(mon.totalInWalletsKsh).plus(buyerRefund).plus(sellerCredit)
          ),
          totalTreasuryKsh: toNumber(toDecimal(mon.totalTreasuryKsh).plus(treasuryFee)),
          marketplaceFeeRevenueKsh: toNumber(
            toDecimal(mon.marketplaceFeeRevenueKsh || 0).plus(treasuryFee)
          ),
          updatedAt: now,
        });
      }

      const nextOrderStatus: OrderStatus = outcome === 'BUYER_WINS' ? 'REFUNDED' : 'RESOLVED';
      const nextDisputeStatus: DisputeStatus = outcome === 'BUYER_WINS' ? 'Refunded' : 'Resolved';

      tx.update(orderRef, {
        status: nextOrderStatus,
        escrowBalanceKsh: 0,
        disputeResolution: `${outcome}: ${note}`,
        updatedAt: now,
      });

      if (targetDisputeId) {
        const dspRef = doc(db, 'disputes', targetDisputeId);
        const dSnap = await tx.get(dspRef);
        if (dSnap.exists()) {
          const d = dSnap.data() as DisputeCase;
          tx.update(dspRef, {
            status: nextDisputeStatus,
            resolutionNote: `${outcome}: ${note}`,
            messages: [
              ...(d.messages || []),
              {
                id: `msg_${uidSuffix()}`,
                senderUid: adminUid,
                senderName: adminLabel,
                role: 'Administrator',
                text: `Final Ruling (${nextDisputeStatus}): ${note}`,
                timestamp: now,
              },
            ],
            updatedAt: now,
          });
        }
      }

      const txId = `tx_${uidSuffix()}_ds`;
      tx.set(doc(db, 'ledgerTransactions', txId), {
        id: txId,
        txCode,
        type: (outcome === 'BUYER_WINS' ? 'REFUND' : 'DISPUTE_SETTLEMENT') as LedgerTxType,
        senderUid: order.escrowCode,
        senderLabel: `Disputed Escrow (${order.orderCode})`,
        receiverUid: outcome === 'BUYER_WINS' ? order.buyerUid : order.sellerUid,
        receiverLabel:
          outcome === 'BUYER_WINS'
            ? `100% Customer Refund (${order.buyerName})`
            : outcome === 'SELLER_WINS'
              ? `Seller Settlement (${order.shopName})`
              : `Split Resolution (${buyerSplitPercent}% Buyer)`,
        amountKsh: toNumber(esc),
        feeKsh: toNumber(treasuryFee),
        currency: 'KSH',
        status: outcome === 'BUYER_WINS' ? 'REFUNDED' : 'COMPLETED',
        reference: note,
        orderId: order.orderCode,
        escrowId: order.escrowCode,
        createdAt: now,
      });

      const nBuyer = `ntf_${uidSuffix()}_db`;
      tx.set(doc(db, 'notifications', nBuyer), {
        id: nBuyer,
        recipientUid: order.buyerUid,
        title: outcome === 'BUYER_WINS' ? '100% Escrow Refunded' : 'Dispute Resolved',
        body:
          outcome === 'BUYER_WINS'
            ? `${order.orderCode} refunded KSH ${toNumber(buyerRefund).toLocaleString()} to your wallet.`
            : `${order.orderCode} dispute resolved (${outcome}): ${note}`,
        category: 'DISPUTE',
        read: false,
        createdAt: now,
      });

      const logId = `log_${uidSuffix()}`;
      tx.set(doc(db, 'auditLogs', logId), {
        id: logId,
        actorUid: adminUid,
        actorLabel: adminLabel,
        action: `ADMIN_DISPUTE_${outcome}`,
        targetType: 'ORDER',
        targetId: order.orderCode,
        summary: `Resolved dispute on ${order.orderCode} (${outcome}): ${note}`,
        previousStatus: order.status,
        newStatus: nextOrderStatus,
        device: meta.device,
        ip: meta.ip,
        orderId: order.orderCode,
        escrowId: order.escrowCode,
        txCode,
        createdAt: now,
      });
    });

    void emitRealtimeEvent({
      topic: 'dispute',
      event: 'dispute:updated',
      actorUid: adminUid,
      targetUids: [buyerUidOut, sellerUidOut],
      payload: { orderId, outcome, txCode },
    });

    return txCode;
  } catch (error) {
    if (error instanceof Error && !error.message.includes('permission')) throw error;
    handleFirestoreError(error, OperationType.UPDATE, `orders/${orderId}`);
  }
}

// --- ESCROW PROVIDER & FLOATLINK WORKFLOWS ---

export async function registerAsEscrowProvider(
  uid: string,
  userId: string,
  userLabel: string,
  businessName: string
): Promise<string> {
  const meta = await fetchClientMeta();
  const txCode = generateMalipoCode('TX-MALIPO');
  const now = nowIso();

  try {
    await runTransaction(db, async (tx) => {
      const walletRef = doc(db, 'wallets', uid);
      const provRef = doc(db, 'escrowProviders', uid);
      const monRef = doc(db, 'platformMonetaryState', 'global');
      const [wSnap, pSnap, mSnap] = await Promise.all([
        tx.get(walletRef),
        tx.get(provRef),
        tx.get(monRef),
      ]);

      if (!wSnap.exists()) throw new Error('Wallet not found.');
      if (pSnap.exists() && (pSnap.data() as EscrowProvider).status !== 'REJECTED') {
        throw new Error('Provider application already exists for this account.');
      }

      const wallet = wSnap.data() as Wallet;
      if (toDecimal(wallet.availableKsh).lt(PROVIDER_TOTAL_ENTRY_KSH)) {
        throw new Error('Insufficient KSH balance. Registration requires KSH 10,000 (KSH 5,000 fee + KSH 5,000 initial collateral).');
      }

      tx.update(walletRef, {
        availableKsh: toNumber(toDecimal(wallet.availableKsh).minus(PROVIDER_TOTAL_ENTRY_KSH)),
        updatedAt: now,
      });

      const providerDoc: EscrowProvider = {
        uid,
        userId,
        businessName: businessName.trim(),
        status: 'PENDING_APPROVAL',
        registrationFeeKsh: toNumber(PROVIDER_REG_FEE_KSH),
        totalCollateralKsh: toNumber(PROVIDER_INIT_COLLATERAL_KSH),
        availableCollateralKsh: toNumber(PROVIDER_INIT_COLLATERAL_KSH),
        lockedCollateralKsh: 0,
        platformContributedKsh: 0,
        discountedPurchasedKsh: 0,
        totalVolumeKsh: 0,
        rating: 5.0,
        registeredAt: now,
        updatedAt: now,
      };
      tx.set(provRef, providerDoc);

      if (mSnap.exists()) {
        const mon = mSnap.data() as PlatformMonetaryState;
        tx.update(monRef, {
          totalInWalletsKsh: toNumber(
            Decimal.max(0, toDecimal(mon.totalInWalletsKsh).minus(PROVIDER_TOTAL_ENTRY_KSH))
          ),
          totalProviderCollateralKsh: toNumber(
            toDecimal(mon.totalProviderCollateralKsh).plus(PROVIDER_INIT_COLLATERAL_KSH)
          ),
          totalTreasuryKsh: toNumber(toDecimal(mon.totalTreasuryKsh).plus(PROVIDER_REG_FEE_KSH)),
          providerRegRevenueKsh: toNumber(
            toDecimal(mon.providerRegRevenueKsh || 0).plus(PROVIDER_REG_FEE_KSH)
          ),
          updatedAt: now,
        });
      }

      const colId = `col_${uidSuffix()}`;
      tx.set(doc(db, 'collateralHistory', colId), {
        id: colId,
        providerUid: uid,
        kind: 'INITIAL_COLLATERAL',
        totalCollateralDeltaKsh: 5000,
        providerPaidKsh: 5000,
        platformContributionKsh: 0,
        txCode,
        createdAt: now,
      });

      const txId = `tx_${uidSuffix()}_pr`;
      tx.set(doc(db, 'ledgerTransactions', txId), {
        id: txId,
        txCode,
        type: 'PROVIDER_REGISTRATION' as LedgerTxType,
        senderUid: uid,
        senderLabel: userLabel,
        receiverUid: 'TREASURY_AND_COLLATERAL',
        receiverLabel: 'Treasury (KSH 5,000) & Provider Collateral (KSH 5,000)',
        amountKsh: 10000,
        feeKsh: 5000,
        currency: 'KSH',
        status: 'COMPLETED',
        reference: `Provider application: ${businessName}`,
        createdAt: now,
      });

      const logId = `log_${uidSuffix()}_pr`;
      tx.set(doc(db, 'auditLogs', logId), {
        id: logId,
        actorUid: uid,
        actorLabel: userLabel,
        action: 'PROVIDER_APPLIED',
        targetType: 'PROVIDER',
        targetId: uid,
        summary: `Applied as Escrow Provider (${businessName}): KSH 5,000 fee + KSH 5,000 collateral deducted atomically.`,
        previousStatus: 'NONE',
        newStatus: 'PENDING_APPROVAL',
        device: meta.device,
        ip: meta.ip,
        txCode,
        createdAt: now,
      });
    });

    void emitRealtimeEvent({
      topic: 'provider',
      event: 'escrow:updated',
      actorUid: uid,
      targetUids: [uid],
      payload: { providerUid: uid },
    });

    return txCode;
  } catch (error) {
    if (error instanceof Error && !error.message.includes('permission')) throw error;
    handleFirestoreError(error, OperationType.WRITE, `escrowProviders/${uid}`);
  }
}

export async function adminReviewProvider(
  adminUid: string,
  adminLabel: string,
  providerUid: string,
  approve: boolean
): Promise<string> {
  const meta = await fetchClientMeta();
  const txCode = generateMalipoCode('TX-MALIPO');
  const now = nowIso();

  try {
    await runTransaction(db, async (tx) => {
      const provRef = doc(db, 'escrowProviders', providerUid);
      const userRef = doc(db, 'users', providerUid);
      const walletRef = doc(db, 'wallets', providerUid);
      const monRef = doc(db, 'platformMonetaryState', 'global');
      const [pSnap, wSnap, mSnap] = await Promise.all([
        tx.get(provRef),
        tx.get(walletRef),
        tx.get(monRef),
      ]);
      if (!pSnap.exists() || !wSnap.exists()) throw new Error('Provider or wallet not found.');

      const prov = pSnap.data() as EscrowProvider;
      const wallet = wSnap.data() as Wallet;
      if (prov.status !== 'PENDING_APPROVAL') throw new Error('Provider is not awaiting approval.');

      if (approve) {
        tx.update(provRef, { status: 'ACTIVE', updatedAt: now });
        tx.update(userRef, { isProvider: true, updatedAt: now });
        const nId = `ntf_${uidSuffix()}_pa`;
        tx.set(doc(db, 'notifications', nId), {
          id: nId,
          recipientUid: providerUid,
          title: 'Escrow Provider Approved',
          body: `${prov.businessName} is now ACTIVE. Create funds in Escrow to accept FloatLink transactions.`,
          category: 'PROVIDER',
          read: false,
          createdAt: now,
        });
      } else {
        tx.update(provRef, {
          status: 'REJECTED',
          totalCollateralKsh: 0,
          availableCollateralKsh: 0,
          updatedAt: now,
        });
        tx.update(walletRef, {
          availableKsh: toNumber(toDecimal(wallet.availableKsh).plus(PROVIDER_TOTAL_ENTRY_KSH)),
          updatedAt: now,
        });
        if (mSnap.exists()) {
          const mon = mSnap.data() as PlatformMonetaryState;
          tx.update(monRef, {
            totalInWalletsKsh: toNumber(
              toDecimal(mon.totalInWalletsKsh).plus(PROVIDER_TOTAL_ENTRY_KSH)
            ),
            totalProviderCollateralKsh: toNumber(
              Decimal.max(0, toDecimal(mon.totalProviderCollateralKsh).minus(PROVIDER_INIT_COLLATERAL_KSH))
            ),
            totalTreasuryKsh: toNumber(
              Decimal.max(0, toDecimal(mon.totalTreasuryKsh).minus(PROVIDER_REG_FEE_KSH))
            ),
            providerRegRevenueKsh: toNumber(
              Decimal.max(0, toDecimal(mon.providerRegRevenueKsh || 0).minus(PROVIDER_REG_FEE_KSH))
            ),
            updatedAt: now,
          });
        }
        const txId = `tx_${uidSuffix()}_prf`;
        tx.set(doc(db, 'ledgerTransactions', txId), {
          id: txId,
          txCode,
          type: 'REFUND' as LedgerTxType,
          senderUid: 'TREASURY',
          senderLabel: 'Treasury & Collateral Refund',
          receiverUid: providerUid,
          receiverLabel: prov.businessName,
          amountKsh: 10000,
          feeKsh: 0,
          currency: 'KSH',
          status: 'COMPLETED',
          reference: 'Provider application rejected — KSH 10,000 refunded',
          createdAt: now,
        });
      }

      const logId = `log_${uidSuffix()}_prv`;
      tx.set(doc(db, 'auditLogs', logId), {
        id: logId,
        actorUid: adminUid,
        actorLabel: adminLabel,
        action: approve ? 'PROVIDER_APPROVED' : 'PROVIDER_REJECTED_REFUNDED',
        targetType: 'PROVIDER',
        targetId: providerUid,
        summary: approve
          ? `Approved Escrow Provider ${prov.businessName}.`
          : `Rejected Escrow Provider ${prov.businessName} and refunded KSH 10,000.`,
        previousStatus: 'PENDING_APPROVAL',
        newStatus: approve ? 'ACTIVE' : 'REJECTED',
        device: meta.device,
        ip: meta.ip,
        txCode,
        createdAt: now,
      });
    });

    void emitRealtimeEvent({
      topic: 'provider',
      event: 'escrow:updated',
      actorUid: adminUid,
      targetUids: [providerUid],
      payload: { providerUid, approve },
    });

    return txCode;
  } catch (error) {
    if (error instanceof Error && !error.message.includes('permission')) throw error;
    handleFirestoreError(error, OperationType.UPDATE, `escrowProviders/${providerUid}`);
  }
}

export async function purchaseProviderCollateral(
  providerUid: string,
  providerLabel: string,
  desiredCollateralKsh: number,
  mode: 'STANDARD_90_10' | 'DISCOUNTED'
): Promise<string> {
  if (desiredCollateralKsh <= 0) throw new Error('Collateral amount must exceed KSH 0.');
  const meta = await fetchClientMeta();
  const txCode = generateMalipoCode('TX-MALIPO');
  const now = nowIso();

  const calc =
    mode === 'STANDARD_90_10'
      ? computeStandardTopUp(desiredCollateralKsh)
      : computeDiscountedCollateral(desiredCollateralKsh);

  try {
    await runTransaction(db, async (tx) => {
      const provRef = doc(db, 'escrowProviders', providerUid);
      const walletRef = doc(db, 'wallets', providerUid);
      const monRef = doc(db, 'platformMonetaryState', 'global');
      const [pSnap, wSnap, mSnap] = await Promise.all([
        tx.get(provRef),
        tx.get(walletRef),
        tx.get(monRef),
      ]);
      if (!pSnap.exists() || !wSnap.exists()) throw new Error('Provider or wallet missing.');

      const prov = pSnap.data() as EscrowProvider;
      const wallet = wSnap.data() as Wallet;
      if (prov.status !== 'ACTIVE') throw new Error('Provider account must be ACTIVE.');
      if (toDecimal(wallet.availableKsh).lt(calc.providerPaidKsh)) {
        throw new Error(`Insufficient wallet KSH. Need KSH ${calc.providerPaidKsh.toLocaleString()}.`);
      }

      if (mSnap.exists()) {
        const mon = mSnap.data() as PlatformMonetaryState;
        const nextTotalInPlatform = toDecimal(mon.totalInPlatformKsh).plus(calc.platformContributionKsh);
        if (nextTotalInPlatform.gt(PLATFORM_CAP_KSH)) {
          throw new Error('Platform 10% contribution exceeds KSH 1 Trillion monetary cap.');
        }

        tx.update(monRef, {
          totalInPlatformKsh: toNumber(nextTotalInPlatform),
          totalInWalletsKsh: toNumber(
            Decimal.max(0, toDecimal(mon.totalInWalletsKsh).minus(calc.providerPaidKsh))
          ),
          totalProviderCollateralKsh: toNumber(
            toDecimal(mon.totalProviderCollateralKsh).plus(calc.totalCollateralKsh)
          ),
          platformIncentivesUsedKsh: toNumber(
            toDecimal(mon.platformIncentivesUsedKsh || 0).plus(calc.platformContributionKsh)
          ),
          updatedAt: now,
        });
      }

      tx.update(walletRef, {
        availableKsh: toNumber(toDecimal(wallet.availableKsh).minus(calc.providerPaidKsh)),
        updatedAt: now,
      });

      tx.update(provRef, {
        totalCollateralKsh: toNumber(toDecimal(prov.totalCollateralKsh).plus(calc.totalCollateralKsh)),
        availableCollateralKsh: toNumber(
          toDecimal(prov.availableCollateralKsh).plus(calc.totalCollateralKsh)
        ),
        platformContributedKsh: toNumber(
          toDecimal(prov.platformContributedKsh || 0).plus(calc.platformContributionKsh)
        ),
        discountedPurchasedKsh: toNumber(
          toDecimal(prov.discountedPurchasedKsh || 0).plus(
            mode === 'DISCOUNTED' ? calc.totalCollateralKsh : 0
          )
        ),
        updatedAt: now,
      });

      const colId = `col_${uidSuffix()}`;
      tx.set(doc(db, 'collateralHistory', colId), {
        id: colId,
        providerUid,
        kind: mode === 'STANDARD_90_10' ? 'STANDARD_90_10_TOPUP' : 'DISCOUNTED_PURCHASE',
        totalCollateralDeltaKsh: calc.totalCollateralKsh,
        providerPaidKsh: calc.providerPaidKsh,
        platformContributionKsh: calc.platformContributionKsh,
        txCode,
        createdAt: now,
      });

      const txId = `tx_${uidSuffix()}_col`;
      tx.set(doc(db, 'ledgerTransactions', txId), {
        id: txId,
        txCode,
        type: 'COLLATERAL_PURCHASE' as LedgerTxType,
        senderUid: providerUid,
        senderLabel: providerLabel,
        receiverUid: prov.uid,
        receiverLabel: `${prov.businessName} Collateral Pool`,
        amountKsh: calc.totalCollateralKsh,
        feeKsh: 0,
        currency: 'KSH',
        status: 'COMPLETED',
        reference:
          mode === 'STANDARD_90_10'
            ? `90/10 Collateral Top-Up (Provider KSH ${calc.providerPaidKsh} + Platform KSH ${calc.platformContributionKsh})`
            : `Discounted Collateral Purchase (KSH 90 per KSH 100 · Zero Platform Contribution)`,
        createdAt: now,
      });

      const logId = `log_${uidSuffix()}_col`;
      tx.set(doc(db, 'auditLogs', logId), {
        id: logId,
        actorUid: providerUid,
        actorLabel: providerLabel,
        action: mode === 'STANDARD_90_10' ? 'COLLATERAL_90_10_TOPUP' : 'COLLATERAL_DISCOUNTED',
        targetType: 'PROVIDER',
        targetId: providerUid,
        summary: `Added KSH ${calc.totalCollateralKsh} collateral (${mode}).`,
        previousStatus: 'ACTIVE',
        newStatus: 'ACTIVE',
        device: meta.device,
        ip: meta.ip,
        txCode,
        createdAt: now,
      });
    });

    void emitRealtimeEvent({
      topic: 'provider',
      event: 'escrow:updated',
      actorUid: providerUid,
      targetUids: [providerUid],
      payload: { providerUid, desiredCollateralKsh },
    });

    return txCode;
  } catch (error) {
    if (error instanceof Error && !error.message.includes('permission')) throw error;
    handleFirestoreError(error, OperationType.UPDATE, `escrowProviders/${providerUid}`);
  }
}

export async function reduceProviderCollateral(
  providerUid: string,
  providerLabel: string,
  reduceAmountKsh: number
): Promise<string> {
  if (reduceAmountKsh <= 0) throw new Error('Reduction amount must exceed KSH 0.');
  const meta = await fetchClientMeta();
  const txCode = generateMalipoCode('TX-MALIPO');
  const now = nowIso();

  try {
    await runTransaction(db, async (tx) => {
      const provRef = doc(db, 'escrowProviders', providerUid);
      const walletRef = doc(db, 'wallets', providerUid);
      const monRef = doc(db, 'platformMonetaryState', 'global');
      const [pSnap, wSnap, mSnap] = await Promise.all([
        tx.get(provRef),
        tx.get(walletRef),
        tx.get(monRef),
      ]);
      if (!pSnap.exists() || !wSnap.exists()) throw new Error('Provider or wallet missing.');

      const prov = pSnap.data() as EscrowProvider;
      const wallet = wSnap.data() as Wallet;
      const red = toDecimal(reduceAmountKsh);

      if (toDecimal(prov.availableCollateralKsh).lt(red)) {
        throw new Error('Cannot reduce locked collateral. Reduce only unlocked available collateral.');
      }

      tx.update(provRef, {
        totalCollateralKsh: toNumber(toDecimal(prov.totalCollateralKsh).minus(red)),
        availableCollateralKsh: toNumber(toDecimal(prov.availableCollateralKsh).minus(red)),
        updatedAt: now,
      });

      tx.update(walletRef, {
        availableKsh: toNumber(toDecimal(wallet.availableKsh).plus(red)),
        updatedAt: now,
      });

      if (mSnap.exists()) {
        const mon = mSnap.data() as PlatformMonetaryState;
        tx.update(monRef, {
          totalProviderCollateralKsh: toNumber(
            Decimal.max(0, toDecimal(mon.totalProviderCollateralKsh).minus(red))
          ),
          totalInWalletsKsh: toNumber(toDecimal(mon.totalInWalletsKsh).plus(red)),
          updatedAt: now,
        });
      }

      const colId = `col_${uidSuffix()}`;
      tx.set(doc(db, 'collateralHistory', colId), {
        id: colId,
        providerUid,
        kind: 'REDUCTION',
        totalCollateralDeltaKsh: -toNumber(red),
        providerPaidKsh: 0,
        platformContributionKsh: 0,
        txCode,
        createdAt: now,
      });

      const txId = `tx_${uidSuffix()}_red`;
      tx.set(doc(db, 'ledgerTransactions', txId), {
        id: txId,
        txCode,
        type: 'COLLATERAL_PURCHASE' as LedgerTxType,
        senderUid: providerUid,
        senderLabel: `${prov.businessName} Available Collateral`,
        receiverUid: providerUid,
        receiverLabel: providerLabel,
        amountKsh: toNumber(red),
        feeKsh: 0,
        currency: 'KSH',
        status: 'COMPLETED',
        reference: 'Unlocked Collateral Withdrawn to Wallet',
        createdAt: now,
      });

      const logId = `log_${uidSuffix()}_red`;
      tx.set(doc(db, 'auditLogs', logId), {
        id: logId,
        actorUid: providerUid,
        actorLabel: providerLabel,
        action: 'COLLATERAL_REDUCED',
        targetType: 'PROVIDER',
        targetId: providerUid,
        summary: `Withdrew KSH ${toNumber(red)} unlocked collateral to wallet.`,
        previousStatus: 'ACTIVE',
        newStatus: 'ACTIVE',
        device: meta.device,
        ip: meta.ip,
        txCode,
        createdAt: now,
      });
    });

    void emitRealtimeEvent({
      topic: 'provider',
      event: 'escrow:updated',
      actorUid: providerUid,
      targetUids: [providerUid],
      payload: { providerUid, reduceAmountKsh },
    });

    return txCode;
  } catch (error) {
    if (error instanceof Error && !error.message.includes('permission')) throw error;
    handleFirestoreError(error, OperationType.UPDATE, `escrowProviders/${providerUid}`);
  }
}

export async function createEscrowFund(params: {
  providerUid: string;
  providerName: string;
  name: string;
  description: string;
  depositRatePercent: number;
  withdrawalRatePercent: number;
  minAmountKsh: number;
  maxAmountKsh: number;
  floatlinkAccount: string;
  floatlinkAccountName: string;
  instructions: string;
}): Promise<string> {
  const fundId = `fund_${uidSuffix()}`;
  const now = nowIso();
  try {
    const batch = writeBatch(db);
    const fund: EscrowFund = {
      id: fundId,
      providerUid: params.providerUid,
      providerName: params.providerName,
      name: params.name,
      description: params.description,
      depositRatePercent: params.depositRatePercent,
      withdrawalRatePercent: params.withdrawalRatePercent,
      minAmountKsh: params.minAmountKsh,
      maxAmountKsh: params.maxAmountKsh,
      floatlinkMasked: maskFloatlinkAccount(params.floatlinkAccount),
      totalDepositedKsh: 0,
      totalWithdrawnKsh: 0,
      status: 'ACTIVE',
      createdAt: now,
    };
    batch.set(doc(db, 'escrowFunds', fundId), fund);
    batch.set(doc(db, 'floatlinkSecrets', `fund_${fundId}`), {
      id: `fund_${fundId}`,
      ownerUid: params.providerUid,
      fundId,
      floatlinkAccount: params.floatlinkAccount,
      floatlinkAccountName: params.floatlinkAccountName,
      instructions: params.instructions,
    });
    await batch.commit();

    void emitRealtimeEvent({
      topic: 'fund',
      event: 'escrow:updated',
      actorUid: params.providerUid,
      broadcastMarket: true,
      payload: { fundId },
    });

    return fundId;
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, `escrowFunds/${fundId}`);
  }
}

export async function initiateFundDeposit(params: {
  userUid: string;
  userName: string;
  fund: EscrowFund;
  grossAmountKsh: number;
  shopName?: string;
  floatlinkReference?: string;
  depositProofUrl?: string;
}): Promise<{ escrowTxId: string; escrowCode: string }> {
  const { userUid, userName, fund, grossAmountKsh, shopName, floatlinkReference, depositProofUrl } = params;
  if (grossAmountKsh < fund.minAmountKsh || grossAmountKsh > fund.maxAmountKsh) {
    throw new Error(
      `Amount must be between KSH ${fund.minAmountKsh.toLocaleString()} and KSH ${fund.maxAmountKsh.toLocaleString()}.`
    );
  }
  const meta = await fetchClientMeta();
  const { netKsh } = computeFundNetKsh(grossAmountKsh, fund.depositRatePercent, 'DEPOSIT');
  const escrowTxId = `etx_${uidSuffix()}`;
  const escrowCode = generateMalipoCode('ESC-ML');
  const now = nowIso();

  try {
    await runTransaction(db, async (tx) => {
      const provRef = doc(db, 'escrowProviders', fund.providerUid);
      const walletRef = doc(db, 'wallets', userUid);
      const [pSnap, wSnap] = await Promise.all([tx.get(provRef), tx.get(walletRef)]);
      if (!pSnap.exists()) throw new Error('Fund provider missing.');
      const prov = pSnap.data() as EscrowProvider;
      const wallet = wSnap.exists() ? (wSnap.data() as Wallet) : null;

      if (prov.status !== 'ACTIVE') throw new Error('Fund provider is not active.');
      if (toDecimal(prov.availableCollateralKsh).lt(netKsh)) {
        throw new Error('Provider lacks enough available collateral for this Cash In request.');
      }

      // Reserve collateral immediately from provider's availableCollateralKsh
      tx.update(provRef, {
        availableCollateralKsh: toNumber(toDecimal(prov.availableCollateralKsh).minus(netKsh)),
        lockedCollateralKsh: toNumber(toDecimal(prov.lockedCollateralKsh).plus(netKsh)),
        updatedAt: now,
      });

      const etx: EscrowTransaction = {
        id: escrowTxId,
        escrowCode,
        fundId: fund.id,
        fundName: fund.name,
        providerUid: fund.providerUid,
        providerName: fund.providerName,
        userUid,
        userName,
        shopName: shopName || fund.providerName,
        customerWalletBalanceKsh: wallet ? wallet.availableKsh : 0,
        collateralReservedKsh: netKsh,
        depositProofUrl: depositProofUrl || '',
        approvalHistory: [
          {
            actor: userName,
            role: 'Depositor',
            action: 'CREATED',
            status: 'PENDING_PROVIDER',
            note: `Cash In KSH ${grossAmountKsh.toLocaleString()} created (Net KSH ${netKsh.toLocaleString()} collateral reserved).`,
            timestamp: now,
          },
        ],
        type: 'DEPOSIT',
        grossAmountKsh,
        ratePercent: fund.depositRatePercent,
        netKsh,
        floatlinkReference: floatlinkReference || '',
        userConfirmed: false,
        providerConfirmed: false,
        status: 'PENDING_PROVIDER',
        createdAt: now,
        updatedAt: now,
      };
      tx.set(doc(db, 'escrowTransactions', escrowTxId), etx);

      const partId = `${fund.id}_${userUid}`;
      tx.set(doc(db, 'escrowParticipants', partId), {
        id: partId,
        fundId: fund.id,
        userUid,
        escrowTxId,
        createdAt: now,
      });

      const nId = `ntf_${uidSuffix()}_ed`;
      tx.set(doc(db, 'notifications', nId), {
        id: nId,
        recipientUid: fund.providerUid,
        title: 'New Cash In Request (Approve Needed)',
        body: `${escrowCode}: ${userName} created Cash In for KSH ${grossAmountKsh.toLocaleString()} (Net KSH ${netKsh.toLocaleString()}).`,
        category: 'ESCROW',
        read: false,
        createdAt: now,
      });

      const logId = `log_${uidSuffix()}_ci`;
      tx.set(doc(db, 'auditLogs', logId), {
        id: logId,
        actorUid: userUid,
        actorLabel: userName,
        action: 'CASH_IN_CREATED',
        targetType: 'ESCROW_TX',
        targetId: escrowCode,
        summary: `Created Cash In ${escrowCode} for KSH ${grossAmountKsh}; reserved KSH ${netKsh} provider collateral.`,
        previousStatus: 'NONE',
        newStatus: 'PENDING_PROVIDER',
        device: meta.device,
        ip: meta.ip,
        escrowId: escrowCode,
        createdAt: now,
      });
    });

    void emitRealtimeEvent({
      topic: 'escrow',
      event: 'escrow:updated',
      actorUid: userUid,
      targetUids: [userUid, fund.providerUid],
      payload: { escrowTxId, escrowCode, type: 'DEPOSIT', status: 'PENDING_PROVIDER' },
    });

    return { escrowTxId, escrowCode };
  } catch (error) {
    if (error instanceof Error && !error.message.includes('permission')) throw error;
    handleFirestoreError(error, OperationType.CREATE, `escrowTransactions/${escrowTxId}`);
  }
}

export async function initiateFundWithdrawal(params: {
  userUid: string;
  userName: string;
  fund: EscrowFund;
  grossAmountKsh: number;
  userFloatlinkAccount: string;
  userFloatlinkName: string;
  shopName?: string;
}): Promise<{ escrowTxId: string; escrowCode: string }> {
  const { userUid, userName, fund, grossAmountKsh, userFloatlinkAccount, userFloatlinkName, shopName } = params;
  if (grossAmountKsh < fund.minAmountKsh || grossAmountKsh > fund.maxAmountKsh) {
    throw new Error(
      `Amount must be between KSH ${fund.minAmountKsh.toLocaleString()} and KSH ${fund.maxAmountKsh.toLocaleString()}.`
    );
  }
  const meta = await fetchClientMeta();
  const { netKsh } = computeFundNetKsh(grossAmountKsh, fund.withdrawalRatePercent, 'WITHDRAWAL');
  const escrowTxId = `etx_${uidSuffix()}`;
  const escrowCode = generateMalipoCode('ESC-ML');
  const now = nowIso();

  try {
    await runTransaction(db, async (tx) => {
      const walletRef = doc(db, 'wallets', userUid);
      const provRef = doc(db, 'escrowProviders', fund.providerUid);
      const monRef = doc(db, 'platformMonetaryState', 'global');
      const [wSnap, pSnap, mSnap] = await Promise.all([
        tx.get(walletRef),
        tx.get(provRef),
        tx.get(monRef),
      ]);
      if (!wSnap.exists() || !pSnap.exists()) throw new Error('Wallet or provider missing.');
      const wallet = wSnap.data() as Wallet;
      const prov = pSnap.data() as EscrowProvider;

      if (toDecimal(wallet.availableKsh).lt(grossAmountKsh)) {
        throw new Error('Insufficient available KSH in wallet for Cash Out.');
      }

      tx.update(walletRef, {
        availableKsh: toNumber(toDecimal(wallet.availableKsh).minus(grossAmountKsh)),
        updatedAt: now,
      });

      tx.update(provRef, {
        totalCollateralKsh: toNumber(toDecimal(prov.totalCollateralKsh).plus(grossAmountKsh)),
        lockedCollateralKsh: toNumber(toDecimal(prov.lockedCollateralKsh).plus(grossAmountKsh)),
        updatedAt: now,
      });

      if (mSnap.exists()) {
        const mon = mSnap.data() as PlatformMonetaryState;
        tx.update(monRef, {
          totalInWalletsKsh: toNumber(
            Decimal.max(0, toDecimal(mon.totalInWalletsKsh).minus(grossAmountKsh))
          ),
          totalProviderCollateralKsh: toNumber(
            toDecimal(mon.totalProviderCollateralKsh).plus(grossAmountKsh)
          ),
          updatedAt: now,
        });
      }

      const etx: EscrowTransaction = {
        id: escrowTxId,
        escrowCode,
        fundId: fund.id,
        fundName: fund.name,
        providerUid: fund.providerUid,
        providerName: fund.providerName,
        userUid,
        userName,
        shopName: shopName || fund.providerName,
        customerWalletBalanceKsh: toNumber(toDecimal(wallet.availableKsh).minus(grossAmountKsh)),
        collateralReservedKsh: grossAmountKsh,
        approvalHistory: [
          {
            actor: userName,
            role: 'Customer',
            action: 'CREATED',
            status: 'PENDING_PROVIDER',
            note: `Cash Out KSH ${grossAmountKsh.toLocaleString()} locked from wallet into escrow.`,
            timestamp: now,
          },
        ],
        type: 'WITHDRAWAL',
        grossAmountKsh,
        ratePercent: fund.withdrawalRatePercent,
        netKsh,
        floatlinkReference: '',
        userConfirmed: false,
        providerConfirmed: false,
        status: 'PENDING_PROVIDER',
        createdAt: now,
        updatedAt: now,
      };
      tx.set(doc(db, 'escrowTransactions', escrowTxId), etx);

      tx.set(doc(db, 'floatlinkSecrets', `tx_${escrowTxId}`), {
        id: `tx_${escrowTxId}`,
        ownerUid: userUid,
        counterpartyUid: fund.providerUid,
        escrowTxId,
        floatlinkAccount: userFloatlinkAccount.trim(),
        floatlinkAccountName: userFloatlinkName.trim(),
        instructions: `Pay out KSH ${netKsh.toLocaleString()} via FloatLink to ${userFloatlinkName.trim()}.`,
      });

      const nId = `ntf_${uidSuffix()}_ew`;
      tx.set(doc(db, 'notifications', nId), {
        id: nId,
        recipientUid: fund.providerUid,
        title: 'New Cash Out Request',
        body: `${escrowCode}: ${userName} locked KSH ${grossAmountKsh.toLocaleString()} for FloatLink payout.`,
        category: 'ESCROW',
        read: false,
        createdAt: now,
      });

      const logId = `log_${uidSuffix()}_co`;
      tx.set(doc(db, 'auditLogs', logId), {
        id: logId,
        actorUid: userUid,
        actorLabel: userName,
        action: 'CASH_OUT_CREATED',
        targetType: 'ESCROW_TX',
        targetId: escrowCode,
        summary: `Created Cash Out ${escrowCode} for KSH ${grossAmountKsh} via FloatLink.`,
        previousStatus: 'NONE',
        newStatus: 'PENDING_PROVIDER',
        device: meta.device,
        ip: meta.ip,
        escrowId: escrowCode,
        createdAt: now,
      });
    });

    void emitRealtimeEvent({
      topic: 'escrow',
      event: 'escrow:updated',
      actorUid: userUid,
      targetUids: [userUid, fund.providerUid],
      payload: { escrowTxId, escrowCode, type: 'WITHDRAWAL', status: 'PENDING_PROVIDER' },
    });

    return { escrowTxId, escrowCode };
  } catch (error) {
    if (error instanceof Error && !error.message.includes('permission')) throw error;
    handleFirestoreError(error, OperationType.CREATE, `escrowTransactions/${escrowTxId}`);
  }
}

export async function providerEscrowAction(params: {
  providerUid: string;
  providerLabel: string;
  escrowTxId: string;
  action: 'APPROVE' | 'REJECT' | 'REQUEST_INFO';
  note?: string;
}): Promise<string> {
  const { providerUid, providerLabel, escrowTxId, action, note } = params;
  const meta = await fetchClientMeta();
  const txCode = generateMalipoCode('TX-MALIPO');
  const now = nowIso();
  let userUidOut = '';

  try {
    await runTransaction(db, async (tx) => {
      const etxRef = doc(db, 'escrowTransactions', escrowTxId);
      const eSnap = await tx.get(etxRef);
      if (!eSnap.exists()) throw new Error('Escrow request not found.');
      const etx = eSnap.data() as EscrowTransaction;
      if (etx.providerUid !== providerUid) throw new Error('Unauthorized provider action.');
      if (['COMPLETED', 'CANCELLED', 'REJECTED', 'RESOLVED', 'DISPUTED'].includes(etx.status)) {
        throw new Error(`Request is already ${etx.status}.`);
      }

      userUidOut = etx.userUid;
      const prevStatus = etx.status;
      const history = [...(etx.approvalHistory || [])];
      let nextStatus: EscrowTxStatus = etx.status;

      if (action === 'APPROVE') {
        const bothConfirmed = etx.userConfirmed === true;
        if (bothConfirmed) {
          // Settle atomically if user somehow already confirmed
          const provRef = doc(db, 'escrowProviders', etx.providerUid);
          const userWalletRef = doc(db, 'wallets', etx.userUid);
          const fundRef = doc(db, 'escrowFunds', etx.fundId);
          const monRef = doc(db, 'platformMonetaryState', 'global');
          const [pSnap, uwSnap, fSnap, mSnap] = await Promise.all([
            tx.get(provRef),
            tx.get(userWalletRef),
            tx.get(fundRef),
            tx.get(monRef),
          ]);
          if (!pSnap.exists() || !uwSnap.exists()) throw new Error('Provider or user wallet missing.');
          const prov = pSnap.data() as EscrowProvider;
          const userWallet = uwSnap.data() as Wallet;

          if (etx.type === 'DEPOSIT') {
            tx.update(provRef, {
              lockedCollateralKsh: toNumber(Decimal.max(0, toDecimal(prov.lockedCollateralKsh).minus(etx.netKsh))),
              totalCollateralKsh: toNumber(Decimal.max(0, toDecimal(prov.totalCollateralKsh).minus(etx.netKsh))),
              totalVolumeKsh: toNumber(toDecimal(prov.totalVolumeKsh || 0).plus(etx.netKsh)),
              updatedAt: now,
            });
            tx.update(userWalletRef, {
              availableKsh: toNumber(toDecimal(userWallet.availableKsh).plus(etx.netKsh)),
              updatedAt: now,
            });
            if (fSnap.exists()) {
              const fund = fSnap.data() as EscrowFund;
              tx.update(fundRef, {
                totalDepositedKsh: toNumber(toDecimal(fund.totalDepositedKsh || 0).plus(etx.netKsh)),
              });
            }
            if (mSnap.exists()) {
              const mon = mSnap.data() as PlatformMonetaryState;
              tx.update(monRef, {
                totalProviderCollateralKsh: toNumber(
                  Decimal.max(0, toDecimal(mon.totalProviderCollateralKsh).minus(etx.netKsh))
                ),
                totalInWalletsKsh: toNumber(toDecimal(mon.totalInWalletsKsh).plus(etx.netKsh)),
                updatedAt: now,
              });
            }
          } else {
            tx.update(provRef, {
              lockedCollateralKsh: toNumber(
                Decimal.max(0, toDecimal(prov.lockedCollateralKsh).minus(etx.grossAmountKsh))
              ),
              availableCollateralKsh: toNumber(toDecimal(prov.availableCollateralKsh).plus(etx.grossAmountKsh)),
              totalVolumeKsh: toNumber(toDecimal(prov.totalVolumeKsh || 0).plus(etx.grossAmountKsh)),
              updatedAt: now,
            });
            if (fSnap.exists()) {
              const fund = fSnap.data() as EscrowFund;
              tx.update(fundRef, {
                totalWithdrawnKsh: toNumber(toDecimal(fund.totalWithdrawnKsh || 0).plus(etx.grossAmountKsh)),
              });
            }
          }
          nextStatus = 'COMPLETED';
        } else {
          nextStatus = 'PROVIDER_APPROVED';
        }

        history.push({
          actor: providerLabel,
          role: 'Funding Provider',
          action: 'PROVIDER_APPROVED',
          status: nextStatus,
          note: note || 'Funding Provider approved FloatLink settlement; awaiting Depositor final confirmation.',
          timestamp: now,
        });

        tx.update(etxRef, {
          providerConfirmed: true,
          status: nextStatus,
          approvalHistory: history,
          updatedAt: now,
        });

        const nId = `ntf_${uidSuffix()}_pa`;
        tx.set(doc(db, 'notifications', nId), {
          id: nId,
          recipientUid: etx.userUid,
          title: 'Funding Provider Approved Request',
          body: `${etx.escrowCode} (${etx.type === 'DEPOSIT' ? 'Cash In' : 'Cash Out'}) approved by ${providerLabel}. Click Confirm to release funds.`,
          category: 'ESCROW',
          read: false,
          createdAt: now,
        });
      } else if (action === 'REQUEST_INFO') {
        nextStatus = 'INFO_REQUESTED';
        history.push({
          actor: providerLabel,
          role: 'Funding Provider',
          action: 'REQUEST_INFO',
          status: nextStatus,
          note: note || 'Additional FloatLink receipt/reference requested.',
          timestamp: now,
        });

        tx.update(etxRef, {
          status: nextStatus,
          infoRequestedNote: note || 'Please provide clearer FloatLink receipt or transaction reference.',
          approvalHistory: history,
          updatedAt: now,
        });

        const nId = `ntf_${uidSuffix()}_ri`;
        tx.set(doc(db, 'notifications', nId), {
          id: nId,
          recipientUid: etx.userUid,
          title: 'More Information Requested',
          body: `${etx.escrowCode}: ${note || 'Provider requested FloatLink proof or reference.'}`,
          category: 'ESCROW',
          read: false,
          createdAt: now,
        });
      } else if (action === 'REJECT') {
        nextStatus = 'REJECTED';
        const provRef = doc(db, 'escrowProviders', etx.providerUid);
        const userWalletRef = doc(db, 'wallets', etx.userUid);
        const monRef = doc(db, 'platformMonetaryState', 'global');
        const [pSnap, uwSnap, mSnap] = await Promise.all([
          tx.get(provRef),
          tx.get(userWalletRef),
          tx.get(monRef),
        ]);
        if (!pSnap.exists() || !uwSnap.exists()) throw new Error('Accounts missing.');
        const prov = pSnap.data() as EscrowProvider;
        const uw = uwSnap.data() as Wallet;

        if (etx.type === 'DEPOSIT') {
          // Restore reserved collateral back to provider availableCollateral
          tx.update(provRef, {
            lockedCollateralKsh: toNumber(Decimal.max(0, toDecimal(prov.lockedCollateralKsh).minus(etx.netKsh))),
            availableCollateralKsh: toNumber(toDecimal(prov.availableCollateralKsh).plus(etx.netKsh)),
            updatedAt: now,
          });
        } else {
          // Return user's locked withdrawal KSH back to user's wallet
          tx.update(provRef, {
            lockedCollateralKsh: toNumber(
              Decimal.max(0, toDecimal(prov.lockedCollateralKsh).minus(etx.grossAmountKsh))
            ),
            totalCollateralKsh: toNumber(
              Decimal.max(0, toDecimal(prov.totalCollateralKsh).minus(etx.grossAmountKsh))
            ),
            updatedAt: now,
          });
          tx.update(userWalletRef, {
            availableKsh: toNumber(toDecimal(uw.availableKsh).plus(etx.grossAmountKsh)),
            updatedAt: now,
          });
          if (mSnap.exists()) {
            const mon = mSnap.data() as PlatformMonetaryState;
            tx.update(monRef, {
              totalProviderCollateralKsh: toNumber(
                Decimal.max(0, toDecimal(mon.totalProviderCollateralKsh).minus(etx.grossAmountKsh))
              ),
              totalInWalletsKsh: toNumber(toDecimal(mon.totalInWalletsKsh).plus(etx.grossAmountKsh)),
              updatedAt: now,
            });
          }
        }

        history.push({
          actor: providerLabel,
          role: 'Funding Provider',
          action: 'REJECTED',
          status: nextStatus,
          note: note || 'Funding Provider rejected request; funds never released from escrow.',
          timestamp: now,
        });

        tx.update(etxRef, {
          status: nextStatus,
          rejectionReason: note || 'Rejected by Funding Provider',
          approvalHistory: history,
          updatedAt: now,
        });

        const nId = `ntf_${uidSuffix()}_rj`;
        tx.set(doc(db, 'notifications', nId), {
          id: nId,
          recipientUid: etx.userUid,
          title: 'Escrow Request Declined',
          body: `${etx.escrowCode} was declined by ${providerLabel}: ${note || 'No reason provided.'}`,
          category: 'ESCROW',
          read: false,
          createdAt: now,
        });
      }

      const logId = `log_${uidSuffix()}_pea`;
      tx.set(doc(db, 'auditLogs', logId), {
        id: logId,
        actorUid: providerUid,
        actorLabel: providerLabel,
        action: `PROVIDER_${action}`,
        targetType: 'ESCROW_TX',
        targetId: etx.escrowCode,
        summary: `Funding Provider executed ${action} on ${etx.escrowCode}.`,
        previousStatus: prevStatus,
        newStatus: nextStatus,
        device: meta.device,
        ip: meta.ip,
        escrowId: etx.escrowCode,
        txCode,
        createdAt: now,
      });
    });

    void emitRealtimeEvent({
      topic: 'escrow',
      event: 'escrow:updated',
      actorUid: providerUid,
      targetUids: [providerUid, userUidOut],
      payload: { escrowTxId, action, txCode },
    });

    return txCode;
  } catch (error) {
    if (error instanceof Error && !error.message.includes('permission')) throw error;
    handleFirestoreError(error, OperationType.UPDATE, `escrowTransactions/${escrowTxId}`);
  }
}

export async function depositorEscrowAction(params: {
  userUid: string;
  userLabel: string;
  escrowTxId: string;
  action: 'CONFIRM' | 'CANCEL' | 'SUBMIT_INFO';
  floatlinkReference?: string;
  depositProofUrl?: string;
  note?: string;
}): Promise<string> {
  const { userUid, userLabel, escrowTxId, action, floatlinkReference, depositProofUrl, note } = params;
  const meta = await fetchClientMeta();
  const txCode = generateMalipoCode('TX-MALIPO');
  const now = nowIso();
  let providerUidOut = '';

  try {
    await runTransaction(db, async (tx) => {
      const etxRef = doc(db, 'escrowTransactions', escrowTxId);
      const eSnap = await tx.get(etxRef);
      if (!eSnap.exists()) throw new Error('Escrow transaction not found.');
      const etx = eSnap.data() as EscrowTransaction;
      if (etx.userUid !== userUid) throw new Error('Only the depositor can perform this action.');
      if (['COMPLETED', 'CANCELLED', 'REJECTED', 'RESOLVED', 'DISPUTED'].includes(etx.status)) {
        throw new Error(`Cannot modify transaction in status ${etx.status}.`);
      }

      providerUidOut = etx.providerUid;
      const prevStatus = etx.status;
      const history = [...(etx.approvalHistory || [])];
      let nextStatus: EscrowTxStatus = etx.status;

      if (action === 'SUBMIT_INFO') {
        nextStatus = 'PENDING_PROVIDER';
        history.push({
          actor: userLabel,
          role: 'Depositor',
          action: 'SUBMIT_INFO',
          status: nextStatus,
          note: note || floatlinkReference || 'Submitted updated FloatLink proof/reference.',
          timestamp: now,
        });
        tx.update(etxRef, {
          status: nextStatus,
          ...(floatlinkReference ? { floatlinkReference } : {}),
          ...(depositProofUrl ? { depositProofUrl } : {}),
          approvalHistory: history,
          updatedAt: now,
        });
      } else if (action === 'CONFIRM') {
        if (!etx.providerConfirmed) {
          throw new Error(
            'Two-Party Escrow Guard: Funding Provider must approve this request before you confirm fund release.'
          );
        }

        const provRef = doc(db, 'escrowProviders', etx.providerUid);
        const userWalletRef = doc(db, 'wallets', etx.userUid);
        const fundRef = doc(db, 'escrowFunds', etx.fundId);
        const monRef = doc(db, 'platformMonetaryState', 'global');
        const [pSnap, uwSnap, fSnap, mSnap] = await Promise.all([
          tx.get(provRef),
          tx.get(userWalletRef),
          tx.get(fundRef),
          tx.get(monRef),
        ]);
        if (!pSnap.exists() || !uwSnap.exists()) throw new Error('Provider or user wallet missing.');

        const prov = pSnap.data() as EscrowProvider;
        const userWallet = uwSnap.data() as Wallet;

        if (etx.type === 'DEPOSIT') {
          // Cash In Dual Approved: Provider collateral decreases by netKsh; Depositor wallet increases by netKsh
          tx.update(provRef, {
            lockedCollateralKsh: toNumber(Decimal.max(0, toDecimal(prov.lockedCollateralKsh).minus(etx.netKsh))),
            totalCollateralKsh: toNumber(Decimal.max(0, toDecimal(prov.totalCollateralKsh).minus(etx.netKsh))),
            totalVolumeKsh: toNumber(toDecimal(prov.totalVolumeKsh || 0).plus(etx.netKsh)),
            updatedAt: now,
          });
          tx.update(userWalletRef, {
            availableKsh: toNumber(toDecimal(userWallet.availableKsh).plus(etx.netKsh)),
            updatedAt: now,
          });
          if (fSnap.exists()) {
            const fund = fSnap.data() as EscrowFund;
            tx.update(fundRef, {
              totalDepositedKsh: toNumber(toDecimal(fund.totalDepositedKsh || 0).plus(etx.netKsh)),
            });
          }
          if (mSnap.exists()) {
            const mon = mSnap.data() as PlatformMonetaryState;
            tx.update(monRef, {
              totalProviderCollateralKsh: toNumber(
                Decimal.max(0, toDecimal(mon.totalProviderCollateralKsh).minus(etx.netKsh))
              ),
              totalInWalletsKsh: toNumber(toDecimal(mon.totalInWalletsKsh).plus(etx.netKsh)),
              updatedAt: now,
            });
          }
        } else {
          // Cash Out Dual Approved: move lockedCollateral -> availableCollateral on provider
          tx.update(provRef, {
            lockedCollateralKsh: toNumber(
              Decimal.max(0, toDecimal(prov.lockedCollateralKsh).minus(etx.grossAmountKsh))
            ),
            availableCollateralKsh: toNumber(toDecimal(prov.availableCollateralKsh).plus(etx.grossAmountKsh)),
            totalVolumeKsh: toNumber(toDecimal(prov.totalVolumeKsh || 0).plus(etx.grossAmountKsh)),
            updatedAt: now,
          });
          if (fSnap.exists()) {
            const fund = fSnap.data() as EscrowFund;
            tx.update(fundRef, {
              totalWithdrawnKsh: toNumber(toDecimal(fund.totalWithdrawnKsh || 0).plus(etx.grossAmountKsh)),
            });
          }
        }

        nextStatus = 'COMPLETED';
        history.push({
          actor: userLabel,
          role: 'Depositor',
          action: 'DEPOSITOR_CONFIRMED',
          status: nextStatus,
          note:
            etx.type === 'DEPOSIT'
              ? `Dual approval complete: released KSH ${etx.netKsh.toLocaleString()} into customer wallet.`
              : `Dual approval complete: released Cash Out payout KSH ${etx.netKsh.toLocaleString()} via FloatLink.`,
          timestamp: now,
        });

        tx.update(etxRef, {
          userConfirmed: true,
          ...(floatlinkReference ? { floatlinkReference } : {}),
          ...(depositProofUrl ? { depositProofUrl } : {}),
          status: nextStatus,
          approvalHistory: history,
          updatedAt: now,
        });

        const txId = `tx_${uidSuffix()}_ef`;
        tx.set(doc(db, 'ledgerTransactions', txId), {
          id: txId,
          txCode,
          type: (etx.type === 'DEPOSIT' ? 'ESCROW_DEPOSIT' : 'ESCROW_WITHDRAWAL') as LedgerTxType,
          senderUid: etx.type === 'DEPOSIT' ? etx.providerUid : etx.userUid,
          senderLabel: etx.type === 'DEPOSIT' ? etx.providerName || 'Provider' : etx.userName || 'User',
          receiverUid: etx.type === 'DEPOSIT' ? etx.userUid : etx.providerUid,
          receiverLabel: etx.type === 'DEPOSIT' ? etx.userName || 'User' : etx.providerName || 'Provider',
          amountKsh: etx.type === 'DEPOSIT' ? etx.netKsh : etx.grossAmountKsh,
          feeKsh: toNumber(toDecimal(etx.grossAmountKsh).minus(etx.netKsh)),
          currency: 'KSH',
          status: 'COMPLETED',
          reference: `FloatLink ${etx.type === 'DEPOSIT' ? 'Cash In' : 'Cash Out'} Dual-Approved (${etx.fundName})`,
          escrowId: etx.escrowCode,
          createdAt: now,
        });

        const nProv = `ntf_${uidSuffix()}_dc`;
        tx.set(doc(db, 'notifications', nProv), {
          id: nProv,
          recipientUid: etx.providerUid,
          title: `${etx.escrowCode} Completed`,
          body: `${userLabel} confirmed final release for ${etx.escrowCode}.`,
          category: 'ESCROW',
          read: false,
          createdAt: now,
        });
      } else if (action === 'CANCEL') {
        nextStatus = 'CANCELLED';
        const provRef = doc(db, 'escrowProviders', etx.providerUid);
        const userWalletRef = doc(db, 'wallets', etx.userUid);
        const monRef = doc(db, 'platformMonetaryState', 'global');
        const [pSnap, uwSnap, mSnap] = await Promise.all([
          tx.get(provRef),
          tx.get(userWalletRef),
          tx.get(monRef),
        ]);
        if (!pSnap.exists() || !uwSnap.exists()) throw new Error('Accounts missing.');
        const prov = pSnap.data() as EscrowProvider;
        const uw = uwSnap.data() as Wallet;

        if (etx.type === 'DEPOSIT') {
          tx.update(provRef, {
            lockedCollateralKsh: toNumber(Decimal.max(0, toDecimal(prov.lockedCollateralKsh).minus(etx.netKsh))),
            availableCollateralKsh: toNumber(toDecimal(prov.availableCollateralKsh).plus(etx.netKsh)),
            updatedAt: now,
          });
        } else {
          tx.update(provRef, {
            lockedCollateralKsh: toNumber(
              Decimal.max(0, toDecimal(prov.lockedCollateralKsh).minus(etx.grossAmountKsh))
            ),
            totalCollateralKsh: toNumber(
              Decimal.max(0, toDecimal(prov.totalCollateralKsh).minus(etx.grossAmountKsh))
            ),
            updatedAt: now,
          });
          tx.update(userWalletRef, {
            availableKsh: toNumber(toDecimal(uw.availableKsh).plus(etx.grossAmountKsh)),
            updatedAt: now,
          });
          if (mSnap.exists()) {
            const mon = mSnap.data() as PlatformMonetaryState;
            tx.update(monRef, {
              totalProviderCollateralKsh: toNumber(
                Decimal.max(0, toDecimal(mon.totalProviderCollateralKsh).minus(etx.grossAmountKsh))
              ),
              totalInWalletsKsh: toNumber(toDecimal(mon.totalInWalletsKsh).plus(etx.grossAmountKsh)),
              updatedAt: now,
            });
          }
        }

        history.push({
          actor: userLabel,
          role: 'Depositor',
          action: 'CANCELLED',
          status: nextStatus,
          note: note || 'Depositor cancelled pending escrow request.',
          timestamp: now,
        });

        tx.update(etxRef, {
          status: nextStatus,
          approvalHistory: history,
          updatedAt: now,
        });
      }

      const logId = `log_${uidSuffix()}_dea`;
      tx.set(doc(db, 'auditLogs', logId), {
        id: logId,
        actorUid: userUid,
        actorLabel: userLabel,
        action: `DEPOSITOR_${action}`,
        targetType: 'ESCROW_TX',
        targetId: etx.escrowCode,
        summary: `Depositor executed ${action} on ${etx.escrowCode}.`,
        previousStatus: prevStatus,
        newStatus: nextStatus,
        device: meta.device,
        ip: meta.ip,
        escrowId: etx.escrowCode,
        txCode,
        createdAt: now,
      });
    });

    void emitRealtimeEvent({
      topic: 'escrow',
      event: 'escrow:updated',
      actorUid: userUid,
      targetUids: [userUid, providerUidOut],
      payload: { escrowTxId, action, txCode },
    });

    return txCode;
  } catch (error) {
    if (error instanceof Error && !error.message.includes('permission')) throw error;
    handleFirestoreError(error, OperationType.UPDATE, `escrowTransactions/${escrowTxId}`);
  }
}

export async function confirmEscrowFundTransaction(params: {
  actorUid: string;
  actorLabel: string;
  escrowTxId: string;
  role: 'USER' | 'PROVIDER';
  floatlinkReference?: string;
}): Promise<string> {
  if (params.role === 'PROVIDER') {
    return providerEscrowAction({
      providerUid: params.actorUid,
      providerLabel: params.actorLabel,
      escrowTxId: params.escrowTxId,
      action: 'APPROVE',
    });
  }
  return depositorEscrowAction({
    userUid: params.actorUid,
    userLabel: params.actorLabel,
    escrowTxId: params.escrowTxId,
    action: 'CONFIRM',
    floatlinkReference: params.floatlinkReference,
  });
}

export async function disputeEscrowFundTransaction(
  actorUid: string,
  actorLabel: string,
  escrowTxId: string,
  reason: string
): Promise<void> {
  const meta = await fetchClientMeta();
  const now = nowIso();
  try {
    await updateDoc(doc(db, 'escrowTransactions', escrowTxId), {
      status: 'DISPUTED',
      disputeReason: reason,
      updatedAt: now,
    });
    await setDoc(doc(db, 'auditLogs', `log_${uidSuffix()}_edp`), {
      id: `log_${uidSuffix()}_edp`,
      actorUid,
      actorLabel,
      action: 'ESCROW_TX_DISPUTED',
      targetType: 'ESCROW_TX',
      targetId: escrowTxId,
      summary: reason,
      previousStatus: 'PENDING',
      newStatus: 'DISPUTED',
      device: meta.device,
      ip: meta.ip,
      escrowId: escrowTxId,
      createdAt: now,
    });
    void emitRealtimeEvent({
      topic: 'escrow',
      event: 'escrow:updated',
      actorUid,
      payload: { escrowTxId },
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `escrowTransactions/${escrowTxId}`);
  }
}

export async function adminResolveEscrowFundDispute(params: {
  adminUid: string;
  adminLabel: string;
  escrowTxId: string;
  winner: 'USER' | 'PROVIDER';
  note: string;
}): Promise<string> {
  const { adminUid, adminLabel, escrowTxId, winner, note } = params;
  const meta = await fetchClientMeta();
  const txCode = generateMalipoCode('TX-MALIPO');
  const now = nowIso();
  let userUidOut = '';
  let provUidOut = '';

  try {
    await runTransaction(db, async (tx) => {
      const etxRef = doc(db, 'escrowTransactions', escrowTxId);
      const eSnap = await tx.get(etxRef);
      if (!eSnap.exists()) throw new Error('Escrow transaction missing.');
      const etx = eSnap.data() as EscrowTransaction;
      userUidOut = etx.userUid;
      provUidOut = etx.providerUid;

      const provRef = doc(db, 'escrowProviders', etx.providerUid);
      const userWalletRef = doc(db, 'wallets', etx.userUid);
      const monRef = doc(db, 'platformMonetaryState', 'global');
      const [pSnap, uwSnap, mSnap] = await Promise.all([
        tx.get(provRef),
        tx.get(userWalletRef),
        tx.get(monRef),
      ]);
      if (!pSnap.exists() || !uwSnap.exists()) throw new Error('Accounts missing.');
      const prov = pSnap.data() as EscrowProvider;
      const uw = uwSnap.data() as Wallet;

      const lockedAmt = etx.type === 'DEPOSIT' ? etx.netKsh : etx.grossAmountKsh;

      if (winner === 'USER') {
        tx.update(provRef, {
          lockedCollateralKsh: toNumber(Decimal.max(0, toDecimal(prov.lockedCollateralKsh).minus(lockedAmt))),
          totalCollateralKsh: toNumber(Decimal.max(0, toDecimal(prov.totalCollateralKsh).minus(lockedAmt))),
          updatedAt: now,
        });
        tx.update(userWalletRef, {
          availableKsh: toNumber(toDecimal(uw.availableKsh).plus(lockedAmt)),
          updatedAt: now,
        });
        if (mSnap.exists()) {
          const mon = mSnap.data() as PlatformMonetaryState;
          tx.update(monRef, {
            totalProviderCollateralKsh: toNumber(
              Decimal.max(0, toDecimal(mon.totalProviderCollateralKsh).minus(lockedAmt))
            ),
            totalInWalletsKsh: toNumber(toDecimal(mon.totalInWalletsKsh).plus(lockedAmt)),
            updatedAt: now,
          });
        }
      } else {
        tx.update(provRef, {
          lockedCollateralKsh: toNumber(Decimal.max(0, toDecimal(prov.lockedCollateralKsh).minus(lockedAmt))),
          availableCollateralKsh: toNumber(toDecimal(prov.availableCollateralKsh).plus(lockedAmt)),
          updatedAt: now,
        });
      }

      tx.update(etxRef, {
        status: 'RESOLVED',
        resolutionNote: `${winner} awarded: ${note}`,
        updatedAt: now,
      });

      const txId = `tx_${uidSuffix()}_er`;
      tx.set(doc(db, 'ledgerTransactions', txId), {
        id: txId,
        txCode,
        type: 'DISPUTE_SETTLEMENT' as LedgerTxType,
        senderUid: etx.escrowCode,
        senderLabel: `Escrow Dispute (${etx.escrowCode})`,
        receiverUid: winner === 'USER' ? etx.userUid : etx.providerUid,
        receiverLabel: winner === 'USER' ? etx.userName || 'User' : etx.providerName || 'Provider',
        amountKsh: lockedAmt,
        feeKsh: 0,
        currency: 'KSH',
        status: 'COMPLETED',
        reference: note,
        escrowId: etx.escrowCode,
        createdAt: now,
      });

      const logId = `log_${uidSuffix()}_er`;
      tx.set(doc(db, 'auditLogs', logId), {
        id: logId,
        actorUid: adminUid,
        actorLabel: adminLabel,
        action: `ADMIN_ESCROW_DISPUTE_${winner}`,
        targetType: 'ESCROW_TX',
        targetId: etx.escrowCode,
        summary: `Resolved escrow dispute ${etx.escrowCode} in favor of ${winner}: ${note}`,
        previousStatus: etx.status,
        newStatus: 'RESOLVED',
        device: meta.device,
        ip: meta.ip,
        escrowId: etx.escrowCode,
        txCode,
        createdAt: now,
      });
    });

    void emitRealtimeEvent({
      topic: 'escrow',
      event: 'escrow:updated',
      actorUid: adminUid,
      targetUids: [userUidOut, provUidOut],
      payload: { escrowTxId, winner, txCode },
    });

    return txCode;
  } catch (error) {
    if (error instanceof Error && !error.message.includes('permission')) throw error;
    handleFirestoreError(error, OperationType.UPDATE, `escrowTransactions/${escrowTxId}`);
  }
}

export async function createSellerShop(params: {
  ownerUid: string;
  ownerName: string;
  name: string;
  description: string;
  county: string;
  town: string;
  address: string;
  phone: string;
  email: string;
  businessHours: string;
  logoUrl: string;
  bannerUrl: string;
}): Promise<Shop> {
  const id = `shop_${uidSuffix()}`;
  const shop: Shop = {
    id,
    ownerUid: params.ownerUid,
    ownerName: params.ownerName,
    name: params.name,
    description: params.description,
    county: params.county,
    town: params.town,
    address: params.address,
    phone: params.phone,
    email: params.email,
    businessHours: params.businessHours,
    logoUrl: params.logoUrl,
    bannerUrl: params.bannerUrl,
    rating: 5.0,
    reviewCount: 0,
    status: 'ACTIVE',
    createdAt: nowIso(),
  };

  try {
    const batch = writeBatch(db);
    batch.set(doc(db, 'shops', id), shop);
    batch.update(doc(db, 'users', params.ownerUid), {
      isSeller: true,
      updatedAt: nowIso(),
    });
    batch.set(doc(db, 'userDirectory', params.ownerUid), { isSeller: true }, { merge: true });
    await batch.commit();

    void emitRealtimeEvent({
      topic: 'market',
      event: 'product:updated',
      actorUid: params.ownerUid,
      broadcastMarket: true,
      payload: { shopId: id },
    });

    return shop;
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, `shops/${id}`);
  }
}

export async function createSellerProduct(
  product: Omit<Product, 'id' | 'createdAt' | 'rating' | 'reviewCount'>
): Promise<Product> {
  const id = `prod_${uidSuffix()}`;
  const full: Product = {
    ...product,
    id,
    rating: 5.0,
    reviewCount: 0,
    createdAt: nowIso(),
  };

  try {
    await setDoc(doc(db, 'products', id), full);
    void emitRealtimeEvent({
      topic: 'market',
      event: 'product:updated',
      actorUid: product.ownerUid,
      broadcastMarket: true,
      payload: { productId: id },
    });
    return full;
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, `products/${id}`);
  }
}

export async function updateSellerProduct(
  productId: string,
  updates: Partial<Product>,
  actorUid?: string,
  actorLabel?: string
): Promise<void> {
  try {
    const meta = await fetchClientMeta();
    await updateDoc(doc(db, 'products', productId), updates);
    if (actorUid) {
      await setDoc(doc(db, 'auditLogs', `log_${uidSuffix()}_pe`), {
        id: `log_${uidSuffix()}_pe`,
        actorUid,
        actorLabel: actorLabel || 'Shop Owner',
        action: 'PRODUCT_EDITED',
        targetType: 'PRODUCT',
        targetId: productId,
        summary: `Updated product ${productId} (existing buyers retain purchase snapshots).`,
        previousStatus: 'ACTIVE',
        newStatus: updates.status || 'ACTIVE',
        device: meta.device,
        ip: meta.ip,
        createdAt: nowIso(),
      });
    }
    void emitRealtimeEvent({
      topic: 'market',
      event: 'product:updated',
      actorUid,
      broadcastMarket: true,
      payload: { productId },
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `products/${productId}`);
  }
}

export async function removeSellerProduct(
  productId: string,
  actorUid: string,
  actorLabel: string
): Promise<void> {
  try {
    const meta = await fetchClientMeta();
    await updateDoc(doc(db, 'products', productId), {
      status: 'REMOVED',
    });
    await setDoc(doc(db, 'auditLogs', `log_${uidSuffix()}_pr`), {
      id: `log_${uidSuffix()}_pr`,
      actorUid,
      actorLabel,
      action: 'PRODUCT_REMOVED',
      targetType: 'PRODUCT',
      targetId: productId,
      summary: `Removed product ${productId} from marketplace; existing installment orders preserved via productSnapshot.`,
      previousStatus: 'ACTIVE',
      newStatus: 'REMOVED',
      device: meta.device,
      ip: meta.ip,
      createdAt: nowIso(),
    });
    void emitRealtimeEvent({
      topic: 'market',
      event: 'product:updated',
      actorUid,
      broadcastMarket: true,
      payload: { productId, status: 'REMOVED' },
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `products/${productId}`);
  }
}

export async function submitProductReview(params: {
  productId: string;
  shopId: string;
  authorUid: string;
  authorName: string;
  rating: number;
  comment: string;
}): Promise<void> {
  const id = `rev_${uidSuffix()}`;
  try {
    await setDoc(doc(db, 'reviews', id), {
      id,
      ...params,
      createdAt: nowIso(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, `reviews/${id}`);
  }
}

export async function toggleWishlistItem(uid: string, productId: string, exists: boolean): Promise<void> {
  const id = `${uid}_${productId}`;
  try {
    if (exists) {
      const { deleteDoc } = await import('firebase/firestore');
      await deleteDoc(doc(db, 'wishlists', id));
    } else {
      await setDoc(doc(db, 'wishlists', id), {
        id,
        uid,
        productId,
        createdAt: nowIso(),
      });
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `wishlists/${id}`);
  }
}
