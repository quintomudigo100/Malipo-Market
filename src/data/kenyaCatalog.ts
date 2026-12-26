import heroMalipoShowcase from '../assets/images/hero_malipo_showcase_1796731671604.jpg';
import type { Category, EscrowFund, EscrowProvider } from '../types/malipo';

export const KENYA_COUNTIES = [
  'Nairobi',
  'Mombasa',
  'Kisumu',
  'Nakuru',
  'Kiambu',
  'Uasin Gishu',
  'Machakos',
  'Kajiado',
  'Kilifi',
  'Nyeri',
  'Meru',
  'Kakamega',
];

export const INITIAL_CATEGORIES: Category[] = [
  {
    id: 'cat_electronics',
    name: 'Electronics',
    slug: 'electronics',
    subcategories: ['Smartphones', 'Phones', 'Laptops', 'Tablets', 'TVs', 'Cameras', 'Speakers', 'Headphones', 'Gaming Consoles', 'Accessories'],
    active: true,
  },
  {
    id: 'cat_furniture',
    name: 'Furniture',
    slug: 'furniture',
    subcategories: ['Beds', 'Sofas', 'Chairs', 'Tables', 'Wardrobes', 'Mattresses', 'Office Furniture'],
    active: true,
  },
  {
    id: 'cat_fashion',
    name: 'Fashion',
    slug: 'fashion',
    subcategories: ['Clothes', 'Shoes', 'Bags', 'Watches', 'Jewelry', 'Accessories'],
    active: true,
  },
  {
    id: 'cat_agriculture',
    name: 'Agriculture',
    slug: 'agriculture',
    subcategories: ['Seeds', 'Fertilizer', 'Farm Tools', 'Irrigation Equipment', 'Farm Machinery', 'Animal Feeds'],
    active: true,
  },
  {
    id: 'cat_vehicles',
    name: 'Vehicles',
    slug: 'vehicles',
    subcategories: ['Cars', 'Motorcycles', 'Bicycles', 'Trucks', 'Spare Parts'],
    active: true,
  },
  {
    id: 'cat_construction',
    name: 'Construction',
    slug: 'construction',
    subcategories: ['Cement', 'Steel', 'Roofing', 'Tiles', 'Paint', 'Timber', 'Plumbing Materials', 'Electrical Materials'],
    active: true,
  },
  {
    id: 'cat_food_groceries',
    name: 'Food and Groceries',
    slug: 'food-groceries',
    subcategories: ['Groceries', 'Packaged Foods', 'Beverages', 'Restaurant Products', 'Household Supplies'],
    active: true,
  },
  {
    id: 'cat_beauty',
    name: 'Beauty',
    slug: 'beauty',
    subcategories: ['Cosmetics', 'Hair Products', 'Salon Equipment', 'Beauty Accessories'],
    active: true,
  },
  {
    id: 'cat_health',
    name: 'Health',
    slug: 'health',
    subcategories: ['Medical Equipment', 'Healthcare Products', 'Personal Care Products'],
    active: true,
  },
  {
    id: 'cat_education',
    name: 'Education',
    slug: 'education',
    subcategories: ['Books', 'Stationery', 'Computers', 'School Equipment'],
    active: true,
  },
  {
    id: 'cat_industrial',
    name: 'Industrial',
    slug: 'industrial',
    subcategories: ['Machinery', 'Tools', 'Spare Parts', 'Industrial Equipment'],
    active: true,
  },
  {
    id: 'cat_real_estate',
    name: 'Real Estate',
    slug: 'real-estate',
    subcategories: ['Houses', 'Apartments', 'Land', 'Commercial Property'],
    active: true,
  },
  {
    id: 'cat_livestock',
    name: 'Livestock',
    slug: 'livestock',
    subcategories: ['Cattle', 'Goats', 'Sheep', 'Poultry', 'Animal Equipment'],
    active: true,
  },
  {
    id: 'cat_services',
    name: 'Services',
    slug: 'services',
    subcategories: ['Plumbing', 'Electrical', 'Cleaning', 'Repairs', 'Professional Services', 'Freelancing'],
    active: true,
  },
];

export const HERO_BANNER_IMAGE = heroMalipoShowcase;

/**
 * Legacy demonstration record IDs previously seeded by early versions of the app.
 * Retained strictly so the one-time admin cleanup deletes them from Firestore without
 * affecting any genuine user-created shops or product listings.
 */
export const LEGACY_DEMO_SHOP_IDS: readonly string[] = [
  'shop_westlands_tech',
  'shop_mombasa_timber',
  'shop_nakuru_agro',
  'shop_kisumu_hospitality',
];

export const LEGACY_DEMO_PRODUCT_IDS: readonly string[] = [
  'prod_obsidian_phone_pro',
  'prod_mvule_linen_sofa',
  'prod_solar_inverter_kit',
  'prod_aurora_espresso',
  'prod_studio_workstation_bundle',
  'prod_showroom_audio_pack',
];

export function buildSeedProviderAndFunds(adminUid: string): {
  provider: EscrowProvider;
  funds: EscrowFund[];
} {
  const now = new Date().toISOString();
  const provider: EscrowProvider = {
    uid: adminUid,
    userId: 'USR-ML-000001',
    businessName: 'Savannah FloatLink Settlement Desk',
    status: 'ACTIVE',
    registrationFeeKsh: 5000,
    totalCollateralKsh: 500000,
    availableCollateralKsh: 500000,
    lockedCollateralKsh: 0,
    platformContributedKsh: 50000,
    discountedPurchasedKsh: 0,
    totalVolumeKsh: 0,
    rating: 4.9,
    registeredAt: now,
    updatedAt: now,
  };

  const funds: EscrowFund[] = [
    {
      id: 'fund_savannah_express',
      providerUid: adminUid,
      providerName: 'Savannah FloatLink Settlement Desk',
      name: 'Nairobi Instant FloatLink Desk',
      description: 'Low-fee FloatLink KSH settlement pool backed by locked provider collateral for fast deposits and payouts.',
      depositRatePercent: 0.5,
      withdrawalRatePercent: 0.75,
      minAmountKsh: 500,
      maxAmountKsh: 250000,
      floatlinkMasked: 'FL-N••••882',
      totalDepositedKsh: 0,
      totalWithdrawnKsh: 0,
      status: 'ACTIVE',
      createdAt: now,
    },
    {
      id: 'fund_mombasa_trade',
      providerUid: adminUid,
      providerName: 'Savannah FloatLink Settlement Desk',
      name: 'Coastal Merchant FloatLink Pool',
      description: 'High-limit FloatLink escrow corridor ideal for merchant restocking and large Lipa Pole Pole wallet funding.',
      depositRatePercent: 0.4,
      withdrawalRatePercent: 0.6,
      minAmountKsh: 5000,
      maxAmountKsh: 450000,
      floatlinkMasked: 'FL-M••••419',
      totalDepositedKsh: 0,
      totalWithdrawnKsh: 0,
      status: 'ACTIVE',
      createdAt: now,
    },
  ];

  return { provider, funds };
}
