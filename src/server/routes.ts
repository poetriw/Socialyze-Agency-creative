import crypto from 'node:crypto';
import type { Express, Request, Response, NextFunction, CookieOptions } from 'express';
import {
  store,
  canAccessOrder,
  ORDER_STATUS_CHOICES,
  CONSULTATION_STATUS_CHOICES,
  formatDateTimeDMY,
  formatDateShort,
  formatRupiah,
  escapeJs,
  getFullName,
  verifyTimingSafeToken,
  type SessionRecord,
  type UserRecord,
  type OrderRecord,
} from './store.js';
import {
  getMidtransConfig,
  getMidtransEndpoints,
  isMidtransConfigured,
  hasMidtransKeyEnvMismatch,
  createMidtransSnapTransaction,
  createMidtransCoreCharge,
  diagnoseMidtransConnection,
  fetchMidtransTransactionStatus,
  verifyMidtransSignature,
  mapMidtransTransactionStatus,
  type MidtransCoreChannel,
} from './midtrans.js';
import {
  broadcastOrderUpdate,
  broadcastOrderMessage,
  serializeOrderForClient,
  serializeMessageForClient,
} from './realtime.js';

declare global {
  namespace Express {
    interface Request {
      appSession: SessionRecord;
      currentUser: UserRecord | null;
    }
  }
}

function orderToDict(o: OrderRecord) {
  return {
    id: o.id,
    reference: o.reference,
    date: o.created_at.toISOString(),
    name: o.name,
    email: o.email,
    phone: o.phone,
    notes: o.notes,
    payment: o.payment_method,
    payment_status: o.payment_status,
    midtrans_payment_type: o.midtrans_payment_type ?? '',
    midtrans_transaction_id: o.midtrans_transaction_id ?? '',
    completion_note: o.completion_note ?? '',
    deliverable_url: o.deliverable_url ?? '',
    completed_at: o.completed_at ? o.completed_at.toISOString() : null,
    items: o.items,
    total: o.total,
    status: o.status,
  };
}

function buildCookieOptions(req: Request, httpOnly: boolean): CookieOptions {
  const isSecure = req.secure || req.headers['x-forwarded-proto'] === 'https';
  return {
    httpOnly,
    secure: isSecure,
    sameSite: isSecure ? 'none' : 'lax',
    partitioned: isSecure,
    path: '/',
  };
}

function establishSession(req: Request, res: Response, userId: number | null): void {
  const rotated = store.rotateSession(req.appSession?.id, userId);
  req.appSession = rotated;
  req.currentUser = store.getUserById(rotated.userId);
  res.cookie('socialyze_sid', rotated.id, buildCookieOptions(req, true));
  res.cookie('csrftoken', rotated.csrfToken, buildCookieOptions(req, false));
}

function createRateLimiter(maxRequests: number, windowMs: number) {
  const hits = new Map<string, number[]>();
  return (req: Request, res: Response, next: NextFunction) => {
    const ip = String(req.ip || req.socket.remoteAddress || 'unknown');
    const now = Date.now();
    const recent = (hits.get(ip) ?? []).filter((ts) => now - ts < windowMs);
    if (recent.length >= maxRequests) {
      if (req.path.startsWith('/api/')) {
        return res.status(429).json({ error: 'Terlalu banyak permintaan. Coba lagi beberapa menit lagi.' });
      }
      return res.status(429).send('Terlalu banyak percobaan. Silakan coba lagi beberapa menit lagi.');
    }
    recent.push(now);
    hits.set(ip, recent);
    if (hits.size > 5000) {
      for (const [k, list] of hits.entries()) {
        if (!list.some((ts) => now - ts < windowMs)) hits.delete(k);
      }
    }
    return next();
  };
}

const authRateLimiter = createRateLimiter(15, 15 * 60 * 1000);
const publicSubmitLimiter = createRateLimiter(30, 15 * 60 * 1000);

function verifySameOriginOrCsrf(req: Request, res: Response, next: NextFunction) {
  const origin = req.headers.origin;
  const host = (req.headers['x-forwarded-host'] as string) || req.headers.host;
  if (origin) {
    if (origin === 'null') {
      return res.status(403).json({ error: 'Origin tidak valid.' });
    }
    if (host) {
      try {
        const originHost = new URL(origin).host;
        if (originHost !== host) {
          return res.status(403).json({ error: 'Permintaan lintas origin tidak diizinkan.' });
        }
      } catch {
        return res.status(403).json({ error: 'Origin tidak valid.' });
      }
    }
  }
  const tokenFromHeader = req.headers['x-csrftoken'];
  const tokenFromBody =
    typeof req.body?.csrfmiddlewaretoken === 'string' ? req.body.csrfmiddlewaretoken : '';
  const candidate = (typeof tokenFromHeader === 'string' ? tokenFromHeader : '') || tokenFromBody;
  if (!candidate || !verifyTimingSafeToken(req.appSession.csrfToken, candidate)) {
    return res.status(403).json({ error: 'Token keamanan tidak valid. Muat ulang halaman.' });
  }
  return next();
}

