import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import mysql from 'mysql2/promise';
import type {
  OrderRecord,
  OrderMessageRecord,
  ConsultationRecord,
  UserRecord,
  ServiceRecord,
  PackageRecord,
  ArticleRecord,
  FaqRecord,
  PortfolioRecord,
  AboutContentRecord,
  DeliverableRecord,
} from './store.js';

export interface PersistedSnapshot {
  orders: OrderRecord[];
  messages: OrderMessageRecord[];
  consultations: ConsultationRecord[];
  users: UserRecord[];
  services?: ServiceRecord[];
  packages?: PackageRecord[];
  articles?: ArticleRecord[];
  faqs?: FaqRecord[];
  portfolio?: PortfolioRecord[];
  about?: AboutContentRecord;
  deliverables?: DeliverableRecord[];
  nextOrderId: number;
  nextMessageId: number;
  nextConsultationId: number;
  nextUserId: number;
  nextServiceId?: number;
  nextPackageId?: number;
  nextArticleId?: number;
  nextFaqId?: number;
  nextPortfolioId?: number;
  nextDeliverableId?: number;
}

const DATA_DIR =
  process.env.VERCEL || process.env.AWS_LAMBDA_FUNCTION_NAME
    ? path.join(os.tmpdir(), 'socialyze-data')
    : path.resolve(process.cwd(), '.data');
const DATA_FILE = path.join(DATA_DIR, 'socialyze-db.json');

export class MySqlSyncLayer {
  private pool: mysql.Pool | null = null;
  private mysqlReady = false;
  private mysqlAttempted = false;

  hasMysqlConfig(env: NodeJS.ProcessEnv = process.env): boolean {
    const host = (env.MYSQL_HOST ?? '').trim();
    const user = (env.MYSQL_USER ?? '').trim();
    const database = (env.MYSQL_DATABASE ?? '').trim();
    return Boolean(
      host &&
        user &&
        database &&
        !host.startsWith('MY_') &&
        !user.startsWith('MY_') &&
        !database.startsWith('MY_')
    );
  }

  async initMysqlIfConfigured(): Promise<boolean> {
    if (this.mysqlAttempted) return this.mysqlReady;
    this.mysqlAttempted = true;

    if (!this.hasMysqlConfig()) {
      return false;
    }

    try {
      this.pool = mysql.createPool({
        host: process.env.MYSQL_HOST,
        port: Number(process.env.MYSQL_PORT || 3306),
        user: process.env.MYSQL_USER,
        password: process.env.MYSQL_PASSWORD || '',
        database: process.env.MYSQL_DATABASE,
        charset: 'utf8mb4',
        waitForConnections: true,
        connectionLimit: 5,
        connectTimeout: 4000,
      });

      await this.ensureTables();
      this.mysqlReady = true;
      console.log('[SOCIALYZE] MySQL sync aktif.');
      return true;
    } catch (error) {
      console.warn(
        '[SOCIALYZE] MySQL tidak terjangkau di lingkungan ini; menggunakan penyimpanan lokal.',
        (error as Error).message
      );
      this.pool?.end().catch(() => {});
      this.pool = null;
      this.mysqlReady = false;
      return false;
    }
  }

