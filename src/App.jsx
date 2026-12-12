import React, { Suspense, lazy, useEffect, useRef, useState } from 'react';
import { ThemeProvider } from './theme/ThemeProvider';
import { theme } from './theme/theme';
import { RouterProvider, useRouter } from './router/RouterContext';
import { ErrorBoundary } from './components/ErrorBoundary';
import { Header } from './components/Header';
import { Footer } from './components/Footer';
import { CookieConsent } from './components/CookieConsent';
import {
  CartDrawer,
  CategoryModal,
  InfoPreviewModal,
  SearchModal,
  TipModal,
} from './components/FrontendOverlays';
import { Home } from './pages/Home';
import { ErrorPage } from './pages/ErrorPage';
import { NotFoundPage } from './pages/NotFoundPage';
import { POLICY_PAGES } from './data/policiesData';
import { SERVICE_GUIDES } from './data/serviceGuidesData';
import { fetchCurrentUser } from './services/authApi';
import { fetchCurrentAdmin } from './services/adminApi';
import { fetchStorefrontCatalog } from './services/catalogApi';

const lazyNamed = (loader, exportName) =>
  lazy(() => loader().then((mod) => ({ default: mod[exportName] })));

const LoginPage = lazyNamed(() => import('./pages/AuthPages'), 'LoginPage');
const SignupPage = lazyNamed(() => import('./pages/AuthPages'), 'SignupPage');
const AccountSettingsPage = lazyNamed(() => import('./pages/AccountSettingsPage'), 'AccountSettingsPage');
const CheckoutPage = lazyNamed(() => import('./pages/CheckoutPage'), 'CheckoutPage');
const CategoryPage = lazyNamed(() => import('./pages/CategoryPage'), 'CategoryPage');
const ProductDetailPage = lazyNamed(() => import('./pages/ProductDetailPage'), 'ProductDetailPage');
const AdminLoginPage = lazyNamed(() => import('./pages/AdminLoginPage'), 'AdminLoginPage');
const DoctorConsultancyPage = lazyNamed(() => import('./pages/DoctorConsultancyPage'), 'DoctorConsultancyPage');
const LabTestsPage = lazyNamed(() => import('./pages/LabTestsPage'), 'LabTestsPage');
const PrescriptionMedicinesPage = lazyNamed(() => import('./pages/PrescriptionMedicinesPage'), 'PrescriptionMedicinesPage');
const ServiceGuidePage = lazyNamed(() => import('./pages/ServiceGuidePage'), 'ServiceGuidePage');
const ScanQrPage = lazyNamed(() => import('./pages/ScanQrPage'), 'ScanQrPage');
const PolicyPage = lazyNamed(() => import('./pages/PolicyPage'), 'PolicyPage');
const AdminConsolePage = lazy(() => import('./pages/AdminConsolePage'));

function RouteLoadingFallback() {
  return (
    <section className="section page-hero-surface" data-route-loading="true">
      <div className="container">
        <div className="card admin-loading-card">
          <span className="eyebrow-badge">Medicsys Pharmacy</span>
          <h1 className="auth-card__title">Loading page...</h1>
        </div>
      </div>
    </section>
  );
}

function isAdminPath(path) {
  return path === '/admin' || path.startsWith('/admin/');
}

