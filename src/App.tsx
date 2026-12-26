import React, { useEffect, useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { onAuthStateChanged, signOut, type User as FirebaseUser } from 'firebase/auth';
import {
  collection,
  doc,
  limit,
  onSnapshot,
  orderBy,
  query,
  where,
} from 'firebase/firestore';
import { Toaster, toast } from 'sonner';
import { auth, db, handleFirestoreError, OperationType } from './lib/firebase';
import { apiClient } from './lib/apiClient';
import { getMalipoSocket } from './lib/realtime';
import { useMalipoStore, type ActiveRoute } from './store/useMalipoStore';
import { formatKsh } from './lib/money';
import {
  ensureUserAccount,
  initializePlatformCatalogOnce,
  isBootstrapAdminEmail,
  purgeLegacyDemoProvidersOnce,
  purgeLegacyDemoRecordsOnce,
} from './lib/malipoEngine';
import { INITIAL_CATEGORIES } from './data/kenyaCatalog';
import { ErrorBoundary } from './components/ErrorBoundary';
import { AuthModal } from './components/AuthModal';
import { MarketView } from './components/MarketView';
import { ProductDetailView } from './components/ProductDetailView';
import { LipaPolePoleModal } from './components/LipaPolePoleModal';
import { OrdersEscrowView } from './components/OrdersEscrowView';
import { FloatlinkEscrowView } from './components/FloatlinkEscrowView';
import { WalletView } from './components/WalletView';
import { ExplorerView } from './components/ExplorerView';
import { TreasuryAdminView } from './components/TreasuryAdminView';
import { SellerHubView } from './components/SellerHubView';
import { ProfileNotificationsView } from './components/ProfileNotificationsView';
import type {
  AuditLog,
  CapFundTransfer,
  Category,
  CollateralHistory,
  DisputeCase,
  EscrowFund,
  EscrowProvider,
  EscrowTransaction,
  LedgerTransaction,
  NotificationItem,
  Order,
  PlatformMonetaryState,
  Product,
  ProviderApplication,
  ReviewItem,
  Shop,
  UserProfile,
  Wallet,
  WishlistItem,
} from './types/malipo';

export default function App() {
  const queryClient = useQueryClient();
  const route = useMalipoStore((s) => s.route);
  const setRoute = useMalipoStore((s) => s.setRoute);
  const selectedShopId = useMalipoStore((s) => s.selectedShopId);
  const setSelectedShopId = useMalipoStore((s) => s.setSelectedShopId);
  const setSocketConnected = useMalipoStore((s) => s.setSocketConnected);
  const recordSyncEvent = useMalipoStore((s) => s.recordSyncEvent);

  const [selectedProduct, setSelectedProduct] = useState<Product | null>(null);
  const [buyModalState, setBuyModalState] = useState<{
    product: Product;
    mode: 'LIPA_POLE_POLE' | 'BUY_NOW';
  } | null>(null);
  const [authModalOpen, setAuthModalOpen] = useState(false);

  const [authReady, setAuthReady] = useState(false);
  const [firebaseUser, setFirebaseUser] = useState<FirebaseUser | null>(null);
  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [wallet, setWallet] = useState<Wallet | null>(null);
  const [isAdmin, setIsAdmin] = useState(false);

  // Live Firestore collections
  const [categories, setCategories] = useState<Category[]>(INITIAL_CATEGORIES);
  const [publicShops, setPublicShops] = useState<Shop[]>([]);
  const [ownerShops, setOwnerShops] = useState<Shop[]>([]);
  const [adminShops, setAdminShops] = useState<Shop[]>([]);
  const [publicProducts, setPublicProducts] = useState<Product[]>([]);
  const [ownerProducts, setOwnerProducts] = useState<Product[]>([]);
  const [adminProducts, setAdminProducts] = useState<Product[]>([]);
  const [allUsers, setAllUsers] = useState<UserProfile[]>([]);
  const [catalogLoading, setCatalogLoading] = useState(true);
  const [funds, setFunds] = useState<EscrowFund[]>([]);

  const shops = useMemo(() => {
    const merged = new Map<string, Shop>();
    publicShops.forEach((s) => merged.set(s.id, s));
    ownerShops.forEach((s) => merged.set(s.id, s));
    return Array.from(merged.values());
  }, [publicShops, ownerShops]);

  const products = useMemo(() => {
    const merged = new Map<string, Product>();
    publicProducts.forEach((p) => merged.set(p.id, p));
    ownerProducts.forEach((p) => merged.set(p.id, p));
    return Array.from(merged.values());
  }, [publicProducts, ownerProducts]);

  const handleShopCreated = (shop: Shop) => {
    setOwnerShops((prev) => [shop, ...prev.filter((s) => s.id !== shop.id)]);
    setPublicShops((prev) => [shop, ...prev.filter((s) => s.id !== shop.id)]);
    void queryClient.invalidateQueries({ queryKey: ['market-catalog'] });
  };

  const handleOptimisticProductAdd = (product: Product) => {
    setOwnerProducts((prev) => [product, ...prev.filter((p) => p.id !== product.id)]);
    if (product.status === 'ACTIVE' || product.status === 'OUT_OF_STOCK') {
      setPublicProducts((prev) => [product, ...prev.filter((p) => p.id !== product.id)]);
    }
    void queryClient.invalidateQueries({ queryKey: ['market-catalog'] });
  };

  const handleOptimisticProductUpdate = (productId: string, patch: Partial<Product>) => {
    setOwnerProducts((prev) =>
      prev.map((p) => (p.id === productId ? { ...p, ...patch } : p))
    );
    setPublicProducts((prev) => {
      const updated = prev.map((p) => (p.id === productId ? { ...p, ...patch } : p));
      if (patch.status && !['ACTIVE', 'OUT_OF_STOCK'].includes(patch.status)) {
        return updated.filter((p) => p.id !== productId);
      }
      return updated;
    });
    void queryClient.invalidateQueries({ queryKey: ['market-catalog'] });
  };

  const handleOptimisticProductDelete = (productId: string) => {
    setOwnerProducts((prev) => prev.filter((p) => p.id !== productId));
    setPublicProducts((prev) => prev.filter((p) => p.id !== productId));
    void queryClient.invalidateQueries({ queryKey: ['market-catalog'] });
  };
  const [reviews, setReviews] = useState<ReviewItem[]>([]);
  const [orders, setOrders] = useState<Order[]>([]);
  const [disputes, setDisputes] = useState<DisputeCase[]>([]);
  const [escrowTxs, setEscrowTxs] = useState<EscrowTransaction[]>([]);
  const [activeProviders, setActiveProviders] = useState<EscrowProvider[]>([]);
  const [myProvider, setMyProvider] = useState<EscrowProvider | null>(null);
  const [myProviderApp, setMyProviderApp] = useState<ProviderApplication | null>(null);
  const [allProviders, setAllProviders] = useState<EscrowProvider[]>([]);
  const [collateralHistory, setCollateralHistory] = useState<CollateralHistory[]>([]);
  const [ledgerTxs, setLedgerTxs] = useState<LedgerTransaction[]>([]);
  const [monetary, setMonetary] = useState<PlatformMonetaryState | null>(null);
  const [auditLogs, setAuditLogs] = useState<AuditLog[]>([]);
  const [capFundTransfers, setCapFundTransfers] = useState<CapFundTransfer[]>([]);
  const [notifications, setNotifications] = useState<NotificationItem[]>([]);
  const [wishlist, setWishlist] = useState<WishlistItem[]>([]);

  // TanStack Query + Axios real-time event stream sync
  useQuery({
    queryKey: ['stream-events'],
    queryFn: async () => {
      const res = await apiClient.get<{ events: Array<{ channel: string; createdAt: string }> }>(
        '/stream/events'
      );
      return res.data.events || [];
    },
    enabled: Boolean(profile),
    refetchInterval: 30_000,
  });

  // Auth listener & user/catalog initialization
  useEffect(() => {
    const unsub = onAuthStateChanged(auth, async (user) => {
      setFirebaseUser(user);
      setAuthReady(true);
      if (!user) {
        setProfile(null);
        setWallet(null);
        setIsAdmin(false);
        return;
      }

      try {
        const { profile: p, wallet: w } = await ensureUserAccount(user);
        setProfile(p);
        setWallet(w);
        const adminFlag = isBootstrapAdminEmail(user.email) || p.role === 'admin';
        setIsAdmin(adminFlag);
        if (adminFlag) {
          const seeded = await initializePlatformCatalogOnce(user);
          if (seeded) {
            toast.success('Malipo Market categories and KSH treasury initialized');
          }
          const purged = await purgeLegacyDemoRecordsOnce(user);
          if (purged.deletedShops > 0 || purged.deletedProducts > 0) {
            toast.success(
              `Removed ${purged.deletedShops} legacy demo shops and ${purged.deletedProducts} demo products`
            );
          }
          const purgedProv = await purgeLegacyDemoProvidersOnce(user);
          if (purgedProv.deletedProviders > 0 || purgedProv.deletedFunds > 0) {
            toast.success(
              `Removed ${purgedProv.deletedProviders} legacy demo funding provider(s) and ${purgedProv.deletedFunds} demo fund(s)`
            );
          }
        }
      } catch (err) {
        toast.error(err instanceof Error ? err.message : 'Unable to sync account');
      }
    });
    return unsub;
  }, []);

  // Socket.IO room subscription & real-time counterparty sync
  const myShopIds = useMemo(
    () => (profile ? shops.filter((s) => s.ownerUid === profile.uid).map((s) => s.id) : []),
    [profile, shops]
  );

  useEffect(() => {
    const socket = getMalipoSocket();

    const handleConnect = () => {
      setSocketConnected(true);
      socket.emit('join:rooms', {
        uid: profile?.uid,
        isAdmin,
        shopIds: myShopIds,
        providerId: myProvider?.uid,
      });
    };

    const handleDisconnect = () => setSocketConnected(false);

    const handleSync = (payload: { channel?: string; summary?: string }) => {
      recordSyncEvent(payload?.channel || 'malipo:sync');
      void queryClient.invalidateQueries({ queryKey: ['stream-events'] });
      void queryClient.invalidateQueries({ queryKey: ['market-catalog'] });
    };

    socket.on('connect', handleConnect);
    socket.on('disconnect', handleDisconnect);
    socket.on('malipo:sync', handleSync);
    socket.on('escrow:updated', handleSync);
    socket.on('trade:updated', handleSync);
    socket.on('dispute:updated', handleSync);
    socket.on('wallet:updated', handleSync);
    socket.on('product:updated', handleSync);
    socket.on('polepole:updated', handleSync);

    if (socket.connected) {
      handleConnect();
    }

    return () => {
      socket.off('connect', handleConnect);
      socket.off('disconnect', handleDisconnect);
      socket.off('malipo:sync', handleSync);
      socket.off('escrow:updated', handleSync);
      socket.off('trade:updated', handleSync);
      socket.off('dispute:updated', handleSync);
      socket.off('wallet:updated', handleSync);
      socket.off('product:updated', handleSync);
      socket.off('polepole:updated', handleSync);
    };
  }, [profile?.uid, isAdmin, myShopIds, myProvider?.uid, queryClient, recordSyncEvent, setSocketConnected]);

  // Public catalog listeners (Categories, Shops, Products, Escrow Funds, Reviews, Monetary State)
  useEffect(() => {
    const unsubCats = onSnapshot(
      query(collection(db, 'categories'), where('active', '==', true), limit(40)),
      (snap) => {
        if (!snap.empty) {
          setCategories(snap.docs.map((d) => d.data() as Category));
        }
      },
      (err) => handleFirestoreError(err, OperationType.LIST, 'categories')
    );

    let shopsLoaded = false;
    let productsLoaded = false;
    const markLoaded = () => {
      if (shopsLoaded && productsLoaded) setCatalogLoading(false);
    };

    const unsubShops = onSnapshot(
      query(collection(db, 'shops'), where('status', '==', 'ACTIVE'), limit(100)),
      (snap) => {
        setPublicShops(snap.docs.map((d) => d.data() as Shop));
        shopsLoaded = true;
        markLoaded();
      },
      (err) => {
        shopsLoaded = true;
        markLoaded();
        handleFirestoreError(err, OperationType.LIST, 'shops');
      }
    );

    const unsubProducts = onSnapshot(
      query(collection(db, 'products'), where('status', 'in', ['ACTIVE', 'OUT_OF_STOCK']), limit(150)),
      (snap) => {
        setPublicProducts(snap.docs.map((d) => d.data() as Product));
        productsLoaded = true;
        markLoaded();
      },
      (err) => {
        productsLoaded = true;
        markLoaded();
        handleFirestoreError(err, OperationType.LIST, 'products');
      }
    );

    const unsubActiveProviders = onSnapshot(
      query(collection(db, 'escrowProviders'), where('status', '==', 'ACTIVE'), limit(100)),
      (snap) => {
        setActiveProviders(snap.docs.map((d) => d.data() as EscrowProvider));
      },
      (err) => handleFirestoreError(err, OperationType.LIST, 'escrowProviders')
    );

    const unsubFunds = onSnapshot(
      query(collection(db, 'escrowFunds'), where('status', 'in', ['ACTIVE', 'PAUSED']), limit(100)),
      (snap) => {
        setFunds(snap.docs.map((d) => d.data() as EscrowFund));
      },
      (err) => handleFirestoreError(err, OperationType.LIST, 'escrowFunds')
    );

    const unsubReviews = onSnapshot(
      query(collection(db, 'reviews'), where('rating', '>=', 1), limit(100)),
      (snap) => {
        setReviews(snap.docs.map((d) => d.data() as ReviewItem));
      },
      (err) => handleFirestoreError(err, OperationType.LIST, 'reviews')
    );

    const unsubMon = onSnapshot(
      doc(db, 'platformMonetaryState', 'global'),
      (snap) => {
        if (snap.exists()) setMonetary(snap.data() as PlatformMonetaryState);
      },
      (err) => handleFirestoreError(err, OperationType.GET, 'platformMonetaryState/global')
    );

    return () => {
      unsubCats();
      unsubShops();
      unsubProducts();
      unsubActiveProviders();
      unsubFunds();
      unsubReviews();
      unsubMon();
    };
  }, []);

  // Authenticated user-scoped listeners
  useEffect(() => {
    if (!authReady || !firebaseUser) {
      setOrders([]);
      setDisputes([]);
      setEscrowTxs([]);
      setMyProvider(null);
      setMyProviderApp(null);
      setAllProviders([]);
      setCollateralHistory([]);
      setLedgerTxs([]);
      setAuditLogs([]);
      setCapFundTransfers([]);
      setNotifications([]);
      setWishlist([]);
      setOwnerShops([]);
      setOwnerProducts([]);
      setAdminShops([]);
      setAdminProducts([]);
      setAllUsers([]);
      return;
    }

    const uid = firebaseUser.uid;
    const unsubs: (() => void)[] = [];

    // Owner-scoped shops and products (so DRAFT / HIDDEN / newly created items appear immediately)
    unsubs.push(
      onSnapshot(
        query(collection(db, 'shops'), where('ownerUid', '==', uid), limit(10)),
        (snap) => {
          setOwnerShops(snap.docs.map((d) => d.data() as Shop));
        },
        (err) => handleFirestoreError(err, OperationType.LIST, 'shops')
      )
    );

    unsubs.push(
      onSnapshot(
        query(collection(db, 'products'), where('ownerUid', '==', uid), limit(120)),
        (snap) => {
          setOwnerProducts(snap.docs.map((d) => d.data() as Product));
        },
        (err) => handleFirestoreError(err, OperationType.LIST, 'products')
      )
    );

    unsubs.push(
      onSnapshot(
        doc(db, 'users', uid),
        (snap) => {
          if (snap.exists()) setProfile(snap.data() as UserProfile);
        },
        (err) => handleFirestoreError(err, OperationType.GET, `users/${uid}`)
      )
    );

    unsubs.push(
      onSnapshot(
        doc(db, 'wallets', uid),
        (snap) => {
          if (snap.exists()) setWallet(snap.data() as Wallet);
        },
        (err) => handleFirestoreError(err, OperationType.GET, `wallets/${uid}`)
      )
    );

    unsubs.push(
      onSnapshot(
        doc(db, 'escrowProviders', uid),
        (snap) => {
          setMyProvider(snap.exists() ? (snap.data() as EscrowProvider) : null);
        },
        (err) => handleFirestoreError(err, OperationType.GET, `escrowProviders/${uid}`)
      )
    );

    unsubs.push(
      onSnapshot(
        doc(db, 'providerApplications', uid),
        (snap) => {
          setMyProviderApp(snap.exists() ? (snap.data() as ProviderApplication) : null);
        },
        (err) => handleFirestoreError(err, OperationType.GET, `providerApplications/${uid}`)
      )
    );

    if (isAdmin) {
      unsubs.push(
        onSnapshot(
          query(collection(db, 'shops'), limit(200)),
          (snap) => setAdminShops(snap.docs.map((d) => d.data() as Shop)),
          (err) => handleFirestoreError(err, OperationType.LIST, 'shops')
        )
      );
      unsubs.push(
        onSnapshot(
          query(collection(db, 'products'), limit(300)),
          (snap) => setAdminProducts(snap.docs.map((d) => d.data() as Product)),
          (err) => handleFirestoreError(err, OperationType.LIST, 'products')
        )
      );
      unsubs.push(
        onSnapshot(
          query(collection(db, 'users'), limit(200)),
          (snap) => setAllUsers(snap.docs.map((d) => d.data() as UserProfile)),
          (err) => handleFirestoreError(err, OperationType.LIST, 'users')
        )
      );
      unsubs.push(
        onSnapshot(
          query(collection(db, 'orders'), limit(120)),
          (snap) => setOrders(snap.docs.map((d) => d.data() as Order)),
          (err) => handleFirestoreError(err, OperationType.LIST, 'orders')
        )
      );
      unsubs.push(
        onSnapshot(
          query(collection(db, 'disputes'), limit(120)),
          (snap) => setDisputes(snap.docs.map((d) => d.data() as DisputeCase)),
          (err) => handleFirestoreError(err, OperationType.LIST, 'disputes')
        )
      );
      unsubs.push(
        onSnapshot(
          query(collection(db, 'escrowTransactions'), limit(120)),
          (snap) => setEscrowTxs(snap.docs.map((d) => d.data() as EscrowTransaction)),
          (err) => handleFirestoreError(err, OperationType.LIST, 'escrowTransactions')
        )
      );
      unsubs.push(
        onSnapshot(
          query(collection(db, 'escrowProviders'), limit(50)),
          (snap) => setAllProviders(snap.docs.map((d) => d.data() as EscrowProvider)),
          (err) => handleFirestoreError(err, OperationType.LIST, 'escrowProviders')
        )
      );
      unsubs.push(
        onSnapshot(
          query(collection(db, 'auditLogs'), orderBy('createdAt', 'desc'), limit(100)),
          (snap) => setAuditLogs(snap.docs.map((d) => d.data() as AuditLog)),
          (err) => handleFirestoreError(err, OperationType.LIST, 'auditLogs')
        )
      );
      unsubs.push(
        onSnapshot(
          query(collection(db, 'capFundTransfers'), orderBy('createdAt', 'desc'), limit(100)),
          (snap) => setCapFundTransfers(snap.docs.map((d) => d.data() as CapFundTransfer)),
          (err) => handleFirestoreError(err, OperationType.LIST, 'capFundTransfers')
        )
      );
    } else {
      let buyerOrders: Order[] = [];
      let sellerOrders: Order[] = [];
      const syncOrders = () => {
        const merged = new Map<string, Order>();
        buyerOrders.forEach((o) => merged.set(o.id, o));
        sellerOrders.forEach((o) => merged.set(o.id, o));
        setOrders(Array.from(merged.values()));
      };

      unsubs.push(
        onSnapshot(
          query(collection(db, 'orders'), where('buyerUid', '==', uid), limit(60)),
          (snap) => {
            buyerOrders = snap.docs.map((d) => d.data() as Order);
            syncOrders();
          },
          (err) => handleFirestoreError(err, OperationType.LIST, 'orders')
        )
      );
      unsubs.push(
        onSnapshot(
          query(collection(db, 'orders'), where('sellerUid', '==', uid), limit(60)),
          (snap) => {
            sellerOrders = snap.docs.map((d) => d.data() as Order);
            syncOrders();
          },
          (err) => handleFirestoreError(err, OperationType.LIST, 'orders')
        )
      );

      let buyerDisputes: DisputeCase[] = [];
      let sellerDisputes: DisputeCase[] = [];
      const syncDisputes = () => {
        const merged = new Map<string, DisputeCase>();
        buyerDisputes.forEach((d) => merged.set(d.id, d));
        sellerDisputes.forEach((d) => merged.set(d.id, d));
        setDisputes(Array.from(merged.values()));
      };

      unsubs.push(
        onSnapshot(
          query(collection(db, 'disputes'), where('buyerUid', '==', uid), limit(60)),
          (snap) => {
            buyerDisputes = snap.docs.map((d) => d.data() as DisputeCase);
            syncDisputes();
          },
          (err) => handleFirestoreError(err, OperationType.LIST, 'disputes')
        )
      );
      unsubs.push(
        onSnapshot(
          query(collection(db, 'disputes'), where('sellerUid', '==', uid), limit(60)),
          (snap) => {
            sellerDisputes = snap.docs.map((d) => d.data() as DisputeCase);
            syncDisputes();
          },
          (err) => handleFirestoreError(err, OperationType.LIST, 'disputes')
        )
      );

      let uTxs: EscrowTransaction[] = [];
      let pTxs: EscrowTransaction[] = [];
      const syncEtx = () => {
        const merged = new Map<string, EscrowTransaction>();
        uTxs.forEach((t) => merged.set(t.id, t));
        pTxs.forEach((t) => merged.set(t.id, t));
        setEscrowTxs(Array.from(merged.values()));
      };
      unsubs.push(
        onSnapshot(
          query(collection(db, 'escrowTransactions'), where('userUid', '==', uid), limit(60)),
          (snap) => {
            uTxs = snap.docs.map((d) => d.data() as EscrowTransaction);
            syncEtx();
          },
          (err) => handleFirestoreError(err, OperationType.LIST, 'escrowTransactions')
        )
      );
      unsubs.push(
        onSnapshot(
          query(collection(db, 'escrowTransactions'), where('providerUid', '==', uid), limit(60)),
          (snap) => {
            pTxs = snap.docs.map((d) => d.data() as EscrowTransaction);
            syncEtx();
          },
          (err) => handleFirestoreError(err, OperationType.LIST, 'escrowTransactions')
        )
      );
    }

    unsubs.push(
      onSnapshot(
        query(collection(db, 'collateralHistory'), where('providerUid', '==', uid), limit(50)),
        (snap) => setCollateralHistory(snap.docs.map((d) => d.data() as CollateralHistory)),
        (err) => handleFirestoreError(err, OperationType.LIST, 'collateralHistory')
      )
    );

    unsubs.push(
      onSnapshot(
        query(
          collection(db, 'ledgerTransactions'),
          where('currency', '==', 'KSH'),
          orderBy('createdAt', 'desc'),
          limit(100)
        ),
        (snap) => setLedgerTxs(snap.docs.map((d) => d.data() as LedgerTransaction)),
        (err) => handleFirestoreError(err, OperationType.LIST, 'ledgerTransactions')
      )
    );

    unsubs.push(
      onSnapshot(
        query(collection(db, 'notifications'), where('recipientUid', '==', uid), limit(40)),
        (snap) => setNotifications(snap.docs.map((d) => d.data() as NotificationItem)),
        (err) => handleFirestoreError(err, OperationType.LIST, 'notifications')
      )
    );

    unsubs.push(
      onSnapshot(
        query(collection(db, 'wishlists'), where('uid', '==', uid), limit(50)),
        (snap) => setWishlist(snap.docs.map((d) => d.data() as WishlistItem)),
        (err) => handleFirestoreError(err, OperationType.LIST, 'wishlists')
      )
    );

    return () => unsubs.forEach((u) => u());
  }, [authReady, firebaseUser, isAdmin]);

  const unreadCount = useMemo(() => notifications.filter((n) => !n.read).length, [notifications]);

  const navigate = (next: ActiveRoute) => {
    setSelectedProduct(null);
    if (next !== 'market') setSelectedShopId(null);
    setRoute(next);
  };

  const handleSignOut = async () => {
    await signOut(auth);
    toast.success('Signed out');
    navigate('market');
  };

  return (
    <ErrorBoundary>
      <Toaster position="top-right" richColors />
      <div className="min-h-screen flex flex-col bg-[#F8F9FA] text-slate-900">
        {/* Strict 3-Zone Top Bar Contract */}
        <header className="sticky top-0 z-40 bg-white border-b border-slate-200">
          <div className="max-w-7xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-8">
            {/* Zone 1: Single-line brand wordmark */}
            <button
              type="button"
              onClick={() => navigate('market')}
              className="text-lg font-display font-bold tracking-tight text-slate-900 whitespace-nowrap shrink-0"
            >
              Malipo Market
            </button>

            {/* Zone 2: 5 concise single-line nav links */}
            <nav className="hidden md:flex items-center gap-6 text-sm font-medium text-slate-600">
              {(
                [
                  ['market', 'Market'],
                  ['orders', 'Orders'],
                  ['escrow', 'Escrow'],
                  ['wallet', 'Wallet'],
                  ['explorer', 'Explorer'],
                ] as [ActiveRoute, string][]
              ).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => navigate(key)}
                  className={`py-1 transition-colors whitespace-nowrap shrink-0 ${
                    route === key && !selectedProduct
                      ? 'text-slate-900 border-b-2 border-emerald-700'
                      : 'hover:text-slate-900'
                  }`}
                >
                  {label}
                </button>
              ))}
            </nav>

            {/* Zone 3: 1 primary action */}
            <div className="shrink-0">
              {profile ? (
                <button
                  type="button"
                  onClick={() => navigate('profile')}
                  className="px-4 py-2 text-xs font-medium text-white bg-slate-900 rounded-lg hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0 font-mono-num"
                >
                  {formatKsh(wallet?.availableKsh || 0)}
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => setAuthModalOpen(true)}
                  className="px-4 py-2 text-xs font-medium text-white bg-emerald-700 rounded-lg hover:bg-emerald-800 transition-colors whitespace-nowrap shrink-0"
                >
                  Sign In
                </button>
              )}
            </div>
          </div>

          {/* Secondary Workspace Toolbar (Mobile nav + Seller, Treasury/Admin, Account links) */}
          <div className="border-t border-slate-100 bg-slate-50/80">
            <div className="max-w-7xl mx-auto px-4 sm:px-6 h-10 flex items-center justify-between gap-4 overflow-x-auto text-xs">
              <div className="flex items-center gap-4">
                <button
                  type="button"
                  onClick={() => navigate('market')}
                  className="md:hidden font-medium text-slate-700 whitespace-nowrap shrink-0"
                >
                  Market
                </button>
                <button
                  type="button"
                  onClick={() => navigate('orders')}
                  className="md:hidden font-medium text-slate-700 whitespace-nowrap shrink-0"
                >
                  Orders
                </button>
                <button
                  type="button"
                  onClick={() => navigate('escrow')}
                  className="md:hidden font-medium text-slate-700 whitespace-nowrap shrink-0"
                >
                  Escrow
                </button>
                <button
                  type="button"
                  onClick={() => navigate('wallet')}
                  className="md:hidden font-medium text-slate-700 whitespace-nowrap shrink-0"
                >
                  Wallet
                </button>
                <button
                  type="button"
                  onClick={() => navigate('explorer')}
                  className="md:hidden font-medium text-slate-700 whitespace-nowrap shrink-0"
                >
                  Explorer
                </button>
                <button
                  type="button"
                  onClick={() => navigate('seller')}
                  className={`font-medium whitespace-nowrap shrink-0 ${
                    route === 'seller' ? 'text-emerald-700' : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Seller Hub
                </button>
                <button
                  type="button"
                  onClick={() => navigate('treasury')}
                  className={`font-medium whitespace-nowrap shrink-0 ${
                    route === 'treasury' ? 'text-emerald-700' : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {isAdmin ? 'Treasury & Admin' : 'Treasury'}
                </button>
                <button
                  type="button"
                  onClick={() => navigate('profile')}
                  className={`font-medium whitespace-nowrap shrink-0 ${
                    route === 'profile' ? 'text-emerald-700' : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Account{unreadCount > 0 ? ` (${unreadCount})` : ''}
                </button>
              </div>
              {profile && (
                <span className="hidden sm:inline font-mono-num text-slate-500 whitespace-nowrap shrink-0">
                  {profile.userId} · {profile.fullName}
                </span>
              )}
            </div>
          </div>
        </header>

        <main className="flex-1 max-w-7xl w-full mx-auto px-4 sm:px-6 py-8">
          {selectedProduct ? (
            <ProductDetailView
              product={selectedProduct}
              shop={shops.find((s) => s.id === selectedProduct.shopId)}
              reviews={reviews}
              relatedProducts={products.filter(
                (p) =>
                  p.id !== selectedProduct.id &&
                  ['ACTIVE', 'OUT_OF_STOCK'].includes(p.status)
              )}
              isWishlisted={wishlist.some((w) => w.productId === selectedProduct.id)}
              profile={profile}
              onBack={() => setSelectedProduct(null)}
              onSelectProduct={(p) => setSelectedProduct(p)}
              onOpenShop={(shopId) => {
                setSelectedProduct(null);
                setSelectedShopId(shopId);
                setRoute('market');
              }}
              onBuyPolePole={(p, mode) => setBuyModalState({ product: p, mode })}
              onRequireAuth={() => setAuthModalOpen(true)}
            />
          ) : route === 'market' ? (
            <MarketView
              products={products}
              shops={shops}
              categories={categories}
              profile={profile}
              orders={orders}
              disputes={disputes}
              loading={catalogLoading}
              selectedShopId={selectedShopId}
              onSelectShop={(id) => setSelectedShopId(id)}
              onSelectProduct={(p) => setSelectedProduct(p)}
              onBuyPolePole={(p, mode) => setBuyModalState({ product: p, mode })}
              onOpenSellerHub={() => navigate('seller')}
              onRequireAuth={() => setAuthModalOpen(true)}
              onShopCreated={handleShopCreated}
              onOptimisticProductAdd={handleOptimisticProductAdd}
              onOptimisticProductUpdate={handleOptimisticProductUpdate}
              onOptimisticProductDelete={handleOptimisticProductDelete}
            />
          ) : route === 'orders' ? (
            <OrdersEscrowView
              orders={orders}
              disputes={disputes}
              profile={profile}
              wallet={wallet}
              isAdmin={isAdmin}
              onRequireAuth={() => setAuthModalOpen(true)}
            />
          ) : route === 'escrow' ? (
            <FloatlinkEscrowView
              activeProviders={activeProviders}
              funds={funds}
              myProvider={myProvider}
              myProviderApp={myProviderApp}
              escrowTxs={escrowTxs}
              collateralHistory={collateralHistory}
              profile={profile}
              wallet={wallet}
              onRequireAuth={() => setAuthModalOpen(true)}
            />
          ) : route === 'wallet' ? (
            <WalletView
              profile={profile}
              wallet={wallet}
              transactions={ledgerTxs}
              onRequireAuth={() => setAuthModalOpen(true)}
              onOpenEscrow={() => navigate('escrow')}
            />
          ) : route === 'explorer' ? (
            <ExplorerView
              transactions={ledgerTxs}
              signedIn={Boolean(profile)}
              onRequireAuth={() => setAuthModalOpen(true)}
            />
          ) : route === 'seller' ? (
            <SellerHubView
              profile={profile}
              shops={shops}
              products={products}
              orders={orders}
              disputes={disputes}
              categories={categories}
              onRequireAuth={() => setAuthModalOpen(true)}
              onShopCreated={handleShopCreated}
              onOptimisticProductUpdate={handleOptimisticProductUpdate}
              onOptimisticProductDelete={handleOptimisticProductDelete}
            />
          ) : route === 'treasury' ? (
            <TreasuryAdminView
              isAdmin={isAdmin}
              profile={profile}
              monetary={monetary}
              providers={allProviders}
              allShops={isAdmin ? adminShops : []}
              allProducts={isAdmin ? adminProducts : []}
              allUsers={isAdmin ? allUsers : []}
              orders={orders}
              disputes={disputes}
              escrowTxs={escrowTxs}
              transactions={ledgerTxs}
              auditLogs={auditLogs}
              capFundTransfers={isAdmin ? capFundTransfers : []}
              usersCount={allUsers.length || (profile ? 1 : 0)}
              productsCount={
                (isAdmin ? adminProducts : products).filter((p) => p.status !== 'REMOVED').length
              }
            />
          ) : (
            <ProfileNotificationsView
              profile={profile}
              notifications={notifications}
              wishlist={wishlist}
              products={products.filter((p) => p.status !== 'REMOVED')}
              onSelectProduct={(p) => setSelectedProduct(p)}
              onSignOut={handleSignOut}
              onRequireAuth={() => setAuthModalOpen(true)}
            />
          )}
        </main>

        <footer className="border-t border-slate-200 bg-white mt-12">
          <div className="max-w-7xl mx-auto px-4 sm:px-6 py-6 flex flex-col sm:flex-row items-center justify-between gap-4 text-xs text-slate-500">
            <p>Malipo Market · Lipa Pole Pole. Shop with Confidence. Centralized KSH Platform.</p>
            <p className="font-mono-num">Monetary Cap: KSH 1,000,000,000,000 · FloatLink Escrow Enabled</p>
          </div>
        </footer>
      </div>

      <AuthModal open={authModalOpen} onClose={() => setAuthModalOpen(false)} />

      <LipaPolePoleModal
        product={buyModalState?.product || null}
        initialMode={buyModalState?.mode}
        profile={profile}
        wallet={wallet}
        onClose={() => setBuyModalState(null)}
        onSuccess={() => {
          setBuyModalState(null);
          navigate('orders');
        }}
        onRequireAuth={() => {
          setBuyModalState(null);
          setAuthModalOpen(true);
        }}
      />
    </ErrorBoundary>
  );
}
