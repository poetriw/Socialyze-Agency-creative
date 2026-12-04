/* SOCIALYZE — frontend connected to Django API. Cart is local; orders and consultations are saved in MySQL. */
const CONFIG = {
  instagramUrl: "https://www.instagram.com/USERNAME_KAMU/",
};
const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
const rupiah = amount => new Intl.NumberFormat("id-ID", { style: "currency", currency: "IDR", maximumFractionDigits: 0 }).format(amount);
const CART_KEY = "socialyze_cart_v1";
const LAST_ORDER_KEY = "socialyze_last_order_v1";
let cart = JSON.parse(localStorage.getItem(CART_KEY) || "[]");

function saveLastOrder(reference, email) {
  try {
    const prev = JSON.parse(localStorage.getItem(LAST_ORDER_KEY) || "null") || {};
    localStorage.setItem(LAST_ORDER_KEY, JSON.stringify({
      reference: String(reference || prev.reference || "").trim().toUpperCase(),
      email: String(email || prev.email || "").trim(),
    }));
  } catch {}
}
function getLastOrder() {
  try {
    return JSON.parse(localStorage.getItem(LAST_ORDER_KEY) || "null");
  } catch {
    return null;
  }
}
function isSafeHttpUrl(raw) {
  if (!raw || typeof raw !== "string") return false;
  try {
    const parsed = new URL(raw.trim());
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

const quickAddTemplateHtml = $("#summaryItems")?.innerHTML || "";

function setCheckoutError(msg) {
  const errEl = $("#checkoutInlineError");
  if (!errEl) return;
  errEl.textContent = msg || "";
  errEl.hidden = !msg;
}

function getGroupedCart() {
  const map = new Map();
  cart.forEach(item => {
    const key = String(item.name || "");
    const price = Number(item.price || 0);
    if (!map.has(key)) {
      map.set(key, { name: key, price, qty: 0 });
    }
    map.get(key).qty += 1;
  });
  return [...map.values()];
}

function saveCart() { localStorage.setItem(CART_KEY, JSON.stringify(cart)); renderCart(); }
function renderCart() {
  const grouped = getGroupedCart();
  const total = cart.reduce((sum, item) => sum + Number(item.price || 0), 0);

  const cartCount = $("#cartCount");
  if (cartCount) cartCount.textContent = cart.length;
  const cartText = $("#cartText");
  if (cartText) {
    cartText.textContent = grouped.length
      ? grouped.map(item => (item.qty > 1 ? `${item.name} ×${item.qty}` : item.name)).join(", ")
      : "Belum ada paket dipilih";
  }
  const cartTotal = $("#cartTotal");
  if (cartTotal) cartTotal.textContent = rupiah(total);
  const cartItems = $("#cartItems");
  if (cartItems) {
    cartItems.innerHTML = grouped.length
      ? grouped.map(item => `
          <div class="cart-item">
            <span>
              <b>${escapeHtml(item.name)}${item.qty > 1 ? ` ×${item.qty}` : ""}</b>
              <small>${rupiah(item.price * item.qty)}</small>
            </span>
            <button type="button" class="cart-remove" data-qty-dec="${escapeHtml(item.name)}" aria-label="Kurangi ${escapeHtml(item.name)}">Hapus</button>
          </div>
        `).join("")
      : '<p class="cart-empty">Keranjang masih kosong. Pilih paket di atas untuk memulai.</p>';
  }

  const metaLine = $("#cartMetaLine");
  if (metaLine) {
    metaLine.textContent = `${cart.length} paket dipilih · ${rupiah(total)}`;
  }
  const clearBtnModal = $("#clearCartModal");
  if (clearBtnModal) clearBtnModal.hidden = cart.length === 0;

  const summaryItems = $("#summaryItems");
  if (summaryItems) {
    if (grouped.length) {
      summaryItems.innerHTML = grouped.map(item => `
        <div class="order-item-row">
          <div class="order-item-info">
            <strong>${escapeHtml(item.name)}</strong>
            <small>${rupiah(item.price * item.qty)}</small>
          </div>
          <div class="order-qty-ctrl" aria-label="Atur jumlah ${escapeHtml(item.name)}">
            <button type="button" class="order-qty-btn" data-qty-dec="${escapeHtml(item.name)}" aria-label="Kurangi ${escapeHtml(item.name)}">−</button>
            <span class="order-qty-val">${item.qty}</span>
            <button type="button" class="order-qty-btn" data-qty-inc="${escapeHtml(item.name)}" data-qty-price="${item.price}" aria-label="Tambah ${escapeHtml(item.name)}">+</button>
          </div>
        </div>
      `).join("");
    } else if (quickAddTemplateHtml) {
      summaryItems.innerHTML = quickAddTemplateHtml;
    } else {
      summaryItems.innerHTML = '<div class="order-empty-state"><p>Belum ada paket dipilih. Pilih paket terlebih dahulu.</p></div>';
    }
  }
  const summaryTotal = $("#summaryTotal");
  if (summaryTotal) summaryTotal.textContent = rupiah(total);

  const selectedNames = new Set(grouped.map(g => g.name));
  $$(".package-card").forEach(card => {
    const pkgBtn = card.querySelector(".add-package");
    card.classList.toggle("is-picked", Boolean(pkgBtn && selectedNames.has(pkgBtn.dataset.package)));
  });

  if (cart.length) setCheckoutError("");
}
function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, char => ({ "&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;", "'":"&#39;" }[char]));
}
document.addEventListener("click", event => {
  const decBtn = event.target.closest("[data-qty-dec]");
  if (decBtn) {
    const targetName = decBtn.dataset.qtyDec;
    const idx = cart.findIndex(item => item.name === targetName);
    if (idx !== -1) { cart.splice(idx, 1); saveCart(); }
    return;
  }
  const incBtn = event.target.closest("[data-qty-inc]");
  if (incBtn) {
    cart.push({ name: incBtn.dataset.qtyInc, price: Number(incBtn.dataset.qtyPrice || 0) });
    saveCart();
    return;
  }
  const quickBtn = event.target.closest("[data-quick-add]");
  if (quickBtn) {
    cart.push({ name: quickBtn.dataset.quickAdd, price: Number(quickBtn.dataset.quickPrice || 0) });
    saveCart();
    return;
  }
  const removeButton = event.target.closest("[data-remove-cart]");
  if (removeButton) { cart.splice(Number(removeButton.dataset.removeCart), 1); saveCart(); return; }
});
$("#clearCart")?.addEventListener("click", () => {
  if (!cart.length) return;
  cart = [];
  saveCart();
});
$("#clearCartModal")?.addEventListener("click", () => {
  if (!cart.length) return;
  cart = [];
  saveCart();
});
$("#cancelCheckout")?.addEventListener("click", () => closeModal("checkoutModal"));

$$(".add-package").forEach(button => button.addEventListener("click", () => {
  cart.push({ name: button.dataset.package, price: Number(button.dataset.price) });
  saveCart();
  const oldText = button.innerHTML;
  button.innerHTML = "<span>Ditambahkan</span><span aria-hidden=\"true\">✓</span>";
  setTimeout(() => button.innerHTML = oldText, 1100);
  $("#cartCount")?.animate?.([{ transform:"scale(1)" },{ transform:"scale(1.35)" },{ transform:"scale(1)" }], { duration:350 });
}));

