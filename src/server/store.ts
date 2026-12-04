import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import type { PaymentStatus } from './midtrans.js';
import { mysqlSync } from './mysql-sync.js';

export const ALLOWED_PACKAGES: Record<string, number> = {
  'Paket Starter Branding': 700000,
  'Paket Silver Sosial Media': 1600000,
  'Paket Gold Digital Strategy': 2500000,
  'Brand Starter': 750000,
  'Social Boost': 1500000,
  'Campaign Kit': 2500000,
};

export const ALLOWED_PAYMENT_METHODS = [
  'Midtrans (QRIS / VA / E-Wallet)',
  'Transfer bank manual',
  'QRIS (demo)',
  'Virtual Account (demo)',
  'Transfer bank manual (demo)',
] as const;

export const ORDER_STATUS_CHOICES = [
  'Menunggu konfirmasi',
  'Sedang ditinjau',
  'Sedang dikerjakan',
  'Selesai',
  'Dibatalkan',
] as const;

export const PAYMENT_STATUS_CHOICES = [
  'Menunggu Pembayaran',
  'Pending',
  'Lunas',
  'Gagal',
  'Kadaluarsa',
  'Dibatalkan',
] as const;

export const PORTFOLIO_CATEGORY_CHOICES = ['branding', 'social', 'content'] as const;
export type PortfolioCategory = (typeof PORTFOLIO_CATEGORY_CHOICES)[number];

export const CONSULTATION_STATUS_CHOICES = [
  'Menunggu ditinjau',
  'Sedang ditindaklanjuti',
  'Selesai',
] as const;

export type OrderStatus = (typeof ORDER_STATUS_CHOICES)[number];
export type ConsultationStatus = (typeof CONSULTATION_STATUS_CHOICES)[number];

export interface OrderItem {
  name: string;
  price: number;
}

export interface OrderHistoryEntry {
  action: string;
  detail: string;
  actor: string;
  created_at: Date;
}

export interface OrderRecord {
  id: number;
  reference: string;
  user_id?: number | null;
  name: string;
  email: string;
  phone: string;
  notes: string;
  payment_method: string;
  payment_status: PaymentStatus;
  midtrans_token?: string;
  midtrans_redirect_url?: string;
  midtrans_transaction_id?: string;
  midtrans_payment_type?: string;
  completion_note?: string;
  deliverable_url?: string;
  completed_at?: Date | null;
  history?: OrderHistoryEntry[];
  items: OrderItem[];
  total: number;
  status: OrderStatus;
  created_at: Date;
}

export interface OrderMessageRecord {
  id: number;
  order_reference: string;
  sender_role: 'client' | 'admin';
  sender_name: string;
  message: string;
  created_at: Date;
}

export interface ConsultationRecord {
  id: number;
  reference: string;
  name: string;
  email: string;
  service: string;
  budget: string;
  brief: string;
  status: ConsultationStatus;
  created_at: Date;
}

export interface UserRecord {
  id: number;
  username: string;
  first_name: string;
  last_name: string;
  email: string;
  passwordHash: string;
  is_staff: boolean;
  phone: string;
  created_at: Date;
  updated_at: Date;
}

export interface ServiceRecord {
  id: number;
  code: string;
  icon: string;
  title: string;
  description: string;
  theme: 'default' | 'lime';
  created_at: Date;
}

export interface PackageRecord {
  id: number;
  code: string;
  symbol: string;
  name: string;
  description: string;
  price: number;
  unit: string;
  features: string[];
  detail_title?: string;
  detail_features?: string[];
  detail_note?: string;
  is_featured: boolean;
  created_at: Date;
}

export interface ArticleRecord {
  id: number;
  slug: string;
  title: string;
  category: string;
  excerpt: string;
  content: string;
  author: string;
  read_time: string;
  cover_image: string;
  is_published: boolean;
  created_at: Date;
}

export interface FaqRecord {
  id: number;
  question: string;
  answer: string;
  sort_order: number;
  is_active: boolean;
  created_at: Date;
  updated_at: Date;
}

export interface PortfolioRecord {
  id: number;
  title: string;
  category: PortfolioCategory;
  year: string;
  placeholder_label: string;
  image_url: string;
  description: string;
  sort_order: number;
  is_active: boolean;
  created_at: Date;
}

export interface AboutContentRecord {
  eyebrow: string;
  heading_line1: string;
  heading_emphasis: string;
  description: string;
  mark_left: string;
  mark_right: string;
  cta_label: string;
  footer_tagline: string;
  updated_at: Date;
}

export interface DeliverableFileRecord {
  id: string;
  original_name: string;
  stored_name: string;
  mime_type: string;
  size_bytes: number;
  uploaded_at: Date;
}

export interface DeliverableRecord {
  id: number;
  order_reference: string;
  user_id: number | null;
  customer_email: string;
  title: string;
  notes: string;
  uploaded_by: string;
  files: DeliverableFileRecord[];
  created_at: Date;
  updated_at: Date;
}

export interface SessionRecord {
  id: string;
  userId: number | null;
  messages: string[];
  csrfToken: string;
  orderRefs: string[];
}

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function isValidEmail(value: string): boolean {
  return EMAIL_REGEX.test(value.trim());
}

export function isSafeHttpUrl(value: string): boolean {
  const clean = value.trim();
  if (!clean) return true;
  try {
    const parsed = new URL(clean);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

export function isSafeImageUrl(value: string): boolean {
  const clean = value.trim();
  if (!clean) return true;
  if (clean.startsWith('/static/') && !clean.includes('..')) {
    return true;
  }
  return isSafeHttpUrl(clean);
}

export function slugifyTitle(title: string): string {
  const base = title
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9\s-]/g, '')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .slice(0, 120);
  return base || `artikel-${Date.now()}`;
}

export function canAccessOrder(
  order: Pick<OrderRecord, 'reference' | 'email' | 'user_id'>,
  user: Pick<UserRecord, 'is_staff' | 'email'> & { id?: number } | null,
  sessionOrderRefs: string[] = [],
  providedEmail?: string
): boolean {
  if (user?.is_staff) return true;
  if (typeof order.user_id === 'number' && order.user_id > 0) {
    if (user?.id && order.user_id === user.id) return true;
    if (sessionOrderRefs.some((ref) => ref.toUpperCase() === order.reference.toUpperCase())) {
      return true;
    }
    return false;
  }
  const orderEmail = order.email.trim().toLowerCase();
  if (user?.email && user.email.trim().toLowerCase() === orderEmail) return true;
  if (sessionOrderRefs.some((ref) => ref.toUpperCase() === order.reference.toUpperCase())) {
    return true;
  }
  if (providedEmail && providedEmail.trim().toLowerCase() === orderEmail) {
    return true;
  }
  return false;
}

export function isOrderOwnedByUser(
  order: Pick<OrderRecord, 'email' | 'user_id'>,
  user: Pick<UserRecord, 'id' | 'email'>
): boolean {
  if (typeof order.user_id === 'number' && order.user_id > 0) {
    return order.user_id === user.id;
  }
  const userEmail = user.email.trim().toLowerCase();
  const orderEmail = order.email.trim().toLowerCase();
  return Boolean(userEmail && orderEmail && userEmail === orderEmail);
}

