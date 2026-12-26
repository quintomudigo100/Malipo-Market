import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useInfiniteQuery } from '@tanstack/react-query';
import Fuse from 'fuse.js';
import Skeleton from 'react-loading-skeleton';
import {
  Search,
  MapPin,
  Star,
  Store,
  ArrowLeft,
  ChevronDown,
  ChevronUp,
  Package,
} from 'lucide-react';
import { formatKsh } from '../lib/money';
import { HERO_BANNER_IMAGE, KENYA_COUNTIES } from '../data/kenyaCatalog';
import { MarketShopDashboard } from './MarketShopDashboard';
import type { Category, DisputeCase, Order, Product, Shop, UserProfile } from '../types/malipo';

const PAGE_SIZE = 12;

interface Props {
  products: Product[];
  shops: Shop[];
  categories: Category[];
  profile: UserProfile | null;
  orders: Order[];
  disputes: DisputeCase[];
  loading?: boolean;
  selectedShopId: string | null;
  onSelectShop: (shopId: string | null) => void;
  onSelectProduct: (p: Product) => void;
  onBuyPolePole: (p: Product, mode: 'LIPA_POLE_POLE' | 'BUY_NOW') => void;
  onOpenSellerHub: () => void;
  onRequireAuth: () => void;
  onShopCreated?: (shop: Shop) => void;
  onOptimisticProductAdd?: (product: Product) => void;
  onOptimisticProductUpdate?: (productId: string, patch: Partial<Product>) => void;
  onOptimisticProductDelete?: (productId: string) => void;
}