$$("[data-toggle-pkg-details]").forEach(toggleBtn => {
  toggleBtn.addEventListener("click", () => {
    const targetId = toggleBtn.dataset.togglePkgDetails;
    const drawer = targetId ? document.getElementById(targetId) : null;
    if (!drawer) return;
    const willOpen = !drawer.classList.contains("is-open");
    drawer.classList.toggle("is-open", willOpen);
    toggleBtn.setAttribute("aria-expanded", String(willOpen));
    const plusEl = toggleBtn.querySelector(".pkg-toggle-plus");
    if (plusEl) plusEl.textContent = willOpen ? "×" : "+";
  });
});

function syncPaymentMethodUi() {
  const radios = $$('#checkoutForm input[name="payment"]');
  let isMidtrans = true;
  radios.forEach(radio => {
    const card = radio.closest(".order-pay-card");
    if (card) card.classList.toggle("is-selected", radio.checked);
    if (radio.checked) {
      isMidtrans = String(radio.value || "").toLowerCase().includes("midtrans");
    }
  });
  const submitBtn = $("#checkoutSubmitBtn");
  if (submitBtn && !submitBtn.disabled) {
    submitBtn.textContent = isMidtrans ? "Bayar dengan QR Midtrans ↗" : "Lanjut Transfer Manual ↗";
  }
}
$$('#checkoutForm input[name="payment"]').forEach(radio => {
  radio.addEventListener("change", syncPaymentMethodUi);
});
syncPaymentMethodUi();

function openModal(id) {
  const modal = document.getElementById(id);
  if (!modal) return;
  modal.classList.add("is-open");
  modal.setAttribute("aria-hidden", "false");
  document.body.classList.add("modal-open");
  const focusable = $("input, textarea, button, a", modal);
  setTimeout(() => focusable?.focus(), 50);
}
function closeModal(id) {
  const modal = document.getElementById(id);
  if (!modal) return;
  modal.classList.remove("is-open");
  modal.setAttribute("aria-hidden", "true");
  if (!$(".modal-backdrop.is-open")) document.body.classList.remove("modal-open");
  document.dispatchEvent(new CustomEvent("modal:closed", { detail: { id } }));
}
$("#openCheckout")?.addEventListener("click", () => {
  if (!cart.length) {
    $("#packages")?.scrollIntoView({ behavior: "smooth" });
    if ($("#cartText")) $("#cartText").textContent = "Pilih paket di atas terlebih dahulu.";
    return;
  }
  setCheckoutError("");
  renderCart();
  syncPaymentMethodUi();
  openModal("checkoutModal");
});
$$("[data-close]").forEach(button => button.addEventListener("click", () => closeModal(button.dataset.close)));
$$(".modal-backdrop").forEach(backdrop => backdrop.addEventListener("click", event => {
  if (event.target === backdrop) closeModal(backdrop.id);
}));
document.addEventListener("keydown", event => {
  if (event.key === "Escape") $$(".modal-backdrop.is-open").forEach(modal => closeModal(modal.id));
});

$$(".filter-button").forEach(button => button.addEventListener("click", () => {
  $$(".filter-button").forEach(item => item.classList.toggle("active", item === button));
  const filter = button.dataset.filter;
  $$(".portfolio-item").forEach(item => item.hidden = filter !== "all" && item.dataset.category !== filter);
}));
$$(".portfolio-item").forEach(item => item.addEventListener("click", () => {
  $("#modalTitle").textContent = item.dataset.title;
  $("#modalDescription").textContent = item.dataset.description;
  const image = $("#modalImage");
  const cardImage = item.querySelector(".portfolio-image img");
  const imagePath = (cardImage && cardImage.getAttribute("src")) || item.dataset.image || "";
  image.alt = item.dataset.title || "Foto portfolio Socialyze";
  image.style.display = imagePath ? "block" : "none";
  image.onerror = () => { image.style.display = "none"; };
  if (imagePath) image.src = imagePath;
  openModal("portfolioModal");
}));