  private async ensureTables(): Promise<void> {
    if (!this.pool) return;
    await this.pool.execute(`
      CREATE TABLE IF NOT EXISTS website_order (
        id BIGINT AUTO_INCREMENT PRIMARY KEY,
        reference VARCHAR(24) NOT NULL UNIQUE,
        name VARCHAR(120) NOT NULL,
        email VARCHAR(254) NOT NULL,
        phone VARCHAR(40) NOT NULL,
        notes TEXT NOT NULL,
        payment_method VARCHAR(80) NOT NULL,
        payment_status VARCHAR(40) NOT NULL DEFAULT 'Menunggu Pembayaran',
        midtrans_token VARCHAR(255) NULL,
        midtrans_redirect_url TEXT NULL,
        midtrans_transaction_id VARCHAR(120) NULL,
        midtrans_payment_type VARCHAR(60) NULL,
        completion_note TEXT NULL,
        deliverable_url TEXT NULL,
        completed_at DATETIME NULL,
        items JSON NOT NULL,
        total BIGINT UNSIGNED NOT NULL DEFAULT 0,
        status VARCHAR(40) NOT NULL DEFAULT 'Menunggu konfirmasi',
        created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
      ) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci
    `);

    await this.pool.execute(`
      CREATE TABLE IF NOT EXISTS website_order_message (
        id BIGINT AUTO_INCREMENT PRIMARY KEY,
        order_reference VARCHAR(24) NOT NULL,
        sender_role VARCHAR(16) NOT NULL,
        sender_name VARCHAR(120) NOT NULL,
        message TEXT NOT NULL,
        created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        INDEX idx_order_reference (order_reference)
      ) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci
    `);

    await this.pool.execute(`
      CREATE TABLE IF NOT EXISTS website_consultation (
        id BIGINT AUTO_INCREMENT PRIMARY KEY,
        reference VARCHAR(24) NOT NULL UNIQUE,
        name VARCHAR(120) NOT NULL,
        email VARCHAR(254) NOT NULL,
        service VARCHAR(120) NOT NULL,
        budget VARCHAR(100) NOT NULL,
        brief TEXT NOT NULL,
        status VARCHAR(40) NOT NULL DEFAULT 'Menunggu ditinjau',
        created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
      ) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci
    `);

    await this.pool.execute(`
      CREATE TABLE IF NOT EXISTS website_user_account (
        id BIGINT AUTO_INCREMENT PRIMARY KEY,
        username VARCHAR(150) NOT NULL UNIQUE,
        first_name VARCHAR(150) NOT NULL DEFAULT '',
        last_name VARCHAR(150) NOT NULL DEFAULT '',
        email VARCHAR(254) NOT NULL,
        password_hash VARCHAR(255) NOT NULL,
        is_staff TINYINT(1) NOT NULL DEFAULT 0,
        phone VARCHAR(40) NOT NULL DEFAULT '',
        created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
      ) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci
    `);

    await this.pool.execute(`
      CREATE TABLE IF NOT EXISTS website_service (
        id BIGINT AUTO_INCREMENT PRIMARY KEY,
        code VARCHAR(40) NOT NULL,
        icon VARCHAR(16) NOT NULL DEFAULT '✳',
        title VARCHAR(140) NOT NULL,
        description TEXT NOT NULL,
        theme VARCHAR(16) NOT NULL DEFAULT 'default',
        created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
      ) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci
    `);

    await this.pool.execute(`
      CREATE TABLE IF NOT EXISTS website_package (
        id BIGINT AUTO_INCREMENT PRIMARY KEY,
        code VARCHAR(40) NOT NULL,
        symbol VARCHAR(16) NOT NULL DEFAULT '✳',
        name VARCHAR(120) NOT NULL,
        description TEXT NOT NULL,
        price BIGINT UNSIGNED NOT NULL DEFAULT 0,
        unit VARCHAR(40) NOT NULL DEFAULT '/ proyek',
        features JSON NOT NULL,
        is_featured TINYINT(1) NOT NULL DEFAULT 0,
        created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
      ) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci
    `);

    await this.pool.execute(`
      CREATE TABLE IF NOT EXISTS website_article (
        id BIGINT AUTO_INCREMENT PRIMARY KEY,
        slug VARCHAR(160) NOT NULL UNIQUE,
        title VARCHAR(200) NOT NULL,
        category VARCHAR(60) NOT NULL,
        excerpt TEXT NOT NULL,
        content LONGTEXT NOT NULL,
        author VARCHAR(100) NOT NULL DEFAULT 'Tim Socialyze',
        read_time VARCHAR(40) NOT NULL DEFAULT '4 menit baca',
        cover_image TEXT NULL,
        is_published TINYINT(1) NOT NULL DEFAULT 1,
        created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
      ) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci
    `);
  }

