import crypto from 'node:crypto';
import type { OrderRecord, OrderStatus } from './store.js';

export type PaymentStatus =
  | 'Menunggu Pembayaran'
  | 'Pending'
  | 'Lunas'
  | 'Gagal'
  | 'Kadaluarsa'
  | 'Dibatalkan';

export interface MidtransConfig {
  serverKey: string;
  clientKey: string;
  isProduction: boolean;
  appUrl: string;
}

export function getMidtransConfig(
  env: NodeJS.ProcessEnv = process.env,
  requestOrigin?: string
): MidtransConfig {
  const serverKey = (env.MIDTRANS_SERVER_KEY ?? '').trim();
  const clientKey = (env.MIDTRANS_CLIENT_KEY ?? '').trim();
  const explicitProd = (env.MIDTRANS_IS_PRODUCTION ?? '').trim().toLowerCase();
  const isSandboxKey = /^SB-Mid-/i.test(serverKey) || /^SB-Mid-/i.test(clientKey);
  const isProductionKey = /^Mid-server-/i.test(serverKey) && /^Mid-client-/i.test(clientKey);
  const isProduction =
    explicitProd === 'true'
      ? !isSandboxKey
      : isProductionKey && !isSandboxKey;
  const envAppUrl = (env.APP_URL ?? '').trim().replace(/\/+$/, '');
  const cleanOrigin = (requestOrigin ?? '').trim().replace(/\/+$/, '');
  const isValidOrigin = /^https?:\/\/[a-z0-9.-]+(?::\d+)?$/i.test(cleanOrigin);
  const appUrl = isValidOrigin
    ? cleanOrigin
    : envAppUrl || 'http://localhost:3000';
  return { serverKey, clientKey, isProduction, appUrl };
}

export function isMidtransConfigured(config: MidtransConfig = getMidtransConfig()): boolean {
  const validServerKey = /^(SB-)?Mid-server-\S{4,}$/i.test(config.serverKey);
  const validClientKey = /^(SB-)?Mid-client-\S{4,}$/i.test(config.clientKey);
  return validServerKey && validClientKey;
}

export function hasMidtransKeyEnvMismatch(config: MidtransConfig = getMidtransConfig()): boolean {
  if (!isMidtransConfigured(config)) return false;
  const serverIsSandbox = /^SB-Mid-/i.test(config.serverKey);
  const clientIsSandbox = /^SB-Mid-/i.test(config.clientKey);
  return serverIsSandbox !== clientIsSandbox;
}

export function getMidtransEndpoints(isProduction: boolean) {
  return isProduction
    ? {
        snapApiUrl: 'https://app.midtrans.com/snap/v1/transactions',
        snapScriptUrl: 'https://app.midtrans.com/snap/snap.js',
        coreApiBase: 'https://api.midtrans.com/v2',
      }
    : {
        snapApiUrl: 'https://app.sandbox.midtrans.com/snap/v1/transactions',
        snapScriptUrl: 'https://app.sandbox.midtrans.com/snap/snap.js',
        coreApiBase: 'https://api.sandbox.midtrans.com/v2',
      };
}

export function computeMidtransSignature(
  orderId: string,
  statusCode: string,
  grossAmount: string,
  serverKey: string
): string {
  return crypto
    .createHash('sha512')
    .update(`${orderId}${statusCode}${grossAmount}${serverKey}`)
    .digest('hex');
}