function getCookie(name) {
  const match = document.cookie.match(new RegExp('(?:^|; )' + name + '=([^;]*)'));
  return match ? decodeURIComponent(match[1]) : '';
}
async function postJSON(url, payload) {
  const response = await fetch(url, {
    method: 'POST',
    credentials: 'same-origin',
    headers: {'Content-Type': 'application/json', 'X-CSRFToken': getCookie('csrftoken')},
    body: JSON.stringify(payload)
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || 'Permintaan gagal dikirim. Coba lagi.');
  return data;
}

function showOrderResultModal(order, noteText, options = {}) {
  const eyebrow = $("#successEyebrow");
  const title = $("#successTitle");
  const msg = $("#successMessage");
  const ref = $("#referenceId");
  const note = $("#successNote");
  const payLink = $("#midtransPayLink");
  const checkBtn = $("#checkPaymentStatusBtn");

  if (eyebrow) eyebrow.textContent = order.paymentStatus === "Lunas" ? "PAYMENT CONFIRMED" : "PAYMENT PENDING";
  if (title) title.textContent = order.paymentStatus === "Lunas" ? "Pembayaran berhasil!" : "Selesaikan pembayaran";
  if (msg) msg.textContent = `Terima kasih, ${order.name}. Status pembayaran saat ini: ${order.paymentStatus || "Menunggu Pembayaran"}.`;
  if (ref) ref.textContent = order.id;
  const sandboxPreviewBtn = $("#openSandboxPreviewBtn");
  if (note) note.textContent = noteText;
  if (payLink) {
    if (order.redirectUrl && order.paymentStatus !== "Lunas") {
      payLink.href = order.redirectUrl;
      payLink.style.display = "inline-flex";
    } else {
      payLink.style.display = "none";
    }
  }
  if (checkBtn) {
    if (options.showCheckStatus && order.id) {
      checkBtn.style.display = "inline-flex";
      checkBtn.onclick = async () => {
        checkBtn.disabled = true;
        checkBtn.textContent = "Memeriksa status Midtrans...";
        const latest = await syncOrderPaymentStatus(order.id);
        checkBtn.disabled = false;
        checkBtn.textContent = "Saya Sudah Bayar — Cek Status ↗";
        if (latest?.paymentStatus === "Lunas") {
          redirectToHomeAfterPayment("success", order.id);
        } else if (note) {
          note.textContent = `Status pembayaran saat ini masih "${latest?.paymentStatus || "Menunggu Pembayaran"}". Selesaikan pembayaran di Midtrans lalu cek kembali.`;
        }
      };
    } else {
      checkBtn.style.display = "none";
      checkBtn.onclick = null;
    }
  }
  if (sandboxPreviewBtn) {
    if (typeof options.onOpenSandboxPreview === "function") {
      sandboxPreviewBtn.style.display = "inline-flex";
      sandboxPreviewBtn.onclick = () => {
        closeModal("successModal");
        options.onOpenSandboxPreview();
      };
    } else {
      sandboxPreviewBtn.style.display = "none";
      sandboxPreviewBtn.onclick = null;
    }
  }
  openModal("successModal");
}

async function syncOrderPaymentStatus(reference) {
  try {
    const res = await fetch(`/api/orders/${encodeURIComponent(reference)}/status/`, { credentials: 'same-origin' });
    if (res.ok) return await res.json();
  } catch {}
  return null;
}

let activePaymentRedirected = false;
let snapWatchTimer = null;
let snapWatchFocusHandler = null;
let snapWatchVisHandler = null;

function stopSnapStatusWatcher() {
  if (snapWatchTimer) {
    clearInterval(snapWatchTimer);
    snapWatchTimer = null;
  }
  if (snapWatchFocusHandler) {
    window.removeEventListener("focus", snapWatchFocusHandler);
    snapWatchFocusHandler = null;
  }
  if (snapWatchVisHandler) {
    document.removeEventListener("visibilitychange", snapWatchVisHandler);
    snapWatchVisHandler = null;
  }
}

function redirectToHomeAfterPayment(state, reference) {
  if (activePaymentRedirected) return;
  activePaymentRedirected = true;
  stopSnapStatusWatcher();
  try { window.snap?.hide?.(); } catch {}
  closeModal("midtransPaymentModal");
  closeModal("successModal");
  window.location.assign(`/?payment=${encodeURIComponent(state)}&order_id=${encodeURIComponent(reference)}`);
}

function startSnapStatusWatcher(order) {
  stopSnapStatusWatcher();
  activePaymentRedirected = false;
  if (!order || !order.id) return;

  let checking = false;
  const checkNow = async () => {
    if (checking || activePaymentRedirected) return;
    checking = true;
    try {
      const latest = await syncOrderPaymentStatus(order.id);
      if (latest?.paymentStatus === "Lunas") {
        order.paymentStatus = "Lunas";
        redirectToHomeAfterPayment("success", order.id);
      }
    } finally {
      checking = false;
    }
  };

  snapWatchTimer = setInterval(checkNow, 3000);
  snapWatchFocusHandler = () => { checkNow(); };
  snapWatchVisHandler = () => {
    if (document.visibilityState === "visible") checkNow();
  };
  window.addEventListener("focus", snapWatchFocusHandler);
  document.addEventListener("visibilitychange", snapWatchVisHandler);
}

/* Interactive Midtrans Payment Sheet Controller (Core API Live QRIS/VA, Sandbox Preview, or Manual Transfer) */
const midtransSheet = (() => {
  const modal = $("#midtransPaymentModal");
  const headerTitle = $("#mtHeaderTitle");
  const envTag = $("#mtEnvTag");
  const totalEl = $("#mtTotalAmount");
  const itemsSummaryEl = $("#mtItemsSummary");
  const orderRefEl = $("#mtOrderRef");
  const errorEl = $("#mtError");
  const channelStep = $("#mtChannelStep");
  const payStep = $("#mtPayStep");
  const successStep = $("#mtSuccessStep");
  const selectedLabelEl = $("#mtSelectedLabel");
  const qrWrap = $("#mtQrWrap");
  const qrImg = $("#mtQrImage");
  const qrFallbackSvg = $("#mtQrFallbackSvg");
  const vaEl = $("#mtVaNumber");
  const expiryEl = $("#mtExpiryNote");
  const instructionEl = $("#mtInstructionText");
  const confirmBtn = $("#mtConfirmPayBtn");
  const backBtn = $("#mtBackBtn");
  const successDescEl = $("#mtSuccessDesc");
  const successTxEl = $("#mtSuccessTxId");
  const goHomeBtn = $("#mtGoHomeNowBtn");
  const downloadQrBtn = $("#mtDownloadQrBtn");
  const closeBtn = $("#mtCloseBtn");
  const cancel1 = $("#mtCancelStep1");
  const cancel2 = $("#mtCancelStep2");

  let currentOrder = null;
  let selectedChannel = "";
  let isManualMode = false;
  let isLiveCoreMode = false;
  let activeCharge = null;
  let redirectTimer = null;
  let pollTimer = null;
  let pollFocusHandler = null;
  let pollVisHandler = null;

  function stopPolling() {
    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
    if (pollFocusHandler) {
      window.removeEventListener("focus", pollFocusHandler);
      pollFocusHandler = null;
    }
    if (pollVisHandler) {
      document.removeEventListener("visibilitychange", pollVisHandler);
      pollVisHandler = null;
    }
  }

  function setErr(text) {
    if (!errorEl) return;
    errorEl.textContent = text || "";
    errorEl.hidden = !text;
  }

  function showStep(step) {
    channelStep.hidden = step !== "channel";
    payStep.hidden = step !== "pay";
    successStep.hidden = step !== "success";
  }

  function isSafeMidtransQrUrl(url) {
    try {
      const u = new URL(String(url || ""));
      return u.protocol === "https:" && (u.hostname === "api.midtrans.com" || u.hostname === "api.sandbox.midtrans.com");
    } catch {
      return false;
    }
  }

  function resetQrDisplay() {
    if (qrImg) {
      qrImg.style.display = "none";
      qrImg.onerror = null;
      qrImg.removeAttribute("src");
    }
    if (qrFallbackSvg) {
      qrFallbackSvg.style.display = "";
    }
    if (expiryEl) {
      expiryEl.style.display = "none";
      expiryEl.textContent = "";
    }
    if (downloadQrBtn) {
      downloadQrBtn.style.display = "none";
      downloadQrBtn.setAttribute("href", "#");
    }
  }

  function buildVaNumber(ref, prefix) {
    const digits = String(ref || "00000000")
      .split("")
      .map(ch => String(ch.charCodeAt(0) % 10))
      .join("")
      .slice(0, 10)
      .padEnd(10, "7");
    return `${prefix} ${digits.slice(0, 4)} ${digits.slice(4, 8)} ${digits.slice(8, 12)}`;
  }

  function showPaidSuccess(txId, paymentStatus) {
    stopPolling();
    const targetState = paymentStatus === "Lunas" ? "success" : "submitted";
    successDescEl.textContent =
      paymentStatus === "Lunas"
        ? "Pembayaran Midtrans kamu sudah diterima dan terkonfirmasi. Mengarahkan kembali ke halaman utama..."
        : "Konfirmasi transfer kamu telah dicatat. Mengarahkan kembali ke halaman utama...";
    successTxEl.textContent = txId
      ? `Midtrans ID: ${txId}`
      : `Ref: ${currentOrder.id}`;
    showStep("success");

    goHomeBtn.onclick = () => {
      if (redirectTimer) clearTimeout(redirectTimer);
      redirectToHomeAfterPayment(targetState, currentOrder.id);
    };

    redirectTimer = setTimeout(() => {
      redirectToHomeAfterPayment(targetState, currentOrder.id);
    }, 1300);
  }

  function startLivePolling(orderRef) {
    stopPolling();
    let inFlight = false;
    const checkNow = async () => {
      if (inFlight || !currentOrder || currentOrder.id !== orderRef) return;
      inFlight = true;
      try {
        const latest = await syncOrderPaymentStatus(orderRef);
        if (latest?.paymentStatus === "Lunas") {
          currentOrder.paymentStatus = "Lunas";
          showPaidSuccess(activeCharge?.transactionId || "", "Lunas");
        }
      } finally {
        inFlight = false;
      }
    };
    pollTimer = setInterval(checkNow, 3000);
    pollFocusHandler = () => { checkNow(); };
    pollVisHandler = () => { if (!document.hidden) checkNow(); };
    window.addEventListener("focus", pollFocusHandler);
    document.addEventListener("visibilitychange", pollVisHandler);
  }

  function selectChannel(channel, label) {
    selectedChannel = channel;
    isLiveCoreMode = false;
    activeCharge = null;
    stopPolling();
    resetQrDisplay();
    setErr("");
    selectedLabelEl.textContent = label;
    qrWrap.hidden = true;
    vaEl.hidden = true;
    backBtn.hidden = isManualMode;
    confirmBtn.textContent = isManualMode ? "Saya Sudah Transfer ✓" : "Bayar Sekarang ✓";

    if (channel === "qris" || channel === "gopay" || channel === "shopeepay") {
      qrWrap.hidden = false;
      instructionEl.textContent =
        channel === "qris"
          ? `Scan kode QRIS di atas senilai ${rupiah(currentOrder.total)} lalu klik "Bayar Sekarang" untuk menyelesaikan simulasi pembayaran Midtrans.`
          : `Buka aplikasi GoPay / ShopeePay, scan QR senilai ${rupiah(currentOrder.total)}, lalu klik "Bayar Sekarang" untuk konfirmasi.`;
    } else if (channel.startsWith("bank_transfer_")) {
      const prefix = channel === "bank_transfer_bca" ? "8808" : "8901";
      vaEl.textContent = buildVaNumber(currentOrder.id, prefix);
      vaEl.hidden = false;
      instructionEl.textContent = `Transfer tepat ${rupiah(currentOrder.total)} ke nomor Virtual Account Midtrans di atas, lalu klik "Bayar Sekarang".`;
    } else if (channel === "credit_card") {
      vaEl.textContent = "VISA / MASTERCARD · 3DS SECURE";
      vaEl.hidden = false;
      instructionEl.textContent = `Otorisasi pembayaran kartu sebesar ${rupiah(currentOrder.total)} melalui gateway Midtrans, lalu klik "Bayar Sekarang".`;
    } else {
      vaEl.textContent = "BCA 1234-5678-90 · a.n. SOCIALYZE";
      vaEl.hidden = false;
      instructionEl.textContent = `Transfer ${rupiah(currentOrder.total)} dengan berita acara ${currentOrder.id}, lalu klik "Saya Sudah Transfer" untuk kembali ke halaman utama.`;
    }

    showStep("pay");
  }

  async function cancelAndClose() {
    if (redirectTimer) { clearTimeout(redirectTimer); redirectTimer = null; }
    stopPolling();
    if (isLiveCoreMode && currentOrder && currentOrder.paymentStatus !== "Lunas") {
      const latest = await syncOrderPaymentStatus(currentOrder.id);
      if (latest?.paymentStatus === "Lunas") {
        currentOrder.paymentStatus = "Lunas";
        closeModal("midtransPaymentModal");
        redirectToHomeAfterPayment("success", currentOrder.id);
        return;
      }
    }
    closeModal("midtransPaymentModal");
    if (currentOrder && currentOrder.paymentStatus !== "Lunas") {
      showOrderResultModal(
        currentOrder,
        "Pembayaran belum diselesaikan. Kamu tetap dapat memantau pesanan atau memeriksa status pembayaran kapan saja.",
        { showCheckStatus: isLiveCoreMode }
      );
    }
  }

  $$("[data-mt-channel]").forEach(btn => {
    btn.addEventListener("click", () => {
      selectChannel(btn.dataset.mtChannel, btn.dataset.mtLabel);
    });
  });

  backBtn?.addEventListener("click", () => {
    setErr("");
    stopPolling();
    showStep("channel");
  });

  closeBtn?.addEventListener("click", cancelAndClose);
  cancel1?.addEventListener("click", cancelAndClose);
  cancel2?.addEventListener("click", cancelAndClose);

  confirmBtn?.addEventListener("click", async () => {
    if (!currentOrder) return;
    setErr("");
    confirmBtn.disabled = true;
    const oldText = confirmBtn.textContent;

    if (isLiveCoreMode) {
      confirmBtn.textContent = "Memeriksa status Midtrans...";
      try {
        const latest = await syncOrderPaymentStatus(currentOrder.id);
        if (latest?.paymentStatus === "Lunas") {
          currentOrder.paymentStatus = "Lunas";
          showPaidSuccess(activeCharge?.transactionId || "", "Lunas");
        } else {
          setErr(`Status Midtrans saat ini: "${latest?.paymentStatus || "Pending"}". Selesaikan pembayaran QRIS/VA lalu klik kembali.`);
        }
      } catch (err) {
        setErr(err.message || "Gagal memeriksa status pembayaran Midtrans.");
      } finally {
        confirmBtn.disabled = false;
        confirmBtn.textContent = oldText;
      }
      return;
    }

    if (!selectedChannel) {
      confirmBtn.disabled = false;
      return;
    }

    confirmBtn.textContent = "Memproses pembayaran...";

    try {
      const result = await postJSON(`/api/orders/${encodeURIComponent(currentOrder.id)}/sandbox-pay/`, {
        channel: selectedChannel,
        email: currentOrder.email || "",
      });

      currentOrder.paymentStatus = result.paymentStatus || "Lunas";
      showPaidSuccess(result.transactionId || "", currentOrder.paymentStatus);
    } catch (err) {
      setErr(err.message || "Gagal memproses pembayaran. Coba lagi.");
    } finally {
      confirmBtn.disabled = false;
      confirmBtn.textContent = oldText;
    }
  });

  return {
    open(order, manual = false) {
      currentOrder = order;
      isManualMode = manual;
      isLiveCoreMode = false;
      activeCharge = null;
      stopPolling();
      resetQrDisplay();
      setErr("");
      if (redirectTimer) { clearTimeout(redirectTimer); redirectTimer = null; }

      headerTitle.textContent = manual ? "Transfer Bank Manual" : "Midtrans QRIS";
      envTag.textContent = manual ? "MANUAL" : "SANDBOX";
      totalEl.textContent = rupiah(order.total || 0);
      orderRefEl.textContent = order.id;
      const pkgList = Array.isArray(order.items) && order.items.length
        ? order.items.map(i => i.name).join(", ")
        : "Layanan Socialyze";
      itemsSummaryEl.textContent = pkgList;

      if (manual) {
        selectChannel("manual_transfer", "Transfer Bank Manual (BCA)");
      } else {
        showStep("channel");
      }
      openModal("midtransPaymentModal");
    },
    openCoreCharge(order, charge) {
      currentOrder = order;
      isManualMode = false;
      isLiveCoreMode = true;
      activeCharge = charge;
      stopPolling();
      resetQrDisplay();
      setErr("");
      if (redirectTimer) { clearTimeout(redirectTimer); redirectTimer = null; }

      headerTitle.textContent = "Midtrans Official";
      envTag.textContent = order.isProduction ? "LIVE" : "SANDBOX";
      totalEl.textContent = rupiah(order.total || 0);
      orderRefEl.textContent = order.id;
      const pkgList = Array.isArray(order.items) && order.items.length
        ? order.items.map(i => i.name).join(", ")
        : "Layanan Socialyze";
      itemsSummaryEl.textContent = pkgList;

      backBtn.hidden = true;
      qrWrap.hidden = true;
      vaEl.hidden = true;

      if (charge.qrCodeUrl && isSafeMidtransQrUrl(charge.qrCodeUrl) && qrImg) {
        selectedLabelEl.textContent = "QRIS Resmi Midtrans";
        const proxyUrl = `/api/payments/qris-image/?url=${encodeURIComponent(charge.qrCodeUrl)}`;
        qrImg.onerror = () => {
          qrImg.onerror = null;
          qrImg.src = charge.qrCodeUrl;
        };
        qrImg.src = proxyUrl;
        qrImg.style.display = "block";
        if (qrFallbackSvg) qrFallbackSvg.style.display = "none";
        qrWrap.hidden = false;
        if (downloadQrBtn) {
          downloadQrBtn.href = `${proxyUrl}&download=1&ref=${encodeURIComponent(order.id)}`;
          downloadQrBtn.setAttribute("download", `QRIS-${order.id}.png`);
          downloadQrBtn.style.display = "block";
        }
        instructionEl.textContent = `Scan kode QRIS resmi Midtrans di atas senilai ${rupiah(order.total)} menggunakan e-wallet atau mobile banking. Status dicek otomatis dan halaman akan kembali ke beranda begitu pembayaran berhasil.`;
      } else if (charge.vaNumber) {
        selectedLabelEl.textContent = `${charge.vaBank || "Bank"} Virtual Account`;
        vaEl.textContent = charge.vaNumber;
        vaEl.hidden = false;
        instructionEl.textContent = `Transfer tepat ${rupiah(order.total)} ke nomor Virtual Account Midtrans di atas. Status akan terkonfirmasi otomatis.`;
      }

      if (charge.expiryTime && expiryEl) {
        expiryEl.textContent = `Berlaku hingga: ${charge.expiryTime}`;
        expiryEl.style.display = "block";
      }

      confirmBtn.textContent = "Saya Sudah Bayar — Cek Status Midtrans ↗";
      showStep("pay");
      openModal("midtransPaymentModal");
      startLivePolling(order.id);
    },
  };
})();

$("#checkoutForm").addEventListener("submit", async event => {
  event.preventDefault();
  setCheckoutError("");
  const formEl = event.currentTarget;
  if (!cart.length) {
    setCheckoutError("Pilih minimal 1 paket layanan terlebih dahulu.");
    $("#summaryItems")?.scrollIntoView({ behavior: "smooth", block: "nearest" });
    return;
  }
  if (!formEl.checkValidity()) {
    formEl.reportValidity();
    return;
  }
  const form = new FormData(formEl);
  const payment = String(form.get("payment") || "");
  const customerEmail = String(form.get("email") || "").trim();
  if (!payment) {
    setCheckoutError("Pilih metode pembayaran terlebih dahulu.");
    return;
  }
  const submitButton = formEl.querySelector('button[type="submit"]');
  const oldText = submitButton.textContent;
  submitButton.disabled = true; submitButton.textContent = 'Menyiapkan pembayaran...';
  try {
    const order = await postJSON('/api/orders/', {
      name: form.get('name'), email: customerEmail, phone: form.get('phone'),
      notes: form.get('notes'), payment, items: cart
    });
    saveLastOrder(order.id, customerEmail);
    closeModal("checkoutModal");
    cart = []; saveCart(); formEl.reset(); syncPaymentMethodUi();

    const isMidtrans = payment.toLowerCase().includes("midtrans");

    if (isMidtrans && order.coreCharge) {
      // Primary: Real Midtrans Core API QRIS rendered directly with crisp scannable PNG + auto-return polling
      midtransSheet.openCoreCharge(order, order.coreCharge);
    } else if (isMidtrans && order.snapToken && window.snap && typeof window.snap.pay === "function") {
      // Fallback: Midtrans Snap popup with background settlement poller
      startSnapStatusWatcher(order);
      try {
        window.snap.pay(order.snapToken, {
          onSuccess: async () => {
            await Promise.race([
              syncOrderPaymentStatus(order.id),
              new Promise(resolve => setTimeout(resolve, 1500)),
            ]);
            redirectToHomeAfterPayment("success", order.id);
          },
          onPending: async () => {
            const latest = await syncOrderPaymentStatus(order.id);
            order.paymentStatus = latest?.paymentStatus || "Pending";
            if (order.paymentStatus === "Lunas") {
              redirectToHomeAfterPayment("success", order.id);
              return;
            }
            showOrderResultModal(
              order,
              "Pembayaran QRIS kamu sedang menunggu konfirmasi. Halaman akan otomatis kembali ke beranda begitu pembayaran berhasil.",
              { showCheckStatus: true }
            );
          },
          onError: async () => {
            const latest = await syncOrderPaymentStatus(order.id);
            if (latest?.paymentStatus === "Lunas") {
              redirectToHomeAfterPayment("success", order.id);
              return;
            }
            stopSnapStatusWatcher();
            order.paymentStatus = "Gagal";
            showOrderResultModal(
              order,
              "Terjadi kendala saat memproses pembayaran Midtrans. Klik tombol di bawah untuk mencoba kembali.",
              { showCheckStatus: true }
            );
          },
          onClose: async () => {
            const latest = await syncOrderPaymentStatus(order.id);
            if (latest?.paymentStatus === "Lunas") {
              redirectToHomeAfterPayment("success", order.id);
              return;
            }
            showOrderResultModal(
              order,
              "Pembayaran Midtrans belum selesai. Lanjutkan pembayaran melalui tombol di bawah, atau klik cek status jika kamu sudah scan QRIS.",
              { showCheckStatus: true }
            );
          }
        });
      } catch {
        stopSnapStatusWatcher();
        if (order.redirectUrl) {
          window.location.assign(order.redirectUrl);
        }
      }
    } else if (isMidtrans && order.redirectUrl) {
      // Live Midtrans Snap hosted page (redirects back to /?payment=finish&order_id=... after payment)
      window.location.assign(order.redirectUrl);
    } else if (isMidtrans && order.midtransConfigured && order.midtransNotice) {
      const mismatchNote = order.keyEnvMismatch
        ? " Selain itu, MIDTRANS_CLIENT_KEY belum berawalan SB-Mid-client- (harus sama-sama dari tab Sandbox)."
        : "";
      showOrderResultModal(
        order,
        `Server Midtrans menolak pembuatan transaksi (${order.midtransNotice}). Pastikan di Dashboard Midtrans → Settings → Access Keys Server Key memiliki izin membuat transaksi (bukan Read-only) dan Snap/QRIS aktif.${mismatchNote}`,
        {
          showCheckStatus: false,
          onOpenSandboxPreview: !order.isProduction ? () => midtransSheet.open(order, false) : null,
        }
      );
    } else {
      // Interactive Midtrans Sandbox payment sheet (or Manual Bank Transfer)
      midtransSheet.open(order, !isMidtrans);
    }
  } catch (error) {
    setCheckoutError(error.message || "Terjadi kendala saat membuat pesanan. Periksa kembali data kamu lalu coba lagi.");
  }
  finally {
    submitButton.disabled = false;
    submitButton.textContent = oldText;
    syncPaymentMethodUi();
  }
});

$("#openConsultation").addEventListener("click", () => openModal("consultationModal"));
$("#consultationForm").addEventListener("submit", async event => {
  event.preventDefault();
  const formEl = event.currentTarget;
  const form = new FormData(formEl);
  const submitButton = formEl.querySelector('button[type="submit"]');
  const oldText = submitButton.textContent;
  submitButton.disabled = true; submitButton.textContent = 'Mengirim...';
  try {
    const request = await postJSON('/api/consultations/', {
      name: form.get('name'), email: form.get('email'), service: form.get('service'),
      budget: form.get('budget'), brief: form.get('brief')
    });
    formEl.reset(); closeModal("consultationModal");
    if ($("#successEyebrow")) $("#successEyebrow").textContent = "CONSULTATION RECEIVED";
    if ($("#successTitle")) $("#successTitle").textContent = "Thanks for reaching out!";
    $("#successMessage").textContent = `Terima kasih, ${request.name}. Permintaan konsultasi berhasil disimpan. Tim Socialyze akan menghubungi kamu.`;
    $("#referenceId").textContent = request.id;
    if ($("#successNote")) $("#successNote").textContent = "Tim Socialyze akan meninjau brief proyek dan menghubungimu via email.";
    if ($("#midtransPayLink")) $("#midtransPayLink").style.display = "none";
    openModal("successModal");
  } catch (error) {
    if ($("#successTitle")) $("#successTitle").textContent = "Terjadi kendala";
    if ($("#successMessage")) $("#successMessage").textContent = error.message;
    openModal("successModal");
  }
  finally { submitButton.disabled = false; submitButton.textContent = oldText; }
});

const menuToggle = $("#menuToggle");
menuToggle.addEventListener("click", () => {
  const nav = $("#mainNav");
  const opened = nav.classList.toggle("is-open");
  menuToggle.setAttribute("aria-expanded", String(opened));
  menuToggle.textContent = opened ? "×" : "☰";
});
$$(".nav a").forEach(link => link.addEventListener("click", () => {
  $("#mainNav").classList.remove("is-open");
  menuToggle.setAttribute("aria-expanded", "false");
  menuToggle.textContent = "☰";
}));

const revealObserver = "IntersectionObserver" in window ? new IntersectionObserver(entries => {
  entries.forEach(entry => {
    if (entry.isIntersecting) {
      entry.target.classList.add("visible");
      revealObserver.unobserve(entry.target);
    }
  });
}, { threshold: 0.12 }) : null;
$$(".reveal").forEach(item => revealObserver ? revealObserver.observe(item) : item.classList.add("visible"));

$("#year").textContent = new Date().getFullYear();
const instagramLink = $("#instagramLink");
if (instagramLink) instagramLink.href = CONFIG.instagramUrl;

renderCart();


// Footer CTA reuses the existing in-page consultation action.
const footerConsultation = document.getElementById('footerConsultation');
if (footerConsultation) footerConsultation.addEventListener('click', () => document.getElementById('openConsultation')?.click());


/* Single-view forms: no multi-step checkout/consultation wizard needed */

/* Real-time Order Completion Info & Live Chat Hub (REST-first + WebSocket + Polling) + Post-Payment Homepage Return */
(function initOrderHubAndPaymentReturn() {
  const openBtn = $("#openOrderHub");
  const modal = $("#orderHubModal");
  const lookupForm = $("#hubLookupForm");
  const lookupSubmit = $("#hubLookupSubmit");
  const refInput = $("#hubRefInput");
  const emailInput = $("#hubEmailInput");
  const lookupError = $("#hubLookupError");
  const orderView = $("#hubOrderView");
  const switchBtn = $("#hubSwitchOrder");
  const quickConsultBtn = $("#hubOpenConsultQuick");

  const orderRefEl = $("#hubOrderRef");
  const orderMetaEl = $("#hubOrderMeta");
  const statusBadgeEl = $("#hubStatusBadge");
  const paymentBadgeEl = $("#hubPaymentBadge");
  const completionCard = $("#hubCompletionCard");
  const completionLabel = $("#hubCompletionLabel");
  const completionText = $("#hubCompletionText");
  const completedAtEl = $("#hubCompletedAt");
  const deliverableLink = $("#hubDeliverableLink");

  const chatTitleRef = $("#hubChatTitleRef");
  const chatMessages = $("#hubChatMessages");
  const chatError = $("#hubChatError");
  const chatForm = $("#hubChatForm");
  const chatInput = $("#hubChatInput");
  const chatSendBtn = $("#hubChatSend");

  const banner = $("#paymentReturnBanner");
  const bannerEyebrow = $("#paymentBannerEyebrow");
  const bannerTitle = $("#paymentBannerTitle");
  const bannerDesc = $("#paymentBannerDesc");
  const bannerOpenHub = $("#paymentBannerOpenHub");
  const bannerClose = $("#paymentBannerClose");

  let activeRef = "";
  let activeEmail = "";
  let ws = null;
  let pollTimer = null;
  let renderedIds = new Set();

  function setError(el, msg) {
    if (!el) return;
    if (msg) {
      el.textContent = msg;
      el.hidden = false;
    } else {
      el.textContent = "";
      el.hidden = true;
    }
  }

  function disconnectRealtime() {
    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
    if (ws) {
      try { ws.onclose = null; ws.onerror = null; ws.close(); } catch {}
      ws = null;
    }
  }

  function renderOrderState(order) {
    if (!order) return;
    orderRefEl.textContent = order.reference;
    const pkgNames = Array.isArray(order.items) && order.items.length
      ? order.items.map(i => i.name).join(", ")
      : "Layanan Socialyze";
    orderMetaEl.textContent = `${order.name} · ${pkgNames} · ${order.totalFormatted || rupiah(order.total || 0)}`;
    chatTitleRef.textContent = order.reference;

    statusBadgeEl.textContent = order.status;
    statusBadgeEl.className = "hub-badge " + (
      order.status === "Selesai" ? "hub-badge-done" :
      order.status === "Dibatalkan" ? "hub-badge-danger" : "hub-badge-warn"
    );

    paymentBadgeEl.textContent = `Bayar: ${order.paymentStatus}`;
    paymentBadgeEl.className = "hub-badge " + (
      order.paymentStatus === "Lunas" ? "hub-badge-done" :
      (order.paymentStatus === "Gagal" || order.paymentStatus === "Dibatalkan" || order.paymentStatus === "Kadaluarsa")
        ? "hub-badge-danger"
        : "hub-badge-warn"
    );

    const steps = $$(".hub-step", orderView);
    const activeIdx = order.status === "Selesai" ? 2 : order.status === "Sedang ditinjau" ? 1 : 0;
    steps.forEach((stepEl, idx) => {
      stepEl.classList.remove("is-active", "is-done");
      if (order.status === "Dibatalkan") return;
      if (idx < activeIdx || (order.status === "Selesai" && idx === 2)) {
        stepEl.classList.add("is-done");
      } else if (idx === activeIdx) {
        stepEl.classList.add("is-active");
      }
    });

    completionCard.classList.remove("is-complete", "is-cancelled");
    if (order.status === "Selesai") {
      completionCard.classList.add("is-complete");
      completionLabel.textContent = "✓ PESANAN LAYANAN SELESAI";
      completionText.textContent = order.completionNote || "Pesanan layanan kamu telah selesai dikerjakan oleh tim Socialyze. Silakan cek tautan hasil atau hubungi kami lewat Live Chat di bawah.";
    } else if (order.status === "Dibatalkan") {
      completionCard.classList.add("is-cancelled");
      completionLabel.textContent = "PESANAN DIBATALKAN";
      completionText.textContent = order.completionNote || "Pesanan ini dibatalkan. Silakan hubungi tim Socialyze melalui Live Chat jika membutuhkan bantuan.";
    } else if (order.status === "Sedang ditinjau") {
      completionLabel.textContent = "LAYANAN SEDANG DIKERJAKAN";
      completionText.textContent = order.completionNote || "Tim Socialyze sedang mengerjakan pesananmu. Informasi penyelesaian dan tautan hasil akan muncul otomatis di sini saat selesai.";
    } else {
      completionLabel.textContent = "MENUNGGU KONFIRMASI TIM";
      completionText.textContent = order.completionNote || "Pesanan kamu sudah kami terima. Kamu bisa langsung mengirim pesan melalui Live Chat di bawah untuk koordinasi brief.";
    }

    if (order.completedAt && order.status === "Selesai") {
      completedAtEl.textContent = `Selesai pada: ${order.completedAt}`;
      completedAtEl.hidden = false;
    } else {
      completedAtEl.hidden = true;
    }

    if (isSafeHttpUrl(order.deliverableUrl)) {
      deliverableLink.href = order.deliverableUrl;
      deliverableLink.hidden = false;
    } else {
      deliverableLink.removeAttribute("href");
      deliverableLink.hidden = true;
    }
  }

  function createMessageBubble(msg) {
    const bubble = document.createElement("div");
    bubble.className = `hub-msg ${msg.senderRole === "admin" ? "hub-msg-admin" : "hub-msg-client"}`;
    bubble.dataset.msgId = String(msg.id);

    const body = document.createElement("div");
    body.textContent = msg.message;

    const meta = document.createElement("span");
    meta.className = "hub-msg-meta";
    meta.textContent = `${msg.senderName} · ${msg.createdAt}`;

    bubble.appendChild(body);
    bubble.appendChild(meta);
    return bubble;
  }

  function renderAllMessages(messages) {
    renderedIds = new Set();
    chatMessages.textContent = "";
    if (!messages || !messages.length) {
      const empty = document.createElement("p");
      empty.className = "hub-chat-empty";
      empty.textContent = "Belum ada pesan. Tulis pesan di bawah untuk chat langsung dengan tim Socialyze.";
      chatMessages.appendChild(empty);
      return;
    }
    messages.forEach(msg => {
      if (renderedIds.has(msg.id)) return;
      renderedIds.add(msg.id);
      chatMessages.appendChild(createMessageBubble(msg));
    });
    chatMessages.scrollTop = chatMessages.scrollHeight;
  }

  function appendSingleMessage(msg) {
    if (!msg || renderedIds.has(msg.id)) return;
    const empty = chatMessages.querySelector(".hub-chat-empty");
    if (empty) empty.remove();
    renderedIds.add(msg.id);
    chatMessages.appendChild(createMessageBubble(msg));
    chatMessages.scrollTop = chatMessages.scrollHeight;
  }

  async function fetchRoomViaRest(reference, email) {
    const query = email ? `?email=${encodeURIComponent(email)}` : "";
    const resp = await fetch(`/api/orders/${encodeURIComponent(reference)}/chat/${query}`, {
      credentials: "same-origin",
    });
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok) {
      const err = new Error(data.error || "Gagal membuka ruang pesanan.");
      err.status = resp.status;
      throw err;
    }
    return data;
  }

  function startRestPolling(reference, email) {
    if (pollTimer) clearInterval(pollTimer);
    pollTimer = setInterval(async () => {
      if (!modal?.classList.contains("is-open") || !activeRef || orderView.hidden) {
        disconnectRealtime();
        return;
      }
      if (ws && ws.readyState === WebSocket.OPEN) return;
      try {
        const data = await fetchRoomViaRest(reference, email);
        if (data.order) renderOrderState(data.order);
        if (Array.isArray(data.messages)) {
          data.messages.forEach(msg => appendSingleMessage(msg));
        }
      } catch {
        // Silent retry on next interval
      }
    }, 4000);
  }

  function attachOptionalWebSocket(reference, email) {
    try {
      const wsProtocol = window.location.protocol === "https:" ? "wss:" : "ws:";
      const socket = new WebSocket(`${wsProtocol}//${window.location.host}/ws/orders`);
      ws = socket;

      socket.addEventListener("open", () => {
        socket.send(JSON.stringify({ type: "room:join", reference, email }));
      });

      socket.addEventListener("message", event => {
        let data;
        try { data = JSON.parse(event.data); } catch { return; }

        if (data.type === "room:state") {
          renderOrderState(data.order);
          if (Array.isArray(data.messages)) {
            data.messages.forEach(msg => appendSingleMessage(msg));
          }
        } else if (data.type === "order:updated") {
          renderOrderState(data.order);
        } else if (data.type === "chat:message") {
          appendSingleMessage(data.message);
        } else if (data.type === "error" && !orderView.hidden) {
          setError(chatError, data.error || "Gagal mengirim pesan.");
        }
      });

      socket.addEventListener("error", () => {
        // Fallback polling is already active for serverless hosts (e.g. Vercel)
        try { socket.close(); } catch {}
      });
    } catch {
      // WebSocket unavailable — HTTP REST polling keeps chat live
    }
  }

  async function connectRoom(reference, email, options = {}) {
    const cleanRef = String(reference || "").trim().toUpperCase();
    const cleanEmail = String(email || "").trim();
    if (!cleanRef) return;

    activeRef = cleanRef;
    activeEmail = cleanEmail;
    setError(lookupError, "");
    setError(chatError, "");
    disconnectRealtime();

    const oldBtnText = lookupSubmit ? lookupSubmit.textContent : "";
    if (lookupSubmit) {
      lookupSubmit.disabled = true;
      lookupSubmit.textContent = "Membuka ruang chat...";
    }

    try {
      // Load via HTTP REST first so Live Chat opens immediately on BOTH localhost & Vercel Serverless
      const data = await fetchRoomViaRest(cleanRef, cleanEmail);
      saveLastOrder(data.order.reference, cleanEmail || data.order.email);
      lookupForm.hidden = true;
      orderView.hidden = false;
      renderOrderState(data.order);
      renderAllMessages(data.messages || []);
      startRestPolling(cleanRef, cleanEmail);
      attachOptionalWebSocket(cleanRef, cleanEmail);
      setTimeout(() => chatInput?.focus(), 60);
    } catch (err) {
      activeRef = "";
      lookupForm.hidden = false;
      orderView.hidden = true;
      if (!options.silentOnMissing) {
        setError(lookupError, err.message || "Gagal membuka pesanan. Periksa kode referensi & email.");
      }
    } finally {
      if (lookupSubmit) {
        lookupSubmit.disabled = false;
        lookupSubmit.textContent = oldBtnText || "Buka Ruang Pesanan & Chat ↗";
      }
    }
  }

  function openOrderHubFor(reference, email) {
    openModal("orderHubModal");
    if (reference) {
      refInput.value = reference;
      if (email) emailInput.value = email;
      connectRoom(reference, email || "");
      return;
    }
    const last = getLastOrder();
    if (last && last.reference) {
      refInput.value = last.reference;
      if (last.email) emailInput.value = last.email;
      connectRoom(last.reference, last.email || "", { silentOnMissing: true });
    } else {
      lookupForm.hidden = false;
      orderView.hidden = true;
      setError(lookupError, "");
    }
  }

  openBtn?.addEventListener("click", () => openOrderHubFor("", ""));

  quickConsultBtn?.addEventListener("click", () => {
    closeModal("orderHubModal");
    openModal("consultationModal");
  });

  document.addEventListener("modal:closed", event => {
    if (event.detail?.id === "orderHubModal") {
      disconnectRealtime();
    }
  });

  lookupForm?.addEventListener("submit", event => {
    event.preventDefault();
    const ref = refInput.value.trim().toUpperCase();
    const email = emailInput.value.trim();
    if (!ref) {
      setError(lookupError, "Masukkan kode referensi pesanan terlebih dahulu.");
      return;
    }
    connectRoom(ref, email);
  });

  switchBtn?.addEventListener("click", () => {
    disconnectRealtime();
    activeRef = "";
    orderView.hidden = true;
    lookupForm.hidden = false;
    setError(lookupError, "");
    setError(chatError, "");
    refInput.focus();
  });

  chatForm?.addEventListener("submit", async event => {
    event.preventDefault();
    const text = chatInput.value.trim();
    if (!text || !activeRef) return;
    setError(chatError, "");
    chatInput.value = "";

    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({
        type: "chat:send",
        reference: activeRef,
        email: activeEmail,
        message: text,
      }));
      return;
    }

    if (chatSendBtn) chatSendBtn.disabled = true;
    try {
      const res = await postJSON(`/api/orders/${encodeURIComponent(activeRef)}/chat/`, {
        message: text,
        email: activeEmail,
      });
      if (res.message) appendSingleMessage(res.message);
    } catch (err) {
      chatInput.value = text;
      setError(chatError, err.message || "Pesan gagal dikirim.");
    } finally {
      if (chatSendBtn) chatSendBtn.disabled = false;
      chatInput?.focus();
    }
  });

  // Handle homepage query parameters after payment redirect or dashboard chat link
  const params = new URLSearchParams(window.location.search);
  const paymentState = (params.get("payment") || "").trim().toLowerCase();
  const returnedOrderId = (params.get("order_id") || "").trim().toUpperCase();
  const txStatus = (params.get("transaction_status") || "").trim().toLowerCase();
  const deepChatRef = (params.get("order_chat") || "").trim().toUpperCase();

  if (paymentState && returnedOrderId && banner) {
    saveLastOrder(returnedOrderId, "");
    banner.hidden = false;
    window.scrollTo({ top: 0, behavior: "smooth" });

    const isSettledFromQuery =
      paymentState === "success" ||
      txStatus === "settlement" ||
      txStatus === "capture";

    if (isSettledFromQuery) {
      bannerEyebrow.textContent = "PEMBAYARAN BERHASIL";
      bannerTitle.textContent = "Pembayaran diterima! Kamu kembali di halaman utama.";
      bannerDesc.textContent = `Kode pesanan ${returnedOrderId}. Pantau info penyelesaian layanan dan chat tim Socialyze kapan saja.`;
      syncOrderPaymentStatus(returnedOrderId);
    } else if (paymentState === "pending" || txStatus === "pending") {
      bannerEyebrow.textContent = "MENUNGGU PEMBAYARAN";
      bannerTitle.textContent = "Pesanan tercatat! Selesaikan pembayaran Midtrans kamu.";
      bannerDesc.textContent = `Kode pesanan ${returnedOrderId}. Status akan diperbarui otomatis dan kamu dapat menghubungi tim lewat Live Chat.`;
      syncOrderPaymentStatus(returnedOrderId).then(latest => {
        if (latest?.paymentStatus === "Lunas") {
          bannerEyebrow.textContent = "PEMBAYARAN BERHASIL";
          bannerTitle.textContent = "Pembayaran berhasil dikonfirmasi! Kamu kembali di halaman utama.";
        }
      });
    } else if (paymentState === "finish") {
      bannerEyebrow.textContent = "KEMBALI DARI MIDTRANS";
      bannerTitle.textContent = "Terima kasih! Pembayaran kamu sedang diverifikasi.";
      bannerDesc.textContent = `Kode pesanan ${returnedOrderId}. Buka Info & Live Chat untuk memantau pengerjaan layananmu.`;
      const verifyFinish = async () => {
        const latest = await syncOrderPaymentStatus(returnedOrderId);
        if (latest?.paymentStatus === "Lunas") {
          bannerEyebrow.textContent = "PEMBAYARAN BERHASIL";
          bannerTitle.textContent = "Pembayaran berhasil dikonfirmasi! Kamu kembali di halaman utama.";
          return true;
        }
        return false;
      };
      verifyFinish().then(done => {
        if (!done) setTimeout(verifyFinish, 2500);
      });
    } else {
      bannerEyebrow.textContent = "PESANAN & PEMBAYARAN TERCATAT";
      bannerTitle.textContent = "Terima kasih! Pesanan layanan kamu telah diterima.";
      bannerDesc.textContent = `Kode pesanan ${returnedOrderId}. Kamu bisa memantau info penyelesaian layanan atau langsung Live Chat dengan tim Socialyze.`;
    }

    bannerOpenHub?.addEventListener("click", () => {
      const last = getLastOrder();
      openOrderHubFor(returnedOrderId, last?.email || "");
    });
    bannerClose?.addEventListener("click", () => {
      banner.hidden = true;
    });

    window.history.replaceState({}, "", "/");
  }

  if (deepChatRef) {
    const last = getLastOrder();
    openOrderHubFor(deepChatRef, last?.email || "");
    window.history.replaceState({}, "", "/");
  }
})();

