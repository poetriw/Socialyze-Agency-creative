import test from 'node:test';
import assert from 'node:assert/strict';
import {
  AppStore,
  validateOrderPayload,
  validateConsultationPayload,
  isSafeHttpUrl,
  isSafeImageUrl,
  canAccessOrder,
  escapeJs,
  getFullName,
  formatRupiah,
  verifyTimingSafeToken,
} from './store';

test('validateOrderPayload calculates total server-side from catalog and accepts Midtrans method', () => {
  const res = validateOrderPayload({
    name: 'Rina Putri',
    email: 'rina@brand.id',
    phone: '08123456789',
    notes: 'Butuh cepat',
    payment: 'Midtrans (QRIS / VA / E-Wallet)',
    items: [
      { name: 'Brand Starter', price: 1 },
      { name: 'Social Boost', price: 99 },
    ],
  });
  assert.equal(res.ok, true);
  if (res.ok) {
    assert.equal(res.value.total, 750000 + 1500000);
    assert.deepEqual(res.value.items, [
      { name: 'Brand Starter', price: 750000 },
      { name: 'Social Boost', price: 1500000 },
    ]);
  }
});

test('validateOrderPayload rejects unknown packages, invalid emails, and invalid payment methods', () => {
  const badPkg = validateOrderPayload({
    name: 'A',
    email: 'a@b.com',
    phone: '0812',
    payment: 'Midtrans (QRIS / VA / E-Wallet)',
    items: [{ name: 'Unknown Package', price: 100 }],
  });
  assert.equal(badPkg.ok, false);

  const badEmail = validateOrderPayload({
    name: 'A',
    email: 'not-an-email',
    phone: '0812',
    payment: 'Midtrans (QRIS / VA / E-Wallet)',
    items: [{ name: 'Brand Starter', price: 750000 }],
  });
  assert.equal(badEmail.ok, false);

  const badPay = validateOrderPayload({
    name: 'A',
    email: 'a@b.com',
    phone: '0812',
    payment: 'Cash',
    items: [{ name: 'Brand Starter', price: 750000 }],
  });
  assert.equal(badPay.ok, false);
});

test('validateConsultationPayload enforces required fields, email, and brief >= 10 chars', () => {
  const shortBrief = validateConsultationPayload({
    name: 'Budi',
    email: 'budi@umkm.id',
    service: 'Branding & Visual Identity',
    budget: 'Rp750.000–Rp1.500.000',
    brief: 'terlalu',
  });
  assert.equal(shortBrief.ok, false);

  const ok = validateConsultationPayload({
    name: 'Budi',
    email: 'budi@umkm.id',
    service: 'Branding & Visual Identity',
    budget: 'Rp750.000–Rp1.500.000',
    brief: 'Saya butuh rebranding kedai kopi untuk 3 cabang.',
  });
  assert.equal(ok.ok, true);
});

test('AppStore manages orders, Midtrans payment updates, consultations, and stats', () => {
  const s = new AppStore(false, false);
  const created = s.createOrder({
    name: 'Nadia',
    email: 'nadia@example.com',
    phone: '081299998888',
    payment: 'Midtrans (QRIS / VA / E-Wallet)',
    items: [{ name: 'Paket Gold Digital Strategy', price: 2500000 }],
  });
  assert.equal(created.ok, true);
  if (!created.ok) return;

  assert.match(created.order.reference, /^SOC-[A-F0-9]{8}$/);
  assert.equal(created.order.payment_status, 'Menunggu Pembayaran');

  s.updateOrderPayment(created.order.reference, {
    payment_status: 'Lunas',
    status: 'Sedang ditinjau',
    midtrans_payment_type: 'qris',
    midtrans_transaction_id: 'tx-999',
  });

  const stats = s.getOrderStats();
  assert.equal(stats.total_orders, 1);
  assert.equal(stats.paid_orders, 1);
  assert.equal(stats.paid_revenue, 2500000);
  assert.equal(stats.pending_orders, 0);

  const consult = s.createConsultation({
    name: 'Andi',
    email: 'andi@kopi.id',
    service: 'Content Creation',
    budget: 'Rp1.500.000–Rp2.500.000',
    brief: 'Butuh desain feed dan video reels bulanan.',
  });
  assert.equal(consult.ok, true);
  if (!consult.ok) return;

  const updC = s.updateConsultationStatus(consult.consultation.id, 'Sedang ditindaklanjuti');
  assert.equal(updC.ok, true);
  assert.equal(s.getOrderStats().pending_consultations, 0);

  const delC = s.deleteConsultation(consult.consultation.id);
  assert.ok(delC);
  assert.equal(s.listConsultations().length, 0);
});