export function verifyMidtransSignature(
  orderId: string,
  statusCode: string,
  grossAmount: string,
  serverKey: string,
  signatureKey: string
): boolean {
  if (!orderId || !statusCode || !grossAmount || !serverKey || !signatureKey) {
    return false;
  }
  const expected = computeMidtransSignature(orderId, statusCode, grossAmount, serverKey);
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(String(signatureKey).trim().toLowerCase(), 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export function mapMidtransTransactionStatus(
  transactionStatus: string,
  fraudStatus?: string
): { paymentStatus: PaymentStatus; orderStatus: OrderStatus } {
  const tx = String(transactionStatus ?? '').toLowerCase();
  const fraud = String(fraudStatus ?? '').toLowerCase();

  if (tx === 'capture') {
    if (fraud === 'challenge') {
      return { paymentStatus: 'Pending', orderStatus: 'Menunggu konfirmasi' };
    }
    if (fraud === 'deny') {
      return { paymentStatus: 'Gagal', orderStatus: 'Dibatalkan' };
    }
    return { paymentStatus: 'Lunas', orderStatus: 'Sedang ditinjau' };
  }

  if (tx === 'settlement') {
    return { paymentStatus: 'Lunas', orderStatus: 'Sedang ditinjau' };
  }

  if (tx === 'pending') {
    return { paymentStatus: 'Pending', orderStatus: 'Menunggu konfirmasi' };
  }

  if (tx === 'expire') {
    return { paymentStatus: 'Kadaluarsa', orderStatus: 'Dibatalkan' };
  }

  if (tx === 'cancel') {
    return { paymentStatus: 'Dibatalkan', orderStatus: 'Dibatalkan' };
  }

  if (tx === 'deny' || tx === 'failure') {
    return { paymentStatus: 'Gagal', orderStatus: 'Dibatalkan' };
  }

  return { paymentStatus: 'Menunggu Pembayaran', orderStatus: 'Menunggu konfirmasi' };
}

export interface MidtransSnapPayload {
  transaction_details: {
    order_id: string;
    gross_amount: number;
  };
  item_details: Array<{
    id: string;
    price: number;
    quantity: number;
    name: string;
  }>;
  customer_details: {
    first_name: string;
    last_name: string;
    email: string;
    phone: string;
  };
  gopay: {
    enable_callback: boolean;
    callback_url: string;
  };
  callbacks: {
    finish: string;
    error: string;
    pending: string;
  };
  enabled_payments?: string[];
}

export function buildMidtransSnapPayload(
  order: OrderRecord,
  appUrl: string,
  enabledPayments?: string[]
): MidtransSnapPayload {
  const nameParts = order.name.trim().split(/\s+/);
  const firstName = nameParts[0] || order.name;
  const lastName = nameParts.slice(1).join(' ');

  // Aggregate identical items cleanly for Midtrans item_details
  const grouped = new Map<string, { name: string; price: number; quantity: number }>();
  for (const item of order.items) {
    const existing = grouped.get(item.name);
    if (existing) {
      existing.quantity += 1;
    } else {
      grouped.set(item.name, { name: item.name, price: item.price, quantity: 1 });
    }
  }

  const itemDetails = [...grouped.values()].map((item, idx) => ({
    id: `PKG-${idx + 1}`,
    price: item.price,
    quantity: item.quantity,
    name: item.name.slice(0, 50),
  }));

  const cleanAppUrl = appUrl.replace(/\/+$/, '');
  const finishUrl = `${cleanAppUrl}/?payment=finish&order_id=${encodeURIComponent(order.reference)}`;

  const payload: MidtransSnapPayload = {
    transaction_details: {
      order_id: order.reference,
      gross_amount: order.total,
    },
    item_details: itemDetails,
    customer_details: {
      first_name: firstName.slice(0, 60),
      last_name: lastName.slice(0, 60),
      email: order.email,
      phone: order.phone,
    },
    gopay: {
      enable_callback: true,
      callback_url: finishUrl,
    },
    callbacks: {
      finish: finishUrl,
      error: `${cleanAppUrl}/?payment=error&order_id=${encodeURIComponent(order.reference)}`,
      pending: `${cleanAppUrl}/?payment=pending&order_id=${encodeURIComponent(order.reference)}`,
    },
  };

  if (Array.isArray(enabledPayments) && enabledPayments.length > 0) {
    payload.enabled_payments = enabledPayments;
  }

  return payload;
}

export function buildMidtransRequestHeaders(config: MidtransConfig): Record<string, string> {
  const headers: Record<string, string> = {
    Accept: 'application/json',
    'Content-Type': 'application/json',
    'User-Agent': 'Socialyze-Web/1.0',
    Authorization: `Basic ${Buffer.from(`${config.serverKey}:`).toString('base64')}`,
  };
  const appUrl = (config.appUrl ?? '').trim().replace(/\/+$/, '');
  if (/^https:\/\/(?!localhost\b|127\.0\.0\.1\b)/i.test(appUrl)) {
    headers['X-Append-Notification'] = `${appUrl}/api/midtrans/notification/`;
  }
  return headers;
}

export async function createMidtransSnapTransaction(
  order: OrderRecord,
  config: MidtransConfig = getMidtransConfig()
): Promise<
  | { ok: true; token: string; redirectUrl: string }
  | { ok: false; error: string }
> {
  if (!isMidtransConfigured(config)) {
    return { ok: false, error: 'Midtrans belum dikonfigurasi.' };
  }

  const { snapApiUrl } = getMidtransEndpoints(config.isProduction);
  const headers = buildMidtransRequestHeaders(config);

  const attemptSnap = async (enabledPayments?: string[]) => {
    const payload = buildMidtransSnapPayload(order, config.appUrl, enabledPayments);
    let response = await fetch(snapApiUrl, {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
    });

    // If Midtrans rejects optional notification override header, retry once with standard minimal headers
    if (response.status === 403 && headers['X-Append-Notification']) {
      response = await fetch(snapApiUrl, {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
          Authorization: headers.Authorization,
        },
        body: JSON.stringify(payload),
      });
    }

    const rawText = await response.text();
    let data: {
      token?: string;
      redirect_url?: string;
      error_messages?: string[];
      status_message?: string;
      message?: string;
      error?: string;
    } = {};
    try {
      data = JSON.parse(rawText);
    } catch {
      // Non-JSON response
    }

    return { response, rawText, data };
  };

  try {
    // Prioritize opening Snap directly on QRIS ('gopay' renders GoPay QRIS immediately without BCA VA menu),
    // with automatic fallback to 'other_qris' and then all enabled merchant payment methods.
    const channelAttempts: Array<string[] | undefined> = [
      ['gopay'],
      ['other_qris'],
      undefined,
    ];

    let lastError = 'Gagal membuat transaksi Midtrans.';
    for (const channels of channelAttempts) {
      const { response, rawText, data } = await attemptSnap(channels);
      if (response.ok && data.token) {
        return {
          ok: true,
          token: data.token,
          redirectUrl: data.redirect_url ?? '',
        };
      }

      const msg = Array.isArray(data.error_messages) && data.error_messages.length
        ? data.error_messages.join(', ')
        : data.status_message ||
          data.message ||
          data.error ||
          `Midtrans HTTP ${response.status}: ${rawText.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 220) || 'Gagal membuat transaksi Midtrans.'}`;
      lastError = `Midtrans HTTP ${response.status}: ${msg}`;

      // Only retry with fallback channels if Midtrans rejected the requested payment channel (HTTP 400)
      if (response.status !== 400) {
        console.error('Midtrans Snap API rejected request:', response.status, msg);
        return { ok: false, error: lastError };
      }
    }

    console.error('Midtrans Snap API rejected request:', lastError);
    return { ok: false, error: lastError };
  } catch (err) {
    console.error('Midtrans Snap API error:', err);
    return { ok: false, error: 'Tidak dapat terhubung ke layanan Midtrans.' };
  }
}

export interface MidtransCoreChargeResult {
  ok: true;
  transactionId: string;
  paymentType: string;
  transactionStatus: string;
  expiryTime?: string;
  qrCodeUrl?: string;
  qrString?: string;
  deeplinkUrl?: string;
  vaNumber?: string;
  vaBank?: string;
  billerCode?: string;
  billKey?: string;
}

export type MidtransCoreChannel =
  | 'qris'
  | 'gopay'
  | 'bank_transfer_bca'
  | 'bank_transfer_bni'
  | 'bank_transfer_bri'
  | 'bank_transfer_mandiri';

export function isAllowedMidtransQrUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return (
      parsed.protocol === 'https:' &&
      (parsed.hostname === 'api.midtrans.com' || parsed.hostname === 'api.sandbox.midtrans.com')
    );
  } catch {
    return false;
  }
}

