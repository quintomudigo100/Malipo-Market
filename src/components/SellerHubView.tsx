import React, { useState } from 'react';
import { Store, Plus, Pencil, Trash2, X } from 'lucide-react';
import { toast } from 'sonner';
import { formatKsh } from '../lib/money';
import {
  createSellerProduct,
  createSellerShop,
  removeSellerProduct,
  updateSellerProduct,
} from '../lib/malipoEngine';
import { GENERATED_IMAGES, KENYA_COUNTIES } from '../data/kenyaCatalog';
import { DropzoneMediaUploader, type ProcessedMediaVariant } from './DropzoneMediaUploader';
import type { Category, Order, Product, Shop, UserProfile } from '../types/malipo';

interface Props {
  profile: UserProfile | null;
  shops: Shop[];
  products: Product[];
  orders: Order[];
  categories: Category[];
  onRequireAuth: () => void;
}

export const SellerHubView: React.FC<Props> = ({
  profile,
  shops,
  products,
  orders,
  categories,
  onRequireAuth,
}) => {
  const [shopName, setShopName] = useState('');
  const [shopDesc, setShopDesc] = useState('');
  const [county, setCounty] = useState('Nairobi');
  const [town, setTown] = useState('Westlands');
  const [address, setAddress] = useState('');
  const [phone, setPhone] = useState('+254 7');
  const [hours, setHours] = useState('Mon - Sat · 8:30 AM - 6:30 PM');

  // Product form
  const [prodShopId, setProdShopId] = useState('');
  const [prodName, setProdName] = useState('');
  const [prodDesc, setProdDesc] = useState('');
  const [prodPrice, setProdPrice] = useState<number>(25000);
  const [prodCategory, setProdCategory] = useState(categories[0]?.name || 'Electronics');
  const [prodSubcat, setProdSubcat] = useState(categories[0]?.subcategories[0] || 'Smartphones');
  const [prodBrand, setProdBrand] = useState('');
  const [prodSku, setProdSku] = useState('');
  const [prodQty, setProdQty] = useState<number>(10);
  const [prodWarranty, setProdWarranty] = useState('12 Months Local Warranty');
  const [prodDeliveryFee, setProdDeliveryFee] = useState<number>(400);
  const [minDepositPct, setMinDepositPct] = useState<number>(20);
  const [installmentTermsSummary, setInstallmentTermsSummary] = useState(
    'Flexible weekly or monthly Lipa Pole Pole installments protected in Malipo Escrow'
  );
  const [mediaVariants, setMediaVariants] = useState<ProcessedMediaVariant[]>([]);
  const [busy, setBusy] = useState(false);

  // Edit product modal state
  const [editingProduct, setEditingProduct] = useState<Product | null>(null);
  const [editName, setEditName] = useState('');
  const [editDesc, setEditDesc] = useState('');
  const [editPrice, setEditPrice] = useState<number>(0);
  const [editQty, setEditQty] = useState<number>(0);
  const [editCategory, setEditCategory] = useState('');
  const [editSubcat, setEditSubcat] = useState('');
  const [editMinDepositPct, setEditMinDepositPct] = useState<number>(20);
  const [editInstallmentTerms, setEditInstallmentTerms] = useState('');
  const [editMedia, setEditMedia] = useState<ProcessedMediaVariant[]>([]);

  // Soft-remove confirmation modal
  const [removingProduct, setRemovingProduct] = useState<Product | null>(null);

  if (!profile) {
    return (
      <div className="bg-white border border-slate-200 rounded-xl p-10 text-center max-w-lg mx-auto">
        <h2 className="text-xl font-semibold text-slate-900">Sign in to open your Seller Hub</h2>
        <p className="mt-2 text-sm text-slate-600">
          Register your physical Kenyan shop, upload product listings, and track escrowed sales.
        </p>
        <button
          type="button"
          onClick={onRequireAuth}
          className="mt-5 px-5 py-2.5 bg-emerald-700 text-white text-sm font-medium rounded-lg"
        >
          Sign In
        </button>
      </div>
    );
  }

  const myShops = shops.filter((s) => s.ownerUid === profile.uid);
  const myProducts = products.filter(
    (p) => p.ownerUid === profile.uid && p.status !== 'REMOVED'
  );
  const myOrders = orders.filter((o) => o.sellerUid === profile.uid);
  const activeShop = myShops.find((s) => s.id === prodShopId) || myShops[0];

  const settledRevenue = myOrders
    .filter((o) => o.status === 'RELEASED')
    .reduce((acc, o) => acc + Math.round(o.totalPriceKsh * 0.99), 0);

  const inEscrowSales = myOrders
    .filter((o) => !['RELEASED', 'RESOLVED', 'REFUNDED', 'TRADE_REJECTED'].includes(o.status))
    .reduce((acc, o) => acc + o.escrowBalanceKsh, 0);

  const selectedCatObj = categories.find((c) => c.name === prodCategory);
  const editCatObj = categories.find((c) => c.name === editCategory);

  const handleCreateShop = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      const shop = await createSellerShop({
        ownerUid: profile.uid,
        ownerName: profile.fullName,
        name: shopName,
        description: shopDesc,
        county,
        town,
        address,
        phone,
        email: profile.email,
        businessHours: hours,
        logoUrl: GENERATED_IMAGES.shop,
        bannerUrl: GENERATED_IMAGES.hero,
      });
      setProdShopId(shop.id);
      setShopName('');
      setShopDesc('');
      setAddress('');
      toast.success(`Shop "${shop.name}" created`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Unable to create shop');
    } finally {
      setBusy(false);
    }
  };

  const handleCreateProduct = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeShop) return toast.error('Create a physical shop first.');
    setBusy(true);
    try {
      const images =
        mediaVariants.length > 0
          ? mediaVariants.map((m) => m.mediumDataUrl)
          : [GENERATED_IMAGES.smartphone];

      await createSellerProduct({
        shopId: activeShop.id,
        shopName: activeShop.name,
        ownerUid: profile.uid,
        name: prodName,
        description: prodDesc,
        priceKsh: prodPrice,
        category: prodCategory,
        subcategory: prodSubcat,
        brand: prodBrand || 'Malipo Verified',
        model: prodSku || 'Standard',
        condition: 'New',
        quantity: prodQty,
        sku: prodSku || `SKU-${Date.now().toString().slice(-5)}`,
        warranty: prodWarranty,
        deliveryInfo: `Dispatched from ${activeShop.town}, ${activeShop.county}`,
        deliveryFeeKsh: prodDeliveryFee,
        deliveryRegions: [activeShop.county, 'Nairobi'],
        county: activeShop.county,
        town: activeShop.town,
        images,
        featured: true,
        trending: false,
        lipaPolePoleEnabled: true,
        minDepositPercent: minDepositPct,
        installmentTermsSummary: installmentTermsSummary.trim() || undefined,
        status: prodQty > 0 ? 'ACTIVE' : 'OUT_OF_STOCK',
      });
      toast.success('Product published to Malipo Market');
      setProdName('');
      setProdDesc('');
      setMediaVariants([]);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to publish product');
    } finally {
      setBusy(false);
    }
  };

  const handleAdjustQty = async (p: Product, delta: number) => {
    try {
      const nextQty = Math.max(0, p.quantity + delta);
      await updateSellerProduct(
        p.id,
        {
          quantity: nextQty,
          status: nextQty === 0 ? 'OUT_OF_STOCK' : 'ACTIVE',
        },
        profile.uid,
        profile.fullName
      );
      toast.success(`Inventory updated (${nextQty} units)`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to update inventory');
    }
  };

  const openEditModal = (p: Product) => {
    setEditingProduct(p);
    setEditName(p.name);
    setEditDesc(p.description || '');
    setEditPrice(p.priceKsh);
    setEditQty(p.quantity);
    setEditCategory(p.category);
    setEditSubcat(p.subcategory || 'General');
    setEditMinDepositPct(p.minDepositPercent || 20);
    setEditInstallmentTerms(
      p.installmentTermsSummary ||
        'Flexible weekly or monthly Lipa Pole Pole installments protected in Malipo Escrow'
    );
    setEditMedia([]);
  };

  const handleSaveEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingProduct) return;
    setBusy(true);
    try {
      const nextImages =
        editMedia.length > 0
          ? editMedia.map((m) => m.mediumDataUrl)
          : editingProduct.images;
      await updateSellerProduct(
        editingProduct.id,
        {
          name: editName.trim(),
          description: editDesc.trim(),
          priceKsh: editPrice,
          quantity: editQty,
          category: editCategory,
          subcategory: editSubcat,
          minDepositPercent: editMinDepositPct,
          installmentTermsSummary: editInstallmentTerms.trim(),
          images: nextImages,
          status: editQty > 0 ? 'ACTIVE' : 'OUT_OF_STOCK',
        },
        profile.uid,
        profile.fullName
      );
      toast.success('Product updated');
      setEditingProduct(null);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to save changes');
    } finally {
      setBusy(false);
    }
  };

  const handleConfirmRemove = async () => {
    if (!removingProduct) return;
    setBusy(true);
    try {
      await removeSellerProduct(removingProduct.id, profile.uid, profile.fullName);
      toast.success('Product removed from marketplace catalog; active orders preserved.');
      setRemovingProduct(null);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Unable to remove product');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-8">
      <div>
        <h1 className="text-2xl font-semibold text-slate-900">Seller Hub & Inventory</h1>
        <p className="text-sm text-slate-500">
          Manage your physical Kenyan storefronts, product listings, inventory, and released net earnings
        </p>
      </div>

      {/* Seller KPIs */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <p className="text-xs text-slate-500">My Physical Shops</p>
          <p className="mt-1.5 text-xl font-semibold font-mono-num text-slate-900">{myShops.length}</p>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <p className="text-xs text-slate-500">Active Listings</p>
          <p className="mt-1.5 text-xl font-semibold font-mono-num text-slate-900">{myProducts.length}</p>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <p className="text-xs text-slate-500">Buyer Funds in Escrow</p>
          <p className="mt-1.5 text-xl font-semibold font-mono-num text-amber-700">{formatKsh(inEscrowSales)}</p>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <p className="text-xs text-slate-500">Released Revenue (Net 99%)</p>
          <p className="mt-1.5 text-xl font-semibold font-mono-num text-emerald-700">{formatKsh(settledRevenue)}</p>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-8">
        {/* Physical Shop Registration */}
        <form onSubmit={handleCreateShop} className="lg:col-span-5 bg-white border border-slate-200 rounded-xl p-6 space-y-4 h-fit">
          <div className="flex items-center gap-2">
            <Store className="w-4 h-4 text-emerald-700" />
            <h2 className="text-base font-semibold text-slate-900">Register Physical Shop</h2>
          </div>

          <input
            type="text"
            required
            value={shopName}
            onChange={(e) => setShopName(e.target.value)}
            placeholder="Physical Shop Name"
            className="w-full px-3.5 py-2 text-sm border border-slate-200 rounded-lg"
          />
          <textarea
            rows={2}
            value={shopDesc}
            onChange={(e) => setShopDesc(e.target.value)}
            placeholder="What does your storefront sell?"
            className="w-full px-3.5 py-2 text-sm border border-slate-200 rounded-lg"
          />
          <div className="grid grid-cols-2 gap-3">
            <select
              value={county}
              onChange={(e) => setCounty(e.target.value)}
              className="px-3 py-2 text-sm border border-slate-200 rounded-lg bg-white"
            >
              {KENYA_COUNTIES.map((c) => (
                <option key={c} value={c}>{c}</option>
              ))}
            </select>
            <input
              type="text"
              required
              value={town}
              onChange={(e) => setTown(e.target.value)}
              placeholder="Town / Estate"
              className="px-3 py-2 text-sm border border-slate-200 rounded-lg"
            />
          </div>
          <input
            type="text"
            required
            value={address}
            onChange={(e) => setAddress(e.target.value)}
            placeholder="Street / Building / Shop Number"
            className="w-full px-3.5 py-2 text-sm border border-slate-200 rounded-lg"
          />
          <div className="grid grid-cols-2 gap-3">
            <input
              type="text"
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              placeholder="Business Phone"
              className="px-3 py-2 text-sm border border-slate-200 rounded-lg"
            />
            <input
              type="text"
              value={hours}
              onChange={(e) => setHours(e.target.value)}
              placeholder="Business Hours"
              className="px-3 py-2 text-sm border border-slate-200 rounded-lg"
            />
          </div>
          <button
            type="submit"
            disabled={busy}
            className="w-full py-2.5 bg-slate-900 text-white text-sm font-medium rounded-lg hover:bg-slate-800"
          >
            Create Shop
          </button>
        </form>

        {/* Add Product Listing */}
        <form onSubmit={handleCreateProduct} className="lg:col-span-7 bg-white border border-slate-200 rounded-xl p-6 space-y-4">
          <div className="flex items-center gap-2">
            <Plus className="w-4 h-4 text-emerald-700" />
            <h2 className="text-base font-semibold text-slate-900">Publish Product Listing</h2>
          </div>

          {myShops.length === 0 ? (
            <p className="text-sm text-amber-700 bg-amber-50 border border-amber-200 rounded-lg p-3">
              Register your physical Kenyan shop on the left before publishing products.
            </p>
          ) : (
            <>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <select
                  value={activeShop?.id || ''}
                  onChange={(e) => setProdShopId(e.target.value)}
                  className="px-3 py-2 text-sm border border-slate-200 rounded-lg bg-white"
                >
                  {myShops.map((s) => (
                    <option key={s.id} value={s.id}>{s.name} ({s.county})</option>
                  ))}
                </select>
                <input
                  type="text"
                  required
                  value={prodName}
                  onChange={(e) => setProdName(e.target.value)}
                  placeholder="Product Name"
                  className="px-3.5 py-2 text-sm border border-slate-200 rounded-lg"
                />
              </div>

              <textarea
                rows={2}
                required
                value={prodDesc}
                onChange={(e) => setProdDesc(e.target.value)}
                placeholder="Specifications, condition, and included accessories..."
                className="w-full px-3.5 py-2 text-sm border border-slate-200 rounded-lg"
              />

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                <div>
                  <label className="block text-[11px] text-slate-500">Price (KSH)</label>
                  <input
                    type="number"
                    required
                    min={100}
                    value={prodPrice}
                    onChange={(e) => setProdPrice(Number(e.target.value))}
                    className="w-full px-3 py-2 text-sm font-mono-num border border-slate-200 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-[11px] text-slate-500">Quantity</label>
                  <input
                    type="number"
                    required
                    min={1}
                    value={prodQty}
                    onChange={(e) => setProdQty(Number(e.target.value))}
                    className="w-full px-3 py-2 text-sm font-mono-num border border-slate-200 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-[11px] text-slate-500">Min Deposit %</label>
                  <input
                    type="number"
                    min={10}
                    max={100}
                    value={minDepositPct}
                    onChange={(e) => setMinDepositPct(Number(e.target.value))}
                    className="w-full px-3 py-2 text-sm font-mono-num border border-slate-200 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-[11px] text-slate-500">Delivery Fee</label>
                  <input
                    type="number"
                    min={0}
                    value={prodDeliveryFee}
                    onChange={(e) => setProdDeliveryFee(Number(e.target.value))}
                    className="w-full px-3 py-2 text-sm font-mono-num border border-slate-200 rounded-lg"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <select
                  value={prodCategory}
                  onChange={(e) => {
                    const nextCat = e.target.value;
                    setProdCategory(nextCat);
                    const found = categories.find((c) => c.name === nextCat);
                    if (found?.subcategories[0]) setProdSubcat(found.subcategories[0]);
                  }}
                  className="px-3 py-2 text-sm border border-slate-200 rounded-lg bg-white"
                >
                  {categories.map((c) => (
                    <option key={c.id} value={c.name}>{c.name}</option>
                  ))}
                </select>
                <select
                  value={prodSubcat}
                  onChange={(e) => setProdSubcat(e.target.value)}
                  className="px-3 py-2 text-sm border border-slate-200 rounded-lg bg-white"
                >
                  {(selectedCatObj?.subcategories || ['General']).map((sub) => (
                    <option key={sub} value={sub}>{sub}</option>
                  ))}
                </select>
                <input
                  type="text"
                  value={prodBrand}
                  onChange={(e) => setProdBrand(e.target.value)}
                  placeholder="Brand / Manufacturer"
                  className="px-3 py-2 text-sm border border-slate-200 rounded-lg"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <input
                  type="text"
                  value={prodSku}
                  onChange={(e) => setProdSku(e.target.value)}
                  placeholder="SKU / Model Code"
                  className="px-3 py-2 text-sm border border-slate-200 rounded-lg"
                />
                <input
                  type="text"
                  value={prodWarranty}
                  onChange={(e) => setProdWarranty(e.target.value)}
                  placeholder="Warranty Terms"
                  className="px-3 py-2 text-sm border border-slate-200 rounded-lg"
                />
              </div>

              <input
                type="text"
                value={installmentTermsSummary}
                onChange={(e) => setInstallmentTermsSummary(e.target.value)}
                placeholder="Installment Terms Summary (shown to Lipa Pole Pole buyers)"
                className="w-full px-3.5 py-2 text-sm border border-slate-200 rounded-lg"
              />

              <DropzoneMediaUploader
                label="Upload Product Media (Dropzone Image Optimizer)"
                maxFiles={3}
                onMediaReady={setMediaVariants}
              />

              <button
                type="submit"
                disabled={busy}
                className="px-5 py-2.5 bg-emerald-700 text-white text-sm font-medium rounded-lg hover:bg-emerald-800"
              >
                {busy ? 'Publishing...' : 'Publish Product'}
              </button>
            </>
          )}
        </form>
      </div>

      {/* Inventory Table */}
      {myProducts.length > 0 && (
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="px-6 py-4 border-b border-slate-100">
            <h3 className="text-base font-semibold text-slate-900">Your Product Inventory ({myProducts.length})</h3>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 text-slate-500 border-b border-slate-200">
                <tr>
                  <th className="py-3 px-4">Product</th>
                  <th className="py-3 px-4">Category</th>
                  <th className="py-3 px-4 text-right">Price</th>
                  <th className="py-3 px-4 text-center">Stock</th>
                  <th className="py-3 px-4">Status</th>
                  <th className="py-3 px-4 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {myProducts.map((p) => (
                  <tr key={p.id}>
                    <td className="py-3 px-4 font-medium text-slate-900">
                      <div className="flex items-center gap-3">
                        {p.images?.[0] && (
                          <img
                            src={p.images[0]}
                            alt={p.name}
                            className="w-9 h-9 rounded object-cover bg-slate-100 shrink-0"
                          />
                        )}
                        <div>
                          <p className="font-medium text-slate-900">{p.name}</p>
                          <p className="text-[11px] text-slate-500 font-mono-num">
                            Min {p.minDepositPercent || 20}% deposit
                          </p>
                        </div>
                      </div>
                    </td>
                    <td className="py-3 px-4 text-slate-600">{p.category} · {p.subcategory}</td>
                    <td className="py-3 px-4 text-right font-mono-num font-semibold">{formatKsh(p.priceKsh)}</td>
                    <td className="py-3 px-4 text-center">
                      <div className="inline-flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => handleAdjustQty(p, -1)}
                          className="w-6 h-6 border border-slate-200 rounded hover:bg-slate-50"
                        >
                          -
                        </button>
                        <span className="font-mono-num w-6 text-center">{p.quantity}</span>
                        <button
                          type="button"
                          onClick={() => handleAdjustQty(p, 1)}
                          className="w-6 h-6 border border-slate-200 rounded hover:bg-slate-50"
                        >
                          +
                        </button>
                      </div>
                    </td>
                    <td className="py-3 px-4 text-emerald-700 font-medium">{p.status}</td>
                    <td className="py-3 px-4 text-right">
                      <div className="inline-flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => openEditModal(p)}
                          aria-label="Edit product"
                          className="px-2.5 py-1.5 text-slate-700 hover:bg-slate-100 rounded-md inline-flex items-center gap-1 font-medium"
                        >
                          <Pencil className="w-3.5 h-3.5" />
                          <span>Edit</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => setRemovingProduct(p)}
                          aria-label="Remove product"
                          className="px-2.5 py-1.5 text-red-600 hover:bg-red-50 rounded-md inline-flex items-center gap-1 font-medium"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                          <span>Remove</span>
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Edit Product Modal */}
      {editingProduct && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-4 overflow-y-auto">
          <form
            onSubmit={handleSaveEdit}
            className="bg-white border border-slate-200 rounded-xl w-full max-w-xl p-6 space-y-4 my-8"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-base font-semibold text-slate-900">Edit Product Listing</h3>
              <button
                type="button"
                onClick={() => setEditingProduct(null)}
                className="p-1 text-slate-400 hover:text-slate-700"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div>
              <label className="block text-[11px] font-medium text-slate-500 mb-1">Product Name</label>
              <input
                type="text"
                required
                value={editName}
                onChange={(e) => setEditName(e.target.value)}
                className="w-full px-3.5 py-2 text-sm border border-slate-200 rounded-lg"
              />
            </div>

            <div>
              <label className="block text-[11px] font-medium text-slate-500 mb-1">Description</label>
              <textarea
                rows={3}
                required
                value={editDesc}
                onChange={(e) => setEditDesc(e.target.value)}
                className="w-full px-3.5 py-2 text-sm border border-slate-200 rounded-lg"
              />
            </div>

            <div className="grid grid-cols-3 gap-3">
              <div>
                <label className="block text-[11px] font-medium text-slate-500 mb-1">Price (KSH)</label>
                <input
                  type="number"
                  required
                  min={100}
                  value={editPrice}
                  onChange={(e) => setEditPrice(Number(e.target.value))}
                  className="w-full px-3 py-2 text-sm font-mono-num border border-slate-200 rounded-lg"
                />
              </div>
              <div>
                <label className="block text-[11px] font-medium text-slate-500 mb-1">Stock Qty</label>
                <input
                  type="number"
                  required
                  min={0}
                  value={editQty}
                  onChange={(e) => setEditQty(Number(e.target.value))}
                  className="w-full px-3 py-2 text-sm font-mono-num border border-slate-200 rounded-lg"
                />
              </div>
              <div>
                <label className="block text-[11px] font-medium text-slate-500 mb-1">Min Deposit %</label>
                <input
                  type="number"
                  min={10}
                  max={100}
                  value={editMinDepositPct}
                  onChange={(e) => setEditMinDepositPct(Number(e.target.value))}
                  className="w-full px-3 py-2 text-sm font-mono-num border border-slate-200 rounded-lg"
                />
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-[11px] font-medium text-slate-500 mb-1">Category</label>
                <select
                  value={editCategory}
                  onChange={(e) => {
                    const next = e.target.value;
                    setEditCategory(next);
                    const found = categories.find((c) => c.name === next);
                    if (found?.subcategories[0]) setEditSubcat(found.subcategories[0]);
                  }}
                  className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg bg-white"
                >
                  {categories.map((c) => (
                    <option key={c.id} value={c.name}>{c.name}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-[11px] font-medium text-slate-500 mb-1">Subcategory</label>
                <select
                  value={editSubcat}
                  onChange={(e) => setEditSubcat(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg bg-white"
                >
                  {(editCatObj?.subcategories || ['General']).map((sub) => (
                    <option key={sub} value={sub}>{sub}</option>
                  ))}
                </select>
              </div>
            </div>

            <div>
              <label className="block text-[11px] font-medium text-slate-500 mb-1">Installment Terms</label>
              <input
                type="text"
                value={editInstallmentTerms}
                onChange={(e) => setEditInstallmentTerms(e.target.value)}
                className="w-full px-3.5 py-2 text-sm border border-slate-200 rounded-lg"
              />
            </div>

            <DropzoneMediaUploader
              label="Replace Product Images (Optional)"
              maxFiles={3}
              onMediaReady={setEditMedia}
            />

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setEditingProduct(null)}
                className="px-4 py-2 text-xs font-medium text-slate-700 border border-slate-200 rounded-lg"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={busy}
                className="px-4 py-2 text-xs font-medium text-white bg-emerald-700 rounded-lg hover:bg-emerald-800"
              >
                {busy ? 'Saving...' : 'Save Changes'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Soft Remove Confirmation Modal */}
      {removingProduct && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-xl w-full max-w-md p-6 space-y-4">
            <h3 className="text-base font-semibold text-slate-900">Remove "{removingProduct.name}"?</h3>
            <p className="text-xs text-slate-600 leading-relaxed">
              This removes the listing from the public Malipo Market catalog immediately. Any existing installment buyers keep full access to their immutable purchase snapshot, escrow payments, and dispute protection.
            </p>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setRemovingProduct(null)}
                className="px-4 py-2 text-xs font-medium text-slate-700 border border-slate-200 rounded-lg"
              >
                Keep Listing
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={handleConfirmRemove}
                className="px-4 py-2 text-xs font-medium text-white bg-red-600 rounded-lg hover:bg-red-700"
              >
                {busy ? 'Removing...' : 'Confirm Remove'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
