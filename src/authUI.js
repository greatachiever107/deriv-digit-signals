import { supabaseConfigured, setRememberMe } from './supabaseClient.js';
import {
  authState,
  onAuthChange,
  signIn,
  signUp,
  signOut,
  requestPasswordReset,
  updatePassword,
  isSubscribed,
  refreshProfile,
} from './auth.js';
import { authFetch, publicFetch } from './backendHttp.js';
import { TERMS_HTML, PRIVACY_HTML } from './legalContent.js';

function openLegalModal(title, bodyHtml) {
  const existing = document.getElementById('legal-modal-overlay');
  if (existing) existing.remove();

  const overlay = document.createElement('div');
  overlay.id = 'legal-modal-overlay';
  overlay.className = 'legal-modal-overlay';
  overlay.innerHTML = `
    <div class="legal-modal" role="dialog" aria-modal="true" aria-label="${title}">
      <div class="legal-modal-header">
        <h3>${title}</h3>
        <button class="legal-modal-close" aria-label="Close">&times;</button>
      </div>
      <div class="legal-modal-body">${bodyHtml}</div>
    </div>
  `;
  document.body.appendChild(overlay);

  function close() { overlay.remove(); document.removeEventListener('keydown', onKey); }
  function onKey(e) { if (e.key === 'Escape') close(); }

  overlay.addEventListener('click', (e) => { if (e.target === overlay) close(); });
  overlay.querySelector('.legal-modal-close').addEventListener('click', close);
  document.addEventListener('keydown', onKey);
}

// Which screen within the signed-out flow is showing. Reset on every full
// re-render trigger (auth state change), not persisted -- a page reload
// always starts back at 'signin', except password-recovery links, which
// auth.js detects independently via authState.passwordRecovery.
let screen = 'signin'; // 'signin' | 'signup' | 'forgot'
let formError = '';
let formBusy = false;
let checkoutBusy = false;
let cryptoOpen = false;
let cryptoBusy = false;
let cryptoInfo = null; // { walletAddress, priceUsdt, network, accessDays } -- fetched once, lazily
let cryptoInfoLoading = false;
let cryptoInfoFailed = false; // true only after all retries are exhausted, so we can show a manual retry option

// Retries a few times with backoff before giving up -- Render's free tier
// spins the backend down after inactivity, so the first request after a
// while can take 30-60s to wake it up. A single unretried attempt was
// silently failing and just hiding the crypto payment option with no way
// back short of a full page reload.
function fetchCryptoInfoWithRetry(attempt = 0) {
  const delays = [0, 4000, 10000]; // immediate, then +4s, then +10s
  return publicFetch('/api/billing/crypto/info').catch((err) => {
    if (attempt < delays.length - 1) {
      return new Promise((resolve) => setTimeout(resolve, delays[attempt + 1]))
        .then(() => fetchCryptoInfoWithRetry(attempt + 1));
    }
    throw err;
  });
}
let activeRender = null; // set by mountGate -- lets the async crypto-info fetch below trigger a re-render once it lands

function configWarningHtml() {
  return `
    <div class="note" style="margin:0 0 20px;">
      <b>Not configured yet.</b> Login won't work until <code>VITE_SUPABASE_URL</code> and
      <code>VITE_SUPABASE_ANON_KEY</code> are set -- see AUTH_BILLING_SETUP.md at the project root.
    </div>
  `;
}

function checkoutStatusFromUrl() {
  const params = new URLSearchParams(window.location.search);
  return params.get('checkout'); // 'success' | 'cancelled' | null
}

function buildCryptoSectionHtml() {
  const { walletAddress, priceUsdt, network, accessDays } = cryptoInfo;
  return `
    <div class="crypto-section">
      <div class="sub" style="margin-bottom:6px;">
        Send exactly <b>${priceUsdt} USDT</b> on <b>${network}</b> to the address below.
        This activates access for ${accessDays} days -- it's a one-time payment, not
        auto-renewing, so you'll pay again to extend once it runs out.
      </div>
      <div class="crypto-address-row">
        <code class="crypto-address">${walletAddress}</code>
        <button type="button" id="crypto-copy" class="account-btn">Copy</button>
      </div>
      <div class="auth-error" style="margin:12px 0;">
        Only send USDT on <b>BNB Smart Chain (BEP-20)</b>. Sending on any other network, or
        sending a different token, cannot be recovered. Crypto payments are final --
        there are no refunds.
      </div>
      <label class="lbl">Transaction hash (after sending)</label>
      <input type="text" id="crypto-tx-input" class="auth-input" placeholder="0x..." />
      <button type="button" id="crypto-verify-btn" class="auth-submit" ${cryptoBusy ? 'disabled' : ''}>
        ${cryptoBusy ? 'Verifying...' : 'Verify payment'}
      </button>
    </div>
  `;
}