export const MarketView: React.FC<Props> = ({
  products,
  shops,
  categories,
  profile,
  orders,
  disputes,
  loading = false,
  selectedShopId,
  onSelectShop,
  onSelectProduct,
  onBuyPolePole,
  onOpenSellerHub,
  onRequireAuth,
  onShopCreated,
  onOptimisticProductAdd,
  onOptimisticProductUpdate,
  onOptimisticProductDelete,
}) => {
  const [queryText, setQueryText] = useState('');
  const [selectedCategory, setSelectedCategory] = useState<string>('ALL');
  const [selectedCounty, setSelectedCounty] = useState<string>('ALL');
  const [sortBy, setSortBy] = useState<'newest' | 'price_asc' | 'price_desc' | 'rating'>('newest');
  const [lipaOnly, setLipaOnly] = useState(false);
  const [shopPanelExpanded, setShopPanelExpanded] = useState(false);
  const sentinelRef = useRef<HTMLDivElement>(null);
  const shopSectionRef = useRef<HTMLElement>(null);

  const myShop = useMemo(
    () => (profile ? shops.find((s) => s.ownerUid === profile.uid) || null : null),
    [profile, shops]
  );

  // Only show genuine ACTIVE shops publicly
  const publicShops = useMemo(
    () => shops.filter((s) => s.status === 'ACTIVE'),
    [shops]
  );

  const activeShop = useMemo(
    () => (selectedShopId ? shops.find((s) => s.id === selectedShopId) || null : null),
    [shops, selectedShopId]
  );

  // Strictly public catalog products only (never DRAFT / HIDDEN / SUSPENDED / REMOVED)
  const publicProducts = useMemo(
    () =>
      products.filter(
        (p) =>
          p.status !== 'DRAFT' &&
          p.status !== 'HIDDEN' &&
          p.status !== 'SUSPENDED' &&
          p.status !== 'REMOVED'
      ),
    [products]
  );

  const fuse = useMemo(
    () =>
      new Fuse(publicProducts, {
        keys: ['name', 'description', 'shopName', 'county', 'category', 'brand'],
        threshold: 0.35,
        ignoreLocation: true,
      }),
    [publicProducts]
  );

  const filteredProducts = useMemo(() => {
    const q = queryText.trim();
    const baseList = q ? fuse.search(q).map((res) => res.item) : publicProducts;

    const list = baseList.filter((p) => {
      if (activeShop && p.shopId !== activeShop.id) return false;
      if (selectedCategory !== 'ALL' && p.category !== selectedCategory) return false;
      if (selectedCounty !== 'ALL' && p.county !== selectedCounty) return false;
      if (lipaOnly && p.lipaPolePoleEnabled === false) return false;
      return true;
    });

    return [...list].sort((a, b) => {
      if (sortBy === 'price_asc') return a.priceKsh - b.priceKsh;
      if (sortBy === 'price_desc') return b.priceKsh - a.priceKsh;
      if (sortBy === 'rating') return (b.rating || 0) - (a.rating || 0);
      return String(b.createdAt || '').localeCompare(String(a.createdAt || ''));
    });
  }, [publicProducts, fuse, activeShop, selectedCategory, selectedCounty, lipaOnly, queryText, sortBy]);

  const matchingShops = useMemo(() => {
    const q = queryText.trim().toLowerCase();
    if (!q) return publicShops;
    return publicShops.filter(
      (s) =>
        s.name.toLowerCase().includes(q) ||
        (s.description || '').toLowerCase().includes(q) ||
        (s.county || '').toLowerCase().includes(q) ||
        (s.town || '').toLowerCase().includes(q) ||
        (s.shopCategory || '').toLowerCase().includes(q)
    );
  }, [publicShops, queryText]);

  const filterSignature = `${selectedShopId || 'ALL'}-${selectedCategory}-${selectedCounty}-${sortBy}-${lipaOnly}-${queryText.trim()}-${filteredProducts.length}`;

  const {
    data: pagedData,
    fetchNextPage,
    hasNextPage,
    isFetchingNextPage,
  } = useInfiniteQuery({
    queryKey: ['market-catalog', filterSignature],
    initialPageParam: 0,
    queryFn: async ({ pageParam }) => {
      const start = pageParam * PAGE_SIZE;
      const items = filteredProducts.slice(start, start + PAGE_SIZE);
      return {
        items,
        nextPage: start + PAGE_SIZE < filteredProducts.length ? pageParam + 1 : undefined,
      };
    },
    getNextPageParam: (lastPage) => lastPage.nextPage,
  });

  const visibleProducts = useMemo(
    () => (pagedData ? pagedData.pages.flatMap((page) => page.items) : filteredProducts.slice(0, PAGE_SIZE)),
    [pagedData, filteredProducts]
  );

  useEffect(() => {
    const el = sentinelRef.current;
    if (!el || !hasNextPage) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries[0]?.isIntersecting && hasNextPage && !isFetchingNextPage) {
          void fetchNextPage();
        }
      },
      { rootMargin: '200px' }
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [hasNextPage, isFetchingNextPage, fetchNextPage]);

  const handleCreateShopCta = () => {
    if (!profile) {
      onRequireAuth();
      return;
    }
    setShopPanelExpanded(true);
    setTimeout(() => {
      shopSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }, 60);
  };

  if (activeShop) {
    return (
      <div className="space-y-8">
        <button
          type="button"
          onClick={() => onSelectShop(null)}
          className="inline-flex items-center gap-2 text-sm font-medium text-slate-600 hover:text-slate-900"
        >
          <ArrowLeft className="w-4 h-4" />
          <span>Back to Malipo Market</span>
        </button>

        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="h-52 bg-slate-900 relative">
            {activeShop.bannerUrl ? (
              <img
                src={activeShop.bannerUrl}
                alt={activeShop.name}
                loading="lazy"
                referrerPolicy="no-referrer"
                className="w-full h-full object-cover"
              />
            ) : (
              <div className="w-full h-full bg-linear-to-br from-emerald-900 via-slate-900 to-slate-800 flex items-center justify-center">
                <Store className="w-12 h-12 text-white/30" />
              </div>
            )}
            <div className="absolute inset-0 bg-linear-to-t from-slate-900/80 via-slate-900/30 to-transparent" />
            <div className="absolute bottom-5 left-6 right-6 text-white">
              <p className="text-xs text-slate-200">
                {activeShop.county} · {activeShop.town} · {activeShop.businessHours}
              </p>
              <h1 className="mt-1 text-2xl sm:text-3xl font-semibold">{activeShop.name}</h1>
            </div>
          </div>
          <div className="p-6 grid grid-cols-1 md:grid-cols-3 gap-6 text-sm">
            <div className="md:col-span-2 space-y-2">
              <p className="text-slate-600 leading-relaxed">
                {activeShop.description || 'Registered merchant storefront on Malipo Market.'}
              </p>
              {activeShop.deliveryOptions?.length ? (
                <p className="text-xs text-slate-500">
                  <strong className="text-slate-800">Delivery:</strong> {activeShop.deliveryOptions.join(' · ')}
                </p>
              ) : null}
              {activeShop.paymentOptions?.length ? (
                <p className="text-xs text-slate-500">
                  <strong className="text-slate-800">Payments:</strong> {activeShop.paymentOptions.join(' · ')}
                </p>
              ) : null}
            </div>
            <div className="space-y-1.5 text-xs text-slate-600 border-t md:border-t-0 md:border-l border-slate-100 pt-4 md:pt-0 md:pl-6">
              <p><strong className="text-slate-900">Address:</strong> {activeShop.address}</p>
              <p><strong className="text-slate-900">Phone:</strong> {activeShop.phone || 'Verified'}</p>
              <p><strong className="text-slate-900">Email:</strong> {activeShop.email || 'Contact via platform'}</p>
              <p><strong className="text-slate-900">Rating:</strong> {(activeShop.rating || 5.0).toFixed(1)} / 5 ({activeShop.reviewCount || 0} reviews)</p>
            </div>
          </div>
        </div>

        {filteredProducts.length === 0 ? (
          <div className="bg-white border border-slate-200 rounded-xl p-10 text-center">
            <Package className="w-8 h-8 text-slate-300 mx-auto" />
            <p className="mt-3 text-base font-medium text-slate-900">
              No products listed in this shop yet
            </p>
            <p className="mt-1 text-sm text-slate-500">
              Check back soon as {activeShop.name} publishes new inventory.
            </p>
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
            {filteredProducts.map((product) => (
              <ProductCard
                key={product.id}
                product={product}
                onSelect={onSelectProduct}
                onBuyPolePole={onBuyPolePole}
                onSelectShop={onSelectShop}
              />
            ))}
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="space-y-10">
      {/* Section 1: User-Driven Marketplace Hero */}
      <section className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-stretch bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="lg:col-span-6 p-8 sm:p-10 flex flex-col justify-between">
          <div>
            <p className="text-xs font-medium text-emerald-700">
              Independent Kenyan Sellers · Escrowed KSH Payments
            </p>
            <h1 className="mt-3 text-3xl sm:text-5xl font-semibold tracking-tight text-slate-900 text-balance">
              Lipa Pole Pole. Shop with Confidence.
            </h1>
            <p className="mt-4 text-base text-slate-600 leading-relaxed max-w-xl">
              Discover authentic products listed directly by independent Kenyan sellers across every county. Open your own storefront in minutes, upload your real inventory, and trade securely through Malipo Escrow.
            </p>
          </div>

          <div className="mt-8 flex flex-wrap items-center gap-3">
            <button
              type="button"
              onClick={handleCreateShopCta}
              className="px-5 py-2.5 bg-emerald-700 text-white text-sm font-medium rounded-lg hover:bg-emerald-800 transition-colors whitespace-nowrap shrink-0"
            >
              {myShop ? 'Manage My Shop' : 'Create Your Shop'}
            </button>
            <button
              type="button"
              onClick={() => (profile ? onOpenSellerHub() : onRequireAuth())}
              className="px-5 py-2.5 bg-white text-slate-900 border border-slate-200 text-sm font-medium rounded-lg hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0"
            >
              Start Selling
            </button>
          </div>
        </div>

        <div className="lg:col-span-6 min-h-72 lg:min-h-96 bg-slate-100">
          <img
            src={HERO_BANNER_IMAGE}
            alt="Malipo Market multi-vendor Kenyan marketplace"
            referrerPolicy="no-referrer"
            className="w-full h-full object-cover"
          />
        </div>
      </section>

      {/* Signed-In User Shop Creation / Existing Shop Management Panel */}
      {profile && (
        <section ref={shopSectionRef} className="space-y-3 scroll-mt-24">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-lg font-semibold text-slate-900">
                {myShop ? 'My Shop Management' : 'Launch Your Own Storefront'}
              </h2>
              <p className="text-xs text-slate-500">
                {myShop
                  ? 'Manage listings, drafts, shop details, inventory, and active Pay Polepole protections'
                  : 'Create your verified shop in minutes and start uploading real product listings'}
              </p>
            </div>
            <button
              type="button"
              onClick={() => setShopPanelExpanded((v) => !v)}
              className="px-3 py-1.5 text-xs font-medium text-slate-700 border border-slate-200 bg-white rounded-lg hover:bg-slate-50 inline-flex items-center gap-1 whitespace-nowrap shrink-0"
            >
              {shopPanelExpanded ? (
                <>
                  <ChevronUp className="w-3.5 h-3.5" />
                  Collapse
                </>
              ) : (
                <>
                  <ChevronDown className="w-3.5 h-3.5" />
                  {myShop ? 'Open Shop Dashboard' : 'Create Your Shop'}
                </>
              )}
            </button>
          </div>

          {shopPanelExpanded && (
            <MarketShopDashboard
              profile={profile}
              myShop={myShop}
              products={products}
              orders={orders}
              disputes={disputes}
              categories={categories}
              onShopCreated={onShopCreated}
              onOptimisticProductAdd={onOptimisticProductAdd}
              onOptimisticProductUpdate={onOptimisticProductUpdate}
              onOptimisticProductDelete={onOptimisticProductDelete}
            />
          )}
        </section>
      )}

      {/* Section 2: Search, Categories & Recently Added Products */}
      <section id="catalog" className="space-y-6">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div>
            <h2 className="text-2xl font-semibold text-slate-900">Recently Added Products</h2>
            <p className="text-sm text-slate-500">
              {publicProducts.length === 0
                ? 'Listings uploaded by genuine registered sellers will appear here automatically'
                : `Showing ${visibleProducts.length} of ${filteredProducts.length} published listings in KSH`}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <div className="relative flex-1 sm:w-64">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={queryText}
                onChange={(e) => setQueryText(e.target.value)}
                placeholder="Search products and shops..."
                className="w-full pl-9 pr-3 py-2 text-sm bg-white border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-600"
              />
            </div>

            <select
              value={selectedCounty}
              onChange={(e) => setSelectedCounty(e.target.value)}
              className="px-3 py-2 text-sm bg-white border border-slate-200 rounded-lg"
            >
              <option value="ALL">All Counties</option>
              {KENYA_COUNTIES.map((c) => (
                <option key={c} value={c}>{c}</option>
              ))}
            </select>

            <select
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value as typeof sortBy)}
              className="px-3 py-2 text-sm bg-white border border-slate-200 rounded-lg"
            >
              <option value="newest">Recently Added</option>
              <option value="price_asc">Price: Low to High</option>
              <option value="price_desc">Price: High to Low</option>
              <option value="rating">Highest Rated</option>
            </select>

            <button
              type="button"
              onClick={() => setLipaOnly((v) => !v)}
              className={`px-3 py-2 text-xs font-medium rounded-lg border transition-colors whitespace-nowrap shrink-0 ${
                lipaOnly
                  ? 'bg-emerald-700 text-white border-emerald-700'
                  : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
              }`}
            >
              Lipa Pole Pole Eligible
            </button>
          </div>
        </div>

        {/* Product Categories */}
        <div className="flex items-center gap-2 overflow-x-auto pb-2">
          <button
            type="button"
            onClick={() => setSelectedCategory('ALL')}
            className={`px-3.5 py-1.5 text-xs font-medium rounded-lg whitespace-nowrap shrink-0 transition-colors ${
              selectedCategory === 'ALL'
                ? 'bg-slate-900 text-white'
                : 'bg-white border border-slate-200 text-slate-700 hover:bg-slate-50'
            }`}
          >
            All Categories
          </button>
          {categories.map((cat) => (
            <button
              key={cat.id}
              type="button"
              onClick={() => setSelectedCategory(cat.name)}
              className={`px-3.5 py-1.5 text-xs font-medium rounded-lg whitespace-nowrap shrink-0 transition-colors ${
                selectedCategory === cat.name
                  ? 'bg-slate-900 text-white'
                  : 'bg-white border border-slate-200 text-slate-700 hover:bg-slate-50'
              }`}
            >
              {cat.name}
            </button>
          ))}
        </div>

        {loading ? (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
            {Array.from({ length: 6 }).map((_, idx) => (
              <div key={idx} className="bg-white border border-slate-200 rounded-xl overflow-hidden p-4 space-y-3">
                <Skeleton height={180} />
                <Skeleton width="60%" height={16} />
                <Skeleton width="90%" height={20} />
                <Skeleton width="40%" height={16} />
              </div>
            ))}
          </div>
        ) : publicProducts.length === 0 ? (
          <div className="bg-white border border-slate-200 rounded-xl p-12 text-center">
            <Package className="w-10 h-10 text-emerald-700/70 mx-auto" />
            <p className="mt-4 text-lg font-semibold text-slate-900">
              No products available yet. Be the first seller to list your products on Malipo Market!
            </p>
            <p className="mt-2 text-sm text-slate-500 max-w-md mx-auto">
              Every product shown here is uploaded directly by real registered sellers. Open your shop and publish your first listing today.
            </p>
            <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
              <button
                type="button"
                onClick={handleCreateShopCta}
                className="px-5 py-2.5 bg-emerald-700 text-white text-sm font-medium rounded-lg hover:bg-emerald-800 transition-colors whitespace-nowrap"
              >
                Create Your Shop
              </button>
              <button
                type="button"
                onClick={() => (profile ? onOpenSellerHub() : onRequireAuth())}
                className="px-5 py-2.5 bg-white text-slate-900 border border-slate-200 text-sm font-medium rounded-lg hover:bg-slate-50 transition-colors whitespace-nowrap"
              >
                Start Selling
              </button>
            </div>
          </div>
        ) : filteredProducts.length === 0 ? (
          <div className="bg-white border border-slate-200 rounded-xl p-10 text-center">
            <p className="text-base font-medium text-slate-900">No matching products found</p>
            <p className="mt-1 text-sm text-slate-500">
              Try clearing your search, county, or category filter to browse all available seller listings.
            </p>
          </div>
        ) : (
          <>
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
              {visibleProducts.map((product) => (
                <ProductCard
                  key={product.id}
                  product={product}
                  onSelect={onSelectProduct}
                  onBuyPolePole={onBuyPolePole}
                  onSelectShop={onSelectShop}
                />
              ))}
            </div>

            {hasNextPage && (
              <div ref={sentinelRef} className="pt-4 flex justify-center">
                <button
                  type="button"
                  disabled={isFetchingNextPage}
                  onClick={() => void fetchNextPage()}
                  className="px-5 py-2.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50"
                >
                  {isFetchingNextPage ? 'Loading more products...' : 'Load More Products'}
                </button>
              </div>
            )}
          </>
        )}
      </section>

      {/* Section 3: Featured Shops (Genuine Registered Sellers Only) */}
      <section className="space-y-5 pt-4 border-t border-slate-200">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-2xl font-semibold text-slate-900">Featured Shops</h2>
            <p className="text-sm text-slate-500">
              Verified storefronts created by genuine registered sellers across Kenya
            </p>
          </div>
          {publicShops.length > 0 && (
            <button
              type="button"
              onClick={handleCreateShopCta}
              className="px-4 py-2 text-xs font-medium text-emerald-700 border border-emerald-200 bg-emerald-50/50 rounded-lg hover:bg-emerald-50 whitespace-nowrap"
            >
              {myShop ? 'Manage My Shop' : 'Create Your Shop'}
            </button>
          )}
        </div>

        {matchingShops.length === 0 ? (
          <div className="bg-white border border-slate-200 rounded-xl p-10 text-center">
            <Store className="w-9 h-9 text-slate-300 mx-auto" />
            <p className="mt-3 text-base font-semibold text-slate-900">
              {publicShops.length === 0
                ? 'No seller shops registered yet'
                : 'No shops match your search'}
            </p>
            <p className="mt-1 text-sm text-slate-500 max-w-md mx-auto">
              {publicShops.length === 0
                ? 'Create your shop to appear in Featured Shops and start selling directly to customers across Kenya.'
                : 'Try adjusting your search term to explore all registered storefronts.'}
            </p>
            {publicShops.length === 0 && (
              <button
                type="button"
                onClick={handleCreateShopCta}
                className="mt-5 px-5 py-2.5 bg-slate-900 text-white text-xs font-medium rounded-lg hover:bg-slate-800 whitespace-nowrap"
              >
                Create Your Shop
              </button>
            )}
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-5">
            {matchingShops.map((shop) => (
              <button
                key={shop.id}
                type="button"
                onClick={() => onSelectShop(shop.id)}
                className="text-left bg-white border border-slate-200 rounded-xl overflow-hidden hover:-translate-y-0.5 transition-transform flex flex-col"
              >
                <div className="aspect-16/9 bg-slate-100 flex items-center justify-center overflow-hidden">
                  {shop.logoUrl ? (
                    <img
                      src={shop.logoUrl}
                      alt={shop.name}
                      loading="lazy"
                      referrerPolicy="no-referrer"
                      className="w-full h-full object-cover"
                    />
                  ) : (
                    <div className="w-full h-full bg-linear-to-br from-emerald-50 to-slate-100 flex flex-col items-center justify-center text-emerald-800">
                      <span className="text-2xl font-semibold tracking-tight">
                        {shop.name.slice(0, 2).toUpperCase()}
                      </span>
                    </div>
                  )}
                </div>
                <div className="p-4 flex-1 flex flex-col justify-between">
                  <div>
                    <div className="flex items-center gap-1.5 text-xs text-slate-500">
                      <MapPin className="w-3.5 h-3.5 shrink-0" />
                      <span className="truncate">{shop.county} · {shop.town}</span>
                    </div>
                    <h3 className="mt-1 text-base font-semibold text-slate-900 truncate">{shop.name}</h3>
                    {shop.shopCategory && (
                      <p className="text-xs text-slate-500 mt-0.5 truncate">{shop.shopCategory}</p>
                    )}
                  </div>
                  <div className="mt-3 pt-3 border-t border-slate-100 flex items-center justify-between text-xs text-slate-600">
                    <span className="inline-flex items-center gap-1">
                      <Store className="w-3.5 h-3.5 text-emerald-700" />
                      Visit Shop
                    </span>
                    <span className="font-mono-num">{(shop.rating || 5.0).toFixed(1)} ★</span>
                  </div>
                </div>
              </button>
            ))}
          </div>
        )}
      </section>
    </div>
  );
};