  async syncOrderUpsert(order: OrderRecord): Promise<void> {
    if (!this.mysqlReady || !this.pool) return;
    try {
      await this.pool.execute(
        `INSERT INTO website_order
          (id, reference, name, email, phone, notes, payment_method, payment_status,
           midtrans_token, midtrans_redirect_url, midtrans_transaction_id, midtrans_payment_type,
           completion_note, deliverable_url, completed_at, items, total, status, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE
           status = VALUES(status),
           payment_status = VALUES(payment_status),
           midtrans_token = VALUES(midtrans_token),
           midtrans_redirect_url = VALUES(midtrans_redirect_url),
           midtrans_transaction_id = VALUES(midtrans_transaction_id),
           midtrans_payment_type = VALUES(midtrans_payment_type),
           completion_note = VALUES(completion_note),
           deliverable_url = VALUES(deliverable_url),
           completed_at = VALUES(completed_at)`,
        [
          order.id,
          order.reference,
          order.name,
          order.email,
          order.phone,
          order.notes,
          order.payment_method,
          order.payment_status,
          order.midtrans_token ?? null,
          order.midtrans_redirect_url ?? null,
          order.midtrans_transaction_id ?? null,
          order.midtrans_payment_type ?? null,
          order.completion_note ?? null,
          order.deliverable_url ?? null,
          order.completed_at ?? null,
          JSON.stringify(order.items),
          order.total,
          order.status,
          order.created_at,
        ]
      );
    } catch (err) {
      console.error('[MySQL] Failed syncing order:', (err as Error).message);
    }
  }

  async syncOrderDelete(orderId: number, reference?: string): Promise<void> {
    if (!this.mysqlReady || !this.pool) return;
    try {
      await this.pool.execute('DELETE FROM website_order WHERE id = ?', [orderId]);
      if (reference) {
        await this.pool.execute('DELETE FROM website_order_message WHERE order_reference = ?', [
          reference,
        ]);
      }
    } catch (err) {
      console.error('[MySQL] Failed deleting order:', (err as Error).message);
    }
  }

  async syncOrderMessageInsert(msg: OrderMessageRecord): Promise<void> {
    if (!this.mysqlReady || !this.pool) return;
    try {
      await this.pool.execute(
        `INSERT INTO website_order_message
          (id, order_reference, sender_role, sender_name, message, created_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE message = VALUES(message)`,
        [
          msg.id,
          msg.order_reference,
          msg.sender_role,
          msg.sender_name,
          msg.message,
          msg.created_at,
        ]
      );
    } catch (err) {
      console.error('[MySQL] Failed syncing order message:', (err as Error).message);
    }
  }

  async syncConsultationUpsert(item: ConsultationRecord): Promise<void> {
    if (!this.mysqlReady || !this.pool) return;
    try {
      await this.pool.execute(
        `INSERT INTO website_consultation
          (id, reference, name, email, service, budget, brief, status, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE status = VALUES(status)`,
        [
          item.id,
          item.reference,
          item.name,
          item.email,
          item.service,
          item.budget,
          item.brief,
          item.status,
          item.created_at,
        ]
      );
    } catch (err) {
      console.error('[MySQL] Failed syncing consultation:', (err as Error).message);
    }
  }

  async syncConsultationDelete(consultationId: number): Promise<void> {
    if (!this.mysqlReady || !this.pool) return;
    try {
      await this.pool.execute('DELETE FROM website_consultation WHERE id = ?', [consultationId]);
    } catch (err) {
      console.error('[MySQL] Failed deleting consultation:', (err as Error).message);
    }
  }

  async syncUserUpsert(user: UserRecord): Promise<void> {
    if (!this.mysqlReady || !this.pool) return;
    try {
      await this.pool.execute(
        `INSERT INTO website_user_account
          (id, username, first_name, last_name, email, password_hash, is_staff, phone, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE
           first_name = VALUES(first_name),
           last_name = VALUES(last_name),
           email = VALUES(email),
           phone = VALUES(phone),
           updated_at = VALUES(updated_at)`,
        [
          user.id,
          user.username,
          user.first_name,
          user.last_name,
          user.email,
          user.passwordHash,
          user.is_staff ? 1 : 0,
          user.phone,
          user.created_at,
          user.updated_at,
        ]
      );
    } catch (err) {
      console.error('[MySQL] Failed syncing user:', (err as Error).message);
    }
  }