test('AppStore handles first-run admin claim, env override, registration, duplicate email check, and session rotation', () => {
  const s = new AppStore(false, false);
  assert.equal(s.hasConfiguredAdmin({}), false);

  // One-time admin claim succeeds once, then permanently locks
  const badClaim = s.claimInitialAdmin({ username: 'admin', password: '123', password_confirm: '123' }, {});
  assert.equal(badClaim.ok, false);

  const claimed = s.claimInitialAdmin(
    { username: 'admin', password: 'StrongAdminPass99!', password_confirm: 'StrongAdminPass99!' },
    {}
  );
  assert.equal(claimed.ok, true);
  assert.equal(s.hasConfiguredAdmin({}), true);

  const secondClaim = s.claimInitialAdmin(
    { username: 'attacker', password: 'OtherPassword99!', password_confirm: 'OtherPassword99!' },
    {}
  );
  assert.equal(secondClaim.ok, false);

  const admin = s.authenticate('admin', 'StrongAdminPass99!', {});
  assert.ok(admin);
  assert.equal(admin?.is_staff, true);

  // ADMIN_PASSWORD environment secret overrides claimed password
  const envOverride = { ADMIN_USERNAME: 'admin', ADMIN_PASSWORD: 'EnvSecretPassword2026!' };
  assert.equal(s.authenticate('admin', 'StrongAdminPass99!', envOverride), null);
  assert.ok(s.authenticate('admin', 'EnvSecretPassword2026!', envOverride));

  // Session rotation generates new session ID and CSRF token while preserving orderRefs
  const initialSession = s.createSession();
  s.rememberOrderInSession(initialSession, 'SOC-1111AAAA');
  const rotated = s.rotateSession(initialSession.id, admin!.id);
  assert.notEqual(rotated.id, initialSession.id);
  assert.notEqual(rotated.csrfToken, initialSession.csrfToken);
  assert.equal(s.getSession(initialSession.id), null);
  assert.deepEqual(rotated.orderRefs, ['SOC-1111AAAA']);
  assert.equal(verifyTimingSafeToken(rotated.csrfToken, rotated.csrfToken), true);
  assert.equal(verifyTimingSafeToken(rotated.csrfToken, 'wrong-token'), false);

  const reg = s.validateAndRegister({
    username: 'siti_umkm',
    first_name: 'Siti',
    last_name: 'Rahma',
    email: 'siti@umkm.id',
    password1: 'Rahasia123!',
    password2: 'Rahasia123!',
  });
  assert.equal(reg.result.valid, true);
  assert.ok(reg.user);
  assert.equal(reg.user?.is_staff, false);

  const dupEmail = s.validateAndRegister({
    username: 'siti_lain',
    first_name: 'Siti',
    last_name: '',
    email: 'SITI@UMKM.ID',
    password1: 'Rahasia123!',
    password2: 'Rahasia123!',
  });
  assert.equal(dupEmail.result.valid, false);
  assert.deepEqual(dupEmail.result.errors.email, ['Email sudah digunakan.']);

  if (reg.user) {
    const upd = s.validateAndUpdateProfile(reg.user, {
      first_name: 'Siti A.',
      last_name: 'Rahma',
      email: 'siti@umkm.id',
      phone: '081355556666',
    });
    assert.equal(upd.valid, true);
    assert.equal(getFullName(reg.user), 'Siti A. Rahma');
    assert.equal(reg.user.phone, '081355556666');
  }
});

test('formatRupiah and escapeJs format cleanly', () => {
  assert.equal(formatRupiah(750000), 'Rp750.000');
  assert.equal(formatRupiah(0), 'Rp0');
  assert.equal(escapeJs('a"b\'<script>\n'), 'a\\"b\\\'\\u003Cscript\\u003E\\n');
});

test('isSafeHttpUrl allows http/https and rejects javascript/data schemes', () => {
  assert.equal(isSafeHttpUrl('https://drive.google.com/file/d/123'), true);
  assert.equal(isSafeHttpUrl('http://example.com/hasil'), true);
  assert.equal(isSafeHttpUrl(''), true);
  assert.equal(isSafeHttpUrl('javascript:alert(1)'), false);
  assert.equal(isSafeHttpUrl('data:text/html,<script>alert(1)</script>'), false);
});

