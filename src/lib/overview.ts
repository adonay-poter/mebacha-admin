import type {
  CustomerDebt,
  DailySales,
  PaymentWindow,
  PortalOverview,
  Product,
  Sale,
  SalesInterval,
  Shop,
  ShopAggregate,
  WindowTotals,
} from '../types';

/**
 * Portal overview aggregates.
 *
 * Primary path: the `admin_portal_overview` Postgres RPC (see the
 * Mebacha2.0 migration) computes everything server-side so the browser
 * never downloads the raw sales/products/customer_ledger tables.
 *
 * Fallback path: `buildOverviewFromRaw` reproduces the exact same shape
 * and semantics from raw rows, for use before the migration is applied
 * (or if the RPC errors). Semantics intentionally preserve the legacy
 * client behaviour, including its quirks:
 *  - Home/Analytics GMV and payment totals include cancelled sales.
 *  - Per-shop sale_count/total_revenue exclude cancelled sales.
 *  - total_debt is the sum of ledger `debit` only.
 *  - Inventory valuation counts quantity 0/null as 1 unit.
 *  - Day buckets are UTC calendar days; windows are rolling 7/30 days
 *    ending at `now`.
 */

const DAY_MS = 24 * 60 * 60 * 1000;

function emptyWindow(): WindowTotals {
  return { count: 0, revenue: 0 };
}

function emptyPayment(): PaymentWindow {
  return { cashCount: 0, cashVolume: 0, telebirrCount: 0, telebirrVolume: 0 };
}

function isTelebirr(method: string | null | undefined): boolean {
  const m = (method || '').toUpperCase();
  return m.includes('TELEBIRR') || m.includes('MOBILE');
}

function utcDay(iso: string): string {
  return new Date(iso).toISOString().split('T')[0];
}

export interface RawOverviewInput {
  shops: Pick<Shop, 'id' | 'pilot_started_at' | 'created_at'>[];
  sales: Sale[];
  products: Product[];
  debts: Pick<CustomerDebt, 'shop_id' | 'debit'>[];
  now: Date;
}

export function buildOverviewFromRaw(input: RawOverviewInput): PortalOverview {
  const { shops, sales, products, debts, now } = input;
  const nowMs = now.getTime();
  const d7 = nowMs - 7 * DAY_MS;
  const d30 = nowMs - 30 * DAY_MS;

  const salesTotals = { all: emptyWindow(), last7d: emptyWindow(), last30d: emptyWindow() };
  const payment = { all: emptyPayment(), last7d: emptyPayment(), last30d: emptyPayment() };
  const dailyMap = new Map<string, DailySales>();
  const daily7Map = new Map<string, DailySales>();

  // Four 7-day bins covering the last 28 days, oldest first. Legacy
  // AnalyticsView assigned a sale to the first bin (oldest first) whose
  // [start, end] range contained it, so boundary sales land in the
  // older bin.
  const intervals30d: SalesInterval[] = [];
  for (let i = 3; i >= 0; i--) {
    intervals30d.push({
      start: new Date(nowMs - (i + 1) * 7 * DAY_MS).toISOString(),
      end: new Date(nowMs - i * 7 * DAY_MS).toISOString(),
      revenue: 0,
      salesCount: 0,
    });
  }

  for (const sale of sales) {
    const t = new Date(sale.created_at).getTime();
    const total = Number(sale.total || 0);
    const windows: Array<[WindowTotals, PaymentWindow]> = [[salesTotals.all, payment.all]];
    if (t >= d30) windows.push([salesTotals.last30d, payment.last30d]);
    if (t >= d7) windows.push([salesTotals.last7d, payment.last7d]);
    for (const [w, p] of windows) {
      w.count += 1;
      w.revenue += total;
      if (isTelebirr(sale.payment_method)) {
        p.telebirrCount += 1;
        p.telebirrVolume += total;
      } else {
        p.cashCount += 1;
        p.cashVolume += total;
      }
    }

    const day = utcDay(sale.created_at);
    const daily = dailyMap.get(day) || { day, revenue: 0, salesCount: 0 };
    daily.revenue += total;
    daily.salesCount += 1;
    dailyMap.set(day, daily);
    if (t >= d7) {
      const daily7 = daily7Map.get(day) || { day, revenue: 0, salesCount: 0 };
      daily7.revenue += total;
      daily7.salesCount += 1;
      daily7Map.set(day, daily7);
    }

    for (const bin of intervals30d) {
      if (t >= new Date(bin.start).getTime() && t <= new Date(bin.end).getTime()) {
        bin.revenue += total;
        bin.salesCount += 1;
        break;
      }
    }
  }

  const productTotals = {
    total: products.length,
    active: products.filter((p) => p.status !== 'archived').length,
    stock: products.reduce((acc, p) => acc + Number(p.quantity || 0), 0),
    valuation: products.reduce(
      (acc, p) => acc + Number(p.selling_price || 0) * Number(p.quantity || 1),
      0
    ),
  };

  const recentSales = [...sales]
    .sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime())
    .slice(0, 6);

  const perShop: ShopAggregate[] = shops.map((shop) => {
    const start = new Date(shop.pilot_started_at || shop.created_at).getTime();
    const shopSalesAll = sales.filter((s) => s.shop_id === shop.id);
    const shopSales = shopSalesAll.filter((s) => s.status !== 'cancelled');
    const shopDebts = debts.filter((d) => d.shop_id === shop.id);

    const recentDays = new Set(
      shopSales
        .filter((s) => new Date(s.created_at).getTime() >= d7)
        .map((s) => utcDay(s.created_at))
    );
    const lastSaleAt = shopSales.length
      ? shopSales.reduce((latest, s) =>
          new Date(s.created_at) > new Date(latest.created_at) ? s : latest
        ).created_at
      : null;

    const habitDays = new Set(
      shopSalesAll
        .filter((s) => {
          const t = new Date(s.created_at).getTime();
          return t >= start && t <= start + 7 * DAY_MS;
        })
        .map((s) => utcDay(s.created_at))
    );

    return {
      shopId: shop.id,
      productCount: products.filter((p) => p.shop_id === shop.id && p.status !== 'archived')
        .length,
      saleCount: shopSales.length,
      totalRevenue: shopSales.reduce((acc, s) => acc + Number(s.total || 0), 0),
      debtCount: shopDebts.length,
      totalDebt: shopDebts.reduce((acc, d) => acc + Number(d.debit || 0), 0),
      distinctSaleDays7d: recentDays.size,
      lastSaleAt,
      activated48h: shopSalesAll.some((s) => {
        const diffHours = (new Date(s.created_at).getTime() - start) / (1000 * 60 * 60);
        return diffHours >= 0 && diffHours <= 48;
      }),
      habitDaysFirst7d: habitDays.size,
      sustained22To30: shopSalesAll.some((s) => {
        const t = new Date(s.created_at).getTime();
        return t >= start + 22 * DAY_MS && t <= start + 30 * DAY_MS;
      }),
    };
  });

  const byDay = (a: DailySales, b: DailySales) => a.day.localeCompare(b.day);

  return {
    generatedAt: now.toISOString(),
    sales: salesTotals,
    products: productTotals,
    payment,
    dailySales: [...dailyMap.values()].sort(byDay),
    dailySales7d: [...daily7Map.values()].sort(byDay),
    intervals30d,
    recentSales,
    perShop,
  };
}

