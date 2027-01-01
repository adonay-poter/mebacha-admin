import React, { useState, useEffect, useCallback, useRef, Suspense, lazy } from 'react';
import { supabase, checkIsAdmin } from './lib/supabase';
import { User } from '@supabase/supabase-js';
import { Layout } from './components/Layout';
import { Login, UnauthorizedScreen } from './components/Login';
import { Shop, PilotTouchpoint, PilotIssue, PortalOverview } from './types';
import {
  computeEngagementTierFromAggregates,
  engagementInputsFromAggregate,
} from './lib/engagement';
import { buildOverviewFromRaw, normalizeRpcOverview } from './lib/overview';

// Code-split the six views: only one renders at a time, so none of them
// belong in the initial (login) bundle.
const HomeOverviewView = lazy(() =>
  import('./views/HomeOverviewView').then((m) => ({ default: m.HomeOverviewView }))
);
const AnalyticsView = lazy(() =>
  import('./views/AnalyticsView').then((m) => ({ default: m.AnalyticsView }))
);
const DashboardView = lazy(() =>
  import('./views/DashboardView').then((m) => ({ default: m.DashboardView }))
);
const ShopsView = lazy(() =>
  import('./views/ShopsView').then((m) => ({ default: m.ShopsView }))
);
const ShopDetailView = lazy(() =>
  import('./views/ShopDetailView').then((m) => ({ default: m.ShopDetailView }))
);
const TriageView = lazy(() =>
  import('./views/TriageView').then((m) => ({ default: m.TriageView }))
);

const SHOP_COLUMNS =
  'id, owner_id, name, category, city, address, phone, currency, timezone, ' +
  'catalog_slug, catalog_status, plan_tier, subscription_status, is_pilot, ' +
  'pilot_cohort, persona_type, pilot_started_at, plan_expires_at, ' +
  'engagement_tier_override, would_they_pay, churn_or_no_reason, churn_notes, ' +
  'created_at, updated_at';
const TOUCHPOINT_COLUMNS =
  'id, shop_id, admin_user_id, touchpoint_day, usage_signals, confusion_point, ' +
  'feature_request, sentiment_score, would_they_pay_signal, tier_set, created_at';
const ISSUE_COLUMNS =
  'id, title, description, reproduction_steps, severity, status, ' +
  'affected_shop_ids, reported_by, created_at, updated_at';
// Fallback-path columns (only used until the aggregation RPC is deployed)
const SALE_COLUMNS =
  'id, shop_id, sale_number, total, amount_paid, balance_due, payment_method, ' +
  'payment_status, status, created_at';
const PRODUCT_COLUMNS =
  'id, shop_id, name, sku, selling_price, buying_price, quantity, status, ' +
  'catalog_visible, created_at';
const LEDGER_COLUMNS = 'id, shop_id, debit, credit, balance_after';

function truncationWarning(table: string, count: number | null, received: number): string | null {
  if (count !== null && count > received) {
    return (
      `${table}: received ${received} of ${count} rows — results are truncated ` +
      `(Supabase Max rows cap) and totals computed from them will be wrong.`
    );
  }
  return null;
}