  async syncServiceUpsert(service: ServiceRecord): Promise<void> {
    if (!this.mysqlReady || !this.pool) return;
    try {
      await this.pool.execute(
        `INSERT INTO website_service (id, code, icon, title, description, theme, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE
           code = VALUES(code),
           icon = VALUES(icon),
           title = VALUES(title),
           description = VALUES(description),
           theme = VALUES(theme)`,
        [
          service.id,
          service.code,
          service.icon,
          service.title,
          service.description,
          service.theme,
          service.created_at,
        ]
      );
    } catch (err) {
      console.error('[MySQL] Failed syncing service:', (err as Error).message);
    }
  }

  async syncServiceDelete(id: number): Promise<void> {
    if (!this.mysqlReady || !this.pool) return;
    try {
      await this.pool.execute('DELETE FROM website_service WHERE id = ?', [id]);
    } catch (err) {
      console.error('[MySQL] Failed deleting service:', (err as Error).message);
    }
  }

  async syncPackageUpsert(pkg: PackageRecord): Promise<void> {
    if (!this.mysqlReady || !this.pool) return;
    try {
      await this.pool.execute(
        `INSERT INTO website_package (id, code, symbol, name, description, price, unit, features, is_featured, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE
           code = VALUES(code),
           symbol = VALUES(symbol),
           name = VALUES(name),
           description = VALUES(description),
           price = VALUES(price),
           unit = VALUES(unit),
           features = VALUES(features),
           is_featured = VALUES(is_featured)`,
        [
          pkg.id,
          pkg.code,
          pkg.symbol,
          pkg.name,
          pkg.description,
          pkg.price,
          pkg.unit,
          JSON.stringify(pkg.features),
          pkg.is_featured ? 1 : 0,
          pkg.created_at,
        ]
      );
    } catch (err) {
      console.error('[MySQL] Failed syncing package:', (err as Error).message);
    }
  }

  async syncPackageDelete(id: number): Promise<void> {
    if (!this.mysqlReady || !this.pool) return;
    try {
      await this.pool.execute('DELETE FROM website_package WHERE id = ?', [id]);
    } catch (err) {
      console.error('[MySQL] Failed deleting package:', (err as Error).message);
    }
  }

  async syncArticleUpsert(article: ArticleRecord): Promise<void> {
    if (!this.mysqlReady || !this.pool) return;
    try {
      await this.pool.execute(
        `INSERT INTO website_article
          (id, slug, title, category, excerpt, content, author, read_time, cover_image, is_published, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE
           slug = VALUES(slug),
           title = VALUES(title),
           category = VALUES(category),
           excerpt = VALUES(excerpt),
           content = VALUES(content),
           author = VALUES(author),
           read_time = VALUES(read_time),
           cover_image = VALUES(cover_image),
           is_published = VALUES(is_published)`,
        [
          article.id,
          article.slug,
          article.title,
          article.category,
          article.excerpt,
          article.content,
          article.author,
          article.read_time,
          article.cover_image,
          article.is_published ? 1 : 0,
          article.created_at,
        ]
      );
    } catch (err) {
      console.error('[MySQL] Failed syncing article:', (err as Error).message);
    }
  }

  async syncArticleDelete(id: number): Promise<void> {
    if (!this.mysqlReady || !this.pool) return;
    try {
      await this.pool.execute('DELETE FROM website_article WHERE id = ?', [id]);
    } catch (err) {
      console.error('[MySQL] Failed deleting article:', (err as Error).message);
    }
  }