/** Shape returned by the admin_portal_overview RPC (snake_case JSON). */
export interface RpcPortalOverview {
  generated_at: string;
  sales: {
    all: { count: number; revenue: number };
    last_7d: { count: number; revenue: number };
    last_30d: { count: number; revenue: number };
  };
  products: { total: number; active: number; stock: number; valuation: number };
  payment: {
    all: RpcPaymentWindow;
    last_7d: RpcPaymentWindow;
    last_30d: RpcPaymentWindow;
  };
  daily_sales: Array<{ day: string; revenue: number; sales_count: number }>;
  daily_sales_7d: Array<{ day: string; revenue: number; sales_count: number }>;
  intervals_30d: Array<{ start: string; end: string; revenue: number; sales_count: number }>;
  recent_sales: Sale[];
  per_shop: Array<{
    shop_id: string;
    product_count: number;
    sale_count: number;
    total_revenue: number;
    debt_count: number;
    total_debt: number;
    distinct_sale_days_7d: number;
    last_sale_at: string | null;
    activated_48h: boolean;
    habit_days_first_7d: number;
    sustained_22_to_30: boolean;
  }>;
}

interface RpcPaymentWindow {
  cash_count: number;
  cash_volume: number;
  telebirr_count: number;
  telebirr_volume: number;
}

function mapPayment(p: RpcPaymentWindow): PaymentWindow {
  return {
    cashCount: Number(p.cash_count || 0),
    cashVolume: Number(p.cash_volume || 0),
    telebirrCount: Number(p.telebirr_count || 0),
    telebirrVolume: Number(p.telebirr_volume || 0),
  };
}

function mapDaily(rows: RpcPortalOverview['daily_sales']): DailySales[] {
  return (rows || []).map((r) => ({
    day: r.day,
    revenue: Number(r.revenue || 0),
    salesCount: Number(r.sales_count || 0),
  }));
}

/** Throws if the payload does not look like an overview (caller falls back). */
export function normalizeRpcOverview(raw: unknown): PortalOverview {
  const rpc = raw as RpcPortalOverview;
  if (!rpc || typeof rpc !== 'object' || !rpc.sales || !Array.isArray(rpc.per_shop)) {
    throw new Error('Unexpected admin_portal_overview response shape');
  }
  const window = (w: { count: number; revenue: number }): WindowTotals => ({
    count: Number(w?.count || 0),
    revenue: Number(w?.revenue || 0),
  });
  return {
    generatedAt: rpc.generated_at,
    sales: {
      all: window(rpc.sales.all),
      last7d: window(rpc.sales.last_7d),
      last30d: window(rpc.sales.last_30d),
    },
    products: {
      total: Number(rpc.products?.total || 0),
      active: Number(rpc.products?.active || 0),
      stock: Number(rpc.products?.stock || 0),
      valuation: Number(rpc.products?.valuation || 0),
    },
    payment: {
      all: mapPayment(rpc.payment.all),
      last7d: mapPayment(rpc.payment.last_7d),
      last30d: mapPayment(rpc.payment.last_30d),
    },
    dailySales: mapDaily(rpc.daily_sales),
    dailySales7d: mapDaily(rpc.daily_sales_7d),
    intervals30d: (rpc.intervals_30d || []).map((r) => ({
      start: r.start,
      end: r.end,
      revenue: Number(r.revenue || 0),
      salesCount: Number(r.sales_count || 0),
    })),
    recentSales: rpc.recent_sales || [],
    perShop: rpc.per_shop.map((r) => ({
      shopId: r.shop_id,
      productCount: Number(r.product_count || 0),
      saleCount: Number(r.sale_count || 0),
      totalRevenue: Number(r.total_revenue || 0),
      debtCount: Number(r.debt_count || 0),
      totalDebt: Number(r.total_debt || 0),
      distinctSaleDays7d: Number(r.distinct_sale_days_7d || 0),
      lastSaleAt: r.last_sale_at,
      activated48h: !!r.activated_48h,
      habitDaysFirst7d: Number(r.habit_days_first_7d || 0),
      sustained22To30: !!r.sustained_22_to_30,
    })),
  };
}
