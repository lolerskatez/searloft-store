/* Searloft storefront — no framework, no build step.
   Cart lives in localStorage; checkout hands off to a Stripe Payment Link. */
(function () {
  "use strict";

  var CART_KEY = "searloft.cart.v1";
  var state = { data: null, cart: {} };

  /* ---------- helpers ---------- */
  function money(n) {
    return "$" + Number(n).toFixed(2);
  }
  function el(sel, root) {
    return (root || document).querySelector(sel);
  }
  function els(sel, root) {
    return Array.prototype.slice.call((root || document).querySelectorAll(sel));
  }
  function loadCart() {
    try {
      state.cart = JSON.parse(localStorage.getItem(CART_KEY) || "{}") || {};
    } catch (e) {
      state.cart = {};
    }
  }
  function saveCart() {
    try {
      localStorage.setItem(CART_KEY, JSON.stringify(state.cart));
    } catch (e) {
      /* private mode: cart is session-only */
    }
  }
  function configd(link) {
    return typeof link === "string" && /^https:\/\/buy\.stripe\.com\//.test(link);
  }

  /* ---------- cart model ---------- */
  function items() {
    return state.data.products
      .filter(function (p) {
        return state.cart[p.id] > 0;
      })
      .map(function (p) {
        return { product: p, qty: state.cart[p.id] };
      });
  }
  function totals() {
    var it = items();
    var count = it.reduce(function (n, i) {
      return n + i.qty;
    }, 0);
    var subtotal = it.reduce(function (n, i) {
      return n + i.product.price * i.qty;
    }, 0);
    return { count: count, subtotal: subtotal };
  }

  /* ---------- rendering ---------- */
  function renderBundles() {
    var host = el("#bundles");
    if (!host) return;
    host.innerHTML = state.data.products
      .map(function (p) {
        var parts = Number(p.price).toFixed(2).split(".");
        return (
          '<article class="bundle' + (p.best ? " best" : "") + '">' +
          "<h3>" + p.name + "</h3>" +
          '<p class="sub">' + p.bullets[0] + "</p>" +
          '<div class="amt"><sup>$</sup>' + parts[0] + "<small>." + parts[1] + "</small></div>" +
          '<div class="per">' + p.per_unit +
          (p.compare_at > p.price ? " · <s>" + money(p.compare_at) + "</s>" : "") + "</div>" +
          "<ul>" +
          p.bullets
            .slice(1, 5)
            .map(function (b) {
              return "<li>" + b + "</li>";
            })
            .join("") +
          "</ul>" +
          '<button class="cta" data-add="' + p.id + '">Add to cart</button>' +
          "</article>"
        );
      })
      .join("");
  }

  function renderCart() {
    var t = totals();
    var it = items();
    els("[data-cart-count]").forEach(function (n) {
      n.textContent = t.count;
      n.hidden = t.count === 0;
    });
    var body = el("#cartBody");
    var foot = el("#cartFoot");
    if (!body) return;

    if (!t.count) {
      body.innerHTML =
        '<p class="empty">Your cart is empty.<br><br>' +
        '<button class="cta ghost" data-close>Browse the grill</button></p>';
      if (foot) foot.hidden = true;
      return;
    }

    body.innerHTML = it
      .map(function (i) {
        return (
          '<div class="line-item">' +
          '<img src="assets/grill2.jpg" alt="">' +
          '<div class="li-main"><h4>' + i.product.name + "</h4>" +
          '<div class="li-sub">' + money(i.product.price) + " each</div>" +
          '<div class="qty"><button data-qty="' + i.product.id + ',-1" aria-label="Remove one">&minus;</button>' +
          "<span>" + i.qty + "</span>" +
          '<button data-qty="' + i.product.id + ',1" aria-label="Add one">+</button></div></div>' +
          '<div><strong>' + money(i.product.price * i.qty) + "</strong></div>" +
          "</div>"
        );
      })
      .join("");

    if (foot) {
      foot.hidden = false;
      el("#cartSubtotal", foot).textContent = money(t.subtotal);
      el("#cartShip", foot).textContent = "Free";
      el("#cartTotal", foot).textContent = money(t.subtotal);

      /* Nudge: two solo units cost more than the Duo bundle. */
      var solo = state.cart["grill-solo"] || 0;
      var duo = state.data.products.filter(function (p) {
        return p.id === "grill-duo";
      })[0];
      var soloP = state.data.products.filter(function (p) {
        return p.id === "grill-solo";
      })[0];
      var up = el("#upsell", foot);
      if (up && duo && soloP) {
        var showUpsell = solo >= 2 && !state.cart["grill-duo"] && !state.cart["grill-kit"];
        up.hidden = !showUpsell;
        if (showUpsell) {
          el("#upsellSave", foot).textContent = money(solo * soloP.price - duo.price);
        }
      }
    }
  }

  /* Swap every solo unit for the equivalent number of Duo bundles. */
  function applyUpsell() {
    var solo = state.cart["grill-solo"] || 0;
    if (solo < 2) return;
    var pairs = Math.floor(solo / 2);
    var remainder = solo % 2;
    delete state.cart["grill-solo"];
    state.cart["grill-duo"] = (state.cart["grill-duo"] || 0) + pairs;
    if (remainder) state.cart["grill-solo"] = remainder;
    saveCart();
    renderCart();
  }

  /* ---------- drawer ---------- */
  function openDrawer() {
    el("#scrim").classList.add("on");
    el("#drawer").classList.add("on");
    document.body.style.overflow = "hidden";
    el("#drawer").setAttribute("aria-hidden", "false");
  }
  function closeDrawer() {
    el("#scrim").classList.remove("on");
    el("#drawer").classList.remove("on");
    document.body.style.overflow = "";
    el("#drawer").setAttribute("aria-hidden", "true");
  }
  function closeModal() {
    var g = el("#gate");
    if (g) g.hidden = true;
    var s2 = el("#scrim2");
    if (s2) s2.classList.remove("on");
    document.body.style.overflow = "";
  }
  function openGate() {
    var g = el("#gate");
    if (!g) return;
    g.hidden = false;
    var s2 = el("#scrim2");
    if (s2) s2.classList.add("on");
    document.body.style.overflow = "hidden";
  }

  /* ---------- checkout ---------- */
  function checkout() {
    var it = items();
    if (!it.length) return;

    /* Stripe Payment Links are one link per SKU, so the target path is a
       single-SKU cart. Mixed carts fall back to an email order. */
    var allLinked = it.every(function (i) {
      return configd(i.product.stripe_link);
    });

    if (it.length === 1 && allLinked) {
      location.href = it[0].product.stripe_link;
      return;
    }
    openGate();
  }

  function mailtoOrder() {
    var t = totals();
    var lines = items()
      .map(function (i) {
        return i.qty + " x " + i.product.name + " — " + money(i.product.price * i.qty);
      })
      .join("\n");
    var body =
      "Order request\n\n" + lines + "\n\nTotal: " + money(t.subtotal) +
      "\n\nShip to:\nName:\nStreet:\nCity / State / ZIP:\n\n" +
      "We'll email a secure payment link within 1 business hour.";
    location.href =
      "mailto:" + state.data.order_fallback_email +
      "?subject=" + encodeURIComponent("Order — " + t.count + " item(s), " + money(t.subtotal)) +
      "&body=" + encodeURIComponent(body);
  }

  /* ---------- events ---------- */
  function bind() {
    document.addEventListener("click", function (e) {
      var t = e.target.closest("[data-add],[data-qty],[data-close],[data-open-cart],[data-buy],[data-close-modal],[data-upsell]");
      if (!t) return;

      if (t.hasAttribute("data-upsell")) {
        applyUpsell();
        return;
      }
      if (t.hasAttribute("data-add")) {
        var id = t.getAttribute("data-add");
        state.cart[id] = (state.cart[id] || 0) + 1;
        saveCart();
        renderCart();
        openDrawer();
        return;
      }
      if (t.hasAttribute("data-buy")) {
        var bid = t.getAttribute("data-buy");
        state.cart[bid] = (state.cart[bid] || 0) + 1;
        saveCart();
        renderCart();
        closeDrawer();
        checkout();
        return;
      }
      if (t.hasAttribute("data-qty")) {
        var parts = t.getAttribute("data-qty").split(",");
        var qid = parts[0];
        var delta = parseInt(parts[1], 10);
        state.cart[qid] = (state.cart[qid] || 0) + delta;
        if (state.cart[qid] <= 0) delete state.cart[qid];
        saveCart();
        renderCart();
        return;
      }
      if (t.hasAttribute("data-close-modal")) {
        closeModal();
        return;
      }
      if (t.hasAttribute("data-close")) {
        closeDrawer();
        closeModal();
        return;
      }
      if (t.hasAttribute("data-open-cart")) {
        openDrawer();
        return;
      }
    });

    els("[data-checkout]").forEach(function (b) {
      b.addEventListener("click", checkout);
    });
    els("[data-mailto]").forEach(function (b) {
      b.addEventListener("click", mailtoOrder);
    });
    el("#scrim").addEventListener("click", closeDrawer);
    var s2 = el("#scrim2");
    if (s2) s2.addEventListener("click", closeModal);
    document.addEventListener("keydown", function (e) {
      if (e.key === "Escape") {
        closeDrawer();
        closeModal();
      }
    });
  }

  /* ---------- boot ---------- */
  fetch("data/products.json", { cache: "no-cache" })
    .then(function (r) {
      return r.json();
    })
    .then(function (data) {
      state.data = data;
      loadCart();
      renderBundles();
      renderCart();
      bind();
      document.documentElement.classList.add("ready");
      els("[data-cutoff]").forEach(function (n) {
        n.textContent = data.cutoff_note;
      });
    })
    .catch(function () {
      var host = el("#bundles");
      if (host)
        host.innerHTML =
          '<p class="empty">Catalog failed to load. Refresh, or email ' +
          '<a href="mailto:orders@searloft.example">orders@searloft.example</a>.</p>';
    });
})();
