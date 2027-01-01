// Semantics test for the fallback overview builder (src/lib/overview.ts).
// The admin_portal_overview RPC must produce identical output; that
// equivalence was verified against a local Postgres (PGlite) fixture
// when the RPC was introduced. Run: npm test
import { test } from 'node:test';
import assert from 'node:assert';
import { buildOverviewFromRaw } from '../src/lib/overview.ts';

const NOW = new Date('2027-01-01T12:00:00Z');
const day = 86400000;
const t = NOW.getTime();
const iso = (ms) => new Date(ms).toISOString();

const shops = [
  { id: 'a', pilot_started_at: iso(t - 31 * day), created_at: iso(t - 31 * day) },
  { id: 'b', pilot_started_at: null, created_at: iso(t - 3 * day) },
];
const sales = [
  // a: activated within 48h of pilot start
  { id: '1', shop_id: 'a', sale_number: '1', total: 100, payment_method: 'telebirr', status: 'completed', created_at: iso(t - 31 * day + 3600000) },
  // a: sustained window (day 25), cancelled -> counts for scorecard/GMV, not per-shop revenue
  { id: '2', shop_id: 'a', sale_number: '2', total: 200, payment_method: 'cash', status: 'cancelled', created_at: iso(t - 6 * day) },
  // a: exactly on the 7d boundary -> included in last7d
  { id: '3', shop_id: 'a', sale_number: '3', total: 10, payment_method: 'cash', status: 'completed', created_at: iso(t - 7 * day) },
  // b: recent telebirr
  { id: '4', shop_id: 'b', sale_number: '4', total: 50, payment_method: 'TELEBIRR', status: 'completed', created_at: iso(t - 3600000) },
];
const products = [
  { id: 'p1', shop_id: 'a', selling_price: 10, quantity: 0, status: 'active' },
  { id: 'p2', shop_id: 'b', selling_price: 7, quantity: 3, status: 'archived' },
];
const debts = [{ shop_id: 'a', debit: 80 }, { shop_id: 'a', debit: 20 }];

const overview = buildOverviewFromRaw({ shops, sales, products, debts, now: NOW });

test('platform GMV includes cancelled sales', () => {
  assert.equal(overview.sales.all.count, 4);
  assert.equal(overview.sales.all.revenue, 360);
  assert.equal(overview.sales.last7d.count, 3);
  assert.equal(overview.sales.last7d.revenue, 260);
});

test('per-shop revenue excludes cancelled; debt is sum(debit)', () => {
  const a = overview.perShop.find((s) => s.shopId === 'a');
  assert.equal(a.saleCount, 2);
  assert.equal(a.totalRevenue, 110);
  assert.equal(a.debtCount, 2);
  assert.equal(a.totalDebt, 100);
  assert.equal(a.productCount, 1);
});

test('scorecard flags use any-status sales', () => {
  const a = overview.perShop.find((s) => s.shopId === 'a');
  assert.equal(a.activated48h, true);
  assert.equal(a.sustained22To30, true);
  assert.equal(a.habitDaysFirst7d, 1);
});

test('inventory valuation counts quantity 0 as 1', () => {
  assert.equal(overview.products.total, 2);
  assert.equal(overview.products.active, 1);
  assert.equal(overview.products.stock, 3);
  assert.equal(overview.products.valuation, 10 + 21);
});

test('payment breakdown is case-insensitive telebirr', () => {
  assert.equal(overview.payment.all.telebirrCount, 2);
  assert.equal(overview.payment.all.cashCount, 2);
});

test('recent sales are newest first, capped at 6', () => {
  assert.deepEqual(overview.recentSales.map((s) => s.id), ['4', '2', '3', '1']);
});