  async loadFromMysql(): Promise<Partial<PersistedSnapshot> | null> {
    if (!this.mysqlReady || !this.pool) return null;
    try {
      const [orderRows] = await this.pool.query('SELECT * FROM website_order ORDER BY id ASC');
      const [msgRows] = await this.pool.query('SELECT * FROM website_order_message ORDER BY id ASC');
      const [consultRows] = await this.pool.query(
        'SELECT * FROM website_consultation ORDER BY id ASC'
      );
      const [userRows] = await this.pool.query('SELECT * FROM website_user_account ORDER BY id ASC');
      const [serviceRows] = await this.pool.query('SELECT * FROM website_service ORDER BY id ASC');
      const [packageRows] = await this.pool.query('SELECT * FROM website_package ORDER BY id ASC');
      const [articleRows] = await this.pool.query('SELECT * FROM website_article ORDER BY id ASC');

      const orders = (orderRows as Record<string, unknown>[]).map((r) => ({
        id: Number(r.id),
        reference: String(r.reference),
        name: String(r.name),
        email: String(r.email),
        phone: String(r.phone),
        notes: String(r.notes ?? ''),
        payment_method: String(r.payment_method),
        payment_status: String(
          r.payment_status ?? 'Menunggu Pembayaran'
        ) as OrderRecord['payment_status'],
        midtrans_token: r.midtrans_token ? String(r.midtrans_token) : undefined,
        midtrans_redirect_url: r.midtrans_redirect_url
          ? String(r.midtrans_redirect_url)
          : undefined,
        midtrans_transaction_id: r.midtrans_transaction_id
          ? String(r.midtrans_transaction_id)
          : undefined,
        midtrans_payment_type: r.midtrans_payment_type
          ? String(r.midtrans_payment_type)
          : undefined,
        completion_note: r.completion_note ? String(r.completion_note) : '',
        deliverable_url: r.deliverable_url ? String(r.deliverable_url) : '',
        completed_at: r.completed_at ? new Date(r.completed_at as string | Date) : null,
        items:
          typeof r.items === 'string'
            ? JSON.parse(r.items)
            : ((r.items as OrderRecord['items']) ?? []),
        total: Number(r.total),
        status: String(r.status) as OrderRecord['status'],
        created_at: new Date(r.created_at as string | Date),
      }));

      const messages = (msgRows as Record<string, unknown>[]).map((r) => ({
        id: Number(r.id),
        order_reference: String(r.order_reference),
        sender_role: (String(r.sender_role) === 'admin' ? 'admin' : 'client') as
          | 'admin'
          | 'client',
        sender_name: String(r.sender_name),
        message: String(r.message),
        created_at: new Date(r.created_at as string | Date),
      }));

      const consultations = (consultRows as Record<string, unknown>[]).map((r) => ({
        id: Number(r.id),
        reference: String(r.reference),
        name: String(r.name),
        email: String(r.email),
        service: String(r.service),
        budget: String(r.budget),
        brief: String(r.brief),
        status: String(r.status) as ConsultationRecord['status'],
        created_at: new Date(r.created_at as string | Date),
      }));

      const users = (userRows as Record<string, unknown>[]).map((r) => ({
        id: Number(r.id),
        username: String(r.username),
        first_name: String(r.first_name ?? ''),
        last_name: String(r.last_name ?? ''),
        email: String(r.email ?? ''),
        passwordHash: String(r.password_hash),
        is_staff: Boolean(r.is_staff),
        phone: String(r.phone ?? ''),
        created_at: new Date(r.created_at as string | Date),
        updated_at: new Date(r.updated_at as string | Date),
      }));

      const services = (serviceRows as Record<string, unknown>[]).map((r) => ({
        id: Number(r.id),
        code: String(r.code ?? ''),
        icon: String(r.icon ?? '✳'),
        title: String(r.title ?? ''),
        description: String(r.description ?? ''),
        theme: (String(r.theme) === 'lime' ? 'lime' : 'default') as 'default' | 'lime',
        created_at: new Date(r.created_at as string | Date),
      }));

      const packages = (packageRows as Record<string, unknown>[]).map((r) => ({
        id: Number(r.id),
        code: String(r.code ?? ''),
        symbol: String(r.symbol ?? '✳'),
        name: String(r.name ?? ''),
        description: String(r.description ?? ''),
        price: Number(r.price ?? 0),
        unit: String(r.unit ?? '/ proyek'),
        features:
          typeof r.features === 'string'
            ? JSON.parse(r.features)
            : Array.isArray(r.features)
              ? (r.features as string[])
              : [],
        is_featured: Boolean(r.is_featured),
        created_at: new Date(r.created_at as string | Date),
      }));

      const articles = (articleRows as Record<string, unknown>[]).map((r) => ({
        id: Number(r.id),
        slug: String(r.slug ?? ''),
        title: String(r.title ?? ''),
        category: String(r.category ?? 'Branding'),
        excerpt: String(r.excerpt ?? ''),
        content: String(r.content ?? ''),
        author: String(r.author ?? 'Tim Socialyze'),
        read_time: String(r.read_time ?? '4 menit baca'),
        cover_image: String(r.cover_image ?? ''),
        is_published: Boolean(r.is_published),
        created_at: new Date(r.created_at as string | Date),
      }));

      return { orders, messages, consultations, users, services, packages, articles };
    } catch (err) {
      console.error('[MySQL] Failed loading initial state:', (err as Error).message);
      return null;
    }
  }

