import React, { useMemo, useRef, useState } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import validator from 'validator';
import numeral from 'numeral';
import sumBy from 'lodash/sumBy';
import { flexRender } from '@tanstack/react-table';
import {
  legacyCreateColumnHelper as createColumnHelper,
  getCoreRowModel,
  useLegacyTable as useReactTable,
  type LegacyColumnDef,
} from '@tanstack/react-table/legacy';
import { useVirtualizer } from '@tanstack/react-virtual';
import {
  ResponsiveContainer,
  BarChart,
  Bar,
  XAxis,
  YAxis,
  Tooltip,
  CartesianGrid,
} from 'recharts';
import {
  Store,
  Plus,
  Pencil,
  Trash2,
  Eye,
  EyeOff,
  Lock,
  BarChart3,
  X,
  CheckCircle2,
  AlertTriangle,
  MapPin,
  Package,
} from 'lucide-react';
import { toast } from 'sonner';
import { formatKsh } from '../lib/money';
import {
  createSellerProduct,
  createSellerShop,
  deleteSellerProduct,
  updateSellerProduct,
  updateSellerShop,
} from '../lib/malipoEngine';
import {
  POLEPOLE_LOCK_MESSAGE,
  SAFE_DELETE_CONFIRM_MESSAGE,
  computeProductProtection,
  isActivePolepoleOrder,
} from '../lib/productProtection';
import { KENYA_COUNTIES } from '../data/kenyaCatalog';
import { DropzoneMediaUploader, type ProcessedMediaVariant } from './DropzoneMediaUploader';
import type { Category, DisputeCase, Order, Product, Shop, UserProfile } from '../types/malipo';

const DELIVERY_OPTION_LIST = [
  'Same-Day Nairobi Courier',
  'Nationwide G4S / Fargo',
  'In-Store Pickup',
  'Matatu Parcel Dispatch',
];

const PAYMENT_OPTION_LIST = [
  'Lipa Pole Pole Escrow',
  'Pay Full in KSH',
  'FloatLink Secured Settlement',
];

const shopSchema = z.object({
  name: z.string().trim().min(3, 'Shop name must be at least 3 characters'),
  description: z.string().trim().min(10, 'Add a brief description of what you sell'),
  shopCategory: z.string().min(2, 'Select a shop category'),
  county: z.string().min(2, 'Select a county'),
  town: z.string().trim().min(2, 'Enter town or estate'),
  address: z.string().trim().min(4, 'Enter building, street, or shop number'),
  phone: z
    .string()
    .trim()
    .min(9, 'Enter a valid Kenyan phone number')
    .refine((val) => /^[\d+\s()-]{9,20}$/.test(val), 'Invalid phone format'),
  email: z
    .string()
    .trim()
    .refine((val) => validator.isEmail(val), 'Enter a valid business email'),
  businessHours: z.string().trim().min(4, 'Enter business hours'),
});

type ShopFormValues = z.infer<typeof shopSchema>;

const productSchema = z.object({
  name: z.string().trim().min(3, 'Product name is required'),
  description: z.string().trim().min(8, 'Product description is required'),
  priceKsh: z.coerce.number().min(100, 'Minimum price is KSH 100'),
  discountPercent: z.coerce.number().min(0).max(90).optional().default(0),
  category: z.string().min(2),
  subcategory: z.string().optional(),
  quantity: z.coerce.number().int().min(0, 'Stock cannot be negative'),
  brand: z.string().trim().optional(),
  specifications: z.string().trim().optional(),
  deliveryFeeKsh: z.coerce.number().min(0).optional().default(0),
  warranty: z.string().trim().optional(),
  minDepositPercent: z.coerce.number().min(10).max(100).optional().default(20),
  videoUrl: z.string().trim().optional(),
  status: z.enum(['ACTIVE', 'DRAFT', 'HIDDEN', 'OUT_OF_STOCK']).default('ACTIVE'),
});

type ProductFormValues = z.infer<typeof productSchema>;

interface Props {
  profile: UserProfile;
  myShop: Shop | null;
  products: Product[];
  orders: Order[];
  disputes: DisputeCase[];
  categories: Category[];
  onShopCreated?: (shop: Shop) => void;
  onOptimisticProductAdd?: (product: Product) => void;
  onOptimisticProductUpdate?: (productId: string, patch: Partial<Product>) => void;
  onOptimisticProductDelete?: (productId: string) => void;
}

interface ProductRow {
  product: Product;
  protection: ReturnType<typeof computeProductProtection>;
}

const columnHelper = createColumnHelper<ProductRow>();