test('AppStore manages completion metadata, access control, and order chat messages', () => {
  const s = new AppStore(false, false);
  const created = s.createOrder({
    name: 'Dina',
    email: 'dina@brand.id',
    phone: '081233334444',
    payment: 'Midtrans (QRIS / VA / E-Wallet)',
    items: [{ name: 'Paket Starter Branding', price: 700000 }],
  });
  assert.equal(created.ok, true);
  if (!created.ok) return;

  const claimedAdmin = s.claimInitialAdmin(
    { username: 'admin', password: 'AdminSecure99!', password_confirm: 'AdminSecure99!' },
    {}
  );
  assert.equal(claimedAdmin.ok, true);
  const adminUser = claimedAdmin.ok ? claimedAdmin.user : null;

  const regUser = s.validateAndRegister({
    username: 'klien_biasa',
    first_name: 'Klien',
    last_name: 'Satu',
    email: 'klien@brand.id',
    password1: 'KlienPass99!',
    password2: 'KlienPass99!',
  });
  const regularUser = regUser.user ?? null;
  assert.ok(adminUser);
  assert.ok(regularUser);

  // Access checks
  assert.equal(canAccessOrder(created.order, adminUser, [], undefined), true);
  assert.equal(canAccessOrder(created.order, null, [created.order.reference], undefined), true);
  assert.equal(canAccessOrder(created.order, null, [], 'DINA@BRAND.ID'), true);
  assert.equal(canAccessOrder(created.order, regularUser, [], 'wrong@email.com'), false);

  // Reject unsafe deliverable URL
  const badUrl = s.updateOrderStatus(created.order.id, 'Selesai', 'Lunas', {
    completionNote: 'Selesai',
    deliverableUrl: 'javascript:alert(1)',
  });
  assert.equal(badUrl.ok, false);

  // Save valid completion metadata & timestamp
  const done = s.updateOrderStatus(created.order.id, 'Selesai', 'Lunas', {
    completionNote: 'Logo dan brand guide final telah siap diunduh.',
    deliverableUrl: 'https://drive.google.com/drive/folders/socialyze-dina',
  });
  assert.equal(done.ok, true);
  if (done.ok) {
    assert.equal(done.order.status, 'Selesai');
    assert.equal(done.order.completion_note, 'Logo dan brand guide final telah siap diunduh.');
    assert.equal(done.order.deliverable_url, 'https://drive.google.com/drive/folders/socialyze-dina');
    assert.ok(done.order.completed_at instanceof Date);
  }

  // Live chat messages
  const emptyMsg = s.addOrderMessage(created.order.reference, 'client', 'Dina', '   ');
  assert.equal(emptyMsg.ok, false);

  const m1 = s.addOrderMessage(created.order.reference, 'client', 'Dina', 'Halo kak, apakah file logo sudah siap?');
  assert.equal(m1.ok, true);
  const m2 = s.addOrderMessage(created.order.reference, 'admin', 'Tim Socialyze', 'Sudah siap kak, silakan cek tautan hasil di atas!');
  assert.equal(m2.ok, true);

  assert.equal(s.getOrderMessageCount(created.order.reference), 2);
  const history = s.listOrderMessages(created.order.reference);
  assert.equal(history.length, 2);
  assert.equal(history[0].sender_role, 'client');
  assert.equal(history[1].sender_role, 'admin');
});

test('isSafeImageUrl allows /static paths and http(s) URLs, rejects traversal and javascript schemes', () => {
  assert.equal(isSafeImageUrl('/static/website/images/porto-1.jpg'), true);
  assert.equal(isSafeImageUrl('https://cdn.example.com/cover.png'), true);
  assert.equal(isSafeImageUrl(''), true);
  assert.equal(isSafeImageUrl('/static/../etc/passwd'), false);
  assert.equal(isSafeImageUrl('javascript:alert(1)'), false);
  assert.equal(isSafeImageUrl('data:image/svg+xml,<svg/>'), false);
});

