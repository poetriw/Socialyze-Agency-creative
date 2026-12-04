import crypto from 'node:crypto';
import fs from 'node:fs';
import multer from 'multer';
import type { Express, Request, Response, NextFunction, CookieOptions } from 'express';
import {
  store,
  canAccessOrder,
  ORDER_STATUS_CHOICES,
  PAYMENT_STATUS_CHOICES,
  PORTFOLIO_CATEGORY_CHOICES,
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
  MAX_DELIVERABLE_FILE_BYTES,
  MAX_DELIVERABLE_FILES_PER_UPLOAD,
  validateDeliverableFile,
  saveDeliverableBuffer,
  deleteDeliverableDiskFile,
  resolveSafeUploadPath,
  buildContentDisposition,
  formatFileSize,
  getDeliverableFileCategory,
  getDeliverableFileLabel,
} from './deliverables.js';
import {
  getMidtransConfig,
  getMidtransEndpoints,
  isMidtransConfigured,
  hasMidtransKeyEnvMismatch,
  createMidtransSnapTransaction,
  createMidtransCoreCharge,
  isAllowedMidtransQrUrl,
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

const deliverableUpload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: MAX_DELIVERABLE_FILE_BYTES,
    files: MAX_DELIVERABLE_FILES_PER_UPLOAD,
  },
});

function handleDeliverableMulter(fieldName: string, multiple: boolean) {
  return (req: Request, res: Response, next: NextFunction) => {
    const mw = multiple
      ? deliverableUpload.array(fieldName, MAX_DELIVERABLE_FILES_PER_UPLOAD)
      : deliverableUpload.single(fieldName);
    mw(req, res, (err: unknown) => {
      if (err) {
        const msg =
          err instanceof multer.MulterError
            ? err.code === 'LIMIT_FILE_SIZE'
              ? 'Ukuran file terlalu besar. Maksimal 15 MB per file.'
              : err.code === 'LIMIT_FILE_COUNT'
                ? `Maksimal ${MAX_DELIVERABLE_FILES_PER_UPLOAD} file dalam sekali unggah.`
                : 'Gagal memproses file yang diunggah.'
            : 'Gagal memproses file yang diunggah.';
        store.addFlash(req.appSession, msg);
        return res.redirect('/dashboard/#manage-deliverables');
      }
      return next();
    });
  };
}