export function mountGate(container) {
  let lastScreenType = null;

  function currentScreenType() {
    if (!supabaseConfigured) return 'config-warning';
    if (!authState.ready) return 'loading';
    if (authState.passwordRecovery) return 'reset';
    if (!authState.session) return 'signedout';
    return 'subscribe';
  }

  function render() {
    const type = currentScreenType();
    container.innerHTML = '';
    const wrap = buildScreen();
    container.appendChild(wrap);
    if (type === lastScreenType) {
      const card = wrap.querySelector('.auth-card');
      if (card) card.style.animation = 'none';
    }
    lastScreenType = type;
  }

  function buildScreen() {
    const wrap = document.createElement('div');
    wrap.className = 'auth-wrap';

    if (!supabaseConfigured) {
      wrap.innerHTML = configWarningHtml();
      return wrap;
    }

    if (!authState.ready) {
      wrap.innerHTML = `<div class="auth-card"><div class="sub">Loading...</div></div>`;
      return wrap;
    }

    if (authState.passwordRecovery) {
      wrap.appendChild(buildResetPasswordCard());
      return wrap;
    }

    if (!authState.session) {
      wrap.appendChild(buildSignedOutCard());
      return wrap;
    }

    // Signed in but not subscribed
    wrap.appendChild(buildSubscribeCard());
    return wrap;
  }

  function buildSignedOutCard() {
    const card = document.createElement('div');
    card.className = 'auth-card';

    const isSignup = screen === 'signup';
    const isForgot = screen === 'forgot';

    card.innerHTML = `
      <div class="auth-tabs">
        <button class="auth-tab ${!isSignup && !isForgot ? 'active' : ''}" data-screen="signin"><i class="ti ti-user" aria-hidden="true"></i> Sign in</button>
        <button class="auth-tab ${isSignup ? 'active' : ''}" data-screen="signup"><i class="ti ti-user-plus" aria-hidden="true"></i> Create account</button>
      </div>
      ${isForgot ? `
        <h2 style="margin-top:18px;">Reset your password</h2>
        <div class="sub" style="margin-bottom:16px;">Enter your account email and we'll send you a reset link.</div>
        <form id="auth-form">
          <label class="lbl">Email</label>
          <div class="auth-input-group">
            <i class="ti ti-mail" aria-hidden="true"></i>
            <input type="email" name="email" required autocomplete="email" class="auth-input" placeholder="Enter your email" />
          </div>
          ${formError ? `<div class="auth-error">${formError}</div>` : ''}
          <button type="submit" class="auth-submit" ${formBusy ? 'disabled' : ''}>${formBusy ? 'Sending...' : 'Send reset link'}</button>
        </form>
        <div class="auth-switch"><a href="#" id="auth-back">Back to sign in</a></div>
      ` : `
        <div class="auth-card-heading-row" style="margin-top:18px;">
          <h2>${isSignup ? 'Create your account' : 'Welcome back'}</h2>
          <i class="ti ti-activity" aria-hidden="true"></i>
        </div>
        <div class="sub" style="margin-bottom:16px;">${isSignup ? 'Start your subscription to unlock the live tools.' : 'Sign in to access your dashboard.'}</div>
        <form id="auth-form">
          <label class="lbl">Email</label>
          <div class="auth-input-group">
            <i class="ti ti-mail" aria-hidden="true"></i>
            <input type="email" name="email" required autocomplete="email" class="auth-input" placeholder="Enter your email" />
          </div>
          <label class="lbl" style="margin-top:10px;display:block;">Password</label>
          <div class="auth-input-group">
            <i class="ti ti-lock" aria-hidden="true"></i>
            <input type="password" name="password" required minlength="6" autocomplete="${isSignup ? 'new-password' : 'current-password'}" class="auth-input" placeholder="Enter your password" id="password-field" />
            <button type="button" class="toggle-visibility" id="toggle-password-visibility" aria-label="Show password"><i class="ti ti-eye" aria-hidden="true"></i></button>
          </div>
          ${!isSignup ? `
            <div class="auth-row-between">
              <label class="auth-remember"><input type="checkbox" name="remember" checked /> Remember me</label>
              <a href="#" id="auth-forgot" class="auth-forgot-link">Forgot password?</a>
            </div>
          ` : ''}
          ${formError ? `<div class="auth-error">${formError}</div>` : ''}
          <button type="submit" class="auth-submit" ${formBusy ? 'disabled' : ''}>${formBusy ? 'Please wait...' : (isSignup ? 'Create account' : 'Sign in')}</button>
        </form>
        <div class="auth-terms">By ${isSignup ? 'creating an account' : 'signing in'}, you agree to our <a href="#" id="link-terms">Terms of Service</a> and <a href="#" id="link-privacy">Privacy Policy</a>.</div>
      `}
    `;

    card.querySelectorAll('.auth-tab').forEach((btn) => {
      btn.addEventListener('click', () => {
        screen = btn.dataset.screen;
        formError = '';
        render();
      });
    });

    const backLink = card.querySelector('#auth-back');
    if (backLink) backLink.addEventListener('click', (e) => { e.preventDefault(); screen = 'signin'; formError = ''; render(); });

    const forgotLink = card.querySelector('#auth-forgot');
    if (forgotLink) forgotLink.addEventListener('click', (e) => { e.preventDefault(); screen = 'forgot'; formError = ''; render(); });

    const toggleBtn = card.querySelector('#toggle-password-visibility');
    if (toggleBtn) {
      toggleBtn.addEventListener('click', () => {
        const field = card.querySelector('#password-field');
        const showing = field.type === 'text';
        field.type = showing ? 'password' : 'text';
        toggleBtn.innerHTML = showing ? '<i class="ti ti-eye" aria-hidden="true"></i>' : '<i class="ti ti-eye-off" aria-hidden="true"></i>';
        toggleBtn.setAttribute('aria-label', showing ? 'Show password' : 'Hide password');
      });
    }

    const cryptoRetryLink = card.querySelector('#crypto-retry-link');
    if (cryptoRetryLink) cryptoRetryLink.addEventListener('click', (e) => {
      e.preventDefault();
      cryptoInfoFailed = false;
      if (activeRender) activeRender();
    });

    const termsLink = card.querySelector('#link-terms');
    if (termsLink) termsLink.addEventListener('click', (e) => { e.preventDefault(); openLegalModal('Terms of Service', TERMS_HTML); });

    const privacyLink = card.querySelector('#link-privacy');
    if (privacyLink) privacyLink.addEventListener('click', (e) => { e.preventDefault(); openLegalModal('Privacy Policy', PRIVACY_HTML); });

    const form = card.querySelector('#auth-form');
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const data = new FormData(form);
      const email = data.get('email');
      const password = data.get('password');
      formError = '';
      formBusy = true;
      render();

      try {
        if (isForgot) {
          const { error } = await requestPasswordReset(email);
          if (error) throw error;
          formBusy = false;
          screen = 'signin';
          formError = '';
          render();
          window.alert('Check your email for a password reset link.');
          return;
        }
        if (!isSignup) setRememberMe(data.get('remember') === 'on');
        const { error } = isSignup ? await signUp(email, password) : await signIn(email, password);
        if (error) throw error;
        if (isSignup) {
          formBusy = false;
          render();
          window.alert('Account created -- check your email to confirm it, then sign in.');
          screen = 'signin';
          render();
          return;
        }
        // onAuthChange listener re-renders the whole gate on success
      } catch (err) {
        formError = err.message || 'Something went wrong.';
        formBusy = false;
        render();
      }
    });

    return card;
  }

  function buildResetPasswordCard() {
    const card = document.createElement('div');
    card.className = 'auth-card';
    card.innerHTML = `
      <h2>Set a new password</h2>
      <div class="sub" style="margin-bottom:16px;">Choose a new password for your account.</div>
      <form id="reset-form">
        <label class="lbl">New password</label>
        <input type="password" name="password" required minlength="6" autocomplete="new-password" class="auth-input" />
        ${formError ? `<div class="auth-error">${formError}</div>` : ''}
        <button type="submit" class="auth-submit" ${formBusy ? 'disabled' : ''}>${formBusy ? 'Saving...' : 'Save new password'}</button>
      </form>
    `;
    const form = card.querySelector('#reset-form');
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const password = new FormData(form).get('password');
      formError = '';
      formBusy = true;
      render();
      const { error } = await updatePassword(password);
      formBusy = false;
      if (error) {
        formError = error.message;
        render();
        return;
      }
      window.alert('Password updated -- you\'re signed in.');
      render();
    });
    return card;
  }

  function buildSubscribeCard() {
    const card = document.createElement('div');
    card.className = 'auth-card';
    card.style.maxWidth = '440px';

    if (!cryptoInfo && !cryptoInfoLoading) {
      cryptoInfoLoading = true;
      cryptoInfoFailed = false;
      fetchCryptoInfoWithRetry()
        .then((info) => { cryptoInfo = info; })
        .catch(() => { cryptoInfo = null; cryptoInfoFailed = true; })
        .finally(() => { cryptoInfoLoading = false; if (activeRender) activeRender(); });
    }

    const status = checkoutStatusFromUrl();
    const cancelledNote = status === 'cancelled'
      ? `<div class="auth-error" style="margin-bottom:14px;">Checkout was cancelled -- no charge was made.</div>` : '';

    const cryptoAvailable = cryptoInfo && cryptoInfo.walletAddress;

    card.innerHTML = `
      <div class="auth-lock-badge"><i class="ti ti-lock" aria-hidden="true"></i></div>
      <h2 style="text-align:center;">Subscribe to continue</h2>
      <div class="sub" style="margin-bottom:16px;text-align:center;">
        Signed in as <b>${authState.session.user.email}</b>. A subscription is required to access the live tools.
      </div>
      ${cancelledNote}
      <button id="checkout-btn" class="auth-submit" ${checkoutBusy ? 'disabled' : ''}>${checkoutBusy ? 'Redirecting...' : '<i class="ti ti-credit-card" aria-hidden="true"></i> Pay with Card or M-Pesa (Coming soon)'}</button>

      ${cryptoInfoFailed ? `
        <div class="sub" style="text-align:center;margin-top:12px;font-size:13px;">
          Couldn't load USDT payment details. <a href="#" id="crypto-retry-link">Try again</a>
        </div>
      ` : ''}
      ${cryptoAvailable ? `
        <button id="crypto-toggle" class="auth-submit" style="margin-top:10px;background:var(--panel-2);color:inherit;">
          <i class="ti ti-coin" aria-hidden="true"></i> ${cryptoOpen ? 'Hide USDT payment option' : 'Pay with USDT instead'}
        </button>
        ${cryptoOpen ? buildCryptoSectionHtml() : ''}
      ` : ''}

      <div class="auth-switch"><a href="#" id="signout-link">Sign out</a></div>
      ${formError ? `<div class="auth-error" style="margin-top:12px;">${formError}</div>` : ''}
    `;

    card.querySelector('#checkout-btn').addEventListener('click', async () => {
      formError = '';
      checkoutBusy = true;
      render();
      try {
        const { url } = await authFetch('/api/billing/paystack/checkout', { method: 'POST' });
        window.location.href = url;
      } catch (err) {
        formError = err.message;
        checkoutBusy = false;
        render();
      }
    });

    const cryptoToggle = card.querySelector('#crypto-toggle');
    if (cryptoToggle) {
      cryptoToggle.addEventListener('click', () => {
        cryptoOpen = !cryptoOpen;
        formError = '';
        render();
      });
    }

    const copyBtn = card.querySelector('#crypto-copy');
    if (copyBtn) {
      copyBtn.addEventListener('click', () => {
        navigator.clipboard?.writeText(cryptoInfo.walletAddress);
        copyBtn.textContent = 'Copied!';
        setTimeout(() => { copyBtn.textContent = 'Copy'; }, 1500);
      });
    }

    const verifyBtn = card.querySelector('#crypto-verify-btn');
    if (verifyBtn) {
      verifyBtn.addEventListener('click', async () => {
        const input = card.querySelector('#crypto-tx-input');
        const txHash = input.value.trim();
        if (!txHash) { formError = 'Enter the transaction hash from your USDT payment.'; render(); return; }
        formError = '';
        cryptoBusy = true;
        render();
        try {
          await authFetch('/api/billing/crypto/submit', { method: 'POST', body: JSON.stringify({ txHash }) });
          await refreshProfile();
          cryptoBusy = false;
          // A successful verify triggers isSubscribed() to flip true, and
          // the onAuthChange-driven render loop swaps the whole gate away
          // -- nothing else to do here.
        } catch (err) {
          formError = err.message;
          cryptoBusy = false;
          render();
        }
      });
    }

    card.querySelector('#signout-link').addEventListener('click', async (e) => {
      e.preventDefault();
      await signOut();
    });

    return card;
  }

  activeRender = render;
  render();
  const unsub = onAuthChange(() => {
    // A fresh auth event (e.g. just signed in) means any stale form state
    // from a previous screen shouldn't carry over.
    formError = '';
    formBusy = false;
    render();
  });

  // If we just landed back from Stripe/Paystack with ?checkout=success,
  // the webhook may take a few seconds to land -- poll the profile briefly
  // so the subscribe screen clears itself without the user reloading.
  let pollTimer = null;
  if (checkoutStatusFromUrl() === 'success') {
    let attempts = 0;
    pollTimer = setInterval(async () => {
      attempts += 1;
      await refreshProfile();
      if (isSubscribed() || attempts > 10) clearInterval(pollTimer);
    }, 2000);
  }

  return () => {
    unsub();
    if (pollTimer) clearInterval(pollTimer);
    if (activeRender === render) activeRender = null;
  };
}