export function generateReference(prefix: 'SOC' | 'CON'): string {
  return `${prefix}-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
}

export function verifyTimingSafeToken(expected: string, candidate: string): boolean {
  if (!expected || !candidate) return false;
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(candidate, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export function formatRupiah(amount: number): string {
  const clean = Number.isFinite(amount) ? Math.round(amount) : 0;
  return `Rp${clean.toLocaleString('id-ID')}`;
}

export function formatDateTimeDMY(date: Date): string {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Makassar',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(date);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
  return `${get('day')}/${get('month')}/${get('year')} ${get('hour')}:${get('minute')}`;
}

const SHORT_MONTHS = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'Mei',
  'Jun',
  'Jul',
  'Agu',
  'Sep',
  'Okt',
  'Nov',
  'Des',
];

export function formatDateShort(date: Date): string {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Makassar',
    day: '2-digit',
    month: 'numeric',
    year: 'numeric',
  }).formatToParts(date);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
  const monthIdx = Math.max(0, Math.min(11, Number(get('month')) - 1));
  return `${get('day')} ${SHORT_MONTHS[monthIdx]} ${get('year')}`;
}

export function escapeJs(value: unknown): string {
  return String(value ?? '')
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/'/g, "\\'")
    .replace(/</g, '\\u003C')
    .replace(/>/g, '\\u003E')
    .replace(/\r/g, '\\r')
    .replace(/\n/g, '\\n');
}

export function getFullName(
  user: Pick<UserRecord, 'first_name' | 'last_name' | 'username'>
): string {
  const full = `${user.first_name} ${user.last_name}`.trim();
  return full || user.username;
}

export function validateOrderPayload(
  data: Record<string, unknown>,
  packageCatalog: Record<string, number> = ALLOWED_PACKAGES
):
  | {
      ok: true;
      value: {
        name: string;
        email: string;
        phone: string;
        notes: string;
        payment_method: string;
        items: OrderItem[];
        total: number;
      };
    }
  | { ok: false; error: string } {
  const required = ['name', 'email', 'phone', 'payment', 'items'] as const;
  for (const key of required) {
    const val = data[key];
    if (!val || (typeof val === 'string' && !val.trim())) {
      return {
        ok: false,
        error: 'Lengkapi nama, email, nomor WhatsApp, metode pembayaran, dan paket.',
      };
    }
  }

  const email = String(data.email).trim();
  if (!isValidEmail(email)) {
    return { ok: false, error: 'Format email tidak valid.' };
  }

  const payment = String(data.payment).trim();
  if (!(ALLOWED_PAYMENT_METHODS as readonly string[]).includes(payment)) {
    return { ok: false, error: 'Metode pembayaran tidak valid.' };
  }

  if (!Array.isArray(data.items) || data.items.length === 0) {
    return { ok: false, error: 'Keranjang pesanan kosong atau tidak valid.' };
  }

  const cleanedItems: OrderItem[] = [];
  for (const raw of data.items) {
    if (!raw || typeof raw !== 'object') {
      return {
        ok: false,
        error: 'Ada paket yang tidak dikenal. Muat ulang halaman dan coba lagi.',
      };
    }
    const name = String((raw as { name?: unknown }).name ?? '');
    if (!Object.prototype.hasOwnProperty.call(packageCatalog, name)) {
      return {
        ok: false,
        error: 'Ada paket yang tidak dikenal. Muat ulang halaman dan coba lagi.',
      };
    }
    cleanedItems.push({ name, price: packageCatalog[name] });
  }

  const total = cleanedItems.reduce((sum, item) => sum + item.price, 0);

  return {
    ok: true,
    value: {
      name: String(data.name).trim().slice(0, 120),
      email,
      phone: String(data.phone).trim().slice(0, 40),
      notes: String(data.notes ?? '').trim(),
      payment_method: payment.slice(0, 80),
      items: cleanedItems,
      total,
    },
  };
}

export function validateConsultationPayload(data: Record<string, unknown>):
  | {
      ok: true;
      value: {
        name: string;
        email: string;
        service: string;
        budget: string;
        brief: string;
      };
    }
  | { ok: false; error: string } {
  const required = ['name', 'email', 'service', 'budget', 'brief'] as const;
  for (const key of required) {
    if (!String(data[key] ?? '').trim()) {
      return { ok: false, error: 'Semua data konsultasi wajib diisi.' };
    }
  }

  const email = String(data.email).trim();
  if (!isValidEmail(email)) {
    return { ok: false, error: 'Format email tidak valid.' };
  }

  const brief = String(data.brief).trim();
  if (brief.length < 10) {
    return { ok: false, error: 'Brief minimal 10 karakter.' };
  }

  return {
    ok: true,
    value: {
      name: String(data.name).trim().slice(0, 120),
      email,
      service: String(data.service).trim().slice(0, 120),
      budget: String(data.budget).trim().slice(0, 100),
      brief,
    },
  };
}

export interface RegisterValidationResult {
  valid: boolean;
  values: {
    username: string;
    first_name: string;
    last_name: string;
    email: string;
  };
  errors: Record<string, string[]>;
  nonFieldErrors: string[];
}

export interface ProfileValidationResult {
  valid: boolean;
  values: {
    first_name: string;
    last_name: string;
    email: string;
    phone: string;
  };
  errors: Record<string, string[]>;
}

export class AppStore {
  private orders: OrderRecord[] = [];
  private orderMessages: OrderMessageRecord[] = [];
  private consultations: ConsultationRecord[] = [];
  private users: UserRecord[] = [];
  private services: ServiceRecord[] = [];
  private packages: PackageRecord[] = [];
  private articles: ArticleRecord[] = [];
  private faqs: FaqRecord[] = [];
  private portfolio: PortfolioRecord[] = [];
  private about!: AboutContentRecord;
  private deliverables: DeliverableRecord[] = [];
  private sessions: Map<string, SessionRecord> = new Map();
  private nextOrderId = 1;
  private nextMessageId = 1;
  private nextConsultationId = 1;
  private nextUserId = 1;
  private nextServiceId = 1;
  private nextPackageId = 1;
  private nextArticleId = 1;
  private nextFaqId = 1;
  private nextPortfolioId = 1;
  private nextDeliverableId = 1;
  private persistenceEnabled: boolean;

  constructor(seedDefaults = true, persistenceEnabled = false) {
    this.persistenceEnabled = persistenceEnabled;
    if (seedDefaults) {
      this.seedInitialUsers();
    }
    this.seedInitialCatalog();
  }

  async initialize(): Promise<void> {
    if (!this.persistenceEnabled) return;

    const mysqlConnected = await mysqlSync.initMysqlIfConfigured();
    if (mysqlConnected) {
      const loaded = await mysqlSync.loadFromMysql();
      if (loaded) {
        if (loaded.orders?.length) {
          this.orders = loaded.orders;
          this.nextOrderId = Math.max(...this.orders.map((o) => o.id)) + 1;
        }
        if (loaded.messages?.length) {
          this.orderMessages = loaded.messages;
          this.nextMessageId = Math.max(...this.orderMessages.map((m) => m.id)) + 1;
        }
        if (loaded.consultations?.length) {
          this.consultations = loaded.consultations;
          this.nextConsultationId = Math.max(...this.consultations.map((c) => c.id)) + 1;
        }
        if (loaded.users?.length) {
          this.users = loaded.users;
          this.nextUserId = Math.max(...this.users.map((u) => u.id)) + 1;
        } else {
          for (const u of this.users) {
            await mysqlSync.syncUserUpsert(u);
          }
        }
        if (loaded.services?.length) {
          this.services = loaded.services;
          this.nextServiceId = Math.max(...this.services.map((s) => s.id)) + 1;
        } else {
          for (const s of this.services) {
            await mysqlSync.syncServiceUpsert(s);
          }
        }
        if (loaded.packages?.length) {
          this.packages = loaded.packages;
          this.nextPackageId = Math.max(...this.packages.map((p) => p.id)) + 1;
        } else {
          for (const p of this.packages) {
            await mysqlSync.syncPackageUpsert(p);
          }
        }
        if (loaded.articles?.length) {
          this.articles = loaded.articles;
          this.nextArticleId = Math.max(...this.articles.map((a) => a.id)) + 1;
        } else {
          for (const a of this.articles) {
            await mysqlSync.syncArticleUpsert(a);
          }
        }
        return;
      }
    }

    const local = mysqlSync.loadLocalSnapshot();
    if (local) {
      this.orders = local.orders;
      this.orderMessages = local.messages ?? [];
      this.consultations = local.consultations;
      if (local.users.length) {
        this.users = local.users;
      }
      if (local.services) {
        this.services = local.services;
      }
      if (local.packages) {
        this.packages = local.packages;
      }
      if (local.articles) {
        this.articles = local.articles;
      }
      if (local.faqs) {
        this.faqs = local.faqs;
      }
      if (local.portfolio) {
        this.portfolio = local.portfolio;
      }
      if (local.about) {
        this.about = local.about;
      }
      if (local.deliverables) {
        this.deliverables = local.deliverables;
      }
      this.nextOrderId = Math.max(local.nextOrderId || 1, ...this.orders.map((o) => o.id + 1), 1);
      this.nextMessageId = Math.max(
        local.nextMessageId || 1,
        ...this.orderMessages.map((m) => m.id + 1),
        1
      );
      this.nextConsultationId = Math.max(
        local.nextConsultationId || 1,
        ...this.consultations.map((c) => c.id + 1),
        1
      );
      this.nextUserId = Math.max(local.nextUserId || 1, ...this.users.map((u) => u.id + 1), 1);
      this.nextServiceId = Math.max(
        local.nextServiceId || 1,
        ...this.services.map((s) => s.id + 1),
        1
      );
      this.nextPackageId = Math.max(
        local.nextPackageId || 1,
        ...this.packages.map((p) => p.id + 1),
        1
      );
      this.nextArticleId = Math.max(
        local.nextArticleId || 1,
        ...this.articles.map((a) => a.id + 1),
        1
      );
      this.nextFaqId = Math.max(local.nextFaqId || 1, ...this.faqs.map((f) => f.id + 1), 1);
      this.nextPortfolioId = Math.max(
        local.nextPortfolioId || 1,
        ...this.portfolio.map((p) => p.id + 1),
        1
      );
      this.nextDeliverableId = Math.max(
        local.nextDeliverableId || 1,
        ...this.deliverables.map((d) => d.id + 1),
        1
      );
    }
  }

  private persistLocal(): void {
    if (!this.persistenceEnabled) return;
    mysqlSync.saveLocalSnapshot({
      orders: this.orders,
      messages: this.orderMessages,
      consultations: this.consultations,
      users: this.users,
      services: this.services,
      packages: this.packages,
      articles: this.articles,
      faqs: this.faqs,
      portfolio: this.portfolio,
      about: this.about,
      deliverables: this.deliverables,
      nextOrderId: this.nextOrderId,
      nextMessageId: this.nextMessageId,
      nextConsultationId: this.nextConsultationId,
      nextUserId: this.nextUserId,
      nextServiceId: this.nextServiceId,
      nextPackageId: this.nextPackageId,
      nextArticleId: this.nextArticleId,
      nextFaqId: this.nextFaqId,
      nextPortfolioId: this.nextPortfolioId,
      nextDeliverableId: this.nextDeliverableId,
    });
  }

  private seedInitialUsers(): void {
    // Only seed an admin account automatically when ADMIN_PASSWORD is provided via environment secrets.
    // Otherwise, the first visitor to /staff-login/ sets up their own admin password via a one-time claim flow.
    const envPass = (process.env.ADMIN_PASSWORD ?? '').trim();
    const envUser = (process.env.ADMIN_USERNAME ?? 'admin').trim() || 'admin';
    if (envPass && envPass.length >= 8) {
      const now = new Date();
      this.users.push({
        id: this.nextUserId++,
        username: envUser,
        first_name: 'Admin',
        last_name: 'Socialyze',
        email: 'admin@socialyze.id',
        passwordHash: bcrypt.hashSync(envPass, 10),
        is_staff: true,
        phone: '081234567890',
        created_at: now,
        updated_at: now,
      });
    }
  }

  private seedInitialCatalog(): void {
    const now = new Date();
    this.services = [
      {
        id: this.nextServiceId++,
        code: '01 / BRAND',
        icon: '✳',
        title: 'Branding & Visual Identity',
        description: 'Identitas visual, logo, dan sistem brand yang punya karakter kuat.',
        theme: 'default',
        created_at: now,
      },
      {
        id: this.nextServiceId++,
        code: '02 / SOCIAL',
        icon: '◎',
        title: 'Social Media Management',
        description: 'Konten yang terarah untuk membangun interaksi dan kepercayaan audiens.',
        theme: 'lime',
        created_at: now,
      },
      {
        id: this.nextServiceId++,
        code: '03 / CONTENT',
        icon: '▧',
        title: 'Content Creation',
        description: 'Visual campaign, desain feed, dan materi promosi yang konsisten.',
        theme: 'default',
        created_at: now,
      },
      {
        id: this.nextServiceId++,
        code: '04 / DESIGN',
        icon: '✎',
        title: 'Desain Grafis',
        description: 'Materi visual promosi yang menarik, konsisten, dan sesuai karakter brand.',
        theme: 'lime',
        created_at: now,
      },
    ];

    this.packages = [
      {
        id: this.nextPackageId++,
        code: 'STARTER BRANDING',
        symbol: '✳',
        name: 'Paket Starter Branding',
        description: 'Bangun identitas visual bisnis yang profesional, konsisten, dan mudah dikenali.',
        price: 700000,
        unit: '/ project',
        features: [
          '1 desain logo utama',
          '2 alternatif konsep logo',
          'Palet warna dan rekomendasi tipografi',
          'Mini brand guide',
        ],
        detail_title: 'DETAIL PAKET & REVISI',
        detail_features: [
          'Desain kartu nama atau business card',
          'Panduan penggunaan logo sederhana',
          'File final format PNG, JPG, dan PDF',
          '3 kali revisi desain',
          'Konsultasi konsep branding',
          'Estimasi pengerjaan 5–7 hari kerja',
        ],
        is_featured: false,
        created_at: now,
      },
      {
        id: this.nextPackageId++,
        code: 'SILVER SOCIAL MEDIA',
        symbol: '◎',
        name: 'Paket Silver Sosial Media',
        description: 'Kelola media sosial dengan konten kreatif dan perencanaan yang konsisten.',
        price: 1600000,
        unit: '/ bulan',
        features: [
          '12 desain konten feed Instagram',
          '4 video pendek Reels atau TikTok',
          'Caption dan copywriting konten',
          'Kalender konten bulanan',
        ],
        detail_title: 'DETAIL PAKET & REVISI',
        detail_features: [
          'Riset ide dan tema konten',
          'Rekomendasi hashtag yang relevan',
          'Desain mengikuti identitas visual brand',
          '3 kali revisi desain/konten',
          'Rekomendasi waktu publikasi',
          'Laporan performa konten sederhana setiap bulan',
        ],
        is_featured: true,
        created_at: now,
      },
      {
        id: this.nextPackageId++,
        code: 'GOLD DIGITAL STRATEGY',
        symbol: '✺',
        name: 'Paket Gold Digital Strategy',
        description: 'Strategi pemasaran digital terpadu untuk memperkuat brand dan menjangkau audiens.',
        price: 2500000,
        unit: '/ bulan',
        features: [
          '20 desain konten media sosial',
          '8 video pendek Reels atau TikTok',
          'Strategi dan kalender konten bulanan',
          'Perencanaan kampanye digital dan Ads',
        ],
        detail_title: 'DETAIL PAKET & PENGELOLAAN',
        detail_features: [
          'Analisis target audiens dan karakter brand',
          'Copywriting dan caption konten',
          'Pengaturan dan monitoring kampanye iklan',
          '3 kali revisi desain/konten',
          'Evaluasi performa konten dan kampanye',
          'Laporan pemasaran bulanan dan rekomendasi optimasi',
        ],
        detail_note: 'Biaya anggaran iklan (ad spend) tidak termasuk harga paket.',
        is_featured: false,
        created_at: now,
      },
    ];

    this.articles = [
      {
        id: this.nextArticleId++,
        slug: 'cara-membangun-visual-brand-umkm-mudah-diingat',
        title: 'Cara Membangun Identitas Visual UMKM agar Mudah Diingat',
        category: 'Branding',
        excerpt:
          'Identitas visual yang konsisten membuat usaha kecil tampil setara dengan brand besar tanpa harus keluar biaya selangit.',
        content:
          'Banyak pelaku UMKM mengira branding hanyalah soal membuat logo yang bagus. Padahal, identitas visual adalah sistem lengkap yang mencakup pilihan warna utama, jenis huruf, gaya foto produk, hingga cara brand menyapa audiens.\n\nMulailah dari 2 sampai 3 warna utama yang mencerminkan karakter produkmu, lalu gunakan warna tersebut secara konsisten di kemasan, profil Instagram, dan katalog WhatsApp. Konsistensi sederhana inilah yang membuat calon pembeli langsung mengenali brand kamu dalam hitungan detik.\n\nJika sudah punya fondasi visual yang jelas, setiap konten promosi yang kamu unggah akan terasa jauh lebih rapi, profesional, dan menumbuhkan kepercayaan pelanggan baru.',
        author: 'Tim Socialyze',
        read_time: '4 menit baca',
        cover_image: '/static/website/images/porto-1.jpg',
        is_published: true,
        created_at: now,
      },
      {
        id: this.nextArticleId++,
        slug: 'formula-content-calendar-instagram-konsisten',
        title: 'Formula Content Calendar agar Feed Instagram Tetap Konsisten',
        category: 'Social Media',
        excerpt:
          'Bingung mau posting apa setiap minggu? Bagi kontenmu menjadi empat pilar utama supaya audiens betah mengikuti.',
        content:
          'Salah satu tantangan terbesar mengelola media sosial bisnis adalah kehabisan ide di tengah bulan. Solusinya bukan memaksakan posting setiap hari tanpa arah, melainkan menyusun content calendar berbasis pilar konten.\n\nGunakan komposisi 40% konten edukasi atau cerita di balik produk, 30% konten interaksi ringan, 20% testimoni atau bukti sosial, dan 10% penawaran langsung. Dengan porsi seimbang ini, audiens tidak merasa terus-menerus dijualin.\n\nSiapkan bank ide dan desain sekaligus di awal bulan agar eksekusi harian tinggal menjadwalkan dan membalas komentar audiens dengan hangat.',
        author: 'Tim Socialyze',
        read_time: '5 menit baca',
        cover_image: '/static/website/images/porto-2.jpg',
        is_published: true,
        created_at: now,
      },
      {
        id: this.nextArticleId++,
        slug: 'tips-campaign-visual-peluncuran-produk-baru',
        title: '5 Langkah Menyiapkan Campaign Visual Saat Launching Produk Baru',
        category: 'Content Strategy',
        excerpt:
          'Peluncuran produk butuh key visual yang kuat supaya pesan promosi langsung menempel di benak audiens.',
        content:
          'Saat meluncurkan menu baru, koleksi musiman, atau promo spesial, tampilan visual campaign menjadi penentu pertama apakah audiens akan berhenti scrolling atau melewatinya.\n\nTentukan satu pesan utama (big idea) yang paling relevan bagi target pasarmu, lalu tuangkan ke dalam satu key visual yang kuat. Dari key visual tersebut, turunkan menjadi format Instagram Feed, Story, banner WhatsApp, hingga poster cetak di toko.\n\nBerikan fase teaser 5–7 hari sebelum peluncuran agar audiens penasaran, lalu tutup dengan ajakan bertindak (call-to-action) yang jelas dan mudah diikuti.',
        author: 'Tim Socialyze',
        read_time: '4 menit baca',
        cover_image: '/static/website/images/porto-3.jpg',
        is_published: true,
        created_at: now,
      },
    ];

    this.faqs = [
      {
        id: this.nextFaqId++,
        question: 'Apa itu branding?',
        answer:
          'Branding adalah cara membuat usaha kamu punya identitas yang jelas, biar orang mudah ingat dan percaya.',
        sort_order: 1,
        is_active: true,
        created_at: now,
        updated_at: now,
      },
      {
        id: this.nextFaqId++,
        question: 'Kenapa branding penting untuk UMKM?',
        answer:
          'Supaya usaha kamu terlihat lebih profesional, beda dari pesaing, dan lebih gampang menarik pelanggan.',
        sort_order: 2,
        is_active: true,
        created_at: now,
        updated_at: now,
      },
      {
        id: this.nextFaqId++,
        question: 'Apa yang kalian bantu?',
        answer:
          'Kami bantu bikin strategi, desain visual (logo, warna, tampilan), dan konten yang sesuai dengan tujuan usaha kamu.',
        sort_order: 3,
        is_active: true,
        created_at: now,
        updated_at: now,
      },
      {
        id: this.nextFaqId++,
        question: 'Apakah harus punya modal besar?',
        answer:
          'Tidak. Layanan kami bisa disesuaikan dengan kebutuhan dan kemampuan UMKM, mulai dari yang kecil sampai berkembang.',
        sort_order: 4,
        is_active: true,
        created_at: now,
        updated_at: now,
      },
      {
        id: this.nextFaqId++,
        question: 'Bagaimana cara mulai kerja sama?',
        answer:
          'Kamu cukup cerita tentang usaha dan tujuanmu, lalu kami susun solusi kreatif yang pas untukmu.',
        sort_order: 5,
        is_active: true,
        created_at: now,
        updated_at: now,
      },
      {
        id: this.nextFaqId++,
        question: 'Berapa lama prosesnya?',
        answer:
          'Biasanya butuh beberapa minggu, tergantung paket dan kebutuhan usaha kamu.',
        sort_order: 6,
        is_active: true,
        created_at: now,
        updated_at: now,
      },
    ];

    this.portfolio = [
      {
        id: this.nextPortfolioId++,
        title: 'Bold Identity',
        category: 'branding',
        year: '2026',
        placeholder_label: 'STUDIO 01',
        image_url: '/static/website/images/porto-1.jpg',
        description: 'Eksplorasi identitas visual dengan karakter tegas dan palet warna berani.',
        sort_order: 1,
        is_active: true,
        created_at: now,
      },
      {
        id: this.nextPortfolioId++,
        title: 'Social Presence',
        category: 'social',
        year: '2026',
        placeholder_label: 'SOCIAL 02',
        image_url: '/static/website/images/porto-2.jpg',
        description: 'Konsep konten media sosial dengan sistem desain yang konsisten.',
        sort_order: 2,
        is_active: true,
        created_at: now,
      },
      {
        id: this.nextPortfolioId++,
        title: 'Campaign Play',
        category: 'content',
        year: '2026',
        placeholder_label: 'CAMPAIGN 03',
        image_url: '/static/website/images/porto-3.jpg',
        description: 'Konsep visual campaign yang playful dan mudah dikenali.',
        sort_order: 3,
        is_active: true,
        created_at: now,
      },
    ];

    this.about = {
      eyebrow: 'A LITTLE ABOUT US / 06',
      heading_line1: 'Creative minds.',
      heading_emphasis: 'Real connection.',
      description:
        'Socialyze adalah creative agency untuk brand yang ingin tampil lebih percaya diri. Kami percaya desain yang baik bukan hanya terlihat menarik, tetapi juga membantu brand berkomunikasi dengan orang yang tepat.',
      mark_left: 'S',
      mark_right: 'C',
      cta_label: 'Let’s make something ↗',
      footer_tagline:
        'Digital agency untuk membantu brand tumbuh melalui strategi dan kreativitas.',
      updated_at: now,
    };
  }

  // Sessions & Flash messages
  createSession(): SessionRecord {
    const id = crypto.randomBytes(24).toString('hex');
    const session: SessionRecord = {
      id,
      userId: null,
      messages: [],
      csrfToken: crypto.randomBytes(16).toString('hex'),
      orderRefs: [],
    };
    this.sessions.set(id, session);
    return session;
  }

  getSession(sessionId?: string): SessionRecord | null {
    if (!sessionId) return null;
    return this.sessions.get(sessionId) ?? null;
  }

  getOrCreateSession(sessionId?: string): { session: SessionRecord; isNew: boolean } {
    if (sessionId) {
      const existing = this.sessions.get(sessionId);
      if (existing) {
        return { session: existing, isNew: false };
      }
    }
    return { session: this.createSession(), isNew: true };
  }

  rotateSession(oldSessionId: string | undefined, userId: number | null): SessionRecord {
    const prev = oldSessionId ? this.sessions.get(oldSessionId) : undefined;
    if (oldSessionId) {
      this.sessions.delete(oldSessionId);
    }
    const fresh: SessionRecord = {
      id: crypto.randomBytes(24).toString('hex'),
      userId,
      messages: prev ? [...prev.messages] : [],
      csrfToken: crypto.randomBytes(24).toString('hex'),
      orderRefs: prev ? [...prev.orderRefs] : [],
    };
    this.sessions.set(fresh.id, fresh);
    return fresh;
  }

  rememberOrderInSession(session: SessionRecord, reference: string): void {
    const upper = reference.trim().toUpperCase();
    if (!session.orderRefs.includes(upper)) {
      session.orderRefs.push(upper);
    }
  }

  addFlash(session: SessionRecord, message: string): void {
    session.messages.push(message);
  }

  consumeFlashes(session: SessionRecord): string[] {
    const msgs = [...session.messages];
    session.messages = [];
    return msgs;
  }

  // Users & Auth
  getUserById(id: number | null): UserRecord | null {
    if (id === null) return null;
    return this.users.find((u) => u.id === id) ?? null;
  }

  findUserByUsername(username: string): UserRecord | null {
    const clean = username.trim();
    return this.users.find((u) => u.username === clean) ?? null;
  }

  hasConfiguredAdmin(env: NodeJS.ProcessEnv = process.env): boolean {
    const envPass = (env.ADMIN_PASSWORD ?? '').trim();
    if (envPass.length >= 8) return true;
    return this.users.some((u) => u.is_staff);
  }

  claimInitialAdmin(
    input: Record<string, unknown>,
    env: NodeJS.ProcessEnv = process.env
  ): { ok: true; user: UserRecord } | { ok: false; error: string } {
    if (this.hasConfiguredAdmin(env)) {
      return { ok: false, error: 'Akun admin sudah terdaftar. Silakan login.' };
    }
    const username = String(input.username ?? '').trim() || 'admin';
    const password = String(input.password ?? '');
    const passwordConfirm = String(input.password_confirm ?? '');
    if (!/^[\w.@+-]{3,60}$/.test(username)) {
      return { ok: false, error: 'Username admin minimal 3 karakter (huruf, angka, atau _ . -).' };
    }
    if (password.length < 8) {
      return { ok: false, error: 'Password admin minimal 8 karakter.' };
    }
    if (/^\d+$/.test(password)) {
      return { ok: false, error: 'Password admin tidak boleh seluruhnya angka.' };
    }
    if (password !== passwordConfirm) {
      return { ok: false, error: 'Konfirmasi password tidak cocok.' };
    }
    if (this.users.some((u) => u.username.toLowerCase() === username.toLowerCase())) {
      return { ok: false, error: 'Username sudah digunakan.' };
    }

    const now = new Date();
    const admin: UserRecord = {
      id: this.nextUserId++,
      username,
      first_name: 'Admin',
      last_name: 'Socialyze',
      email: 'admin@socialyze.id',
      passwordHash: bcrypt.hashSync(password, 10),
      is_staff: true,
      phone: '',
      created_at: now,
      updated_at: now,
    };
    this.users.push(admin);
    this.persistLocal();
    if (this.persistenceEnabled) {
      void mysqlSync.syncUserUpsert(admin);
    }
    return { ok: true, user: admin };
  }

  authenticate(
    username: string,
    password: string,
    env: NodeJS.ProcessEnv = process.env
  ): UserRecord | null {
    const cleanUser = username.trim();
    const envPass = (env.ADMIN_PASSWORD ?? '').trim();
    const envAdminUsername = (env.ADMIN_USERNAME ?? 'admin').trim() || 'admin';

    // Configured ADMIN_PASSWORD secret always overrides any stored admin hash.
    if (envPass.length >= 8 && cleanUser === envAdminUsername) {
      if (!verifyTimingSafeToken(envPass, password)) return null;
      let admin = this.users.find((u) => u.username === envAdminUsername && u.is_staff);
      if (!admin) {
        const now = new Date();
        admin = {
          id: this.nextUserId++,
          username: envAdminUsername,
          first_name: 'Admin',
          last_name: 'Socialyze',
          email: 'admin@socialyze.id',
          passwordHash: bcrypt.hashSync(envPass, 10),
          is_staff: true,
          phone: '',
          created_at: now,
          updated_at: now,
        };
        this.users.push(admin);
      }
      return admin;
    }

    const user = this.findUserByUsername(cleanUser);
    if (!user) return null;
    if (!bcrypt.compareSync(password, user.passwordHash)) return null;
    return user;
  }

  validateAndRegister(input: Record<string, unknown>): {
    result: RegisterValidationResult;
    user?: UserRecord;
  } {
    const username = String(input.username ?? '').trim();
    const first_name = String(input.first_name ?? '').trim();
    const last_name = String(input.last_name ?? '').trim();
    const email = String(input.email ?? '').trim().toLowerCase();
    const password1 = String(input.password1 ?? '');
    const password2 = String(input.password2 ?? '');

    const errors: Record<string, string[]> = {
      username: [],
      first_name: [],
      last_name: [],
      email: [],
      password1: [],
      password2: [],
    };
    const nonFieldErrors: string[] = [];

    if (!username) {
      errors.username.push('Username wajib diisi.');
    } else if (!/^[\w.@+-]{1,150}$/.test(username)) {
      errors.username.push('Masukkan username yang valid (huruf, angka, dan @/./+/-/_ saja).');
    } else if (this.users.some((u) => u.username.toLowerCase() === username.toLowerCase())) {
      errors.username.push('Username sudah digunakan.');
    }

    if (!first_name) {
      errors.first_name.push('Nama depan wajib diisi.');
    }

    if (!email) {
      errors.email.push('Email wajib diisi.');
    } else if (!isValidEmail(email)) {
      errors.email.push('Masukkan alamat email yang valid.');
    } else if (this.users.some((u) => u.email.toLowerCase() === email)) {
      errors.email.push('Email sudah digunakan.');
    }

    if (!password1) {
      errors.password1.push('Password wajib diisi.');
    } else if (password1.length < 8) {
      errors.password1.push('Password terlalu pendek. Minimal harus terdiri dari 8 karakter.');
    } else if (/^\d+$/.test(password1)) {
      errors.password1.push('Password tidak boleh seluruhnya berupa angka.');
    }

    if (!password2) {
      errors.password2.push('Konfirmasi password wajib diisi.');
    } else if (password1 && password1 !== password2) {
      errors.password2.push('Kedua kolom password tidak cocok.');
    }

    const valid =
      Object.values(errors).every((list) => list.length === 0) && nonFieldErrors.length === 0;

    const result: RegisterValidationResult = {
      valid,
      values: { username, first_name, last_name, email },
      errors,
      nonFieldErrors,
    };

    if (!valid) {
      return { result };
    }

    const now = new Date();
    const user: UserRecord = {
      id: this.nextUserId++,
      username,
      first_name: first_name.slice(0, 150),
      last_name: last_name.slice(0, 150),
      email,
      passwordHash: bcrypt.hashSync(password1, 8),
      is_staff: false,
      phone: '',
      created_at: now,
      updated_at: now,
    };
    this.users.push(user);
    this.persistLocal();
    if (this.persistenceEnabled) {
      void mysqlSync.syncUserUpsert(user);
    }
    return { result, user };
  }

  validateAndUpdateProfile(
    user: UserRecord,
    input: Record<string, unknown>
  ): ProfileValidationResult {
    const first_name = String(input.first_name ?? '').trim();
    const last_name = String(input.last_name ?? '').trim();
    const email = String(input.email ?? '').trim();
    const phone = String(input.phone ?? '').trim();

    const errors: Record<string, string[]> = {
      first_name: [],
      last_name: [],
      email: [],
      phone: [],
    };

    if (email && !isValidEmail(email)) {
      errors.email.push('Masukkan alamat email yang valid.');
    }

    const valid = Object.values(errors).every((list) => list.length === 0);
    if (valid) {
      user.first_name = first_name.slice(0, 150);
      user.last_name = last_name.slice(0, 150);
      user.email = email;
      user.phone = phone.slice(0, 40);
      user.updated_at = new Date();
      this.persistLocal();
      if (this.persistenceEnabled) {
        void mysqlSync.syncUserUpsert(user);
      }
    }

    return {
      valid,
      values: { first_name, last_name, email, phone },
      errors,
    };
  }

  listCustomerUsers(): UserRecord[] {
    return this.users
      .filter((u) => !u.is_staff)
      .sort((a, b) => b.created_at.getTime() - a.created_at.getTime() || b.id - a.id);
  }

  private appendOrderHistory(order: OrderRecord, action: string, detail: string, actor = 'Sistem'): void {
    if (!Array.isArray(order.history)) {
      order.history = [];
    }
    order.history.unshift({
      action: action.slice(0, 80),
      detail: detail.slice(0, 400),
      actor: actor.slice(0, 120),
      created_at: new Date(),
    });
    if (order.history.length > 50) {
      order.history = order.history.slice(0, 50);
    }
  }

  // Orders
  getPackagePriceMap(): Record<string, number> {
    const map: Record<string, number> = {};
    for (const pkg of this.packages) {
      map[pkg.name] = pkg.price;
    }
    return Object.keys(map).length ? map : ALLOWED_PACKAGES;
  }

  createOrder(
    payload: Record<string, unknown>,
    linkedUserId?: number | null
  ): { ok: true; order: OrderRecord } | { ok: false; error: string } {
    const validated = validateOrderPayload(payload, this.getPackagePriceMap());
    if (!validated.ok) return validated;

    let resolvedUserId: number | null = linkedUserId ?? null;
    if (!resolvedUserId) {
      const matchedUser = this.users.find(
        (u) => !u.is_staff && u.email.trim().toLowerCase() === validated.value.email.trim().toLowerCase()
      );
      if (matchedUser) {
        resolvedUserId = matchedUser.id;
      }
    }

    const now = new Date();
    const order: OrderRecord = {
      id: this.nextOrderId++,
      reference: generateReference('SOC'),
      user_id: resolvedUserId,
      ...validated.value,
      payment_status: 'Menunggu Pembayaran',
      completion_note: '',
      deliverable_url: '',
      completed_at: null,
      history: [
        {
          action: 'Pesanan dibuat',
          detail: `${validated.value.items.map((i) => i.name).join(', ')} (${formatRupiah(validated.value.total)})`,
          actor: validated.value.name,
          created_at: now,
        },
      ],
      status: 'Menunggu konfirmasi',
      created_at: now,
    };
    this.orders.push(order);
    this.persistLocal();
    if (this.persistenceEnabled) {
      void mysqlSync.syncOrderUpsert(order);
    }
    return { ok: true, order };
  }

  listOrders(): OrderRecord[] {
    return [...this.orders].sort(
      (a, b) => b.created_at.getTime() - a.created_at.getTime() || b.id - a.id
    );
  }

  listOrdersByEmail(email: string): OrderRecord[] {
    const normalized = email.trim().toLowerCase();
    if (!normalized) return [];
    return this.listOrders().filter((o) => o.email.toLowerCase() === normalized);
  }

  listOrdersForUser(user: Pick<UserRecord, 'id' | 'email'>): OrderRecord[] {
    return this.listOrders().filter((o) => isOrderOwnedByUser(o, user));
  }

  getUserProjectSummary(user: Pick<UserRecord, 'id' | 'email'>): {
    totalOrders: number;
    inProgressProjects: number;
    completedProjects: number;
    cancelledProjects: number;
    deliverableCount: number;
  } {
    const userOrders = this.listOrdersForUser(user);
    const completedProjects = userOrders.filter((o) => o.status === 'Selesai').length;
    const cancelledProjects = userOrders.filter((o) => o.status === 'Dibatalkan').length;
    const inProgressProjects = userOrders.filter(
      (o) =>
        o.status === 'Menunggu konfirmasi' ||
        o.status === 'Sedang ditinjau' ||
        o.status === 'Sedang dikerjakan'
    ).length;
    const deliverables = this.listDeliverablesForUser(user);
    return {
      totalOrders: userOrders.length,
      inProgressProjects,
      completedProjects,
      cancelledProjects,
      deliverableCount: deliverables.length,
    };
  }

  linkOrderToCustomer(
    orderId: number,
    customerUserId: number | null,
    actor = 'Admin'
  ): { ok: true; order: OrderRecord } | { ok: false; error: string; notFound?: boolean } {
    const order = this.getOrderById(orderId);
    if (!order) {
      return { ok: false, error: 'Pesanan tidak ditemukan.', notFound: true };
    }
    if (customerUserId === null) {
      order.user_id = null;
      this.appendOrderHistory(order, 'Tautan akun diperbarui', 'Tautan akun pelanggan dilepas (menggunakan email pesanan).', actor);
    } else {
      const targetUser = this.users.find((u) => u.id === customerUserId && !u.is_staff);
      if (!targetUser) {
        return { ok: false, error: 'Akun pelanggan tidak ditemukan.' };
      }
      order.user_id = targetUser.id;
      this.appendOrderHistory(
        order,
        'Akun pelanggan ditautkan',
        `Dihubungkan ke akun ${getFullName(targetUser)} (${targetUser.email}).`,
        actor
      );
    }

    // Keep linked deliverables in sync with order's resolved user_id
    const resolvedEmail =
      order.user_id !== null
        ? this.users.find((u) => u.id === order.user_id)?.email ?? order.email
        : order.email;
    for (const del of this.deliverables) {
      if (del.order_reference.toUpperCase() === order.reference.toUpperCase()) {
        del.user_id = order.user_id ?? null;
        del.customer_email = resolvedEmail;
        del.updated_at = new Date();
      }
    }

    this.persistLocal();
    if (this.persistenceEnabled) {
      void mysqlSync.syncOrderUpsert(order);
    }
    return { ok: true, order };
  }

  getOrderById(id: number): OrderRecord | null {
    return this.orders.find((o) => o.id === id) ?? null;
  }

  getOrderByReference(reference: string): OrderRecord | null {
    const clean = reference.trim().toUpperCase();
    return this.orders.find((o) => o.reference.toUpperCase() === clean) ?? null;
  }

  updateOrderPayment(
    reference: string,
    patch: Partial<
      Pick<
        OrderRecord,
        | 'payment_status'
        | 'status'
        | 'midtrans_token'
        | 'midtrans_redirect_url'
        | 'midtrans_transaction_id'
        | 'midtrans_payment_type'
      >
    >,
    actor = 'Midtrans / Sistem'
  ): OrderRecord | null {
    const order = this.getOrderByReference(reference);
    if (!order) return null;
    const prevPay = order.payment_status;
    const prevStatus = order.status;
    Object.assign(order, patch);
    if (
      (patch.payment_status && patch.payment_status !== prevPay) ||
      (patch.status && patch.status !== prevStatus)
    ) {
      const changes: string[] = [];
      if (patch.payment_status && patch.payment_status !== prevPay) {
        changes.push(`Pembayaran: ${prevPay} → ${patch.payment_status}`);
      }
      if (patch.status && patch.status !== prevStatus) {
        changes.push(`Pengerjaan: ${prevStatus} → ${patch.status}`);
      }
      this.appendOrderHistory(order, 'Pembaruan transaksi', changes.join(' · '), actor);
    }
    this.persistLocal();
    if (this.persistenceEnabled) {
      void mysqlSync.syncOrderUpsert(order);
    }
    return order;
  }

  updateOrderStatus(
    id: number,
    status: string,
    paymentStatus?: string,
    completionInfo?: { completionNote?: string; deliverableUrl?: string; actor?: string }
  ): { ok: true; order: OrderRecord } | { ok: false; error: string; notFound?: boolean } {
    const order = this.getOrderById(id);
    if (!order) {
      return { ok: false, error: 'Pesanan tidak ditemukan.', notFound: true };
    }
    if (!(ORDER_STATUS_CHOICES as readonly string[]).includes(status)) {
      return { ok: false, error: 'Status tidak valid.' };
    }

    if (completionInfo?.deliverableUrl !== undefined) {
      const cleanUrl = completionInfo.deliverableUrl.trim();
      if (cleanUrl && !isSafeHttpUrl(cleanUrl)) {
        return {
          ok: false,
          error: 'Tautan hasil layanan harus diawali http:// atau https://.',
        };
      }
      order.deliverable_url = cleanUrl.slice(0, 500);
    }

    if (completionInfo?.completionNote !== undefined) {
      order.completion_note = completionInfo.completionNote.trim().slice(0, 2000);
    }

    const prevStatus = order.status;
    const prevPay = order.payment_status;

    order.status = status as OrderStatus;
    if (order.status === 'Selesai' && !order.completed_at) {
      order.completed_at = new Date();
    }

    const validPaymentStatuses: readonly PaymentStatus[] = PAYMENT_STATUS_CHOICES;
    if (paymentStatus && validPaymentStatuses.includes(paymentStatus as PaymentStatus)) {
      order.payment_status = paymentStatus as PaymentStatus;
    }

    const notes: string[] = [];
    if (order.status !== prevStatus) notes.push(`Pengerjaan: ${prevStatus} → ${order.status}`);
    if (order.payment_status !== prevPay) notes.push(`Pembayaran: ${prevPay} → ${order.payment_status}`);
    if (notes.length) {
      this.appendOrderHistory(order, 'Status diperbarui', notes.join(' · '), completionInfo?.actor || 'Admin');
    }

    this.persistLocal();
    if (this.persistenceEnabled) {
      void mysqlSync.syncOrderUpsert(order);
    }
    return { ok: true, order };
  }

  deleteOrder(id: number): OrderRecord | null {
    const idx = this.orders.findIndex((o) => o.id === id);
    if (idx === -1) return null;
    const [removed] = this.orders.splice(idx, 1);
    const upper = removed.reference.toUpperCase();
    this.orderMessages = this.orderMessages.filter(
      (m) => m.order_reference.toUpperCase() !== upper
    );
    this.deliverables = this.deliverables.filter(
      (d) => d.order_reference.toUpperCase() !== upper
    );
    this.persistLocal();
    if (this.persistenceEnabled) {
      void mysqlSync.syncOrderDelete(id, removed.reference);
    }
    return removed;
  }

  // Order Live Chat Messages
  listOrderMessages(reference: string): OrderMessageRecord[] {
    const upper = reference.trim().toUpperCase();
    return this.orderMessages
      .filter((m) => m.order_reference.toUpperCase() === upper)
      .sort((a, b) => a.created_at.getTime() - b.created_at.getTime() || a.id - b.id);
  }

  getOrderMessageCount(reference: string): number {
    const upper = reference.trim().toUpperCase();
    return this.orderMessages.filter((m) => m.order_reference.toUpperCase() === upper).length;
  }

  addOrderMessage(
    reference: string,
    senderRole: 'client' | 'admin',
    senderName: string,
    rawMessage: string
  ): { ok: true; message: OrderMessageRecord } | { ok: false; error: string } {
    const order = this.getOrderByReference(reference);
    if (!order) {
      return { ok: false, error: 'Pesanan tidak ditemukan.' };
    }
    const cleanText = String(rawMessage ?? '').trim();
    if (!cleanText) {
      return { ok: false, error: 'Pesan tidak boleh kosong.' };
    }
    const cleanName =
      String(senderName ?? '').trim().slice(0, 120) ||
      (senderRole === 'admin' ? 'Tim Socialyze' : order.name);

    const record: OrderMessageRecord = {
      id: this.nextMessageId++,
      order_reference: order.reference,
      sender_role: senderRole,
      sender_name: cleanName,
      message: cleanText.slice(0, 1000),
      created_at: new Date(),
    };
    this.orderMessages.push(record);
    this.persistLocal();
    if (this.persistenceEnabled) {
      void mysqlSync.syncOrderMessageInsert(record);
    }
    return { ok: true, message: record };
  }

  getOrderStats(): {
    total_orders: number;
    revenue: number;
    paid_revenue: number;
    paid_orders: number;
    pending_orders: number;
    total_consultations: number;
    pending_consultations: number;
  } {
    const total_orders = this.orders.length;
    const revenue = this.orders.reduce((sum, o) => sum + o.total, 0);
    const paidOrdersList = this.orders.filter((o) => o.payment_status === 'Lunas');
    const paid_orders = paidOrdersList.length;
    const paid_revenue = paidOrdersList.reduce((sum, o) => sum + o.total, 0);
    const pending_orders = this.orders.filter((o) => o.status === 'Menunggu konfirmasi').length;
    const total_consultations = this.consultations.length;
    const pending_consultations = this.consultations.filter(
      (c) => c.status === 'Menunggu ditinjau'
    ).length;
    return {
      total_orders,
      revenue,
      paid_revenue,
      paid_orders,
      pending_orders,
      total_consultations,
      pending_consultations,
    };
  }

  // Consultations
  createConsultation(payload: Record<string, unknown>):
    | { ok: true; consultation: ConsultationRecord }
    | { ok: false; error: string } {
    const validated = validateConsultationPayload(payload);
    if (!validated.ok) return validated;

    const consultation: ConsultationRecord = {
      id: this.nextConsultationId++,
      reference: generateReference('CON'),
      ...validated.value,
      status: 'Menunggu ditinjau',
      created_at: new Date(),
    };
    this.consultations.push(consultation);
    this.persistLocal();
    if (this.persistenceEnabled) {
      void mysqlSync.syncConsultationUpsert(consultation);
    }
    return { ok: true, consultation };
  }

  listConsultations(): ConsultationRecord[] {
    return [...this.consultations].sort(
      (a, b) => b.created_at.getTime() - a.created_at.getTime() || b.id - a.id
    );
  }

  updateConsultationStatus(
    id: number,
    status: string
  ): { ok: true; consultation: ConsultationRecord } | { ok: false; error: string; notFound?: boolean } {
    const item = this.consultations.find((c) => c.id === id);
    if (!item) {
      return { ok: false, error: 'Konsultasi tidak ditemukan.', notFound: true };
    }
    if (!(CONSULTATION_STATUS_CHOICES as readonly string[]).includes(status)) {
      return { ok: false, error: 'Status konsultasi tidak valid.' };
    }
    item.status = status as ConsultationStatus;
    this.persistLocal();
    if (this.persistenceEnabled) {
      void mysqlSync.syncConsultationUpsert(item);
    }
    return { ok: true, consultation: item };
  }

  deleteConsultation(id: number): ConsultationRecord | null {
    const idx = this.consultations.findIndex((c) => c.id === id);
    if (idx === -1) return null;
    const [removed] = this.consultations.splice(idx, 1);
    this.persistLocal();
    if (this.persistenceEnabled) {
      void mysqlSync.syncConsultationDelete(id);
    }
    return removed;
  }

  // Services CRUD
  listServices(): ServiceRecord[] {
    return [...this.services].sort((a, b) => a.id - b.id);
  }

  createService(input: Record<string, unknown>):
    | { ok: true; service: ServiceRecord }
    | { ok: false; error: string } {
    const title = String(input.title ?? '').trim().slice(0, 140);
    const description = String(input.description ?? '').trim().slice(0, 600);
    if (!title || !description) {
      return { ok: false, error: 'Judul dan deskripsi layanan wajib diisi.' };
    }
    const nextNum = String(this.services.length + 1).padStart(2, '0');
    const code = String(input.code ?? '').trim().slice(0, 40) || `${nextNum} / SERVICE`;
    const icon = String(input.icon ?? '').trim().slice(0, 8) || '✳';
    const theme: 'default' | 'lime' = String(input.theme ?? '') === 'lime' ? 'lime' : 'default';

    const service: ServiceRecord = {
      id: this.nextServiceId++,
      code,
      icon,
      title,
      description,
      theme,
      created_at: new Date(),
    };
    this.services.push(service);
    this.persistLocal();
    if (this.persistenceEnabled) {
      void mysqlSync.syncServiceUpsert(service);
    }
    return { ok: true, service };
  }

  updateService(
    id: number,
    input: Record<string, unknown>
  ): { ok: true; service: ServiceRecord } | { ok: false; error: string; notFound?: boolean } {
    const service = this.services.find((s) => s.id === id);
    if (!service) {
      return { ok: false, error: 'Layanan tidak ditemukan.', notFound: true };
    }
    const title = String(input.title ?? '').trim().slice(0, 140);
    const description = String(input.description ?? '').trim().slice(0, 600);
    if (!title || !description) {
      return { ok: false, error: 'Judul dan deskripsi layanan wajib diisi.' };
    }
    service.code = String(input.code ?? service.code).trim().slice(0, 40) || service.code;
    service.icon = String(input.icon ?? service.icon).trim().slice(0, 8) || service.icon;
    service.title = title;
    service.description = description;
    service.theme = String(input.theme ?? service.theme) === 'lime' ? 'lime' : 'default';

    this.persistLocal();
    if (this.persistenceEnabled) {
      void mysqlSync.syncServiceUpsert(service);
    }
    return { ok: true, service };
  }

  deleteService(id: number): ServiceRecord | null {
    const idx = this.services.findIndex((s) => s.id === id);
    if (idx === -1) return null;
    const [removed] = this.services.splice(idx, 1);
    this.persistLocal();
    if (this.persistenceEnabled) {
      void mysqlSync.syncServiceDelete(id);
    }
    return removed;
  }

  // Packages CRUD
  listPackages(): PackageRecord[] {
    return [...this.packages].sort((a, b) => a.id - b.id);
  }

  private parseFeatures(raw: unknown): string[] {
    if (Array.isArray(raw)) {
      return raw
        .map((v) => String(v ?? '').trim())
        .filter(Boolean)
        .slice(0, 12);
    }
    return String(raw ?? '')
      .split(/\r?\n|,/)
      .map((line) => line.trim())
      .filter(Boolean)
      .slice(0, 12);
  }

  createPackage(input: Record<string, unknown>):
    | { ok: true; pkg: PackageRecord }
    | { ok: false; error: string } {
    const name = String(input.name ?? '').trim().slice(0, 120);
    const description = String(input.description ?? '').trim().slice(0, 400);
    const price = Math.round(Number(input.price));
    if (!name || !description) {
      return { ok: false, error: 'Nama dan deskripsi paket wajib diisi.' };
    }
    if (!Number.isFinite(price) || price <= 0) {
      return { ok: false, error: 'Harga paket harus berupa angka lebih dari 0.' };
    }
    if (this.packages.some((p) => p.name.toLowerCase() === name.toLowerCase())) {
      return { ok: false, error: 'Nama paket sudah digunakan.' };
    }
    const features = this.parseFeatures(input.features);
    if (features.length === 0) {
      return { ok: false, error: 'Tambahkan minimal 1 fitur paket.' };
    }
    const nextNum = String(this.packages.length + 1).padStart(2, '0');
    const code = String(input.code ?? '').trim().slice(0, 40) || `${nextNum} / PACKAGE`;
    const symbol = String(input.symbol ?? '').trim().slice(0, 8) || '✳';
    const unit = String(input.unit ?? '').trim().slice(0, 40) || '/ proyek';
    const is_featured =
      input.is_featured === true || input.is_featured === 'on' || input.is_featured === 'true';

    const detail_title = String(input.detail_title ?? '').trim().slice(0, 80) || 'DETAIL PAKET & REVISI';
    const detail_features = this.parseFeatures(input.detail_features);
    const detail_note = String(input.detail_note ?? '').trim().slice(0, 300);

    const pkg: PackageRecord = {
      id: this.nextPackageId++,
      code,
      symbol,
      name,
      description,
      price,
      unit,
      features,
      detail_title,
      detail_features: detail_features.length ? detail_features : undefined,
      detail_note: detail_note || undefined,
      is_featured,
      created_at: new Date(),
    };
    this.packages.push(pkg);
    this.persistLocal();
    if (this.persistenceEnabled) {
      void mysqlSync.syncPackageUpsert(pkg);
    }
    return { ok: true, pkg };
  }

  updatePackage(
    id: number,
    input: Record<string, unknown>
  ): { ok: true; pkg: PackageRecord } | { ok: false; error: string; notFound?: boolean } {
    const pkg = this.packages.find((p) => p.id === id);
    if (!pkg) {
      return { ok: false, error: 'Paket tidak ditemukan.', notFound: true };
    }
    const name = String(input.name ?? '').trim().slice(0, 120);
    const description = String(input.description ?? '').trim().slice(0, 400);
    const price = Math.round(Number(input.price));
    if (!name || !description) {
      return { ok: false, error: 'Nama dan deskripsi paket wajib diisi.' };
    }
    if (!Number.isFinite(price) || price <= 0) {
      return { ok: false, error: 'Harga paket harus berupa angka lebih dari 0.' };
    }
    if (this.packages.some((p) => p.id !== id && p.name.toLowerCase() === name.toLowerCase())) {
      return { ok: false, error: 'Nama paket sudah digunakan oleh paket lain.' };
    }
    const features = this.parseFeatures(input.features);
    if (features.length === 0) {
      return { ok: false, error: 'Tambahkan minimal 1 fitur paket.' };
    }

    pkg.code = String(input.code ?? pkg.code).trim().slice(0, 40) || pkg.code;
    pkg.symbol = String(input.symbol ?? pkg.symbol).trim().slice(0, 8) || pkg.symbol;
    pkg.name = name;
    pkg.description = description;
    pkg.price = price;
    pkg.unit = String(input.unit ?? pkg.unit).trim().slice(0, 40) || '/ proyek';
    pkg.features = features;
    if (input.detail_title !== undefined) {
      pkg.detail_title = String(input.detail_title).trim().slice(0, 80) || 'DETAIL PAKET & REVISI';
    }
    if (input.detail_features !== undefined) {
      const parsedDetail = this.parseFeatures(input.detail_features);
      pkg.detail_features = parsedDetail.length ? parsedDetail : undefined;
    }
    if (input.detail_note !== undefined) {
      const note = String(input.detail_note).trim().slice(0, 300);
      pkg.detail_note = note || undefined;
    }
    pkg.is_featured =
      input.is_featured === true || input.is_featured === 'on' || input.is_featured === 'true';

    this.persistLocal();
    if (this.persistenceEnabled) {
      void mysqlSync.syncPackageUpsert(pkg);
    }
    return { ok: true, pkg };
  }

  deletePackage(id: number): PackageRecord | null {
    const idx = this.packages.findIndex((p) => p.id === id);
    if (idx === -1) return null;
    const [removed] = this.packages.splice(idx, 1);
    this.persistLocal();
    if (this.persistenceEnabled) {
      void mysqlSync.syncPackageDelete(id);
    }
    return removed;
  }

  // Articles CRUD
  listArticles(onlyPublished = false): ArticleRecord[] {
    return this.articles
      .filter((a) => (!onlyPublished ? true : a.is_published))
      .sort((a, b) => b.created_at.getTime() - a.created_at.getTime() || b.id - a.id);
  }

  private ensureUniqueSlug(title: string, excludeId?: number): string {
    const base = slugifyTitle(title);
    let candidate = base;
    let counter = 2;
    while (this.articles.some((a) => a.slug === candidate && a.id !== excludeId)) {
      candidate = `${base}-${counter++}`;
    }
    return candidate;
  }

  createArticle(input: Record<string, unknown>):
    | { ok: true; article: ArticleRecord }
    | { ok: false; error: string } {
    const title = String(input.title ?? '').trim().slice(0, 200);
    const category = String(input.category ?? '').trim().slice(0, 60) || 'Branding';
    const excerpt = String(input.excerpt ?? '').trim().slice(0, 400);
    const content = String(input.content ?? '').trim().slice(0, 12000);
    const author = String(input.author ?? '').trim().slice(0, 100) || 'Tim Socialyze';
    const read_time = String(input.read_time ?? '').trim().slice(0, 40) || '4 menit baca';
    const cover_image = String(input.cover_image ?? '').trim().slice(0, 500);

    if (!title || !excerpt || !content) {
      return { ok: false, error: 'Judul, ringkasan, dan isi artikel wajib diisi.' };
    }
    if (cover_image && !isSafeImageUrl(cover_image)) {
      return {
        ok: false,
        error: 'URL gambar sampul harus berupa tautan http(s):// atau path /static/ yang valid.',
      };
    }

    const is_published =
      input.is_published === undefined
        ? true
        : input.is_published === true ||
          input.is_published === 'on' ||
          input.is_published === 'true' ||
          input.is_published === '1';

    const article: ArticleRecord = {
      id: this.nextArticleId++,
      slug: this.ensureUniqueSlug(title),
      title,
      category,
      excerpt,
      content,
      author,
      read_time,
      cover_image: cover_image || '/static/website/images/porto-1.jpg',
      is_published,
      created_at: new Date(),
    };
    this.articles.push(article);
    this.persistLocal();
    if (this.persistenceEnabled) {
      void mysqlSync.syncArticleUpsert(article);
    }
    return { ok: true, article };
  }

  updateArticle(
    id: number,
    input: Record<string, unknown>
  ): { ok: true; article: ArticleRecord } | { ok: false; error: string; notFound?: boolean } {
    const article = this.articles.find((a) => a.id === id);
    if (!article) {
      return { ok: false, error: 'Artikel tidak ditemukan.', notFound: true };
    }
    const title = String(input.title ?? '').trim().slice(0, 200);
    const category = String(input.category ?? article.category).trim().slice(0, 60) || 'Branding';
    const excerpt = String(input.excerpt ?? '').trim().slice(0, 400);
    const content = String(input.content ?? '').trim().slice(0, 12000);
    const author = String(input.author ?? article.author).trim().slice(0, 100) || 'Tim Socialyze';
    const read_time =
      String(input.read_time ?? article.read_time).trim().slice(0, 40) || '4 menit baca';
    const cover_image = String(input.cover_image ?? '').trim().slice(0, 500);

    if (!title || !excerpt || !content) {
      return { ok: false, error: 'Judul, ringkasan, dan isi artikel wajib diisi.' };
    }
    if (cover_image && !isSafeImageUrl(cover_image)) {
      return {
        ok: false,
        error: 'URL gambar sampul harus berupa tautan http(s):// atau path /static/ yang valid.',
      };
    }

    article.title = title;
    article.slug = this.ensureUniqueSlug(title, article.id);
    article.category = category;
    article.excerpt = excerpt;
    article.content = content;
    article.author = author;
    article.read_time = read_time;
    article.cover_image = cover_image || article.cover_image || '/static/website/images/porto-1.jpg';
    article.is_published =
      input.is_published === true ||
      input.is_published === 'on' ||
      input.is_published === 'true' ||
      input.is_published === '1';

    this.persistLocal();
    if (this.persistenceEnabled) {
      void mysqlSync.syncArticleUpsert(article);
    }
    return { ok: true, article };
  }

  deleteArticle(id: number): ArticleRecord | null {
    const idx = this.articles.findIndex((a) => a.id === id);
    if (idx === -1) return null;
    const [removed] = this.articles.splice(idx, 1);
    this.persistLocal();
    if (this.persistenceEnabled) {
      void mysqlSync.syncArticleDelete(id);
    }
    return removed;
  }

  // FAQs CRUD (Kelola FAQ)
  listFaqs(onlyActive = false): FaqRecord[] {
    return this.faqs
      .filter((f) => (!onlyActive ? true : f.is_active))
      .sort((a, b) => a.sort_order - b.sort_order || a.id - b.id);
  }

  private normalizeFaqSortOrder(): void {
    const sorted = this.listFaqs(false);
    sorted.forEach((item, index) => {
      item.sort_order = index + 1;
    });
  }

  createFaq(input: Record<string, unknown>):
    | { ok: true; faq: FaqRecord }
    | { ok: false; error: string } {
    const question = String(input.question ?? '').trim().slice(0, 300);
    const answer = String(input.answer ?? '').trim().slice(0, 2000);
    if (!question || !answer) {
      return { ok: false, error: 'Pertanyaan dan jawaban FAQ wajib diisi.' };
    }
    const rawOrder = Number(input.sort_order);
    const sort_order =
      Number.isFinite(rawOrder) && rawOrder > 0 ? Math.round(rawOrder) : this.faqs.length + 1;
    const is_active =
      input.is_active === undefined
        ? true
        : input.is_active === true ||
          input.is_active === 'on' ||
          input.is_active === 'true' ||
          input.is_active === '1';

    const now = new Date();
    const faq: FaqRecord = {
      id: this.nextFaqId++,
      question,
      answer,
      sort_order,
      is_active,
      created_at: now,
      updated_at: now,
    };
    this.faqs.push(faq);
    this.normalizeFaqSortOrder();
    this.persistLocal();
    return { ok: true, faq };
  }

  updateFaq(
    id: number,
    input: Record<string, unknown>
  ): { ok: true; faq: FaqRecord } | { ok: false; error: string; notFound?: boolean } {
    const faq = this.faqs.find((f) => f.id === id);
    if (!faq) {
      return { ok: false, error: 'FAQ tidak ditemukan.', notFound: true };
    }
    const question = String(input.question ?? '').trim().slice(0, 300);
    const answer = String(input.answer ?? '').trim().slice(0, 2000);
    if (!question || !answer) {
      return { ok: false, error: 'Pertanyaan dan jawaban FAQ wajib diisi.' };
    }
    const rawOrder = Number(input.sort_order);
    if (Number.isFinite(rawOrder) && rawOrder > 0) {
      faq.sort_order = Math.round(rawOrder);
    }
    faq.question = question;
    faq.answer = answer;
    if (input.is_active !== undefined) {
      faq.is_active =
        input.is_active === true ||
        input.is_active === 'on' ||
        input.is_active === 'true' ||
        input.is_active === '1';
    }
    faq.updated_at = new Date();
    this.normalizeFaqSortOrder();
    this.persistLocal();
    return { ok: true, faq };
  }

  toggleFaqActive(id: number): FaqRecord | null {
    const faq = this.faqs.find((f) => f.id === id);
    if (!faq) return null;
    faq.is_active = !faq.is_active;
    faq.updated_at = new Date();
    this.persistLocal();
    return faq;
  }

  moveFaq(id: number, direction: 'up' | 'down'): boolean {
    const sorted = this.listFaqs(false);
    const idx = sorted.findIndex((f) => f.id === id);
    if (idx === -1) return false;
    const swapIdx = direction === 'up' ? idx - 1 : idx + 1;
    if (swapIdx < 0 || swapIdx >= sorted.length) return false;
    const current = sorted[idx];
    const target = sorted[swapIdx];
    const tempOrder = current.sort_order;
    current.sort_order = target.sort_order;
    target.sort_order = tempOrder;
    current.updated_at = new Date();
    target.updated_at = new Date();
    this.normalizeFaqSortOrder();
    this.persistLocal();
    return true;
  }

  deleteFaq(id: number): FaqRecord | null {
    const idx = this.faqs.findIndex((f) => f.id === id);
    if (idx === -1) return null;
    const [removed] = this.faqs.splice(idx, 1);
    this.normalizeFaqSortOrder();
    this.persistLocal();
    return removed;
  }

  // Portfolio CRUD (Kelola Portofolio)
  listPortfolio(onlyActive = false): PortfolioRecord[] {
    return this.portfolio
      .filter((p) => (!onlyActive ? true : p.is_active))
      .sort((a, b) => a.sort_order - b.sort_order || a.id - b.id);
  }

  createPortfolioItem(input: Record<string, unknown>):
    | { ok: true; item: PortfolioRecord }
    | { ok: false; error: string } {
    const title = String(input.title ?? '').trim().slice(0, 120);
    const description = String(input.description ?? '').trim().slice(0, 600);
    const rawCat = String(input.category ?? 'branding').trim().toLowerCase() as PortfolioCategory;
    const category: PortfolioCategory = (PORTFOLIO_CATEGORY_CHOICES as readonly string[]).includes(rawCat)
      ? rawCat
      : 'branding';
    const year = String(input.year ?? '2026').trim().slice(0, 12) || '2026';
    const placeholder_label =
      String(input.placeholder_label ?? '').trim().slice(0, 32) ||
      `${category.toUpperCase()} 0${this.portfolio.length + 1}`;
    const image_url = String(input.image_url ?? '').trim().slice(0, 500);

    if (!title || !description) {
      return { ok: false, error: 'Judul dan deskripsi portofolio wajib diisi.' };
    }
    if (image_url && !isSafeImageUrl(image_url)) {
      return {
        ok: false,
        error: 'URL gambar portofolio harus diawali http(s):// atau /static/.',
      };
    }

    const rawOrder = Number(input.sort_order);
    const sort_order =
      Number.isFinite(rawOrder) && rawOrder > 0 ? Math.round(rawOrder) : this.portfolio.length + 1;
    const is_active =
      input.is_active === undefined
        ? true
        : input.is_active === true ||
          input.is_active === 'on' ||
          input.is_active === 'true' ||
          input.is_active === '1';

    const item: PortfolioRecord = {
      id: this.nextPortfolioId++,
      title,
      category,
      year,
      placeholder_label,
      image_url: image_url || '/static/website/images/porto-1.jpg',
      description,
      sort_order,
      is_active,
      created_at: new Date(),
    };
    this.portfolio.push(item);
    this.persistLocal();
    return { ok: true, item };
  }

  updatePortfolioItem(
    id: number,
    input: Record<string, unknown>
  ): { ok: true; item: PortfolioRecord } | { ok: false; error: string; notFound?: boolean } {
    const item = this.portfolio.find((p) => p.id === id);
    if (!item) {
      return { ok: false, error: 'Portofolio tidak ditemukan.', notFound: true };
    }
    const title = String(input.title ?? '').trim().slice(0, 120);
    const description = String(input.description ?? '').trim().slice(0, 600);
    const rawCat = String(input.category ?? item.category).trim().toLowerCase() as PortfolioCategory;
    const image_url = String(input.image_url ?? '').trim().slice(0, 500);
    if (!title || !description) {
      return { ok: false, error: 'Judul dan deskripsi portofolio wajib diisi.' };
    }
    if (image_url && !isSafeImageUrl(image_url)) {
      return {
        ok: false,
        error: 'URL gambar portofolio harus diawali http(s):// atau /static/.',
      };
    }
    item.title = title;
    item.description = description;
    item.category = (PORTFOLIO_CATEGORY_CHOICES as readonly string[]).includes(rawCat)
      ? rawCat
      : item.category;
    item.year = String(input.year ?? item.year).trim().slice(0, 12) || item.year;
    item.placeholder_label =
      String(input.placeholder_label ?? item.placeholder_label).trim().slice(0, 32) ||
      item.placeholder_label;
    if (image_url) item.image_url = image_url;
    const rawOrder = Number(input.sort_order);
    if (Number.isFinite(rawOrder) && rawOrder > 0) {
      item.sort_order = Math.round(rawOrder);
    }
    item.is_active =
      input.is_active === true ||
      input.is_active === 'on' ||
      input.is_active === 'true' ||
      input.is_active === '1';

    this.persistLocal();
    return { ok: true, item };
  }

  deletePortfolioItem(id: number): PortfolioRecord | null {
    const idx = this.portfolio.findIndex((p) => p.id === id);
    if (idx === -1) return null;
    const [removed] = this.portfolio.splice(idx, 1);
    this.persistLocal();
    return removed;
  }

  // About Us Content (Kelola Tentang Kami)
  getAboutContent(): AboutContentRecord {
    return { ...this.about };
  }

  updateAboutContent(input: Record<string, unknown>):
    | { ok: true; about: AboutContentRecord }
    | { ok: false; error: string } {
    const heading_line1 = String(input.heading_line1 ?? '').trim().slice(0, 120);
    const heading_emphasis = String(input.heading_emphasis ?? '').trim().slice(0, 120);
    const description = String(input.description ?? '').trim().slice(0, 1200);
    if (!heading_line1 || !description) {
      return { ok: false, error: 'Judul utama dan deskripsi Tentang Kami wajib diisi.' };
    }
    this.about = {
      eyebrow: String(input.eyebrow ?? this.about.eyebrow).trim().slice(0, 60) || this.about.eyebrow,
      heading_line1,
      heading_emphasis: heading_emphasis || this.about.heading_emphasis,
      description,
      mark_left: String(input.mark_left ?? this.about.mark_left).trim().slice(0, 4) || 'S',
      mark_right: String(input.mark_right ?? this.about.mark_right).trim().slice(0, 4) || 'C',
      cta_label: String(input.cta_label ?? this.about.cta_label).trim().slice(0, 80) || this.about.cta_label,
      footer_tagline:
        String(input.footer_tagline ?? this.about.footer_tagline).trim().slice(0, 260) ||
        this.about.footer_tagline,
      updated_at: new Date(),
    };
    this.persistLocal();
    return { ok: true, about: this.getAboutContent() };
  }

  // Project Deliverables (Kelola Hasil Layanan)
  listDeliverables(orderReference?: string): DeliverableRecord[] {
    const upper = orderReference ? orderReference.trim().toUpperCase() : '';
    return this.deliverables
      .filter((d) => (!upper ? true : d.order_reference.toUpperCase() === upper))
      .sort((a, b) => b.created_at.getTime() - a.created_at.getTime() || b.id - a.id);
  }

  listDeliverablesForUser(user: Pick<UserRecord, 'id' | 'email'>): DeliverableRecord[] {
    const ownedRefs = new Set(
      this.listOrdersForUser(user).map((o) => o.reference.toUpperCase())
    );
    const normalizedEmail = user.email.trim().toLowerCase();
    return this.deliverables
      .filter((d) => {
        const order = this.getOrderByReference(d.order_reference);
        if (order) {
          return isOrderOwnedByUser(order, user);
        }
        return (
          ownedRefs.has(d.order_reference.toUpperCase()) ||
          (d.user_id !== null && d.user_id === user.id) ||
          (Boolean(normalizedEmail) && d.customer_email.trim().toLowerCase() === normalizedEmail)
        );
      })
      .sort((a, b) => b.created_at.getTime() - a.created_at.getTime() || b.id - a.id);
  }

  getDeliverableById(id: number): DeliverableRecord | null {
    return this.deliverables.find((d) => d.id === id) ?? null;
  }

  findDeliverableFileById(fileId: string): {
    deliverable: DeliverableRecord;
    file: DeliverableFileRecord;
    order: OrderRecord | null;
  } | null {
    for (const del of this.deliverables) {
      const file = del.files.find((f) => f.id === fileId);
      if (file) {
        return {
          deliverable: del,
          file,
          order: this.getOrderByReference(del.order_reference),
        };
      }
    }
    return null;
  }

  canUserDownloadDeliverableFile(
    fileId: string,
    user: UserRecord | null
  ):
    | { allowed: true; deliverable: DeliverableRecord; file: DeliverableFileRecord; order: OrderRecord | null }
    | { allowed: false; reason: 'unauthenticated' | 'not_found' | 'forbidden' } {
    if (!user) {
      return { allowed: false, reason: 'unauthenticated' };
    }
    const found = this.findDeliverableFileById(fileId);
    if (!found) {
      return { allowed: false, reason: 'not_found' };
    }
    if (user.is_staff) {
      return { allowed: true, ...found };
    }
    if (found.order) {
      if (isOrderOwnedByUser(found.order, user)) {
        return { allowed: true, ...found };
      }
      return { allowed: false, reason: 'forbidden' };
    }
    const emailMatch =
      Boolean(user.email) &&
      found.deliverable.customer_email.trim().toLowerCase() === user.email.trim().toLowerCase();
    if ((found.deliverable.user_id && found.deliverable.user_id === user.id) || emailMatch) {
      return { allowed: true, ...found };
    }
    return { allowed: false, reason: 'forbidden' };
  }

  createDeliverable(input: {
    orderReference: string;
    title: string;
    notes?: string;
    uploadedBy?: string;
    files: Array<{
      original_name: string;
      stored_name: string;
      mime_type: string;
      size_bytes: number;
    }>;
  }): { ok: true; deliverable: DeliverableRecord; order: OrderRecord } | { ok: false; error: string } {
    const order = this.getOrderByReference(input.orderReference);
    if (!order) {
      return { ok: false, error: 'Pesanan tidak ditemukan.' };
    }
    const title = String(input.title ?? '').trim().slice(0, 180);
    if (!title) {
      return { ok: false, error: 'Judul hasil pekerjaan wajib diisi.' };
    }
    if (!Array.isArray(input.files) || input.files.length === 0) {
      return { ok: false, error: 'Unggah minimal 1 file hasil pekerjaan.' };
    }

    const now = new Date();
    const fileRecords: DeliverableFileRecord[] = input.files.map((f) => ({
      id: crypto.randomUUID(),
      original_name: f.original_name.slice(0, 180),
      stored_name: f.stored_name,
      mime_type: f.mime_type || 'application/octet-stream',
      size_bytes: f.size_bytes,
      uploaded_at: now,
    }));

    const deliverable: DeliverableRecord = {
      id: this.nextDeliverableId++,
      order_reference: order.reference,
      user_id: order.user_id ?? null,
      customer_email: order.email,
      title,
      notes: String(input.notes ?? '').trim().slice(0, 2000),
      uploaded_by: String(input.uploadedBy ?? 'Tim Socialyze').trim().slice(0, 120) || 'Tim Socialyze',
      files: fileRecords,
      created_at: now,
      updated_at: now,
    };

    this.deliverables.push(deliverable);
    this.appendOrderHistory(
      order,
      'Hasil layanan diunggah',
      `"${deliverable.title}" (${fileRecords.length} file)`,
      deliverable.uploaded_by
    );
    this.persistLocal();
    return { ok: true, deliverable, order };
  }

  updateDeliverable(
    id: number,
    input: { title: string; notes?: string }
  ): { ok: true; deliverable: DeliverableRecord } | { ok: false; error: string; notFound?: boolean } {
    const del = this.getDeliverableById(id);
    if (!del) {
      return { ok: false, error: 'Data hasil layanan tidak ditemukan.', notFound: true };
    }
    const title = String(input.title ?? '').trim().slice(0, 180);
    if (!title) {
      return { ok: false, error: 'Judul hasil pekerjaan wajib diisi.' };
    }
    del.title = title;
    del.notes = String(input.notes ?? '').trim().slice(0, 2000);
    del.updated_at = new Date();
    this.persistLocal();
    return { ok: true, deliverable: del };
  }

  addFilesToDeliverable(
    id: number,
    newFiles: Array<{
      original_name: string;
      stored_name: string;
      mime_type: string;
      size_bytes: number;
    }>
  ): { ok: true; deliverable: DeliverableRecord } | { ok: false; error: string; notFound?: boolean } {
    const del = this.getDeliverableById(id);
    if (!del) {
      return { ok: false, error: 'Data hasil layanan tidak ditemukan.', notFound: true };
    }
    if (!newFiles.length) {
      return { ok: false, error: 'Pilih minimal 1 file untuk ditambahkan.' };
    }
    const now = new Date();
    for (const f of newFiles) {
      del.files.push({
        id: crypto.randomUUID(),
        original_name: f.original_name.slice(0, 180),
        stored_name: f.stored_name,
        mime_type: f.mime_type || 'application/octet-stream',
        size_bytes: f.size_bytes,
        uploaded_at: now,
      });
    }
    del.updated_at = now;
    this.persistLocal();
    return { ok: true, deliverable: del };
  }

  replaceDeliverableFile(
    deliverableId: number,
    fileId: string,
    replacement: {
      original_name: string;
      stored_name: string;
      mime_type: string;
      size_bytes: number;
    }
  ):
    | { ok: true; deliverable: DeliverableRecord; oldStoredName: string; file: DeliverableFileRecord }
    | { ok: false; error: string; notFound?: boolean } {
    const del = this.getDeliverableById(deliverableId);
    if (!del) {
      return { ok: false, error: 'Data hasil layanan tidak ditemukan.', notFound: true };
    }
    const target = del.files.find((f) => f.id === fileId);
    if (!target) {
      return { ok: false, error: 'File tidak ditemukan.', notFound: true };
    }
    const oldStoredName = target.stored_name;
    target.original_name = replacement.original_name.slice(0, 180);
    target.stored_name = replacement.stored_name;
    target.mime_type = replacement.mime_type || 'application/octet-stream';
    target.size_bytes = replacement.size_bytes;
    target.uploaded_at = new Date();
    del.updated_at = new Date();
    this.persistLocal();
    return { ok: true, deliverable: del, oldStoredName, file: target };
  }

  deleteDeliverableFile(
    deliverableId: number,
    fileId: string
  ): { ok: true; removedFile: DeliverableFileRecord; deliverable: DeliverableRecord } | { ok: false; error: string } {
    const del = this.getDeliverableById(deliverableId);
    if (!del) {
      return { ok: false, error: 'Data hasil layanan tidak ditemukan.' };
    }
    const idx = del.files.findIndex((f) => f.id === fileId);
    if (idx === -1) {
      return { ok: false, error: 'File tidak ditemukan.' };
    }
    const [removedFile] = del.files.splice(idx, 1);
    del.updated_at = new Date();
    this.persistLocal();
    return { ok: true, removedFile, deliverable: del };
  }

  deleteDeliverable(id: number): DeliverableRecord | null {
    const idx = this.deliverables.findIndex((d) => d.id === id);
    if (idx === -1) return null;
    const [removed] = this.deliverables.splice(idx, 1);
    this.persistLocal();
    return removed;
  }
}

export const store = new AppStore(true, true);