function getSafeDashboardRedirect(raw: unknown, fallback: string): string {
  const clean = String(raw ?? '').trim();
  if (clean.startsWith('/dashboard/') && !clean.startsWith('//')) {
    return clean;
  }
  return fallback;
}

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
    res.locals.PAYMENT_STATUS_CHOICES = PAYMENT_STATUS_CHOICES;
    res.locals.PORTFOLIO_CATEGORY_CHOICES = PORTFOLIO_CATEGORY_CHOICES;
    res.locals.CONSULTATION_STATUS_CHOICES = CONSULTATION_STATUS_CHOICES;
    res.locals.formatFileSize = formatFileSize;
    res.locals.getDeliverableFileCategory = getDeliverableFileCategory;
    res.locals.getDeliverableFileLabel = getDeliverableFileLabel;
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
      faqs: store.listFaqs(true),
      portfolio: store.listPortfolio(true),
      about: store.getAboutContent(),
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

  // Validated same-origin proxy for official Midtrans Core API QRIS PNG images (enables reliable display & download)
  app.get(['/api/payments/qris-image', '/api/payments/qris-image/'], async (req, res) => {
    const rawUrl = typeof req.query.url === 'string' ? req.query.url.trim() : '';
    if (!rawUrl || !isAllowedMidtransQrUrl(rawUrl)) {
      return res.status(400).json({ error: 'URL QRIS Midtrans tidak valid.' });
    }
    try {
      const upstream = await fetch(rawUrl, {
        headers: { Accept: 'image/png,image/*;q=0.9,*/*;q=0.5' },
      });
      if (!upstream.ok) {
        return res.status(502).json({ error: 'Gagal memuat gambar QRIS dari Midtrans.' });
      }
      const contentType = upstream.headers.get('content-type') || 'image/png';
      if (!contentType.toLowerCase().startsWith('image/')) {
        return res.status(502).json({ error: 'Respons QRIS Midtrans bukan gambar.' });
      }
      const buf = Buffer.from(await upstream.arrayBuffer());
      res.setHeader('Content-Type', contentType);
      res.setHeader('Cache-Control', 'private, max-age=300');
      if (req.query.download === '1') {
        const ref = typeof req.query.ref === 'string'
          ? req.query.ref.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 32)
          : 'SOCIALYZE';
        res.setHeader('Content-Disposition', `attachment; filename="QRIS-${ref || 'SOCIALYZE'}.png"`);
      }
      return res.status(200).send(buf);
    } catch (err) {
      console.error('Midtrans QRIS image proxy error:', err);
      return res.status(502).json({ error: 'Tidak dapat memuat gambar QRIS Midtrans.' });
    }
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
    const faqs = store.listFaqs(false);
    const portfolio = store.listPortfolio(false);
    const about = store.getAboutContent();
    const deliverables = store.listDeliverables();
    const customers = store.listCustomerUsers();
    const selectedOrderRef =
      typeof req.query.order === 'string'
        ? req.query.order.trim().toUpperCase()
        : orders[0]?.reference ?? '';
    const stats = store.getOrderStats();
    return res.render('website/admin', {
      orders,
      consultations,
      services,
      packages,
      articles,
      faqs,
      portfolio,
      about,
      deliverables,
      customers,
      selectedOrderRef,
      ...stats,
      messages: store.consumeFlashes(req.appSession),
    });
  });

  // Admin order status + completion info update, customer linking & delete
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
      actor: req.currentUser ? getFullName(req.currentUser) : 'Admin',
    });
    if (updated.ok) {
      broadcastOrderUpdate(updated.order);
      store.addFlash(req.appSession, `Status pesanan ${updated.order.reference} diperbarui.`);
    } else if (!updated.notFound) {
      store.addFlash(req.appSession, updated.error);
    }
    return res.redirect(getSafeDashboardRedirect(req.body?.redirect_to, '/dashboard/#orders'));
  });

  app.post('/dashboard/orders/:orderId/link-customer/', requireStaff, verifySameOriginOrCsrf, (req, res) => {
    const orderId = Number(req.params.orderId);
    const rawCustomerId = String(req.body?.customer_user_id ?? '').trim();
    const customerUserId = rawCustomerId ? Number(rawCustomerId) : null;
    const linked = store.linkOrderToCustomer(
      orderId,
      customerUserId !== null && Number.isFinite(customerUserId) ? customerUserId : null,
      req.currentUser ? getFullName(req.currentUser) : 'Admin'
    );
    if (linked.ok) {
      store.addFlash(req.appSession, `Tautan akun pelanggan untuk pesanan ${linked.order.reference} diperbarui.`);
    } else {
      store.addFlash(req.appSession, linked.error);
    }
    return res.redirect(getSafeDashboardRedirect(req.body?.redirect_to, '/dashboard/#manage-deliverables'));
  });

  app.post('/dashboard/orders/:orderId/delete/', requireStaff, verifySameOriginOrCsrf, (req, res) => {
    const orderId = Number(req.params.orderId);
    const existing = store.getOrderById(orderId);
    if (existing) {
      const orderDeliverables = store.listDeliverables(existing.reference);
      for (const del of orderDeliverables) {
        for (const f of del.files) {
          deleteDeliverableDiskFile(f.stored_name);
        }
      }
    }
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

  // Admin FAQ CRUD (Kelola FAQ)
  app.post('/dashboard/faqs/', requireStaff, verifySameOriginOrCsrf, (req, res) => {
    const created = store.createFaq({
      ...(req.body ?? {}),
      is_active: req.body?.is_active === '1' || req.body?.is_active === 'on',
    });
    if (created.ok) {
      store.addFlash(req.appSession, `FAQ "${created.faq.question}" berhasil ditambahkan.`);
    } else {
      store.addFlash(req.appSession, created.error);
    }
    return res.redirect('/dashboard/#manage-faq');
  });

  app.post('/dashboard/faqs/:id/update/', requireStaff, verifySameOriginOrCsrf, (req, res) => {
    const id = Number(req.params.id);
    const updated = store.updateFaq(id, {
      ...(req.body ?? {}),
      is_active: req.body?.is_active === '1' || req.body?.is_active === 'on',
    });
    if (updated.ok) {
      store.addFlash(req.appSession, `FAQ "${updated.faq.question}" diperbarui.`);
    } else {
      store.addFlash(req.appSession, updated.error);
    }
    return res.redirect('/dashboard/#manage-faq');
  });

  app.post('/dashboard/faqs/:id/toggle/', requireStaff, verifySameOriginOrCsrf, (req, res) => {
    const id = Number(req.params.id);
    const toggled = store.toggleFaqActive(id);
    if (toggled) {
      store.addFlash(
        req.appSession,
        `FAQ "${toggled.question}" kini ${toggled.is_active ? 'Aktif' : 'Nonaktif'}.`
      );
    }
    return res.redirect('/dashboard/#manage-faq');
  });

  app.post('/dashboard/faqs/:id/move/', requireStaff, verifySameOriginOrCsrf, (req, res) => {
    const id = Number(req.params.id);
    const dir = String(req.body?.direction ?? '') === 'up' ? 'up' : 'down';
    if (store.moveFaq(id, dir)) {
      store.addFlash(req.appSession, 'Urutan FAQ berhasil diperbarui.');
    }
    return res.redirect('/dashboard/#manage-faq');
  });

  app.post('/dashboard/faqs/:id/delete/', requireStaff, verifySameOriginOrCsrf, (req, res) => {
    const id = Number(req.params.id);
    const removed = store.deleteFaq(id);
    if (removed) {
      store.addFlash(req.appSession, `FAQ "${removed.question}" dihapus.`);
    }
    return res.redirect('/dashboard/#manage-faq');
  });

  // Admin Portfolio CRUD (Kelola Portofolio)
  app.post('/dashboard/portfolio/', requireStaff, verifySameOriginOrCsrf, (req, res) => {
    const created = store.createPortfolioItem({
      ...(req.body ?? {}),
      is_active: req.body?.is_active === '1' || req.body?.is_active === 'on',
    });
    if (created.ok) {
      store.addFlash(req.appSession, `Portofolio "${created.item.title}" berhasil ditambahkan.`);
    } else {
      store.addFlash(req.appSession, created.error);
    }
    return res.redirect('/dashboard/#manage-portfolio');
  });

  app.post('/dashboard/portfolio/:id/update/', requireStaff, verifySameOriginOrCsrf, (req, res) => {
    const id = Number(req.params.id);
    const updated = store.updatePortfolioItem(id, {
      ...(req.body ?? {}),
      is_active: req.body?.is_active === '1' || req.body?.is_active === 'on',
    });
    if (updated.ok) {
      store.addFlash(req.appSession, `Portofolio "${updated.item.title}" diperbarui.`);
    } else {
      store.addFlash(req.appSession, updated.error);
    }
    return res.redirect('/dashboard/#manage-portfolio');
  });

  app.post('/dashboard/portfolio/:id/delete/', requireStaff, verifySameOriginOrCsrf, (req, res) => {
    const id = Number(req.params.id);
    const removed = store.deletePortfolioItem(id);
    if (removed) {
      store.addFlash(req.appSession, `Portofolio "${removed.title}" dihapus.`);
    }
    return res.redirect('/dashboard/#manage-portfolio');
  });

  // Admin About Us Update (Kelola Tentang Kami)
  app.post('/dashboard/about/', requireStaff, verifySameOriginOrCsrf, (req, res) => {
    const updated = store.updateAboutContent(req.body ?? {});
    if (updated.ok) {
      store.addFlash(req.appSession, 'Informasi Tentang Kami berhasil diperbarui.');
    } else {
      store.addFlash(req.appSession, updated.error);
    }
    return res.redirect('/dashboard/#manage-about');
  });

  // Admin Project Deliverables (Kelola Hasil Layanan)
  app.post(
    '/dashboard/deliverables/',
    requireStaff,
    handleDeliverableMulter('files', true),
    verifySameOriginOrCsrf,
    (req, res) => {
      const orderReference = String(req.body?.order_reference ?? '').trim().toUpperCase();
      const title = String(req.body?.title ?? '').trim();
      const notes = String(req.body?.notes ?? '').trim();
      const workStatus = String(req.body?.work_status ?? '').trim();
      const redirectUrl = orderReference
        ? `/dashboard/?order=${encodeURIComponent(orderReference)}#manage-deliverables`
        : '/dashboard/#manage-deliverables';

      const order = store.getOrderByReference(orderReference);
      if (!order) {
        store.addFlash(req.appSession, 'Pilih pesanan terlebih dahulu sebelum mengunggah hasil layanan.');
        return res.redirect(redirectUrl);
      }

      const rawFiles = Array.isArray(req.files) ? (req.files as Express.Multer.File[]) : [];
      if (!rawFiles.length) {
        store.addFlash(req.appSession, 'Pilih minimal 1 file hasil pekerjaan untuk diunggah.');
        return res.redirect(redirectUrl);
      }

      // Validate all files before writing any file to disk
      const validatedFiles: Array<{ file: Express.Multer.File; ext: string; displayName: string }> = [];
      for (const file of rawFiles) {
        const check = validateDeliverableFile({
          originalname: file.originalname,
          mimetype: file.mimetype,
          size: file.size,
        });
        if (!check.ok) {
          store.addFlash(req.appSession, check.error);
          return res.redirect(redirectUrl);
        }
        validatedFiles.push({ file, ext: check.ext, displayName: check.displayName });
      }

      const savedFiles: Array<{
        original_name: string;
        stored_name: string;
        mime_type: string;
        size_bytes: number;
      }> = [];

      try {
        for (const item of validatedFiles) {
          const saved = saveDeliverableBuffer(item.file.buffer, item.ext);
          savedFiles.push({
            original_name: item.displayName,
            stored_name: saved.storedName,
            mime_type: item.file.mimetype || 'application/octet-stream',
            size_bytes: item.file.size,
          });
        }
      } catch {
        for (const f of savedFiles) deleteDeliverableDiskFile(f.stored_name);
        store.addFlash(req.appSession, 'Gagal menyimpan file hasil pekerjaan ke server.');
        return res.redirect(redirectUrl);
      }

      const created = store.createDeliverable({
        orderReference: order.reference,
        title,
        notes,
        uploadedBy: req.currentUser ? getFullName(req.currentUser) : 'Tim Socialyze',
        files: savedFiles,
      });

      if (!created.ok) {
        for (const f of savedFiles) deleteDeliverableDiskFile(f.stored_name);
        store.addFlash(req.appSession, created.error);
        return res.redirect(redirectUrl);
      }

      if (workStatus && (ORDER_STATUS_CHOICES as readonly string[]).includes(workStatus)) {
        const statusUpd = store.updateOrderStatus(order.id, workStatus, undefined, {
          actor: req.currentUser ? getFullName(req.currentUser) : 'Admin',
        });
        if (statusUpd.ok) {
          broadcastOrderUpdate(statusUpd.order);
        }
      }

      store.addFlash(
        req.appSession,
        `Hasil project "${created.deliverable.title}" (${savedFiles.length} file) berhasil diunggah untuk ${order.reference}.`
      );
      return res.redirect(redirectUrl);
    }
  );

  app.post('/dashboard/deliverables/:id/update/', requireStaff, verifySameOriginOrCsrf, (req, res) => {
    const id = Number(req.params.id);
    const updated = store.updateDeliverable(id, {
      title: String(req.body?.title ?? ''),
      notes: String(req.body?.notes ?? ''),
    });
    const ref = updated.ok ? updated.deliverable.order_reference : '';
    if (updated.ok) {
      store.addFlash(req.appSession, `Hasil project "${updated.deliverable.title}" diperbarui.`);
    } else {
      store.addFlash(req.appSession, updated.error);
    }
    return res.redirect(
      ref
        ? `/dashboard/?order=${encodeURIComponent(ref)}#manage-deliverables`
        : '/dashboard/#manage-deliverables'
    );
  });

  app.post(
    '/dashboard/deliverables/:id/files/',
    requireStaff,
    handleDeliverableMulter('files', true),
    verifySameOriginOrCsrf,
    (req, res) => {
      const id = Number(req.params.id);
      const existing = store.getDeliverableById(id);
      const redirectUrl = existing
        ? `/dashboard/?order=${encodeURIComponent(existing.order_reference)}#manage-deliverables`
        : '/dashboard/#manage-deliverables';
      if (!existing) {
        store.addFlash(req.appSession, 'Data hasil layanan tidak ditemukan.');
        return res.redirect(redirectUrl);
      }

      const rawFiles = Array.isArray(req.files) ? (req.files as Express.Multer.File[]) : [];
      if (!rawFiles.length) {
        store.addFlash(req.appSession, 'Pilih minimal 1 file untuk ditambahkan.');
        return res.redirect(redirectUrl);
      }

      const validatedFiles: Array<{ file: Express.Multer.File; ext: string; displayName: string }> = [];
      for (const file of rawFiles) {
        const check = validateDeliverableFile({
          originalname: file.originalname,
          mimetype: file.mimetype,
          size: file.size,
        });
        if (!check.ok) {
          store.addFlash(req.appSession, check.error);
          return res.redirect(redirectUrl);
        }
        validatedFiles.push({ file, ext: check.ext, displayName: check.displayName });
      }

      const savedFiles: Array<{
        original_name: string;
        stored_name: string;
        mime_type: string;
        size_bytes: number;
      }> = [];
      try {
        for (const item of validatedFiles) {
          const saved = saveDeliverableBuffer(item.file.buffer, item.ext);
          savedFiles.push({
            original_name: item.displayName,
            stored_name: saved.storedName,
            mime_type: item.file.mimetype || 'application/octet-stream',
            size_bytes: item.file.size,
          });
        }
      } catch {
        for (const f of savedFiles) deleteDeliverableDiskFile(f.stored_name);
        store.addFlash(req.appSession, 'Gagal menyimpan file tambahan.');
        return res.redirect(redirectUrl);
      }

      const added = store.addFilesToDeliverable(id, savedFiles);
      if (added.ok) {
        store.addFlash(req.appSession, `${savedFiles.length} file berhasil ditambahkan ke "${added.deliverable.title}".`);
      } else {
        for (const f of savedFiles) deleteDeliverableDiskFile(f.stored_name);
        store.addFlash(req.appSession, added.error);
      }
      return res.redirect(redirectUrl);
    }
  );

  app.post(
    '/dashboard/deliverables/:id/files/:fileId/replace/',
    requireStaff,
    handleDeliverableMulter('file', false),
    verifySameOriginOrCsrf,
    (req, res) => {
      const id = Number(req.params.id);
      const fileId = String(req.params.fileId ?? '');
      const existing = store.getDeliverableById(id);
      const redirectUrl = existing
        ? `/dashboard/?order=${encodeURIComponent(existing.order_reference)}#manage-deliverables`
        : '/dashboard/#manage-deliverables';
      if (!existing) {
        store.addFlash(req.appSession, 'Data hasil layanan tidak ditemukan.');
        return res.redirect(redirectUrl);
      }
      const uploaded = req.file as Express.Multer.File | undefined;
      if (!uploaded) {
        store.addFlash(req.appSession, 'Pilih file pengganti terlebih dahulu.');
        return res.redirect(redirectUrl);
      }
      const check = validateDeliverableFile({
        originalname: uploaded.originalname,
        mimetype: uploaded.mimetype,
        size: uploaded.size,
      });
      if (!check.ok) {
        store.addFlash(req.appSession, check.error);
        return res.redirect(redirectUrl);
      }

      let saved: { storedName: string; filePath: string };
      try {
        saved = saveDeliverableBuffer(uploaded.buffer, check.ext);
      } catch {
        store.addFlash(req.appSession, 'Gagal menyimpan file pengganti.');
        return res.redirect(redirectUrl);
      }

      const replaced = store.replaceDeliverableFile(id, fileId, {
        original_name: check.displayName,
        stored_name: saved.storedName,
        mime_type: uploaded.mimetype || 'application/octet-stream',
        size_bytes: uploaded.size,
      });
      if (replaced.ok) {
        deleteDeliverableDiskFile(replaced.oldStoredName);
        store.addFlash(req.appSession, `File berhasil diganti menjadi "${check.displayName}".`);
      } else {
        deleteDeliverableDiskFile(saved.storedName);
        store.addFlash(req.appSession, replaced.error);
      }
      return res.redirect(redirectUrl);
    }
  );

  app.post(
    '/dashboard/deliverables/:id/files/:fileId/delete/',
    requireStaff,
    verifySameOriginOrCsrf,
    (req, res) => {
      const id = Number(req.params.id);
      const fileId = String(req.params.fileId ?? '');
      const existing = store.getDeliverableById(id);
      const redirectUrl = existing
        ? `/dashboard/?order=${encodeURIComponent(existing.order_reference)}#manage-deliverables`
        : '/dashboard/#manage-deliverables';
      const removed = store.deleteDeliverableFile(id, fileId);
      if (removed.ok) {
        deleteDeliverableDiskFile(removed.removedFile.stored_name);
        store.addFlash(req.appSession, `File "${removed.removedFile.original_name}" dihapus.`);
      } else {
        store.addFlash(req.appSession, removed.error);
      }
      return res.redirect(redirectUrl);
    }
  );

  app.post('/dashboard/deliverables/:id/delete/', requireStaff, verifySameOriginOrCsrf, (req, res) => {
    const id = Number(req.params.id);
    const removed = store.deleteDeliverable(id);
    const ref = removed ? removed.order_reference : '';
    if (removed) {
      for (const f of removed.files) {
        deleteDeliverableDiskFile(f.stored_name);
      }
      store.addFlash(req.appSession, `Hasil project "${removed.title}" berhasil dihapus.`);
    }
    return res.redirect(
      ref
        ? `/dashboard/?order=${encodeURIComponent(ref)}#manage-deliverables`
        : '/dashboard/#manage-deliverables'
    );
  });

  // Strict authenticated & owner-authorized deliverable file download endpoint
  app.get('/api/deliverables/files/:fileId/download', (req, res) => {
    const fileId = String(req.params.fileId ?? '').trim();
    const check = store.canUserDownloadDeliverableFile(fileId, req.currentUser);
    if (!check.allowed) {
      if (check.reason === 'unauthenticated') {
        return res.status(401).json({ error: 'Silakan login terlebih dahulu untuk mengunduh file.' });
      }
      if (check.reason === 'forbidden') {
        return res.status(403).json({ error: 'Anda tidak memiliki izin untuk mengakses file ini.' });
      }
      return res.status(404).json({ error: 'File hasil pekerjaan tidak ditemukan.' });
    }

    const safePath = resolveSafeUploadPath(check.file.stored_name);
    if (!safePath || !fs.existsSync(safePath)) {
      return res.status(404).json({ error: 'File fisik tidak ditemukan di server.' });
    }

    res.setHeader('Content-Type', check.file.mime_type || 'application/octet-stream');
    res.setHeader('Content-Disposition', buildContentDisposition(check.file.original_name));
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'private, no-store');
    return res.sendFile(safePath);
  });

  // User dashboard (strictly scoped to req.currentUser's own orders & deliverables)
  app.get(['/my-dashboard', '/my-dashboard/'], requireLogin, (req, res) => {
    const user = req.currentUser!;
    if (user.is_staff) {
      return res.redirect('/dashboard/');
    }
    const orders = store.listOrdersForUser(user);
    const deliverables = store.listDeliverablesForUser(user);
    const summary = store.getUserProjectSummary(user);
    const orderByRef: Record<string, OrderRecord> = {};
    for (const ord of orders) {
      orderByRef[ord.reference.toUpperCase()] = ord;
    }
    return res.render('website/user_dashboard', {
      page_title: 'Dashboard Pengguna — SOCIALYZE',
      messages: store.consumeFlashes(req.appSession),
      values: {
        first_name: user.first_name,
        last_name: user.last_name,
        email: user.email,
        phone: user.phone,
      },
      errors: { first_name: [], last_name: [], email: [], phone: [] },
      orders,
      deliverables,
      orderByRef,
      summary,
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
      return res.redirect('/my-dashboard/#profil');
    }
    const orders = store.listOrdersForUser(user);
    const deliverables = store.listDeliverablesForUser(user);
    const summary = store.getUserProjectSummary(user);
    const orderByRef: Record<string, OrderRecord> = {};
    for (const ord of orders) {
      orderByRef[ord.reference.toUpperCase()] = ord;
    }
    return res.status(400).render('website/user_dashboard', {
      page_title: 'Dashboard Pengguna — SOCIALYZE',
      messages: store.consumeFlashes(req.appSession),
      values: result.values,
      errors: result.errors,
      orders,
      deliverables,
      orderByRef,
      summary,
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
    const linkedUserId =
      req.currentUser && !req.currentUser.is_staff ? req.currentUser.id : null;
    const created = store.createOrder(req.body, linkedUserId);
    if (!created.ok) {
      return res.status(400).json({ error: created.error });
    }

    const order = created.order;
    store.rememberOrderInSession(req.appSession, order.reference);

    const getReqOrigin = () => {
      const rawProto = String(req.headers['x-forwarded-proto'] ?? req.protocol ?? 'http')
        .split(',')[0]
        .trim()
        .toLowerCase();
      const proto = rawProto === 'https' ? 'https' : 'http';
      const rawHost = String(req.headers['x-forwarded-host'] ?? req.get('host') ?? '')
        .split(',')[0]
        .trim();
      return rawHost && /^[a-z0-9.-]+(?::\d+)?$/i.test(rawHost) ? `${proto}://${rawHost}` : undefined;
    };

    const isMidtransMethod = order.payment_method.toLowerCase().includes('midtrans');
    const midtransCfg = getMidtransConfig(process.env, getReqOrigin());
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
      // Primary: Midtrans Core API QRIS — generates official scannable QRIS PNG + qr_string immediately
      // without Midtrans Snap's third-party iframe WAF blocking the QR image.
      const qrisCharge = await createMidtransCoreCharge(order, 'qris', midtransCfg);
      if (qrisCharge.ok && (qrisCharge.qrCodeUrl || qrisCharge.qrString)) {
        coreCharge = {
          transactionId: qrisCharge.transactionId,
          paymentType: qrisCharge.paymentType,
          expiryTime: qrisCharge.expiryTime,
          qrCodeUrl: qrisCharge.qrCodeUrl,
          qrString: qrisCharge.qrString,
          deeplinkUrl: qrisCharge.deeplinkUrl,
        };
        store.updateOrderPayment(order.reference, {
          payment_status: 'Pending',
          midtrans_payment_type: qrisCharge.paymentType,
          midtrans_transaction_id: qrisCharge.transactionId,
        });
      } else {
        // Automatic fallback to Midtrans Snap if merchant account doesn't have Core API QRIS enabled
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
          midtransNotice = snap.error || (!qrisCharge.ok ? qrisCharge.error : '');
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
    const reference = String(req.params.reference || '').trim().toUpperCase();
    const order = store.getOrderByReference(reference);
    const cfg = getMidtransConfig();

    if (!order) {
      // On stateless/serverless cold starts without external DB, still query Midtrans directly
      // so the frontend detects settlement and redirects back to the homepage reliably.
      if (isMidtransConfigured(cfg) && /^SOC-[A-Z0-9-]+$/i.test(reference)) {
        const remote = await fetchMidtransTransactionStatus(reference, cfg);
        if (remote.ok) {
          const mapped = mapMidtransTransactionStatus(remote.transactionStatus, remote.fraudStatus);
          return res.json({
            reference,
            status: mapped.orderStatus,
            paymentStatus: mapped.paymentStatus,
            paymentMethod: 'Midtrans (QRIS / VA / E-Wallet)',
          });
        }
      }
      return res.status(404).json({ error: 'Pesanan tidak ditemukan.' });
    }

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