test('AppStore manages Services, Packages (with live checkout pricing), and Articles CRUD', () => {
  const s = new AppStore(true, false);

  // Initial seeded catalog
  assert.equal(s.listServices().length, 4);
  assert.equal(s.listPackages().length, 3);
  assert.equal(s.listArticles(true).length, 3);

  // Services CRUD
  const svc = s.createService({
    code: '05 / VIDEO',
    icon: '▶',
    title: 'Produksi Video Reels',
    description: 'Video vertikal kreatif untuk UMKM.',
    theme: 'lime',
  });
  assert.equal(svc.ok, true);
  if (!svc.ok) return;
  assert.equal(s.listServices().length, 5);

  const svcUpd = s.updateService(svc.service.id, {
    title: 'Produksi Video Reels & TikTok',
    description: 'Video pendek berkonversi tinggi.',
    theme: 'default',
  });
  assert.equal(svcUpd.ok, true);
  if (svcUpd.ok) assert.equal(svcUpd.service.title, 'Produksi Video Reels & TikTok');

  assert.ok(s.deleteService(svc.service.id));
  assert.equal(s.listServices().length, 4);

  // Packages CRUD + dynamic checkout price enforcement
  const pkg = s.createPackage({
    code: '04 / VIDEO',
    symbol: '▶',
    name: 'Video Reels Kit',
    description: 'Paket video pendek bulanan.',
    price: 1200000,
    unit: '/ bulan',
    features: '6 video reels\nRiset naskah\n1 kali revisi',
    is_featured: true,
  });
  assert.equal(pkg.ok, true);
  if (!pkg.ok) return;
  assert.equal(pkg.pkg.features.length, 3);

  // Client tries tampering price to 100 — server enforces 1200000 from dynamic package catalog!
  const ord = s.createOrder({
    name: 'Tono',
    email: 'tono@umkm.id',
    phone: '081277776666',
    payment: 'Midtrans (QRIS / VA / E-Wallet)',
    items: [{ name: 'Video Reels Kit', price: 100 }],
  });
  assert.equal(ord.ok, true);
  if (ord.ok) {
    assert.equal(ord.order.total, 1200000);
    assert.equal(ord.order.items[0].price, 1200000);
  }

  const pkgUpd = s.updatePackage(pkg.pkg.id, {
    name: 'Video Reels Kit Pro',
    description: 'Upgrade paket video.',
    price: 1800000,
    unit: '/ bulan',
    features: '10 video reels\nEditing motion',
    is_featured: false,
  });
  assert.equal(pkgUpd.ok, true);
  if (pkgUpd.ok) assert.equal(pkgUpd.pkg.price, 1800000);

  assert.ok(s.deletePackage(pkg.pkg.id));
  assert.equal(s.listPackages().length, 3);

  // Articles CRUD (published vs draft & safe cover image validation)
  const badCover = s.createArticle({
    title: 'Artikel Bahaya',
    category: 'Branding',
    excerpt: 'Ringkasan.',
    content: 'Isi artikel.',
    cover_image: 'javascript:alert(1)',
  });
  assert.equal(badCover.ok, false);

  const art = s.createArticle({
    title: 'Panduan Kemasan UMKM 2026',
    category: 'Branding',
    excerpt: 'Tips memilih warna kemasan agar mudah dikenali.',
    content: 'Paragraf pertama.\n\nParagraf kedua.',
    author: 'Admin Socialyze',
    read_time: '3 menit baca',
    cover_image: '/static/website/images/porto-2.jpg',
    is_published: false,
  });
  assert.equal(art.ok, true);
  if (!art.ok) return;
  assert.equal(s.listArticles(false).length, 4);
  assert.equal(s.listArticles(true).length, 3);

  const artUpd = s.updateArticle(art.article.id, {
    title: 'Panduan Kemasan UMKM 2026 (Edisi Lengkap)',
    category: 'Branding',
    excerpt: 'Tips warna kemasan.',
    content: 'Paragraf 1.\n\nParagraf 2.\n\nParagraf 3.',
    is_published: true,
  });
  assert.equal(artUpd.ok, true);
  assert.equal(s.listArticles(true).length, 4);

  assert.ok(s.deleteArticle(art.article.id));
  assert.equal(s.listArticles(false).length, 3);
});