export function mountAccountWidget(container) {
  function daysLeftLabel() {
    const end = authState.profile?.current_period_end;
    if (!end) return '';
    const days = Math.max(0, Math.ceil((new Date(end) - Date.now()) / (24 * 60 * 60 * 1000)));
    return ` . ${days}d left`;
  }

  function render() {
    if (!supabaseConfigured || !authState.session) {
      container.innerHTML = '';
      return;
    }

    const plan = authState.profile?.plan; // 'stripe' | 'paystack' | 'crypto' | null
    const billingLabel = plan === 'paystack' ? 'Cancel plan'
      : plan === 'crypto' ? `Renew (USDT)${daysLeftLabel()}`
      : 'Billing';
    const showBillingBtn = plan === 'stripe' || plan === 'paystack' || plan === 'crypto';

    container.innerHTML = `
      <div class="account-widget">
        <span class="account-email">${authState.session.user.email}</span>
        ${showBillingBtn ? `<button id="billing-btn" class="account-btn">${billingLabel}</button>` : ''}
        <button id="signout-btn" class="account-btn">Sign out</button>
      </div>
    `;
    container.querySelector('#signout-btn').addEventListener('click', () => signOut());

    const billingBtn = container.querySelector('#billing-btn');
    if (!billingBtn) return;

    billingBtn.addEventListener('click', async () => {
      if (plan === 'stripe') {
        billingBtn.disabled = true;
        billingBtn.textContent = '...';
        try {
          const { url } = await authFetch('/api/billing/portal', { method: 'POST' });
          window.location.href = url;
        } catch (err) {
          window.alert(err.message);
          billingBtn.disabled = false;
          billingBtn.textContent = billingLabel;
        }
        return;
      }

      if (plan === 'paystack') {
        if (!window.confirm('Cancel your card/M-Pesa subscription? You\'ll keep access until the current period ends.')) return;
        billingBtn.disabled = true;
        billingBtn.textContent = '...';
        try {
          await authFetch('/api/billing/paystack/cancel', { method: 'POST' });
          await refreshProfile();
          window.alert('Subscription canceled.');
        } catch (err) {
          window.alert(err.message);
        }
        billingBtn.disabled = false;
        render();
        return;
      }

      if (plan === 'crypto') {
        const txHash = window.prompt('Paste the transaction hash of your new USDT payment to extend access:');
        if (!txHash || !txHash.trim()) return;
        billingBtn.disabled = true;
        billingBtn.textContent = 'Verifying...';
        try {
          await authFetch('/api/billing/crypto/submit', { method: 'POST', body: JSON.stringify({ txHash: txHash.trim() }) });
          await refreshProfile();
          window.alert('Payment verified -- access extended.');
        } catch (err) {
          window.alert(err.message);
        }
        billingBtn.disabled = false;
        render();
      }
    });
  }

  render();
  return onAuthChange(render);
}