/* Articles Category Filter & Safe Reader Modal */
(function initArticlesSection() {
  const dataEl = document.getElementById("articlesData");
  let articlesList = [];
  if (dataEl) {
    try {
      articlesList = JSON.parse(dataEl.textContent || "[]");
    } catch {
      articlesList = [];
    }
  }
  const byId = new Map(articlesList.map(a => [String(a.id), a]));

  $$(".article-filter-btn").forEach(btn => {
    btn.addEventListener("click", () => {
      $$(".article-filter-btn").forEach(b => b.classList.toggle("active", b === btn));
      const filter = btn.dataset.articleFilter;
      $$(".article-card").forEach(card => {
        card.hidden = filter !== "all" && card.dataset.articleCategory !== filter;
      });
    });
  });

  const readerImg = $("#articleReaderImage");
  const readerCat = $("#articleReaderCategory");
  const readerMeta = $("#articleReaderMeta");
  const readerTitle = $("#articleReaderTitle");
  const readerBody = $("#articleReaderBody");
  const readerConsult = $("#articleReaderConsult");

  document.addEventListener("click", event => {
    const trigger = event.target.closest("[data-open-article]");
    if (!trigger) return;
    const article = byId.get(String(trigger.dataset.openArticle));
    if (!article) return;

    if (readerImg) {
      readerImg.src = article.cover_image || "/static/website/images/porto-1.jpg";
      readerImg.alt = article.title || "Sampul artikel";
    }
    if (readerCat) readerCat.textContent = article.category || "Artikel";
    if (readerMeta) {
      readerMeta.textContent = `${article.author || "Tim Socialyze"} · ${article.date || ""} · ${article.read_time || ""}`;
    }
    if (readerTitle) readerTitle.textContent = article.title || "";
    if (readerBody) {
      readerBody.textContent = "";
      const paragraphs = String(article.content || "")
        .split(/\r?\n\s*\r?\n|\r?\n/)
        .map(p => p.trim())
        .filter(Boolean);
      paragraphs.forEach(text => {
        const p = document.createElement("p");
        p.textContent = text;
        readerBody.appendChild(p);
      });
    }
    openModal("articleModal");
  });

  readerConsult?.addEventListener("click", () => {
    closeModal("articleModal");
    openModal("consultationModal");
  });
})();