function requireLogin(req: Request, res: Response, next: NextFunction) {
  if (!req.currentUser) {
    return res.redirect('/login/');
  }
  return next();
}

function requireStaff(req: Request, res: Response, next: NextFunction) {
  if (!req.currentUser || !req.currentUser.is_staff) {
    if (req.path.startsWith('/api/')) {
      return res.status(403).json({ error: 'Akses khusus staff/admin.' });
    }
    return res.redirect('/staff-login/');
  }
  return next();
}

export function registerRoutes(app: Express): void {
  // Session + CSRF cookie middleware
  app.use((req, res, next) => {
    const rawSessionId =
      typeof req.cookies?.socialyze_sid === 'string' ? req.cookies.socialyze_sid : undefined;
    const { session, isNew } = store.getOrCreateSession(rawSessionId);
    req.appSession = session;
    req.currentUser = store.getUserById(session.userId);

    if (isNew) {
      res.cookie('socialyze_sid', session.id, buildCookieOptions(req, true));
    }
    if (!req.cookies?.csrftoken) {
      res.cookie('csrftoken', session.csrfToken, buildCookieOptions(req, false));
    }

    const midtransCfg = getMidtransConfig();
    const midtransEndpoints = getMidtransEndpoints(midtransCfg.isProduction);

    res.locals.currentUser = req.currentUser;
    res.locals.csrfToken = session.csrfToken;
    res.locals.formatDateTimeDMY = formatDateTimeDMY;
    res.locals.formatDateShort = formatDateShort;
    res.locals.formatRupiah = formatRupiah;
    res.locals.escapeJs = escapeJs;
    res.locals.getFullName = getFullName;
    res.locals.getOrderMessageCount = (ref: string) => store.getOrderMessageCount(ref);
    res.locals.ORDER_STATUS_CHOICES = ORDER_STATUS_CHOICES;
    res.locals.CONSULTATION_STATUS_CHOICES = CONSULTATION_STATUS_CHOICES;
    res.locals.midtransConfigured = isMidtransConfigured(midtransCfg);
    res.locals.midtransClientKey = isMidtransConfigured(midtransCfg) ? midtransCfg.clientKey : '';
    res.locals.midtransSnapScriptUrl = midtransEndpoints.snapScriptUrl;
    next();
  });

  // Health check & common static/entry aliases for deployments
  app.get(['/health', '/healthz'], (_req, res) => {
    return res.status(200).json({ ok: true });
  });

  app.get('/favicon.ico', (_req, res) => {
    return res.redirect(302, '/static/website/images/logo.png');
  });

  app.get(['/index.html', '/home', '/home/'], (_req, res) => {
    return res.redirect(302, '/');
  });

  app.get(['/admin', '/admin/'], (_req, res) => {
    return res.redirect(302, '/dashboard/');
  });

  // Home page
  app.get('/', (req, res) => {
    res.cookie('csrftoken', req.appSession.csrfToken, buildCookieOptions(req, false));
    res.render('website/index', {
      services: store.listServices(),
      packages: store.listPackages(),
      articles: store.listArticles(true),
    });
  });

  // Public published articles JSON endpoint
  app.get(['/api/articles', '/api/articles/'], (_req, res) => {
    return res.json({
      articles: store.listArticles(true).map((a) => ({
        id: a.id,
        slug: a.slug,
        title: a.title,
        category: a.category,
        excerpt: a.excerpt,
        content: a.content,
        author: a.author,
        read_time: a.read_time,
        cover_image: a.cover_image,
        created_at: a.created_at.toISOString(),
      })),
    });
  });

  // Public Midtrans client config (never leaks server key)
  app.get(['/api/payments/config', '/api/payments/config/'], (_req, res) => {
    const cfg = getMidtransConfig();
    const configured = isMidtransConfigured(cfg);
    const endpoints = getMidtransEndpoints(cfg.isProduction);
    return res.json({
      midtransConfigured: configured,
      clientKey: configured ? cfg.clientKey : '',
      snapScriptUrl: endpoints.snapScriptUrl,
      isProduction: cfg.isProduction,
      keyEnvMismatch: hasMidtransKeyEnvMismatch(cfg),
    });
  });

  // Staff-only read-only Midtrans connectivity diagnostic (never leaks keys)
  app.get(['/api/payments/diagnostics', '/api/payments/diagnostics/'], requireStaff, async (_req, res) => {
    const diag = await diagnoseMidtransConnection(getMidtransConfig());
    return res.json(diag);
  });

  app.post('/api/payments/retry-snap/:reference/', requireStaff, verifySameOriginOrCsrf, async (req, res) => {
    const order = store.getOrderByReference(req.params.reference);
    if (!order) {
      return res.status(404).json({ error: 'Pesanan tidak ditemukan.' });
    }
    const cfg = getMidtransConfig();
    const snap = await createMidtransSnapTransaction(order, cfg);
    if (!snap.ok) {
      return res.status(502).json({ ok: false, error: snap.error });
    }
    store.updateOrderPayment(order.reference, {
      midtrans_token: snap.token,
      midtrans_redirect_url: snap.redirectUrl,
    });
    return res.json({ ok: true, hasToken: true, redirectUrl: snap.redirectUrl });
  });

  // Register
  app.get(['/register', '/register/'], (req, res) => {
    if (req.currentUser) {
      return res.redirect('/my-dashboard/');
    }
    return res.render('website/register', {
      page_title: 'Akun Socialyze',
      messages: store.consumeFlashes(req.appSession),
      values: { username: '', first_name: '', last_name: '', email: '' },
      errors: { username: [], first_name: [], last_name: [], email: [], password1: [], password2: [] },
      nonFieldErrors: [],
    });
  });

  app.post(['/register', '/register/'], authRateLimiter, verifySameOriginOrCsrf, (req, res) => {
    if (req.currentUser) {
      return res.redirect('/my-dashboard/');
    }
    const { result, user } = store.validateAndRegister(req.body ?? {});
    if (result.valid && user) {
      establishSession(req, res, user.id);
      store.addFlash(req.appSession, 'Akun berhasil dibuat. Selamat datang di Socialyze!');
      return res.redirect('/my-dashboard/');
    }
    return res.status(400).render('website/register', {
      page_title: 'Akun Socialyze',
      messages: store.consumeFlashes(req.appSession),
      values: result.values,
      errors: result.errors,
      nonFieldErrors: result.nonFieldErrors,
    });
  });

  // User login
  app.get(['/login', '/login/'], (req, res) => {
    if (req.currentUser) {
      return res.redirect(req.currentUser.is_staff ? '/dashboard/' : '/my-dashboard/');
    }
    return res.render('website/login', {
      page_title: 'Akun Socialyze',
      messages: store.consumeFlashes(req.appSession),
      error: '',
    });
  });

  app.post(['/login', '/login/'], authRateLimiter, verifySameOriginOrCsrf, (req, res) => {
    if (req.currentUser) {
      return res.redirect(req.currentUser.is_staff ? '/dashboard/' : '/my-dashboard/');
    }
    const username = String(req.body?.username ?? '').trim();
    const password = String(req.body?.password ?? '');
    const user = store.authenticate(username, password);
    if (user) {
      establishSession(req, res, user.id);
      return res.redirect(user.is_staff ? '/dashboard/' : '/my-dashboard/');
    }
    return res.status(401).render('website/login', {
      page_title: 'Akun Socialyze',
      messages: store.consumeFlashes(req.appSession),
      error: 'Username atau password salah.',
    });
  });

  // Logout
  app.post(['/logout', '/logout/'], verifySameOriginOrCsrf, (req, res) => {
    establishSession(req, res, null);
    return res.redirect('/');
  });

  app.get(['/logout', '/logout/'], (_req, res) => {
    return res.redirect('/');
  });

  // Staff login & first-run one-time admin claim
  app.get(['/staff-login', '/staff-login/'], (req, res) => {
    if (req.currentUser && req.currentUser.is_staff) {
      return res.redirect('/dashboard/');
    }
    return res.render('registration/staff_login', {
      error: '',
      adminReady: store.hasConfiguredAdmin(),
    });
  });

  app.post(['/staff-login/setup', '/staff-login/setup/'], authRateLimiter, verifySameOriginOrCsrf, (req, res) => {
    if (store.hasConfiguredAdmin()) {
      return res.status(403).render('registration/staff_login', {
        error: 'Akun admin sudah aktif. Silakan masuk dengan kredensial admin kamu.',
        adminReady: true,
      });
    }
    const claimed = store.claimInitialAdmin(req.body ?? {});
    if (!claimed.ok) {
      return res.status(400).render('registration/staff_login', {
        error: claimed.error,
        adminReady: false,
      });
    }
    establishSession(req, res, claimed.user.id);
    store.addFlash(req.appSession, 'Akun admin berhasil dibuat dan diamankan.');
    return res.redirect('/dashboard/');
  });

  app.post(['/staff-login', '/staff-login/'], authRateLimiter, verifySameOriginOrCsrf, (req, res) => {
    if (req.currentUser && req.currentUser.is_staff) {
      return res.redirect('/dashboard/');
    }
    if (!store.hasConfiguredAdmin()) {
      return res.redirect('/staff-login/');
    }
    const username = String(req.body?.username ?? '').trim();
    const password = String(req.body?.password ?? '');
    const user = store.authenticate(username, password);
    if (user && user.is_staff) {
      establishSession(req, res, user.id);
      return res.redirect('/dashboard/');
    }
    return res.status(401).render('registration/staff_login', {
      error: 'Username atau password salah, atau akun bukan admin.',
      adminReady: true,
    });
  });

  // Admin dashboard
  app.get(['/dashboard', '/dashboard/'], requireStaff, (req, res) => {
    const orders = store.listOrders();
    const consultations = store.listConsultations();
    const services = store.listServices();
    const packages = store.listPackages();
    const articles = store.listArticles(false);
    const stats = store.getOrderStats();
    return res.render('website/admin', {
      orders,
      consultations,
      services,
      packages,
      articles,
      ...stats,
      messages: store.consumeFlashes(req.appSession),
    });
  });

  // Admin order status + completion info update & delete
  app.post('/dashboard/orders/:orderId/status/', requireStaff, verifySameOriginOrCsrf, (req, res) => {
    const orderId = Number(req.params.orderId);
    const status = String(req.body?.status ?? '');
    const paymentStatus =
      typeof req.body?.payment_status === 'string' ? req.body.payment_status : undefined;
    const completionNote =
      typeof req.body?.completion_note === 'string' ? req.body.completion_note : undefined;
    const deliverableUrl =
      typeof req.body?.deliverable_url === 'string' ? req.body.deliverable_url : undefined;

    const updated = store.updateOrderStatus(orderId, status, paymentStatus, {
      completionNote,
      deliverableUrl,
    });
    if (updated.ok) {
      broadcastOrderUpdate(updated.order);
      store.addFlash(req.appSession, `Status pesanan ${updated.order.reference} diperbarui.`);
    } else if (!updated.notFound) {
      store.addFlash(req.appSession, updated.error);
    }
    return res.redirect('/dashboard/#orders');
  });

  app.post('/dashboard/orders/:orderId/delete/', requireStaff, verifySameOriginOrCsrf, (req, res) => {
    const orderId = Number(req.params.orderId);
    const removed = store.deleteOrder(orderId);
    if (removed) {
      store.addFlash(req.appSession, `Pesanan ${removed.reference} dihapus.`);
    }
    return res.redirect('/dashboard/#orders');
  });

  // Admin consultation status update & delete
  app.post(
    '/dashboard/consultations/:consultationId/status/',
    requireStaff,
    verifySameOriginOrCsrf,
    (req, res) => {
      const id = Number(req.params.consultationId);
      const status = String(req.body?.status ?? '');
      const updated = store.updateConsultationStatus(id, status);
      if (updated.ok) {
        store.addFlash(
          req.appSession,
          `Status konsultasi ${updated.consultation.reference} diperbarui.`
        );
      } else if (!updated.notFound) {
        store.addFlash(req.appSession, 'Status konsultasi tidak valid.');
      }
      return res.redirect('/dashboard/#consultations');
    }
  );

  app.post(
    '/dashboard/consultations/:consultationId/delete/',
    requireStaff,
    verifySameOriginOrCsrf,
    (req, res) => {
      const id = Number(req.params.consultationId);
      const removed = store.deleteConsultation(id);
      if (removed) {
        store.addFlash(req.appSession, `Konsultasi ${removed.reference} dihapus.`);
      }
      return res.redirect('/dashboard/#consultations');
    }
  );

  // Admin Services CRUD (Kelola Layanan)
  app.post('/dashboard/services/', requireStaff, verifySameOriginOrCsrf, (req, res) => {
    const created = store.createService(req.body ?? {});
    if (created.ok) {
      store.addFlash(req.appSession, `Layanan "${created.service.title}" berhasil ditambahkan.`);
    } else {
      store.addFlash(req.appSession, created.error);
    }
    return res.redirect('/dashboard/#manage-services');
  });

  app.post('/dashboard/services/:id/update/', requireStaff, verifySameOriginOrCsrf, (req, res) => {
    const id = Number(req.params.id);
    const updated = store.updateService(id, req.body ?? {});
    if (updated.ok) {
      store.addFlash(req.appSession, `Layanan "${updated.service.title}" diperbarui.`);
    } else {
      store.addFlash(req.appSession, updated.error);
    }
    return res.redirect('/dashboard/#manage-services');
  });

  app.post('/dashboard/services/:id/delete/', requireStaff, verifySameOriginOrCsrf, (req, res) => {
    const id = Number(req.params.id);
    const removed = store.deleteService(id);
    if (removed) {
      store.addFlash(req.appSession, `Layanan "${removed.title}" dihapus.`);
    }
    return res.redirect('/dashboard/#manage-services');
  });

  // Admin Packages CRUD (Kelola Paket)
  app.post('/dashboard/packages/', requireStaff, verifySameOriginOrCsrf, (req, res) => {
    const created = store.createPackage({
      ...(req.body ?? {}),
      is_featured: req.body?.is_featured === '1' || req.body?.is_featured === 'on',
    });
    if (created.ok) {
      store.addFlash(req.appSession, `Paket "${created.pkg.name}" berhasil ditambahkan.`);
    } else {
      store.addFlash(req.appSession, created.error);
    }
    return res.redirect('/dashboard/#manage-packages');
  });

  app.post('/dashboard/packages/:id/update/', requireStaff, verifySameOriginOrCsrf, (req, res) => {
    const id = Number(req.params.id);
    const updated = store.updatePackage(id, {
      ...(req.body ?? {}),
      is_featured: req.body?.is_featured === '1' || req.body?.is_featured === 'on',
    });
    if (updated.ok) {
      store.addFlash(req.appSession, `Paket "${updated.pkg.name}" diperbarui.`);
    } else {
      store.addFlash(req.appSession, updated.error);
    }
    return res.redirect('/dashboard/#manage-packages');
  });

  app.post('/dashboard/packages/:id/delete/', requireStaff, verifySameOriginOrCsrf, (req, res) => {
    const id = Number(req.params.id);
    const removed = store.deletePackage(id);
    if (removed) {
      store.addFlash(req.appSession, `Paket "${removed.name}" dihapus.`);
    }
    return res.redirect('/dashboard/#manage-packages');
  });

  // Admin Articles CRUD (Kelola Artikel)
  app.post('/dashboard/articles/', requireStaff, verifySameOriginOrCsrf, (req, res) => {
    const created = store.createArticle({
      ...(req.body ?? {}),
      is_published: req.body?.is_published === '1' || req.body?.is_published === 'on',
    });
    if (created.ok) {
      store.addFlash(req.appSession, `Artikel "${created.article.title}" berhasil ditambahkan.`);
    } else {
      store.addFlash(req.appSession, created.error);
    }
    return res.redirect('/dashboard/#manage-articles');
  });

  app.post('/dashboard/articles/:id/update/', requireStaff, verifySameOriginOrCsrf, (req, res) => {
    const id = Number(req.params.id);
    const updated = store.updateArticle(id, {
      ...(req.body ?? {}),
      is_published: req.body?.is_published === '1' || req.body?.is_published === 'on',
    });
    if (updated.ok) {
      store.addFlash(req.appSession, `Artikel "${updated.article.title}" diperbarui.`);
    } else {
      store.addFlash(req.appSession, updated.error);
    }
    return res.redirect('/dashboard/#manage-articles');
  });

  app.post('/dashboard/articles/:id/delete/', requireStaff, verifySameOriginOrCsrf, (req, res) => {
    const id = Number(req.params.id);
    const removed = store.deleteArticle(id);
    if (removed) {
      store.addFlash(req.appSession, `Artikel "${removed.title}" dihapus.`);
    }
    return res.redirect('/dashboard/#manage-articles');
  });

  // User dashboard
  app.get(['/my-dashboard', '/my-dashboard/'], requireLogin, (req, res) => {
    const user = req.currentUser!;
    if (user.is_staff) {
      return res.redirect('/dashboard/');
    }
    const orders = store.listOrdersByEmail(user.email);
    return res.render('website/user_dashboard', {
      page_title: 'Akun Socialyze',
      messages: store.consumeFlashes(req.appSession),
      values: {
        first_name: user.first_name,
        last_name: user.last_name,
        email: user.email,
        phone: user.phone,
      },
      errors: { first_name: [], last_name: [], email: [], phone: [] },
      orders,
    });
  });

  app.post(['/my-dashboard', '/my-dashboard/'], requireLogin, verifySameOriginOrCsrf, (req, res) => {
    const user = req.currentUser!;
    if (user.is_staff) {
      return res.redirect('/dashboard/');
    }
    const result = store.validateAndUpdateProfile(user, req.body ?? {});
    if (result.valid) {
      store.addFlash(req.appSession, 'Profil berhasil diperbarui.');
      return res.redirect('/my-dashboard/');
    }
    const orders = store.listOrdersByEmail(user.email);
    return res.status(400).render('website/user_dashboard', {
      page_title: 'Akun Socialyze',
      messages: store.consumeFlashes(req.appSession),
      values: result.values,
      errors: result.errors,
      orders,
    });
  });

  // Admin profile
  app.get(['/admin-profile', '/admin-profile/'], requireLogin, (req, res) => {
    const user = req.currentUser!;
    if (!user.is_staff) {
      return res.redirect('/my-dashboard/');
    }
    return res.render('website/profile', {
      page_title: 'Akun Socialyze',
      heading: 'Perbarui Profil Admin',
      back_url: '/dashboard/',
      messages: store.consumeFlashes(req.appSession),
      values: {
        first_name: user.first_name,
        last_name: user.last_name,
        email: user.email,
        phone: user.phone,
      },
      errors: { first_name: [], last_name: [], email: [], phone: [] },
    });
  });

  app.post(['/admin-profile', '/admin-profile/'], requireLogin, verifySameOriginOrCsrf, (req, res) => {
    const user = req.currentUser!;
    if (!user.is_staff) {
      return res.redirect('/my-dashboard/');
    }
    const result = store.validateAndUpdateProfile(user, req.body ?? {});
    if (result.valid) {
      store.addFlash(req.appSession, 'Profil admin berhasil diperbarui.');
      return res.redirect('/admin-profile/');
    }
    return res.status(400).render('website/profile', {
      page_title: 'Akun Socialyze',
      heading: 'Perbarui Profil Admin',
      back_url: '/dashboard/',
      messages: store.consumeFlashes(req.appSession),
      values: result.values,
      errors: result.errors,
    });
  });

  // JSON APIs — Orders & Midtrans Snap
  app.post(['/api/orders', '/api/orders/'], publicSubmitLimiter, verifySameOriginOrCsrf, async (req, res) => {
    if (!req.body || typeof req.body !== 'object') {
      return res.status(400).send('JSON tidak valid.');
    }
    const created = store.createOrder(req.body);
    if (!created.ok) {
      return res.status(400).json({ error: created.error });
    }

    const order = created.order;
    store.rememberOrderInSession(req.appSession, order.reference);

    const isMidtransMethod = order.payment_method.toLowerCase().includes('midtrans');
    const midtransCfg = getMidtransConfig();
    const configured = isMidtransConfigured(midtransCfg);
    const keyEnvMismatch = hasMidtransKeyEnvMismatch(midtransCfg);

    let snapToken = '';
    let redirectUrl = '';
    let midtransNotice = '';
    let coreCharge: {
      transactionId: string;
      paymentType: string;
      expiryTime?: string;
      qrCodeUrl?: string;
      qrString?: string;
      deeplinkUrl?: string;
      vaNumber?: string;
      vaBank?: string;
    } | null = null;

    if (isMidtransMethod && configured) {
      const snap = await createMidtransSnapTransaction(order, midtransCfg);
      if (snap.ok) {
        snapToken = snap.token;
        redirectUrl = snap.redirectUrl;
        store.updateOrderPayment(order.reference, {
          midtrans_token: snap.token,
          midtrans_redirect_url: snap.redirectUrl,
          payment_status: 'Menunggu Pembayaran',
        });
      } else {
        midtransNotice = snap.error;
        // Try Midtrans Core API QRIS directly as automatic fallback if Snap rejected
        const qrisCharge = await createMidtransCoreCharge(order, 'qris', midtransCfg);
        if (qrisCharge.ok) {
          coreCharge = {
            transactionId: qrisCharge.transactionId,
            paymentType: qrisCharge.paymentType,
            expiryTime: qrisCharge.expiryTime,
            qrCodeUrl: qrisCharge.qrCodeUrl,
            qrString: qrisCharge.qrString,
            deeplinkUrl: qrisCharge.deeplinkUrl,
          };
          midtransNotice = '';
          store.updateOrderPayment(order.reference, {
            payment_status: 'Pending',
            midtrans_payment_type: qrisCharge.paymentType,
            midtrans_transaction_id: qrisCharge.transactionId,
          });
        }
      }
    }

    return res.status(201).json({
      id: order.reference,
      name: order.name,
      email: order.email,
      status: order.status,
      paymentMethod: order.payment_method,
      paymentStatus: order.payment_status,
      items: order.items,
      total: order.total,
      midtransConfigured: configured,
      isProduction: midtransCfg.isProduction,
      keyEnvMismatch,
      snapToken,
      redirectUrl,
      coreCharge,
      midtransNotice,
    });
  });

  // Direct Midtrans Core API charge (QRIS / GoPay / Virtual Account) rendered inside SOCIALYZE payment modal
  const CORE_API_CHANNELS = new Set<MidtransCoreChannel>([
    'qris',
    'gopay',
    'bank_transfer_bca',
    'bank_transfer_bni',
    'bank_transfer_bri',
    'bank_transfer_mandiri',
  ]);

  app.post('/api/orders/:reference/midtrans-charge/', verifySameOriginOrCsrf, async (req, res) => {
    const cfg = getMidtransConfig();
    if (!isMidtransConfigured(cfg)) {
      return res.status(503).json({ error: 'Midtrans belum dikonfigurasi.' });
    }
    const order = store.getOrderByReference(req.params.reference);
    if (!order) {
      return res.status(404).json({ error: 'Pesanan tidak ditemukan.' });
    }
    const email = typeof req.body?.email === 'string' ? req.body.email : undefined;
    if (!canAccessOrder(order, req.currentUser, req.appSession.orderRefs, email)) {
      return res.status(403).json({ error: 'Tidak memiliki akses untuk memproses pembayaran pesanan ini.' });
    }
    const rawChannel = String(req.body?.channel ?? 'qris').trim().toLowerCase() as MidtransCoreChannel;
    if (!CORE_API_CHANNELS.has(rawChannel)) {
      return res.status(400).json({ error: 'Channel pembayaran Midtrans Core API tidak valid.' });
    }

    const charge = await createMidtransCoreCharge(order, rawChannel, cfg);
    if (!charge.ok) {
      return res.status(502).json({ ok: false, error: charge.error });
    }

    const updated = store.updateOrderPayment(order.reference, {
      payment_status: 'Pending',
      midtrans_payment_type: charge.paymentType,
      midtrans_transaction_id: charge.transactionId,
    });
    if (updated) broadcastOrderUpdate(updated);

    return res.json({
      ok: true,
      reference: order.reference,
      paymentStatus: updated?.payment_status ?? 'Pending',
      charge,
    });
  });

  // Sandbox Midtrans / manual payment confirmation when live Snap token is unavailable (blocked in production)
  const ALLOWED_SANDBOX_CHANNELS = new Set([
    'qris',
    'bank_transfer_bca',
    'bank_transfer_bni',
    'bank_transfer_bri',
    'bank_transfer_mandiri',
    'gopay',
    'shopeepay',
    'credit_card',
    'manual_transfer',
  ]);

  app.post('/api/orders/:reference/sandbox-pay/', verifySameOriginOrCsrf, (req, res) => {
    const cfg = getMidtransConfig();
    if (cfg.isProduction) {
      return res.status(403).json({
        error: 'Konfirmasi sandbox tidak tersedia pada mode produksi. Gunakan pembayaran Midtrans resmi.',
      });
    }

    const order = store.getOrderByReference(req.params.reference);
    if (!order) {
      return res.status(404).json({ error: 'Pesanan tidak ditemukan.' });
    }

    const email = typeof req.body?.email === 'string' ? req.body.email : undefined;
    if (!canAccessOrder(order, req.currentUser, req.appSession.orderRefs, email)) {
      return res.status(403).json({ error: 'Tidak memiliki akses untuk memproses pembayaran pesanan ini.' });
    }

    const channel = String(req.body?.channel ?? '').trim().toLowerCase();
    if (!ALLOWED_SANDBOX_CHANNELS.has(channel)) {
      return res.status(400).json({ error: 'Metode pembayaran tidak valid.' });
    }

    if (channel === 'manual_transfer') {
      const updated = store.updateOrderPayment(order.reference, {
        payment_status: 'Pending',
        midtrans_payment_type: 'manual_transfer',
      });
      if (updated) broadcastOrderUpdate(updated);
      return res.json({
        ok: true,
        reference: order.reference,
        paymentStatus: updated?.payment_status ?? 'Pending',
        status: updated?.status ?? order.status,
      });
    }

    if (order.midtrans_token && isMidtransConfigured(cfg)) {
      return res.status(400).json({
        error: 'Transaksi Midtrans resmi sedang aktif. Selesaikan pembayaran melalui jendela Midtrans Snap.',
      });
    }

    const txId = `SBX-${crypto.randomBytes(6).toString('hex').toUpperCase()}`;
    const updated = store.updateOrderPayment(order.reference, {
      payment_status: 'Lunas',
      status: 'Sedang ditinjau',
      midtrans_payment_type: channel,
      midtrans_transaction_id: txId,
    });
    if (updated) {
      broadcastOrderUpdate(updated);
    }

    return res.json({
      ok: true,
      reference: order.reference,
      paymentStatus: updated?.payment_status ?? 'Lunas',
      status: updated?.status ?? 'Sedang ditinjau',
      transactionId: txId,
      paymentType: channel,
    });
  });

  // Order Live Chat & Completion Info REST endpoints (complementing WebSocket /ws/orders)
  app.get('/api/orders/:reference/chat/', (req, res) => {
    const order = store.getOrderByReference(req.params.reference);
    if (!order) {
      return res.status(404).json({ error: 'Kode pesanan tidak ditemukan.' });
    }
    const email = typeof req.query.email === 'string' ? req.query.email : undefined;
    if (!canAccessOrder(order, req.currentUser, req.appSession.orderRefs, email)) {
      return res.status(403).json({
        error: 'Masukkan email yang digunakan saat memesan untuk membuka info dan live chat pesanan.',
      });
    }
    store.rememberOrderInSession(req.appSession, order.reference);
    return res.json({
      order: serializeOrderForClient(order),
      messages: store.listOrderMessages(order.reference).map(serializeMessageForClient),
    });
  });

  app.post('/api/orders/:reference/chat/', verifySameOriginOrCsrf, (req, res) => {
    const order = store.getOrderByReference(req.params.reference);
    if (!order) {
      return res.status(404).json({ error: 'Kode pesanan tidak ditemukan.' });
    }
    const email = typeof req.body?.email === 'string' ? req.body.email : undefined;
    if (!canAccessOrder(order, req.currentUser, req.appSession.orderRefs, email)) {
      return res.status(403).json({ error: 'Tidak memiliki akses ke ruang chat pesanan ini.' });
    }
    store.rememberOrderInSession(req.appSession, order.reference);
    const senderRole: 'admin' | 'client' = req.currentUser?.is_staff ? 'admin' : 'client';
    const senderName =
      senderRole === 'admin'
        ? req.currentUser
          ? `${getFullName(req.currentUser)} (Tim Socialyze)`
          : 'Tim Socialyze'
        : order.name;
    const saved = store.addOrderMessage(
      order.reference,
      senderRole,
      senderName,
      String(req.body?.message ?? '')
    );
    if (!saved.ok) {
      return res.status(400).json({ error: saved.error });
    }
    broadcastOrderMessage(order.reference, saved.message);
    return res.status(201).json({ message: serializeMessageForClient(saved.message) });
  });

  // Midtrans server-to-server webhook notification (SHA-512 verified)
  app.post(['/api/midtrans/notification', '/api/midtrans/notification/'], (req, res) => {
    const cfg = getMidtransConfig();
    if (!isMidtransConfigured(cfg)) {
      return res.status(503).json({ error: 'Midtrans belum dikonfigurasi.' });
    }
    const body = req.body ?? {};
    const orderId = String(body.order_id ?? '');
    const statusCode = String(body.status_code ?? '');
    const grossAmount = String(body.gross_amount ?? '');
    const signatureKey = String(body.signature_key ?? '');

    if (!verifyMidtransSignature(orderId, statusCode, grossAmount, cfg.serverKey, signatureKey)) {
      return res.status(401).json({ error: 'Signature Midtrans tidak valid.' });
    }

    const mapped = mapMidtransTransactionStatus(
      String(body.transaction_status ?? ''),
      String(body.fraud_status ?? '')
    );

    const updated = store.updateOrderPayment(orderId, {
      payment_status: mapped.paymentStatus,
      status: mapped.orderStatus,
      midtrans_transaction_id: body.transaction_id ? String(body.transaction_id) : undefined,
      midtrans_payment_type: body.payment_type ? String(body.payment_type) : undefined,
    });

    if (!updated) {
      return res.status(404).json({ error: 'Pesanan tidak ditemukan.' });
    }

    broadcastOrderUpdate(updated);

    return res.json({
      ok: true,
      reference: updated.reference,
      paymentStatus: updated.payment_status,
      status: updated.status,
    });
  });

  // Refresh/check Midtrans payment status for a specific order reference
  app.get('/api/orders/:reference/status/', async (req, res) => {
    const order = store.getOrderByReference(req.params.reference);
    if (!order) {
      return res.status(404).json({ error: 'Pesanan tidak ditemukan.' });
    }
    const cfg = getMidtransConfig();
    if (
      isMidtransConfigured(cfg) &&
      order.payment_method.toLowerCase().includes('midtrans') &&
      order.payment_status !== 'Lunas'
    ) {
      const remote = await fetchMidtransTransactionStatus(order.reference, cfg);
      if (remote.ok) {
        const mapped = mapMidtransTransactionStatus(remote.transactionStatus, remote.fraudStatus);
        const updated = store.updateOrderPayment(order.reference, {
          payment_status: mapped.paymentStatus,
          status: mapped.orderStatus,
          midtrans_transaction_id: remote.transactionId,
          midtrans_payment_type: remote.paymentType,
        });
        if (updated) broadcastOrderUpdate(updated);
      }
    }
    return res.json({
      reference: order.reference,
      status: order.status,
      paymentStatus: order.payment_status,
      paymentMethod: order.payment_method,
    });
  });

  app.get(['/api/orders', '/api/orders/'], requireStaff, (_req, res) => {
    return res.json({ orders: store.listOrders().map(orderToDict) });
  });

  app.patch('/api/orders/:orderId/', requireStaff, verifySameOriginOrCsrf, (req, res) => {
    const orderId = Number(req.params.orderId);
    const updated = store.updateOrderStatus(
      orderId,
      String(req.body?.status ?? ''),
      typeof req.body?.payment_status === 'string' ? req.body.payment_status : undefined,
      {
        completionNote:
          typeof req.body?.completion_note === 'string' ? req.body.completion_note : undefined,
        deliverableUrl:
          typeof req.body?.deliverable_url === 'string' ? req.body.deliverable_url : undefined,
      }
    );
    if (!updated.ok) {
      return res.status(updated.notFound ? 404 : 400).json({ error: updated.error });
    }
    broadcastOrderUpdate(updated.order);
    return res.json({
      ok: true,
      status: updated.order.status,
      payment_status: updated.order.payment_status,
    });
  });

  app.delete('/api/orders/:orderId/', requireStaff, verifySameOriginOrCsrf, (req, res) => {
    const orderId = Number(req.params.orderId);
    const removed = store.deleteOrder(orderId);
    if (!removed) {
      return res.status(404).json({ error: 'Pesanan tidak ditemukan.' });
    }
    return res.json({ ok: true });
  });

  app.post(['/api/consultations', '/api/consultations/'], publicSubmitLimiter, verifySameOriginOrCsrf, (req, res) => {
    if (!req.body || typeof req.body !== 'object') {
      return res.status(400).send('JSON tidak valid.');
    }
    const created = store.createConsultation(req.body);
    if (!created.ok) {
      return res.status(400).json({ error: created.error });
    }
    return res.status(201).json({
      id: created.consultation.reference,
      name: created.consultation.name,
      status: created.consultation.status,
    });
  });

  app.get(['/api/admin/consultations', '/api/admin/consultations/'], requireStaff, (_req, res) => {
    return res.json({
      consultations: store.listConsultations().map((c) => ({
        id: c.id,
        reference: c.reference,
        date: c.created_at.toISOString(),
        name: c.name,
        email: c.email,
        service: c.service,
        budget: c.budget,
        brief: c.brief,
        status: c.status,
      })),
    });
  });

  app.use((req, res) => {
    if (req.path.startsWith('/api/')) {
      return res.status(404).json({ error: 'Endpoint tidak ditemukan.' });
    }
    return res
      .status(404)
      .type('html')
      .send(
        '<!DOCTYPE html><html lang="id"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1.0"><title>Halaman Tidak Ditemukan — SOCIALYZE</title><style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#430709;color:#fff8ca;font-family:system-ui,sans-serif;padding:24px;text-align:center}.card{max-width:440px;background:#fff8ca;color:#430709;padding:32px;border-radius:16px}a{display:inline-block;margin-top:16px;padding:12px 20px;background:#6b0b0d;color:#fff8ca;text-decoration:none;border-radius:10px;font-weight:700}</style></head><body><div class="card"><h1>Halaman tidak ditemukan</h1><p>Alamat yang kamu buka tidak tersedia di website Socialyze.</p><a href="/">Kembali ke Beranda</a></div></body></html>'
      );
  });
}
