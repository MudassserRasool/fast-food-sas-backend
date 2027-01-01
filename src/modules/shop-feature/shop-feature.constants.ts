export const SHOP_FEATURE_KEYS = [
  'onlineOrders',
  'pos',
  'inventory',
  'kitchenDisplay',
  'kitchenTickets',
  'customerKhata',
  'supplierKhata',
  'expenses',
  'cashReconciliation',
  'reports',
  'staffAttendance',
] as const;

export type ShopFeature = (typeof SHOP_FEATURE_KEYS)[number];
export type ShopFeatureMap = Record<ShopFeature, boolean>;

export const ShopFeature = Object.freeze(
  Object.fromEntries(SHOP_FEATURE_KEYS.map((key) => [key, key])) as {
    [Key in ShopFeature]: Key;
  },
);

export const LEGACY_SHOP_FEATURE_DEFAULTS: Partial<ShopFeatureMap> = {
  // Existing shops keep their storefront and reporting while awaiting a model.
  onlineOrders: true,
  reports: true,
};