function AppShell() {
  const { pathname, navigate } = useRouter();
  const isAdminRoute = isAdminPath(pathname);

  useEffect(() => {
    const titles = {
      '/': 'Medicsys Pharmacy — Healthy Life. Happier You.',
      '/login': 'Sign In — Medicsys Pharmacy',
      '/signup': 'Sign Up — Medicsys Pharmacy',
      '/account': 'Account Settings — Medicsys Pharmacy',
      '/profile': 'Account Settings — Medicsys Pharmacy',
      '/checkout': 'Checkout — Medicsys Pharmacy',
      '/products': 'All Pharmacy Products — Medicsys Pharmacy',
      '/doctor-consultancy': 'Doctor Consultancy — Medicsys Pharmacy',
      '/lab-tests': 'Lab Tests & Diagnostics — Medicsys Pharmacy',
      '/prescription-medicines': 'Upload Prescription Medicines — Medicsys Pharmacy',
      '/otc-health-products': 'OTC Health Products & Guidelines — Medicsys Pharmacy',
      '/wellness-nutrition': 'Wellness & Nutrition Guidelines — Medicsys Pharmacy',
      '/baby-care-products': 'Baby Care Products & Guidelines — Medicsys Pharmacy',
      '/personal-care': 'Personal Care & Hygiene Guidelines — Medicsys Pharmacy',
      '/health-devices': 'Health Devices Usage Guidelines — Medicsys Pharmacy',
      '/scan-qr': 'Delivery & QR Verification Desk — Medicsys Pharmacy',
      '/admin': 'Admin Console — Medicsys Pharmacy',
      '/admin/categories': 'Categories (Admin) — Medicsys Pharmacy',
      '/admin/products': 'Products (Admin) — Medicsys Pharmacy',
      '/admin/prescriptions': 'Prescriptions (Admin) — Medicsys Pharmacy',
      '/admin/doctors': 'Doctors & Schedules (Admin) — Medicsys Pharmacy',
      '/admin/lab-tests': 'Lab Tests & Slots (Admin) — Medicsys Pharmacy',
      '/admin/orders': 'Orders (Admin) — Medicsys Pharmacy',
      '/admin/delivery-staff': 'Delivery & QR Staff (Admin) — Medicsys Pharmacy',
      '/admin/login': 'Admin Sign In — Medicsys Pharmacy',
      '/privacy-policy': 'Privacy Policy — Medicsys Pharmacy',
      '/terms-and-conditions': 'Terms & Conditions — Medicsys Pharmacy',
      '/cookie-policy': 'Cookie Policy — Medicsys Pharmacy',
      '/refund-policy': 'Refund, Return & Cancellation Policy — Medicsys Pharmacy',
      '/shipping-policy': 'Shipping & Delivery Policy — Medicsys Pharmacy',
      '/error': 'System Error — Medicsys Pharmacy',
      '/error/500': 'System Error — Medicsys Pharmacy',
    };
    if (pathname.startsWith('/category/')) {
      document.title = 'Category — Medicsys Pharmacy';
      return;
    }
    if (pathname.startsWith('/product/')) {
      document.title = 'Product Details — Medicsys Pharmacy';
      return;
    }
    document.title = titles[pathname] || (isAdminRoute ? 'Admin Portal — Medicsys Pharmacy' : 'Page Not Found — Medicsys Pharmacy');
  }, [pathname, isAdminRoute]);
  const [cartItems, setCartItems] = useState([]);
  const [catalogCategories, setCatalogCategories] = useState([]);
  const [catalogProducts, setCatalogProducts] = useState([]);
  const [paymentConfig, setPaymentConfig] = useState(null);
  const [currentUser, setCurrentUser] = useState(null);
  const [authLoading, setAuthLoading] = useState(true);
  const [currentAdmin, setCurrentAdmin] = useState(null);
  const [adminAuthLoading, setAdminAuthLoading] = useState(() => isAdminPath(pathname));
  const [searchOpen, setSearchOpen] = useState(false);
  const [cartOpen, setCartOpen] = useState(false);
  const [cookieModalOpen, setCookieModalOpen] = useState(false);
  const [selectedCategoryId, setSelectedCategoryId] = useState(null);
  const [selectedTipId, setSelectedTipId] = useState(null);
  const [infoModal, setInfoModal] = useState(null);

  const loadCatalog = React.useCallback(() => {
    fetchStorefrontCatalog()
      .then((res) => {
        if (Array.isArray(res?.categories)) {
          setCatalogCategories(res.categories);
        }
        if (Array.isArray(res?.products)) {
          setCatalogProducts(res.products);
        }
        if (res?.paymentConfig) {
          setPaymentConfig(res.paymentConfig);
        }
      })
      .catch(() => {
        // Keep current catalog if request fails
      });
  }, []);

  const wasAdminRouteRef = useRef(isAdminRoute);

  useEffect(() => {
    loadCatalog();
  }, [loadCatalog]);

  useEffect(() => {
    if (wasAdminRouteRef.current && !isAdminRoute) {
      loadCatalog();
    }
    wasAdminRouteRef.current = isAdminRoute;
  }, [isAdminRoute, loadCatalog]);

  useEffect(() => {
    let active = true;
    fetchCurrentUser()
      .then((res) => {
        if (!active) return;
        setCurrentUser(res?.user || null);
      })
      .catch(() => {
        if (!active) return;
        setCurrentUser(null);
      })
      .finally(() => {
        if (active) setAuthLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (!isAdminRoute) return undefined;
    let active = true;
    setAdminAuthLoading(true);
    fetchCurrentAdmin()
      .then((res) => {
        if (!active) return;
        setCurrentAdmin(res?.authenticated ? res.admin : null);
      })
      .catch(() => {
        if (!active) return;
        setCurrentAdmin(null);
      })
      .finally(() => {
        if (active) setAdminAuthLoading(false);
      });
    return () => {
      active = false;
    };
  }, [isAdminRoute]);

  useEffect(() => {
    if (!isAdminRoute || adminAuthLoading) return;
    if (!currentAdmin && pathname !== '/admin/login') {
      navigate('/admin/login');
    } else if (currentAdmin && pathname === '/admin/login') {
      navigate('/admin');
    }
  }, [isAdminRoute, adminAuthLoading, currentAdmin, pathname, navigate]);

  const totalCartCount = cartItems.reduce((sum, item) => sum + item.quantity, 0);

  const handleAddToCart = (product, quantity = 1, { openDrawer = true } = {}) => {
    const qtyToAdd = Math.max(1, Number(quantity) || 1);
    setCartItems((prev) => {
      const existing = prev.find((item) => item.id === product.id);
      if (existing) {
        return prev.map((item) =>
          item.id === product.id ? { ...item, quantity: item.quantity + qtyToAdd } : item
        );
      }
      return [...prev, { ...product, quantity: qtyToAdd }];
    });
    setSelectedCategoryId(null);
    if (openDrawer) {
      setCartOpen(true);
    }
  };

  const handleBuyNow = (product, quantity = 1) => {
    handleAddToCart(product, quantity, { openDrawer: false });
    navigate('/checkout');
  };

  const handleOpenCategory = (slugOrId) => {
    const matched = catalogCategories.find(
      (c) => c.slug === slugOrId || c.id === slugOrId
    );
    const targetSlug = matched?.slug || slugOrId;
    navigate(`/category/${encodeURIComponent(targetSlug)}`);
  };

  const handleUpdateQty = (id, delta) => {
    setCartItems((prev) =>
      prev
        .map((item) =>
          item.id === id ? { ...item, quantity: item.quantity + delta } : item
        )
        .filter((item) => item.quantity > 0)
    );
  };

  const handleRemoveItem = (id) => {
    setCartItems((prev) => prev.filter((item) => item.id !== id));
  };

  const renderPage = () => {
    if (pathname === '/') {
      return (
        <Home
          categories={catalogCategories}
          products={catalogProducts}
          cartItems={cartItems}
          canScanQr={Boolean(currentUser?.canScanQr)}
          onAddToCart={handleAddToCart}
          onUpdateQty={handleUpdateQty}
          onOpenContact={() => setInfoModal({ mode: 'contact' })}
          onSelectCategory={handleOpenCategory}
          onShowAllProducts={() => navigate('/products')}
          onSelectTip={(id) => setSelectedTipId(id)}
        />
      );
    }

    if (pathname === '/products' || pathname.startsWith('/category/')) {
      const categorySlug = pathname.startsWith('/category/')
        ? decodeURIComponent(pathname.slice('/category/'.length))
        : '';
      return (
        <CategoryPage
          categorySlug={categorySlug}
          categories={catalogCategories}
          products={catalogProducts}
          cartItems={cartItems}
          onAddToCart={(prod) => handleAddToCart(prod, 1, { openDrawer: false })}
          onUpdateQty={handleUpdateQty}
        />
      );
    }

    if (pathname.startsWith('/product/')) {
      const productSlug = decodeURIComponent(pathname.slice('/product/'.length));
      return (
        <ProductDetailPage
          productSlug={productSlug}
          categories={catalogCategories}
          products={catalogProducts}
          cartItems={cartItems}
          onAddToCart={(prod, qty) => handleAddToCart(prod, qty, { openDrawer: true })}
          onUpdateQty={handleUpdateQty}
          onBuyNow={handleBuyNow}
        />
      );
    }

    if (pathname === '/checkout') {
      return (
        <CheckoutPage
          cartItems={cartItems}
          currentUser={currentUser}
          paymentConfig={paymentConfig}
          onUpdateQty={handleUpdateQty}
          onClearCart={() => setCartItems([])}
        />
      );
    }

    if (pathname === '/doctor-consultancy') {
      return <DoctorConsultancyPage currentUser={currentUser} />;
    }

    if (pathname === '/lab-tests') {
      return <LabTestsPage currentUser={currentUser} />;
    }

    if (pathname === '/prescription-medicines') {
      return <PrescriptionMedicinesPage currentUser={currentUser} />;
    }

    if (SERVICE_GUIDES[pathname]) {
      return (
        <ServiceGuidePage
          routePath={pathname}
          products={catalogProducts}
          cartItems={cartItems}
          onAddToCart={handleAddToCart}
          onUpdateQty={handleUpdateQty}
        />
      );
    }

    if (pathname === '/scan-qr') {
      return <ScanQrPage currentUser={currentUser} />;
    }

    if (pathname === '/login') {
      return (
        <LoginPage
          currentUser={currentUser}
          onAuthSuccess={(u) => setCurrentUser(u)}
          onLogout={() => setCurrentUser(null)}
        />
      );
    }

    if (pathname === '/signup') {
      return (
        <SignupPage
          currentUser={currentUser}
          onAuthSuccess={(u) => setCurrentUser(u)}
          onLogout={() => setCurrentUser(null)}
        />
      );
    }

    if (pathname === '/account' || pathname === '/profile') {
      return (
        <AccountSettingsPage
          initialUser={currentUser}
          authLoading={authLoading}
          onUserUpdated={(u) => setCurrentUser(u)}
          onLogout={() => setCurrentUser(null)}
          onOpenCookiePrefs={() => setCookieModalOpen(true)}
        />
      );
    }

    if (POLICY_PAGES[pathname]) {
      return (
        <PolicyPage
          routePath={pathname}
          onOpenCookiePrefs={() => setCookieModalOpen(true)}
        />
      );
    }

    if (pathname === '/error' || pathname === '/error/500') {
      return (
        <ErrorPage
          code="500"
          title="Custom System Error"
          onRetry={() => navigate('/')}
        />
      );
    }

    return <NotFoundPage onOpenSearch={() => setSearchOpen(true)} />;
  };

  if (isAdminRoute) {
    if (adminAuthLoading) {
      return (
        <div className="admin-shell">
          <section className="section page-hero-surface">
            <div className="container">
              <div className="card admin-loading-card">
                <span className="eyebrow-badge">Medicsys Admin Security</span>
                <h1 className="auth-card__title">Verifying Administrator Session...</h1>
                <p className="benefit-card__desc">
                  Checking your administrator sign-in session.
                </p>
              </div>
            </div>
          </section>
        </div>
      );
    }

    if (!currentAdmin) {
      return (
        <Suspense fallback={<RouteLoadingFallback />}>
          <AdminLoginPage
            currentAdmin={currentAdmin}
            onAdminLoginSuccess={(admin) => setCurrentAdmin(admin)}
          />
        </Suspense>
      );
    }

    return (
      <Suspense
        fallback={
          <div className="admin-shell">
            <section className="section page-hero-surface">
              <div className="container">
                <div className="card admin-loading-card">
                  <span className="eyebrow-badge">Medicsys Admin Console</span>
                  <h1 className="auth-card__title">Loading Admin Workspace...</h1>
                </div>
              </div>
            </section>
          </div>
        }
      >
        <AdminConsolePage
          currentAdmin={currentAdmin}
          onAdminLogout={() => setCurrentAdmin(null)}
          onCatalogChanged={loadCatalog}
        />
      </Suspense>
    );
  }

  return (
    <div className="app-shell">
      <Header
        cartCount={totalCartCount}
        currentUser={currentUser}
        categories={catalogCategories}
        onOpenSearch={() => setSearchOpen(true)}
        onOpenCart={() => setCartOpen(true)}
        onSelectCategory={handleOpenCategory}
        onSelectTip={(id) => setSelectedTipId(id)}
      />

      <main>
        {pathname === '/' ? (
          renderPage()
        ) : (
          <Suspense fallback={<RouteLoadingFallback />}>{renderPage()}</Suspense>
        )}
      </main>

      <Footer onOpenCookiePrefs={() => setCookieModalOpen(true)} />

      <CookieConsent
        isOpen={cookieModalOpen}
        onClose={() => setCookieModalOpen(false)}
      />

      {searchOpen && (
        <SearchModal
          categories={catalogCategories}
          products={catalogProducts}
          onClose={() => setSearchOpen(false)}
          onSelectCategory={handleOpenCategory}
          onSelectTip={(id) => setSelectedTipId(id)}
          onAddToCart={(prod) => handleAddToCart(prod, 1, { openDrawer: true })}
        />
      )}

      {cartOpen && (
        <CartDrawer
          items={cartItems}
          onUpdateQty={handleUpdateQty}
          onRemoveItem={handleRemoveItem}
          onClearCart={() => setCartItems([])}
          onProceedToCheckout={() => {
            setCartOpen(false);
            navigate('/checkout');
          }}
          onClose={() => setCartOpen(false)}
        />
      )}

      {selectedCategoryId && (
        <CategoryModal
          categoryId={selectedCategoryId}
          categories={catalogCategories}
          products={catalogProducts}
          onAddToCart={handleAddToCart}
          onClose={() => setSelectedCategoryId(null)}
        />
      )}

      {selectedTipId && (
        <TipModal
          tipId={selectedTipId}
          onClose={() => setSelectedTipId(null)}
        />
      )}

      {infoModal && (
        <InfoPreviewModal
          mode={infoModal.mode}
          detailLabel={infoModal.detailLabel}
          onClose={() => setInfoModal(null)}
        />
      )}
    </div>
  );
}

/**
 * Root Application Entry
 * Wraps routes inside ThemeProvider (design tokens) and ErrorBoundary (custom error fallback).
 */
export function App() {
  return (
    <ThemeProvider theme={theme}>
      <RouterProvider>
        <ErrorBoundary>
          <AppShell />
        </ErrorBoundary>
      </RouterProvider>
    </ThemeProvider>
  );
}

export default App;
