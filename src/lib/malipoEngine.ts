import Decimal from 'decimal.js';
import type { User as FirebaseUser } from 'firebase/auth';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  query,
  runTransaction,
  setDoc,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import {
  ADMIN_BOOTSTRAP_EMAIL,
  db,
  handleFirestoreError,
  OperationType,
} from './firebase';
import {
  emitRealtimeEvent,
  fetchClientMeta,
  validateAdminCapFundApi,
  validateCashRequestApi,
  validateProductGuardApi,
  validateProviderApplicationApi,
  validateShopCreateApi,
} from './apiClient';
import { PENDING_DELIVERY_STATUSES, POLEPOLE_LOCK_MESSAGE } from './productProtection';
import {
  ADMIN_CAP_FUND_MAX_KSH,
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
  INITIAL_CATEGORIES,
  LEGACY_DEMO_FUND_IDS,
  LEGACY_DEMO_PRODUCT_IDS,
  LEGACY_DEMO_PROVIDER_NAMES,
  LEGACY_DEMO_SHOP_IDS,
} from '../data/kenyaCatalog';
import type {
  ApprovalHistoryEntry,
  CapFundTransfer,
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
  ProviderApplication,
  ProviderServiceType,
  ProviderVerificationDoc,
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

    // Seed marketplace categories and zero-demo monetary baseline only.
    // Zero demo shops, zero demo products, and zero demo funding providers.
    for (const cat of INITIAL_CATEGORIES) {
      batch.set(doc(db, 'categories', cat.id), cat);
    }

    const monetary: PlatformMonetaryState = {
      capLimitKsh: 1_000_000_000_000,
      totalInPlatformKsh: 0,
      totalInWalletsKsh: 0,
      totalMarketplaceEscrowKsh: 0,
      totalProviderCollateralKsh: 0,
      totalTreasuryKsh: 0,
      marketplaceFeeRevenueKsh: 0,
      providerRegRevenueKsh: 0,
      platformIncentivesUsedKsh: 0,
      updatedAt: now,
    };
    batch.set(monRef, monetary);

    batch.set(doc(db, 'auditLogs', `log_init_${Date.now()}`), {
      id: `log_init_${Date.now()}`,
      actorUid: adminUser.uid,
      actorLabel: adminUser.email || 'Admin',
      action: 'PLATFORM_CATALOG_INITIALIZED',
      targetType: 'PLATFORM',
      targetId: 'global',
      summary: 'Initialized 14 marketplace categories and clean KSH treasury baseline (zero demo shops, products, or funding providers).',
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

/**
 * One-time idempotent cleanup removing strictly legacy demonstration funding providers
 * and demo funds seeded by earlier versions of Malipo Market.
 * Never deletes genuine user accounts, real provider applications, or transactions.
 */
export async function purgeLegacyDemoProvidersOnce(adminUser: FirebaseUser): Promise<{
  deletedProviders: number;
  deletedFunds: number;
}> {
  if (!isBootstrapAdminEmail(adminUser.email)) {
    return { deletedProviders: 0, deletedFunds: 0 };
  }

  const sentinelRef = doc(db, 'auditLogs', 'log_demo_provider_cleanup_v1');
  try {
    const sentinelSnap = await getDoc(sentinelRef);
    if (sentinelSnap.exists()) {
      return { deletedProviders: 0, deletedFunds: 0 };
    }

    const demoNameSet = new Set(LEGACY_DEMO_PROVIDER_NAMES.map((n) => n.toLowerCase()));
    let deletedFunds = 0;
    let deletedProviders = 0;
    let removedCollateral = 0;
    let removedRegFee = 0;
    let removedIncentives = 0;

    // 1. Delete exact legacy demo funds and their secret records
    for (const fundId of LEGACY_DEMO_FUND_IDS) {
      const fRef = doc(db, 'escrowFunds', fundId);
      const fSnap = await getDoc(fRef);
      if (fSnap.exists()) {
        await deleteDoc(fRef);
        deletedFunds += 1;
      }
      const sRef = doc(db, 'floatlinkSecrets', `fund_${fundId}`);
      const sSnap = await getDoc(sRef);
      if (sSnap.exists()) {
        await deleteDoc(sRef);
      }
    }

    // 2. Delete legacy demo provider profiles ONLY if matching exact demo name and zero real transactions
    const provSnap = await getDocs(query(collection(db, 'escrowProviders'), limit(100)));
    for (const pDoc of provSnap.docs) {
      const prov = pDoc.data() as EscrowProvider;
      if (!demoNameSet.has((prov.businessName || '').toLowerCase())) continue;
      const txSnap = await getDocs(
        query(collection(db, 'escrowTransactions'), where('providerUid', '==', prov.uid), limit(1))
      );
      if (!txSnap.empty) continue; // Preserve if any real transactions exist

      removedCollateral += Number(prov.totalCollateralKsh || 0);
      removedRegFee += Number(prov.registrationFeeKsh || 0);
      removedIncentives += Number(prov.platformContributedKsh || 0);
      await deleteDoc(pDoc.ref);
      deletedProviders += 1;

      if (prov.uid === adminUser.uid) {
        const adminUserRef = doc(db, 'users', adminUser.uid);
        const adminUserSnap = await getDoc(adminUserRef);
        if (adminUserSnap.exists() && (adminUserSnap.data() as UserProfile).isProvider) {
          await updateDoc(adminUserRef, {
            isProvider: false,
            updatedAt: nowIso(),
          });
        }
      }
    }

    // 3. Reconcile platform monetary state if demo baseline was removed
    if (deletedProviders > 0) {
      const monRef = doc(db, 'platformMonetaryState', 'global');
      const monSnap = await getDoc(monRef);
      if (monSnap.exists()) {
        const mon = monSnap.data() as PlatformMonetaryState;
        const deltaTotal = removedCollateral + removedRegFee;
        await updateDoc(monRef, {
          totalInPlatformKsh: toNumber(Decimal.max(0, toDecimal(mon.totalInPlatformKsh).minus(deltaTotal))),
          totalProviderCollateralKsh: toNumber(
            Decimal.max(0, toDecimal(mon.totalProviderCollateralKsh).minus(removedCollateral))
          ),
          totalTreasuryKsh: toNumber(Decimal.max(0, toDecimal(mon.totalTreasuryKsh).minus(removedRegFee))),
          providerRegRevenueKsh: toNumber(
            Decimal.max(0, toDecimal(mon.providerRegRevenueKsh || 0).minus(removedRegFee))
          ),
          platformIncentivesUsedKsh: toNumber(
            Decimal.max(0, toDecimal(mon.platformIncentivesUsedKsh || 0).minus(removedIncentives))
          ),
          updatedAt: nowIso(),
        });
      }
    }

    const meta = await fetchClientMeta();
    await setDoc(sentinelRef, {
      id: 'log_demo_provider_cleanup_v1',
      actorUid: adminUser.uid,
      actorLabel: adminUser.email || 'Admin',
      action: 'LEGACY_DEMO_PROVIDERS_PURGED',
      targetType: 'PLATFORM',
      targetId: 'global',
      summary: `Removed ${deletedProviders} legacy demo funding provider(s) and ${deletedFunds} demo fund(s). Genuine users, applications, and transactions preserved.`,
      previousStatus: 'SEEDED',
      newStatus: 'REAL_PROVIDERS_ONLY',
      device: meta.device,
      ip: meta.ip,
      createdAt: nowIso(),
    });

    if (deletedProviders > 0 || deletedFunds > 0) {
      void emitRealtimeEvent({
        topic: 'provider',
        event: 'escrow:updated',
        actorUid: adminUser.uid,
        broadcastMarket: true,
        payload: { demoProvidersPurged: true },
      });
    }

    return { deletedProviders, deletedFunds };
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, 'escrowProviders/escrowFunds');
  }
}

/**
 * One-time idempotent cleanup removing strictly legacy demonstration shops,
 * products, and any reviews attached directly to those demo product IDs.
 * Never deletes genuine user accounts, real shops, real products, or orders.
 */
export async function purgeLegacyDemoRecordsOnce(adminUser: FirebaseUser): Promise<{
  deletedShops: number;
  deletedProducts: number;
  deletedReviews: number;
}> {
  if (!isBootstrapAdminEmail(adminUser.email)) {
    return { deletedShops: 0, deletedProducts: 0, deletedReviews: 0 };
  }

  const sentinelRef = doc(db, 'auditLogs', 'log_demo_cleanup_v1');
  try {
    const sentinelSnap = await getDoc(sentinelRef);
    if (sentinelSnap.exists()) {
      return { deletedShops: 0, deletedProducts: 0, deletedReviews: 0 };
    }

    const demoShopIdSet = new Set(LEGACY_DEMO_SHOP_IDS);
    const demoProductIdSet = new Set(LEGACY_DEMO_PRODUCT_IDS);
    let deletedShops = 0;
    let deletedProducts = 0;
    let deletedReviews = 0;

    // 1. Delete exact legacy demo shops
    for (const shopId of LEGACY_DEMO_SHOP_IDS) {
      const sRef = doc(db, 'shops', shopId);
      const sSnap = await getDoc(sRef);
      if (sSnap.exists()) {
        await deleteDoc(sRef);
        deletedShops += 1;
      }
    }

    // 2. Delete exact legacy demo products and any products still pointing to a demo shopId
    const productsToDelete = new Set<string>(LEGACY_DEMO_PRODUCT_IDS);
    for (const shopId of LEGACY_DEMO_SHOP_IDS) {
      const pSnap = await getDocs(query(collection(db, 'products'), where('shopId', '==', shopId), limit(100)));
      pSnap.forEach((d) => productsToDelete.add(d.id));
    }

    for (const prodId of productsToDelete) {
      const pRef = doc(db, 'products', prodId);
      const pSnap = await getDoc(pRef);
      if (pSnap.exists()) {
        await deleteDoc(pRef);
        deletedProducts += 1;
      }
    }

    // 3. Remove reviews attached exclusively to deleted demo shops/products
    const reviewDocsToDelete = new Map<string, ReturnType<typeof doc>>();
    const allReviewsByProduct = await getDocs(
      query(collection(db, 'reviews'), where('productId', 'in', [...LEGACY_DEMO_PRODUCT_IDS]), limit(100))
    );
    allReviewsByProduct.forEach((d) => reviewDocsToDelete.set(d.id, d.ref));

    const allReviewsByShop = await getDocs(
      query(collection(db, 'reviews'), where('shopId', 'in', [...LEGACY_DEMO_SHOP_IDS]), limit(100))
    );
    allReviewsByShop.forEach((d) => reviewDocsToDelete.set(d.id, d.ref));

    for (const [revId, revRef] of reviewDocsToDelete.entries()) {
      if (revId && (demoProductIdSet.size > 0 || demoShopIdSet.size > 0)) {
        await deleteDoc(revRef);
        deletedReviews += 1;
      }
    }

    // 4. Reset admin isSeller flag ONLY if admin has no genuine shop remaining and isSeller is true
    const adminShopsSnap = await getDocs(
      query(collection(db, 'shops'), where('ownerUid', '==', adminUser.uid), limit(5))
    );
    if (adminShopsSnap.empty) {
      const adminUserRef = doc(db, 'users', adminUser.uid);
      const adminUserSnap = await getDoc(adminUserRef);
      if (adminUserSnap.exists() && (adminUserSnap.data() as UserProfile).isSeller) {
        await updateDoc(adminUserRef, {
          isSeller: false,
          updatedAt: nowIso(),
        });
      }
    }

    const meta = await fetchClientMeta();
    await setDoc(sentinelRef, {
      id: 'log_demo_cleanup_v1',
      actorUid: adminUser.uid,
      actorLabel: adminUser.email || 'Admin',
      action: 'LEGACY_DEMO_DATA_PURGED',
      targetType: 'PLATFORM',
      targetId: 'global',
      summary: `Removed ${deletedShops} demo shops, ${deletedProducts} demo products, and ${deletedReviews} demo reviews. All genuine user records preserved.`,
      previousStatus: 'SEEDED',
      newStatus: 'USER_DRIVEN',
      device: meta.device,
      ip: meta.ip,
      createdAt: nowIso(),
    });

    if (deletedShops > 0 || deletedProducts > 0) {
      void emitRealtimeEvent({
        topic: 'market',
        event: 'product:updated',
        actorUid: adminUser.uid,
        broadcastMarket: true,
        payload: { demoPurged: true },
      });
    }

    return { deletedShops, deletedProducts, deletedReviews };
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, 'shops/products');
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
        activePolepoleCount: Number(liveProd.activePolepoleCount || 0) + 1,
        pendingEscrowCount: Number(liveProd.pendingEscrowCount || 0) + 1,
        updatedAt: now,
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
      payload: { orderId, orderCode, productId: product.id, status: 'PENDING_SHOP_APPROVAL', shopId: product.shopId },
    });
    void emitRealtimeEvent({
      topic: 'polepole',
      event: 'polepole:updated',
      actorUid: buyerUid,
      targetUids: [buyerUid, product.ownerUid],
      broadcastMarket: true,
      payload: { productId: product.id, locked: true },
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
          tx.update(productRef, {
            quantity: prod.status !== 'REMOVED' ? prod.quantity + 1 : prod.quantity,
            status: prod.status === 'OUT_OF_STOCK' ? 'ACTIVE' : prod.status,
            activePolepoleCount: Math.max(0, Number(prod.activePolepoleCount || 0) - 1),
            pendingEscrowCount: Math.max(0, Number(prod.pendingEscrowCount || 0) - 1),
            updatedAt: now,
          });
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
      void emitRealtimeEvent({
        topic: 'polepole',
        event: 'polepole:updated',
        actorUid: sellerUid,
        targetUids: [sellerUid, buyerUidToNotify],
        broadcastMarket: true,
        payload: { orderId, unlocked: true },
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
      const productRef = doc(db, 'products', order.productId);
      const pSnap = await tx.get(productRef);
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

      if (nextRemaining.eq(0) && pSnap.exists()) {
        const liveProd = pSnap.data() as Product;
        tx.update(productRef, {
          pendingDeliveryCount: Number(liveProd.pendingDeliveryCount || 0) + 1,
          updatedAt: now,
        });
      }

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
        const productRef = doc(db, 'products', order.productId);
        const monRef = doc(db, 'platformMonetaryState', 'global');
        const [bwSnap, swSnap, pSnap, mSnap] = await Promise.all([
          tx.get(buyerWalletRef),
          tx.get(sellerWalletRef),
          tx.get(productRef),
          tx.get(monRef),
        ]);
        if (!bwSnap.exists() || !swSnap.exists()) throw new Error('Participant wallet missing.');

        const buyerWallet = bwSnap.data() as Wallet;
        const sellerWallet = swSnap.data() as Wallet;
        const { grossKsh, feeKsh, sellerNetKsh } = computeMarketplaceSettlement(order.escrowBalanceKsh);

        if (pSnap.exists()) {
          const liveProd = pSnap.data() as Product;
          tx.update(productRef, {
            activePolepoleCount: Math.max(0, Number(liveProd.activePolepoleCount || 0) - 1),
            pendingEscrowCount: Math.max(0, Number(liveProd.pendingEscrowCount || 0) - 1),
            pendingDeliveryCount: Math.max(0, Number(liveProd.pendingDeliveryCount || 0) - 1),
            updatedAt: now,
          });
        }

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
      broadcastMarket: action === 'GOODS_RECEIVED' || action === 'OPEN_DISPUTE',
      payload: { orderId, action, txCode },
    });
    if (action === 'GOODS_RECEIVED' || action === 'OPEN_DISPUTE') {
      void emitRealtimeEvent({
        topic: 'polepole',
        event: 'polepole:updated',
        actorUid,
        targetUids: [buyerUidOut, sellerUidOut],
        broadcastMarket: true,
        payload: { orderId, action, unlocked: action === 'GOODS_RECEIVED' },
      });
    }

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
      const productRef = doc(db, 'products', liveOrder.productId);
      const pSnap = await tx.get(productRef);
      if (pSnap.exists() && liveOrder.status !== 'DISPUTED' && liveOrder.status !== 'UNDER_REVIEW') {
        const liveProd = pSnap.data() as Product;
        tx.update(productRef, {
          openDisputeCount: Number(liveProd.openDisputeCount || 0) + 1,
          updatedAt: now,
        });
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
      const productRef = doc(db, 'products', order.productId);
      const monRef = doc(db, 'platformMonetaryState', 'global');
      const [bwSnap, swSnap, pSnap, mSnap] = await Promise.all([
        tx.get(buyerWalletRef),
        tx.get(sellerWalletRef),
        tx.get(productRef),
        tx.get(monRef),
      ]);
      if (!bwSnap.exists() || !swSnap.exists()) throw new Error('Wallets missing.');

      const bw = bwSnap.data() as Wallet;
      const sw = swSnap.data() as Wallet;
      const esc = toDecimal(order.escrowBalanceKsh);

      if (pSnap.exists()) {
        const liveProd = pSnap.data() as Product;
        const wasPendingDel = PENDING_DELIVERY_STATUSES.has(order.status) || order.remainingKsh === 0;
        const wasDisputed = order.status === 'DISPUTED' || order.status === 'UNDER_REVIEW' || Boolean(targetDisputeId);
        tx.update(productRef, {
          activePolepoleCount: Math.max(0, Number(liveProd.activePolepoleCount || 0) - 1),
          pendingEscrowCount: Math.max(0, Number(liveProd.pendingEscrowCount || 0) - 1),
          pendingDeliveryCount: wasPendingDel
            ? Math.max(0, Number(liveProd.pendingDeliveryCount || 0) - 1)
            : Number(liveProd.pendingDeliveryCount || 0),
          openDisputeCount: wasDisputed
            ? Math.max(0, Number(liveProd.openDisputeCount || 0) - 1)
            : Number(liveProd.openDisputeCount || 0),
          updatedAt: now,
        });
      }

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
      broadcastMarket: true,
      payload: { orderId, outcome, txCode },
    });
    void emitRealtimeEvent({
      topic: 'polepole',
      event: 'polepole:updated',
      actorUid: adminUid,
      targetUids: [buyerUidOut, sellerUidOut],
      broadcastMarket: true,
      payload: { orderId, unlocked: true },
    });

    return txCode;
  } catch (error) {
    if (error instanceof Error && !error.message.includes('permission')) throw error;
    handleFirestoreError(error, OperationType.UPDATE, `orders/${orderId}`);
  }
}