test('AppStore manages FAQ CRUD, activation toggle, and display ordering', () => {
  const s = new AppStore(false, false);
  const initialCount = s.listFaqs(false).length;
  assert.ok(initialCount >= 4);

  const created = s.createFaq({
    question: 'Apakah file desain bisa langsung diunduh di dashboard?',
    answer: 'Ya, seluruh file hasil project tersedia pada menu Hasil Project Saya.',
    is_active: true,
  });
  assert.equal(created.ok, true);
  if (!created.ok) return;
  assert.equal(s.listFaqs(false).length, initialCount + 1);

  const lastIdx = s.listFaqs(false).findIndex((f) => f.id === created.faq.id);
  assert.equal(lastIdx, initialCount);

  // Move newly created FAQ up one position
  assert.equal(s.moveFaq(created.faq.id, 'up'), true);
  const movedIdx = s.listFaqs(false).findIndex((f) => f.id === created.faq.id);
  assert.equal(movedIdx, initialCount - 1);

  // Deactivate FAQ -> hidden from public listFaqs(true), still visible in admin listFaqs(false)
  const toggled = s.toggleFaqActive(created.faq.id);
  assert.ok(toggled);
  assert.equal(toggled?.is_active, false);
  assert.equal(s.listFaqs(true).some((f) => f.id === created.faq.id), false);
  assert.equal(s.listFaqs(false).some((f) => f.id === created.faq.id), true);

  // Update FAQ
  const upd = s.updateFaq(created.faq.id, {
    question: 'Bagaimana cara mengunduh hasil project?',
    answer: 'Buka Dashboard Pengguna lalu pilih Hasil Project Saya.',
    is_active: true,
  });
  assert.equal(upd.ok, true);
  assert.equal(s.listFaqs(true).some((f) => f.id === created.faq.id), true);

  // Delete FAQ
  assert.ok(s.deleteFaq(created.faq.id));
  assert.equal(s.listFaqs(false).length, initialCount);
});

test('AppStore manages Portfolio CRUD and About Us content updates', () => {
  const s = new AppStore(false, false);
  const initialPortfolio = s.listPortfolio(false).length;

  const badImg = s.createPortfolioItem({
    title: 'Bad Portfolio',
    description: 'Deskripsi portofolio.',
    category: 'branding',
    image_url: 'javascript:alert(1)',
  });
  assert.equal(badImg.ok, false);

  const created = s.createPortfolioItem({
    title: 'Rebranding Kopi Nusantara',
    description: 'Identitas visual dan kemasan baru untuk 3 cabang.',
    category: 'branding',
    year: '2026',
    image_url: '/static/website/images/porto-1.jpg',
    is_active: true,
  });
  assert.equal(created.ok, true);
  if (!created.ok) return;
  assert.equal(s.listPortfolio(true).length, initialPortfolio + 1);

  const updated = s.updatePortfolioItem(created.item.id, {
    title: 'Rebranding Kopi Nusantara 2026',
    description: 'Identitas visual dan kemasan edisi terbaru.',
    category: 'branding',
    year: '2026',
    image_url: '/static/website/images/porto-2.jpg',
    is_active: false,
  });
  assert.equal(updated.ok, true);
  assert.equal(s.listPortfolio(true).length, initialPortfolio);

  assert.ok(s.deletePortfolioItem(created.item.id));
  assert.equal(s.listPortfolio(false).length, initialPortfolio);

  const aboutUpd = s.updateAboutContent({
    eyebrow: 'TENTANG SOCIALYZE',
    heading_line1: 'Partner Kreatif',
    heading_emphasis: 'UMKM Indonesia',
    description: 'Kami membantu brand bertumbuh secara konsisten lewat strategi konten dan identitas visual.',
    cta_label: 'Mulai Konsultasi',
    footer_tagline: 'Creative agency untuk UMKM bertumbuh.',
  });
  assert.equal(aboutUpd.ok, true);
  assert.equal(s.getAboutContent().heading_line1, 'Partner Kreatif');
  assert.equal(s.getAboutContent().heading_emphasis, 'UMKM Indonesia');
});