export function buildMidtransCoreChargePayload(
  order: OrderRecord,
  channel: MidtransCoreChannel,
  orderIdOverride?: string
): Record<string, unknown> {
  const nameParts = order.name.trim().split(/\s+/);
  const firstName = nameParts[0] || order.name;
  const lastName = nameParts.slice(1).join(' ');

  const grouped = new Map<string, { name: string; price: number; quantity: number }>();
  for (const item of order.items) {
    const existing = grouped.get(item.name);
    if (existing) {
      existing.quantity += 1;
    } else {
      grouped.set(item.name, { name: item.name, price: item.price, quantity: 1 });
    }
  }

  const itemDetails = [...grouped.values()].map((item, idx) => ({
    id: `PKG-${idx + 1}`,
    price: item.price,
    quantity: item.quantity,
    name: item.name.slice(0, 50),
  }));

  const base: Record<string, unknown> = {
    transaction_details: {
      order_id: orderIdOverride || order.reference,
      gross_amount: order.total,
    },
    item_details: itemDetails,
    customer_details: {
      first_name: firstName.slice(0, 60),
      last_name: lastName.slice(0, 60),
      email: order.email,
      phone: order.phone,
    },
  };

  if (channel === 'qris') {
    return { ...base, payment_type: 'qris', qris: { acquirer: 'gopay' } };
  }
  if (channel === 'gopay') {
    return { ...base, payment_type: 'gopay' };
  }
  if (channel === 'bank_transfer_bca') {
    return { ...base, payment_type: 'bank_transfer', bank_transfer: { bank: 'bca' } };
  }
  if (channel === 'bank_transfer_bni') {
    return { ...base, payment_type: 'bank_transfer', bank_transfer: { bank: 'bni' } };
  }
  if (channel === 'bank_transfer_bri') {
    return { ...base, payment_type: 'bank_transfer', bank_transfer: { bank: 'bri' } };
  }
  // Mandiri Bill Payment (echannel)
  return {
    ...base,
    payment_type: 'echannel',
    echannel: {
      bill_info1: 'Pembayaran Socialyze:',
      bill_info2: order.reference.slice(0, 30),
    },
  };
}