// --- ESCROW PROVIDER & FLOATLINK WORKFLOWS ---

export async function submitFundingProviderApplication(params: {
  uid: string;
  userId: string;
  userLabel: string;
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
  settlementAccount?: string;
  settlementAccountName?: string;
  additionalInfo?: string;
  verificationDocs?: ProviderVerificationDoc[];
}): Promise<void> {
  await validateProviderApplicationApi({
    businessName: params.businessName,
    providerType: params.providerType,
    contactPerson: params.contactPerson,
    phone: params.phone,
    email: params.email,
    location: params.location,
    description: params.description,
    servicesOffered: params.servicesOffered,
    cashInFeePercent: Number(params.cashInFeePercent || 0),
    cashOutFeePercent: Number(params.cashOutFeePercent || 0),
    minAmountKsh: Number(params.minAmountKsh || 100),
    maxAmountKsh: Number(params.maxAmountKsh || 500000),
    paymentMethods: params.paymentMethods,
  });

  const meta = await fetchClientMeta();
  const now = nowIso();
  const maskedAcct = params.settlementAccount?.trim()
    ? maskFloatlinkAccount(params.settlementAccount.trim())
    : '';
  const docs = (params.verificationDocs || []).slice(0, 5);
  const provRef = doc(db, 'escrowProviders', params.uid);
  const appRef = doc(db, 'providerApplications', params.uid);

  try {
    const existingSnap = await getDoc(provRef);
    const existing = existingSnap.exists() ? (existingSnap.data() as EscrowProvider) : null;

    if (existing && existing.status === 'ACTIVE') {
      throw new Error('Your account is already an approved Funding Provider. Use your Provider Dashboard to update your business profile.');
    }
    if (existing && existing.status === 'SUSPENDED') {
      throw new Error('Your provider account is currently suspended. Contact an administrator to request reactivation.');
    }

    const batch = writeBatch(db);
    const providerDoc: EscrowProvider = {
      uid: params.uid,
      userId: params.userId,
      businessName: params.businessName.trim().slice(0, 120),
      providerType: params.providerType.trim().slice(0, 64),
      contactPerson: params.contactPerson.trim().slice(0, 120),
      phone: params.phone.trim().slice(0, 40),
      email: params.email.trim().slice(0, 160),
      location: params.location.trim().slice(0, 160),
      description: params.description.trim().slice(0, 1000),
      servicesOffered: params.servicesOffered,
      cashInFeePercent: Math.max(0, Number(params.cashInFeePercent || 0)),
      cashOutFeePercent: Math.max(0, Number(params.cashOutFeePercent || 0)),
      feeDescription: (params.feeDescription || '').trim().slice(0, 300),
      minAmountKsh: Math.max(1, Number(params.minAmountKsh || 100)),
      maxAmountKsh: Math.max(Number(params.minAmountKsh || 100), Number(params.maxAmountKsh || 500000)),
      paymentMethods: params.paymentMethods.slice(0, 10),
      logoUrl: (params.logoUrl || '').slice(0, 250000),
      cashInInstructions: (params.cashInInstructions || '').trim().slice(0, 600),
      cashOutInstructions: (params.cashOutInstructions || '').trim().slice(0, 600),
      infoRequested: false,
      status: 'PENDING_APPROVAL',
      registrationFeeKsh: existing ? existing.registrationFeeKsh : 0,
      totalCollateralKsh: existing ? existing.totalCollateralKsh : 0,
      availableCollateralKsh: existing ? existing.availableCollateralKsh : 0,
      lockedCollateralKsh: 0,
      platformContributedKsh: existing?.platformContributedKsh || 0,
      discountedPurchasedKsh: existing?.discountedPurchasedKsh || 0,
      totalVolumeKsh: existing?.totalVolumeKsh || 0,
      rating: existing?.rating || 5.0,
      registeredAt: existing?.registeredAt || now,
      updatedAt: now,
    };

    const appDoc: ProviderApplication = {
      uid: params.uid,
      userId: params.userId,
      businessName: providerDoc.businessName,
      providerType: providerDoc.providerType || 'Registered Business',
      contactPerson: providerDoc.contactPerson || params.userLabel,
      phone: providerDoc.phone || '',
      email: providerDoc.email || '',
      location: providerDoc.location || '',
      description: providerDoc.description || '',
      servicesOffered: params.servicesOffered,
      cashInFeePercent: providerDoc.cashInFeePercent || 0,
      cashOutFeePercent: providerDoc.cashOutFeePercent || 0,
      feeDescription: providerDoc.feeDescription || '',
      minAmountKsh: providerDoc.minAmountKsh || 100,
      maxAmountKsh: providerDoc.maxAmountKsh || 500000,
      paymentMethods: providerDoc.paymentMethods || [],
      logoUrl: providerDoc.logoUrl || '',
      cashInInstructions: providerDoc.cashInInstructions || '',
      cashOutInstructions: providerDoc.cashOutInstructions || '',
      settlementAccountMasked: maskedAcct,
      additionalInfo: (params.additionalInfo || '').trim().slice(0, 1000),
      verificationDocs: docs,
      status: 'PENDING_APPROVAL',
      infoRequested: false,
      submittedAt: existing?.registeredAt || now,
      updatedAt: now,
    };

    if (existing) {
      batch.update(provRef, {
        businessName: providerDoc.businessName,
        providerType: providerDoc.providerType,
        contactPerson: providerDoc.contactPerson,
        phone: providerDoc.phone,
        email: providerDoc.email,
        location: providerDoc.location,
        description: providerDoc.description,
        servicesOffered: providerDoc.servicesOffered,
        cashInFeePercent: providerDoc.cashInFeePercent,
        cashOutFeePercent: providerDoc.cashOutFeePercent,
        feeDescription: providerDoc.feeDescription,
        minAmountKsh: providerDoc.minAmountKsh,
        maxAmountKsh: providerDoc.maxAmountKsh,
        paymentMethods: providerDoc.paymentMethods,
        logoUrl: providerDoc.logoUrl,
        cashInInstructions: providerDoc.cashInInstructions,
        cashOutInstructions: providerDoc.cashOutInstructions,
        infoRequested: false,
        status: 'PENDING_APPROVAL',
        updatedAt: now,
      });
    } else {
      batch.set(provRef, providerDoc);
    }

    batch.set(appRef, appDoc, { merge: true });

    if (params.settlementAccount?.trim()) {
      const defaultFundId = `fund_default_${params.uid}`;
      batch.set(doc(db, 'floatlinkSecrets', `fund_${defaultFundId}`), {
        id: `fund_${defaultFundId}`,
        ownerUid: params.uid,
        fundId: defaultFundId,
        floatlinkAccount: params.settlementAccount.trim().slice(0, 160),
        floatlinkAccountName: (params.settlementAccountName || params.businessName).trim().slice(0, 120),
        instructions: (params.cashInInstructions || 'Send exact KSH amount using your Escrow Reference Code.').trim().slice(0, 400),
      });
    }

    const nId = `ntf_${uidSuffix()}_app`;
    batch.set(doc(db, 'notifications', nId), {
      id: nId,
      recipientUid: params.uid,
      title: 'Funding Provider Application Submitted',
      body: `Your application for ${providerDoc.businessName} has been submitted for administrator review. You will be notified once reviewed.`,
      category: 'PROVIDER',
      read: false,
      createdAt: now,
    });

    const logId = `log_${uidSuffix()}_pa`;
    batch.set(doc(db, 'auditLogs', logId), {
      id: logId,
      actorUid: params.uid,
      actorLabel: params.userLabel,
      action: existing ? 'PROVIDER_APPLICATION_UPDATED' : 'PROVIDER_APPLICATION_SUBMITTED',
      targetType: 'PROVIDER',
      targetId: params.uid,
      summary: `${params.userLabel} submitted funding provider application for ${providerDoc.businessName} (${params.servicesOffered}).`,
      previousStatus: existing?.status || 'NONE',
      newStatus: 'PENDING_APPROVAL',
      device: meta.device,
      ip: meta.ip,
      createdAt: now,
    });

    await batch.commit();

    void emitRealtimeEvent({
      topic: 'provider',
      event: 'escrow:updated',
      actorUid: params.uid,
      targetUids: [params.uid],
      payload: { providerUid: params.uid, status: 'PENDING_APPROVAL' },
    });
  } catch (error) {
    if (error instanceof Error && !error.message.includes('permission')) throw error;
    handleFirestoreError(error, OperationType.WRITE, `escrowProviders/${params.uid}`);
  }
}