interface CardProps {
  product: Product;
  onSelect: (p: Product) => void;
  onBuyPolePole: (p: Product, mode: 'LIPA_POLE_POLE' | 'BUY_NOW') => void;
  onSelectShop: (shopId: string) => void;
}

const ProductCard: React.FC<CardProps> = ({ product, onSelect, onBuyPolePole, onSelectShop }) => {
  const minDeposit = Math.round((product.priceKsh * (product.minDepositPercent || 20)) / 100);
  return (
    <div className="bg-white border border-slate-200 rounded-xl overflow-hidden flex flex-col hover:-translate-y-0.5 transition-transform">
      <button
        type="button"
        onClick={() => onSelect(product)}
        className="aspect-4/3 bg-slate-100 overflow-hidden text-left flex items-center justify-center"
      >
        {product.images?.[0] ? (
          <img
            src={product.images[0]}
            alt={product.name}
            loading="lazy"
            referrerPolicy="no-referrer"
            className="w-full h-full object-cover"
          />
        ) : (
          <div className="w-full h-full flex flex-col items-center justify-center text-slate-400 gap-2">
            <Package className="w-8 h-8" />
            <span className="text-xs px-4 text-center truncate max-w-full">{product.name}</span>
          </div>
        )}
      </button>

      <div className="p-5 flex-1 flex flex-col justify-between gap-4">
        <div>
          <div className="flex items-center gap-2 text-xs text-slate-500">
            <span>{product.category}</span>
            <span aria-hidden="true">·</span>
            <span>{product.county || 'Kenya'}</span>
            <span aria-hidden="true">·</span>
            <span className={product.quantity > 0 ? 'text-emerald-700' : 'text-red-600'}>
              {product.quantity > 0 ? `${product.quantity} left` : 'Out of stock'}
            </span>
          </div>

          <button
            type="button"
            onClick={() => onSelect(product)}
            className="mt-1.5 text-left text-base font-semibold text-slate-900 hover:text-emerald-800 line-clamp-2"
          >
            {product.name}
          </button>

          <div className="mt-1.5 flex items-center justify-between text-xs text-slate-500">
            <button
              type="button"
              onClick={() => onSelectShop(product.shopId)}
              className="hover:text-slate-900 truncate"
            >
              {product.shopName}
            </button>
            <span className="inline-flex items-center gap-1 shrink-0 font-mono-num">
              <Star className="w-3.5 h-3.5 fill-amber-500 text-amber-500" />
              {(product.rating || 5.0).toFixed(1)} ({product.reviewCount || 0})
            </span>
          </div>
        </div>

        <div className="pt-3 border-t border-slate-100 flex items-center justify-between gap-3">
          <div>
            <p className="text-base font-semibold font-mono-num text-slate-900">
              {formatKsh(product.priceKsh)}
            </p>
            <p className="text-[11px] text-slate-500 font-mono-num">
              From {formatKsh(minDeposit)} deposit
            </p>
          </div>
          <button
            type="button"
            disabled={product.quantity <= 0}
            onClick={() => onBuyPolePole(product, 'LIPA_POLE_POLE')}
            className="px-3.5 py-2 bg-emerald-700 text-white text-xs font-medium rounded-lg hover:bg-emerald-800 transition-colors whitespace-nowrap shrink-0 disabled:opacity-50"
          >
            Buy Pole Pole
          </button>
        </div>
      </div>
    </div>
  );
};
