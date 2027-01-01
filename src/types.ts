export type PlanTier = 'free' | 'starter' | 'pro';
export type SubscriptionStatus = 'active' | 'pilot_trial' | 'grace_period' | 'expired' | 'canceled';
export type PersonaType = 'solo_owner' | 'staff_1_to_4' | 'social_seller';
export type EngagementTier = 'green' | 'yellow' | 'red';
export type TouchpointDay = 'Day 0' | 'Day 1' | 'Day 3' | 'Day 7' | 'Day 14' | 'Day 21' | 'Day 30' | 'Extra Check-in';
export type IssueSeverity = 'blocker' | 'major' | 'minor' | 'feature_request';
export type IssueStatus = 'open' | 'in_progress' | 'resolved';

export interface AdminUser {
  id: string;
  user_id: string;
  email: string;
  role: 'super_admin' | 'admin' | 'field_rep';
  created_at: string;
}

export interface Shop {
  id: string;
  owner_id: string;
  name: string;
  category?: string;
  city: string;
  address?: string;
  phone?: string;
  currency: string;
  timezone: string;
  catalog_slug?: string;
  catalog_status: string;
  plan_tier: PlanTier;
  subscription_status: SubscriptionStatus;
  is_pilot: boolean;
  pilot_cohort?: string | null;
  persona_type?: PersonaType | null;
  pilot_started_at?: string | null;
  plan_expires_at?: string | null;
  engagement_tier_override?: EngagementTier | null;
  would_they_pay?: 'yes' | 'maybe' | 'no' | null;
  churn_or_no_reason?: 'price' | 'missing_feature' | 'reverted_to_habit' | null;
  churn_notes?: string | null;
  created_at: string;
  updated_at: string;
  
  // Computed / joined fields
  product_count?: number;
  sale_count?: number;
  total_revenue?: number;
  debt_count?: number;
  total_debt?: number;
  has_catalog?: boolean;
  computed_tier?: EngagementTier;
  has_open_blocker?: boolean;
  // Pilot scorecard flags from PortalOverview aggregates
  activated_48h?: boolean;
  habit_days_first_7d?: number;
  sustained_22_to_30?: boolean;
}

export interface SubscriptionAuditLog {
  id: string;
  shop_id: string;
  admin_user_id?: string | null;
  previous_plan?: string | null;
  new_plan: string;
  previous_status?: string | null;
  new_status: string;
  expires_at?: string | null;
  reason?: string | null;
  created_at: string;
}

export interface PilotTouchpoint {
  id: string;
  shop_id: string;
  admin_user_id?: string | null;
  touchpoint_day: TouchpointDay;
  usage_signals: string[];
  confusion_point?: string | null;
  feature_request?: string | null;
  sentiment_score?: number | null;
  would_they_pay_signal?: 'yes' | 'maybe' | 'no' | null;
  tier_set?: EngagementTier | null;
  created_at: string;
}

export interface PilotIssue {
  id: string;
  title: string;
  description?: string | null;
  reproduction_steps?: string | null;
  severity: IssueSeverity;
  status: IssueStatus;
  affected_shop_ids: string[];
  reported_by?: string | null;
  created_at: string;
  updated_at: string;
  shop_frequency?: number;
}

export interface Product {
  id: string;
  shop_id: string;
  name: string;
  sku?: string;
  selling_price: number;
  buying_price: number;
  quantity: number;
  status: string;
  catalog_visible: boolean;
  created_at: string;
}

export interface Sale {
  id: string;
  shop_id: string;
  sale_number: string;
  total: number;
  amount_paid: number;
  balance_due: number;
  payment_method: string;
  payment_status: string;
  status: string;
  created_at: string;
}

export interface CustomerDebt {
  id: string;
  shop_id: string;
  customer_id: string;
  customer_name?: string;
  debit: number;
  credit: number;
  balance_after: number;
  due_date?: string;
  note?: string;
  created_at: string;
}

// ---- Portal overview aggregates (Phase 2 RPC: admin_portal_overview) ----
// Produced server-side by the RPC, or client-side by the fallback builder in
// src/lib/overview.ts when the RPC is not deployed yet. Both paths must
// produce exactly this shape with identical semantics.

export interface WindowTotals {
  count: number;
  revenue: number;
}

export interface PaymentWindow {
  cashCount: number;
  cashVolume: number;
  telebirrCount: number;
  telebirrVolume: number;
}

export interface DailySales {
  /** UTC calendar day, YYYY-MM-DD */
  day: string;
  revenue: number;
  salesCount: number;
}

export interface SalesInterval {
  start: string;
  end: string;
  revenue: number;
  salesCount: number;
}

export interface ShopAggregate {
  shopId: string;
  /** Products with status !== 'archived' */
  productCount: number;
  /** Sales with status !== 'cancelled' */
  saleCount: number;
  /** Sum of total over non-cancelled sales */
  totalRevenue: number;
  /** All customer_ledger rows for the shop */
  debtCount: number;
  /** Sum of debit over all ledger rows (legacy semantics, preserved) */
  totalDebt: number;
  /** Distinct UTC days with a non-cancelled sale in the last 7 days */
  distinctSaleDays7d: number;
  lastSaleAt: string | null;
  /** Pilot scorecard: any sale (any status) within 48h of pilot start */
  activated48h: boolean;
  /** Pilot scorecard: distinct UTC sale days (any status) in first 7 days */
  habitDaysFirst7d: number;
  /** Pilot scorecard: any sale (any status) on days 22-30 after pilot start */
  sustained22To30: boolean;
}

export interface PortalOverview {
  generatedAt: string;
  /** Sales totals across ALL statuses (legacy Home/Analytics semantics) */
  sales: { all: WindowTotals; last7d: WindowTotals; last30d: WindowTotals };
  products: { total: number; active: number; stock: number; valuation: number };
  payment: { all: PaymentWindow; last7d: PaymentWindow; last30d: PaymentWindow };
  /** All-time daily sales (UTC days, all statuses) */
  dailySales: DailySales[];
  /** Daily sales for sales at/after now-7d, grouped by UTC day */
  dailySales7d: DailySales[];
  /** Four 7-day bins covering the last 28 days, oldest first */
  intervals30d: SalesInterval[];
  recentSales: Sale[];
  perShop: ShopAggregate[];
}
