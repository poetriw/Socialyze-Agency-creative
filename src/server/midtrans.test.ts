import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeMidtransSignature,
  verifyMidtransSignature,
  mapMidtransTransactionStatus,
  buildMidtransSnapPayload,
  buildMidtransCoreChargePayload,
  buildMidtransRequestHeaders,
  getMidtransConfig,
  isMidtransConfigured,
  hasMidtransKeyEnvMismatch,
  isAllowedMidtransQrUrl,
} from './midtrans';
import type { OrderRecord } from './store';

test('verifyMidtransSignature validates genuine SHA-512 signature and rejects tampered input', () => {
  const serverKey = 'SB-Mid-server-test-secret-123';
  const sig = computeMidtransSignature('SOC-1234ABCD', '200', '750000.00', serverKey);

  assert.equal(
    verifyMidtransSignature('SOC-1234ABCD', '200', '750000.00', serverKey, sig),
    true
  );
  assert.equal(
    verifyMidtransSignature('SOC-1234ABCD', '200', '100.00', serverKey, sig),
    false
  );
  assert.equal(
    verifyMidtransSignature('SOC-1234ABCD', '200', '750000.00', 'wrong-key', sig),
    false
  );
  assert.equal(
    verifyMidtransSignature('SOC-1234ABCD', '200', '750000.00', serverKey, 'invalid'),
    false
  );
});

test('mapMidtransTransactionStatus maps all Midtrans states accurately', () => {
  assert.deepEqual(mapMidtransTransactionStatus('settlement'), {
    paymentStatus: 'Lunas',
    orderStatus: 'Sedang ditinjau',
  });
  assert.deepEqual(mapMidtransTransactionStatus('capture', 'accept'), {
    paymentStatus: 'Lunas',
    orderStatus: 'Sedang ditinjau',
  });
  assert.deepEqual(mapMidtransTransactionStatus('capture', 'challenge'), {
    paymentStatus: 'Pending',
    orderStatus: 'Menunggu konfirmasi',
  });
  assert.deepEqual(mapMidtransTransactionStatus('pending'), {
    paymentStatus: 'Pending',
    orderStatus: 'Menunggu konfirmasi',
  });
  assert.deepEqual(mapMidtransTransactionStatus('expire'), {
    paymentStatus: 'Kadaluarsa',
    orderStatus: 'Dibatalkan',
  });
  assert.deepEqual(mapMidtransTransactionStatus('cancel'), {
    paymentStatus: 'Dibatalkan',
    orderStatus: 'Dibatalkan',
  });
  assert.deepEqual(mapMidtransTransactionStatus('deny'), {
    paymentStatus: 'Gagal',
    orderStatus: 'Dibatalkan',
  });
});

test('buildMidtransSnapPayload groups duplicate packages and keeps gross_amount consistent', () => {
  const sampleOrder: OrderRecord = {
    id: 1,
    reference: 'SOC-AABB1122',
    name: 'Rina Putri',
    email: 'rina@brand.id',
    phone: '08123456789',
    notes: 'Test',
    payment_method: 'Midtrans (QRIS / VA / E-Wallet)',
    payment_status: 'Menunggu Pembayaran',
    items: [
      { name: 'Brand Starter', price: 750000 },
      { name: 'Brand Starter', price: 750000 },
      { name: 'Social Boost', price: 1500000 },
    ],
    total: 3000000,
    status: 'Menunggu konfirmasi',
    created_at: new Date(),
  };

  const payload = buildMidtransSnapPayload(sampleOrder, 'https://socialyze.example.com');
  assert.equal(payload.transaction_details.order_id, 'SOC-AABB1122');
  assert.equal(payload.transaction_details.gross_amount, 3000000);
  assert.equal(payload.item_details.length, 2);
  assert.equal(payload.item_details[0].quantity, 2);
  assert.equal(payload.item_details[1].quantity, 1);
  const sum = payload.item_details.reduce((acc, i) => acc + i.price * i.quantity, 0);
  assert.equal(sum, payload.transaction_details.gross_amount);
});

test('isMidtransConfigured rejects empty, placeholder, or invalid keys', () => {
  assert.equal(
    isMidtransConfigured({
      serverKey: 'MY_MIDTRANS_SERVER_KEY',
      clientKey: 'MY_MIDTRANS_CLIENT_KEY',
      isProduction: false,
      appUrl: 'http://localhost:3000',
    }),
    false
  );
  assert.equal(
    isMidtransConfigured({
      serverKey: 'socialyze',
      clientKey: 'socialyze',
      isProduction: false,
      appUrl: 'http://localhost:3000',
    }),
    false
  );
  assert.equal(
    isMidtransConfigured({
      serverKey: 'SB-Mid-server-abc123',
      clientKey: 'SB-Mid-client-xyz789',
      isProduction: false,
      appUrl: 'http://localhost:3000',
    }),
    true
  );
  assert.equal(
    isMidtransConfigured({
      serverKey: 'Mid-server-prod~123_XYZ-99',
      clientKey: 'Mid-client-prod789',
      isProduction: true,
      appUrl: 'https://socialyze.id',
    }),
    true
  );
});

