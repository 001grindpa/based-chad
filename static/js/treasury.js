/**
 * Basedchad Treasury Dashboard & Contract Integration
 * Base Mainnet (Chain ID 8453)
 * Non-custodial management of StockTreasury and CommunityPaymentProcessor
 */
(function (global) {
  "use strict";

  const BASE_CHAIN_ID = 8453;
  const BASE_CHAIN_HEX = "0x2105";
  const BASE_RPC_URL = "https://mainnet.base.org";
  const BASESCAN_URL = "https://basescan.org";

  const DEFAULT_TREASURY_ADDRESS = "0x6CEAf2639473634c0a70F76122a4E7725c470e77";
  const USDC_ADDRESS = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
  const WETH_ADDRESS = "0x4200000000000000000000000000000000000006";

  const BUILDER_CODE = "bc_s8ik8jmd";

  function withBuilderSuffix(data) {
    const code = String(BUILDER_CODE || "").trim();
    if (!code) return data;
    const body = String(data || "0x").replace(/^0x/i, "");
    const codeHex = ethers.hexlify(ethers.toUtf8Bytes(code)).slice(2);
    const len = (codeHex.length / 2).toString(16).padStart(2, "0");
    const marker = "80218021802180218021802180218021";
    return "0x" + body + codeHex + len + "00" + marker;
  }

  async function sendContractTx(contract, functionName, args = []) {
    const signer = await getSigner();
    const data = contract.interface.encodeFunctionData(functionName, args);
    const targetAddr = await contract.getAddress();
    return await signer.sendTransaction({
      to: targetAddr,
      data: withBuilderSuffix(data)
    });
  }

  // Common token symbols map for display
  const KNOWN_TOKENS = {
    "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913": { symbol: "USDC", name: "USD Coin", decimals: 6 },
    "0x4200000000000000000000000000000000000006": { symbol: "WETH", name: "Wrapped Ether", decimals: 18 },
    "0xb200000000000000000000c2e324d24d7eecd1fb": { symbol: "AAPLc", name: "Apple Tokenized Stock", decimals: 18 },
    "0xb200000000000000000000d9192b6b456483c2e8": { symbol: "AMZNc", name: "Amazon Tokenized Stock", decimals: 18 },
    "0xb2000000000000000000002d0ba3164cc74f58b7": { symbol: "GOOGLc", name: "Alphabet Tokenized Stock", decimals: 18 },
    "0xb2000000000000000000008bc8786b856e61707c": { symbol: "METAc", name: "Meta Tokenized Stock", decimals: 18 },
    "0xb200000000000000000000ab99cfa739e253872b": { symbol: "MSFTc", name: "Microsoft Tokenized Stock", decimals: 18 },
    "0xb20000000000000000000078ee7ce2fe4908108c": { symbol: "NVDAc", name: "NVIDIA Tokenized Stock", decimals: 18 },
    "0xb2000000000000000000001e800a7f5189430cd0": { symbol: "TSLAc", name: "Tesla Tokenized Stock", decimals: 18 },
    "0xb200000000000000000000c85a31389d71f3ecfb": { symbol: "COINc", name: "Coinbase Tokenized Stock", decimals: 18 },
  };

  // State
  let treasuryAddress = DEFAULT_TREASURY_ADDRESS;
  let treasuryContract = null;
  let contractArtifacts = null;
  let baseProvider = null;
  let activeWallet = null;
  let activeProvider = null;
  let isWrongNetwork = false;
  let isContractMissing = false;
  let isSubmitting = false;

  // Identity & Basename/ENS Resolution
  const BASE_L2_RESOLVER = "0xC6d566A56A1aFf6508b41f6c90ff131615583BCD";
  const ETH_RPC_URL = "https://ethereum.publicnode.com";
  const ethJsonProvider = new ethers.JsonRpcProvider(ETH_RPC_URL);
  const baseJsonProvider = new ethers.JsonRpcProvider(
    BASE_RPC_URL,
    { chainId: BASE_CHAIN_ID, name: "base" },
    { staticNetwork: true }
  );
  const identityCache = new Map();
  let walletProfile = { name: null, avatar: null };

  const RESOLVER_ABI = [
    "function name(bytes32 node) view returns (string)",
    "function text(bytes32 node, string key) view returns (string)",
  ];

  function reverseNode(address, chainId) {
    const addr = address.toLowerCase();
    const addrHash = ethers.solidityPackedKeccak256(["string"], [addr.slice(2)]);
    const coinType = ((0x80000000 | chainId) >>> 0).toString(16).toUpperCase();
    const parent = ethers.namehash(`${coinType}.reverse`);
    return ethers.solidityPackedKeccak256(["bytes32", "bytes32"], [parent, addrHash]);
  }

  function normalizeAvatarUrl(url) {
    if (!url) return null;
    const trimmed = String(url).trim();
    if (trimmed.startsWith("ipfs://")) return "https://ipfs.io/ipfs/" + trimmed.slice(7);
    if (trimmed.startsWith("ipfs/")) return "https://ipfs.io/ipfs/" + trimmed.slice(5);
    if (/^(Qm[1-9A-HJ-NP-Za-km-z]{44}|bafy[a-z0-9]+)/i.test(trimmed)) {
      return "https://ipfs.io/ipfs/" + trimmed;
    }
    if (trimmed.startsWith("ar://")) return "https://arweave.net/" + trimmed.slice(5);
    if (trimmed.startsWith("arweave:")) return "https://arweave.net/" + trimmed.slice(8);
    if (trimmed.startsWith("http://") || trimmed.startsWith("https://")) return trimmed;
    if (trimmed.startsWith("data:image/")) return trimmed;
    return null;
  }

  function getAvatarUrl(name, raw) {
    const direct = normalizeAvatarUrl(raw);
    if (direct) return direct;
    if (name && name.endsWith(".eth") && !name.endsWith(".base.eth")) {
      return `https://metadata.ens.domains/mainnet/avatar/${name}`;
    }
    return null;
  }

  async function resolveIdentity(address) {
    if (!address) return;
    const addr = address.toLowerCase();

    if (identityCache.has(addr)) {
      walletProfile = { ...identityCache.get(addr) };
      paintWalletButton();
      return;
    }

    walletProfile = { name: null, avatar: null };

    try {
      const resolver = new ethers.Contract(BASE_L2_RESOLVER, RESOLVER_ABI, baseJsonProvider);
      const basename = await resolver.name(reverseNode(addr, 8453)).catch(() => null);

      if (basename) {
        walletProfile.name = basename;
        paintWalletButton();

        try {
          const node = ethers.namehash(basename);
          const avatarRecord = await resolver.text(node, "avatar").catch(() => "");
          walletProfile.avatar = getAvatarUrl(basename, avatarRecord);
        } catch (_err) {
          walletProfile.avatar = null;
        }

        if (!walletProfile.avatar) {
          try {
            const ens = await ethJsonProvider.lookupAddress(addr).catch(() => null);
            if (ens) {
              const ensAvatar = await ethJsonProvider.getAvatar(ens).catch(() => null);
              walletProfile.avatar = getAvatarUrl(ens, ensAvatar || "") || (ens.endsWith(".eth") ? `https://metadata.ens.domains/mainnet/avatar/${ens}` : null);
            }
          } catch (_err) {}
        }

        identityCache.set(addr, { ...walletProfile });
        paintWalletButton();
        return;
      }
    } catch (_err) {}

    try {
      const ens = await ethJsonProvider.lookupAddress(addr).catch(() => null);
      if (ens) {
        walletProfile.name = ens;
        paintWalletButton();
        try {
          const ensAvatar = await ethJsonProvider.getAvatar(ens).catch(() => null);
          walletProfile.avatar = getAvatarUrl(ens, ensAvatar || "") || (ens.endsWith(".eth") ? `https://metadata.ens.domains/mainnet/avatar/${ens}` : null);
        } catch (_e) {
          walletProfile.avatar = ens.endsWith(".eth") ? `https://metadata.ens.domains/mainnet/avatar/${ens}` : null;
        }
        identityCache.set(addr, { ...walletProfile });
        paintWalletButton();
        return;
      }
    } catch (_err) {}

    identityCache.set(addr, { ...walletProfile });
    paintWalletButton();
  }

  // Cached discovered treasuries
  let userTreasuries = [];
  let globalTreasuryCount = 0;

  // Active stock price feed AI cache
  // activeStockPriceFeedCache[stockAddress.toLowerCase()] = feedAddress
  // lastTreasuryActiveStock[treasuryId] = stockAddress.toLowerCase()
  const activeStockPriceFeedCache = {};
  const lastTreasuryActiveStock = {};

  async function getAiPriceFeedForActiveStock(treasuryId, stockAddress) {
    if (!stockAddress || stockAddress === ethers.ZeroAddress) return null;
    const sLower = stockAddress.toLowerCase();
    const tid = String(treasuryId ?? "");

    const prev = lastTreasuryActiveStock[tid];
    const hasChanged = prev && prev !== sLower;

    // Use cached feed unless active stock has changed
    if (!hasChanged && activeStockPriceFeedCache[sLower]) {
      return activeStockPriceFeedCache[sLower];
    }

    lastTreasuryActiveStock[tid] = sLower;

    try {
      const res = await fetch(`/api/treasury/price-feed?stock=${encodeURIComponent(stockAddress)}&treasury_id=${encodeURIComponent(treasuryId ?? "")}`);
      if (res.ok) {
        const data = await res.json();
        if (data.priceFeed && ethers.isAddress(data.priceFeed)) {
          activeStockPriceFeedCache[sLower] = data.priceFeed;
          return data.priceFeed;
        }
      }
    } catch (e) {
      console.warn("AI price feed resolution error:", e);
    }
    return activeStockPriceFeedCache[sLower] || null;
  }

  // DOM Elements
  let alertsContainer;
  let dashboardLoading;
  let dashboardDisconnected;
  let dashboardEmpty;
  let treasuriesGrid;
  let globalNextTreasuryIdEl;
  let userTreasuryCountEl;
  let txStatusBanner;
  let txStatusTitle;
  let txStatusDesc;
  let txStatusLink;
  let txStatusLinkWrapper;
  let walletBtn;
  let walletChoicePopup;
  let walletCopyPopup;
  let disconnectBtn;

  // Toast
  let copyToast;
  let toastTimer = null;

  function showToast(msg, isError = false) {
    if (!copyToast) copyToast = document.getElementById("copy-toast");
    if (!copyToast) return;
    copyToast.textContent = msg;
    copyToast.classList.toggle("is-error", isError);
    copyToast.setAttribute("role", isError ? "alert" : "status");
    copyToast.setAttribute("aria-live", isError ? "assertive" : "polite");
    copyToast.classList.add("is-visible");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => copyToast.classList.remove("is-visible"), 2500);
  }

  function shortAddr(addr) {
    if (!addr || addr === ethers.ZeroAddress) return "None";
    const s = String(addr);
    if (s.length < 12) return s;
    return `${s.slice(0, 6)}…${s.slice(-4)}`;
  }

  function formatUsd(amount18) {
    try {
      const val = Number(ethers.formatUnits(amount18, 18));
      return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(val);
    } catch (_) {
      return "$0.00";
    }
  }

  function formatTokenBalance(rawBalance, decimals = 18) {
    try {
      const formatted = ethers.formatUnits(rawBalance, decimals);
      const num = parseFloat(formatted);
      if (num === 0) return "0";
      if (num < 0.0001) return "<0.0001";
      return num.toLocaleString("en-US", { maximumFractionDigits: 4 });
    } catch (_) {
      return "0";
    }
  }

  function getTokenInfo(address) {
    if (!address || address === ethers.ZeroAddress) return { symbol: "None", name: "None", decimals: 18 };
    const norm = address.toLowerCase();
    return KNOWN_TOKENS[norm] || { symbol: shortAddr(address), name: "ERC20 Token", decimals: 18 };
  }

  function getBaseScanUrl(addressOrTx, type = "address") {
    return `${BASESCAN_URL}/${type}/${addressOrTx}`;
  }

  // --- Initializer ---
  document.addEventListener("DOMContentLoaded", () => {
    initTreasuryPage();
  });

  async function initTreasuryPage() {
    const pageLoader = document.querySelector(".page-loader");
    if (pageLoader && document.readyState === "complete") {
      pageLoader.classList.add("is-hidden");
    }
    // Cache Elements
    alertsContainer = document.getElementById("treasury-alerts");
    dashboardLoading = document.getElementById("dashboard-loading");
    dashboardDisconnected = document.getElementById("dashboard-disconnected");
    dashboardEmpty = document.getElementById("dashboard-empty");
    treasuriesGrid = document.getElementById("treasuries-grid");
    globalNextTreasuryIdEl = document.getElementById("global-next-treasury-id");
    userTreasuryCountEl = document.getElementById("user-treasury-count");
    txStatusBanner = document.getElementById("tx-status-banner");
    txStatusTitle = document.getElementById("tx-status-title");
    txStatusDesc = document.getElementById("tx-status-desc");
    txStatusLink = document.getElementById("tx-status-link");
    txStatusLinkWrapper = document.getElementById("tx-status-link-wrapper");
    walletBtn = document.getElementById("wallet-btn");
    walletChoicePopup = document.getElementById("wallet-choice-popup");
    walletCopyPopup = document.getElementById("wallet-copy-popup");
    disconnectBtn = document.getElementById("disconnect-btn");
    copyToast = document.getElementById("copy-toast");

    treasuryAddress = window.BASEDCHAD?.treasuryAddress || window.STOCKTALK?.treasuryAddress || DEFAULT_TREASURY_ADDRESS;

    // Base JSON-RPC Provider for read-only reliable queries
    if (global.ethers) {
      baseProvider = new ethers.JsonRpcProvider(BASE_RPC_URL, {
        chainId: BASE_CHAIN_ID,
        name: "base",
      });
    }

    // Bind event listeners
    bindGlobalEvents();

    // Ensure tx banner is hidden on initialization
    hideTxBanner();

    // Init Privy & Wallet
    window.Privy?.init?.();
    setupWalletIntegration();

    // Initialize floating assistant widget
    initFloatingAgentWidget();

    // Load contract artifacts & verify bytecode
    await loadContractsAndVerify();

    // Check wallet session & load dashboard
    await syncConnectedWallet();
  }

  // --- Contract Loading & Verification ---
  async function loadContractsAndVerify() {
    try {
      const res = await fetch("/api/treasury/contracts");
      if (!res.ok) throw new Error("Could not fetch contract artifacts from server.");
      contractArtifacts = await res.json();
      treasuryAddress = contractArtifacts.treasuryAddress || treasuryAddress;

      // Verify contract bytecode on Base Mainnet
      const code = await baseProvider.getCode(treasuryAddress);
      if (!code || code === "0x" || code.length <= 2) {
        isContractMissing = true;
        renderAlert(
          "danger",
          `Missing Bytecode: No contract code found at configured treasury address (${treasuryAddress}) on Base Mainnet. Transactions have been disabled. Never silently falling back.`
        );
        disableActionButtons();
        return;
      }

      // Initialize read-only contract instance
      treasuryContract = new ethers.Contract(treasuryAddress, contractArtifacts.treasuryAbi, baseProvider);
    } catch (err) {
      console.error("Contract initialization failed:", err);
      renderAlert(
        "danger",
        `Contract Initialization Error: ${err.message || "Failed to load treasury contract."}`
      );
    }
  }

  function renderAlert(type, message, actionBtn = null) {
    if (!alertsContainer) return;
    alertsContainer.innerHTML = "";
    const alertEl = document.createElement("div");
    alertEl.className = `alert alert-${type}`;
    alertEl.innerHTML = `<div class="alert-message">${message}</div>`;
    if (actionBtn) {
      alertEl.appendChild(actionBtn);
    }
    alertsContainer.appendChild(alertEl);
  }

  function clearAlerts() {
    if (alertsContainer) alertsContainer.innerHTML = "";
  }

  function disableActionButtons() {
    const createBtn = document.getElementById("create-treasury-btn");
    const emptyCreateBtn = document.getElementById("empty-create-btn");
    if (createBtn) createBtn.disabled = true;
    if (emptyCreateBtn) emptyCreateBtn.disabled = true;
  }

  // --- Wallet Setup ---
  function setupWalletIntegration() {
    // Open choice modal
    walletBtn?.addEventListener("click", (e) => {
      e.stopPropagation();
      if (activeWallet) {
        const isHidden = walletCopyPopup.hidden;
        walletCopyPopup.hidden = !isHidden;
        walletCopyPopup.style.display = isHidden ? "flex" : "none";
      } else {
        walletChoicePopup.hidden = false;
        walletChoicePopup.style.display = "flex";
      }
    });

    document.getElementById("privy-close-btn")?.addEventListener("click", () => {
      walletChoicePopup.hidden = true;
      walletChoicePopup.style.display = "none";
    });

    // Wallet option clicks
    document.querySelectorAll(".privy-wallet-option").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const type = btn.getAttribute("data-wallet");
        walletChoicePopup.hidden = true;
        walletChoicePopup.style.display = "none";
        await connectWalletType(type);
      });
    });

    // Copy wallet address
    document.getElementById("copy-wallet-address")?.addEventListener("click", () => {
      if (activeWallet) {
        navigator.clipboard.writeText(activeWallet);
        showToast("Address copied");
        walletCopyPopup.hidden = true;
        walletCopyPopup.style.display = "none";
      }
    });

    // Disconnect
    disconnectBtn?.addEventListener("click", async () => {
      await window.Privy?.disconnect?.();
      activeWallet = null;
      activeProvider = null;
      walletProfile = { name: null, avatar: null };
      walletCopyPopup.hidden = true;
      walletCopyPopup.style.display = "none";
      paintWalletButton();
      renderDisconnected();
    });

    // Close popups on click outside
    document.addEventListener("click", (e) => {
      if (!walletChoicePopup?.contains(e.target) && !walletBtn?.contains(e.target)) {
        walletChoicePopup.hidden = true;
        walletChoicePopup.style.display = "none";
      }
      if (!walletCopyPopup?.contains(e.target) && !walletBtn?.contains(e.target)) {
        walletCopyPopup.hidden = true;
        walletCopyPopup.style.display = "none";
      }
    });
  }

  async function connectWalletType(type) {
    try {
      showToast("Connecting wallet...");
      const res = await window.Privy.connect(type);
      if (res?.address) {
        activeWallet = res.address.toLowerCase();
        activeProvider = window.Privy.getProvider();
        showToast("Wallet connected");
        await verifyNetworkAndSync();
      }
    } catch (err) {
      console.error("Connection failed:", err);
      const message = err.message || "Wallet connection rejected.";
      const extensionMissing = /extension not detected|no (compatible )?(evm )?wallet detected|no compatible wallet provider found/i.test(message);
      showToast(message, extensionMissing);
    }
  }

  async function syncConnectedWallet() {
    const saved = window.Privy?.getConnectedWallet?.();
    if (saved?.address) {
      activeWallet = saved.address.toLowerCase();
      activeProvider = window.Privy.getProvider();
      await verifyNetworkAndSync();
    } else {
      paintWalletButton();
      renderDisconnected();
    }
  }

  async function verifyNetworkAndSync() {
    paintWalletButton();
    if (!activeWallet) {
      renderDisconnected();
      return;
    }
    resolveIdentity(activeWallet);

    // Check chain ID
    try {
      if (activeProvider && typeof activeProvider.request === "function") {
        const chainHex = await activeProvider.request({ method: "eth_chainId" });
        const chainId = parseInt(chainHex, 16);
        if (chainId !== BASE_CHAIN_ID) {
          isWrongNetwork = true;
          const switchBtn = document.createElement("button");
          switchBtn.className = "btn btn-primary btn-sm ml-2";
          switchBtn.textContent = "Switch to Base";
          switchBtn.onclick = switchToBaseNetwork;

          renderAlert(
            "warning",
            `Wrong Network: Connected to chain ID ${chainId}. Please switch your wallet to Base Mainnet.`,
            switchBtn
          );
          disableActionButtons();
          renderDisconnected();
          return;
        }
      }
      isWrongNetwork = false;
      clearAlerts();
    } catch (err) {
      console.warn("Chain verification check:", err);
    }

    // Load Dashboard Data
    await loadTreasuriesDashboard();
  }

  async function switchToBaseNetwork() {
    if (!activeProvider) return;
    try {
      await activeProvider.request({
        method: "wallet_switchEthereumChain",
        params: [{ chainId: BASE_CHAIN_HEX }],
      });
      clearAlerts();
      await verifyNetworkAndSync();
    } catch (err) {
      if (err?.code === 4902 || /unrecognized|not added/i.test(err?.message || "")) {
        try {
          await activeProvider.request({
            method: "wallet_addEthereumChain",
            params: [
              {
                chainId: BASE_CHAIN_HEX,
                chainName: "Base",
                nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
                rpcUrls: [BASE_RPC_URL],
                blockExplorerUrls: [BASESCAN_URL],
              },
            ],
          });
          clearAlerts();
          await verifyNetworkAndSync();
        } catch (addErr) {
          showToast(addErr.message || "Failed to add Base network.");
        }
      } else {
        showToast(err.message || "Failed to switch to Base.");
      }
    }
  }

  function paintWalletButton() {
    if (!walletBtn) return;
    const networkPill = document.getElementById("network-pill");
    if (!activeWallet) {
      walletBtn.classList.remove("connected");
      walletBtn.innerHTML = "Connect wallet";
      walletBtn.setAttribute("aria-expanded", "false");
      walletBtn.removeAttribute("title");
      if (disconnectBtn) disconnectBtn.hidden = true;
      if (walletCopyPopup) {
        walletCopyPopup.hidden = true;
        walletCopyPopup.style.display = "none";
      }
      if (networkPill) {
        networkPill.hidden = true;
        networkPill.style.display = "none";
      }
      return;
    }
    const name = walletProfile.name || "";
    const label = name
      ? (name.length > 20 ? `${name.slice(0, 10)}…${name.slice(-7)}` : name)
      : shortAddr(activeWallet);
    const img = walletProfile.avatar
      ? `<img class="wallet-avatar" alt="" src="${walletProfile.avatar}" onerror="this.style.display='none'" referrerpolicy="no-referrer">`
      : "";
    walletBtn.classList.add("connected");
    walletBtn.innerHTML = `${img}<span>${label}</span>`;
    walletBtn.setAttribute("title", name ? `${name} (${activeWallet})` : activeWallet);
    if (disconnectBtn) disconnectBtn.hidden = false;
    if (networkPill) {
      networkPill.hidden = false;
      networkPill.style.display = "inline-flex";
    }
  }

  // --- Signer Helper ---
  async function getSigner() {
    if (!activeWallet || !activeProvider) {
      throw new Error("Wallet not connected. Please connect with Privy first.");
    }
    if (isWrongNetwork) {
      throw new Error("Please switch your wallet to Base Mainnet.");
    }
    if (isContractMissing) {
      throw new Error("Treasury contract bytecode missing on Base. Actions are disabled.");
    }

    const browserProvider = new ethers.BrowserProvider(activeProvider);
    return await browserProvider.getSigner();
  }

  // --- Dashboard Data Loading & Ownership Discovery ---
  async function loadTreasuriesDashboard() {
    if (!treasuryContract || !activeWallet) return;

    renderLoading(true);

    try {
      // 1. Fetch total treasuries on-chain
      const nextIdBig = await treasuryContract.nextTreasuryId();
      globalTreasuryCount = Number(nextIdBig);
      if (globalNextTreasuryIdEl) {
        globalNextTreasuryIdEl.textContent = globalTreasuryCount.toString();
      }

      if (globalTreasuryCount === 0) {
        userTreasuries = [];
        renderEmpty();
        return;
      }

      // 2. Discover treasuries owned by connected wallet
      // We scan IDs from 0 to nextTreasuryId - 1. We batch calls to avoid RPC timeouts.
      const discoveredIds = [];
      const batchSize = 10;
      for (let i = 0; i < globalTreasuryCount; i += batchSize) {
        const batch = [];
        for (let j = i; j < Math.min(i + batchSize, globalTreasuryCount); j++) {
          batch.push(
            (async (id) => {
              try {
                const creator = await treasuryContract.treasuryCreator(id);
                const admin = await treasuryContract.treasuryAdmin(id);
                const normCreator = (creator || "").toLowerCase();
                const normAdmin = (admin || "").toLowerCase();
                if (normCreator === activeWallet || normAdmin === activeWallet) {
                  return { id, creator, admin, isCreator: normCreator === activeWallet };
                }
              } catch (e) {
                console.warn(`Error reading creator for treasury #${id}:`, e);
              }
              return null;
            })(j)
          );
        }
        const batchResults = await Promise.all(batch);
        for (const item of batchResults) {
          if (item) discoveredIds.push(item);
        }
      }

      if (userTreasuryCountEl) {
        userTreasuryCountEl.textContent = discoveredIds.length.toString();
      }

      if (discoveredIds.length === 0) {
        userTreasuries = [];
        renderEmpty();
        return;
      }

      // 3. For each discovered treasury, load full on-chain details
      const fullDetails = await Promise.all(
        discoveredIds.map(async (meta) => {
          const tid = meta.id;
          try {
            const [
              activeStock,
              stockList,
              buyPct,
              slippageBps,
              inputToken,
              inputFee,
              paymentProcessor,
            ] = await Promise.all([
              treasuryContract.treasuryStock(tid).catch(() => ethers.ZeroAddress),
              treasuryContract.getTreasuryStocks(tid).catch(() => []),
              treasuryContract.treasuryBuyPercentage(tid).catch(() => 100n),
              treasuryContract.treasurySlippageBps(tid).catch(() => 100n),
              treasuryContract.treasuryInputToken(tid).catch(() => ethers.ZeroAddress),
              treasuryContract.treasuryInputPoolFee(tid).catch(() => 0),
              treasuryContract.treasuryPaymentProcessor(tid).catch(() => ethers.ZeroAddress),
            ]);

            // Load balances for each held stock
            const stockBalances = await Promise.all(
              stockList.map(async (stockAddr) => {
                const bal = await treasuryContract.treasuryStockBalances(tid, stockAddr).catch(() => 0n);
                const feed = await treasuryContract.treasuryStockPriceFeed(tid, stockAddr).catch(() => ethers.ZeroAddress);
                const tokenInfo = getTokenInfo(stockAddr);
                return {
                  address: stockAddr,
                  symbol: tokenInfo.symbol,
                  name: tokenInfo.name,
                  decimals: tokenInfo.decimals,
                  balance: bal,
                  priceFeed: feed,
                };
              })
            );

            // Fetch total stock value in USD
            let totalValueUsd = null;
            let valueUnavailableReason = null;
            try {
              const usdVal18 = await treasuryContract.getTreasuryStockValueUsd(tid);
              totalValueUsd = formatUsd(usdVal18);
            } catch (valErr) {
              // Stock value getter reverts when balance exists without feed, or feed is stale
              const hasBalWithoutFeed = stockBalances.some(
                (s) => s.balance > 0n && (!s.priceFeed || s.priceFeed === ethers.ZeroAddress)
              );
              if (hasBalWithoutFeed) {
                valueUnavailableReason = "Missing price feed for held stock balance";
              } else {
                valueUnavailableReason = "Oracle price feed unavailable or reverted on-chain";
              }
            }

            return {
              id: tid,
              creator: meta.creator,
              admin: meta.admin,
              isCreator: meta.isCreator,
              activeStock,
              activeStockInfo: getTokenInfo(activeStock),
              stocks: stockBalances,
              buyPercentage: Number(buyPct),
              slippageBps: Number(slippageBps),
              inputToken,
              inputTokenInfo: getTokenInfo(inputToken),
              inputPoolFee: Number(inputFee),
              paymentProcessor,
              totalValueUsd,
              valueUnavailableReason,
            };
          } catch (tErr) {
            console.error(`Failed loading details for treasury #${tid}:`, tErr);
            return null;
          }
        })
      );

      userTreasuries = fullDetails.filter(Boolean);
      renderTreasuriesGrid(userTreasuries);
    } catch (err) {
      console.error("Dashboard scan failed:", err);
      renderAlert("danger", `Failed reading on-chain treasuries: ${err.message || err}`);
    } finally {
      renderLoading(false);
    }
  }

  // --- Render Functions ---
  function renderLoading(loading) {
    if (dashboardLoading) {
      dashboardLoading.hidden = !loading;
      dashboardLoading.style.display = loading ? "flex" : "none";
    }
    if (loading) {
      if (dashboardDisconnected) {
        dashboardDisconnected.hidden = true;
        dashboardDisconnected.style.display = "none";
      }
      if (dashboardEmpty) {
        dashboardEmpty.hidden = true;
        dashboardEmpty.style.display = "none";
      }
      if (treasuriesGrid) {
        treasuriesGrid.hidden = true;
        treasuriesGrid.style.display = "none";
      }
    }
  }

  function renderDisconnected() {
    renderLoading(false);
    if (dashboardDisconnected) {
      dashboardDisconnected.hidden = false;
      dashboardDisconnected.style.display = "flex";
    }
    if (dashboardEmpty) {
      dashboardEmpty.hidden = true;
      dashboardEmpty.style.display = "none";
    }
    if (treasuriesGrid) {
      treasuriesGrid.hidden = true;
      treasuriesGrid.style.display = "none";
    }
    if (userTreasuryCountEl) userTreasuryCountEl.textContent = "—";
  }

  function renderEmpty() {
    renderLoading(false);
    if (dashboardDisconnected) {
      dashboardDisconnected.hidden = true;
      dashboardDisconnected.style.display = "none";
    }
    if (dashboardEmpty) {
      dashboardEmpty.hidden = false;
      dashboardEmpty.style.display = "flex";
    }
    if (treasuriesGrid) {
      treasuriesGrid.hidden = true;
      treasuriesGrid.style.display = "none";
    }
  }

  function renderTreasuriesGrid(treasuries) {
    renderLoading(false);
    if (dashboardDisconnected) {
      dashboardDisconnected.hidden = true;
      dashboardDisconnected.style.display = "none";
    }
    if (dashboardEmpty) {
      dashboardEmpty.hidden = true;
      dashboardEmpty.style.display = "none";
    }
    if (!treasuriesGrid) return;

    treasuriesGrid.hidden = false;
    treasuriesGrid.style.display = "grid";
    treasuriesGrid.innerHTML = "";

    treasuries.forEach((t) => {
      // Resolve & cache AI price feed for active stock in background
      if (t.activeStock && t.activeStock !== ethers.ZeroAddress) {
        getAiPriceFeedForActiveStock(t.id, t.activeStock);
      }

      const card = document.createElement("article");
      card.className = "treasury-card";
      card.id = `treasury-card-${t.id}`;

      // Value block
      let valueDisplayHtml = "";
      if (t.totalValueUsd !== null) {
        valueDisplayHtml = `
          <div class="val-number">${t.totalValueUsd}</div>
          <span class="val-sub">On-chain aggregate value</span>
        `;
      } else {
        valueDisplayHtml = `
          <div class="val-unavailable">Value Unavailable</div>
          <span class="val-reason" title="${t.valueUnavailableReason}">
            ⚠️ ${t.valueUnavailableReason || "Price feed not configured"}
          </span>
        `;
      }

      // Input Token status
      const hasInputToken = t.inputToken && t.inputToken !== ethers.ZeroAddress;
      const inputBadgeHtml = hasInputToken
        ? `<span class="badge badge-success">${t.inputTokenInfo.symbol} (${t.inputPoolFee / 10000}%)</span>`
        : `<span class="badge badge-warning" title="No input token configured. Processor requires this before pay() will succeed.">⚠️ Not configured</span>`;

      // Processor status
      const hasProcessor = t.paymentProcessor && t.paymentProcessor !== ethers.ZeroAddress;
      const processorBadgeHtml = hasProcessor
        ? `<span class="badge badge-success">Registered</span>`
        : `<span class="badge badge-subtle">Not Deployed</span>`;

      // Stock Balances List
      const stockItemsHtml = t.stocks.length > 0
        ? t.stocks.map(s => `
            <div class="stock-item-row">
              <div class="stock-token-meta">
                <span class="stock-symbol">${s.symbol}</span>
                <span class="stock-addr mono">${shortAddr(s.address)}</span>
              </div>
              <div class="stock-balance-val">
                ${formatTokenBalance(s.balance, s.decimals)}
              </div>
            </div>
          `).join("")
        : `<div class="empty-stock-row">No stock purchased yet</div>`;

      card.innerHTML = `
        <header class="card-header">
          <div class="card-title-row">
            <h2 class="card-title">Treasury #${t.id}</h2>
            <div class="card-badges">
              ${t.isCreator ? '<span class="badge badge-accent">Creator</span>' : '<span class="badge badge-subtle">Admin</span>'}
              ${processorBadgeHtml}
            </div>
          </div>
          <div class="card-creator-row">
            <span class="meta-label">Creator:</span>
            <a href="${getBaseScanUrl(t.creator)}" target="_blank" rel="noopener" class="mono-link">${shortAddr(t.creator)}</a>
            <button class="btn-icon-subtle copy-btn" data-copy="${t.creator}" aria-label="Copy creator address" title="Copy address">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>
            </button>
          </div>
        </header>

        <div class="card-valuation-box">
          <span class="val-label">Treasury Stock Value (USD)</span>
          ${valueDisplayHtml}
        </div>

        <div class="card-specs-grid">
          <div class="spec-cell">
            <span class="spec-label">Active Stock</span>
            <span class="spec-val">${t.activeStockInfo.symbol}</span>
          </div>
          <div class="spec-cell">
            <span class="spec-label">Buy %</span>
            <span class="spec-val">${t.buyPercentage}%</span>
          </div>
          <div class="spec-cell">
            <span class="spec-label">Slippage</span>
            <span class="spec-val">${t.slippageBps / 100}%</span>
          </div>
          <div class="spec-cell">
            <span class="spec-label">Input Token</span>
            <div class="spec-val-wrapper">${inputBadgeHtml}</div>
          </div>
        </div>

        <div class="card-section processor-section">
          <div class="section-title-row">
            <span class="spec-label">Payment Processor</span>
            ${hasProcessor ? `<span class="badge badge-success">Active</span>` : `<span class="badge badge-subtle">None</span>`}
          </div>
          ${hasProcessor ? `
            <div class="processor-address-row" title="${t.paymentProcessor}">
              <span class="mono processor-address-text">${t.paymentProcessor}</span>
              <div class="processor-address-actions">
                <a href="${getBaseScanUrl(t.paymentProcessor)}" target="_blank" rel="noopener" class="btn-icon-subtle" aria-label="View on BaseScan" title="View on BaseScan">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="14" height="14"><path d="M18 13v6a2 2 0 0 1-2-2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6M15 3h6v6M10 14L21 3"/></svg>
                </a>
                <button type="button" class="btn-icon-subtle copy-btn" data-copy="${t.paymentProcessor}" aria-label="Copy processor address" title="Copy address">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="14" height="14"><rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>
                </button>
              </div>
            </div>
          ` : `
            <div class="processor-missing-box">
              <span>No payment processor connected. Deploy one to route protocol revenue into this treasury.</span>
            </div>
          `}
        </div>

        <div class="card-section">
          <span class="spec-label">Held Stock Balances</span>
          <div class="stock-balances-container">
            ${stockItemsHtml}
          </div>
        </div>

        <footer class="card-actions">
          <button type="button" class="btn btn-primary btn-sm action-processor-btn" data-tid="${t.id}">
            ${hasProcessor ? "Reconfigure Processor" : "Set Up Payment Processor"}
          </button>
          <button type="button" class="btn btn-secondary btn-sm action-config-btn" data-tid="${t.id}">
            Configure
          </button>
          <button type="button" class="btn btn-secondary btn-sm action-withdraw-btn" data-tid="${t.id}">
            Withdraw
          </button>
        </footer>
      `;

      treasuriesGrid.appendChild(card);
    });

    // Bind card buttons
    bindCardActions();
  }

  function bindCardActions() {
    // Setup Payment Processor click
    document.querySelectorAll(".action-processor-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        const tid = Number(btn.getAttribute("data-tid"));
        openProcessorWizard(tid);
      });
    });

    // Configure click
    document.querySelectorAll(".action-config-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        const tid = Number(btn.getAttribute("data-tid"));
        openConfigureModal(tid);
      });
    });

    // Withdraw click
    document.querySelectorAll(".action-withdraw-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        const tid = Number(btn.getAttribute("data-tid"));
        openWithdrawModal(tid);
      });
    });
  }

  // Common error selectors for clean error messages
  const KNOWN_ERROR_SELECTORS = {
    "0xe0f8f0e2": "Invalid address: Target price feed address is not a deployed contract on this network.",
    "0x17c7b93c": "Unauthorized: Only the treasury creator can perform this action.",
    "0x45c38cba": "Unauthorized: Only the creator or admin can perform this action.",
    "0x62489e8e": "Unauthorized: Payment processor not registered for this treasury.",
    "0x1e8169d5": "Invalid amount.",
    "0x7b04fb6f": "Invalid buy percentage: must be between 1% and 100%.",
    "0x0918ee50": "Invalid slippage: maximum allowed slippage is 10%.",
    "0x0417e2b3": "Invalid Uniswap pool fee.",
    "0x38cb3708": "Unsupported stock token on Base.",
    "0x56308c33": "Unsupported input token.",
    "0x6bb317f4": "Missing price feed for this stock.",
    "0x76140a3e": "Invalid oracle price reported.",
    "0x10861d1a": "Stale price reported by oracle.",
    "0x8e17f310": "Insufficient swap output (slippage limit exceeded).",
    "0x42d1111e": "Insufficient stock balance in treasury vault."
  };

  function formatContractError(err) {
    if (!err) return "Execution reverted on-chain.";
    const errData = String(err.data || err.error?.data || "").toLowerCase();
    const errMsg = String(err.message || "").toLowerCase();
    for (const [selector, desc] of Object.entries(KNOWN_ERROR_SELECTORS)) {
      if (errData.includes(selector) || errMsg.includes(selector)) {
        return `${desc} (${selector})`;
      }
    }
    if (err.reason) return err.reason;
    if (err.shortMessage) return err.shortMessage;
    const rawMsg = err.message || "";
    const cleanMsg = rawMsg
      .replace(/\(action=.*?\)/gs, "")
      .replace(/transaction=\{.*?\}/gs, "")
      .replace(/invocation=.*?,/gs, "")
      .replace(/revert=.*?,/gs, "")
      .trim();
    return cleanMsg || "Execution reverted on-chain.";
  }

  // --- Tx Status Banner Helpers ---
  function showTxBanner(title, desc, txHash = null, isError = false) {
    if (!txStatusBanner) return;
    txStatusBanner.hidden = false;
    txStatusBanner.style.display = "flex";
    const isConfirmed = title === "Confirmed!";
    txStatusBanner.className = `tx-status-banner ${isError ? "is-error" : (isConfirmed ? "is-confirmed" : "is-active")}`;
    const spinner = txStatusBanner.querySelector(".tx-spinner");
    if (spinner) {
      spinner.style.display = (isError || isConfirmed) ? "none" : "";
    }
    if (txStatusTitle) txStatusTitle.textContent = title;
    if (txStatusDesc) txStatusDesc.textContent = desc;
    if (txHash && txStatusLink && txStatusLinkWrapper) {
      txStatusLink.href = getBaseScanUrl(txHash, "tx");
      txStatusLinkWrapper.hidden = false;
      txStatusLinkWrapper.style.display = "inline-block";
    } else if (txStatusLinkWrapper) {
      txStatusLinkWrapper.hidden = true;
      txStatusLinkWrapper.style.display = "none";
    }
  }

  function hideTxBanner() {
    if (!txStatusBanner) return;
    txStatusBanner.hidden = true;
    txStatusBanner.style.display = "none";
    if (txStatusLinkWrapper) {
      txStatusLinkWrapper.hidden = true;
      txStatusLinkWrapper.style.display = "none";
    }
  }

  // --- Global Event Binding ---
  function bindGlobalEvents() {
    // Create Treasury Button (Hero)
    document.getElementById("create-treasury-btn")?.addEventListener("click", () => {
      if (!activeWallet) {
        walletChoicePopup.hidden = false;
        return;
      }
      openCreateModal();
    });

    // Create Treasury Button (Empty State)
    document.getElementById("empty-create-btn")?.addEventListener("click", () => {
      if (!activeWallet) {
        walletChoicePopup.hidden = false;
        return;
      }
      openCreateModal();
    });

    // Confirm Create Treasury in Modal
    document.getElementById("confirm-create-treasury-btn")?.addEventListener("click", executeCreateTreasury);

    // Refresh button
    document.getElementById("refresh-treasuries-btn")?.addEventListener("click", () => {
      loadTreasuriesDashboard();
      showToast("Refreshed on-chain data");
    });

    // Dismiss Tx Banner
    document.getElementById("tx-status-close")?.addEventListener("click", hideTxBanner);

    // Delegated Copy Buttons
    document.addEventListener("click", (e) => {
      const copyBtn = e.target.closest(".copy-btn");
      if (copyBtn) {
        const text = copyBtn.getAttribute("data-copy");
        if (text) {
          navigator.clipboard.writeText(text);
          showToast("Copied to clipboard");
        }
      }
    });

    // Modal Close Triggers
    document.querySelectorAll("[data-close-modal]").forEach((el) => {
      el.addEventListener("click", () => {
        closeAllModals();
      });
    });

    // Escape Key closes modals
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        closeAllModals();
      }
    });
  }

  function closeAllModals() {
    document.querySelectorAll(".app-modal").forEach((m) => {
      m.hidden = true;
      m.style.display = "none";
    });
  }

  // --- FLOW: Create Treasury ---
  function openCreateModal() {
    const modal = document.getElementById("modal-create-treasury");
    if (modal) {
      modal.hidden = false;
      modal.style.display = "flex";
    }
  }

  async function executeCreateTreasury() {
    if (isSubmitting) return;
    const confirmBtn = document.getElementById("confirm-create-treasury-btn");

    try {
      isSubmitting = true;
      if (confirmBtn) {
        confirmBtn.disabled = true;
        confirmBtn.textContent = "Please sign in wallet...";
      }

      const signer = await getSigner();
      const writableContract = new ethers.Contract(treasuryAddress, contractArtifacts.treasuryAbi, signer);

      showTxBanner("Preparing transaction...", "Please sign createTreasury() in your wallet.");

      const tx = await sendContractTx(writableContract, "createTreasury", []);
      showTxBanner("Transaction submitted", `Waiting for confirmation on Base... (${tx.hash.slice(0, 10)}…)`, tx.hash);

      const receipt = await tx.wait();
      if (!receipt || receipt.status === 0) {
        throw new Error("Transaction reverted on-chain.");
      }

      // Parse TreasuryCreated event from receipt
      let newTreasuryId = null;
      for (const log of receipt.logs || []) {
        try {
          const parsed = writableContract.interface.parseLog(log);
          if (parsed && parsed.name === "TreasuryCreated") {
            newTreasuryId = parsed.args.treasuryId.toString();
            break;
          }
        } catch (_) {}
      }

      closeAllModals();
      showTxBanner(
        "Treasury Created!",
        `Treasury #${newTreasuryId || "new"} successfully created on Base.`,
        receipt.hash
      );
      showToast(`Treasury #${newTreasuryId || "new"} created!`);

      // Refresh dashboard to display the new treasury
      await loadTreasuriesDashboard();
    } catch (err) {
      console.error("createTreasury failed:", err);
      showTxBanner("Creation Failed", err.reason || err.message || "Failed to create treasury.", null, true);
    } finally {
      isSubmitting = false;
      if (confirmBtn) {
        confirmBtn.disabled = false;
        confirmBtn.textContent = "Sign & Create";
      }
    }
  }

  // --- FLOW: Setup & Deploy CommunityPaymentProcessor Wizard ---
  let wizardCurrentStep = 1;
  let wizardTreasuryData = null;

  function openProcessorWizard(treasuryId) {
    wizardTreasuryData = userTreasuries.find((t) => t.id === treasuryId);
    if (!wizardTreasuryData) return;

    wizardCurrentStep = 1;
    document.getElementById("wizard-treasury-id").value = treasuryId;
    document.getElementById("wizard-treasury-sub").textContent = `For Treasury #${treasuryId}`;

    // Reset fields
    document.getElementById("wizard-payment-token").value = USDC_ADDRESS;
    document.getElementById("wizard-revenue-recipient").value = "";
    document.getElementById("wizard-pool-fee").value = "500";
    document.getElementById("pool-fee-group").style.display = "none";
    document.getElementById("payment-token-hint").textContent = "Selected: USDC (0x8335...2913)";
    document.getElementById("wizard-step1-errors").hidden = true;
    document.getElementById("wizard-step2-errors").hidden = true;

    // Quick chip defaults
    document.querySelectorAll("#quick-payment-tokens .chip-btn").forEach((b) => b.classList.remove("chip-active"));
    document.querySelector('#quick-payment-tokens .chip-btn[data-token="' + USDC_ADDRESS + '"]')?.classList.add("chip-active");

    updateWizardStepUi(1);
    const procModal = document.getElementById("modal-processor-wizard");
    if (procModal) {
      procModal.hidden = false;
      procModal.style.display = "flex";
    }
  }

  // Bind wizard navigation and inputs
  function initWizardEvents() {
    // Quick token chip selection
    document.querySelectorAll("#quick-payment-tokens .chip-btn").forEach((chip) => {
      chip.addEventListener("click", () => {
        document.querySelectorAll("#quick-payment-tokens .chip-btn").forEach((b) => b.classList.remove("chip-active"));
        chip.classList.add("chip-active");

        const token = chip.getAttribute("data-token");
        const symbol = chip.getAttribute("data-symbol");
        const fee = chip.getAttribute("data-fee");
        const isCustom = chip.getAttribute("data-custom");

        const tokenInput = document.getElementById("wizard-payment-token");
        const poolFeeGroup = document.getElementById("pool-fee-group");
        const feeSelect = document.getElementById("wizard-pool-fee");
        const hintEl = document.getElementById("payment-token-hint");

        if (isCustom) {
          tokenInput.value = "";
          tokenInput.focus();
          poolFeeGroup.style.display = "block";
          hintEl.textContent = "Enter any valid ERC20 token address on Base.";
        } else {
          tokenInput.value = token;
          if (token.toLowerCase() === USDC_ADDRESS.toLowerCase()) {
            poolFeeGroup.style.display = "none";
            feeSelect.value = "0";
            hintEl.textContent = "Selected: USDC (0x8335...2913)";
          } else {
            poolFeeGroup.style.display = "block";
            if (fee) feeSelect.value = fee;
            hintEl.textContent = `Selected: ${symbol} (${shortAddr(token)})`;
          }
        }
      });
    });

    // Custom address typing
    document.getElementById("wizard-payment-token")?.addEventListener("input", (e) => {
      const val = e.target.value.trim().toLowerCase();
      const poolFeeGroup = document.getElementById("pool-fee-group");
      if (val === USDC_ADDRESS.toLowerCase()) {
        poolFeeGroup.style.display = "none";
      } else {
        poolFeeGroup.style.display = "block";
      }
    });

    // Use Connected Wallet for Revenue Recipient
    document.getElementById("use-connected-wallet-btn")?.addEventListener("click", () => {
      if (activeWallet) {
        document.getElementById("wizard-revenue-recipient").value = activeWallet;
      }
    });

    // Back button
    document.getElementById("wizard-back-btn")?.addEventListener("click", () => {
      if (wizardCurrentStep > 1 && wizardCurrentStep < 3) {
        updateWizardStepUi(wizardCurrentStep - 1);
      }
    });

    // Next / Execute button
    document.getElementById("wizard-next-btn")?.addEventListener("click", handleWizardNext);
  }

  function updateWizardStepUi(step) {
    wizardCurrentStep = step;
    for (let i = 1; i <= 3; i++) {
      const pane = document.getElementById(`wizard-pane-${i}`);
      const indicator = document.getElementById(`step-indicator-${i}`);
      if (pane) {
        pane.hidden = i !== step;
        pane.style.display = i === step ? "block" : "none";
      }
      if (indicator) {
        indicator.classList.toggle("is-active", i === step);
        indicator.classList.toggle("is-completed", i < step);
      }
    }

    const backBtn = document.getElementById("wizard-back-btn");
    const nextBtn = document.getElementById("wizard-next-btn");
    const cancelBtn = document.getElementById("wizard-cancel-btn");

    if (step === 1) {
      if (backBtn) backBtn.style.display = "none";
      if (cancelBtn) cancelBtn.style.display = "inline-block";
      if (nextBtn) {
        nextBtn.textContent = "Next: Verify Plan";
        nextBtn.disabled = false;
      }
    } else if (step === 2) {
      if (backBtn) backBtn.style.display = "inline-block";
      if (cancelBtn) cancelBtn.style.display = "inline-block";
      if (nextBtn) {
        nextBtn.textContent = "Deploy & Register Processor";
        nextBtn.disabled = false;
      }
    } else if (step === 3) {
      if (backBtn) backBtn.style.display = "none";
      if (cancelBtn) cancelBtn.style.display = "none";
      if (nextBtn) {
        nextBtn.textContent = "Processing...";
        nextBtn.disabled = true;
      }
    }
  }

  async function handleWizardNext() {
    if (wizardCurrentStep === 1) {
      // Validate Step 1
      const tokenInput = document.getElementById("wizard-payment-token").value.trim();
      const recipientInput = document.getElementById("wizard-revenue-recipient").value.trim();
      const poolFeeVal = parseInt(document.getElementById("wizard-pool-fee").value, 10);
      const errorsEl = document.getElementById("wizard-step1-errors");

      errorsEl.hidden = true;
      errorsEl.innerHTML = "";

      if (!ethers.isAddress(tokenInput) || tokenInput === ethers.ZeroAddress) {
        errorsEl.textContent = "Please enter a valid, non-zero ERC20 payment token address on Base.";
        errorsEl.hidden = false;
        return;
      }

      if (!ethers.isAddress(recipientInput) || recipientInput === ethers.ZeroAddress) {
        errorsEl.textContent = "Please enter a valid, non-zero revenue recipient address. Do not use 0x0.";
        errorsEl.hidden = false;
        return;
      }

      // Populate Step 2 Summary & Check Treasury Input Token
      document.getElementById("summary-treasury-id").textContent = `#${wizardTreasuryData.id}`;
      document.getElementById("summary-payment-token").textContent = tokenInput;
      document.getElementById("summary-revenue-recipient").textContent = recipientInput;

      const isUsdc = tokenInput.toLowerCase() === USDC_ADDRESS.toLowerCase();
      const feeRow = document.getElementById("summary-pool-fee-row");
      if (!isUsdc) {
        feeRow.style.display = "flex";
        document.getElementById("summary-pool-fee").textContent = `${poolFeeVal} (${poolFeeVal / 10000}%)`;
      } else {
        feeRow.style.display = "none";
      }

      // Check current treasury input token vs selected payment token
      const currentInputToken = (wizardTreasuryData.inputToken || "").toLowerCase();
      const selectedTokenNorm = tokenInput.toLowerCase();
      const statusBox = document.getElementById("input-token-status-box");
      const pipelineTokenItem = document.getElementById("pipeline-action-input-token");
      const pipelineTokenDesc = document.getElementById("pipeline-token-desc");

      if (currentInputToken === ethers.ZeroAddress.toLowerCase()) {
        // Requirement: Newly created treasuries have NO configured input token.
        // Must configure input token first so pay() will not revert!
        statusBox.className = "callout-box callout-warning";
        statusBox.innerHTML = `
          <strong>Input Token Configuration Required:</strong>
          <p>Treasury #${wizardTreasuryData.id} has not set an input token yet. <code class="code-inline">CommunityPaymentProcessor</code> requires the treasury input token to match its payment token (${shortAddr(tokenInput)}), or <code class="code-inline">pay()</code> will revert.</p>
          <p><strong>Step 1</strong> will configure the treasury input token before deployment.</p>
        `;
        pipelineTokenItem.classList.remove("is-skipped");
        pipelineTokenDesc.textContent = `Set input token to ${shortAddr(tokenInput)} (Transaction 1 of 3)`;
      } else if (currentInputToken !== selectedTokenNorm) {
        statusBox.className = "callout-box callout-warning";
        statusBox.innerHTML = `
          <strong>Input Token Mismatch:</strong>
          <p>Treasury #${wizardTreasuryData.id} is configured for input token <code class="code-inline">${shortAddr(wizardTreasuryData.inputToken)}</code>, but you selected <code class="code-inline">${shortAddr(tokenInput)}</code>.</p>
          <p><strong>Step 1</strong> will update the treasury input token to match (${shortAddr(tokenInput)}).</p>
        `;
        pipelineTokenItem.classList.remove("is-skipped");
        pipelineTokenDesc.textContent = `Update input token to ${shortAddr(tokenInput)} (Transaction 1 of 3)`;
      } else {
        // Already matching!
        statusBox.className = "callout-box callout-success";
        statusBox.innerHTML = `
          <strong>Input Token Aligned:</strong>
          <p>Treasury #${wizardTreasuryData.id} already has its input token configured to match ${shortAddr(tokenInput)}. No extra input-token transaction is needed.</p>
        `;
        pipelineTokenItem.classList.add("is-skipped");
        pipelineTokenDesc.textContent = "Already configured (Skipped)";
      }

      updateWizardStepUi(2);
    } else if (wizardCurrentStep === 2) {
      // Execute Deployment and Registration Flow
      await executeProcessorSetup();
    }
  }

  async function executeProcessorSetup() {
    updateWizardStepUi(3);
    const execTitle = document.getElementById("exec-status-title");
    const execDesc = document.getElementById("exec-status-desc");
    const execTxList = document.getElementById("exec-tx-list");
    const spinner = document.getElementById("exec-spinner");

    execTxList.innerHTML = "";

    const tid = wizardTreasuryData.id;
    const paymentToken = document.getElementById("wizard-payment-token").value.trim();
    const revenueRecipient = document.getElementById("wizard-revenue-recipient").value.trim();
    const isUsdc = paymentToken.toLowerCase() === USDC_ADDRESS.toLowerCase();
    const poolFee = isUsdc ? 0 : parseInt(document.getElementById("wizard-pool-fee").value, 10);

    const currentInputToken = (wizardTreasuryData.inputToken || "").toLowerCase();
    const needsSetInputToken = currentInputToken !== paymentToken.toLowerCase();

    function addPipelineLog(msg, txHash = null, isSuccess = false, isErr = false) {
      const item = document.createElement("div");
      item.className = `exec-log-item ${isSuccess ? "log-success" : ""} ${isErr ? "log-error" : ""}`;
      let html = `<span>${msg}</span>`;
      if (txHash) {
        html += `<a href="${getBaseScanUrl(txHash, "tx")}" target="_blank" rel="noopener" class="mono-link">View Tx →</a>`;
      }
      item.innerHTML = html;
      execTxList.appendChild(item);
    }

    try {
      const signer = await getSigner();
      const writableTreasury = new ethers.Contract(treasuryAddress, contractArtifacts.treasuryAbi, signer);

      // Phase 1: Set Treasury Input Token if needed
      if (needsSetInputToken) {
        execTitle.textContent = "Step 1 of 3: Setting Treasury Input Token...";
        execDesc.textContent = "Please sign setTreasuryInputToken() in your wallet.";
        addPipelineLog(`Signing setTreasuryInputToken(${tid}, ${shortAddr(paymentToken)}, ${poolFee})...`);

        const setTokenTx = await sendContractTx(writableTreasury, "setTreasuryInputToken", [tid, paymentToken, poolFee]);
        addPipelineLog(`Submitted input token tx (${setTokenTx.hash.slice(0, 10)}…)`, setTokenTx.hash);

        const setTokenReceipt = await setTokenTx.wait();
        if (!setTokenReceipt || setTokenReceipt.status === 0) {
          throw new Error("Failed to set treasury input token: transaction reverted.");
        }
        addPipelineLog("Treasury input token successfully configured!", setTokenTx.hash, true);
      }

      // Phase 2: Deploy CommunityPaymentProcessor
      execTitle.textContent = "Step 2 of 3: Deploying CommunityPaymentProcessor...";
      execDesc.textContent = "Please sign contract deployment in your wallet.";
      addPipelineLog(`Deploying CommunityPaymentProcessor(${shortAddr(paymentToken)}, ${shortAddr(treasuryAddress)}, #${tid}, ${shortAddr(revenueRecipient)})...`);

      const processorFactory = new ethers.ContractFactory(
        contractArtifacts.processorAbi,
        contractArtifacts.processorBytecode,
        signer
      );

      const deployTxReq = await processorFactory.getDeployTransaction(
        paymentToken,
        treasuryAddress,
        tid,
        revenueRecipient
      );

      const deployTx = await signer.sendTransaction({
        ...deployTxReq,
        data: withBuilderSuffix(deployTxReq.data)
      });

      addPipelineLog(`Deployment tx submitted (${deployTx.hash.slice(0, 10)}…)`, deployTx.hash);

      const deployReceipt = await deployTx.wait();
      if (!deployReceipt || deployReceipt.status === 0) {
        throw new Error("Failed to deploy CommunityPaymentProcessor: transaction reverted.");
      }
      const deployedProcessorAddress = deployReceipt.contractAddress || ethers.getCreateAddress({ from: deployTx.from, nonce: deployTx.nonce });
      addPipelineLog(`Processor deployed at ${deployedProcessorAddress}!`, deployTx.hash, true);

      // Phase 3: Register Processor on Treasury
      execTitle.textContent = "Step 3 of 3: Registering Payment Processor...";
      execDesc.textContent = "Please sign setTreasuryPaymentProcessor() in your wallet.";
      addPipelineLog(`Calling setTreasuryPaymentProcessor(#${tid}, ${deployedProcessorAddress})...`);

      const registerTx = await sendContractTx(writableTreasury, "setTreasuryPaymentProcessor", [tid, deployedProcessorAddress]);
      addPipelineLog(`Registration tx submitted (${registerTx.hash.slice(0, 10)}…)`, registerTx.hash);

      const registerReceipt = await registerTx.wait();
      if (!registerReceipt || registerReceipt.status === 0) {
        throw new Error("Failed to register processor on treasury: transaction reverted.");
      }
      addPipelineLog("Processor successfully registered to Treasury!", registerTx.hash, true);

      // Complete!
      spinner.style.display = "none";
      execTitle.textContent = "Setup Complete!";
      execDesc.textContent = `CommunityPaymentProcessor is now active for Treasury #${tid}.`;

      const doneBtn = document.getElementById("wizard-next-btn");
      doneBtn.textContent = "Done";
      doneBtn.disabled = false;
      doneBtn.onclick = () => {
        closeAllModals();
      };

      showToast(`Processor deployed & registered to Treasury #${tid}!`);
      await loadTreasuriesDashboard();
    } catch (err) {
      console.error("Processor deployment pipeline failed:", err);
      spinner.style.display = "none";
      execTitle.textContent = "Setup Failed";
      execDesc.textContent = err.reason || err.message || "An error occurred during processor deployment.";
      addPipelineLog(`Error: ${err.reason || err.message || err}`, null, false, true);

      const retryBtn = document.getElementById("wizard-next-btn");
      retryBtn.textContent = "Close";
      retryBtn.disabled = false;
      retryBtn.onclick = () => closeAllModals();
    }
  }

  // --- FLOW: Configure Treasury Modal ---
  function openConfigureModal(treasuryId) {
    const t = userTreasuries.find((item) => item.id === treasuryId);
    if (!t) return;

    document.getElementById("config-treasury-id").value = treasuryId;
    document.getElementById("config-treasury-sub").textContent = `Treasury #${treasuryId}`;
    document.getElementById("cfg-input-token").value = t.inputToken === ethers.ZeroAddress ? "" : t.inputToken;
    document.getElementById("cfg-input-fee").value = t.inputPoolFee || 0;
    document.getElementById("cfg-buy-pct").value = t.buyPercentage;
    document.getElementById("cfg-slippage").value = t.slippageBps;
    document.getElementById("cfg-admin-addr").value = t.admin === ethers.ZeroAddress ? "" : t.admin;

    // Active stock dropdown selection
    const stockSelect = document.getElementById("cfg-stock-select");
    if (stockSelect) {
      const activeLower = (t.activeStock || "").toLowerCase();
      let matched = false;
      for (let i = 0; i < stockSelect.options.length; i++) {
        if (stockSelect.options[i].value.toLowerCase() === activeLower) {
          stockSelect.selectedIndex = i;
          matched = true;
          break;
        }
      }
      if (!matched && t.activeStock && t.activeStock !== ethers.ZeroAddress) {
        const customOpt = document.createElement("option");
        customOpt.value = t.activeStock;
        customOpt.textContent = `${shortAddr(t.activeStock)} (Active Stock)`;
        stockSelect.appendChild(customOpt);
        stockSelect.value = t.activeStock;
      }
    }

    // Prefill price feed from on-chain setting or AI cache
    const currentStock = stockSelect ? stockSelect.value : t.activeStock;
    const configuredFeed = t.stocks.find((s) => s.address.toLowerCase() === (currentStock || "").toLowerCase())?.priceFeed;
    const feedInput = document.getElementById("cfg-price-feed");
    const feedHint = document.getElementById("cfg-price-feed-hint");
    if (configuredFeed && configuredFeed !== ethers.ZeroAddress) {
      feedInput.value = configuredFeed;
      if (feedHint) feedHint.textContent = `Configured on-chain: ${shortAddr(configuredFeed)}`;
    } else {
      feedInput.value = "";
      if (feedHint) feedHint.textContent = "Querying AI for active stock Chainlink price feed...";
      getAiPriceFeedForActiveStock(treasuryId, currentStock).then((aiFeed) => {
        if (aiFeed) {
          if (!feedInput.value || feedInput.value === ethers.ZeroAddress) {
            feedInput.value = aiFeed;
          }
          if (feedHint) feedHint.textContent = `AI Auto-Selected Feed: ${shortAddr(aiFeed)} (Cached)`;
        } else if (feedHint) {
          feedHint.textContent = "AI price feed resolution unavailable. Enter AggregatorV3 address manually.";
        }
      });
    }

    // Reset tabs
    document.querySelectorAll(".config-tabs .tab-btn").forEach((b) => b.classList.remove("is-active"));
    document.querySelector('.config-tabs .tab-btn[data-tab="tab-input-token"]')?.classList.add("is-active");
    document.querySelectorAll(".tab-content").forEach((c) => {
      c.hidden = true;
      c.style.display = "none";
    });
    const firstTab = document.getElementById("tab-input-token");
    if (firstTab) {
      firstTab.hidden = false;
      firstTab.style.display = "block";
    }
    document.getElementById("config-errors").hidden = true;

    const cfgModal = document.getElementById("modal-configure-treasury");
    if (cfgModal) {
      cfgModal.hidden = false;
      cfgModal.style.display = "flex";
    }
  }

  function initConfigModalEvents() {
    // Tab switching
    document.querySelectorAll(".config-tabs .tab-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        document.querySelectorAll(".config-tabs .tab-btn").forEach((b) => b.classList.remove("is-active"));
        btn.classList.add("is-active");
        const tabId = btn.getAttribute("data-tab");
        document.querySelectorAll(".tab-content").forEach((c) => {
          c.hidden = true;
          c.style.display = "none";
        });
        const activeTab = document.getElementById(tabId);
        if (activeTab) {
          activeTab.hidden = false;
          activeTab.style.display = "block";
        }
      });
    });

    // Save Input Token
    document.getElementById("cfg-save-input-token-btn")?.addEventListener("click", async () => {
      const tid = Number(document.getElementById("config-treasury-id").value);
      let token = document.getElementById("cfg-input-token").value.trim();
      let fee = parseInt(document.getElementById("cfg-input-fee").value, 10) || 0;

      if (!token) token = ethers.ZeroAddress;
      if (!ethers.isAddress(token)) {
        showConfigError("Invalid token address.");
        return;
      }
      await executeContractAction(
        `Update Input Token on Treasury #${tid}`,
        async (contract) => await sendContractTx(contract, "setTreasuryInputToken", [tid, token, fee])
      );
    });

    // Save Buy %
    document.getElementById("cfg-save-buy-pct-btn")?.addEventListener("click", async () => {
      const tid = Number(document.getElementById("config-treasury-id").value);
      const pct = parseInt(document.getElementById("cfg-buy-pct").value, 10);
      if (isNaN(pct) || pct < 1 || pct > 100) {
        showConfigError("Buy Percentage must be between 1 and 100.");
        return;
      }
      await executeContractAction(
        `Update Buy Percentage to ${pct}% on Treasury #${tid}`,
        async (contract) => await sendContractTx(contract, "setTreasuryBuyPercentage", [tid, pct])
      );
    });

    // Save Slippage
    document.getElementById("cfg-save-slippage-btn")?.addEventListener("click", async () => {
      const tid = Number(document.getElementById("config-treasury-id").value);
      const slippage = parseInt(document.getElementById("cfg-slippage").value, 10);
      if (isNaN(slippage) || slippage > 1000) {
        showConfigError("Slippage must be <= 1000 bps (10%).");
        return;
      }
      await executeContractAction(
        `Update Slippage to ${slippage} bps on Treasury #${tid}`,
        async (contract) => await sendContractTx(contract, "setTreasurySlippageBps", [tid, slippage])
      );
    });

    // Detect active stock selection change and auto-select Chainlink price feed
    document.getElementById("cfg-stock-select")?.addEventListener("change", async (e) => {
      const newStock = e.target.value.trim();
      const tid = Number(document.getElementById("config-treasury-id").value);
      const feedInput = document.getElementById("cfg-price-feed");
      const feedHint = document.getElementById("cfg-price-feed-hint");
      if (ethers.isAddress(newStock) && newStock !== ethers.ZeroAddress) {
        if (feedHint) feedHint.textContent = "Active stock changed. Querying AI for Chainlink price feed...";
        const aiFeed = await getAiPriceFeedForActiveStock(tid, newStock);
        if (aiFeed) {
          feedInput.value = aiFeed;
          if (feedHint) feedHint.textContent = `AI Auto-Selected Feed: ${shortAddr(aiFeed)} (Cached)`;
        }
      }
    });

    // Single button: Save Active Stock & Price Feed
    document.getElementById("cfg-save-stock-feed-btn")?.addEventListener("click", async () => {
      const tid = Number(document.getElementById("config-treasury-id").value);
      const stock = (document.getElementById("cfg-stock-select")?.value || "").trim();
      const fee = parseInt(document.getElementById("cfg-stock-fee")?.value, 10) || 500;
      const feed = (document.getElementById("cfg-price-feed")?.value || "").trim();

      if (!stock || !ethers.isAddress(stock) || stock === ethers.ZeroAddress) {
        showConfigError("Please select a valid tokenized stock.");
        return;
      }
      if (!feed || !ethers.isAddress(feed) || feed === ethers.ZeroAddress) {
        showConfigError("Please provide a valid Chainlink price feed address.");
        return;
      }

      // Pre-flight check: verify price feed is a deployed contract
      try {
        const provider = await getProvider();
        if (provider) {
          const code = await provider.getCode(feed);
          if (!code || code === "0x") {
            showConfigError("Price feed address has no contract bytecode deployed on this network (invalid AggregatorV3).");
            return;
          }
        }
      } catch (e) {
        console.warn("Could not check price feed contract code pre-flight:", e);
      }

      const t = userTreasuries.find((i) => i.id === tid);
      const isStockChanged = !t || (t.activeStock || "").toLowerCase() !== stock.toLowerCase();
      const currentFeed = t?.stocks?.find((s) => s.address.toLowerCase() === stock.toLowerCase())?.priceFeed;
      const isFeedChanged = !currentFeed || currentFeed.toLowerCase() !== feed.toLowerCase();

      if (!isStockChanged && !isFeedChanged) {
        showToast("Stock and price feed are already configured.");
        closeAllModals();
        return;
      }

      await executeSaveStockAndFeed(tid, stock, fee, feed, isStockChanged, isFeedChanged);
    });

    // Save Admin
    document.getElementById("cfg-save-admin-btn")?.addEventListener("click", async () => {
      const tid = Number(document.getElementById("config-treasury-id").value);
      let admin = document.getElementById("cfg-admin-addr").value.trim();
      if (!admin) admin = ethers.ZeroAddress;
      if (!ethers.isAddress(admin)) {
        showConfigError("Invalid admin address.");
        return;
      }
      await executeContractAction(
        `Set Admin on Treasury #${tid}`,
        async (contract) => await sendContractTx(contract, "setTreasuryAdmin", [tid, admin])
      );
    });
  }

  function showConfigError(msg) {
    const errEl = document.getElementById("config-errors");
    if (errEl) {
      errEl.textContent = msg;
      errEl.hidden = false;
    }
  }

  // --- FLOW: Withdraw Stock Modal ---
  function openWithdrawModal(treasuryId) {
    const t = userTreasuries.find((item) => item.id === treasuryId);
    if (!t) return;

    document.getElementById("withdraw-treasury-id").value = treasuryId;
    document.getElementById("withdraw-treasury-sub").textContent = `Treasury #${treasuryId}`;

    const selectEl = document.getElementById("withdraw-stock-select");
    selectEl.innerHTML = "";

    t.stocks.forEach((s) => {
      const opt = document.createElement("option");
      opt.value = s.address;
      opt.textContent = `${s.symbol} - Balance: ${formatTokenBalance(s.balance, s.decimals)}`;
      opt.setAttribute("data-raw", s.balance.toString());
      opt.setAttribute("data-decimals", s.decimals);
      selectEl.appendChild(opt);
    });

    if (t.stocks.length === 0) {
      const opt = document.createElement("option");
      opt.value = "";
      opt.textContent = "No stocks held in this treasury";
      selectEl.appendChild(opt);
    }

    updateWithdrawAvailable();
    document.getElementById("withdraw-amount").value = "";
    document.getElementById("withdraw-recipient").value = activeWallet || "";
    document.getElementById("withdraw-errors").hidden = true;
    const wModal = document.getElementById("modal-withdraw-stock");
    if (wModal) {
      wModal.hidden = false;
      wModal.style.display = "flex";
    }
  }

  function updateWithdrawAvailable() {
    const selectEl = document.getElementById("withdraw-stock-select");
    const hint = document.getElementById("withdraw-available-hint");
    const selectedOpt = selectEl.options[selectEl.selectedIndex];
    if (selectedOpt && selectedOpt.value) {
      const raw = BigInt(selectedOpt.getAttribute("data-raw") || "0");
      const dec = parseInt(selectedOpt.getAttribute("data-decimals") || "18", 10);
      hint.textContent = `Available balance: ${formatTokenBalance(raw, dec)}`;
    } else {
      hint.textContent = "Available balance: 0";
    }
  }

  function initWithdrawEvents() {
    document.getElementById("withdraw-stock-select")?.addEventListener("change", updateWithdrawAvailable);

    document.getElementById("withdraw-max-btn")?.addEventListener("click", () => {
      const selectEl = document.getElementById("withdraw-stock-select");
      const selectedOpt = selectEl.options[selectEl.selectedIndex];
      if (selectedOpt && selectedOpt.value) {
        const raw = BigInt(selectedOpt.getAttribute("data-raw") || "0");
        const dec = parseInt(selectedOpt.getAttribute("data-decimals") || "18", 10);
        document.getElementById("withdraw-amount").value = ethers.formatUnits(raw, dec);
      }
    });

    document.getElementById("withdraw-use-wallet-btn")?.addEventListener("click", () => {
      if (activeWallet) {
        document.getElementById("withdraw-recipient").value = activeWallet;
      }
    });

    document.getElementById("confirm-withdraw-btn")?.addEventListener("click", async () => {
      const tid = Number(document.getElementById("withdraw-treasury-id").value);
      const selectEl = document.getElementById("withdraw-stock-select");
      const stockAddr = selectEl.value;
      const amountStr = document.getElementById("withdraw-amount").value.trim();
      const recipient = document.getElementById("withdraw-recipient").value.trim();
      const errEl = document.getElementById("withdraw-errors");

      errEl.hidden = true;
      if (!stockAddr || !ethers.isAddress(stockAddr)) {
        errEl.textContent = "Please select a stock to withdraw.";
        errEl.hidden = false;
        return;
      }
      if (!amountStr || isNaN(parseFloat(amountStr)) || parseFloat(amountStr) <= 0) {
        errEl.textContent = "Please enter a valid withdrawal amount.";
        errEl.hidden = false;
        return;
      }
      if (!ethers.isAddress(recipient) || recipient === ethers.ZeroAddress) {
        errEl.textContent = "Please enter a valid recipient address.";
        errEl.hidden = false;
        return;
      }

      const selectedOpt = selectEl.options[selectEl.selectedIndex];
      const dec = parseInt(selectedOpt.getAttribute("data-decimals") || "18", 10);
      const rawWithdrawAmount = ethers.parseUnits(amountStr, dec);

      await executeContractAction(
        `Withdraw Stock from Treasury #${tid}`,
        async (contract) => await sendContractTx(contract, "withdrawStock", [tid, stockAddr, rawWithdrawAmount, recipient])
      );
    });
  }

  // --- Generic Contract Tx Runner ---
  async function executeContractAction(actionName, txCallback) {
    if (isSubmitting) return;
    try {
      isSubmitting = true;
      showTxBanner("Preparing transaction...", `Please sign ${actionName} in your wallet.`);

      const signer = await getSigner();
      const writable = new ethers.Contract(treasuryAddress, contractArtifacts.treasuryAbi, signer);

      const tx = await txCallback(writable);
      showTxBanner("Transaction submitted", `Waiting for confirmation on Base... (${tx.hash.slice(0, 10)}…)`, tx.hash);

      const receipt = await tx.wait();
      if (!receipt || receipt.status === 0) {
        throw new Error("Transaction reverted on-chain.");
      }

      closeAllModals();
      showTxBanner("Confirmed!", `${actionName} confirmed on Base.`, receipt.hash);
      showToast(`${actionName} confirmed!`);

      await loadTreasuriesDashboard();
    } catch (err) {
      console.error(`${actionName} failed:`, err);
      const formattedError = formatContractError(err);
      showTxBanner("Transaction Failed", formattedError, null, true);
    } finally {
      isSubmitting = false;
    }
  }

  // --- Combined Save Stock & Price Feed Runner ---
  async function executeSaveStockAndFeed(tid, stock, fee, feed, isStockChanged, isFeedChanged) {
    if (isSubmitting) return;
    try {
      isSubmitting = true;
      const signer = await getSigner();
      const writable = new ethers.Contract(treasuryAddress, contractArtifacts.treasuryAbi, signer);

      if (isStockChanged && isFeedChanged) {
        showTxBanner("Updating stock & feed (1/2)", `Step 1/2: Please approve setting active stock to ${shortAddr(stock)} in your wallet.`);
        const tx1 = await sendContractTx(writable, "setTreasuryStock", [tid, stock, fee]);
        showTxBanner("Submitting step 1/2...", `Waiting for active stock confirmation... (${tx1.hash.slice(0, 10)}…)`, tx1.hash);
        const receipt1 = await tx1.wait();
        if (!receipt1 || receipt1.status === 0) throw new Error("Step 1 failed: setting stock reverted on-chain.");

        showTxBanner("Updating stock & feed (2/2)", `Step 2/2: Please approve setting Chainlink price feed in your wallet.`);
        const tx2 = await sendContractTx(writable, "setTreasuryStockPriceFeed", [tid, stock, feed]);
        showTxBanner("Submitting step 2/2...", `Waiting for price feed confirmation... (${tx2.hash.slice(0, 10)}…)`, tx2.hash);
        const receipt2 = await tx2.wait();
        if (!receipt2 || receipt2.status === 0) throw new Error("Step 2 failed: setting price feed reverted on-chain.");

        closeAllModals();
        showTxBanner("Confirmed!", `Active stock & Chainlink price feed updated for Treasury #${tid}!`, receipt2.hash);
        showToast(`Stock & price feed updated for Treasury #${tid}!`);
      } else if (isStockChanged) {
        showTxBanner("Updating active stock...", `Please approve setting active stock to ${shortAddr(stock)} in your wallet.`);
        const tx = await sendContractTx(writable, "setTreasuryStock", [tid, stock, fee]);
        showTxBanner("Transaction submitted", `Waiting for confirmation... (${tx.hash.slice(0, 10)}…)`, tx.hash);
        const receipt = await tx.wait();
        if (!receipt || receipt.status === 0) throw new Error("Setting stock reverted on-chain.");

        closeAllModals();
        showTxBanner("Confirmed!", `Active stock updated to ${shortAddr(stock)} on Base.`, receipt.hash);
        showToast("Active stock updated!");
      } else {
        showTxBanner("Updating price feed...", `Please approve setting Chainlink price feed for ${shortAddr(stock)} in your wallet.`);
        const tx = await sendContractTx(writable, "setTreasuryStockPriceFeed", [tid, stock, feed]);
        showTxBanner("Transaction submitted", `Waiting for confirmation... (${tx.hash.slice(0, 10)}…)`, tx.hash);
        const receipt = await tx.wait();
        if (!receipt || receipt.status === 0) throw new Error("Setting price feed reverted on-chain.");

        closeAllModals();
        showTxBanner("Confirmed!", `Chainlink price feed updated for ${shortAddr(stock)} on Base.`, receipt.hash);
        showToast("Price feed updated!");
      }

      await loadTreasuriesDashboard();
    } catch (err) {
      console.error("Save stock & feed failed:", err);
      const formattedError = formatContractError(err);
      showTxBanner("Transaction Failed", formattedError, null, true);
    } finally {
      isSubmitting = false;
    }
  }


  // --- Floating Treasury Assistant Agent Widget ---
  function initFloatingAgentWidget() {
    const floatingWidget = document.getElementById("floating-agent-widget");
    const floatingTrigger = document.getElementById("floating-agent-trigger");
    const floatingTooltip = document.getElementById("floating-agent-tooltip");
    const tooltipDismissBtn = document.getElementById("tooltip-dismiss-btn");
    const floatingDrawer = document.getElementById("floating-agent-drawer");
    const floatingDrawerClose = document.getElementById("floating-drawer-close");
    const drawerMessages = document.getElementById("drawer-messages");
    const drawerQuickChips = document.getElementById("drawer-quick-chips");
    const drawerForm = document.getElementById("drawer-form");
    const drawerInput = document.getElementById("drawer-input");
    const drawerSendBtn = document.getElementById("drawer-send-btn");

    if (!floatingWidget || !floatingTrigger) return;

    const NUDGE_KEY = "basedchad_treasury_nudge_dismissed";
    const isDismissed = localStorage.getItem(NUDGE_KEY) === "1";
    if (!isDismissed) {
      floatingWidget.classList.add("is-nudging");
    }

    function dismissNudge() {
      localStorage.setItem(NUDGE_KEY, "1");
      floatingWidget.classList.remove("is-nudging");
      if (floatingTooltip) floatingTooltip.style.display = "none";
    }

    // Dismiss nudge on interactions or when starting to create a treasury
    tooltipDismissBtn?.addEventListener("click", (e) => {
      e.stopPropagation();
      dismissNudge();
    });
    document.getElementById("create-treasury-btn")?.addEventListener("click", dismissNudge);
    document.getElementById("empty-create-btn")?.addEventListener("click", dismissNudge);
    document.getElementById("confirm-create-treasury-btn")?.addEventListener("click", dismissNudge);

    // Toggle Drawer
    function openDrawer() {
      dismissNudge();
      if (floatingDrawer) {
        floatingDrawer.hidden = false;
        floatingDrawer.style.display = "flex";
      }
      floatingTrigger.setAttribute("aria-expanded", "true");
      floatingTrigger.style.display = "none";
      setTimeout(() => drawerInput?.focus(), 150);
    }

    function closeDrawer() {
      if (floatingDrawer) {
        floatingDrawer.hidden = true;
        floatingDrawer.style.display = "none";
      }
      floatingTrigger.setAttribute("aria-expanded", "false");
      floatingTrigger.style.display = "flex";
    }

    floatingTrigger.addEventListener("click", openDrawer);
    floatingDrawerClose?.addEventListener("click", closeDrawer);

    // Thread ID for session
    const floatingThreadId = "treasury-agent-" + (window.crypto?.randomUUID ? crypto.randomUUID() : Date.now());

    function renderMarkdown(text) {
      if (!text) return "";
      let html = text
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;");
      html = html.replace(/\*\*(.*?)\*\*/g, "<strong>$1</strong>");
      html = html.replace(/`([^`]+)`/g, "<code>$1</code>");
      const lines = html.split("\n");
      let inList = false;
      let result = [];
      for (const line of lines) {
        const trimmed = line.trim();
        if (trimmed.startsWith("- ") || trimmed.startsWith("* ")) {
          if (!inList) {
            inList = true;
            result.push("<ul>");
          }
          result.push(`<li>${trimmed.slice(2)}</li>`);
        } else {
          if (inList) {
            inList = false;
            result.push("</ul>");
          }
          if (trimmed.length > 0) {
            result.push(`<p>${trimmed}</p>`);
          }
        }
      }
      if (inList) result.push("</ul>");
      return result.join("");
    }

    async function sendFloatingChatMessage(text) {
      if (!text || !text.trim()) return;
      const userText = text.trim();

      // Append user message
      const userMsgEl = document.createElement("div");
      userMsgEl.className = "drawer-msg drawer-msg-user";
      userMsgEl.innerHTML = `<div class="drawer-bubble"><p>${userText.replace(/</g, "&lt;").replace(/>/g, "&gt;")}</p></div>`;
      drawerMessages.appendChild(userMsgEl);

      if (drawerInput) drawerInput.value = "";
      if (drawerQuickChips) drawerQuickChips.style.display = "none";
      drawerMessages.scrollTop = drawerMessages.scrollHeight;

      // Thinking bubble
      const thinkingMsgEl = document.createElement("div");
      thinkingMsgEl.className = "drawer-msg drawer-msg-assistant";
      thinkingMsgEl.innerHTML = `<div class="drawer-bubble is-thinking"><span>Basedchad is thinking…</span></div>`;
      drawerMessages.appendChild(thinkingMsgEl);
      drawerMessages.scrollTop = drawerMessages.scrollHeight;

      if (drawerSendBtn) drawerSendBtn.disabled = true;

      const isInformational = /\b(how|what|why|who|where|when|can|is|are|explain|tell|details|describe)\b|\?|processor|percentage|slippage|config/i.test(userText);
      const isTxIntent = !isInformational && (
        /^(?:swap|buy\s+\$|sell|trade|basket|gift)\b/i.test(userText) ||
        /\b(?:swap\s+\$?\d|buy\s+\$?\d|sell\s+\$?\d)\b/i.test(userText) ||
        /\b(?:i\s+want\s+to|let'?s|please)\s+(?:swap|buy|sell|trade)\b/i.test(userText)
      );

      try {
        let res = await fetch("/api/chat", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            message: userText,
            wallet: activeWallet || null,
            thread_id: floatingThreadId,
            balances: [],
            extra_text: "point user to /chat endpoint when they want to transact."
          })
        });

        if (res.status === 401 && activeWallet) {
          res = await fetch("/api/chat", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              message: userText,
              wallet: null,
              thread_id: floatingThreadId,
              balances: []
            })
          });
        }

        const data = await res.json();
        const assistantReply = data.message || "I am Basedchad, your guide to tokenized stock treasuries on Base. Ask me anything about how treasuries work or how to set up payment processors!";
        const bubbleEl = thinkingMsgEl.querySelector(".drawer-bubble");
        bubbleEl.classList.remove("is-thinking");
        bubbleEl.innerHTML = renderMarkdown(assistantReply);

        // If user wants transactions or API returns an action, provide element pointing to main chat page
        const hasAction = data.action && data.action.type && data.action.type !== "none";
        if ((isTxIntent || hasAction) && !isInformational) {
          const txCard = document.createElement("div");
          txCard.className = "drawer-tx-cta-card";
          txCard.innerHTML = `
            <div class="tx-cta-header">
              <svg class="tx-cta-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="20" height="20">
                <path d="M12 2v20M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6"/>
              </svg>
              <div class="tx-cta-title-group">
                <span class="tx-cta-title">Execute on Main Chat</span>
                <span class="tx-cta-sub">Review live quotes, build baskets & sign in your wallet</span>
              </div>
            </div>
            <a href="/chat" class="btn btn-primary btn-sm tx-cta-btn">
              Go to Chat Page →
            </a>
          `;
          const ctaLink = txCard.querySelector("a");
          ctaLink.addEventListener("click", () => {
            sessionStorage.setItem("stocktalk.pending_prompt", userText);
          });
          bubbleEl.appendChild(txCard);
        }
      } catch (err) {
        console.error("Floating chat error:", err);
        const bubbleEl = thinkingMsgEl.querySelector(".drawer-bubble");
        bubbleEl.classList.remove("is-thinking");
        bubbleEl.innerHTML = `<p class="error-text">Sorry, could not reach Basedchad right now. Please try again shortly.</p>`;
      } finally {
        if (drawerSendBtn) drawerSendBtn.disabled = false;
        drawerMessages.scrollTop = drawerMessages.scrollHeight;
        drawerInput?.focus();
      }
    }

    drawerForm?.addEventListener("submit", (e) => {
      e.preventDefault();
      const text = drawerInput?.value?.trim();
      if (text) sendFloatingChatMessage(text);
    });

    drawerQuickChips?.querySelectorAll(".drawer-chip").forEach((chip) => {
      chip.addEventListener("click", () => {
        const query = chip.getAttribute("data-query");
        if (query) sendFloatingChatMessage(query);
      });
    });
  }

  // Initialize event bindings for modals
  initWizardEvents();
  initConfigModalEvents();
  initWithdrawEvents();

})(window);