export async function createMidtransCoreCharge(
  order: OrderRecord,
  channel: MidtransCoreChannel,
  config: MidtransConfig = getMidtransConfig(),
  orderIdOverride?: string
): Promise<MidtransCoreChargeResult | { ok: false; error: string }> {
  if (!isMidtransConfigured(config)) {
    return { ok: false, error: 'Midtrans belum dikonfigurasi.' };
  }

  const { coreApiBase } = getMidtransEndpoints(config.isProduction);
  const headers = buildMidtransRequestHeaders(config);
  const payload = buildMidtransCoreChargePayload(order, channel, orderIdOverride);

  try {
    let response = await fetch(`${coreApiBase}/charge`, {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
    });

    if (response.status === 403 && headers['X-Append-Notification']) {
      response = await fetch(`${coreApiBase}/charge`, {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
          Authorization: headers.Authorization,
        },
        body: JSON.stringify(payload),
      });
    }

    const rawText = await response.text();
    let data: {
      status_code?: string;
      status_message?: string;
      transaction_id?: string;
      payment_type?: string;
      transaction_status?: string;
      expiry_time?: string;
      qr_string?: string;
      actions?: Array<{ name?: string; url?: string }>;
      va_numbers?: Array<{ bank?: string; va_number?: string }>;
      permata_va_number?: string;
      biller_code?: string;
      bill_key?: string;
      validation_messages?: string[];
      error_messages?: string[];
    } = {};
    try {
      data = JSON.parse(rawText);
    } catch {
      // Non-JSON response
    }

    const codeNum = Number(data.status_code ?? response.status);
    if (!response.ok || (codeNum >= 400 && !data.transaction_id)) {
      const msg =
        (Array.isArray(data.validation_messages) && data.validation_messages.join(', ')) ||
        (Array.isArray(data.error_messages) && data.error_messages.join(', ')) ||
        data.status_message ||
        `Midtrans Core HTTP ${response.status}: ${rawText.slice(0, 180)}`;
      console.error('Midtrans Core API rejected charge:', response.status, msg);
      return { ok: false, error: msg };
    }

    const actions = Array.isArray(data.actions) ? data.actions : [];
    const rawQrUrl = actions.find((a) => a.name === 'generate-qr-code' || a.name === 'generate-qr-code-v2')?.url ?? '';
    const qrCodeUrl = rawQrUrl && isAllowedMidtransQrUrl(rawQrUrl) ? rawQrUrl : undefined;
    const deeplinkUrl = actions.find((a) => a.name === 'deeplink-redirect')?.url;
    const firstVa = Array.isArray(data.va_numbers) && data.va_numbers.length ? data.va_numbers[0] : undefined;

    return {
      ok: true,
      transactionId: data.transaction_id ?? '',
      paymentType: data.payment_type ?? channel,
      transactionStatus: data.transaction_status ?? 'pending',
      expiryTime: data.expiry_time,
      qrCodeUrl,
      qrString: data.qr_string,
      deeplinkUrl,
      vaNumber: firstVa?.va_number ?? data.permata_va_number,
      vaBank: firstVa?.bank ? firstVa.bank.toUpperCase() : data.permata_va_number ? 'PERMATA' : undefined,
      billerCode: data.biller_code,
      billKey: data.bill_key,
    };
  } catch (err) {
    console.error('Midtrans Core API error:', err);
    return { ok: false, error: 'Tidak dapat terhubung ke layanan Core API Midtrans.' };
  }
}