export function App() {
  const [user, setUser] = useState<User | null>(null);
  const [isAdmin, setIsAdmin] = useState<boolean | null>(null);
  const [loadingAuth, setLoadingAuth] = useState(true);
  const adminCheckedForRef = useRef<string | null>(null);

  const [currentView, setCurrentView] = useState<'home' | 'analytics' | 'dashboard' | 'shops' | 'shop-detail' | 'triage'>('home');
  const [selectedShopId, setSelectedShopId] = useState<string | null>(null);

  const [shops, setShops] = useState<Shop[]>([]);
  const [overview, setOverview] = useState<PortalOverview | null>(null);
  const [touchpoints, setTouchpoints] = useState<PilotTouchpoint[]>([]);
  const [issues, setIssues] = useState<PilotIssue[]>([]);
  const [totalUserCount, setTotalUserCount] = useState<number>(0);
  const [loadingData, setLoadingData] = useState(false);
  const [dataError, setDataError] = useState<string | null>(null);
  const [dataWarnings, setDataWarnings] = useState<string[]>([]);

  // Auth: onAuthStateChange fires INITIAL_SESSION on subscribe, so a
  // separate getSession() call (and its duplicate admin check) is unneeded.
  useEffect(() => {
    const { data: { subscription } } = supabase.auth.onAuthStateChange(async (_event, session) => {
      try {
        if (session?.user) {
          setUser(session.user);
          if (adminCheckedForRef.current !== session.user.id) {
            adminCheckedForRef.current = session.user.id;
            setIsAdmin(await checkIsAdmin(session.user));
          }
        } else {
          adminCheckedForRef.current = null;
          setUser(null);
          setIsAdmin(null);
        }
      } catch (err) {
        console.error('Auth check error:', err);
        setIsAdmin(false);
      } finally {
        setLoadingAuth(false);
      }
    });
    return () => {
      subscription.unsubscribe();
    };
  }, []);

  const handleSignOut = async () => {
    await supabase.auth.signOut();
    adminCheckedForRef.current = null;
    setUser(null);
    setIsAdmin(null);
    setCurrentView('home');
    setSelectedShopId(null);
  };

  const fetchData = useCallback(async () => {
    setLoadingData(true);
    const warnings: string[] = [];
    try {
      const now = new Date();

      // Small list tables in parallel, with exact counts so truncation at
      // the Supabase Max rows cap is loud, not silent.
      const [shopsRes, touchpointsRes, issuesRes] = await Promise.all([
        supabase
          .from('shops')
          .select(SHOP_COLUMNS, { count: 'exact' })
          .order('created_at', { ascending: false }),
        supabase
          .from('pilot_touchpoints')
          .select(TOUCHPOINT_COLUMNS, { count: 'exact' })
          .order('created_at', { ascending: false }),
        supabase
          .from('pilot_issues')
          .select(ISSUE_COLUMNS, { count: 'exact' })
          .order('created_at', { ascending: false }),
      ]);

      const firstError = shopsRes.error || touchpointsRes.error || issuesRes.error;
      if (firstError) {
        setDataError(`Failed to load portal data: ${firstError.message}`);
        return;
      }

      const shopsData = (shopsRes.data || []) as unknown as Shop[];
      const touchpointsData = (touchpointsRes.data || []) as unknown as PilotTouchpoint[];
      const issuesData = (issuesRes.data || []) as unknown as PilotIssue[];
      for (const w of [
        truncationWarning('shops', shopsRes.count, shopsData.length),
        truncationWarning('pilot_touchpoints', touchpointsRes.count, touchpointsData.length),
        truncationWarning('pilot_issues', issuesRes.count, issuesData.length),
      ]) {
        if (w) warnings.push(w);
      }

      // Aggregates: prefer the server-side RPC so raw sales/products/
      // ledger rows never reach the browser. Until the migration is
      // applied (or if it errors), fall back to the legacy raw download
      // with truncation warnings.
      let overviewData: PortalOverview;
      const rpcRes = await supabase.rpc('admin_portal_overview', {
        p_now: now.toISOString(),
        p_shop_starts: shopsData.map((s) => ({
          shop_id: s.id,
          start_at: s.pilot_started_at || s.created_at,
        })),
      });

      if (!rpcRes.error && rpcRes.data) {
        overviewData = normalizeRpcOverview(rpcRes.data);
      } else {
        if (rpcRes.error) {
          console.warn(
            'admin_portal_overview RPC unavailable, using raw-table fallback:',
            rpcRes.error.message
          );
          warnings.push(
            'Aggregation RPC (admin_portal_overview) is not available yet — ' +
              'using the legacy raw-table download. Apply the Mebacha2.0 ' +
              'migration to switch to server-side aggregation.'
          );
        }
        const [salesRes, productsRes, debtsRes] = await Promise.all([
          supabase
            .from('sales')
            .select(SALE_COLUMNS, { count: 'exact' })
            .order('created_at', { ascending: false }),
          supabase.from('products').select(PRODUCT_COLUMNS, { count: 'exact' }),
          supabase.from('customer_ledger').select(LEDGER_COLUMNS, { count: 'exact' }),
        ]);
        const fallbackError = salesRes.error || productsRes.error || debtsRes.error;
        if (fallbackError) {
          setDataError(`Failed to load sales/products/ledger: ${fallbackError.message}`);
          return;
        }
        for (const w of [
          truncationWarning('sales', salesRes.count, salesRes.data?.length || 0),
          truncationWarning('products', productsRes.count, productsRes.data?.length || 0),
          truncationWarning('customer_ledger', debtsRes.count, debtsRes.data?.length || 0),
        ]) {
          if (w) warnings.push(w);
        }
        overviewData = buildOverviewFromRaw({
          shops: shopsData,
          sales: (salesRes.data || []) as never[],
          products: (productsRes.data || []) as never[],
          debts: (debtsRes.data || []) as never[],
          now,
        });
      }

      const aggByShop = new Map(overviewData.perShop.map((a) => [a.shopId, a]));
      const blockerIssues = issuesData.filter(
        (i) => i.severity === 'blocker' && i.status !== 'resolved'
      );

      const enrichedShops: Shop[] = shopsData.map((shop) => {
        const agg = aggByShop.get(shop.id);
        const hasBlocker = blockerIssues.some((b) => b.affected_shop_ids?.includes(shop.id));
        const tempShop: Shop = {
          ...shop,
          product_count: agg?.productCount ?? 0,
          sale_count: agg?.saleCount ?? 0,
          total_revenue: agg?.totalRevenue ?? 0,
          debt_count: agg?.debtCount ?? 0,
          total_debt: agg?.totalDebt ?? 0,
          has_open_blocker: hasBlocker,
          activated_48h: agg?.activated48h ?? false,
          habit_days_first_7d: agg?.habitDaysFirst7d ?? 0,
          sustained_22_to_30: agg?.sustained22To30 ?? false,
        };
        return {
          ...tempShop,
          computed_tier: computeEngagementTierFromAggregates(
            tempShop,
            engagementInputsFromAggregate(agg),
            hasBlocker,
            now
          ),
        };
      });

      setShops(enrichedShops);
      setOverview(overviewData);
      setTouchpoints(touchpointsData);
      setIssues(issuesData);
      setTotalUserCount(enrichedShops.length);
      setDataError(null);
      setDataWarnings(warnings);
    } catch (err) {
      console.error('Error fetching portal data:', err);
      setDataError(
        `Failed to load portal data: ${err instanceof Error ? err.message : String(err)}`
      );
    } finally {
      setLoadingData(false);
    }
  }, []);

  useEffect(() => {
    if (isAdmin) {
      fetchData();
    }
  }, [isAdmin, fetchData]);

  if (loadingAuth || (user && isAdmin === null)) {
    return (
      <div className="min-h-screen bg-[#F4F6F8] flex flex-col items-center justify-center space-y-3 font-mono">
        <div className="w-8 h-8 border-3 border-[#D1D5DB] border-t-[#006838] rounded-full animate-spin" />
        <span className="text-xs font-semibold text-[#14181D] uppercase tracking-wider">
          Connecting to Mebacha Supabase...
        </span>
      </div>
    );
  }

  if (!user) {
    return <Login onSuccess={() => {}} />;
  }

  if (isAdmin === false) {
    return <UnauthorizedScreen onSignOut={handleSignOut} userEmail={user.email} />;
  }

  const activeShop = shops.find((s) => s.id === selectedShopId);
  const openBlockerCount = issues.filter(
    (i) => i.severity === 'blocker' && i.status !== 'resolved'
  ).length;
  const needsAttentionCount = shops.filter(
    (s) => s.computed_tier === 'red' || s.computed_tier === 'yellow'
  ).length;

  const viewFallback = (
    <div className="flex items-center justify-center min-h-[40vh]">
      <div className="w-8 h-8 border-3 border-[#D1D5DB] border-t-[#006838] rounded-full animate-spin" />
    </div>
  );

  const selectShop = (shopId: string) => {
    setSelectedShopId(shopId);
    setCurrentView('shop-detail');
  };

  return (
    <Layout
      currentView={currentView}
      onNavigate={(view) => {
        setCurrentView(view);
        setSelectedShopId(null);
      }}
      user={user}
      onSignOut={handleSignOut}
      onRefresh={fetchData}
      activeShopName={activeShop?.name}
      openIssuesCount={openBlockerCount}
      needsAttentionCount={needsAttentionCount}
    >
      {loadingData && (
        <div className="mb-4 px-4 py-2 bg-[#F4F6F8] border border-[#D1D5DB] rounded-[4px] text-xs font-mono text-[#5A6470] uppercase tracking-wider">
          Refreshing portal data…
        </div>
      )}
      {dataError && (
        <div className="mb-4 px-4 py-3 bg-[#FEF2F2] border border-[#DC2626] rounded-[4px] text-sm text-[#991B1B]">
          <span className="font-bold">Data error:</span> {dataError}
          {overview && ' Showing the last successfully loaded data.'}
        </div>
      )}
      {dataWarnings.length > 0 && (
        <div className="mb-4 px-4 py-3 bg-[#FFFBEB] border border-[#D97706] rounded-[4px] text-sm text-[#92400E] space-y-1">
          {dataWarnings.map((w) => (
            <p key={w}>
              <span className="font-bold">Warning:</span> {w}
            </p>
          ))}
        </div>
      )}

      {!overview && !dataError && viewFallback}
      {!overview && dataError && (
        <div className="p-8 text-center text-sm text-[#5A6470]">
          No data loaded yet. Fix the error above, then refresh.
        </div>
      )}

      {overview && (
        <Suspense fallback={viewFallback}>
          {currentView === 'home' && (
            <HomeOverviewView
              shops={shops}
              overview={overview}
              onNavigateToShops={() => setCurrentView('shops')}
              onNavigateToPilot={() => setCurrentView('dashboard')}
              onNavigateToAnalytics={() => setCurrentView('analytics')}
              onSelectShop={selectShop}
            />
          )}
          {currentView === 'analytics' && (
            <AnalyticsView
              shops={shops}
              overview={overview}
              onSelectShop={selectShop}
              onNavigateToShops={() => setCurrentView('shops')}
            />
          )}
          {currentView === 'dashboard' && (
            <DashboardView
              shops={shops}
              touchpoints={touchpoints}
              issues={issues}
              totalUserCount={totalUserCount}
              onSelectShop={selectShop}
              onNavigateToShops={() => setCurrentView('shops')}
              onNavigateToTriage={() => setCurrentView('triage')}
            />
          )}
          {currentView === 'shops' && (
            <ShopsView
              shops={shops}
              onSelectShop={selectShop}
              onRefreshShops={fetchData}
            />
          )}
          {currentView === 'shop-detail' && selectedShopId && (
            <ShopDetailView
              shopId={selectedShopId}
              onBack={() => {
                setCurrentView('shops');
                setSelectedShopId(null);
              }}
              onRefreshShop={fetchData}
            />
          )}
          {currentView === 'triage' && (
            <TriageView
              issues={issues}
              shops={shops}
              onRefreshIssues={fetchData}
              onSelectShop={selectShop}
            />
          )}
        </Suspense>
      )}
    </Layout>
  );
}

export default App;