export async function updateFundingProviderProfile(
  providerUid: string,
  actorLabel: string,
  updates: {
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
  }
): Promise<void> {
  await validateProviderApplicationApi({
    businessName: updates.businessName,
    providerType: updates.providerType,
    contactPerson: updates.contactPerson,
    phone: updates.phone,
    email: updates.email,
    location: updates.location,
    description: updates.description,
    servicesOffered: updates.servicesOffered,
    cashInFeePercent: Number(updates.cashInFeePercent || 0),
    cashOutFeePercent: Number(updates.cashOutFeePercent || 0),
    minAmountKsh: Number(updates.minAmountKsh || 100),
    maxAmountKsh: Number(updates.maxAmountKsh || 500000),
    paymentMethods: updates.paymentMethods,
  });

  const now = nowIso();
  const defaultFundId = `fund_default_${providerUid}`;
  try {
    const batch = writeBatch(db);
    batch.update(doc(db, 'escrowProviders', providerUid), {
      businessName: updates.businessName.trim().slice(0, 120),
      providerType: updates.providerType.trim().slice(0, 64),
      contactPerson: updates.contactPerson.trim().slice(0, 120),
      phone: updates.phone.trim().slice(0, 40),
      email: updates.email.trim().slice(0, 160),
      location: updates.location.trim().slice(0, 160),
      description: updates.description.trim().slice(0, 1000),
      servicesOffered: updates.servicesOffered,
      cashInFeePercent: Math.max(0, Number(updates.cashInFeePercent || 0)),
      cashOutFeePercent: Math.max(0, Number(updates.cashOutFeePercent || 0)),
      feeDescription: (updates.feeDescription || '').trim().slice(0, 300),
      minAmountKsh: Math.max(1, Number(updates.minAmountKsh || 100)),
      maxAmountKsh: Math.max(Number(updates.minAmountKsh || 100), Number(updates.maxAmountKsh || 500000)),
      paymentMethods: updates.paymentMethods.slice(0, 10),
      logoUrl: (updates.logoUrl || '').slice(0, 250000),
      cashInInstructions: (updates.cashInInstructions || '').trim().slice(0, 600),
      cashOutInstructions: (updates.cashOutInstructions || '').trim().slice(0, 600),
      updatedAt: now,
    });

    const fRef = doc(db, 'escrowFunds', defaultFundId);
    const fSnap = await getDoc(fRef);
    if (fSnap.exists()) {
      batch.update(fRef, {
        providerName: updates.businessName.trim().slice(0, 120),
        name: `${updates.businessName.trim().slice(0, 80)} Settlement Desk`,
        description: updates.description.trim().slice(0, 600),
        depositRatePercent: Math.max(0, Number(updates.cashInFeePercent || 0)),
        withdrawalRatePercent: Math.max(0, Number(updates.cashOutFeePercent || 0)),
        minAmountKsh: Math.max(1, Number(updates.minAmountKsh || 100)),
        maxAmountKsh: Math.max(Number(updates.minAmountKsh || 100), Number(updates.maxAmountKsh || 500000)),
      });
    }

    const logId = `log_${uidSuffix()}_ppu`;
    batch.set(doc(db, 'auditLogs', logId), {
      id: logId,
      actorUid: providerUid,
      actorLabel,
      action: 'PROVIDER_PROFILE_UPDATED',
      targetType: 'PROVIDER',
      targetId: providerUid,
      summary: `Updated funding provider profile for ${updates.businessName.trim()}.`,
      createdAt: now,
    });

    await batch.commit();
    void emitRealtimeEvent({
      topic: 'provider',
      event: 'escrow:updated',
      actorUid: providerUid,
      broadcastMarket: true,
      payload: { providerUid, profileUpdated: true },
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `escrowProviders/${providerUid}`);
  }
}

export async function adminManageFundingProvider(params: {
  adminUid: string;
  adminLabel: string;
  providerUid: string;
  action: 'APPROVE' | 'REJECT' | 'REQUEST_INFO' | 'SUSPEND' | 'REACTIVATE' | 'REMOVE';
  note?: string;
}): Promise<string> {
  const { adminUid, adminLabel, providerUid, action, note } = params;
  const meta = await fetchClientMeta();
  const txCode = generateMalipoCode('TX-MALIPO');
  const now = nowIso();
  const defaultFundId = `fund_default_${providerUid}`;

  try {
    const provRef = doc(db, 'escrowProviders', providerUid);
    const appRef = doc(db, 'providerApplications', providerUid);
    const userRef = doc(db, 'users', providerUid);
    const provSnap = await getDoc(provRef);
    if (!provSnap.exists()) throw new Error('Funding provider record not found.');
    const prov = provSnap.data() as EscrowProvider;
    const prevStatus = prov.status;
    const cleanNote = (note || '').trim().slice(0, 500);

    if (action === 'APPROVE' || action === 'REACTIVATE') {
      const fRef = doc(db, 'escrowFunds', defaultFundId);
      const fSnap = await getDoc(fRef);
      const batch = writeBatch(db);
      batch.update(provRef, {
        status: 'ACTIVE',
        infoRequested: false,
        defaultFundId,
        ...(cleanNote ? { adminNote: cleanNote } : { adminNote: '' }),
        updatedAt: now,
      });
      const appSnap = await getDoc(appRef);
      if (appSnap.exists()) {
        batch.update(appRef, {
          status: 'ACTIVE',
          infoRequested: false,
          adminNote: cleanNote,
          updatedAt: now,
        });
      }
      batch.set(userRef, { isProvider: true, updatedAt: now }, { merge: true });

      if (fSnap.exists()) {
        batch.update(fRef, { status: 'ACTIVE' });
      } else {
        const appData = appSnap.exists() ? (appSnap.data() as ProviderApplication) : null;
        batch.set(fRef, {
          id: defaultFundId,
          providerUid,
          providerName: prov.businessName,
          name: `${prov.businessName.slice(0, 80)} Settlement Desk`,
          description: (prov.description || 'Verified funding provider settlement desk.').slice(0, 600),
          depositRatePercent: Number(prov.cashInFeePercent || 0),
          withdrawalRatePercent: Number(prov.cashOutFeePercent || 0),
          minAmountKsh: Number(prov.minAmountKsh || 100),
          maxAmountKsh: Number(prov.maxAmountKsh || 500000),
          floatlinkMasked: appData?.settlementAccountMasked || 'Verified Desk',
          totalDepositedKsh: 0,
          totalWithdrawnKsh: 0,
          status: 'ACTIVE',
          createdAt: now,
        });
      }

      const nId = `ntf_${uidSuffix()}_pa`;
      batch.set(doc(db, 'notifications', nId), {
        id: nId,
        recipientUid: providerUid,
        title: action === 'APPROVE' ? 'Funding Provider Application Approved' : 'Provider Account Reactivated',
        body: `${prov.businessName} is now live in the Malipo Market directory (${(prov.servicesOffered || 'BOTH').replace('_', ' ')}).`,
        category: 'PROVIDER',
        read: false,
        createdAt: now,
      });

      const logId = `log_${uidSuffix()}_pm`;
      batch.set(doc(db, 'auditLogs', logId), {
        id: logId,
        actorUid: adminUid,
        actorLabel: adminLabel,
        action: action === 'APPROVE' ? 'PROVIDER_APPROVED' : 'PROVIDER_REACTIVATED',
        targetType: 'PROVIDER',
        targetId: providerUid,
        summary: `${action === 'APPROVE' ? 'Approved' : 'Reactivated'} funding provider ${prov.businessName}.${cleanNote ? ` Note: ${cleanNote}` : ''}`,
        previousStatus: prevStatus,
        newStatus: 'ACTIVE',
        device: meta.device,
        ip: meta.ip,
        txCode,
        createdAt: now,
      });

      await batch.commit();
    } else if (action === 'REQUEST_INFO') {
      const batch = writeBatch(db);
      batch.update(provRef, {
        infoRequested: true,
        adminNote: cleanNote || 'Please provide additional verification details or documents.',
        updatedAt: now,
      });
      const appSnap = await getDoc(appRef);
      if (appSnap.exists()) {
        batch.update(appRef, {
          infoRequested: true,
          adminNote: cleanNote || 'Please provide additional verification details or documents.',
          updatedAt: now,
        });
      }
      const nId = `ntf_${uidSuffix()}_pi`;
      batch.set(doc(db, 'notifications', nId), {
        id: nId,
        recipientUid: providerUid,
        title: 'Additional Information Requested',
        body: `Admin requested more info for ${prov.businessName}: ${cleanNote || 'Please review your application and resubmit.'}`,
        category: 'PROVIDER',
        read: false,
        createdAt: now,
      });
      const logId = `log_${uidSuffix()}_pir`;
      batch.set(doc(db, 'auditLogs', logId), {
        id: logId,
        actorUid: adminUid,
        actorLabel: adminLabel,
        action: 'PROVIDER_INFO_REQUESTED',
        targetType: 'PROVIDER',
        targetId: providerUid,
        summary: `Requested additional information from ${prov.businessName}.`,
        previousStatus: prevStatus,
        newStatus: prevStatus,
        device: meta.device,
        ip: meta.ip,
        txCode,
        createdAt: now,
      });
      await batch.commit();
    } else if (action === 'SUSPEND') {
      const fundsSnap = await getDocs(
        query(collection(db, 'escrowFunds'), where('providerUid', '==', providerUid))
      );
      const batch = writeBatch(db);
      batch.update(provRef, {
        status: 'SUSPENDED',
        adminNote: cleanNote || 'Suspended by administrator.',
        updatedAt: now,
      });
      const appSnap = await getDoc(appRef);
      if (appSnap.exists()) {
        batch.update(appRef, {
          status: 'SUSPENDED',
          adminNote: cleanNote || 'Suspended by administrator.',
          updatedAt: now,
        });
      }
      fundsSnap.forEach((f) => batch.update(f.ref, { status: 'PAUSED' }));

      const nId = `ntf_${uidSuffix()}_ps`;
      batch.set(doc(db, 'notifications', nId), {
        id: nId,
        recipientUid: providerUid,
        title: 'Funding Provider Account Suspended',
        body: `${prov.businessName} has been suspended and removed from the public directory. ${cleanNote}`,
        category: 'PROVIDER',
        read: false,
        createdAt: now,
      });
      const logId = `log_${uidSuffix()}_ps`;
      batch.set(doc(db, 'auditLogs', logId), {
        id: logId,
        actorUid: adminUid,
        actorLabel: adminLabel,
        action: 'PROVIDER_SUSPENDED',
        targetType: 'PROVIDER',
        targetId: providerUid,
        summary: `Suspended funding provider ${prov.businessName}. ${cleanNote}`,
        previousStatus: prevStatus,
        newStatus: 'SUSPENDED',
        device: meta.device,
        ip: meta.ip,
        txCode,
        createdAt: now,
      });
      await batch.commit();
    } else if (action === 'REJECT') {
      const hadPaidEntry = (prov.registrationFeeKsh || 0) >= 5000 && (prov.totalCollateralKsh || 0) >= 5000;
      await runTransaction(db, async (tx) => {
        const walletRef = doc(db, 'wallets', providerUid);
        const monRef = doc(db, 'platformMonetaryState', 'global');
        const [wSnap, mSnap, appSnap] = await Promise.all([
          tx.get(walletRef),
          tx.get(monRef),
          tx.get(appRef),
        ]);
        tx.update(provRef, {
          status: 'REJECTED',
          infoRequested: false,
          adminNote: cleanNote || 'Application rejected by administrator.',
          ...(hadPaidEntry ? { totalCollateralKsh: 0, availableCollateralKsh: 0 } : {}),
          updatedAt: now,
        });
        if (appSnap.exists()) {
          tx.update(appRef, {
            status: 'REJECTED',
            infoRequested: false,
            adminNote: cleanNote || 'Application rejected by administrator.',
            updatedAt: now,
          });
        }
        if (hadPaidEntry && wSnap.exists()) {
          const wallet = wSnap.data() as Wallet;
          tx.update(walletRef, {
            availableKsh: toNumber(toDecimal(wallet.availableKsh).plus(PROVIDER_TOTAL_ENTRY_KSH)),
            updatedAt: now,
          });
          if (mSnap.exists()) {
            const mon = mSnap.data() as PlatformMonetaryState;
            tx.update(monRef, {
              totalInWalletsKsh: toNumber(toDecimal(mon.totalInWalletsKsh).plus(PROVIDER_TOTAL_ENTRY_KSH)),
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
        const nId = `ntf_${uidSuffix()}_prj`;
        tx.set(doc(db, 'notifications', nId), {
          id: nId,
          recipientUid: providerUid,
          title: 'Funding Provider Application Rejected',
          body: `Your application for ${prov.businessName} was rejected. ${cleanNote || 'Please review your information before reapplying.'}`,
          category: 'PROVIDER',
          read: false,
          createdAt: now,
        });
        const logId = `log_${uidSuffix()}_prj`;
        tx.set(doc(db, 'auditLogs', logId), {
          id: logId,
          actorUid: adminUid,
          actorLabel: adminLabel,
          action: hadPaidEntry ? 'PROVIDER_REJECTED_REFUNDED' : 'PROVIDER_REJECTED',
          targetType: 'PROVIDER',
          targetId: providerUid,
          summary: `Rejected funding provider ${prov.businessName}. ${cleanNote}`,
          previousStatus: prevStatus,
          newStatus: 'REJECTED',
          device: meta.device,
          ip: meta.ip,
          txCode,
          createdAt: now,
        });
      });
    } else if (action === 'REMOVE') {
      const fundsSnap = await getDocs(
        query(collection(db, 'escrowFunds'), where('providerUid', '==', providerUid))
      );
      const batch = writeBatch(db);
      fundsSnap.forEach((f) => batch.delete(f.ref));
      batch.delete(provRef);
      const appSnap = await getDoc(appRef);
      if (appSnap.exists()) batch.delete(appRef);
      batch.set(userRef, { isProvider: false, updatedAt: now }, { merge: true });
      const nId = `ntf_${uidSuffix()}_prm`;
      batch.set(doc(db, 'notifications', nId), {
        id: nId,
        recipientUid: providerUid,
        title: 'Provider Removed From Directory',
        body: `${prov.businessName} has been removed from Malipo Market by an administrator. ${cleanNote}`,
        category: 'PROVIDER',
        read: false,
        createdAt: now,
      });
      const logId = `log_${uidSuffix()}_prm`;
      batch.set(doc(db, 'auditLogs', logId), {
        id: logId,
        actorUid: adminUid,
        actorLabel: adminLabel,
        action: 'PROVIDER_REMOVED',
        targetType: 'PROVIDER',
        targetId: providerUid,
        summary: `Removed funding provider ${prov.businessName} and linked directory entries.`,
        previousStatus: prevStatus,
        newStatus: 'REMOVED',
        device: meta.device,
        ip: meta.ip,
        txCode,
        createdAt: now,
      });
      await batch.commit();
    }

    void emitRealtimeEvent({
      topic: 'provider',
      event: 'escrow:updated',
      actorUid: adminUid,
      targetUids: [providerUid],
      broadcastMarket: true,
      payload: { providerUid, action },
    });

    return txCode;
  } catch (error) {
    if (error instanceof Error && !error.message.includes('permission')) throw error;
    handleFirestoreError(error, OperationType.UPDATE, `escrowProviders/${providerUid}`);
  }
}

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
  approve: boolean,
  note?: string
): Promise<string> {
  return adminManageFundingProvider({
    adminUid,
    adminLabel,
    providerUid,
    action: approve ? 'APPROVE' : 'REJECT',
    note,
  });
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
  provider?: EscrowProvider;
  grossAmountKsh: number;
  shopName?: string;
  floatlinkReference?: string;
  depositProofUrl?: string;
  paymentMethod?: string;
}): Promise<{ escrowTxId: string; escrowCode: string }> {
  const { userUid, userName, fund, provider, grossAmountKsh, shopName, floatlinkReference, depositProofUrl, paymentMethod } = params;
  await validateCashRequestApi({
    type: 'DEPOSIT',
    providerStatus: provider?.status || 'ACTIVE',
    servicesOffered: provider?.servicesOffered || 'BOTH',
    amountKsh: grossAmountKsh,
    minAmountKsh: fund.minAmountKsh,
    maxAmountKsh: fund.maxAmountKsh,
  });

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
      if (!pSnap.exists()) throw new Error('Funding provider not found.');
      const prov = pSnap.data() as EscrowProvider;
      const wallet = wSnap.exists() ? (wSnap.data() as Wallet) : null;

      if (prov.status !== 'ACTIVE') {
        throw new Error('Only approved and active funding providers can accept Cash In requests.');
      }
      if (prov.servicesOffered === 'CASH_OUT') {
        throw new Error('This provider is approved for Cash Out services only.');
      }

      // Reserve collateral only when provider holds sufficient platform collateral.
      // Wallet is NEVER auto-credited on submission — requires verified confirmation.
      const reserveKsh = toDecimal(prov.availableCollateralKsh).gte(netKsh) ? netKsh : 0;
      if (reserveKsh > 0) {
        tx.update(provRef, {
          availableCollateralKsh: toNumber(toDecimal(prov.availableCollateralKsh).minus(reserveKsh)),
          lockedCollateralKsh: toNumber(toDecimal(prov.lockedCollateralKsh).plus(reserveKsh)),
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
        customerWalletBalanceKsh: wallet ? wallet.availableKsh : 0,
        collateralReservedKsh: reserveKsh,
        depositProofUrl: depositProofUrl || '',
        paymentMethod: (paymentMethod || 'FloatLink Transfer').slice(0, 80),
        approvalHistory: [
          {
            actor: userName,
            role: 'Depositor',
            action: 'CREATED',
            status: 'PENDING_PROVIDER',
            note: `Cash In KSH ${grossAmountKsh.toLocaleString()} submitted${floatlinkReference ? ` (Ref: ${floatlinkReference})` : ''}. Awaiting verified provider confirmation.`,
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

      const nProv = `ntf_${uidSuffix()}_ed`;
      tx.set(doc(db, 'notifications', nProv), {
        id: nProv,
        recipientUid: fund.providerUid,
        title: 'New Cash In Request Received',
        body: `${escrowCode}: ${userName} submitted Cash In for KSH ${grossAmountKsh.toLocaleString()} (Net KSH ${netKsh.toLocaleString()}).`,
        category: 'ESCROW',
        read: false,
        createdAt: now,
      });

      const nCust = `ntf_${uidSuffix()}_edc`;
      tx.set(doc(db, 'notifications', nCust), {
        id: nCust,
        recipientUid: userUid,
        title: 'Cash-In Request Submitted',
        body: `${escrowCode}: Your Cash In request of KSH ${grossAmountKsh.toLocaleString()} to ${fund.providerName} is pending verification.`,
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
        summary: `Created Cash In ${escrowCode} for KSH ${grossAmountKsh} via ${fund.providerName} (reserved collateral: KSH ${reserveKsh}).`,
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
  provider?: EscrowProvider;
  grossAmountKsh: number;
  userFloatlinkAccount: string;
  userFloatlinkName: string;
  shopName?: string;
  paymentMethod?: string;
}): Promise<{ escrowTxId: string; escrowCode: string }> {
  const { userUid, userName, fund, provider, grossAmountKsh, userFloatlinkAccount, userFloatlinkName, shopName, paymentMethod } = params;

  // Duplicate pending withdrawal check
  const existingUserTxs = await getDocs(
    query(collection(db, 'escrowTransactions'), where('userUid', '==', userUid))
  );
  const hasDuplicatePending = existingUserTxs.docs.some((d) => {
    const t = d.data() as EscrowTransaction;
    return (
      t.type === 'WITHDRAWAL' &&
      t.providerUid === fund.providerUid &&
      Math.abs(t.grossAmountKsh - grossAmountKsh) < 0.01 &&
      ['PENDING', 'PENDING_PROVIDER', 'PROCESSING', 'PROVIDER_APPROVED', 'INFO_REQUESTED'].includes(t.status)
    );
  });

  const wCheckSnap = await getDoc(doc(db, 'wallets', userUid));
  const currentAvailable = wCheckSnap.exists() ? (wCheckSnap.data() as Wallet).availableKsh : 0;

  await validateCashRequestApi({
    type: 'WITHDRAWAL',
    providerStatus: provider?.status || 'ACTIVE',
    servicesOffered: provider?.servicesOffered || 'BOTH',
    amountKsh: grossAmountKsh,
    minAmountKsh: fund.minAmountKsh,
    maxAmountKsh: fund.maxAmountKsh,
    availableWalletKsh: currentAvailable,
    hasDuplicatePending,
  });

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
      if (!wSnap.exists() || !pSnap.exists()) throw new Error('Wallet or funding provider not found.');
      const wallet = wSnap.data() as Wallet;
      const prov = pSnap.data() as EscrowProvider;

      if (prov.status !== 'ACTIVE') {
        throw new Error('Only approved and active funding providers can process Cash Out requests.');
      }
      if (prov.servicesOffered === 'CASH_IN') {
        throw new Error('This provider is approved for Cash In services only.');
      }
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

      const maskedPayout = `${paymentMethod || 'FloatLink'} · ${maskFloatlinkAccount(userFloatlinkAccount)}`;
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
        paymentMethod: (paymentMethod || 'FloatLink Transfer').slice(0, 80),
        payoutDetailsSummary: maskedPayout.slice(0, 200),
        approvalHistory: [
          {
            actor: userName,
            role: 'Customer',
            action: 'CREATED',
            status: 'PENDING_PROVIDER',
            note: `Cash Out KSH ${grossAmountKsh.toLocaleString()} reserved from wallet into escrow.`,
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
        floatlinkAccount: userFloatlinkAccount.trim().slice(0, 160),
        floatlinkAccountName: userFloatlinkName.trim().slice(0, 120),
        instructions: `Pay out KSH ${netKsh.toLocaleString()} via ${paymentMethod || 'FloatLink'} to ${userFloatlinkName.trim()}.`.slice(0, 400),
      });

      const nProv = `ntf_${uidSuffix()}_ew`;
      tx.set(doc(db, 'notifications', nProv), {
        id: nProv,
        recipientUid: fund.providerUid,
        title: 'New Cash Out Request Received',
        body: `${escrowCode}: ${userName} requested Cash Out of KSH ${grossAmountKsh.toLocaleString()} (Net payout KSH ${netKsh.toLocaleString()}).`,
        category: 'ESCROW',
        read: false,
        createdAt: now,
      });

      const nCust = `ntf_${uidSuffix()}_ewc`;
      tx.set(doc(db, 'notifications', nCust), {
        id: nCust,
        recipientUid: userUid,
        title: 'Cash-Out Request Received',
        body: `${escrowCode}: KSH ${grossAmountKsh.toLocaleString()} has been reserved from your wallet for payout via ${fund.providerName}.`,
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
        summary: `Created Cash Out ${escrowCode} for KSH ${grossAmountKsh} via ${fund.providerName}.`,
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
  action: 'PROCESSING' | 'APPROVE' | 'REJECT' | 'REQUEST_INFO' | 'FAIL';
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
      if (['COMPLETED', 'FAILED', 'CANCELLED', 'REJECTED', 'RESOLVED', 'DISPUTED'].includes(etx.status)) {
        throw new Error(`Request is already ${etx.status}.`);
      }

      userUidOut = etx.userUid;
      const prevStatus = etx.status;
      const history = [...(etx.approvalHistory || [])];
      const reservedCollateral = etx.collateralReservedKsh ?? 0;
      let nextStatus: EscrowTxStatus = etx.status;

      if (action === 'PROCESSING') {
        nextStatus = 'PROCESSING';
        history.push({
          actor: providerLabel,
          role: 'Funding Provider',
          action: 'PROCESSING',
          status: nextStatus,
          note: note || 'Provider accepted request and started verification / processing.',
          timestamp: now,
        });
        tx.update(etxRef, {
          status: nextStatus,
          approvalHistory: history,
          updatedAt: now,
        });
        const nId = `ntf_${uidSuffix()}_prc`;
        tx.set(doc(db, 'notifications', nId), {
          id: nId,
          recipientUid: etx.userUid,
          title: etx.type === 'DEPOSIT' ? 'Cash-In Processing Started' : 'Cash-Out Processing Started',
          body: `${etx.escrowCode}: ${providerLabel} has started processing your request.`,
          category: 'ESCROW',
          read: false,
          createdAt: now,
        });
      } else if (action === 'APPROVE') {
        const bothConfirmed = etx.userConfirmed === true;
        if (bothConfirmed) {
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
              lockedCollateralKsh: toNumber(Decimal.max(0, toDecimal(prov.lockedCollateralKsh).minus(reservedCollateral))),
              totalCollateralKsh: toNumber(Decimal.max(0, toDecimal(prov.totalCollateralKsh).minus(reservedCollateral))),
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
                  Decimal.max(0, toDecimal(mon.totalProviderCollateralKsh).minus(reservedCollateral))
                ),
                totalInWalletsKsh: toNumber(toDecimal(mon.totalInWalletsKsh).plus(etx.netKsh)),
                ...(reservedCollateral < etx.netKsh
                  ? {
                      totalInPlatformKsh: toNumber(
                        toDecimal(mon.totalInPlatformKsh).plus(toDecimal(etx.netKsh).minus(reservedCollateral))
                      ),
                    }
                  : {}),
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
          note: note || 'Funding Provider verified and approved payment; awaiting customer confirmation.',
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
          title: etx.type === 'DEPOSIT' ? 'Cash-In Payment Confirmed by Provider' : 'Cash-Out Payout Confirmed by Provider',
          body: `${etx.escrowCode} verified by ${providerLabel}. Click Confirm to finalize and release.`,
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
          note: note || 'Additional payment receipt or reference requested.',
          timestamp: now,
        });

        tx.update(etxRef, {
          status: nextStatus,
          infoRequestedNote: note || 'Please provide clearer payment receipt or transaction reference.',
          approvalHistory: history,
          updatedAt: now,
        });

        const nId = `ntf_${uidSuffix()}_ri`;
        tx.set(doc(db, 'notifications', nId), {
          id: nId,
          recipientUid: etx.userUid,
          title: 'More Information Requested',
          body: `${etx.escrowCode}: ${note || 'Provider requested payment proof or reference.'}`,
          category: 'ESCROW',
          read: false,
          createdAt: now,
        });
      } else if (action === 'REJECT' || action === 'FAIL') {
        nextStatus = action === 'FAIL' ? 'FAILED' : 'REJECTED';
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
          if (reservedCollateral > 0) {
            tx.update(provRef, {
              lockedCollateralKsh: toNumber(Decimal.max(0, toDecimal(prov.lockedCollateralKsh).minus(reservedCollateral))),
              availableCollateralKsh: toNumber(toDecimal(prov.availableCollateralKsh).plus(reservedCollateral)),
              updatedAt: now,
            });
          }
        } else {
          // Refund user's locked withdrawal KSH back to user's wallet atomically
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
          action: nextStatus,
          status: nextStatus,
          note: note || `Funding Provider marked request ${nextStatus}; locked funds restored.`,
          timestamp: now,
        });

        tx.update(etxRef, {
          status: nextStatus,
          ...(action === 'FAIL'
            ? { failureReason: note || 'Marked failed by Funding Provider' }
            : { rejectionReason: note || 'Rejected by Funding Provider' }),
          approvalHistory: history,
          updatedAt: now,
        });

        const nId = `ntf_${uidSuffix()}_rj`;
        tx.set(doc(db, 'notifications', nId), {
          id: nId,
          recipientUid: etx.userUid,
          title:
            etx.type === 'WITHDRAWAL'
              ? `Cash-Out ${action === 'FAIL' ? 'Failed' : 'Rejected'} & Refunded`
              : `Cash-In Request ${action === 'FAIL' ? 'Failed' : 'Rejected'}`,
          body: `${etx.escrowCode} was ${nextStatus.toLowerCase()} by ${providerLabel}: ${note || 'No reason provided.'}`,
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
      if (['COMPLETED', 'FAILED', 'CANCELLED', 'REJECTED', 'RESOLVED', 'DISPUTED'].includes(etx.status)) {
        throw new Error(`Cannot modify transaction in status ${etx.status}.`);
      }

      providerUidOut = etx.providerUid;
      const prevStatus = etx.status;
      const history = [...(etx.approvalHistory || [])];
      const reservedCollateral = etx.collateralReservedKsh ?? 0;
      let nextStatus: EscrowTxStatus = etx.status;

      if (action === 'SUBMIT_INFO') {
        nextStatus = 'PENDING_PROVIDER';
        history.push({
          actor: userLabel,
          role: 'Depositor',
          action: 'SUBMIT_INFO',
          status: nextStatus,
          note: note || floatlinkReference || 'Submitted updated payment proof/reference.',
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
            'Verification Required: The Funding Provider must verify and approve this transaction before funds can be released.'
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
          tx.update(provRef, {
            lockedCollateralKsh: toNumber(Decimal.max(0, toDecimal(prov.lockedCollateralKsh).minus(reservedCollateral))),
            totalCollateralKsh: toNumber(Decimal.max(0, toDecimal(prov.totalCollateralKsh).minus(reservedCollateral))),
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
                Decimal.max(0, toDecimal(mon.totalProviderCollateralKsh).minus(reservedCollateral))
              ),
              totalInWalletsKsh: toNumber(toDecimal(mon.totalInWalletsKsh).plus(etx.netKsh)),
              ...(reservedCollateral < etx.netKsh
                ? {
                    totalInPlatformKsh: toNumber(
                      toDecimal(mon.totalInPlatformKsh).plus(toDecimal(etx.netKsh).minus(reservedCollateral))
                    ),
                  }
                : {}),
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
        history.push({
          actor: userLabel,
          role: 'Depositor',
          action: 'DEPOSITOR_CONFIRMED',
          status: nextStatus,
          note:
            etx.type === 'DEPOSIT'
              ? `Verified dual approval complete: credited KSH ${etx.netKsh.toLocaleString()} into customer wallet.`
              : `Verified dual approval complete: finalized Cash Out payout KSH ${etx.netKsh.toLocaleString()}.`,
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
          reference: `${etx.type === 'DEPOSIT' ? 'Cash In' : 'Cash Out'} Verified (${etx.providerName})`,
          escrowId: etx.escrowCode,
          createdAt: now,
        });

        const nProv = `ntf_${uidSuffix()}_dc`;
        tx.set(doc(db, 'notifications', nProv), {
          id: nProv,
          recipientUid: etx.providerUid,
          title: 'Transaction Completed',
          body: `${etx.escrowCode}: ${userLabel} confirmed completion.`,
          category: 'ESCROW',
          read: false,
          createdAt: now,
        });

        const nCust = `ntf_${uidSuffix()}_dcc`;
        tx.set(doc(db, 'notifications', nCust), {
          id: nCust,
          recipientUid: etx.userUid,
          title: etx.type === 'DEPOSIT' ? 'Cash-In Payment Confirmed' : 'Cash-Out Completed',
          body:
            etx.type === 'DEPOSIT'
              ? `${etx.escrowCode}: KSH ${etx.netKsh.toLocaleString()} credited to your Malipo wallet.`
              : `${etx.escrowCode}: Cash Out payout of KSH ${etx.netKsh.toLocaleString()} is complete.`,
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
          if (reservedCollateral > 0) {
            tx.update(provRef, {
              lockedCollateralKsh: toNumber(Decimal.max(0, toDecimal(prov.lockedCollateralKsh).minus(reservedCollateral))),
              availableCollateralKsh: toNumber(toDecimal(prov.availableCollateralKsh).plus(reservedCollateral)),
              updatedAt: now,
            });
          }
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
          note: note || 'Customer cancelled pending request.',
          timestamp: now,
        });

        tx.update(etxRef, {
          status: nextStatus,
          approvalHistory: history,
          updatedAt: now,
        });

        const nProv = `ntf_${uidSuffix()}_can`;
        tx.set(doc(db, 'notifications', nProv), {
          id: nProv,
          recipientUid: etx.providerUid,
          title: 'Transaction Cancelled',
          body: `${etx.escrowCode} (${etx.type === 'DEPOSIT' ? 'Cash In' : 'Cash Out'}) was cancelled by ${userLabel}.`,
          category: 'ESCROW',
          read: false,
          createdAt: now,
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
  shopCategory?: string;
  county: string;
  town: string;
  address: string;
  phone: string;
  email: string;
  businessHours: string;
  deliveryOptions?: string[];
  paymentOptions?: string[];
  logoUrl: string;
  bannerUrl: string;
}): Promise<Shop> {
  try {
    // Check Firestore for existing shop owned by this user to prevent duplicates
    const existingShopsSnap = await getDocs(
      query(collection(db, 'shops'), where('ownerUid', '==', params.ownerUid))
    );
    await validateShopCreateApi({
      ownerUid: params.ownerUid,
      existingShopCount: existingShopsSnap.size,
      name: params.name,
      shopCategory: params.shopCategory || 'General Retail',
      county: params.county,
      town: params.town,
      address: params.address,
      phone: params.phone,
      email: params.email,
      businessHours: params.businessHours,
    });

    const id = `shop_${uidSuffix()}`;
    const now = nowIso();
    const shop: Shop = {
      id,
      ownerUid: params.ownerUid,
      ownerName: params.ownerName,
      name: params.name.trim(),
      description: params.description.trim(),
      shopCategory: params.shopCategory || 'General Retail',
      county: params.county,
      town: params.town.trim(),
      address: params.address.trim(),
      phone: params.phone.trim(),
      email: params.email.trim(),
      businessHours: params.businessHours.trim(),
      deliveryOptions: params.deliveryOptions?.length ? params.deliveryOptions : ['Same-Day Nairobi Courier', 'Nationwide G4S / Fargo'],
      paymentOptions: params.paymentOptions?.length ? params.paymentOptions : ['Lipa Pole Pole Escrow', 'Pay Full in KSH'],
      logoUrl: params.logoUrl,
      bannerUrl: params.bannerUrl,
      rating: 5.0,
      reviewCount: 0,
      status: 'ACTIVE',
      createdAt: now,
      updatedAt: now,
    };

    const batch = writeBatch(db);
    batch.set(doc(db, 'shops', id), shop);
    batch.update(doc(db, 'users', params.ownerUid), {
      isSeller: true,
      updatedAt: now,
    });
    batch.set(doc(db, 'userDirectory', params.ownerUid), { isSeller: true }, { merge: true });
    await batch.commit();

    void emitRealtimeEvent({
      topic: 'shop',
      event: 'product:updated',
      actorUid: params.ownerUid,
      targetUids: [params.ownerUid],
      broadcastMarket: true,
      payload: { shopId: id, created: true },
    });

    return shop;
  } catch (error) {
    if (error instanceof Error && !error.message.includes('permission')) throw error;
    handleFirestoreError(error, OperationType.CREATE, `shops/${params.ownerUid}`);
  }
}

export async function createSellerProduct(
  product: Omit<Product, 'id' | 'createdAt' | 'rating' | 'reviewCount'>
): Promise<Product> {
  const id = `prod_${uidSuffix()}`;
  const now = nowIso();
  const full: Product = {
    ...product,
    id,
    activePolepoleCount: 0,
    pendingEscrowCount: 0,
    pendingDeliveryCount: 0,
    openDisputeCount: 0,
    rating: 5.0,
    reviewCount: 0,
    createdAt: now,
    updatedAt: now,
  };

  try {
    await setDoc(doc(db, 'products', id), full);
    void emitRealtimeEvent({
      topic: 'market',
      event: 'product:updated',
      actorUid: product.ownerUid,
      broadcastMarket: true,
      payload: { productId: id, status: full.status },
    });
    return full;
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, `products/${id}`);
  }
}

async function assertProductUnlockedAndOwned(
  mode: 'edit' | 'delete',
  productId: string,
  actorUid: string
): Promise<{ product: Product; shopOwnerUid: string }> {
  const prodSnap = await getDoc(doc(db, 'products', productId));
  if (!prodSnap.exists()) {
    throw new Error('Product listing no longer exists.');
  }
  const prod = prodSnap.data() as Product;
  const shopSnap = await getDoc(doc(db, 'shops', prod.shopId));
  const shopOwnerUid = shopSnap.exists() ? (shopSnap.data() as Shop).ownerUid : prod.ownerUid;

  // Cross-check live orders and disputes linked to this product
  const ordersSnap = await getDocs(query(collection(db, 'orders'), where('productId', '==', productId)));
  let liveActive = 0;
  let liveEscrow = 0;
  let liveDelivery = 0;
  let liveDispute = 0;
  const terminal = new Set(['RELEASED', 'TRADE_REJECTED', 'RESOLVED', 'REFUNDED', 'CLOSED']);
  ordersSnap.forEach((d) => {
    const o = d.data() as Order;
    if (!terminal.has(o.status)) {
      liveActive += 1;
      if ((o.escrowBalanceKsh || 0) > 0) liveEscrow += 1;
      if (PENDING_DELIVERY_STATUSES.has(o.status)) liveDelivery += 1;
      if (o.status === 'DISPUTED' || o.status === 'UNDER_REVIEW') liveDispute += 1;
    }
  });

  const guardPayload = {
    actorUid,
    productOwnerUid: prod.ownerUid,
    shopOwnerUid,
    activePolepoleCount: Math.max(liveActive, Number(prod.activePolepoleCount || 0)),
    pendingEscrowCount: Math.max(liveEscrow, Number(prod.pendingEscrowCount || 0)),
    pendingDeliveryCount: Math.max(liveDelivery, Number(prod.pendingDeliveryCount || 0)),
    openDisputeCount: Math.max(liveDispute, Number(prod.openDisputeCount || 0)),
  };

  await validateProductGuardApi(mode, productId, guardPayload);
  return { product: prod, shopOwnerUid };
}

export async function updateSellerProduct(
  productId: string,
  updates: Partial<Product>,
  actorUid?: string,
  actorLabel?: string
): Promise<void> {
  try {
    if (!actorUid) {
      throw new Error('Authenticated shop owner identity is required to edit this product.');
    }
    const meta = await fetchClientMeta();
    const { product: verifiedProd } = await assertProductUnlockedAndOwned('edit', productId, actorUid);
    const now = nowIso();

    await runTransaction(db, async (tx) => {
      const pRef = doc(db, 'products', productId);
      const pSnap = await tx.get(pRef);
      if (!pSnap.exists()) throw new Error('Product not found.');
      const liveProd = pSnap.data() as Product;
      if (
        (liveProd.activePolepoleCount || 0) > 0 ||
        (liveProd.pendingEscrowCount || 0) > 0 ||
        (liveProd.pendingDeliveryCount || 0) > 0 ||
        (liveProd.openDisputeCount || 0) > 0
      ) {
        throw new Error(POLEPOLE_LOCK_MESSAGE);
      }

      const safeUpdates: Partial<Product> = { ...updates, updatedAt: now };
      delete safeUpdates.activePolepoleCount;
      delete safeUpdates.pendingEscrowCount;
      delete safeUpdates.pendingDeliveryCount;
      delete safeUpdates.openDisputeCount;
      tx.update(pRef, safeUpdates);

      const logId = `log_${uidSuffix()}_pe`;
      tx.set(doc(db, 'auditLogs', logId), {
        id: logId,
        actorUid,
        actorLabel: actorLabel || 'Shop Owner',
        action: 'PRODUCT_EDITED',
        targetType: 'PRODUCT',
        targetId: productId,
        summary: `Updated product "${verifiedProd.name}" (${Object.keys(updates).join(', ')}).`,
        previousStatus: verifiedProd.status,
        newStatus: updates.status || verifiedProd.status,
        device: meta.device,
        ip: meta.ip,
        createdAt: now,
      });
    });

    void emitRealtimeEvent({
      topic: 'market',
      event: 'product:updated',
      actorUid,
      broadcastMarket: true,
      payload: { productId, status: updates.status || verifiedProd.status },
    });
  } catch (error) {
    if (error instanceof Error && !error.message.includes('permission')) throw error;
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
    const { product: verifiedProd } = await assertProductUnlockedAndOwned('delete', productId, actorUid);
    const now = nowIso();

    await runTransaction(db, async (tx) => {
      const pRef = doc(db, 'products', productId);
      const pSnap = await tx.get(pRef);
      if (!pSnap.exists()) throw new Error('Product not found.');
      const liveProd = pSnap.data() as Product;
      if (
        (liveProd.activePolepoleCount || 0) > 0 ||
        (liveProd.pendingEscrowCount || 0) > 0 ||
        (liveProd.pendingDeliveryCount || 0) > 0 ||
        (liveProd.openDisputeCount || 0) > 0
      ) {
        throw new Error(POLEPOLE_LOCK_MESSAGE);
      }

      tx.update(pRef, {
        status: 'REMOVED',
        updatedAt: now,
      });

      const logId = `log_${uidSuffix()}_pr`;
      tx.set(doc(db, 'auditLogs', logId), {
        id: logId,
        actorUid,
        actorLabel,
        action: 'PRODUCT_REMOVED',
        targetType: 'PRODUCT',
        targetId: productId,
        summary: `Removed unlocked product "${verifiedProd.name}" from shop catalog.`,
        previousStatus: verifiedProd.status,
        newStatus: 'REMOVED',
        device: meta.device,
        ip: meta.ip,
        createdAt: now,
      });
    });

    void emitRealtimeEvent({
      topic: 'market',
      event: 'product:updated',
      actorUid,
      broadcastMarket: true,
      payload: { productId, status: 'REMOVED' },
    });
  } catch (error) {
    if (error instanceof Error && !error.message.includes('permission')) throw error;
    handleFirestoreError(error, OperationType.UPDATE, `products/${productId}`);
  }
}

export async function deleteSellerProduct(
  productId: string,
  actorUid: string,
  actorLabel: string
): Promise<void> {
  try {
    const meta = await fetchClientMeta();
    const { product: verifiedProd } = await assertProductUnlockedAndOwned('delete', productId, actorUid);
    const now = nowIso();

    await runTransaction(db, async (tx) => {
      const pRef = doc(db, 'products', productId);
      const pSnap = await tx.get(pRef);
      if (!pSnap.exists()) throw new Error('Product not found.');
      const liveProd = pSnap.data() as Product;
      if (
        (liveProd.activePolepoleCount || 0) > 0 ||
        (liveProd.pendingEscrowCount || 0) > 0 ||
        (liveProd.pendingDeliveryCount || 0) > 0 ||
        (liveProd.openDisputeCount || 0) > 0
      ) {
        throw new Error(POLEPOLE_LOCK_MESSAGE);
      }

      tx.delete(pRef);

      const logId = `log_${uidSuffix()}_pd`;
      tx.set(doc(db, 'auditLogs', logId), {
        id: logId,
        actorUid,
        actorLabel,
        action: 'PRODUCT_DELETED',
        targetType: 'PRODUCT',
        targetId: productId,
        summary: `Permanently deleted unlocked product "${verifiedProd.name}" (zero active Polepole contracts).`,
        previousStatus: verifiedProd.status,
        newStatus: 'DELETED',
        device: meta.device,
        ip: meta.ip,
        createdAt: now,
      });
    });

    void emitRealtimeEvent({
      topic: 'market',
      event: 'product:updated',
      actorUid,
      broadcastMarket: true,
      payload: { productId, status: 'DELETED' },
    });
  } catch (error) {
    if (error instanceof Error && !error.message.includes('permission')) throw error;
    handleFirestoreError(error, OperationType.DELETE, `products/${productId}`);
  }
}

export async function updateSellerShop(
  shopId: string,
  updates: Partial<Shop>,
  actorUid: string,
  actorLabel: string
): Promise<void> {
  try {
    const meta = await fetchClientMeta();
    const now = nowIso();
    const shopRef = doc(db, 'shops', shopId);
    const snap = await getDoc(shopRef);
    if (!snap.exists()) throw new Error('Shop not found.');
    const existingShop = snap.data() as Shop;

    const allowed: Partial<Shop> = { updatedAt: now };
    if (updates.name !== undefined) allowed.name = updates.name.trim();
    if (updates.description !== undefined) allowed.description = updates.description.trim();
    if (updates.shopCategory !== undefined) allowed.shopCategory = updates.shopCategory;
    if (updates.county !== undefined) allowed.county = updates.county;
    if (updates.town !== undefined) allowed.town = updates.town.trim();
    if (updates.address !== undefined) allowed.address = updates.address.trim();
    if (updates.phone !== undefined) allowed.phone = updates.phone.trim();
    if (updates.email !== undefined) allowed.email = updates.email.trim();
    if (updates.businessHours !== undefined) allowed.businessHours = updates.businessHours.trim();
    if (updates.deliveryOptions !== undefined) allowed.deliveryOptions = updates.deliveryOptions;
    if (updates.paymentOptions !== undefined) allowed.paymentOptions = updates.paymentOptions;
    if (updates.logoUrl !== undefined) allowed.logoUrl = updates.logoUrl;
    if (updates.bannerUrl !== undefined) allowed.bannerUrl = updates.bannerUrl;

    const batch = writeBatch(db);
    batch.update(shopRef, allowed);
    const logId = `log_${uidSuffix()}_se`;
    batch.set(doc(db, 'auditLogs', logId), {
      id: logId,
      actorUid,
      actorLabel,
      action: 'SHOP_UPDATED',
      targetType: 'SHOP',
      targetId: shopId,
      summary: `Updated shop "${existingShop.name}" details.`,
      previousStatus: existingShop.status,
      newStatus: existingShop.status,
      device: meta.device,
      ip: meta.ip,
      createdAt: now,
    });
    await batch.commit();

    void emitRealtimeEvent({
      topic: 'shop',
      event: 'product:updated',
      actorUid,
      broadcastMarket: true,
      payload: { shopId, updated: true },
    });
  } catch (error) {
    if (error instanceof Error && !error.message.includes('permission')) throw error;
    handleFirestoreError(error, OperationType.UPDATE, `shops/${shopId}`);
  }
}

export async function adminSetShopStatus(
  adminUid: string,
  adminLabel: string,
  shopId: string,
  status: 'ACTIVE' | 'SUSPENDED'
): Promise<void> {
  try {
    const meta = await fetchClientMeta();
    const now = nowIso();
    const shopRef = doc(db, 'shops', shopId);
    const snap = await getDoc(shopRef);
    if (!snap.exists()) throw new Error('Shop not found.');
    const shop = snap.data() as Shop;

    const batch = writeBatch(db);
    batch.update(shopRef, { status, updatedAt: now });
    const logId = `log_${uidSuffix()}_ass`;
    batch.set(doc(db, 'auditLogs', logId), {
      id: logId,
      actorUid: adminUid,
      actorLabel: adminLabel,
      action: status === 'SUSPENDED' ? 'ADMIN_SHOP_SUSPENDED' : 'ADMIN_SHOP_ACTIVATED',
      targetType: 'SHOP',
      targetId: shopId,
      summary: `Admin set shop "${shop.name}" status to ${status}.`,
      previousStatus: shop.status,
      newStatus: status,
      device: meta.device,
      ip: meta.ip,
      createdAt: now,
    });
    await batch.commit();

    void emitRealtimeEvent({
      topic: 'shop',
      event: 'product:updated',
      actorUid: adminUid,
      broadcastMarket: true,
      payload: { shopId, status },
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `shops/${shopId}`);
  }
}

export async function adminDeleteShop(
  adminUid: string,
  adminLabel: string,
  shopId: string
): Promise<void> {
  try {
    const meta = await fetchClientMeta();
    const now = nowIso();
    const shopRef = doc(db, 'shops', shopId);
    const snap = await getDoc(shopRef);
    if (!snap.exists()) throw new Error('Shop not found.');
    const shop = snap.data() as Shop;

    // Also suspend any products still linked to this shop so they leave the public marketplace
    const prodSnap = await getDocs(query(collection(db, 'products'), where('shopId', '==', shopId)));
    const batch = writeBatch(db);
    prodSnap.forEach((d) => {
      batch.update(d.ref, { status: 'REMOVED', updatedAt: now });
    });
    batch.delete(shopRef);

    const logId = `log_${uidSuffix()}_asd`;
    batch.set(doc(db, 'auditLogs', logId), {
      id: logId,
      actorUid: adminUid,
      actorLabel: adminLabel,
      action: 'ADMIN_SHOP_DELETED',
      targetType: 'SHOP',
      targetId: shopId,
      summary: `Admin removed shop "${shop.name}" and delisted ${prodSnap.size} linked products.`,
      previousStatus: shop.status,
      newStatus: 'DELETED',
      device: meta.device,
      ip: meta.ip,
      createdAt: now,
    });
    await batch.commit();

    void emitRealtimeEvent({
      topic: 'shop',
      event: 'product:updated',
      actorUid: adminUid,
      broadcastMarket: true,
      payload: { shopId, deleted: true },
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, `shops/${shopId}`);
  }
}

export async function adminModerateProduct(
  adminUid: string,
  adminLabel: string,
  productId: string,
  action: 'SUSPEND' | 'RESTORE' | 'DELETE'
): Promise<void> {
  try {
    const meta = await fetchClientMeta();
    const now = nowIso();
    const prodRef = doc(db, 'products', productId);
    const snap = await getDoc(prodRef);
    if (!snap.exists()) throw new Error('Product not found.');
    const prod = snap.data() as Product;

    const batch = writeBatch(db);
    let nextStatus = prod.status;
    if (action === 'DELETE') {
      batch.delete(prodRef);
      nextStatus = 'REMOVED';
    } else if (action === 'SUSPEND') {
      nextStatus = 'SUSPENDED';
      batch.update(prodRef, { status: 'SUSPENDED', updatedAt: now });
    } else {
      nextStatus = prod.quantity > 0 ? 'ACTIVE' : 'OUT_OF_STOCK';
      batch.update(prodRef, { status: nextStatus, updatedAt: now });
    }

    const logId = `log_${uidSuffix()}_amp`;
    batch.set(doc(db, 'auditLogs', logId), {
      id: logId,
      actorUid: adminUid,
      actorLabel: adminLabel,
      action: `ADMIN_PRODUCT_${action}`,
      targetType: 'PRODUCT',
      targetId: productId,
      summary: `Admin executed ${action} on product "${prod.name}".`,
      previousStatus: prod.status,
      newStatus: nextStatus,
      device: meta.device,
      ip: meta.ip,
      createdAt: now,
    });
    await batch.commit();

    void emitRealtimeEvent({
      topic: 'market',
      event: 'product:updated',
      actorUid: adminUid,
      broadcastMarket: true,
      payload: { productId, status: action === 'DELETE' ? 'DELETED' : nextStatus },
    });
  } catch (error) {
    handleFirestoreError(error, action === 'DELETE' ? OperationType.DELETE : OperationType.UPDATE, `products/${productId}`);
  }
}

export async function adminSetUserStatus(
  adminUid: string,
  adminLabel: string,
  targetUid: string,
  status: 'ACTIVE' | 'SUSPENDED'
): Promise<void> {
  if (targetUid === adminUid) {
    throw new Error('Administrators cannot suspend their own account.');
  }
  try {
    const meta = await fetchClientMeta();
    const now = nowIso();
    const userRef = doc(db, 'users', targetUid);
    const snap = await getDoc(userRef);
    if (!snap.exists()) throw new Error('User not found.');
    const user = snap.data() as UserProfile;

    const batch = writeBatch(db);
    batch.update(userRef, { status, updatedAt: now });
    const logId = `log_${uidSuffix()}_aus`;
    batch.set(doc(db, 'auditLogs', logId), {
      id: logId,
      actorUid: adminUid,
      actorLabel: adminLabel,
      action: status === 'SUSPENDED' ? 'ADMIN_USER_SUSPENDED' : 'ADMIN_USER_ACTIVATED',
      targetType: 'USER',
      targetId: targetUid,
      summary: `Admin set user "${user.fullName}" (${user.email}) status to ${status}.`,
      previousStatus: user.status,
      newStatus: status,
      device: meta.device,
      ip: meta.ip,
      createdAt: now,
    });
    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `users/${targetUid}`);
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

export async function adminSendCapFund(params: {
  adminUid: string;
  adminName: string;
  adminEmail: string;
  recipientUid: string;
  amountKsh: number;
  reason?: string;
}): Promise<{ txCode: string; transfer: CapFundTransfer }> {
  const { adminUid, adminName, adminEmail, recipientUid, amountKsh, reason } = params;
  const cleanAmount = Number(amountKsh);
  if (!Number.isFinite(cleanAmount) || cleanAmount <= 0) {
    throw new Error('Transfer amount must be greater than KSH 0.');
  }
  if (cleanAmount > ADMIN_CAP_FUND_MAX_KSH) {
    throw new Error(`Maximum Cap Fund transfer per transaction is KSH ${ADMIN_CAP_FUND_MAX_KSH.toLocaleString()}.`);
  }

  const cleanReason = (reason || '').trim().slice(0, 300);

  await validateAdminCapFundApi({
    adminUid,
    recipientUid,
    amountKsh: cleanAmount,
    reason: cleanReason || undefined,
  });

  const meta = await fetchClientMeta();
  const transferId = `cft_${uidSuffix()}`;
  const txId = `tx_${uidSuffix()}_cf`;
  const txCode = generateMalipoCode('TX-MALIPO');
  const now = nowIso();
  const amt = toDecimal(cleanAmount);
  let transferOut: CapFundTransfer | null = null;

  try {
    await runTransaction(db, async (tx) => {
      const rUserRef = doc(db, 'users', recipientUid);
      const rWalletRef = doc(db, 'wallets', recipientUid);
      const monRef = doc(db, 'platformMonetaryState', 'global');
      const [rUserSnap, rWalletSnap, monSnap] = await Promise.all([
        tx.get(rUserRef),
        tx.get(rWalletRef),
        tx.get(monRef),
      ]);

      if (!rUserSnap.exists() || !rWalletSnap.exists()) {
        throw new Error('Recipient user account or wallet record not found.');
      }

      const rUser = rUserSnap.data() as UserProfile;
      const rWallet = rWalletSnap.data() as Wallet;

      if (monSnap.exists()) {
        const mon = monSnap.data() as PlatformMonetaryState;
        const nextTotal = toDecimal(mon.totalInPlatformKsh).plus(amt);
        if (nextTotal.gt(PLATFORM_CAP_KSH)) {
          throw new Error('Platform KSH 1,000,000,000,000 cap limit would be exceeded.');
        }
        tx.update(monRef, {
          totalInPlatformKsh: toNumber(nextTotal),
          totalInWalletsKsh: toNumber(toDecimal(mon.totalInWalletsKsh).plus(amt)),
          updatedAt: now,
        });
      }

      tx.update(rWalletRef, {
        availableKsh: toNumber(toDecimal(rWallet.availableKsh).plus(amt)),
        updatedAt: now,
      });

      const transferDoc: CapFundTransfer = {
        id: transferId,
        txCode,
        recipientUid: rUser.uid,
        recipientUserId: (rUser.userId || '').slice(0, 64),
        recipientName: (rUser.fullName || 'Malipo Member').slice(0, 120),
        recipientEmail: (rUser.email || '').slice(0, 160),
        recipientPhone: (rUser.phone || '').slice(0, 40),
        amountKsh: toNumber(amt),
        reason: cleanReason,
        adminUid,
        adminName: (adminName || 'Administrator').slice(0, 120),
        adminEmail: (adminEmail || '').slice(0, 160),
        status: 'COMPLETED',
        createdAt: now,
      };
      transferOut = transferDoc;
      tx.set(doc(db, 'capFundTransfers', transferId), transferDoc);

      tx.set(doc(db, 'ledgerTransactions', txId), {
        id: txId,
        txCode,
        type: 'ADMIN_CAP_FUND' as LedgerTxType,
        senderUid: adminUid,
        senderLabel: 'Malipo Cap Fund (Admin)',
        receiverUid: rUser.uid,
        receiverLabel: `${rUser.fullName} (${rUser.userId})`.slice(0, 120),
        amountKsh: toNumber(amt),
        feeKsh: 0,
        currency: 'KSH',
        status: 'COMPLETED',
        reference: (cleanReason || 'Admin Cap Fund Credit').slice(0, 160),
        createdAt: now,
      });

      const nId = `ntf_${uidSuffix()}_cf`;
      tx.set(doc(db, 'notifications', nId), {
        id: nId,
        recipientUid: rUser.uid,
        title: 'Cap Fund Deposit Credited',
        body: `Your Malipo wallet was credited with KSH ${toNumber(amt).toLocaleString()} Cap Fund (${txCode}).${
          cleanReason ? ` Note: ${cleanReason}` : ''
        }`.slice(0, 400),
        category: 'WALLET',
        read: false,
        createdAt: now,
      });

      const logId = `log_${uidSuffix()}_cf`;
      tx.set(doc(db, 'auditLogs', logId), {
        id: logId,
        actorUid: adminUid,
        actorLabel: (adminName || adminEmail || 'Admin').slice(0, 120),
        action: 'ADMIN_CAP_FUND_TRANSFER',
        targetType: 'WALLET',
        targetId: rUser.uid,
        summary: `Admin credited KSH ${toNumber(amt).toLocaleString()} Cap Fund to ${rUser.fullName} (${rUser.userId})${
          cleanReason ? ` · ${cleanReason}` : ''
        }`.slice(0, 400),
        previousStatus: 'CAP_AVAILABLE',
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
      actorUid: adminUid,
      targetUids: [adminUid, recipientUid],
      payload: { txCode, amountKsh: toNumber(amt), type: 'ADMIN_CAP_FUND' },
    });

    if (!transferOut) throw new Error('Cap Fund transfer did not complete.');
    return { txCode, transfer: transferOut };
  } catch (error) {
    if (error instanceof Error && !error.message.includes('permission')) throw error;
    handleFirestoreError(error, OperationType.WRITE, `wallets/${recipientUid}`);
  }
}
