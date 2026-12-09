import React, { useMemo, useState } from 'react';
import { Search, MapPin, Star, Store, ArrowLeft } from 'lucide-react';
import { formatKsh } from '../lib/money';
import { GENERATED_IMAGES, KENYA_COUNTIES } from '../data/kenyaCatalog';
import type { Category, Product, Shop } from '../types/malipo';

interface Props {
  products: Product[];
  shops: Shop[];
  categories: Category[];
  selectedShopId: string | null;
  onSelectShop: (shopId: string | null) => void;
  onSelectProduct: (p: Product) => void;
  onBuyPolePole: (p: Product, mode: 'LIPA_POLE_POLE' | 'BUY_NOW') => void;
  onOpenEscrow: () => void;
}

export const MarketView: React.FC<Props> = ({
  products,
  shops,
  categories,
  selectedShopId,
  onSelectShop,
  onSelectProduct,
  onBuyPolePole,
  onOpenEscrow,
}) => {
  const [queryText, setQueryText] = useState('');
  const [selectedCategory, setSelectedCategory] = useState<string>('ALL');
  const [selectedCounty, setSelectedCounty] = useState<string>('ALL');
  const [sortBy, setSortBy] = useState<'featured' | 'price_asc' | 'price_desc' | 'rating'>('featured');
  const [lipaOnly, setLipaOnly] = useState(false);

  const activeShop = useMemo(
    () => (selectedShopId ? shops.find((s) => s.id === selectedShopId) || null : null),
    [shops, selectedShopId]
  );

  const filteredProducts = useMemo(() => {
    const q = queryText.trim().toLowerCase();
    const list = products.filter((p) => {
      if (p.status === 'SUSPENDED' || p.status === 'REMOVED') return false;
      if (activeShop && p.shopId !== activeShop.id) return false;
      if (selectedCategory !== 'ALL' && p.category !== selectedCategory) return false;
      if (selectedCounty !== 'ALL' && p.county !== selectedCounty) return false;
      if (lipaOnly && p.lipaPolePoleEnabled === false) return false;
      if (!q) return true;
      return (
        p.name.toLowerCase().includes(q) ||
        (p.description || '').toLowerCase().includes(q) ||
        (p.shopName || '').toLowerCase().includes(q) ||
        (p.county || '').toLowerCase().includes(q) ||
        p.category.toLowerCase().includes(q)
      );
    });

    return [...list].sort((a, b) => {
      if (sortBy === 'price_asc') return a.priceKsh - b.priceKsh;
      if (sortBy === 'price_desc') return b.priceKsh - a.priceKsh;
      if (sortBy === 'rating') return (b.rating || 0) - (a.rating || 0);
      return Number(Boolean(b.featured)) - Number(Boolean(a.featured));
    });
  }, [products, activeShop, selectedCategory, selectedCounty, lipaOnly, queryText, sortBy]);

  if (activeShop) {
    return (
      <div className="space-y-8">
        <button
          type="button"
          onClick={() => onSelectShop(null)}
          className="inline-flex items-center gap-2 text-sm font-medium text-slate-600 hover:text-slate-900"
        >
          <ArrowLeft className="w-4 h-4" />
          <span>Back to All Kenyan Shops</span>
        </button>

        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="h-56 bg-slate-100 relative">
            <img
              src={activeShop.bannerUrl || GENERATED_IMAGES.shop}
              alt={activeShop.name}
              className="w-full h-full object-cover"
            />
            <div className="absolute inset-0 bg-linear-to-t from-slate-900/75 via-slate-900/20 to-transparent" />
            <div className="absolute bottom-5 left-6 right-6 text-white">
              <p className="text-xs text-slate-200">
                {activeShop.county} · {activeShop.town} · {activeShop.businessHours}
              </p>
              <h1 className="mt-1 text-2xl sm:text-3xl font-semibold">{activeShop.name}</h1>
            </div>
          </div>
          <div className="p-6 grid grid-cols-1 md:grid-cols-3 gap-6 text-sm">
            <div className="md:col-span-2">
              <p className="text-slate-600 leading-relaxed">{activeShop.description}</p>
            </div>
            <div className="space-y-1.5 text-xs text-slate-600 border-t md:border-t-0 md:border-l border-slate-100 pt-4 md:pt-0 md:pl-6">
              <p><strong className="text-slate-900">Address:</strong> {activeShop.address}</p>
              <p><strong className="text-slate-900">Phone:</strong> {activeShop.phone || 'Verified'}</p>
              <p><strong className="text-slate-900">Email:</strong> {activeShop.email || 'Contact via platform'}</p>
              <p><strong className="text-slate-900">Rating:</strong> {(activeShop.rating || 4.8).toFixed(1)} / 5 ({activeShop.reviewCount || 0} reviews)</p>
            </div>
          </div>
        </div>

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
      </div>
    );
  }

  return (
    <div className="space-y-12">
      {/* Section 1: Storefront Hero */}
      <section className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-stretch bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="lg:col-span-6 p-8 sm:p-10 flex flex-col justify-between">
          <div>
            <p className="text-xs font-medium text-emerald-700">
              Centralized Kenyan Marketplace · Escrowed KSH Payments
            </p>
            <h1 className="mt-3 text-3xl sm:text-5xl font-semibold tracking-tight text-slate-900 text-balance">
              Lipa Pole Pole. Shop with Confidence.
            </h1>
            <p className="mt-4 text-base text-slate-600 leading-relaxed max-w-xl">
              Buy directly from verified physical shops across Kenya in KSH. Lock your deposit or installments inside Malipo Marketplace Escrow, and release funds to the seller only after goods are delivered and confirmed.
            </p>
          </div>

          <div className="mt-8 flex flex-wrap items-center gap-3">
            <a
              href="#catalog"
              className="px-5 py-2.5 bg-emerald-700 text-white text-sm font-medium rounded-lg hover:bg-emerald-800 transition-colors whitespace-nowrap shrink-0"
            >
              Browse Products
            </a>
            <button
              type="button"
              onClick={onOpenEscrow}
              className="px-5 py-2.5 bg-white text-slate-900 border border-slate-200 text-sm font-medium rounded-lg hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0"
            >
              FloatLink Escrow Funds
            </button>
          </div>
        </div>

        <div className="lg:col-span-6 min-h-72 lg:min-h-96 bg-slate-100">
          <img
            src={GENERATED_IMAGES.hero}
            alt="Malipo Market verified Kenyan showroom"
            referrerPolicy="no-referrer"
            className="w-full h-full object-cover"
          />
        </div>
      </section>

      {/* Section 2: Search, Category & Location Filters + Product Grid */}
      <section id="catalog" className="space-y-6">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div>
            <h2 className="text-2xl font-semibold text-slate-900">Marketplace Catalog</h2>
            <p className="text-sm text-slate-500">
              Showing {filteredProducts.length} verified listings in KSH with escrow protection
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <div className="relative flex-1 sm:w-64">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={queryText}
                onChange={(e) => setQueryText(e.target.value)}
                placeholder="Search products, shops, towns..."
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
              <option value="featured">Featured First</option>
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

        {/* Category Filter Bar */}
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

        {filteredProducts.length === 0 ? (
          <div className="bg-white border border-slate-200 rounded-xl p-10 text-center">
            <p className="text-base font-medium text-slate-900">No matching products found</p>
            <p className="mt-1 text-sm text-slate-500">
              Try clearing your county or category filter to browse all physical Kenyan stores.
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
      </section>

      {/* Section 3: Physical Kenyan Shops Directory */}
      <section className="space-y-5 pt-4 border-t border-slate-200">
        <div>
          <h2 className="text-2xl font-semibold text-slate-900">Verified Physical Shops</h2>
          <p className="text-sm text-slate-500">
            Discover established retail storefronts across Kenyan counties
          </p>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-5">
          {shops.map((shop) => (
            <button
              key={shop.id}
              type="button"
              onClick={() => onSelectShop(shop.id)}
              className="text-left bg-white border border-slate-200 rounded-xl overflow-hidden hover:-translate-y-0.5 transition-transform flex flex-col"
            >
              <div className="aspect-16/9 bg-slate-100">
                <img
                  src={shop.logoUrl || GENERATED_IMAGES.shop}
                  alt={shop.name}
                  referrerPolicy="no-referrer"
                  className="w-full h-full object-cover"
                />
              </div>
              <div className="p-4 flex-1 flex flex-col justify-between">
                <div>
                  <div className="flex items-center gap-1.5 text-xs text-slate-500">
                    <MapPin className="w-3.5 h-3.5" />
                    <span>{shop.county} · {shop.town}</span>
                  </div>
                  <h3 className="mt-1 text-base font-semibold text-slate-900">{shop.name}</h3>
                </div>
                <div className="mt-3 pt-3 border-t border-slate-100 flex items-center justify-between text-xs text-slate-600">
                  <span className="inline-flex items-center gap-1">
                    <Store className="w-3.5 h-3.5 text-emerald-700" />
                    Visit Storefront
                  </span>
                  <span className="font-mono-num">{(shop.rating || 4.8).toFixed(1)} ★</span>
                </div>
              </div>
            </button>
          ))}
        </div>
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
        className="aspect-4/3 bg-slate-100 overflow-hidden text-left"
      >
        {product.images?.[0] ? (
          <img
            src={product.images[0]}
            alt={product.name}
            referrerPolicy="no-referrer"
            className="w-full h-full object-cover"
          />
        ) : (
          <div className="w-full h-full flex items-center justify-center text-xs text-slate-400">
            {product.name}
          </div>
        )}
      </button>

      <div className="p-5 flex-1 flex flex-col justify-between gap-4">
        <div>
          <div className="flex items-center gap-2 text-xs text-slate-500">
            <span>{product.category}</span>
            <span aria-hidden="true">·</span>
            <span>{product.county || 'Nairobi'}</span>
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
              {(product.rating || 4.8).toFixed(1)} ({product.reviewCount || 0})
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