  loadLocalSnapshot(): PersistedSnapshot | null {
    try {
      if (!fs.existsSync(DATA_FILE)) return null;
      const raw = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8')) as PersistedSnapshot;
      return {
        ...raw,
        orders: (raw.orders ?? []).map((o) => ({
          ...o,
          user_id: typeof o.user_id === 'number' ? o.user_id : null,
          payment_status: o.payment_status ?? 'Menunggu Pembayaran',
          completion_note: o.completion_note ?? '',
          deliverable_url: o.deliverable_url ?? '',
          completed_at: o.completed_at ? new Date(o.completed_at) : null,
          history: Array.isArray(o.history)
            ? o.history.map((h) => ({ ...h, created_at: new Date(h.created_at) }))
            : [],
          created_at: new Date(o.created_at),
        })),
        messages: (raw.messages ?? []).map((m) => ({
          ...m,
          created_at: new Date(m.created_at),
        })),
        consultations: (raw.consultations ?? []).map((c) => ({
          ...c,
          created_at: new Date(c.created_at),
        })),
        users: (raw.users ?? []).map((u) => ({
          ...u,
          created_at: new Date(u.created_at),
          updated_at: new Date(u.updated_at),
        })),
        services: raw.services
          ? raw.services.map((s) => ({
              ...s,
              created_at: new Date(s.created_at),
            }))
          : undefined,
        packages: raw.packages
          ? raw.packages.map((p) => ({
              ...p,
              created_at: new Date(p.created_at),
            }))
          : undefined,
        articles: raw.articles
          ? raw.articles.map((a) => ({
              ...a,
              created_at: new Date(a.created_at),
            }))
          : undefined,
        faqs: raw.faqs
          ? raw.faqs.map((f) => ({
              ...f,
              created_at: new Date(f.created_at),
              updated_at: new Date(f.updated_at || f.created_at),
            }))
          : undefined,
        portfolio: raw.portfolio
          ? raw.portfolio.map((p) => ({
              ...p,
              created_at: new Date(p.created_at),
            }))
          : undefined,
        about: raw.about
          ? {
              ...raw.about,
              updated_at: new Date(raw.about.updated_at),
            }
          : undefined,
        deliverables: raw.deliverables
          ? raw.deliverables.map((d) => ({
              ...d,
              created_at: new Date(d.created_at),
              updated_at: new Date(d.updated_at || d.created_at),
              files: Array.isArray(d.files)
                ? d.files.map((file) => ({
                    ...file,
                    uploaded_at: new Date(file.uploaded_at),
                  }))
                : [],
            }))
          : undefined,
      };
    } catch {
      return null;
    }
  }

  saveLocalSnapshot(snapshot: PersistedSnapshot): void {
    try {
      fs.mkdirSync(DATA_DIR, { recursive: true });
      const tmp = `${DATA_FILE}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(snapshot, null, 2), 'utf8');
      fs.renameSync(tmp, DATA_FILE);
    } catch {
      // Ignore write failures in read-only environments
    }
  }
}

export const mysqlSync = new MySqlSyncLayer();