test('getMidtransConfig auto-detects Production vs Sandbox from Midtrans key prefixes', () => {
  const prodCfg = getMidtransConfig({
    MIDTRANS_SERVER_KEY: 'Mid-server-prod~1234',
    MIDTRANS_CLIENT_KEY: 'Mid-client-prod5678',
  });
  assert.equal(prodCfg.isProduction, true);

  const sbxCfg = getMidtransConfig({
    MIDTRANS_SERVER_KEY: 'SB-Mid-server-sbx1234',
    MIDTRANS_CLIENT_KEY: 'SB-Mid-client-sbx5678',
  });
  assert.equal(sbxCfg.isProduction, false);
});

test('hasMidtransKeyEnvMismatch detects mixed Sandbox server key and Production client key', () => {
  assert.equal(
    hasMidtransKeyEnvMismatch({
      serverKey: 'SB-Mid-server-sbx1234',
      clientKey: 'Mid-client-prod5678',
      isProduction: false,
      appUrl: 'http://localhost:3000',
    }),
    true
  );
  assert.equal(
    hasMidtransKeyEnvMismatch({
      serverKey: 'SB-Mid-server-sbx1234',
      clientKey: 'SB-Mid-client-sbx5678',
      isProduction: false,
      appUrl: 'http://localhost:3000',
    }),
    false
  );
});

test('buildMidtransCoreChargePayload builds valid QRIS and BCA VA payloads', () => {
  const sampleOrder: OrderRecord = {
    id: 2,
    reference: 'SOC-QRIS0001',
    name: 'Budi Santoso',
    email: 'budi@brand.id',
    phone: '081234567890',
    notes: '',
    payment_method: 'Midtrans (QRIS / VA / E-Wallet)',
    payment_status: 'Menunggu Pembayaran',
    items: [{ name: 'Brand Starter', price: 950000 }],
    total: 950000,
    status: 'Menunggu konfirmasi',
    created_at: new Date(),
  };

  const qris = buildMidtransCoreChargePayload(sampleOrder, 'qris');
  assert.equal(qris.payment_type, 'qris');
  assert.deepEqual(qris.qris, { acquirer: 'gopay' });

  const bca = buildMidtransCoreChargePayload(sampleOrder, 'bank_transfer_bca');
  assert.equal(bca.payment_type, 'bank_transfer');
  assert.deepEqual(bca.bank_transfer, { bank: 'bca' });
});

test('isAllowedMidtransQrUrl strictly allows only official Midtrans HTTPS hosts', () => {
  assert.equal(
    isAllowedMidtransQrUrl('https://api.midtrans.com/v2/qris/abc/qr-code'),
    true
  );
  assert.equal(
    isAllowedMidtransQrUrl('https://api.sandbox.midtrans.com/v2/qris/abc/qr-code'),
    true
  );
  assert.equal(
    isAllowedMidtransQrUrl('https://evil.example.com/qr-code'),
    false
  );
  assert.equal(
    isAllowedMidtransQrUrl('javascript:alert(1)'),
    false
  );
});

test('buildMidtransRequestHeaders attaches X-Append-Notification for public HTTPS APP_URL only', () => {
  const prodHeaders = buildMidtransRequestHeaders({
    serverKey: 'Mid-server-prod~1234',
    clientKey: 'Mid-client-prod5678',
    isProduction: true,
    appUrl: 'https://socialyze.example.com/',
  });
  assert.equal(
    prodHeaders['X-Append-Notification'],
    'https://socialyze.example.com/api/midtrans/notification/'
  );

  const localHeaders = buildMidtransRequestHeaders({
    serverKey: 'SB-Mid-server-sbx1234',
    clientKey: 'SB-Mid-client-sbx5678',
    isProduction: false,
    appUrl: 'http://localhost:3000',
  });
  assert.equal(localHeaders['X-Append-Notification'], undefined);
});

test('getMidtransConfig uses live requestOrigin when valid and buildMidtransSnapPayload attaches QRIS enabled_payments and callbacks', () => {
  const cfg = getMidtransConfig(
    {
      MIDTRANS_SERVER_KEY: 'SB-Mid-server-sbx1234',
      MIDTRANS_CLIENT_KEY: 'SB-Mid-client-sbx5678',
      APP_URL: 'http://localhost:3000',
    },
    'https://socialyze-creative-agency.vercel.app'
  );
  assert.equal(cfg.appUrl, 'https://socialyze-creative-agency.vercel.app');

  const sampleOrder: OrderRecord = {
    id: 3,
    reference: 'SOC-QRIS9999',
    name: 'Nadia Kusuma',
    email: 'nadia@brand.id',
    phone: '081299998888',
    notes: '',
    payment_method: 'Midtrans (QRIS / VA / E-Wallet)',
    payment_status: 'Menunggu Pembayaran',
    items: [{ name: 'Paket Silver Sosial Media', price: 1600000 }],
    total: 1600000,
    status: 'Menunggu konfirmasi',
    created_at: new Date(),
  };

  const payload = buildMidtransSnapPayload(sampleOrder, cfg.appUrl, ['gopay']);
  assert.deepEqual(payload.enabled_payments, ['gopay']);
  assert.equal(
    payload.callbacks.finish,
    'https://socialyze-creative-agency.vercel.app/?payment=finish&order_id=SOC-QRIS9999'
  );
  assert.equal(payload.gopay.enable_callback, true);
  assert.equal(payload.gopay.callback_url, payload.callbacks.finish);
});