export async function diagnoseMidtransConnection(
  config: MidtransConfig = getMidtransConfig()
): Promise<{
  configured: boolean;
  isProduction: boolean;
  serverKeyPrefix: string;
  clientKeyPrefix: string;
  serverKeyLength: number;
  clientKeyLength: number;
  appUrl: string;
  productionStatus?: { httpStatus: number; statusCode?: string; statusMessage?: string };
  sandboxStatus?: { httpStatus: number; statusCode?: string; statusMessage?: string };
  snapProbe?: { httpStatus: number; serverHeader?: string; bodySnippet?: string };
  coreChargeProbe?: { httpStatus: number; statusCode?: string; statusMessage?: string; bodySnippet?: string };
}> {
  const configured = isMidtransConfigured(config);
  const result: {
    configured: boolean;
    isProduction: boolean;
    serverKeyPrefix: string;
    clientKeyPrefix: string;
    serverKeyLength: number;
    clientKeyLength: number;
    appUrl: string;
    productionStatus?: { httpStatus: number; statusCode?: string; statusMessage?: string };
    sandboxStatus?: { httpStatus: number; statusCode?: string; statusMessage?: string };
    snapProbe?: { httpStatus: number; serverHeader?: string; bodySnippet?: string };
    coreChargeProbe?: { httpStatus: number; statusCode?: string; statusMessage?: string; bodySnippet?: string };
  } = {
    configured,
    isProduction: config.isProduction,
    serverKeyPrefix: config.serverKey.slice(0, 14),
    clientKeyPrefix: config.clientKey.slice(0, 14),
    serverKeyLength: config.serverKey.length,
    clientKeyLength: config.clientKey.length,
    appUrl: config.appUrl,
  };
  if (!configured) return result;

  const authHeader = `Basic ${Buffer.from(`${config.serverKey}:`).toString('base64')}`;
  const endpoints = getMidtransEndpoints(config.isProduction);

  const probeStatus = async (base: string) => {
    try {
      const resp = await fetch(`${base}/SOCIALYZE-KEY-CHECK-000/status`, {
        method: 'GET',
        headers: { Accept: 'application/json', Authorization: authHeader },
      });
      const data = (await resp.json().catch(() => ({}))) as {
        status_code?: string;
        status_message?: string;
      };
      return {
        httpStatus: resp.status,
        statusCode: data.status_code,
        statusMessage: data.status_message,
      };
    } catch (err) {
      return {
        httpStatus: 0,
        statusMessage: err instanceof Error ? err.message : 'Network error',
      };
    }
  };

  const probeSnap = async () => {
    try {
      const resp = await fetch(endpoints.snapApiUrl, {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
          'User-Agent': 'midtransclient-nodejs-1.4.2',
          Authorization: authHeader,
        },
        body: JSON.stringify({
          transaction_details: { order_id: 'SOC-PROBE-0', gross_amount: 0 },
        }),
      });
      const text = await resp.text();
      const safeHeaders: Record<string, string> = {};
      resp.headers.forEach((v, k) => {
        if (!/cookie|auth|token|key/i.test(k)) {
          safeHeaders[k] = v;
        }
      });
      return {
        httpStatus: resp.status,
        serverHeader: resp.headers.get('server') ?? undefined,
        headers: safeHeaders,
        bodySnippet: text.slice(0, 220),
      };
    } catch (err) {
      return {
        httpStatus: 0,
        bodySnippet: err instanceof Error ? err.message : 'Network error',
      };
    }
  };

  const probeCoreCharge = async () => {
    try {
      const resp = await fetch(`${endpoints.coreApiBase}/charge`, {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
          'User-Agent': 'midtransclient-nodejs-1.4.2',
          Authorization: authHeader,
        },
        body: JSON.stringify({
          payment_type: 'qris',
          transaction_details: { order_id: 'SOC-PROBE-0', gross_amount: 0 },
        }),
      });
      const text = await resp.text();
      let data: { status_code?: string; status_message?: string } = {};
      try {
        data = JSON.parse(text);
      } catch {
        // non-json
      }
      return {
        httpStatus: resp.status,
        statusCode: data.status_code,
        statusMessage: data.status_message,
        bodySnippet: text.slice(0, 220),
      };
    } catch (err) {
      return {
        httpStatus: 0,
        bodySnippet: err instanceof Error ? err.message : 'Network error',
      };
    }
  };

  const probePaymentLink = async () => {
    const base = config.isProduction
      ? 'https://api.midtrans.com/v1/payment-links'
      : 'https://api.sandbox.midtrans.com/v1/payment-links';
    try {
      const resp = await fetch(base, {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
          Authorization: authHeader,
        },
        body: JSON.stringify({
          transaction_details: { order_id: 'SOC-PROBE-0', gross_amount: 0 },
        }),
      });
      const text = await resp.text();
      return {
        httpStatus: resp.status,
        bodySnippet: text.slice(0, 220),
      };
    } catch (err) {
      return {
        httpStatus: 0,
        bodySnippet: err instanceof Error ? err.message : 'Network error',
      };
    }
  };

  const [prod, sbx, snapProbe, coreChargeProbe, paymentLinkProbe] = await Promise.all([
    probeStatus('https://api.midtrans.com/v2'),
    probeStatus('https://api.sandbox.midtrans.com/v2'),
    probeSnap(),
    probeCoreCharge(),
    probePaymentLink(),
  ]);
  result.productionStatus = prod;
  result.sandboxStatus = sbx;
  result.snapProbe = snapProbe;
  result.coreChargeProbe = coreChargeProbe;
  (result as Record<string, unknown>).paymentLinkProbe = paymentLinkProbe;
  return result;
}