export const MarketShopDashboard: React.FC<Props> = ({
  profile,
  myShop,
  products,
  orders,
  disputes,
  categories,
  onShopCreated,
  onOptimisticProductAdd,
  onOptimisticProductUpdate,
  onOptimisticProductDelete,
}) => {
  const [logoVariants, setLogoVariants] = useState<ProcessedMediaVariant[]>([]);
  const [deliveryOptions, setDeliveryOptions] = useState<string[]>([
    'Same-Day Nairobi Courier',
    'Nationwide G4S / Fargo',
  ]);
  const [paymentOptions, setPaymentOptions] = useState<string[]>([
    'Lipa Pole Pole Escrow',
    'Pay Full in KSH',
  ]);
  const [creatingShop, setCreatingShop] = useState(false);

  const [showAnalytics, setShowAnalytics] = useState(true);
  const [showAddModal, setShowAddModal] = useState(false);
  const [showEditShopModal, setShowEditShopModal] = useState(false);
  const [editShopLogo, setEditShopLogo] = useState<ProcessedMediaVariant[]>([]);
  const [editDeliveryOptions, setEditDeliveryOptions] = useState<string[]>([]);
  const [editPaymentOptions, setEditPaymentOptions] = useState<string[]>([]);
  const [savingShopEdit, setSavingShopEdit] = useState(false);
  const [addMedia, setAddMedia] = useState<ProcessedMediaVariant[]>([]);
  const [editingProduct, setEditingProduct] = useState<Product | null>(null);
  const [editMedia, setEditMedia] = useState<ProcessedMediaVariant[]>([]);
  const [deletingProduct, setDeletingProduct] = useState<Product | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [submittingProduct, setSubmittingProduct] = useState(false);

  const tableContainerRef = useRef<HTMLDivElement>(null);

  // Create Shop Form
  const shopForm = useForm<ShopFormValues>({
    resolver: zodResolver(shopSchema),
    defaultValues: {
      name: '',
      description: '',
      shopCategory: categories[0]?.name || 'Electronics',
      county: profile.county || 'Nairobi',
      town: profile.town || 'Westlands',
      address: '',
      phone: profile.phone || '+254 7',
      email: profile.email || '',
      businessHours: 'Mon - Sat · 8:30 AM - 6:30 PM',
    },
  });

  // Edit Shop Form
  const editShopForm = useForm<ShopFormValues>({
    resolver: zodResolver(shopSchema),
  });

  // Add Product Form
  const addForm = useForm<ProductFormValues>({
    resolver: zodResolver(productSchema) as never,
    defaultValues: {
      name: '',
      description: '',
      priceKsh: 15000,
      discountPercent: 0,
      category: categories[0]?.name || 'Electronics',
      subcategory: categories[0]?.subcategories?.[0] || 'General',
      quantity: 5,
      brand: '',
      specifications: '',
      deliveryFeeKsh: 350,
      warranty: '12 Months Warranty',
      minDepositPercent: 20,
      videoUrl: '',
      status: 'ACTIVE',
    },
  });

  // Edit Product Form
  const editForm = useForm<ProductFormValues>({
    resolver: zodResolver(productSchema) as never,
  });

  const myProducts = useMemo(() => {
    if (!myShop) return [];
    return products.filter(
      (p) => (p.shopId === myShop.id || p.ownerUid === profile.uid) && p.status !== 'REMOVED'
    );
  }, [products, myShop, profile.uid]);

  const myOrders = useMemo(() => {
    if (!myShop) return [];
    return orders.filter((o) => o.sellerUid === profile.uid || o.shopId === myShop.id);
  }, [orders, myShop, profile.uid]);

  const rows: ProductRow[] = useMemo(
    () =>
      myProducts.map((product) => ({
        product,
        protection: computeProductProtection(product, myOrders, disputes),
      })),
    [myProducts, myOrders, disputes]
  );

  const lockedCount = useMemo(
    () => rows.filter((r) => r.protection.isLocked).length,
    [rows]
  );

  const pendingOrdersCount = useMemo(
    () =>
      myOrders.filter((o) =>
        ['CREATED', 'PENDING_SHOP_APPROVAL', 'WAITING_FOR_SHOP'].includes(o.status)
      ).length,
    [myOrders]
  );

  const escrowOrdersCount = useMemo(
    () => myOrders.filter((o) => (o.escrowBalanceKsh || 0) > 0).length,
    [myOrders]
  );

  const polepoleOrdersCount = useMemo(
    () =>
      myOrders.filter(
        (o) => o.purchaseMode === 'LIPA_POLE_POLE' && isActivePolepoleOrder(o)
      ).length,
    [myOrders]
  );

  const settledRevenueKsh = useMemo(
    () =>
      sumBy(
        myOrders.filter((o) => o.status === 'RELEASED'),
        (o) => Math.round((o.totalPriceKsh || 0) * 0.99)
      ),
    [myOrders]
  );

  const escrowLockedKsh = useMemo(
    () =>
      sumBy(
        myOrders.filter((o) => isActivePolepoleOrder(o)),
        (o) => o.escrowBalanceKsh || 0
      ),
    [myOrders]
  );

  const chartData = useMemo(() => {
    const byStatus = new Map<string, number>();
    myProducts.forEach((p) => {
      byStatus.set(p.category, (byStatus.get(p.category) || 0) + p.priceKsh * Math.max(1, p.quantity));
    });
    if (byStatus.size === 0) {
      return [
        { label: 'Released', ksh: Math.round(settledRevenueKsh) },
        { label: 'In Escrow', ksh: Math.round(escrowLockedKsh) },
      ];
    }
    return Array.from(byStatus.entries())
      .slice(0, 6)
      .map(([label, ksh]) => ({ label: label.slice(0, 12), ksh }));
  }, [myProducts, settledRevenueKsh, escrowLockedKsh]);

  const toggleOption = (list: string[], value: string, setter: (next: string[]) => void) => {
    if (list.includes(value)) {
      if (list.length === 1) return;
      setter(list.filter((v) => v !== value));
    } else {
      setter([...list, value]);
    }
  };

  const handleCreateShop = shopForm.handleSubmit(async (values) => {
    setCreatingShop(true);
    try {
      const created = await createSellerShop({
        ownerUid: profile.uid,
        ownerName: profile.fullName,
        name: values.name,
        description: values.description,
        shopCategory: values.shopCategory,
        county: values.county,
        town: values.town,
        address: values.address,
        phone: values.phone,
        email: values.email,
        businessHours: values.businessHours,
        deliveryOptions,
        paymentOptions,
        logoUrl: logoVariants[0]?.thumbnailDataUrl || '',
        bannerUrl: logoVariants[0]?.mediumDataUrl || '',
      });
      onShopCreated?.(created);
      toast.success(`Shop "${created.name}" is now live on Malipo Market`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Unable to create shop');
    } finally {
      setCreatingShop(false);
    }
  });

  const openEditShopModal = () => {
    if (!myShop) return;
    editShopForm.reset({
      name: myShop.name,
      description: myShop.description || '',
      shopCategory: myShop.shopCategory || categories[0]?.name || 'General Retail',
      county: myShop.county,
      town: myShop.town,
      address: myShop.address,
      phone: myShop.phone || '',
      email: myShop.email || profile.email,
      businessHours: myShop.businessHours || 'Mon - Sat · 8:30 AM - 6:30 PM',
    });
    setEditDeliveryOptions(
      myShop.deliveryOptions?.length ? myShop.deliveryOptions : ['Same-Day Nairobi Courier']
    );
    setEditPaymentOptions(
      myShop.paymentOptions?.length ? myShop.paymentOptions : ['Lipa Pole Pole Escrow', 'Pay Full in KSH']
    );
    setEditShopLogo([]);
    setShowEditShopModal(true);
  };

  const handleSaveShopEdit = editShopForm.handleSubmit(async (values) => {
    if (!myShop) return;
    setSavingShopEdit(true);
    try {
      const updates: Partial<Shop> = {
        name: values.name,
        description: values.description,
        shopCategory: values.shopCategory,
        county: values.county,
        town: values.town,
        address: values.address,
        phone: values.phone,
        email: values.email,
        businessHours: values.businessHours,
        deliveryOptions: editDeliveryOptions,
        paymentOptions: editPaymentOptions,
      };
      if (editShopLogo[0]) {
        updates.logoUrl = editShopLogo[0].thumbnailDataUrl;
        updates.bannerUrl = editShopLogo[0].mediumDataUrl;
      }
      await updateSellerShop(myShop.id, updates, profile.uid, profile.fullName);
      onShopCreated?.({ ...myShop, ...updates });
      setShowEditShopModal(false);
      toast.success('Shop details updated');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Unable to update shop details');
    } finally {
      setSavingShopEdit(false);
    }
  });

  const openEditModal = (row: ProductRow) => {
    if (row.protection.isLocked) {
      toast.error(POLEPOLE_LOCK_MESSAGE);
      return;
    }
    const p = row.product;
    setEditingProduct(p);
    setEditMedia([]);
    editForm.reset({
      name: p.name,
      description: p.description || '',
      priceKsh: p.priceKsh,
      discountPercent: p.discountPercent || 0,
      category: p.category,
      subcategory: p.subcategory || 'General',
      quantity: p.quantity,
      brand: p.brand || '',
      specifications: p.specifications || '',
      deliveryFeeKsh: p.deliveryFeeKsh || 0,
      warranty: p.warranty || '',
      minDepositPercent: p.minDepositPercent || 20,
      videoUrl: p.videos?.[0] || '',
      status:
        p.status === 'DRAFT' || p.status === 'HIDDEN' || p.status === 'OUT_OF_STOCK'
          ? p.status
          : 'ACTIVE',
    });
  };

  const handleToggleVisibility = async (row: ProductRow) => {
    if (row.protection.isLocked) {
      toast.error(POLEPOLE_LOCK_MESSAGE);
      return;
    }
    const p = row.product;
    const nextStatus: Product['status'] =
      p.status === 'HIDDEN' || p.status === 'DRAFT'
        ? p.quantity > 0
          ? 'ACTIVE'
          : 'OUT_OF_STOCK'
        : 'HIDDEN';

    setBusyId(p.id);
    onOptimisticProductUpdate?.(p.id, { status: nextStatus });
    try {
      await updateSellerProduct(p.id, { status: nextStatus }, profile.uid, profile.fullName);
      toast.success(
        nextStatus === 'HIDDEN'
          ? `"${p.name}" hidden from public catalog`
          : `"${p.name}" published live`
      );
    } catch (err) {
      // Rollback optimistic change
      onOptimisticProductUpdate?.(p.id, { status: p.status });
      toast.error(err instanceof Error ? err.message : 'Unable to update visibility');
    } finally {
      setBusyId(null);
    }
  };

  const handleSaveAddProduct = (targetStatus: 'ACTIVE' | 'DRAFT') =>
    addForm.handleSubmit(async (values) => {
      if (!myShop) return;
      setSubmittingProduct(true);
      try {
        if (targetStatus === 'ACTIVE' && addMedia.length === 0) {
          toast.error('Please upload at least one product photo before publishing, or save as a draft.');
          setSubmittingProduct(false);
          return;
        }
        const images = addMedia.map((m) => m.mediumDataUrl);
        const videos = values.videoUrl?.trim() ? [values.videoUrl.trim()] : [];
        const finalStatus: Product['status'] =
          targetStatus === 'DRAFT'
            ? 'DRAFT'
            : values.quantity > 0
            ? 'ACTIVE'
            : 'OUT_OF_STOCK';

        const created = await createSellerProduct({
          shopId: myShop.id,
          shopName: myShop.name,
          ownerUid: profile.uid,
          name: values.name,
          description: values.description,
          priceKsh: Number(values.priceKsh),
          discountPercent: Number(values.discountPercent || 0),
          category: values.category,
          subcategory: values.subcategory || 'General',
          brand: values.brand?.trim() || 'Independent Seller',
          model: 'Standard',
          condition: 'New',
          quantity: Number(values.quantity),
          sku: `SKU-${Date.now().toString().slice(-6)}`,
          warranty: values.warranty?.trim() || '12 Months Warranty',
          specifications: values.specifications?.trim() || '',
          deliveryInfo: `Dispatched from ${myShop.town}, ${myShop.county}`,
          deliveryFeeKsh: Number(values.deliveryFeeKsh || 0),
          deliveryRegions: [myShop.county, 'Nairobi'],
          county: myShop.county,
          town: myShop.town,
          images,
          videos,
          featured: true,
          trending: false,
          lipaPolePoleEnabled: true,
          minDepositPercent: Number(values.minDepositPercent || 20),
          status: finalStatus,
        });
        onOptimisticProductAdd?.(created);
        setShowAddModal(false);
        setAddMedia([]);
        addForm.reset();
        toast.success(
          finalStatus === 'DRAFT'
            ? `Draft "${created.name}" saved`
            : `"${created.name}" published to Market`
        );
      } catch (err) {
        toast.error(err instanceof Error ? err.message : 'Unable to save product');
      } finally {
        setSubmittingProduct(false);
      }
    });

  const handleSaveEdit = editForm.handleSubmit(async (values) => {
    if (!editingProduct) return;
    setSubmittingProduct(true);
    const prevSnapshot = { ...editingProduct };
    const nextImages =
      editMedia.length > 0 ? editMedia.map((m) => m.mediumDataUrl) : editingProduct.images;
    const nextVideos = values.videoUrl?.trim() ? [values.videoUrl.trim()] : editingProduct.videos || [];
    const patch: Partial<Product> = {
      name: values.name,
      description: values.description,
      priceKsh: Number(values.priceKsh),
      discountPercent: Number(values.discountPercent || 0),
      category: values.category,
      subcategory: values.subcategory || 'General',
      quantity: Number(values.quantity),
      brand: values.brand?.trim() || editingProduct.brand,
      specifications: values.specifications?.trim() || '',
      deliveryFeeKsh: Number(values.deliveryFeeKsh || 0),
      warranty: values.warranty?.trim() || '',
      minDepositPercent: Number(values.minDepositPercent || 20),
      images: nextImages,
      videos: nextVideos,
      status:
        values.status === 'ACTIVE' && Number(values.quantity) === 0
          ? 'OUT_OF_STOCK'
          : values.status,
    };

    // Optimistic update immediately
    onOptimisticProductUpdate?.(editingProduct.id, patch);

    try {
      await updateSellerProduct(editingProduct.id, patch, profile.uid, profile.fullName);
      toast.success(`Updated "${values.name}"`);
      setEditingProduct(null);
    } catch (err) {
      // Revert optimistic update on server failure
      onOptimisticProductUpdate?.(editingProduct.id, prevSnapshot);
      toast.error(err instanceof Error ? err.message : 'Unable to save product updates');
    } finally {
      setSubmittingProduct(false);
    }
  });

  const handleConfirmDelete = async () => {
    if (!deletingProduct) return;
    const protection = computeProductProtection(deletingProduct, myOrders, disputes);
    if (protection.isLocked) {
      toast.error(POLEPOLE_LOCK_MESSAGE);
      setDeletingProduct(null);
      return;
    }

    setBusyId(deletingProduct.id);
    try {
      await deleteSellerProduct(deletingProduct.id, profile.uid, profile.fullName);
      onOptimisticProductDelete?.(deletingProduct.id);
      toast.success(`Removed "${deletingProduct.name}" from your shop`);
      setDeletingProduct(null);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Unable to delete product');
    } finally {
      setBusyId(null);
    }
  };

  const columns = useMemo(
    () => [
      columnHelper.accessor((r) => r.product.name, {
        id: 'product',
        header: 'Product',
        cell: (info) => {
          const { product, protection } = info.row.original;
          return (
            <div className="flex items-center gap-3 min-w-[200px]">
              {product.images?.[0] ? (
                <img
                  src={product.images[0]}
                  alt={product.name}
                  loading="lazy"
                  referrerPolicy="no-referrer"
                  className="w-10 h-10 rounded-lg object-cover bg-slate-100 shrink-0"
                />
              ) : (
                <div className="w-10 h-10 rounded-lg bg-slate-100 text-slate-400 flex items-center justify-center shrink-0">
                  <Package className="w-4 h-4" />
                </div>
              )}
              <div className="min-w-0">
                <div className="flex items-center gap-1.5">
                  <span className="font-medium text-slate-900 truncate">{product.name}</span>
                  {protection.isLocked && (
                    <Lock className="w-3.5 h-3.5 text-amber-700 shrink-0" aria-label="Locked" />
                  )}
                </div>
                <p className="text-[11px] text-slate-500 truncate">
                  {product.category}
                  {product.brand ? ` · ${product.brand}` : ''}
                </p>
              </div>
            </div>
          );
        },
      }),
      columnHelper.accessor((r) => r.product.priceKsh, {
        id: 'price',
        header: 'Price',
        cell: (info) => {
          const p = info.row.original.product;
          return (
            <div className="font-mono-num">
              <p className="font-semibold text-slate-900">{formatKsh(p.priceKsh)}</p>
              {p.discountPercent ? (
                <p className="text-[11px] text-emerald-700">-{p.discountPercent}% discount</p>
              ) : null}
            </div>
          );
        },
      }),
      columnHelper.accessor((r) => r.product.quantity, {
        id: 'stock',
        header: 'Stock',
        cell: (info) => (
          <span className="font-mono-num text-slate-700">
            {numeral(info.getValue()).format('0,0')}
          </span>
        ),
      }),
      columnHelper.display({
        id: 'protection',
        header: 'Status & Protection',
        cell: (info) => {
          const { product, protection } = info.row.original;
          return (
            <div className="flex flex-col gap-1">
              <span
                className={`text-xs font-medium ${
                  product.status === 'ACTIVE'
                    ? 'text-emerald-700'
                    : product.status === 'DRAFT'
                    ? 'text-slate-600'
                    : product.status === 'HIDDEN'
                    ? 'text-slate-500'
                    : 'text-amber-700'
                }`}
              >
                {product.status}
              </span>
              {protection.isLocked ? (
                <span className="inline-flex items-center gap-1 text-[11px] font-medium text-amber-800 bg-amber-50 border border-amber-200 px-2 py-0.5 rounded-md w-fit whitespace-nowrap">
                  <Lock className="w-3 h-3 shrink-0" />
                  Active Polepole Contracts
                </span>
              ) : (
                <span className="text-[11px] text-slate-400">Unlocked</span>
              )}
            </div>
          );
        },
      }),
      columnHelper.display({
        id: 'actions',
        header: 'Actions',
        cell: (info) => {
          const row = info.row.original;
          const locked = row.protection.isLocked;
          const isBusy = busyId === row.product.id;
          return (
            <div className="flex items-center justify-end gap-1.5">
              <button
                type="button"
                disabled={locked || isBusy}
                title={locked ? POLEPOLE_LOCK_MESSAGE : 'Edit product'}
                onClick={() => openEditModal(row)}
                className="px-2.5 py-1.5 text-xs font-medium rounded-md border border-slate-200 text-slate-700 hover:bg-slate-50 inline-flex items-center gap-1 disabled:opacity-45 disabled:cursor-not-allowed whitespace-nowrap"
              >
                <Pencil className="w-3.5 h-3.5" />
                Edit
              </button>
              <button
                type="button"
                disabled={locked || isBusy}
                title={
                  locked
                    ? POLEPOLE_LOCK_MESSAGE
                    : row.product.status === 'HIDDEN' || row.product.status === 'DRAFT'
                    ? 'Publish product'
                    : 'Hide product'
                }
                onClick={() => void handleToggleVisibility(row)}
                className="px-2.5 py-1.5 text-xs font-medium rounded-md border border-slate-200 text-slate-700 hover:bg-slate-50 inline-flex items-center gap-1 disabled:opacity-45 disabled:cursor-not-allowed whitespace-nowrap"
              >
                {row.product.status === 'HIDDEN' || row.product.status === 'DRAFT' ? (
                  <>
                    <Eye className="w-3.5 h-3.5" />
                    {row.product.status === 'DRAFT' ? 'Publish' : 'Unhide'}
                  </>
                ) : (
                  <>
                    <EyeOff className="w-3.5 h-3.5" />
                    Hide
                  </>
                )}
              </button>
              <button
                type="button"
                disabled={locked || isBusy}
                title={locked ? POLEPOLE_LOCK_MESSAGE : 'Delete product'}
                onClick={() => setDeletingProduct(row.product)}
                className="px-2.5 py-1.5 text-xs font-medium rounded-md border border-red-200 text-red-600 hover:bg-red-50 inline-flex items-center gap-1 disabled:opacity-45 disabled:cursor-not-allowed whitespace-nowrap"
              >
                <Trash2 className="w-3.5 h-3.5" />
                Delete
              </button>
            </div>
          );
        },
      }),
    ],
    [busyId, myOrders, disputes]
  );

  const table = useReactTable({
    data: rows,
    columns: columns as LegacyColumnDef<ProductRow, unknown>[],
    getCoreRowModel: getCoreRowModel(),
  });

  const tableRows = table.getRowModel().rows;
  const rowVirtualizer = useVirtualizer({
    count: tableRows.length,
    getScrollElement: () => tableContainerRef.current,
    estimateSize: () => 68,
    overscan: 8,
  });

  // CREATE SHOP VIEW (user does not own a shop yet)
  if (!myShop) {
    return (
      <section className="bg-white border border-slate-200 rounded-xl p-6 sm:p-8 space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-100 pb-4">
          <div className="flex items-start gap-3">
            <div className="p-2.5 rounded-lg bg-emerald-50 text-emerald-700 shrink-0">
              <Store className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-xl font-semibold text-slate-900">Create Your Malipo Shop</h2>
              <p className="text-sm text-slate-500">
                Register your physical Kenyan storefront to list products and accept escrowed Lipa Pole Pole payments.
              </p>
            </div>
          </div>
          <span className="text-xs text-slate-500 whitespace-nowrap shrink-0">
            One verified shop per account
          </span>
        </div>

        <form onSubmit={handleCreateShop} className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          <div className="lg:col-span-8 space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Shop Name</label>
                <input
                  {...shopForm.register('name')}
                  placeholder="e.g. Rift Valley Electronics"
                  className="w-full px-3.5 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-600"
                />
                {shopForm.formState.errors.name && (
                  <p className="mt-1 text-xs text-red-600">{shopForm.formState.errors.name.message}</p>
                )}
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Shop Category</label>
                <select
                  {...shopForm.register('shopCategory')}
                  className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg bg-white"
                >
                  {categories.map((c) => (
                    <option key={c.id} value={c.name}>{c.name}</option>
                  ))}
                  <option value="General Retail">General Retail</option>
                </select>
              </div>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Shop Description</label>
              <textarea
                {...shopForm.register('description')}
                rows={2}
                placeholder="Describe your products, warranties, and customer service..."
                className="w-full px-3.5 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-600"
              />
              {shopForm.formState.errors.description && (
                <p className="mt-1 text-xs text-red-600">{shopForm.formState.errors.description.message}</p>
              )}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">County</label>
                <select
                  {...shopForm.register('county')}
                  className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg bg-white"
                >
                  {KENYA_COUNTIES.map((c) => (
                    <option key={c} value={c}>{c}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Town / Estate</label>
                <input
                  {...shopForm.register('town')}
                  placeholder="Westlands"
                  className="w-full px-3.5 py-2 text-sm border border-slate-200 rounded-lg"
                />
                {shopForm.formState.errors.town && (
                  <p className="mt-1 text-xs text-red-600">{shopForm.formState.errors.town.message}</p>
                )}
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Physical Address</label>
                <input
                  {...shopForm.register('address')}
                  placeholder="Building, Floor, Shop No."
                  className="w-full px-3.5 py-2 text-sm border border-slate-200 rounded-lg"
                />
                {shopForm.formState.errors.address && (
                  <p className="mt-1 text-xs text-red-600">{shopForm.formState.errors.address.message}</p>
                )}
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Phone Number</label>
                <input
                  {...shopForm.register('phone')}
                  placeholder="+254 712 345 678"
                  className="w-full px-3.5 py-2 text-sm border border-slate-200 rounded-lg"
                />
                {shopForm.formState.errors.phone && (
                  <p className="mt-1 text-xs text-red-600">{shopForm.formState.errors.phone.message}</p>
                )}
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Business Email</label>
                <input
                  {...shopForm.register('email')}
                  placeholder="shop@domain.co.ke"
                  className="w-full px-3.5 py-2 text-sm border border-slate-200 rounded-lg"
                />
                {shopForm.formState.errors.email && (
                  <p className="mt-1 text-xs text-red-600">{shopForm.formState.errors.email.message}</p>
                )}
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Business Hours</label>
                <input
                  {...shopForm.register('businessHours')}
                  placeholder="Mon - Sat · 8:30 AM - 6:30 PM"
                  className="w-full px-3.5 py-2 text-sm border border-slate-200 rounded-lg"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-2">
              <div>
                <p className="text-xs font-medium text-slate-700 mb-2">Delivery Options</p>
                <div className="space-y-1.5">
                  {DELIVERY_OPTION_LIST.map((opt) => (
                    <label key={opt} className="flex items-center gap-2 text-xs text-slate-700">
                      <input
                        type="checkbox"
                        checked={deliveryOptions.includes(opt)}
                        onChange={() => toggleOption(deliveryOptions, opt, setDeliveryOptions)}
                        className="rounded border-slate-300 text-emerald-700 focus:ring-emerald-600"
                      />
                      <span>{opt}</span>
                    </label>
                  ))}
                </div>
              </div>
              <div>
                <p className="text-xs font-medium text-slate-700 mb-2">Payment Options</p>
                <div className="space-y-1.5">
                  {PAYMENT_OPTION_LIST.map((opt) => (
                    <label key={opt} className="flex items-center gap-2 text-xs text-slate-700">
                      <input
                        type="checkbox"
                        checked={paymentOptions.includes(opt)}
                        onChange={() => toggleOption(paymentOptions, opt, setPaymentOptions)}
                        className="rounded border-slate-300 text-emerald-700 focus:ring-emerald-600"
                      />
                      <span>{opt}</span>
                    </label>
                  ))}
                </div>
              </div>
            </div>
          </div>

          <div className="lg:col-span-4 flex flex-col justify-between gap-4">
            <DropzoneMediaUploader
              label="Upload Shop Logo (Optional)"
              maxFiles={1}
              onMediaReady={setLogoVariants}
            />
            <button
              type="submit"
              disabled={creatingShop}
              className="w-full py-2.5 bg-emerald-700 text-white text-sm font-medium rounded-lg hover:bg-emerald-800 transition-colors disabled:opacity-60"
            >
              {creatingShop ? 'Creating Shop...' : 'Create Shop & Launch Dashboard'}
            </button>
          </div>
        </form>
      </section>
    );
  }

  // EXISTING SHOP MANAGEMENT DASHBOARD
  return (
    <section className="bg-white border border-slate-200 rounded-xl p-6 space-y-6">
      {/* Header */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 border-b border-slate-100 pb-5">
        <div className="flex items-center gap-4">
          {myShop.logoUrl ? (
            <img
              src={myShop.logoUrl}
              alt={myShop.name}
              loading="lazy"
              referrerPolicy="no-referrer"
              className="w-14 h-14 rounded-xl object-cover bg-slate-100 border border-slate-200 shrink-0"
            />
          ) : (
            <div className="w-14 h-14 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-800 flex items-center justify-center text-lg font-semibold shrink-0">
              {myShop.name.slice(0, 2).toUpperCase()}
            </div>
          )}
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-xl font-semibold text-slate-900">{myShop.name}</h2>
              <span className={`text-xs font-medium inline-flex items-center gap-1 ${
                myShop.status === 'SUSPENDED' ? 'text-red-700' : 'text-emerald-700'
              }`}>
                <CheckCircle2 className="w-3.5 h-3.5" />
                {myShop.status === 'SUSPENDED' ? 'Suspended' : 'Verified Shop'}
              </span>
            </div>
            <p className="mt-0.5 text-xs text-slate-500 flex flex-wrap items-center gap-x-2 gap-y-0.5">
              <span>{myShop.shopCategory || 'General Retail'}</span>
              <span aria-hidden="true">·</span>
              <span className="inline-flex items-center gap-1">
                <MapPin className="w-3 h-3" />
                {myShop.town}, {myShop.county}
              </span>
              <span aria-hidden="true">·</span>
              <span>{myShop.businessHours}</span>
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={openEditShopModal}
            disabled={myShop.status === 'SUSPENDED'}
            className="px-3.5 py-2 text-xs font-medium border border-slate-200 rounded-lg text-slate-700 hover:bg-slate-50 inline-flex items-center gap-1.5 whitespace-nowrap disabled:opacity-50"
          >
            <Pencil className="w-3.5 h-3.5" />
            Edit Shop
          </button>
          <button
            type="button"
            onClick={() => setShowAnalytics((v) => !v)}
            className="px-3.5 py-2 text-xs font-medium border border-slate-200 rounded-lg text-slate-700 hover:bg-slate-50 inline-flex items-center gap-1.5 whitespace-nowrap"
          >
            <BarChart3 className="w-3.5 h-3.5" />
            {showAnalytics ? 'Hide Analytics' : 'Analytics'}
          </button>
          <button
            type="button"
            disabled={myShop.status === 'SUSPENDED'}
            onClick={() => {
              setAddMedia([]);
              setShowAddModal(true);
            }}
            className="px-4 py-2 text-xs font-medium bg-emerald-700 text-white rounded-lg hover:bg-emerald-800 inline-flex items-center gap-1.5 whitespace-nowrap disabled:opacity-50"
          >
            <Plus className="w-3.5 h-3.5" />
            Add Product
          </button>
        </div>
      </div>

      {/* KPI Strip */}
      <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-3">
        <div className="border border-slate-200 rounded-lg p-3.5">
          <p className="text-[11px] text-slate-500">Pending Orders</p>
          <p className="mt-1 text-lg font-semibold font-mono-num text-slate-900">
            {numeral(pendingOrdersCount).format('0,0')}
          </p>
        </div>
        <div className="border border-slate-200 rounded-lg p-3.5">
          <p className="text-[11px] text-slate-500">Escrow Orders</p>
          <p className="mt-1 text-lg font-semibold font-mono-num text-slate-900">
            {numeral(escrowOrdersCount).format('0,0')}
          </p>
        </div>
        <div className="border border-slate-200 rounded-lg p-3.5">
          <p className="text-[11px] text-slate-500">Polepole Orders</p>
          <p className="mt-1 text-lg font-semibold font-mono-num text-amber-700">
            {numeral(polepoleOrdersCount).format('0,0')}
          </p>
        </div>
        <div className="border border-slate-200 rounded-lg p-3.5">
          <p className="text-[11px] text-slate-500">Revenue Summary (99%)</p>
          <p className="mt-1 text-sm font-semibold font-mono-num text-emerald-700">
            {formatKsh(settledRevenueKsh)}
          </p>
        </div>
        <div className="border border-slate-200 rounded-lg p-3.5">
          <p className="text-[11px] text-slate-500">Locked in Escrow</p>
          <p className="mt-1 text-sm font-semibold font-mono-num text-slate-900">
            {formatKsh(escrowLockedKsh)}
          </p>
        </div>
        <div className="border border-slate-200 rounded-lg p-3.5">
          <p className="text-[11px] text-slate-500">Protected Listings</p>
          <p className="mt-1 text-lg font-semibold font-mono-num text-amber-700">
            {numeral(lockedCount).format('0,0')} / {numeral(myProducts.length).format('0,0')}
          </p>
        </div>
      </div>

      {/* Mandatory exact lock alert when any product has active Polepole contracts */}
      {lockedCount > 0 && (
        <div className="flex items-start gap-3 p-4 rounded-lg bg-amber-50 border border-amber-200 text-xs text-amber-900">
          <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
          <p className="leading-relaxed">{POLEPOLE_LOCK_MESSAGE}</p>
        </div>
      )}

      {/* Sales Statistics Chart */}
      {showAnalytics && (
        <div className="border border-slate-200 rounded-lg p-4">
          <div className="flex items-center justify-between mb-3">
            <h3 className="text-sm font-semibold text-slate-900">Inventory Value & Sales Statistics (KSH)</h3>
            <span className="text-[11px] text-slate-500 font-mono-num">
              {myProducts.length} listings · {myOrders.length} orders
            </span>
          </div>
          <div className="h-44 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={chartData}>
                <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" />
                <XAxis dataKey="label" tick={{ fontSize: 11, fill: '#64748B' }} />
                <YAxis
                  tick={{ fontSize: 11, fill: '#64748B' }}
                  tickFormatter={(v) => numeral(v).format('0a').toUpperCase()}
                />
                <Tooltip formatter={(value: unknown) => formatKsh(Number(value || 0))} />
                <Bar dataKey="ksh" fill="#047857" radius={[4, 4, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>
      )}

      {/* Virtualized Product Management Table */}
      <div className="border border-slate-200 rounded-lg overflow-hidden">
        <div className="px-4 py-3 bg-slate-50 border-b border-slate-200 flex items-center justify-between">
          <h3 className="text-sm font-semibold text-slate-900">
            My Shop Products ({myProducts.length})
          </h3>
          <span className="text-[11px] text-slate-500">
            Auto-unlocks live when installment contracts complete
          </span>
        </div>

        {myProducts.length === 0 ? (
          <div className="p-8 text-center text-sm text-slate-500">
            No products listed yet. Click Add Product to publish your first listing or save a draft.
          </div>
        ) : (
          <div ref={tableContainerRef} className="max-h-96 overflow-auto">
            <table className="w-full text-left text-xs border-collapse">
              <thead className="sticky top-0 z-10 bg-white border-b border-slate-200 text-slate-500">
                {table.getHeaderGroups().map((hg) => (
                  <tr key={hg.id}>
                    {hg.headers.map((header) => (
                      <th
                        key={header.id}
                        className={`py-2.5 px-4 font-medium ${
                          header.id === 'actions' ? 'text-right' : ''
                        }`}
                      >
                        {flexRender(header.column.columnDef.header, header.getContext())}
                      </th>
                    ))}
                  </tr>
                ))}
              </thead>
              <tbody
                style={{
                  height: `${rowVirtualizer.getTotalSize()}px`,
                  position: 'relative',
                }}
                className="divide-y divide-slate-100"
              >
                {rowVirtualizer.getVirtualItems().map((virtualRow) => {
                  const row = tableRows[virtualRow.index];
                  return (
                    <tr
                      key={row.id}
                      style={{
                        position: 'absolute',
                        top: 0,
                        left: 0,
                        width: '100%',
                        transform: `translateY(${virtualRow.start}px)`,
                        display: 'table',
                        tableLayout: 'fixed',
                      }}
                      className="bg-white hover:bg-slate-50/70"
                    >
                      {row.getVisibleCells().map((cell) => (
                        <td
                          key={cell.id}
                          className={`py-3 px-4 align-middle ${
                            cell.column.id === 'actions' ? 'text-right' : ''
                          }`}
                        >
                          {flexRender(cell.column.columnDef.cell, cell.getContext())}
                        </td>
                      ))}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Add Product Modal */}
      {showAddModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-4 overflow-y-auto">
          <div className="bg-white border border-slate-200 rounded-xl w-full max-w-2xl p-6 space-y-4 my-8">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-semibold text-slate-900">Add New Product</h3>
              <button
                type="button"
                onClick={() => setShowAddModal(false)}
                className="p-1 text-slate-400 hover:text-slate-700"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-[11px] font-medium text-slate-500 mb-1">Product Name</label>
                <input
                  {...addForm.register('name')}
                  className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg"
                />
                {addForm.formState.errors.name && (
                  <p className="text-[11px] text-red-600 mt-0.5">{addForm.formState.errors.name.message}</p>
                )}
              </div>
              <div>
                <label className="block text-[11px] font-medium text-slate-500 mb-1">Brand</label>
                <input
                  {...addForm.register('brand')}
                  placeholder="e.g. Samsung, LG, Bosch"
                  className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg"
                />
              </div>
            </div>

            <div>
              <label className="block text-[11px] font-medium text-slate-500 mb-1">Description</label>
              <textarea
                {...addForm.register('description')}
                rows={2}
                className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg"
              />
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
              <div>
                <label className="block text-[11px] font-medium text-slate-500 mb-1">Price (KSH)</label>
                <input
                  type="number"
                  {...addForm.register('priceKsh')}
                  className="w-full px-3 py-2 text-sm font-mono-num border border-slate-200 rounded-lg"
                />
              </div>
              <div>
                <label className="block text-[11px] font-medium text-slate-500 mb-1">Discount %</label>
                <input
                  type="number"
                  {...addForm.register('discountPercent')}
                  className="w-full px-3 py-2 text-sm font-mono-num border border-slate-200 rounded-lg"
                />
              </div>
              <div>
                <label className="block text-[11px] font-medium text-slate-500 mb-1">Stock</label>
                <input
                  type="number"
                  {...addForm.register('quantity')}
                  className="w-full px-3 py-2 text-sm font-mono-num border border-slate-200 rounded-lg"
                />
              </div>
              <div>
                <label className="block text-[11px] font-medium text-slate-500 mb-1">Delivery Fee</label>
                <input
                  type="number"
                  {...addForm.register('deliveryFeeKsh')}
                  className="w-full px-3 py-2 text-sm font-mono-num border border-slate-200 rounded-lg"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <label className="block text-[11px] font-medium text-slate-500 mb-1">Category</label>
                <select
                  {...addForm.register('category')}
                  className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg bg-white"
                >
                  {categories.map((c) => (
                    <option key={c.id} value={c.name}>{c.name}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-[11px] font-medium text-slate-500 mb-1">Warranty</label>
                <input
                  {...addForm.register('warranty')}
                  className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg"
                />
              </div>
              <div>
                <label className="block text-[11px] font-medium text-slate-500 mb-1">Min Deposit %</label>
                <input
                  type="number"
                  {...addForm.register('minDepositPercent')}
                  className="w-full px-3 py-2 text-sm font-mono-num border border-slate-200 rounded-lg"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-[11px] font-medium text-slate-500 mb-1">Specifications</label>
                <input
                  {...addForm.register('specifications')}
                  placeholder="e.g. 256GB · Dual SIM · 5000mAh"
                  className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg"
                />
              </div>
              <div>
                <label className="block text-[11px] font-medium text-slate-500 mb-1">Video URL (Optional)</label>
                <input
                  {...addForm.register('videoUrl')}
                  placeholder="https://..."
                  className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg"
                />
              </div>
            </div>

            <DropzoneMediaUploader
              label="Upload Product Images (Compressed Automatically)"
              maxFiles={3}
              onMediaReady={setAddMedia}
            />

            <div className="flex flex-wrap justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setShowAddModal(false)}
                className="px-4 py-2 text-xs font-medium text-slate-700 border border-slate-200 rounded-lg"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={submittingProduct}
                onClick={handleSaveAddProduct('DRAFT')}
                className="px-4 py-2 text-xs font-medium text-slate-800 bg-slate-100 hover:bg-slate-200 rounded-lg disabled:opacity-60"
              >
                Save as Draft
              </button>
              <button
                type="button"
                disabled={submittingProduct}
                onClick={handleSaveAddProduct('ACTIVE')}
                className="px-4 py-2 text-xs font-medium text-white bg-emerald-700 hover:bg-emerald-800 rounded-lg disabled:opacity-60"
              >
                {submittingProduct ? 'Saving...' : 'Publish Product'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Edit Product Modal (Optimistic Updates) */}
      {editingProduct && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-4 overflow-y-auto">
          <form
            onSubmit={handleSaveEdit}
            className="bg-white border border-slate-200 rounded-xl w-full max-w-2xl p-6 space-y-4 my-8"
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

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-[11px] font-medium text-slate-500 mb-1">Product Name</label>
                <input
                  {...editForm.register('name')}
                  className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg"
                />
              </div>
              <div>
                <label className="block text-[11px] font-medium text-slate-500 mb-1">Brand</label>
                <input
                  {...editForm.register('brand')}
                  className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg"
                />
              </div>
            </div>

            <div>
              <label className="block text-[11px] font-medium text-slate-500 mb-1">Description</label>
              <textarea
                {...editForm.register('description')}
                rows={2}
                className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg"
              />
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
              <div>
                <label className="block text-[11px] font-medium text-slate-500 mb-1">Price (KSH)</label>
                <input
                  type="number"
                  {...editForm.register('priceKsh')}
                  className="w-full px-3 py-2 text-sm font-mono-num border border-slate-200 rounded-lg"
                />
              </div>
              <div>
                <label className="block text-[11px] font-medium text-slate-500 mb-1">Discount %</label>
                <input
                  type="number"
                  {...editForm.register('discountPercent')}
                  className="w-full px-3 py-2 text-sm font-mono-num border border-slate-200 rounded-lg"
                />
              </div>
              <div>
                <label className="block text-[11px] font-medium text-slate-500 mb-1">Stock</label>
                <input
                  type="number"
                  {...editForm.register('quantity')}
                  className="w-full px-3 py-2 text-sm font-mono-num border border-slate-200 rounded-lg"
                />
              </div>
              <div>
                <label className="block text-[11px] font-medium text-slate-500 mb-1">Delivery Fee</label>
                <input
                  type="number"
                  {...editForm.register('deliveryFeeKsh')}
                  className="w-full px-3 py-2 text-sm font-mono-num border border-slate-200 rounded-lg"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <label className="block text-[11px] font-medium text-slate-500 mb-1">Category</label>
                <select
                  {...editForm.register('category')}
                  className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg bg-white"
                >
                  {categories.map((c) => (
                    <option key={c.id} value={c.name}>{c.name}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-[11px] font-medium text-slate-500 mb-1">Warranty</label>
                <input
                  {...editForm.register('warranty')}
                  className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg"
                />
              </div>
              <div>
                <label className="block text-[11px] font-medium text-slate-500 mb-1">Product Status</label>
                <select
                  {...editForm.register('status')}
                  className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg bg-white"
                >
                  <option value="ACTIVE">Published (Active)</option>
                  <option value="DRAFT">Draft</option>
                  <option value="HIDDEN">Hidden</option>
                  <option value="OUT_OF_STOCK">Out of Stock</option>
                </select>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-[11px] font-medium text-slate-500 mb-1">Specifications</label>
                <input
                  {...editForm.register('specifications')}
                  className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg"
                />
              </div>
              <div>
                <label className="block text-[11px] font-medium text-slate-500 mb-1">Video URL (Optional)</label>
                <input
                  {...editForm.register('videoUrl')}
                  className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg"
                />
              </div>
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
                disabled={submittingProduct}
                className="px-4 py-2 text-xs font-medium text-white bg-emerald-700 rounded-lg hover:bg-emerald-800 disabled:opacity-60"
              >
                {submittingProduct ? 'Saving...' : 'Save Changes'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Safe Delete Confirmation Modal */}
      {deletingProduct && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-xl w-full max-w-md p-6 space-y-4">
            <h3 className="text-base font-semibold text-slate-900">
              Delete &ldquo;{deletingProduct.name}&rdquo;
            </h3>
            <p className="text-xs text-slate-600 leading-relaxed">{SAFE_DELETE_CONFIRM_MESSAGE}</p>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setDeletingProduct(null)}
                className="px-4 py-2 text-xs font-medium text-slate-700 border border-slate-200 rounded-lg"
              >
                Keep Product
              </button>
              <button
                type="button"
                disabled={busyId === deletingProduct.id}
                onClick={() => void handleConfirmDelete()}
                className="px-4 py-2 text-xs font-medium text-white bg-red-600 rounded-lg hover:bg-red-700 disabled:opacity-60"
              >
                {busyId === deletingProduct.id ? 'Deleting...' : 'Confirm Delete'}
              </button>
            </div>
          </div>
        </div>
      )}
      {/* Edit Shop Details Modal */}
      {showEditShopModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-4 overflow-y-auto">
          <form
            onSubmit={handleSaveShopEdit}
            className="bg-white border border-slate-200 rounded-xl w-full max-w-2xl p-6 space-y-4 my-8"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-base font-semibold text-slate-900">Edit Shop Details</h3>
              <button
                type="button"
                onClick={() => setShowEditShopModal(false)}
                className="p-1 text-slate-400 hover:text-slate-700"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-[11px] font-medium text-slate-500 mb-1">Shop Name</label>
                <input
                  {...editShopForm.register('name')}
                  className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg"
                />
              </div>
              <div>
                <label className="block text-[11px] font-medium text-slate-500 mb-1">Category</label>
                <select
                  {...editShopForm.register('shopCategory')}
                  className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg bg-white"
                >
                  {categories.map((c) => (
                    <option key={c.id} value={c.name}>{c.name}</option>
                  ))}
                  <option value="General Retail">General Retail</option>
                </select>
              </div>
            </div>

            <div>
              <label className="block text-[11px] font-medium text-slate-500 mb-1">Description</label>
              <textarea
                {...editShopForm.register('description')}
                rows={2}
                className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg"
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <label className="block text-[11px] font-medium text-slate-500 mb-1">County</label>
                <select
                  {...editShopForm.register('county')}
                  className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg bg-white"
                >
                  {KENYA_COUNTIES.map((c) => (
                    <option key={c} value={c}>{c}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-[11px] font-medium text-slate-500 mb-1">Town</label>
                <input
                  {...editShopForm.register('town')}
                  className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg"
                />
              </div>
              <div>
                <label className="block text-[11px] font-medium text-slate-500 mb-1">Address</label>
                <input
                  {...editShopForm.register('address')}
                  className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <label className="block text-[11px] font-medium text-slate-500 mb-1">Phone</label>
                <input
                  {...editShopForm.register('phone')}
                  className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg"
                />
              </div>
              <div>
                <label className="block text-[11px] font-medium text-slate-500 mb-1">Email</label>
                <input
                  {...editShopForm.register('email')}
                  className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg"
                />
              </div>
              <div>
                <label className="block text-[11px] font-medium text-slate-500 mb-1">Business Hours</label>
                <input
                  {...editShopForm.register('businessHours')}
                  className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <p className="text-[11px] font-medium text-slate-500 mb-1.5">Delivery Options</p>
                <div className="space-y-1">
                  {DELIVERY_OPTION_LIST.map((opt) => (
                    <label key={opt} className="flex items-center gap-2 text-xs text-slate-700">
                      <input
                        type="checkbox"
                        checked={editDeliveryOptions.includes(opt)}
                        onChange={() => toggleOption(editDeliveryOptions, opt, setEditDeliveryOptions)}
                        className="rounded border-slate-300 text-emerald-700"
                      />
                      <span>{opt}</span>
                    </label>
                  ))}
                </div>
              </div>
              <div>
                <p className="text-[11px] font-medium text-slate-500 mb-1.5">Payment Options</p>
                <div className="space-y-1">
                  {PAYMENT_OPTION_LIST.map((opt) => (
                    <label key={opt} className="flex items-center gap-2 text-xs text-slate-700">
                      <input
                        type="checkbox"
                        checked={editPaymentOptions.includes(opt)}
                        onChange={() => toggleOption(editPaymentOptions, opt, setEditPaymentOptions)}
                        className="rounded border-slate-300 text-emerald-700"
                      />
                      <span>{opt}</span>
                    </label>
                  ))}
                </div>
              </div>
            </div>

            <DropzoneMediaUploader
              label="Replace Shop Logo (Optional)"
              maxFiles={1}
              onMediaReady={setEditShopLogo}
            />

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setShowEditShopModal(false)}
                className="px-4 py-2 text-xs font-medium text-slate-700 border border-slate-200 rounded-lg"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={savingShopEdit}
                className="px-4 py-2 text-xs font-medium text-white bg-emerald-700 rounded-lg hover:bg-emerald-800 disabled:opacity-60"
              >
                {savingShopEdit ? 'Saving...' : 'Save Shop Details'}
              </button>
            </div>
          </form>
        </div>
      )}
    </section>
  );
};