test('AppStore enforces strict per-user isolation on orders, deliverables, and file downloads', () => {
  const s = new AppStore(false, false);
  const adminClaim = s.claimInitialAdmin(
    { username: 'admin', password: 'AdminPassword99!', password_confirm: 'AdminPassword99!' },
    {}
  );
  assert.equal(adminClaim.ok, true);
  const admin = adminClaim.ok ? adminClaim.user : null;

  const regA = s.validateAndRegister({
    username: 'client_a',
    first_name: 'Ayu',
    last_name: 'Pertama',
    email: 'ayu@brand-a.id',
    password1: 'PasswordA99!',
    password2: 'PasswordA99!',
  });
  const regB = s.validateAndRegister({
    username: 'client_b',
    first_name: 'Bima',
    last_name: 'Kedua',
    email: 'bima@brand-b.id',
    password1: 'PasswordB99!',
    password2: 'PasswordB99!',
  });
  assert.ok(admin && regA.user && regB.user);
  const userA = regA.user!;
  const userB = regB.user!;

  // Create order for User A
  const orderRes = s.createOrder(
    {
      name: 'Ayu Pertama',
      email: 'ayu@brand-a.id',
      phone: '081211112222',
      payment: 'Midtrans (QRIS / VA / E-Wallet)',
      items: [{ name: 'Paket Starter Branding', price: 700000 }],
    },
    userA.id
  );
  assert.equal(orderRes.ok, true);
  if (!orderRes.ok) return;

  // Verify history recorded on creation & status change
  assert.ok((orderRes.order.history?.length ?? 0) >= 1);
  const statusRes = s.updateOrderStatus(orderRes.order.id, 'Sedang dikerjakan', 'Lunas', {
    actor: 'Admin',
  });
  assert.equal(statusRes.ok, true);
  assert.ok((orderRes.order.history?.length ?? 0) >= 2);

  // User A sees 1 active project; User B sees 0
  assert.equal(s.listOrdersForUser(userA).length, 1);
  assert.equal(s.listOrdersForUser(userB).length, 0);
  assert.equal(s.getUserProjectSummary(userA).inProgressProjects, 1);
  assert.equal(s.getUserProjectSummary(userB).totalOrders, 0);

  // Admin uploads multi-file deliverable for User A's order
  const delivRes = s.createDeliverable({
    orderReference: orderRes.order.reference,
    title: 'Final Brand Identity Pack',
    notes: 'Berisi panduan brand PDF dan logo utama resolusi tinggi.',
    uploadedBy: 'Admin Socialyze',
    files: [
      {
        original_name: 'brand-guide.pdf',
        stored_name: '11111111-1111-1111-1111-111111111111.pdf',
        mime_type: 'application/pdf',
        size_bytes: 204800,
      },
      {
        original_name: 'logo-final.png',
        stored_name: '22222222-2222-2222-2222-222222222222.png',
        mime_type: 'image/png',
        size_bytes: 51200,
      },
    ],
  });
  assert.equal(delivRes.ok, true);
  if (!delivRes.ok) return;

  const firstFileId = delivRes.deliverable.files[0].id;
  const secondFileId = delivRes.deliverable.files[1].id;

  // Strict per-user visibility & download authorization
  assert.equal(s.listDeliverablesForUser(userA).length, 1);
  assert.equal(s.listDeliverablesForUser(userB).length, 0);

  assert.deepEqual(s.canUserDownloadDeliverableFile(firstFileId, null), {
    allowed: false,
    reason: 'unauthenticated',
  });
  assert.deepEqual(s.canUserDownloadDeliverableFile(firstFileId, userB), {
    allowed: false,
    reason: 'forbidden',
  });
  assert.equal(s.canUserDownloadDeliverableFile(firstFileId, userA).allowed, true);
  assert.equal(s.canUserDownloadDeliverableFile(firstFileId, admin).allowed, true);

  // Replace file and delete file operations
  const replaced = s.replaceDeliverableFile(delivRes.deliverable.id, firstFileId, {
    original_name: 'brand-guide-v2.pdf',
    stored_name: '33333333-3333-3333-3333-333333333333.pdf',
    mime_type: 'application/pdf',
    size_bytes: 300000,
  });
  assert.equal(replaced.ok, true);
  if (replaced.ok) {
    assert.equal(replaced.oldStoredName, '11111111-1111-1111-1111-111111111111.pdf');
    assert.equal(replaced.file.original_name, 'brand-guide-v2.pdf');
  }

  const deletedFile = s.deleteDeliverableFile(delivRes.deliverable.id, secondFileId);
  assert.equal(deletedFile.ok, true);
  assert.equal(s.getDeliverableById(delivRes.deliverable.id)?.files.length, 1);

  // Re-link order to User B -> ownership transfers cleanly
  const relink = s.linkOrderToCustomer(orderRes.order.id, userB.id, 'Admin');
  assert.equal(relink.ok, true);
  assert.equal(s.canUserDownloadDeliverableFile(firstFileId, userB).allowed, true);
  assert.deepEqual(s.canUserDownloadDeliverableFile(firstFileId, userA), {
    allowed: false,
    reason: 'forbidden',
  });
});



