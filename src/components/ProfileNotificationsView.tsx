import React, { useState } from 'react';
import { doc, updateDoc } from 'firebase/firestore';
import { Bell, Heart, Shield, LogOut } from 'lucide-react';
import { toast } from 'sonner';
import { db } from '../lib/firebase';
import { formatKsh } from '../lib/money';
import { KENYA_COUNTIES } from '../data/kenyaCatalog';
import type { NotificationItem, Product, UserProfile, WishlistItem } from '../types/malipo';

interface Props {
  profile: UserProfile | null;
  notifications: NotificationItem[];
  wishlist: WishlistItem[];
  products: Product[];
  onSelectProduct: (p: Product) => void;
  onSignOut: () => void;
  onRequireAuth: () => void;
}

export const ProfileNotificationsView: React.FC<Props> = ({
  profile,
  notifications,
  wishlist,
  products,
  onSelectProduct,
  onSignOut,
  onRequireAuth,
}) => {
  const [fullName, setFullName] = useState(profile?.fullName || '');
  const [phone, setPhone] = useState(profile?.phone || '');
  const [county, setCounty] = useState(profile?.county || 'Nairobi');
  const [town, setTown] = useState(profile?.town || 'Westlands');
  const [twoFa, setTwoFa] = useState(Boolean(profile?.twoFactorEnabled));
  const [saving, setSaving] = useState(false);

  if (!profile) {
    return (
      <div className="bg-white border border-slate-200 rounded-xl p-10 text-center max-w-lg mx-auto">
        <h2 className="text-xl font-semibold text-slate-900">Sign in to manage your Account</h2>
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

  const savedProducts = products.filter((p) => wishlist.some((w) => w.productId === p.id));

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      await updateDoc(doc(db, 'users', profile.uid), {
        fullName: fullName.trim() || profile.fullName,
        phone: phone.trim(),
        county,
        town: town.trim(),
        twoFactorEnabled: twoFa,
        updatedAt: new Date().toISOString(),
      });
      toast.success('Profile settings updated');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Unable to save settings');
    } finally {
      setSaving(false);
    }
  };

  const markRead = async (id: string) => {
    await updateDoc(doc(db, 'notifications', id), { read: true });
  };

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-8">
      {/* Profile & Security */}
      <form onSubmit={handleSaveProfile} className="lg:col-span-5 bg-white border border-slate-200 rounded-xl p-6 space-y-4 h-fit">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Shield className="w-4 h-4 text-emerald-700" />
            <h2 className="text-base font-semibold text-slate-900">Profile & Security</h2>
          </div>
          <button
            type="button"
            onClick={onSignOut}
            className="text-xs font-medium text-red-600 hover:underline inline-flex items-center gap-1"
          >
            <LogOut className="w-3.5 h-3.5" />
            <span>Sign Out</span>
          </button>
        </div>

        <div className="text-xs text-slate-500 font-mono-num bg-slate-50 border border-slate-200 rounded-lg p-3 space-y-1">
          <p>User ID: {profile.userId}</p>
          <p>Wallet ID: {profile.walletId}</p>
          <p>Email: {profile.email}</p>
        </div>

        <div>
          <label className="block text-xs font-medium text-slate-700 mb-1">Full Name</label>
          <input
            type="text"
            value={fullName}
            onChange={(e) => setFullName(e.target.value)}
            className="w-full px-3.5 py-2 text-sm border border-slate-200 rounded-lg"
          />
        </div>
        <div>
          <label className="block text-xs font-medium text-slate-700 mb-1">Phone Number</label>
          <input
            type="text"
            value={phone}
            onChange={(e) => setPhone(e.target.value)}
            placeholder="+254 7..."
            className="w-full px-3.5 py-2 text-sm border border-slate-200 rounded-lg"
          />
        </div>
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
            value={town}
            onChange={(e) => setTown(e.target.value)}
            placeholder="Town"
            className="px-3 py-2 text-sm border border-slate-200 rounded-lg"
          />
        </div>

        <label className="flex items-center gap-2.5 text-xs text-slate-700 pt-1">
          <input
            type="checkbox"
            checked={twoFa}
            onChange={(e) => setTwoFa(e.target.checked)}
            className="rounded border-slate-300 text-emerald-700"
          />
          <span>Require Two-Factor Security Verification on High-Value Transfers</span>
        </label>

        <button
          type="submit"
          disabled={saving}
          className="px-4 py-2 bg-emerald-700 text-white text-sm font-medium rounded-lg hover:bg-emerald-800"
        >
          {saving ? 'Saving...' : 'Save Settings'}
        </button>
      </form>

      {/* Notifications & Wishlist */}
      <div className="lg:col-span-7 space-y-6">
        <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
          <div className="flex items-center gap-2">
            <Bell className="w-4 h-4 text-emerald-700" />
            <h2 className="text-base font-semibold text-slate-900">
              Real-Time Notifications ({notifications.length})
            </h2>
          </div>
          {notifications.length === 0 ? (
            <p className="text-sm text-slate-500">No notifications yet.</p>
          ) : (
            <div className="divide-y divide-slate-100 max-h-80 overflow-y-auto">
              {notifications.map((n) => (
                <div key={n.id} className="py-3 flex items-start justify-between gap-3 text-xs">
                  <div>
                    <p className={`font-semibold ${n.read ? 'text-slate-600' : 'text-slate-900'}`}>{n.title}</p>
                    <p className="text-slate-600 mt-0.5">{n.body}</p>
                  </div>
                  {!n.read && (
                    <button
                      type="button"
                      onClick={() => markRead(n.id)}
                      className="text-emerald-700 hover:underline shrink-0"
                    >
                      Mark read
                    </button>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
          <div className="flex items-center gap-2">
            <Heart className="w-4 h-4 text-emerald-700" />
            <h2 className="text-base font-semibold text-slate-900">Saved Wishlist ({savedProducts.length})</h2>
          </div>
          {savedProducts.length === 0 ? (
            <p className="text-sm text-slate-500">No saved items yet. Tap Wishlist on any product page.</p>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              {savedProducts.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => onSelectProduct(p)}
                  className="text-left border border-slate-200 rounded-lg p-3 hover:bg-slate-50 flex items-center gap-3"
                >
                  {p.images?.[0] && (
                    <img src={p.images[0]} alt={p.name} className="w-12 h-12 rounded object-cover shrink-0" />
                  )}
                  <div className="min-w-0">
                    <p className="text-xs font-semibold text-slate-900 truncate">{p.name}</p>
                    <p className="text-xs font-mono-num text-emerald-700">{formatKsh(p.priceKsh)}</p>
                  </div>
                </button>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
