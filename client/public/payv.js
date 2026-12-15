/*
 * PayV in the browser.
 *
 *   1. Connect the wallet the merchant will pay from.
 *   2. Ask Kora (which asks INFRA) for a price for THAT wallet. If Kora needs
 *      the merchant's own wallet and this one isn't linked, INFRA says so now,
 *      before anything is signed: link it, then ask again.
 *   3. Sign an x402 version 2 "exact" payment: an EIP-3009
 *      TransferWithAuthorization for exactly the quoted amount to the quoted
 *      address. The facilitator pays gas, so the person only signs. No library
 *      needed: eth_signTypedData_v4 on the injected wallet (MetaMask, Coinbase
 *      Wallet...). The payment echoes INFRA's quote (`accepted`, `resource`,
 *      `extensions`, which carries INFRA's Base builder code).
 */
(function () {
  var root = document.getElementById('payv');
  if (!root) return;

  var base = root.dataset.baseUrl;
  var statusEl = document.getElementById('payv-status');
  var connectBtn = document.getElementById('connect-wallet');
  var payBtn = document.getElementById('pay');
  var linkStep = document.getElementById('step-link');
  var linkBtn = document.getElementById('link');
  var walletLine = document.getElementById('wallet-line');
  var priceLine = document.getElementById('price-line');
  var stepWallet = document.getElementById('step-wallet');
  var stepPay = document.getElementById('step-pay');

  var NETWORKS = {
    // x402 version 2 names networks by CAIP-2 id.
    'eip155:84532': { chainId: 84532, name: 'Base Sepolia', rpc: 'https://sepolia.base.org', explorer: 'https://sepolia.basescan.org', usdc: { name: 'USDC', version: '2' } },
    'eip155:8453': { chainId: 8453, name: 'Base', rpc: 'https://mainnet.base.org', explorer: 'https://basescan.org', usdc: { name: 'USD Coin', version: '2' } },
    // Robinhood Chain (USDG). The signing domain normally arrives in the quote's "extra"; usdc here is the fallback.
    'eip155:4663': { chainId: 4663, name: 'Robinhood Chain', rpc: 'https://rpc.mainnet.chain.robinhood.com', explorer: 'https://robinhoodchain.blockscout.com', usdc: { name: 'Global Dollar', version: '1' } },
    // Solana (USDC, 6 decimals). The wallet decides which cluster it is on; Kora builds the payment for the quoted one.
    'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp': { family: 'solana', name: 'Solana', rpc: 'https://api.mainnet-beta.solana.com', explorer: 'https://solscan.io', decimals: 6 },
    'solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1': { family: 'solana', name: 'Solana Devnet', rpc: 'https://api.devnet.solana.com', explorer: 'https://solscan.io/?cluster=devnet', decimals: 6 },
    'eip155:46630': { chainId: 46630, name: 'Robinhood Chain Testnet', rpc: 'https://rpc.testnet.chain.robinhood.com', explorer: 'https://explorer.testnet.chain.robinhood.com', usdc: { name: 'Global Dollar', version: '1' } },
  };
  var eth = null;   // the Ethereum wallet the person picked
  var sol = null;   // the Solana wallet the person picked (Phantom, Solflare...)
  var family = 'evm'; // which kind of wallet is connected: 'evm' | 'solana'
  var found = [];   // wallets announced by the browser (EIP-6963): [{ name, icon, provider }]
  var account = null;
  var req = null;   // INFRA's payment requirements for this wallet (accepts[0])
  var quote = null; // the rest of INFRA's quote: resource and extensions
  var net = null;
  var options = []; // every way INFRA offered to be paid: [{ requirements, asset_symbol }]
  var choiceBox = document.getElementById('network-choice');
  var solPanel = document.getElementById('solana-token-panel');
  var solTitle = document.getElementById('sol-panel-title');
  var solBoardLink = document.getElementById('sol-board-link');
  var solSubtitle = document.getElementById('sol-panel-subtitle');
  var solList = document.getElementById('sol-token-list');
  var solQuoteBox = document.getElementById('sol-quote-box');
  var solRefreshBtn = document.getElementById('sol-refresh-tokens');
  var solTokens = [];
  var solSelectedToken = null;
  var solConvertQuote = null;
  var baseSelectedToken = null;
  var baseConvertQuote = null;

  // A small spinner, so a wait never looks like a freeze.
  function spinner() {
    var el = document.createElement('span');
    el.className = 'spin';
    el.setAttribute('aria-hidden', 'true');
    return el;
  }
  function say(text, kind, loading) {
    statusEl.className = 'notice ' + (kind || 'info');
    statusEl.textContent = '';
    statusEl.setAttribute('role', 'status');
    statusEl.setAttribute('aria-live', 'polite');
    if (loading) statusEl.appendChild(spinner());
    statusEl.appendChild(document.createTextNode(text));
  }
  // While `on` with a label, the button shows a spinner and the label (a working state);
  // when the work ends, pass on=false and the plain label.
  function busy(btn, on, label, working) {
    btn.disabled = on;
    if (!label) return;
    btn.textContent = '';
    if (on && working !== false) btn.appendChild(spinner());
    btn.appendChild(document.createTextNode(label));
  }
  // Lock the network choice and the wallet button while a payment is under way.
  function lockChoices(locked) {
    var inputs = choiceBox ? choiceBox.querySelectorAll('input') : [];
    for (var i = 0; i < inputs.length; i++) inputs[i].disabled = locked;
    var solInputs = solList ? solList.querySelectorAll('input') : [];
    for (var j = 0; j < solInputs.length; j++) {
      solInputs[j].disabled = locked || solInputs[j].dataset.blocked === '1';
    }
    if (solRefreshBtn) solRefreshBtn.disabled = locked;
    connectBtn.disabled = locked || connectBtn.textContent === 'Connected';
  }
  var leaveGuard = function (e) { e.preventDefault(); e.returnValue = ''; return ''; };
  function hex(bytes) {
    return '0x' + Array.prototype.map.call(bytes, function (b) { return b.toString(16).padStart(2, '0'); }).join('');
  }
  function send(method, url, body) {
    return fetch(url, {
      method: method,
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    }).then(function (r) {
      return r.json().catch(function () { return { ok: false, message: 'Kora sent an unexpected reply. Try again.' }; })
        .then(function (j) { j._status = r.status; return j; });
    });
  }
  function walletError(err) {
    if (err && err.code === 4001) return 'You cancelled in your wallet. Nothing was charged.';
    if (err && err.code === 'WALLET_SILENT') return "Your wallet didn't answer. Nothing was charged. Open your wallet app and look for a waiting request (some wallets only show it once opened), then press the button again.";
    return (err && err.message) ? 'Your wallet said: ' + err.message : 'Your wallet ran into a problem. Try again.';
  }
  // A wallet that never answers (popup hidden, app not opened, dropped session) must not leave the page silent.
  function ask(method, params, ms) {
    return new Promise(function (resolve, reject) {
      var timer = setTimeout(function () { reject({ code: 'WALLET_SILENT', method: method }); }, ms || 60000);
      eth.request({ method: method, params: params }).then(
        function (v) { clearTimeout(timer); resolve(v); },
        function (e) { clearTimeout(timer); reject(e); }
      );
    });
  }
  function within(promise, ms) {
    return new Promise(function (resolve, reject) {
      var timer = setTimeout(function () { reject({ code: 'WALLET_SILENT' }); }, ms || 60000);
      Promise.resolve(promise).then(function (v) { clearTimeout(timer); resolve(v); }, function (e) { clearTimeout(timer); reject(e); });
    });
  }
  function b64(bytes) {
    var bin = '';
    for (var i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    return btoa(bin);
  }
  function fromB64(str) {
    var bin = atob(str);
    var out = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }
  function fmtUsdCompact(n) {
    if (n === null || n === undefined || !isFinite(Number(n))) return '—';
    var v = Number(n);
    if (v >= 1e9) return '$' + (v / 1e9).toFixed(2) + 'B';
    if (v >= 1e6) return '$' + (v / 1e6).toFixed(2) + 'M';
    if (v >= 1e3) return '$' + (v / 1e3).toFixed(1) + 'k';
    return '$' + v.toFixed(2);
  }
  function fmtPrice(p) {
    if (p === null || p === undefined || !isFinite(Number(p))) return '—';
    var v = Number(p);
    if (v >= 1) return '$' + v.toFixed(4).replace(/\.?0+$/, '');
    if (v >= 0.001) return '$' + v.toFixed(6).replace(/\.?0+$/, '');
    return '$' + v.toPrecision(4);
  }
  function solanaClusterName() {
    if (!req || !req.network) return 'mainnet';
    return req.network === 'solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1' ? 'devnet' : 'mainnet';
  }
  function isBaseNetwork() {
    return Boolean(family === 'evm' && req && (req.network === 'eip155:8453' || req.network === 'eip155:84532'));
  }
  function baseNetworkName() {
    if (!req || !req.network) return 'mainnet';
    return req.network === 'eip155:84532' ? 'sepolia' : 'mainnet';
  }
  function supportsMultiToken() {
    return family === 'solana' || isBaseNetwork();
  }
  function toHexQuantity(val) {
    if (val === null || val === undefined || val === '' || val === '0' || val === 0) return '0x0';
    var s = String(val).trim();
    if (/^0x[0-9a-fA-F]+$/.test(s)) return s;
    return '0x' + BigInt(s).toString(16);
  }
  function setPayAssetFact(text) {
    var el = document.getElementById('fact-pay-asset');
    if (el) el.textContent = text;
  }
  function short(a) { return a.slice(0, 6) + '…' + a.slice(-4); }

  // Wallets announce themselves to the page. Ask them to, and collect the answers.
  window.addEventListener('eip6963:announceProvider', function (e) {
    var d = e.detail;
    if (!d || !d.info || !d.provider) return;
    if (found.some(function (w) { return w.id === d.info.uuid; })) return;
    found.push({ id: d.info.uuid, name: d.info.name, icon: d.info.icon, provider: d.provider });
  });
  window.dispatchEvent(new Event('eip6963:requestProvider'));

  // Solana wallets in this browser (they inject their own object; there is no shared announcement).
  function solanaWallets() {
    var list = [];
    var seen = [];
    function add(name, p) { if (p && typeof p.connect === 'function' && seen.indexOf(p) < 0) { seen.push(p); list.push({ name: name, solana: p }); } }
    if (window.phantom && window.phantom.solana && window.phantom.solana.isPhantom) add('Phantom', window.phantom.solana);
    if (window.solflare && window.solflare.isSolflare) add('Solflare', window.solflare);
    if (window.backpack && window.backpack.isBackpack) add('Backpack', window.backpack);
    if (window.solana && window.solana.isPhantom) add('Phantom', window.solana);
    return list;
  }

  // Wallet apps with a browser inside: open this exact page there.
  function appLinks() {
    var here = location.href;
    var enc = encodeURIComponent(here);
    return [
      { name: 'MetaMask', href: 'https://metamask.app.link/dapp/' + here.replace(/^https?:\/\//, '') },
      { name: 'Coinbase Wallet', href: 'https://go.cb-w.com/dapp?cb_url=' + enc },
      { name: 'Trust Wallet', href: 'https://link.trustwallet.com/open_url?coin_id=60&url=' + enc },
      { name: 'OKX Wallet', href: 'okx://wallet/dapp/url?dappUrl=' + enc },
      { name: 'Phantom (Solana)', href: 'https://phantom.app/ul/browse/' + enc + '?ref=' + encodeURIComponent(location.origin) },
    ];
  }

  // WalletConnect: Reown shows its own QR code / wallet list, then hands back a wallet that works like the others.
  function connectWalletConnect() {
    var rpcMap = {};
    var ids = Object.keys(NETWORKS).map(function (k) { rpcMap[NETWORKS[k].chainId] = NETWORKS[k].rpc; return NETWORKS[k].chainId; });
    return window['@walletconnect/ethereum-provider'].EthereumProvider.init({
      projectId: root.dataset.reownProjectId,
      optionalChains: ids,
      rpcMap: rpcMap,
      showQrModal: true,
      metadata: { name: 'Kora', description: 'Pay for your Kora merchant badge', url: location.origin, icons: [] },
    }).then(function (p) {
      return p.connect().then(function () { return p; });
    });
  }

  // The "Connect a wallet" list: wallets found in this browser first, then wallet apps to open this page in.
  function pickWallet() {
    return new Promise(function (resolve, reject) {
      var list = found.slice();
      // A wallet that did not announce itself but injected the old way.
      if (!list.length && window.ethereum) list.push({ name: 'Browser wallet', icon: '', provider: window.ethereum });

      var overlay = document.createElement('div');
      overlay.className = 'wallet-modal';
      var sheet = document.createElement('div');
      sheet.className = 'wallet-sheet';
      overlay.appendChild(sheet);
      function close(err) {
        document.body.removeChild(overlay);
        if (err) reject(err);
      }
      overlay.addEventListener('click', function (e) { if (e.target === overlay) close({ code: 4001 }); });

      var closeBtn = document.createElement('button');
      closeBtn.type = 'button';
      closeBtn.className = 'btn small wallet-close';
      closeBtn.textContent = 'Close';
      closeBtn.addEventListener('click', function () { close({ code: 4001 }); });
      sheet.appendChild(closeBtn);
      var h = document.createElement('h3');
      h.textContent = 'Connect a wallet';
      sheet.appendChild(h);
      var sub = document.createElement('p');
      sub.className = 'muted';
      sub.textContent = 'Pick the wallet you will pay from.';
      sheet.appendChild(sub);

      function group(text) {
        var g = document.createElement('div');
        g.className = 'group';
        g.textContent = text;
        sheet.appendChild(g);
      }
      function icon(src) {
        if (src && /^data:image\//.test(src)) {
          var img = document.createElement('img');
          img.src = src;
          img.alt = '';
          return img;
        }
        var dot = document.createElement('span');
        dot.className = 'dot';
        return dot;
      }

      var solList = window.solanaWeb3 ? solanaWallets() : [];
      if (list.length || solList.length) {
        group('Installed');
        solList.forEach(function (w) {
          var b = document.createElement('button');
          b.type = 'button';
          b.className = 'wallet-row';
          b.appendChild(icon(''));
          var n = document.createElement('span');
          n.textContent = w.name;
          b.appendChild(n);
          var t = document.createElement('span');
          t.className = 'tag';
          t.textContent = 'Solana';
          b.appendChild(t);
          b.addEventListener('click', function () { close(); resolve(w); });
          sheet.appendChild(b);
        });
        list.forEach(function (w) {
          var b = document.createElement('button');
          b.type = 'button';
          b.className = 'wallet-row';
          b.appendChild(icon(w.icon));
          var n = document.createElement('span');
          n.textContent = w.name;
          b.appendChild(n);
          b.addEventListener('click', function () { close(); resolve(w); });
          sheet.appendChild(b);
        });
      }
      // Any other wallet, by QR code or the wallet app on a phone (Reown / WalletConnect).
      var wc = window['@walletconnect/ethereum-provider'];
      var projectId = root.dataset.reownProjectId;
      if (projectId && wc && wc.EthereumProvider) {
        group('Other wallets');
        var other = document.createElement('button');
        other.type = 'button';
        other.className = 'wallet-row';
        other.appendChild(icon(''));
        var on = document.createElement('span');
        on.textContent = 'WalletConnect';
        other.appendChild(on);
        var tag = document.createElement('span');
        tag.className = 'tag';
        tag.textContent = 'QR code or phone';
        other.appendChild(tag);
        other.addEventListener('click', function () {
          close();
          resolve({ name: 'WalletConnect', connect: connectWalletConnect });
        });
        sheet.appendChild(other);
      }
      group(list.length ? 'Open this page in a wallet app' : 'No wallet found in this browser. Open this page in a wallet app');
      appLinks().forEach(function (a) {
        var l = document.createElement('a');
        l.className = 'wallet-row';
        l.href = a.href;
        l.appendChild(icon(''));
        var n = document.createElement('span');
        n.textContent = a.name;
        l.appendChild(n);
        sheet.appendChild(l);
      });
      document.body.appendChild(overlay);
    });
  }

  // MetaMask only shows this site the accounts you connected to it. If you
  // switch to one of them, Kora follows: the price is bound to one wallet, so
  // it asks INFRA again for the new one. (Switching to an account you never
  // connected changes nothing here: the site can't see it.)
  function watchAccounts(provider) {
    if (!provider.on) return;
    provider.on('accountsChanged', function (accounts) {
      if (provider !== eth) return;
      var next = accounts && accounts[0];
      if (!account || !next || next.toLowerCase() === account.toLowerCase()) return;
      account = next;
      walletLine.textContent = 'Paying from ' + short(account);
      payBtn.disabled = true;
      say('You switched wallets. Getting a new price for ' + short(account) + '…', 'info');
      getQuote();
    });
  }

  // Phantom and friends tell the page when the person switches account.
  function watchSolana(provider) {
    if (!provider.on) return;
    provider.on('accountChanged', function (pk) {
      if (provider !== sol || !pk) return;
      var next = String(pk);
      if (!account || next === account) return;
      account = next;
      walletLine.textContent = 'Paying from ' + short(account);
      payBtn.disabled = true;
      say('You switched wallets. Getting a new price for ' + short(account) + '…', 'info');
      getQuote();
    });
  }

  function switchNetwork() {
    // A Solana wallet picks its own cluster (mainnet or devnet) in its settings.
    if (family === 'solana') return Promise.resolve();
    var chainHex = '0x' + net.chainId.toString(16);
    return ask('wallet_switchEthereumChain', [{ chainId: chainHex }], 45000).catch(function (err) {
      if (err && err.code !== 4902) throw err;
      return ask('wallet_addEthereumChain', [{
          chainId: chainHex,
          chainName: net.name,
          nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 },
          rpcUrls: [net.rpc],
          blockExplorerUrls: [net.explorer],
        }], 45000);
    });
  }

  // Use one of the offered ways to pay: what the page shows and what gets signed.
  function applyOption(i) {
    var o = options[i];
    req = o.requirements;
    net = NETWORKS[req.network];
    var symbol = o.asset_symbol || 'USDC';
    var amount = quote.amount_display + ' ' + symbol;
    document.getElementById('fact-amount').textContent = amount;
    document.getElementById('fact-network').textContent = net.name;
    document.getElementById('fact-payto').textContent = req.payTo;
    setPayAssetFact(symbol + ' (direct gasless x402)');
    priceLine.textContent = amount + ' on ' + net.name + ' to ' + short(req.payTo) + ', from ' + short(account) + ' only.';
    solSelectedToken = null;
    solConvertQuote = null;
    baseSelectedToken = null;
    baseConvertQuote = null;
    if (solPanel) {
      if (family === 'solana') {
        solPanel.hidden = false;
        if (solTitle) solTitle.textContent = 'Pay with any Solana token';
        if (solBoardLink) { solBoardLink.href = '/solana-tokens'; solBoardLink.textContent = 'Full Solana token board →'; }
        loadSolanaTokens();
      } else if (isBaseNetwork()) {
        solPanel.hidden = false;
        if (solTitle) solTitle.textContent = 'Pay with any Base token';
        if (solBoardLink) { solBoardLink.href = '/base-tokens'; solBoardLink.textContent = 'Full Base token board →'; }
        loadBaseTokens();
      } else {
        solPanel.hidden = true;
      }
    }
  }

  function renderSolanaQuoteBox(q, errMsg) {
    if (!solQuoteBox) return;
    solQuoteBox.textContent = '';
    if (errMsg) {
      solQuoteBox.hidden = false;
      var p = document.createElement('p');
      p.className = 'muted';
      p.style.color = 'var(--bad)';
      p.textContent = errMsg;
      solQuoteBox.appendChild(p);
      return;
    }
    if (!q || !q.swap_required) {
      solQuoteBox.hidden = true;
      return;
    }
    solQuoteBox.hidden = false;
    var dl = document.createElement('dl');
    dl.className = 'facts';
    function addRow(k, v) {
      var dt = document.createElement('dt');
      dt.textContent = k;
      var dd = document.createElement('dd');
      dd.textContent = v;
      dl.appendChild(dt);
      dl.appendChild(dd);
    }
    addRow('Estimated swap', q.input_amount_display + ' ' + q.input_symbol + ' → ' + q.output_usdc_display + ' USDC');
    addRow('CoinGecko spot', fmtPrice(q.coingecko_usd_price) + ' · Pool liquidity ' + fmtUsdCompact(q.coingecko_liquidity_usd));
    addRow('Route & guard', (q.route_label || 'Jupiter ExactOut') + ' · Spread ' + (q.spread_pct != null ? q.spread_pct + '%' : '0%') + ' · Max slippage ' + ((q.slippage_bps || 100) / 100) + '%');
    solQuoteBox.appendChild(dl);
    if (q.mode === 'devnet_preview' && q.devnet_notice) {
      var note = document.createElement('p');
      note.className = 'subtle';
      note.style.marginTop = '8px';
      note.textContent = q.devnet_notice;
      solQuoteBox.appendChild(note);
    }
    if (q.mode === 'sepolia_preview' && q.sepolia_notice) {
      var bnote = document.createElement('p');
      bnote.className = 'subtle';
      bnote.style.marginTop = '8px';
      bnote.textContent = q.sepolia_notice;
      solQuoteBox.appendChild(bnote);
    }
  }

  function selectSolanaToken(token) {
    solSelectedToken = token;
    solConvertQuote = null;
    if (solList) {
      var rows = solList.querySelectorAll('.sol-token-opt');
      for (var i = 0; i < rows.length; i++) {
        rows[i].classList.toggle('selected', rows[i].dataset.mint === token.mint);
      }
    }
    if (token.status === 'direct') {
      renderSolanaQuoteBox(null);
      setPayAssetFact('USDC (direct gasless x402)');
      busy(payBtn, false, 'Sign and pay');
      say('Ready on ' + net.name + ' with direct USDC. Check the amount and address in your wallet before you sign.', 'info');
      return;
    }
    busy(payBtn, true, 'Fetching live quote…');
    renderSolanaQuoteBox(null);
    say('Checking CoinGecko spot price and Jupiter ExactOut route for ' + token.symbol + '…', 'info', true);
    send('POST', base + '/solana/convert-quote', {
      input_mint: token.mint,
      input_decimals: token.decimals,
      amount_usdc_atomic: req.amount,
      network: solanaClusterName(),
      slippage_bps: 100,
    }).then(function (res) {
      if (!solSelectedToken || solSelectedToken.mint !== token.mint) return;
      if (!res.ok) {
        solConvertQuote = null;
        renderSolanaQuoteBox(null, res.message || 'Could not quote this token.');
        busy(payBtn, true, 'Select another token', false);
        say(res.message || 'Could not quote this token.', 'warn');
        return;
      }
      solConvertQuote = res;
      renderSolanaQuoteBox(res);
      setPayAssetFact(res.input_amount_display + ' ' + res.input_symbol + ' → ' + res.output_usdc_display + ' USDC (CoinGecko + Jupiter)');
      if (res.swap_executable) {
        busy(payBtn, false, 'Swap ' + res.input_amount_display + ' ' + res.input_symbol + ' & pay');
        say('Live CoinGecko + Jupiter quote ready. Step 1 swaps ' + res.input_amount_display + ' ' + res.input_symbol + ' into exact ' + res.output_usdc_display + ' USDC; Step 2 signs the gasless x402 payment.', 'info');
      } else {
        busy(payBtn, true, 'Switch to USDC on Devnet', false);
        say('Live CoinGecko conversion rate shown for ' + res.input_symbol + '. On Solana Devnet, select USDC above to complete a free test settlement.', 'warn');
      }
    }).catch(function () {
      renderSolanaQuoteBox(null, 'Could not fetch live conversion quote. Try refreshing.');
      busy(payBtn, false, 'Sign and pay');
    });
  }

  function renderSolanaTokens(data) {
    if (!solList) return;
    solList.textContent = '';
    solTokens = (data && data.tokens) || [];
    if (solSubtitle) {
      var s = (data && data.summary) || {};
      var baseText = s.direct_ready
        ? 'Direct USDC ready, plus ' + (s.swappable_ready || 0) + ' convertible Solana token(s) verified by CoinGecko.'
        : (s.swappable_ready ? s.swappable_ready + ' Solana token(s) in your wallet can convert live into ' + quote.amount_display + ' USDC.' : 'Showing live CoinGecko rates for tokens in your Solana wallet.');
      solSubtitle.textContent = s.sol_gas_warning ? (baseText + ' ' + s.sol_gas_warning) : baseText;
    }
    if (!solTokens.length) {
      var empty = document.createElement('p');
      empty.className = 'subtle';
      empty.textContent = 'No Solana tokens found in this wallet yet. You can still sign directly with USDC.';
      solList.appendChild(empty);
      return;
    }

    var defaultIdx = 0;
    for (var d = 0; d < solTokens.length; d++) {
      if (solTokens[d].status !== 'blocked' && solTokens[d].can_afford) { defaultIdx = d; break; }
    }

    solTokens.forEach(function (t, idx) {
      var blocked = t.status === 'blocked';
      var label = document.createElement('label');
      label.className = 'sol-token-opt' + (blocked ? ' blocked' : '') + (idx === defaultIdx && !blocked ? ' selected' : '');
      label.dataset.mint = t.mint;

      var radio = document.createElement('input');
      radio.type = 'radio';
      radio.name = 'solana-pay-token';
      radio.value = t.mint;
      radio.disabled = blocked;
      radio.dataset.blocked = blocked ? '1' : '0';
      radio.checked = idx === defaultIdx && !blocked;
      radio.addEventListener('change', function () {
        if (!blocked) selectSolanaToken(t);
      });
      label.appendChild(radio);

      var meta = document.createElement('div');
      meta.className = 'sol-token-meta';
      var top = document.createElement('div');
      top.className = 'sol-token-top';
      var sym = document.createElement('strong');
      sym.textContent = t.symbol;
      top.appendChild(sym);

      var pill = document.createElement('span');
      pill.className = 'pill ' + (t.status === 'direct' || t.status === 'accepted' ? 'ok' : (t.status === 'long_tail' ? 'brand' : 'bad'));
      pill.textContent = t.status === 'direct' ? 'Direct USDC' : (t.status === 'accepted' ? 'Accepted' : (t.status === 'long_tail' ? 'Long-Tail' : 'Blocked'));
      top.appendChild(pill);

      if (t.change_24h_pct !== null && t.change_24h_pct !== undefined) {
        var chg = document.createElement('span');
        chg.className = t.change_24h_pct >= 0 ? 'chg-up' : 'chg-down';
        chg.textContent = (t.change_24h_pct >= 0 ? '+' : '') + Number(t.change_24h_pct).toFixed(1) + '%';
        top.appendChild(chg);
      }
      meta.appendChild(top);

      var sub = document.createElement('div');
      sub.className = 'sol-token-sub';
      sub.textContent = blocked
        ? t.reason
        : ('Bal: ' + t.balance_display + ' ' + t.symbol + (t.balance_usd != null ? ' (' + fmtUsdCompact(t.balance_usd) + ')' : '') + ' · Spot ' + fmtPrice(t.usd_price) + (t.liquidity_usd != null ? ' · Liq ' + fmtUsdCompact(t.liquidity_usd) : ''));
      meta.appendChild(sub);
      label.appendChild(meta);

      var right = document.createElement('div');
      right.className = 'sol-token-right';
      right.textContent = t.estimated_input_display ? ('≈ ' + t.estimated_input_display + ' ' + t.symbol) : '—';
      label.appendChild(right);

      solList.appendChild(label);
    });

    if (!solTokens[defaultIdx] || solTokens[defaultIdx].status === 'blocked') {
      busy(payBtn, false, 'Sign and pay');
    } else {
      selectSolanaToken(solTokens[defaultIdx]);
    }
  }

  function loadSolanaTokens() {
    if (!solPanel || family !== 'solana' || !account || !req) return;
    if (solSubtitle) solSubtitle.textContent = 'Scanning Solana wallet & live CoinGecko liquidity…';
    if (solQuoteBox) solQuoteBox.hidden = true;
    send('POST', base + '/solana/tokens', {
      wallet_address: account,
      network: solanaClusterName(),
      amount_usdc_atomic: req.amount,
    }).then(function (res) {
      if (!res.ok) {
        if (solSubtitle) solSubtitle.textContent = res.message || 'Could not scan wallet tokens; direct USDC remains ready.';
        busy(payBtn, false, 'Sign and pay');
        return;
      }
      renderSolanaTokens(res);
    }).catch(function () {
      if (solSubtitle) solSubtitle.textContent = 'Could not reach CoinGecko token scanner; direct USDC remains ready.';
      busy(payBtn, false, 'Sign and pay');
    });
  }

  function selectBaseToken(token) {
    baseSelectedToken = token;
    baseConvertQuote = null;
    if (solList) {
      var rows = solList.querySelectorAll('.sol-token-opt');
      for (var i = 0; i < rows.length; i++) {
        rows[i].classList.toggle('selected', rows[i].dataset.mint === token.address);
      }
    }
    if (token.status === 'direct') {
      renderSolanaQuoteBox(null);
      setPayAssetFact('USDC (direct gasless x402)');
      busy(payBtn, false, 'Sign and pay');
      say('Ready on ' + net.name + ' with direct USDC. Check the amount and address in your wallet before you sign.', 'info');
      return;
    }
    busy(payBtn, true, 'Fetching live quote…');
    renderSolanaQuoteBox(null);
    say('Checking CoinGecko spot price and 0x Base route for ' + token.symbol + '…', 'info', true);
    send('POST', base + '/base/convert-quote', {
      input_token: token.address,
      input_decimals: token.decimals,
      taker: account,
      amount_usdc_atomic: req.amount,
      network: baseNetworkName(),
      slippage_bps: 100,
    }).then(function (res) {
      if (!baseSelectedToken || baseSelectedToken.address !== token.address) return;
      if (!res.ok) {
        baseConvertQuote = null;
        renderSolanaQuoteBox(null, res.message || 'Could not quote this Base token.');
        busy(payBtn, true, 'Select another token', false);
        say(res.message || 'Could not quote this Base token.', 'warn');
        return;
      }
      baseConvertQuote = res;
      renderSolanaQuoteBox(res);
      setPayAssetFact(res.input_amount_display + ' ' + res.input_symbol + ' → ' + res.output_usdc_display + ' USDC (CoinGecko + 0x v2)');
      if (res.swap_executable) {
        busy(payBtn, false, 'Swap ' + res.input_amount_display + ' ' + res.input_symbol + ' & pay');
        say(
          'Live CoinGecko + 0x v2 quote ready. '
          + (res.approval_required ? 'Step 1 approves AllowanceHolder & swaps ' : 'Step 1 swaps ')
          + res.input_amount_display + ' ' + res.input_symbol + ' into at least ' + res.min_output_usdc_display + ' USDC; Step 2 signs the gasless EIP-3009 x402 payment.',
          'info'
        );
      } else {
        busy(payBtn, true, 'Switch to USDC on Sepolia', false);
        say('Live CoinGecko conversion rate shown for ' + res.input_symbol + '. On Base Sepolia, select USDC above to complete a free test settlement.', 'warn');
      }
    }).catch(function () {
      renderSolanaQuoteBox(null, 'Could not fetch live Base conversion quote. Try refreshing.');
      busy(payBtn, false, 'Sign and pay');
    });
  }

  function renderBaseTokens(data) {
    if (!solList) return;
    solList.textContent = '';
    solTokens = (data && data.tokens) || [];
    if (solSubtitle) {
      var s = (data && data.summary) || {};
      var baseText = s.direct_ready
        ? 'Direct USDC ready, plus ' + (s.swappable_ready || 0) + ' convertible Base token(s) verified by CoinGecko.'
        : (s.swappable_ready ? s.swappable_ready + ' Base token(s) in your wallet can convert live into ' + quote.amount_display + ' USDC via 0x v2.' : 'Showing live CoinGecko rates for tokens in your Base wallet.');
      solSubtitle.textContent = s.eth_gas_warning ? (baseText + ' ' + s.eth_gas_warning) : baseText;
    }
    if (!solTokens.length) {
      var empty = document.createElement('p');
      empty.className = 'subtle';
      empty.textContent = 'No Base tokens found in this wallet yet. You can still sign directly with USDC.';
      solList.appendChild(empty);
      busy(payBtn, false, 'Sign and pay');
      return;
    }

    var defaultIdx = 0;
    for (var d = 0; d < solTokens.length; d++) {
      if (solTokens[d].status !== 'blocked' && solTokens[d].can_afford) { defaultIdx = d; break; }
    }

    solTokens.forEach(function (t, idx) {
      var blocked = t.status === 'blocked';
      var label = document.createElement('label');
      label.className = 'sol-token-opt' + (blocked ? ' blocked' : '') + (idx === defaultIdx && !blocked ? ' selected' : '');
      label.dataset.mint = t.address;

      var radio = document.createElement('input');
      radio.type = 'radio';
      radio.name = 'base-pay-token';
      radio.value = t.address;
      radio.disabled = blocked;
      radio.dataset.blocked = blocked ? '1' : '0';
      radio.checked = idx === defaultIdx && !blocked;
      radio.addEventListener('change', function () {
        if (!blocked) selectBaseToken(t);
      });
      label.appendChild(radio);

      var meta = document.createElement('div');
      meta.className = 'sol-token-meta';
      var top = document.createElement('div');
      top.className = 'sol-token-top';
      var sym = document.createElement('strong');
      sym.textContent = t.symbol;
      top.appendChild(sym);

      var pill = document.createElement('span');
      pill.className = 'pill ' + (t.status === 'direct' || t.status === 'accepted' ? 'ok' : (t.status === 'long_tail' ? 'brand' : 'bad'));
      pill.textContent = t.status === 'direct' ? 'Direct USDC' : (t.status === 'accepted' ? 'Accepted' : (t.status === 'long_tail' ? 'Long-Tail' : 'Blocked'));
      top.appendChild(pill);

      if (t.change_24h_pct !== null && t.change_24h_pct !== undefined) {
        var chg = document.createElement('span');
        chg.className = t.change_24h_pct >= 0 ? 'chg-up' : 'chg-down';
        chg.textContent = (t.change_24h_pct >= 0 ? '+' : '') + Number(t.change_24h_pct).toFixed(1) + '%';
        top.appendChild(chg);
      }
      meta.appendChild(top);

      var sub = document.createElement('div');
      sub.className = 'sol-token-sub';
      sub.textContent = blocked
        ? t.reason
        : ('Bal: ' + t.balance_display + ' ' + t.symbol + (t.balance_usd != null ? ' (' + fmtUsdCompact(t.balance_usd) + ')' : '') + ' · Spot ' + fmtPrice(t.usd_price) + (t.liquidity_usd != null ? ' · Liq ' + fmtUsdCompact(t.liquidity_usd) : '') + (t.afford_note ? ' · ' + t.afford_note : ''));
      meta.appendChild(sub);
      label.appendChild(meta);

      var right = document.createElement('div');
      right.className = 'sol-token-right';
      right.textContent = t.estimated_input_display ? ('≈ ' + t.estimated_input_display + ' ' + t.symbol) : '—';
      label.appendChild(right);

      solList.appendChild(label);
    });

    if (!solTokens[defaultIdx] || solTokens[defaultIdx].status === 'blocked') {
      busy(payBtn, false, 'Sign and pay');
    } else {
      selectBaseToken(solTokens[defaultIdx]);
    }
  }

  function loadBaseTokens() {
    if (!solPanel || !isBaseNetwork() || !account || !req) return;
    if (solSubtitle) solSubtitle.textContent = 'Scanning Base wallet & live CoinGecko liquidity…';
    if (solQuoteBox) solQuoteBox.hidden = true;
    send('POST', base + '/base/tokens', {
      wallet_address: account,
      network: baseNetworkName(),
      amount_usdc_atomic: req.amount,
    }).then(function (res) {
      if (!res.ok) {
        if (solSubtitle) solSubtitle.textContent = res.message || 'Could not scan Base wallet tokens; direct USDC remains ready.';
        busy(payBtn, false, 'Sign and pay');
        return;
      }
      renderBaseTokens(res);
    }).catch(function () {
      if (solSubtitle) solSubtitle.textContent = 'Could not reach CoinGecko Base scanner; direct USDC remains ready.';
      busy(payBtn, false, 'Sign and pay');
    });
  }

  if (solRefreshBtn) {
    solRefreshBtn.addEventListener('click', function () {
      if (family === 'solana') loadSolanaTokens();
      else if (isBaseNetwork()) loadBaseTokens();
    });
  }

  // A choice of network, shown only when INFRA offered more than one.
  function renderChoice() {
    if (!choiceBox) return;
    choiceBox.textContent = '';
    choiceBox.hidden = options.length < 2;
    if (options.length < 2) return;
    var title = document.createElement('p');
    title.className = 'muted';
    title.textContent = 'Pay on:';
    choiceBox.appendChild(title);
    options.forEach(function (o, i) {
      var label = document.createElement('label');
      label.className = 'choice';
      var input = document.createElement('input');
      input.type = 'radio';
      input.name = 'network';
      input.value = String(i);
      input.checked = i === 0;
      input.addEventListener('change', function () {
        payBtn.disabled = true;
        applyOption(i);
        switchNetwork().then(function () {
          if (!supportsMultiToken()) {
            payBtn.disabled = false;
            say('Ready on ' + net.name + '. Check the amount and address in your wallet before you sign.', 'info');
          }
        }).catch(function (err) { say(walletError(err), 'error'); });
      });
      label.appendChild(input);
      var text = document.createElement('span');
      text.textContent = NETWORKS[o.requirements.network].name + ' (' + (o.asset_symbol || 'USDC') + ')';
      label.appendChild(text);
      choiceBox.appendChild(label);
    });
  }

  // Step 2: ask for a price for this wallet.
  function getQuote() {
    say('Asking INFRA for the price for this wallet…', 'info', true);
    return send('POST', base + '/quote', { address: account }).then(function (res) {
      if (res.paid) { location.href = res.redirect; return; }
      if (res.ok) {
        quote = { resource: res.resource, extensions: res.extensions, amount_display: res.amount_display };
        // INFRA may offer several networks (Base and Robinhood Chain). Kora can pay on the ones it knows.
        options = (res.options && res.options.length ? res.options : [{ requirements: res.requirements, asset_symbol: res.asset_symbol }])
          .filter(function (o) { return o && o.requirements && NETWORKS[o.requirements.network]; });
        var offered = options.length;
        options = options.filter(function (o) { return (NETWORKS[o.requirements.network].family || 'evm') === family; });
        if (offered && !options.length) {
          say(family === 'solana' ? 'INFRA is not offering Solana payments for this request. Connect an Ethereum wallet, or try again later.' : 'INFRA is only offering Solana payments for this request. Connect a Solana wallet (Phantom, Solflare).', 'warn');
          connectBtn.disabled = false;
          connectBtn.textContent = 'Connect wallet';
          return;
        }
        if (!options.length) { say('INFRA asked for payment on a network Kora does not know (' + (res.requirements && res.requirements.network) + ').', 'error'); return; }
        linkStep.hidden = true;
        renderChoice();
        applyOption(0);
        stepPay.className = 'now';
        return switchNetwork().then(function () {
          if (!supportsMultiToken()) {
            payBtn.disabled = false;
            say('Ready. Your wallet will show the amount and the address it goes to. Check both before you sign.', 'info');
          }
        });
      }
      if (res.code === 'PAYER_NOT_LINKED') {
        linkStep.hidden = false;
        linkStep.className = 'now';
        say(res.message, 'warn');
        return;
      }
      say(res.message || "INFRA couldn't price this. Please try again.", 'error');
    });
  }

  connectBtn.addEventListener('click', function () {
    busy(connectBtn, true, 'Connecting…');
    pickWallet()
      .then(function (w) {
        if (w.solana) {
          family = 'solana';
          eth = null;
          sol = w.solana;
          return within(sol.connect(), 60000).then(function (r) {
            var pk = (r && r.publicKey) || sol.publicKey;
            watchSolana(sol);
            return [String(pk)];
          });
        }
        family = 'evm';
        sol = null;
        return (w.connect ? w.connect() : Promise.resolve(w.provider)).then(function (provider) {
          eth = provider;
          watchAccounts(eth);
          return eth.request({ method: 'eth_requestAccounts' });
        });
      })
      .then(function (accounts) {
        account = accounts[0];
        walletLine.textContent = 'Paying from ' + short(account) + '. To pay from another account, connect it to this site in your wallet first.';
        connectBtn.textContent = 'Connected';
        stepWallet.className = 'done';
        return getQuote();
      })
      .catch(function (err) {
        busy(connectBtn, false, 'Connect wallet');
        say(walletError(err), 'error');
      });
  });

  // Step 3: sign exactly what INFRA quoted.
  // Solana: build the USDC transfer the facilitator will co-sign and pay the fee for. Layout per the
  // x402 "exact" Solana scheme: compute limit, compute price, TransferChecked, then a memo nonce.
  function signSolana() {
    var w3 = window.solanaWeb3;
    if (!w3) return Promise.reject(new Error('Solana support did not load. Refresh the page and try again.'));
    var feePayer = req.extra && req.extra.feePayer;
    if (!feePayer) return Promise.reject(new Error('INFRA did not name a fee payer for this Solana payment. Try again.'));
    say('Your wallet should now show a USDC payment to sign on ' + net.name + '. If you do not see it, open your wallet app.', 'info');
    var Buf = w3.ComputeBudgetProgram.setComputeUnitLimit({ units: 1 }).data.constructor;
    var owner = new w3.PublicKey(account);
    var mint = new w3.PublicKey(req.asset);
    var payTo = new w3.PublicKey(req.payTo);
    var TOKEN = new w3.PublicKey('TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA');
    var ATA = new w3.PublicKey('ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL');
    var MEMO = new w3.PublicKey('MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr');
    function tokenAccount(wallet) {
      return w3.PublicKey.findProgramAddressSync([wallet.toBuffer(), TOKEN.toBuffer(), mint.toBuffer()], ATA)[0];
    }
    var data = Buf.alloc(10);
    data[0] = 12; // SPL Token: TransferChecked
    var amount = BigInt(req.amount);
    for (var i = 0; i < 8; i++) { data[1 + i] = Number((amount >> BigInt(8 * i)) & 255n); }
    data[9] = net.decimals;
    var nonce = new Uint8Array(16);
    crypto.getRandomValues(nonce);
    var instructions = [
      w3.ComputeBudgetProgram.setComputeUnitLimit({ units: 40000 }),
      w3.ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 1 }),
      new w3.TransactionInstruction({
        programId: TOKEN,
        keys: [
          { pubkey: tokenAccount(owner), isSigner: false, isWritable: true },
          { pubkey: mint, isSigner: false, isWritable: false },
          { pubkey: tokenAccount(payTo), isSigner: false, isWritable: true },
          { pubkey: owner, isSigner: true, isWritable: false },
        ],
        data: data,
      }),
      new w3.TransactionInstruction({ programId: MEMO, keys: [], data: Buf.from(hex(nonce).slice(2), 'utf8') }),
    ];
    var blockhashReq = send('GET', base + '/solana/blockhash?network=' + encodeURIComponent(solanaClusterName()))
      .then(function (r) {
        if (r && r.ok && r.blockhash) return r.blockhash;
        return within(fetch(net.rpc, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getLatestBlockhash', params: [{ commitment: 'confirmed' }] }),
        }).then(function (resp) { return resp.json(); }), 20000).then(function (rpcRes) {
          return rpcRes && rpcRes.result && rpcRes.result.value && rpcRes.result.value.blockhash;
        });
      });
    return blockhashReq.then(function (blockhash) {
      if (!blockhash) throw new Error('Could not reach the Solana network to prepare the payment. Try again.');
      var message = new w3.TransactionMessage({ payerKey: new w3.PublicKey(feePayer), recentBlockhash: blockhash, instructions: instructions }).compileToV0Message();
      return within(sol.signTransaction(new w3.VersionedTransaction(message)), 120000);
    }).then(function (signed) {
      var bytes = signed && typeof signed.serialize === 'function' ? signed.serialize() : signed;
      var payment = { x402Version: 2, accepted: req, payload: { transaction: b64(bytes) } };
      if (quote.resource) payment.resource = quote.resource;
      if (quote.extensions) payment.extensions = quote.extensions;
      return btoa(JSON.stringify(payment));
    });
  }

  function signPayment() {
    if (family === 'solana') return signSolana();
    var now = Math.floor(Date.now() / 1000);
    say('Your wallet will ask ' + short(account) + ' to sign: that is the wallet this price was made for.', 'info');
    var nonce = new Uint8Array(32);
    crypto.getRandomValues(nonce);
    var authorization = {
      from: account,
      to: req.payTo,
      value: String(req.amount),
      validAfter: String(now - 60),
      validBefore: String(now + Number(req.maxTimeoutSeconds || 300)),
      nonce: hex(nonce),
    };
    var domain = (req.extra && req.extra.name) ? { name: req.extra.name, version: req.extra.version || '2' } : net.usdc;
    var typedData = {
      types: {
        EIP712Domain: [
          { name: 'name', type: 'string' },
          { name: 'version', type: 'string' },
          { name: 'chainId', type: 'uint256' },
          { name: 'verifyingContract', type: 'address' },
        ],
        TransferWithAuthorization: [
          { name: 'from', type: 'address' },
          { name: 'to', type: 'address' },
          { name: 'value', type: 'uint256' },
          { name: 'validAfter', type: 'uint256' },
          { name: 'validBefore', type: 'uint256' },
          { name: 'nonce', type: 'bytes32' },
        ],
      },
      primaryType: 'TransferWithAuthorization',
      domain: { name: domain.name, version: domain.version, chainId: net.chainId, verifyingContract: req.asset },
      message: authorization,
    };
    // Sign only on the network the quote is for; some wallets refuse (or hang) when the two differ.
    return ask('eth_chainId', [], 15000).then(function (active) {
      if (parseInt(active, 16) !== net.chainId) return switchNetwork();
    }).then(function () {
      say('Your wallet should now show a request to sign ' + req.extra.name + ' on ' + net.name + '. If you do not see it, open your wallet app.', 'info');
      return ask('eth_signTypedData_v4', [account, JSON.stringify(typedData)], 120000);
    }).then(function (signature) {
        var payment = { x402Version: 2, accepted: req, payload: { signature: signature, authorization: authorization } };
        if (quote.resource) payment.resource = quote.resource;
        if (quote.extensions) payment.extensions = quote.extensions;
        return btoa(JSON.stringify(payment));
      });
  }

  function pollSolanaTxConfirmation(signature, network) {
    var deadline = Date.now() + 45000;
    function poll() {
      return send('POST', base + '/solana/tx-status', { signature: signature, network: network }).then(function (st) {
        if (st && st.ok) {
          if (st.err) {
            throw new Error('The Solana swap failed on-chain (slippage or balance). Nothing was charged by INFRA — refresh your quote and try again.');
          }
          if (st.confirmed) return st;
        }
        if (Date.now() >= deadline) {
          throw new Error('Timed out waiting for Solana swap confirmation. Check your wallet activity before retrying.');
        }
        return new Promise(function (resolve) { setTimeout(resolve, 1200); }).then(poll);
      });
    }
    return poll();
  }

  function ensureFreshSolanaQuote() {
    var expMs = solConvertQuote && solConvertQuote.expires_at ? Date.parse(solConvertQuote.expires_at) : 0;
    if (expMs && Date.now() < expMs - 5000) return Promise.resolve(solConvertQuote);
    if (!solSelectedToken) return Promise.resolve(solConvertQuote);
    busy(payBtn, true, 'Refreshing swap quote…');
    return send('POST', base + '/solana/convert-quote', {
      input_mint: solSelectedToken.mint,
      input_decimals: solSelectedToken.decimals,
      amount_usdc_atomic: req.amount,
      network: solanaClusterName(),
      slippage_bps: 100,
    }).then(function (fresh) {
      if (!fresh.ok || !fresh.swap_executable || !fresh.jupiter_quote) {
        throw new Error(fresh.message || 'Swap quote expired and could not be refreshed. Try again.');
      }
      solConvertQuote = fresh;
      renderSolanaQuoteBox(fresh);
      return fresh;
    });
  }

  function executeSolanaSwapIfNeeded() {
    if (family !== 'solana' || !solConvertQuote || !solConvertQuote.swap_required) {
      return Promise.resolve();
    }
    if (!solConvertQuote.swap_executable || !solConvertQuote.jupiter_quote) {
      return Promise.reject(new Error('Switch to USDC on Devnet, or connect on Solana Mainnet to execute live DEX conversion.'));
    }
    var S = window.solanaWeb3;
    if (!S || !S.VersionedTransaction) {
      return Promise.reject(new Error('Solana library did not load. Refresh the page and try again.'));
    }
    var cluster = solanaClusterName();

    return ensureFreshSolanaQuote().then(function (activeQuote) {
      busy(payBtn, true, 'Building swap tx…');
      say('Step 1 of 2: Preparing Jupiter ExactOut swap (' + activeQuote.input_amount_display + ' ' + activeQuote.input_symbol + ' → ' + activeQuote.output_usdc_display + ' USDC)…', 'info', true);

      return send('POST', base + '/solana/swap-tx', {
        user_public_key: account,
        jupiter_quote: activeQuote.jupiter_quote,
      }).then(function (built) {
        if (!built.ok || !built.swap_transaction) {
          throw new Error(built.message || 'Could not build Solana swap transaction.');
        }
        var tx = S.VersionedTransaction.deserialize(fromB64(built.swap_transaction));
        busy(payBtn, true, 'Approve swap in wallet…');
        say('Step 1 of 2: Approve the swap in your Solana wallet to receive ' + activeQuote.output_usdc_display + ' USDC…', 'info', true);

        var sendPromise = sol.signAndSendTransaction
          ? within(sol.signAndSendTransaction(tx), 120000).then(function (r) { return (r && r.signature) || r; })
          : within(sol.signTransaction(tx), 120000).then(function (signed) {
            var rawBytes = signed && typeof signed.serialize === 'function' ? signed.serialize() : signed;
            return send('POST', base + '/solana/send-tx', {
              signed_transaction: b64(rawBytes),
              network: cluster,
            }).then(function (sent) {
              if (!sent.ok || !sent.signature) {
                throw new Error(sent.message || 'Could not broadcast Solana swap transaction.');
              }
              return sent.signature;
            });
          });

        return sendPromise.then(function (sig) {
          busy(payBtn, true, 'Confirming swap on Solana…');
          say('Step 1 of 2: Swap submitted on Solana. Waiting for confirmation before gasless x402 checkout…', 'info', true);
          return pollSolanaTxConfirmation(sig, cluster).then(function () {
            // Double-swap protection: once exact USDC lands, clear swap state so any Step 2 retry only signs x402 USDC.
            var usdcOut = activeQuote.output_usdc_display;
            solConvertQuote = null;
            setPayAssetFact(usdcOut + ' USDC (swapped & ready — gasless x402)');
            renderSolanaQuoteBox(null);
            busy(payBtn, true, 'Sign x402 payment…');
            say('Step 2 of 2: ' + usdcOut + ' USDC confirmed! Now sign the gasless x402 payment in your wallet.', 'info', true);
          });
        });
      });
    });
  }

  function pollBaseTxConfirmation(txHash, network, label) {
    var deadline = Date.now() + 60000;
    function poll() {
      return send('POST', base + '/base/tx-status', { tx_hash: txHash, network: network }).then(function (st) {
        if (st && st.ok) {
          if (st.reverted) {
            throw new Error('The Base ' + label + ' reverted on-chain (slippage or balance). Nothing was charged by INFRA — refresh your quote and try again.');
          }
          if (st.confirmed) return st;
        }
        if (Date.now() >= deadline) {
          throw new Error('Timed out waiting for Base ' + label + ' confirmation. Check your wallet activity before retrying.');
        }
        return new Promise(function (resolve) { setTimeout(resolve, 1500); }).then(poll);
      });
    }
    return poll();
  }

  function ensureFreshBaseQuote() {
    var expMs = baseConvertQuote && baseConvertQuote.expires_at ? Date.parse(baseConvertQuote.expires_at) : 0;
    if (expMs && Date.now() < expMs - 5000 && baseConvertQuote.transaction) return Promise.resolve(baseConvertQuote);
    if (!baseSelectedToken) return Promise.resolve(baseConvertQuote);
    busy(payBtn, true, 'Refreshing Base quote…');
    return send('POST', base + '/base/convert-quote', {
      input_token: baseSelectedToken.address,
      input_decimals: baseSelectedToken.decimals,
      taker: account,
      amount_usdc_atomic: req.amount,
      network: baseNetworkName(),
      slippage_bps: 100,
    }).then(function (fresh) {
      if (!fresh.ok || !fresh.swap_executable || !fresh.transaction) {
        throw new Error(fresh.message || 'Base swap quote expired and could not be refreshed. Try again.');
      }
      baseConvertQuote = fresh;
      renderSolanaQuoteBox(fresh);
      return fresh;
    });
  }

  function executeBaseSwapIfNeeded() {
    if (!isBaseNetwork() || !baseConvertQuote || !baseConvertQuote.swap_required) {
      return Promise.resolve();
    }
    if (!baseConvertQuote.swap_executable || !baseConvertQuote.transaction) {
      return Promise.reject(new Error('Switch to USDC on Base Sepolia, or connect on Base Mainnet to execute live 0x conversion.'));
    }
    var bNet = baseNetworkName();

    return ask('eth_chainId', [], 15000).then(function (active) {
      if (parseInt(active, 16) !== net.chainId) return switchNetwork();
    }).then(function () {
      return ensureFreshBaseQuote();
    }).then(function (activeQuote) {
      var approveStep = Promise.resolve();
      if (activeQuote.approval_required && activeQuote.approval_tx) {
        approveStep = Promise.resolve().then(function () {
          busy(payBtn, true, 'Approve token in wallet…');
          say('Step 1a of 2: Approve 0x AllowanceHolder to swap ' + activeQuote.input_amount_display + ' ' + activeQuote.input_symbol + '…', 'info', true);
          return ask('eth_sendTransaction', [{
            from: account,
            to: activeQuote.approval_tx.to,
            data: activeQuote.approval_tx.data,
            value: '0x0',
          }], 120000).then(function (approveHash) {
            busy(payBtn, true, 'Confirming approval…');
            say('Step 1a of 2: Waiting for ERC-20 approval confirmation on Base…', 'info', true);
            return pollBaseTxConfirmation(approveHash, bNet, 'token approval');
          });
        });
      }

      return approveStep.then(function () {
        var tx = activeQuote.transaction;
        var txParams = {
          from: account,
          to: tx.to,
          data: tx.data,
          value: toHexQuantity(tx.value),
        };
        if (tx.gas) txParams.gas = toHexQuantity(tx.gas);
        busy(payBtn, true, 'Approve swap in wallet…');
        say('Step 1 of 2: Confirm the 0x Base swap (' + activeQuote.input_amount_display + ' ' + activeQuote.input_symbol + ' → ' + activeQuote.output_usdc_display + ' USDC) in your wallet…', 'info', true);
        return ask('eth_sendTransaction', [txParams], 120000).then(function (swapHash) {
          busy(payBtn, true, 'Confirming swap on Base…');
          say('Step 1 of 2: Swap submitted on Base. Waiting for confirmation before gasless x402 checkout…', 'info', true);
          return pollBaseTxConfirmation(swapHash, bNet, 'swap').then(function () {
            // Double-swap protection: once USDC lands, clear swap state so any Step 2 retry only signs x402 USDC.
            var usdcOut = activeQuote.output_usdc_display;
            baseConvertQuote = null;
            setPayAssetFact(usdcOut + ' USDC (swapped & ready — gasless x402)');
            renderSolanaQuoteBox(null);
            busy(payBtn, true, 'Sign x402 payment…');
            say('Step 2 of 2: ' + usdcOut + ' USDC confirmed on Base! Now sign the gasless EIP-3009 x402 payment in your wallet.', 'info', true);
          });
        });
      });
    });
  }

  payBtn.addEventListener('click', function () {
    var slowTimer = null;
    function finish() {
      clearTimeout(slowTimer);
      window.removeEventListener('beforeunload', leaveGuard);
      lockChoices(false);
    }
    lockChoices(true);
    // Step 1: optional Solana or Base token -> USDC swap, then the gasless x402 signature.
    busy(payBtn, true, 'Confirm in your wallet…');
    executeSolanaSwapIfNeeded()
      .then(function () { return executeBaseSwapIfNeeded(); })
      .then(function () { return signPayment(); })
      .then(function (paymentSignature) {
        // Step 2: signed. INFRA now checks and settles the payment, which can take several seconds.
        window.addEventListener('beforeunload', leaveGuard);
        busy(payBtn, true, 'Processing payment…');
        say('Signed. Your payment is being processed. This can take up to 30 seconds. Keep this page open.', 'info', true);
        slowTimer = setTimeout(function () {
          say('Still processing. The network is confirming your payment. Please keep this page open and do not pay again.', 'info', true);
        }, 15000);
        return send('POST', base, { payment_signature: paymentSignature });
      })
      .then(function (res) {
        finish();
        if (res.ok) {
          // Step 3: done.
          busy(payBtn, true, 'Payment complete', false);
          say('Payment complete. Taking you back to your merchant badge…', 'ok');
          setTimeout(function () { location.href = res.redirect || '/merchant'; }, 1200);
          return;
        }
        if (res._status >= 500) {
          // INFRA did not answer in time: the payment may or may not have gone through.
          busy(payBtn, false, 'Sign and pay');
          say('We could not confirm whether your payment went through. Wait a minute, then refresh this page and check your merchant badge before paying again, so you are not charged twice.', 'warn');
          return;
        }
        busy(payBtn, false, 'Sign and pay');
        if (res.code === 'PAYER_NOT_LINKED') {
          // The wallet was unlinked since the quote. Link again, then re-quote.
          payBtn.disabled = true;
          linkStep.hidden = false;
        }
        say(res.message || 'The payment did not go through. Nothing was charged.', res.code === 'PAYER_NOT_LINKED' ? 'warn' : 'error');
      })
      .catch(function (err) {
        finish();
        if (window.console) console.error('Kora payment step failed', err);
        busy(payBtn, false, 'Sign and pay');
        say(walletError(err), 'error');
      });
  });

  // Linking: prove the wallet (signature), then the person approves in INFRA.
  function utf8Hex(text) {
    return hex(new TextEncoder().encode(text));
  }

  // The "Approve in INFRA" link next to the link button: opens INFRA's
  // one-tap approval page in a new tab (which closes itself afterwards).
  function showApprove(url) {
    var a = document.getElementById('approve-in-infra');
    if (!a) return;
    a.href = url;
    a.hidden = false;
  }
  function hideApprove() {
    var a = document.getElementById('approve-in-infra');
    if (a) a.hidden = true;
  }

  function pollLink(challengeId, startedAt) {
    if (Date.now() - startedAt > 10 * 60 * 1000) {
      hideApprove();
      say('The link request expired. Try linking again.', 'error');
      busy(linkBtn, false, 'Sign link message');
      return;
    }
    send('GET', base + '/wallet-link/' + encodeURIComponent(challengeId))
      .then(function (res) {
        if (res.ok && res.status === 'linked') {
          hideApprove();
          linkStep.className = 'done';
          busy(linkBtn, true, 'Linked', false);
          return getQuote();
        }
        if (res.ok && (res.status === 'denied' || res.status === 'expired')) {
          hideApprove();
          say(res.status === 'denied' ? 'The link was declined in INFRA. Nothing was charged.' : 'The link request expired. Try again.', 'error');
          busy(linkBtn, false, 'Sign link message');
          return;
        }
        setTimeout(function () { pollLink(challengeId, startedAt); }, 4000);
      })
      .catch(function () { setTimeout(function () { pollLink(challengeId, startedAt); }, 6000); });
  }

  linkBtn.addEventListener('click', function () {
    busy(linkBtn, true, 'Waiting for your wallet…');
    var challengeId;
    send('POST', base + '/wallet-link', { address: account })
      .then(function (res) {
        if (!res.ok) throw new Error(res.message);
        challengeId = res.challenge_id;
        if (family === 'solana') {
          return within(sol.signMessage(new TextEncoder().encode(res.message), 'utf8'), 120000).then(function (out) {
            return b64((out && out.signature) || out);
          });
        }
        return eth.request({ method: 'personal_sign', params: [utf8Hex(res.message), account] });
      })
      .then(function (signature) {
        return send('POST', base + '/wallet-link/' + encodeURIComponent(challengeId) + '/signature', { signature: signature });
      })
      .then(function (res) {
        if (!res.ok) throw new Error(res.message);
        busy(linkBtn, true, 'Waiting for your approval…');
        if (res.approval_url) {
          // One tap in INFRA: its approval page opens in a new tab and closes
          // itself after Approve or Deny. If the browser blocked the tab
          // (it opens after the wallet step, not straight from a click), the
          // button opens it.
          showApprove(res.approval_url);
          var tab = null;
          try { tab = window.open(res.approval_url, '_blank'); } catch (e) { tab = null; }
          say(tab
            ? 'Approve the link in the INFRA tab that just opened. This page continues by itself.'
            : 'Tap "Approve in INFRA" to finish linking. This page continues by itself.', 'info');
        } else {
          say('Now approve the link in the INFRA app. This page continues by itself.', 'info');
        }
        pollLink(challengeId, Date.now());
      })
      .catch(function (err) {
        busy(linkBtn, false, 'Sign link message');
        say(err && err.code ? walletError(err) : (err && err.message) || 'Linking failed. Try again.', 'error');
      });
  });
})();
