import heroMalipoShowcase from '../assets/images/hero_malipo_showcase_1796731671604.jpg';
import type { Category } from '../types/malipo';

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
 * affecting any genuine user-created shops, product listings, or funding providers.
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

export const LEGACY_DEMO_FUND_IDS: readonly string[] = [
  'fund_savannah_express',
  'fund_mombasa_trade',
];

export const LEGACY_DEMO_PROVIDER_NAMES: readonly string[] = [
  'Savannah FloatLink Settlement Desk',
];

export const PROVIDER_TYPES: readonly string[] = [
  'Registered Business',
  'Payment Agent',
  'Financial Service Provider',
  'Individual Provider',
  'SACCO / Cooperative Desk',
];

export const PROVIDER_PAYMENT_METHODS: readonly string[] = [
  'FloatLink Transfer',
  'M-Pesa Paybill / Till',
  'M-Pesa Send Money',
  'Bank Transfer (EFT / RTGS)',
  'PesaLink',
  'Cash Agent Desk',
];