export async function fetchMidtransTransactionStatus(
  orderReference: string,
  config: MidtransConfig = getMidtransConfig()
): Promise<
  | {
      ok: true;
      transactionStatus: string;
      fraudStatus?: string;
      paymentType?: string;
      transactionId?: string;
    }
  | { ok: false; error: string }
> {
  if (!isMidtransConfigured(config)) {
    return { ok: false, error: 'Midtrans belum dikonfigurasi.' };
  }

  const { coreApiBase } = getMidtransEndpoints(config.isProduction);
  const authHeader = `Basic ${Buffer.from(`${config.serverKey}:`).toString('base64')}`;

  try {
    const response = await fetch(
      `${coreApiBase}/${encodeURIComponent(orderReference)}/status`,
      {
        method: 'GET',
        headers: {
          Accept: 'application/json',
          Authorization: authHeader,
        },
      }
    );

    const data = (await response.json().catch(() => ({}))) as {
      status_code?: string;
      transaction_status?: string;
      fraud_status?: string;
      payment_type?: string;
      transaction_id?: string;
      status_message?: string;
    };

    if (!response.ok || !data.transaction_status) {
      return { ok: false, error: data.status_message || 'Status transaksi belum tersedia.' };
    }

    return {
      ok: true,
      transactionStatus: data.transaction_status,
      fraudStatus: data.fraud_status,
      paymentType: data.payment_type,
      transactionId: data.transaction_id,
    };
  } catch (err) {
    console.error('Midtrans Status API error:', err);
    return { ok: false, error: 'Gagal memeriksa status transaksi Midtrans.' };
  }
}
