import React, { useState } from 'react';
import { ArrowLeft, Heart, Share2, ShieldCheck, MapPin, Truck, Star, MessageSquare } from 'lucide-react';
import { toast } from 'sonner';
import { formatKsh } from '../lib/money';
import { submitProductReview, toggleWishlistItem } from '../lib/malipoEngine';
import type { Product, ReviewItem, Shop, UserProfile } from '../types/malipo';

interface Props {
  product: Product;
  shop?: Shop;
  reviews: ReviewItem[];
  relatedProducts: Product[];
  isWishlisted: boolean;
  profile: UserProfile | null;
  onBack: () => void;
  onSelectProduct: (p: Product) => void;
  onOpenShop: (shopId: string) => void;
  onBuyPolePole: (p: Product, mode: 'LIPA_POLE_POLE' | 'BUY_NOW') => void;
  onRequireAuth: () => void;
}

export const ProductDetailView: React.FC<Props> = ({
  product,
  shop,
  reviews,
  relatedProducts,
  isWishlisted,
  profile,
  onBack,
  onSelectProduct,
  onOpenShop,
  onBuyPolePole,
  onRequireAuth,
}) => {
  const images = product.images && product.images.length > 0 ? product.images : [];
  const [activeImageIdx, setActiveImageIdx] = useState(0);
  const [rating, setRating] = useState(5);
  const [comment, setComment] = useState('');
  const [submittingReview, setSubmittingReview] = useState(false);

  const productReviews = reviews.filter((r) => r.productId === product.id);
  const minDepositKsh = Math.round((product.priceKsh * (product.minDepositPercent || 20)) / 100);

  const handleWishlist = async () => {
    if (!profile) return onRequireAuth();
    await toggleWishlistItem(profile.uid, product.id, isWishlisted);
    toast.success(isWishlisted ? 'Removed from wishlist' : 'Saved to wishlist');
  };

  const handleShare = async () => {
    try {
      await navigator.clipboard.writeText(`${window.location.origin}/?product=${product.id}`);
      toast.success('Product link copied');
    } catch {
      toast.success('Ready to share product');
    }
  };

  const handleReviewSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!profile) return onRequireAuth();
    if (!comment.trim()) return;
    setSubmittingReview(true);
    try {
      await submitProductReview({
        productId: product.id,
        shopId: product.shopId,
        authorUid: profile.uid,
        authorName: profile.fullName,
        rating,
        comment: comment.trim(),
      });
      setComment('');
      toast.success('Review posted');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Unable to post review');
    } finally {
      setSubmittingReview(false);
    }
  };

  return (
    <div className="space-y-10">
      <button
        type="button"
        onClick={onBack}
        className="inline-flex items-center gap-2 text-sm font-medium text-slate-600 hover:text-slate-900"
      >
        <ArrowLeft className="w-4 h-4" />
        <span>Back to Marketplace</span>
      </button>

      {/* Contiguous Product Detail Split */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
        {/* Left Gallery */}
        <div className="lg:col-span-7 space-y-3">
          <div className="bg-white border border-slate-200 rounded-xl overflow-hidden aspect-4/3 flex items-center justify-center">
            {images[activeImageIdx] ? (
              <img
                src={images[activeImageIdx]}
                alt={product.name}
                referrerPolicy="no-referrer"
                className="w-full h-full object-cover"
              />
            ) : (
              <div className="p-8 text-center text-slate-400 text-sm">{product.name}</div>
            )}
          </div>
          {images.length > 1 && (
            <div className="flex items-center gap-3">
              {images.map((src, idx) => (
                <button
                  key={`${src}-${idx}`}
                  type="button"
                  onClick={() => setActiveImageIdx(idx)}
                  className={`w-20 h-16 rounded-lg overflow-hidden border transition-colors ${
                    idx === activeImageIdx ? 'border-emerald-700 ring-1 ring-emerald-700' : 'border-slate-200'
                  }`}
                >
                  <img src={src} alt="" className="w-full h-full object-cover" />
                </button>
              ))}
            </div>
          )}
        </div>

        {/* Right Sticky Purchase Module */}
        <div className="lg:col-span-5 bg-white border border-slate-200 rounded-xl p-6 sm:p-7 space-y-5 lg:sticky lg:top-24">
          <div>
            <div className="flex items-center gap-2 text-xs text-slate-500">
              <span>{product.category}</span>
              {product.subcategory && (
                <>
                  <span aria-hidden="true">·</span>
                  <span>{product.subcategory}</span>
                </>
              )}
              <span aria-hidden="true">·</span>
              <span>{product.condition || 'New'}</span>
            </div>
            <h1 className="mt-1.5 text-2xl sm:text-3xl font-semibold text-slate-900 text-balance">
              {product.name}
            </h1>
            <div className="mt-2 flex items-center gap-3 text-sm text-slate-600">
              <span className="inline-flex items-center gap-1 font-medium text-slate-900">
                <Star className="w-4 h-4 fill-amber-500 text-amber-500" />
                {(product.rating || 4.8).toFixed(1)}
              </span>
              <span aria-hidden="true">·</span>
              <span>{productReviews.length + (product.reviewCount || 0)} reviews</span>
              <span aria-hidden="true">·</span>
              <span className={product.quantity > 0 ? 'text-emerald-700 font-medium' : 'text-red-600 font-medium'}>
                {product.quantity > 0 ? `${product.quantity} in stock` : 'Out of stock'}
              </span>
            </div>
          </div>

          <div className="pt-4 border-t border-slate-100">
            <p className="text-xs text-slate-500">Price</p>
            <p className="text-3xl font-semibold font-mono-num text-slate-900">{formatKsh(product.priceKsh)}</p>
            {product.lipaPolePoleEnabled !== false && (
              <p className="mt-1 text-xs text-emerald-700 font-medium">
                Lipa Pole Pole available from {formatKsh(minDepositKsh)} initial deposit
              </p>
            )}
          </div>

          <p className="text-sm text-slate-600 leading-relaxed">{product.description}</p>

          <div className="space-y-2 text-xs text-slate-600 border-t border-b border-slate-100 py-4">
            <div className="flex items-center justify-between">
              <span className="inline-flex items-center gap-1.5 text-slate-500">
                <MapPin className="w-3.5 h-3.5" />
                Physical Shop
              </span>
              <button
                type="button"
                onClick={() => onOpenShop(product.shopId)}
                className="font-medium text-emerald-700 hover:underline"
              >
                {shop?.name || product.shopName} ({product.county}, {product.town})
              </button>
            </div>
            <div className="flex items-center justify-between">
              <span className="inline-flex items-center gap-1.5 text-slate-500">
                <Truck className="w-3.5 h-3.5" />
                Delivery
              </span>
              <span className="font-mono-num">
                {product.deliveryFeeKsh ? formatKsh(product.deliveryFeeKsh) : 'Calculated at dispatch'}
              </span>
            </div>
            {product.warranty && (
              <div className="flex items-center justify-between">
                <span className="inline-flex items-center gap-1.5 text-slate-500">
                  <ShieldCheck className="w-3.5 h-3.5" />
                  Warranty
                </span>
                <span>{product.warranty}</span>
              </div>
            )}
            {product.sku && (
              <div className="flex items-center justify-between">
                <span className="text-slate-500">SKU / Brand</span>
                <span className="font-mono-num">{product.brand} · {product.sku}</span>
              </div>
            )}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <button
              type="button"
              disabled={product.quantity <= 0}
              onClick={() => onBuyPolePole(product, 'LIPA_POLE_POLE')}
              className="py-2.5 px-4 bg-emerald-700 text-white text-sm font-medium rounded-lg hover:bg-emerald-800 transition-colors disabled:opacity-50"
            >
              Buy Pole Pole
            </button>
            <button
              type="button"
              disabled={product.quantity <= 0}
              onClick={() => onBuyPolePole(product, 'BUY_NOW')}
              className="py-2.5 px-4 bg-slate-900 text-white text-sm font-medium rounded-lg hover:bg-slate-800 transition-colors disabled:opacity-50"
            >
              Buy Now
            </button>
          </div>

          <div className="flex items-center gap-2 pt-1">
            <button
              type="button"
              onClick={() => onOpenShop(product.shopId)}
              className="flex-1 py-2 px-3 text-xs font-medium text-slate-700 border border-slate-200 rounded-lg hover:bg-slate-50 inline-flex items-center justify-center gap-1.5"
            >
              <MessageSquare className="w-3.5 h-3.5" />
              Contact Seller
            </button>
            <button
              type="button"
              onClick={handleWishlist}
              className={`py-2 px-3 text-xs font-medium border rounded-lg inline-flex items-center gap-1.5 ${
                isWishlisted
                  ? 'border-emerald-700 text-emerald-700 bg-emerald-50'
                  : 'border-slate-200 text-slate-700 hover:bg-slate-50'
              }`}
            >
              <Heart className={`w-3.5 h-3.5 ${isWishlisted ? 'fill-emerald-700' : ''}`} />
              <span>{isWishlisted ? 'Saved' : 'Wishlist'}</span>
            </button>
            <button
              type="button"
              onClick={handleShare}
              className="py-2 px-3 text-xs font-medium text-slate-700 border border-slate-200 rounded-lg hover:bg-slate-50 inline-flex items-center gap-1.5"
            >
              <Share2 className="w-3.5 h-3.5" />
              <span>Share</span>
            </button>
          </div>
        </div>
      </div>

      {/* Reviews */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 pt-6 border-t border-slate-200">
        <div className="lg:col-span-5 bg-white border border-slate-200 rounded-xl p-6">
          <h3 className="text-lg font-semibold text-slate-900">Write a Buyer Review</h3>
          <form onSubmit={handleReviewSubmit} className="mt-4 space-y-3">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Rating</label>
              <select
                value={rating}
                onChange={(e) => setRating(Number(e.target.value))}
                className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg bg-white"
              >
                <option value={5}>5 — Excellent quality and delivery</option>
                <option value={4}>4 — Good product</option>
                <option value={3}>3 — Fair</option>
                <option value={2}>2 — Below expectations</option>
                <option value={1}>1 — Poor</option>
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Comment</label>
              <textarea
                rows={3}
                required
                value={comment}
                onChange={(e) => setComment(e.target.value)}
                placeholder="Share your experience with the product and seller..."
                className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg"
              />
            </div>
            <button
              type="submit"
              disabled={submittingReview}
              className="px-4 py-2 bg-slate-900 text-white text-sm font-medium rounded-lg hover:bg-slate-800"
            >
              {submittingReview ? 'Posting...' : 'Post Review'}
            </button>
          </form>
        </div>

        <div className="lg:col-span-7 space-y-4">
          <h3 className="text-lg font-semibold text-slate-900">
            Verified Customer Reviews ({productReviews.length})
          </h3>
          {productReviews.length === 0 ? (
            <div className="bg-white border border-slate-200 rounded-xl p-6 text-sm text-slate-500">
              No reviews yet for this product. Be the first buyer to leave feedback after delivery.
            </div>
          ) : (
            productReviews.map((rev) => (
              <div key={rev.id} className="bg-white border border-slate-200 rounded-xl p-5">
                <div className="flex items-center justify-between text-xs text-slate-500">
                  <span className="font-semibold text-slate-900">{rev.authorName || 'Malipo Buyer'}</span>
                  <span className="inline-flex items-center gap-1 font-mono-num text-amber-600">
                    <Star className="w-3.5 h-3.5 fill-amber-500" />
                    {rev.rating}/5
                  </span>
                </div>
                <p className="mt-2 text-sm text-slate-700">{rev.comment}</p>
              </div>
            ))
          )}
        </div>
      </div>

      {/* Related Products */}
      {relatedProducts.length > 0 && (
        <div className="pt-6 border-t border-slate-200 space-y-4">
          <h3 className="text-lg font-semibold text-slate-900">More from Malipo Market</h3>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
            {relatedProducts.slice(0, 3).map((rp) => (
              <button
                key={rp.id}
                type="button"
                onClick={() => onSelectProduct(rp)}
                className="text-left bg-white border border-slate-200 rounded-xl overflow-hidden hover:-translate-y-0.5 transition-transform"
              >
                <div className="aspect-4/3 bg-slate-100">
                  {rp.images?.[0] && (
                    <img src={rp.images[0]} alt={rp.name} className="w-full h-full object-cover" />
                  )}
                </div>
                <div className="p-4">
                  <p className="text-xs text-slate-500">{rp.shopName}</p>
                  <p className="mt-1 text-sm font-semibold text-slate-900 truncate">{rp.name}</p>
                  <p className="mt-1 text-sm font-mono-num font-semibold text-emerald-700">
                    {formatKsh(rp.priceKsh)}
                  </p>
                </div>
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
};
