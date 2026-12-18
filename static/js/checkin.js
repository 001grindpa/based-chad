/**
 * Basedchad Daily Check-in Dashboard
 * Base Mainnet (Chain ID 8453)
 */
(function (global) {
  "use strict";

  const BASE_CHAIN_ID = 8453;
  const BASE_CHAIN_HEX = "0x2105";
  const BASE_RPC_URL = "https://mainnet.base.org";
  const BASESCAN_URL = "https://basescan.org";
  const DEFAULT_CHECKIN_ADDRESS = "0x33F77dd293aE85fFf6b245C7AADF908B4EBE8b1e";
  const BASE_L2_RESOLVER = "0xC6d566A56A1aFf6508b41f6c90ff131615583BCD";
  const DAY_SECONDS = 86400;
  const BUILDER_CODE = "bc_s8ik8jmd";
  const RESOLVER_ABI = [
    "function name(bytes32 node) view returns (string)",
    "function text(bytes32 node, string key) view returns (string)",
  ];

  const CHECKIN_ABI = [
    "function checkIn() returns (bool)",
    "function hasCheckedIn(address user) view returns (bool)",
    "function getUserCount() view returns (uint256)",
    "function getCurrentStreak(address user) view returns (uint256)",
    "function getLongestStreak(address user) view returns (uint256)",
    "function userToDaysActive(address user) view returns (uint256)",
    "function lastCheckInDay(address user) view returns (uint256)",
    "function isRegistered(address user) view returns (bool)",
    "event CheckedIn(address indexed user, uint256 indexed day, uint256 daysActive, uint256 streak)"
  ];

  let checkinAddress = DEFAULT_CHECKIN_ADDRESS;
  let baseProvider = null;
  let contract = null;
  let activeWallet = null;
  let activeProvider = null;
  let identityLookupWallet = null;
  let walletProfile = { name: null, avatar: null };
  let ethProvider = null;
  let isWrongNetwork = false;
  let isContractMissing = false;
  let isSubmitting = false;

  const els = {};

  document.addEventListener("DOMContentLoaded", initCheckinPage);

  function withBuilderSuffix(data) {
    const body = String(data || "0x").replace(/^0x/i, "");
    const codeHex = ethers.hexlify(ethers.toUtf8Bytes(BUILDER_CODE)).slice(2);
    const length = (codeHex.length / 2).toString(16).padStart(2, "0");
    const marker = "80218021802180218021802180218021";
    return `0x${body}${codeHex}${length}00${marker}`;
  }

  async function initCheckinPage() {
    checkinAddress =
      window.BASEDCHAD?.checkinAddress ||
      window.STOCKTALK?.checkinAddress ||
      DEFAULT_CHECKIN_ADDRESS;

    baseProvider = new ethers.JsonRpcProvider(BASE_RPC_URL, {
      chainId: BASE_CHAIN_ID,
      name: "base",
    });
    ethProvider = new ethers.JsonRpcProvider("https://ethereum.publicnode.com");

    [
      "wallet-btn", "wallet-choice-popup", "wallet-copy-popup", "disconnect-btn",
      "privy-close-btn", "network-pill", "copy-toast", "checkin-alerts",
      "checkin-status-label", "checkin-date", "checkin-btn",
      "checkin-button-title", "checkin-button-subtitle", "tx-status",
      "tx-status-title", "tx-status-link", "checkin-week",
      "current-streak", "streak-caption", "total-checkins",
      "longest-streak", "checkin-users"
    ].forEach((id) => {
      els[id] = document.getElementById(id);
    });

    els["checkin-date"].textContent = formatUtcDate(new Date());
    renderWeek([]);
    setupWalletIntegration();
    window.Privy?.init?.();
    await verifyContract();
    await syncConnectedWallet();
  }

  async function verifyContract() {
    try {
      if (!ethers.isAddress(checkinAddress)) {
        throw new Error("The configured check-in contract address is invalid.");
      }
      const code = await baseProvider.getCode(checkinAddress);
      if (!code || code === "0x") {
        isContractMissing = true;
        renderAlert("danger", "This check-in contract has no bytecode on Base Mainnet.");
        return;
      }
      contract = new ethers.Contract(checkinAddress, CHECKIN_ABI, baseProvider);
      clearAlerts();
    } catch (err) {
      isContractMissing = true;
      renderAlert("danger", err.message || "Could not verify the check-in contract.");
    }

    await refreshGlobalUsers();
  }

  async function refreshGlobalUsers() {
    try {
      if (!contract) contract = new ethers.Contract(checkinAddress, CHECKIN_ABI, baseProvider);
      const count = await contract.getUserCount();
      els["checkin-users"].textContent = Number(count).toLocaleString();
    } catch (err) {
      els["checkin-users"].textContent = "—";
      console.warn("Could not read participant count:", err);
    }
  }

  function setupWalletIntegration() {
    els["wallet-btn"]?.addEventListener("click", (event) => {
      event.stopPropagation();
      if (activeWallet) {
        const popup = els["wallet-copy-popup"];
        popup.hidden = !popup.hidden;
        popup.style.display = popup.hidden ? "none" : "flex";
      } else {
        els["wallet-choice-popup"].hidden = false;
        els["wallet-choice-popup"].style.display = "flex";
      }
    });

    els["privy-close-btn"]?.addEventListener("click", () => {
      els["wallet-choice-popup"].hidden = true;
      els["wallet-choice-popup"].style.display = "none";
    });

    document.querySelectorAll(".privy-wallet-option").forEach((button) => {
      button.addEventListener("click", async () => {
        const type = button.dataset.wallet;
        els["wallet-choice-popup"].hidden = true;
        els["wallet-choice-popup"].style.display = "none";
        await connectWallet(type);
      });
    });

    document.getElementById("copy-wallet-address")?.addEventListener("click", () => {
      if (!activeWallet) return;
      navigator.clipboard.writeText(activeWallet);
      showToast("Address copied");
      els["wallet-copy-popup"].hidden = true;
      els["wallet-copy-popup"].style.display = "none";
    });

    els["disconnect-btn"]?.addEventListener("click", async () => {
      await window.Privy?.disconnect?.();
      activeWallet = null;
      activeProvider = null;
      identityLookupWallet = null;
      els["wallet-copy-popup"].hidden = true;
      els["wallet-copy-popup"].style.display = "none";
      paintWalletButton();
      renderDisconnected();
    });

    document.addEventListener("click", (event) => {
      if (!els["wallet-choice-popup"]?.contains(event.target) && !els["wallet-btn"]?.contains(event.target)) {
        els["wallet-choice-popup"].hidden = true;
        els["wallet-choice-popup"].style.display = "none";
      }
      if (!els["wallet-copy-popup"]?.contains(event.target) && !els["wallet-btn"]?.contains(event.target)) {
        els["wallet-copy-popup"].hidden = true;
        els["wallet-copy-popup"].style.display = "none";
      }
    });

    els["checkin-btn"]?.addEventListener("click", submitCheckIn);
  }

  async function syncConnectedWallet() {
    const saved = window.Privy?.getConnectedWallet?.();
    if (saved?.address) {
      activeWallet = saved.address.toLowerCase();
      activeProvider = window.Privy.getProvider();
      await verifyNetworkAndLoad();
    } else {
      paintWalletButton();
      renderDisconnected();
    }
  }

  async function connectWallet(type) {
    try {
      showToast("Connecting wallet...");
      const result = await window.Privy.connect(type);
      if (!result?.address) throw new Error("No wallet address returned.");
      activeWallet = result.address.toLowerCase();
      activeProvider = window.Privy.getProvider();
      showToast("Wallet connected");
      await verifyNetworkAndLoad();
    } catch (err) {
      showToast(err.message || "Wallet connection rejected.");
    }
  }

  async function verifyNetworkAndLoad() {
    paintWalletButton();
    if (!activeWallet) return renderDisconnected();
    if (identityLookupWallet !== activeWallet) {
      identityLookupWallet = activeWallet;
      void resolveWalletIdentity(activeWallet);
    }

    try {
      const chainHex = await activeProvider.request({ method: "eth_chainId" });
      const chainId = parseInt(chainHex, 16);
      if (chainId !== BASE_CHAIN_ID) {
        isWrongNetwork = true;
        const switchButton = document.createElement("button");
        switchButton.className = "btn btn-primary btn-sm";
        switchButton.textContent = "Switch to Base";
        switchButton.onclick = switchToBase;
        renderAlert("warning", "You are on the wrong network.", switchButton);
        disableCheckIn("Switch to Base");
        return;
      }
    } catch (err) {
      console.warn("Could not verify wallet network:", err);
    }

    isWrongNetwork = false;
    clearAlerts();
    await loadDashboard();
  }

  async function switchToBase() {
    try {
      await activeProvider.request({
        method: "wallet_switchEthereumChain",
        params: [{ chainId: BASE_CHAIN_HEX }],
      });
    } catch (err) {
      if (err?.code === 4902 || /unrecognized|not added/i.test(err?.message || "")) {
        await activeProvider.request({
          method: "wallet_addEthereumChain",
          params: [{
            chainId: BASE_CHAIN_HEX,
            chainName: "Base",
            nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
            rpcUrls: [BASE_RPC_URL],
            blockExplorerUrls: [BASESCAN_URL],
          }],
        });
      } else {
        throw err;
      }
    }
    await verifyNetworkAndLoad();
  }

  async function loadDashboard() {
    if (!contract || !activeWallet) return;

    try {
      const [registered, checkedIn, days, streak, longest, lastDay] =
        await Promise.all([
          contract.isRegistered(activeWallet),
          contract.hasCheckedIn(activeWallet),
          contract.userToDaysActive(activeWallet),
          contract.getCurrentStreak(activeWallet),
          contract.getLongestStreak(activeWallet),
          contract.lastCheckInDay(activeWallet),
        ]);

      const streakNumber = Number(streak);
      const longestNumber = Number(longest);
      els["current-streak"].textContent = registered ? streakNumber : "0";
      els["streak-caption"].textContent = streakNumber === 1 ? "day" : "days";
      els["total-checkins"].textContent = Number(days).toLocaleString();
      els["longest-streak"].textContent = registered ? longestNumber : "0";

      if (checkedIn) {
        els["checkin-status-label"].textContent = "Checked in today";
        els["checkin-status-label"].className = "checkin-status-label complete";
        els["checkin-btn"].className = "checkin-button is-complete";
        els["checkin-btn"].disabled = true;
        els["checkin-button-title"].textContent = "Already checked in";
        els["checkin-button-subtitle"].textContent = "Come back tomorrow";
        els["checkin-status-label"].dataset.checked = "true";
      } else {
        els["checkin-status-label"].textContent = registered ? "Daily check-in ready" : "Start your streak";
        els["checkin-status-label"].className = "checkin-status-label";
        els["checkin-btn"].className = "checkin-button";
        els["checkin-btn"].disabled = isContractMissing || isWrongNetwork || isSubmitting;
        els["checkin-button-title"].textContent = "Check-in now";
        els["checkin-button-subtitle"].textContent = "1 transaction each day";
      }

      renderWeek({
        checkedIn,
        streak: streakNumber,
        lastDay: Number(lastDay),
      });
      await refreshGlobalUsers();
    } catch (err) {
      console.error("Check-in dashboard read failed:", err);
      renderAlert("danger", err.shortMessage || err.message || "Could not read your on-chain check-in state.");
      els["checkin-status-label"].textContent = "On-chain state unavailable";
      disableCheckIn("Unavailable");
    }
  }

  async function submitCheckIn() {
    if (!activeWallet || !activeProvider) return showToast("Connect your wallet first.");
    if (isContractMissing || isWrongNetwork || isSubmitting) return;

    isSubmitting = true;
    els["checkin-btn"].disabled = true;
    els["checkin-button-title"].textContent = "Confirm in wallet";
    els["checkin-button-subtitle"].textContent = "Transaction requested";
    els["tx-status"].hidden = false;
    els["tx-status"].className = "checkin-tx-status";
    els["tx-status"].querySelector(".checkin-spinner").hidden = false;
    els["tx-status-title"].textContent = "Waiting for wallet confirmation";
    els["tx-status-link"].hidden = true;

    try {
      const browserProvider = new ethers.BrowserProvider(activeProvider);
      const signer = await browserProvider.getSigner();
      const signerContract = new ethers.Contract(checkinAddress, CHECKIN_ABI, signer);
      const tx = await signer.sendTransaction({
        to: checkinAddress,
        data: withBuilderSuffix(
          signerContract.interface.encodeFunctionData("checkIn", [])
        ),
      });

      els["tx-status-title"].textContent = "Transaction submitted";
      els["tx-status-link"].hidden = false;
      els["tx-status-link"].href = `${BASESCAN_URL}/tx/${tx.hash}`;
      const receipt = await tx.wait();
      if (receipt.status !== 1) throw new Error("The check-in transaction reverted.");

      els["tx-status"].className = "checkin-tx-status complete";
      els["tx-status"].querySelector(".checkin-spinner").hidden = true;
      els["tx-status-title"].textContent = "Check-in confirmed";
      showToast("Daily check-in confirmed");
      await loadDashboard();
    } catch (err) {
      els["tx-status"].className = "checkin-tx-status error";
      els["tx-status"].querySelector(".checkin-spinner").hidden = true;
      els["tx-status-title"].textContent = err.shortMessage || err.reason || err.message || "Transaction failed";
      els["tx-status-link"].hidden = true;
      showToast(err.shortMessage || err.reason || "Check-in failed.");
      isSubmitting = false;
      await loadDashboard();
    } finally {
      isSubmitting = false;
    }
  }

  function renderDisconnected() {
    walletProfile = { name: null, avatar: null };
    els["checkin-status-label"].textContent = "Connect to check in";
    els["checkin-status-label"].className = "checkin-status-label";
    els["checkin-btn"].className = "checkin-button";
    els["checkin-btn"].disabled = true;
    els["checkin-button-title"].textContent = "Connect wallet";
    els["checkin-button-subtitle"].textContent = "A single transaction on Base";
    els["current-streak"].textContent = "—";
    els["total-checkins"].textContent = "—";
    els["longest-streak"].textContent = "—";
  }

  function disableCheckIn(title) {
    els["checkin-btn"].disabled = true;
    els["checkin-btn"].className = "checkin-button";
    els["checkin-button-title"].textContent = title;
  }

  function paintWalletButton() {
    const walletBtn = els["wallet-btn"];
    const networkPill = els["network-pill"];
    if (!activeWallet) {
      walletBtn.classList.remove("connected");
      walletBtn.textContent = "Connect wallet";
      els["disconnect-btn"].hidden = true;
      els["wallet-copy-popup"].hidden = true;
      els["wallet-copy-popup"].style.display = "none";
      networkPill.hidden = true;
      networkPill.style.display = "none";
      return;
    }
    walletBtn.classList.add("connected");
    const name = walletProfile.name || "";
    const label = name
      ? (name.length > 20 ? `${name.slice(0, 10)}…${name.slice(-7)}` : name)
      : shortAddress(activeWallet);
    walletBtn.replaceChildren();
    if (walletProfile.avatar) {
      const avatar = document.createElement("img");
      avatar.className = "wallet-avatar";
      avatar.alt = "";
      avatar.src = walletProfile.avatar;
      avatar.referrerPolicy = "no-referrer";
      avatar.addEventListener("error", () => avatar.remove(), { once: true });
      walletBtn.appendChild(avatar);
    }
    const labelElement = document.createElement("span");
    labelElement.textContent = label;
    walletBtn.appendChild(labelElement);
    els["disconnect-btn"].hidden = false;
    networkPill.hidden = false;
    networkPill.style.display = "inline-flex";
  }

  async function resolveWalletIdentity(address) {
    const profile = { name: null, avatar: null };
    const normalizedAddress = address.toLowerCase();
    const resolver = new ethers.Contract(BASE_L2_RESOLVER, RESOLVER_ABI, baseProvider);

    try {
      const basename = await resolver.name(reverseNode(normalizedAddress, BASE_CHAIN_ID));
      if (basename) {
        profile.name = basename;
        const avatarRecord = await resolver
          .text(ethers.namehash(basename), "avatar")
          .catch((err) => {
            console.warn("Could not read Basename avatar:", err);
            return "";
          });
        profile.avatar = normalizeAvatarUrl(avatarRecord);
      }
    } catch (err) {
      console.warn("Could not resolve Basename:", err);
    }

    if (!profile.name || !profile.avatar) {
      try {
        const ensName = await ethProvider.lookupAddress(normalizedAddress);
        if (ensName) {
          if (!profile.name) profile.name = ensName;
          if (!profile.avatar) {
            const avatarRecord = await ethProvider.getAvatar(ensName);
            profile.avatar =
              normalizeAvatarUrl(avatarRecord) ||
              (ensName.endsWith(".eth")
                ? `https://metadata.ens.domains/mainnet/avatar/${ensName}`
                : null);
          }
        }
      } catch (err) {
        console.warn("Could not resolve ENS profile:", err);
      }
    }

    if (activeWallet !== normalizedAddress) return;
    walletProfile = profile;
    paintWalletButton();
  }

  function reverseNode(address, chainId) {
    const addressHash = ethers.solidityPackedKeccak256(
      ["string"],
      [address.toLowerCase().slice(2)]
    );
    const coinType = ((0x80000000 | chainId) >>> 0).toString(16).toUpperCase();
    const parent = ethers.namehash(`${coinType}.reverse`);
    return ethers.solidityPackedKeccak256(
      ["bytes32", "bytes32"],
      [parent, addressHash]
    );
  }

  function normalizeAvatarUrl(value) {
    if (!value) return null;
    const avatar = String(value).trim();
    if (avatar.startsWith("ipfs://")) return `https://ipfs.io/ipfs/${avatar.slice(7)}`;
    if (avatar.startsWith("ipfs/")) return `https://ipfs.io/ipfs/${avatar.slice(5)}`;
    if (/^(Qm[1-9A-HJ-NP-Za-km-z]{44}|bafy[a-z0-9]+)/i.test(avatar)) {
      return `https://ipfs.io/ipfs/${avatar}`;
    }
    if (avatar.startsWith("ar://")) return `https://arweave.net/${avatar.slice(5)}`;
    if (avatar.startsWith("arweave:")) return `https://arweave.net/${avatar.slice(8)}`;
    if (
      avatar.startsWith("http://") ||
      avatar.startsWith("https://") ||
      avatar.startsWith("data:image/")
    ) {
      return avatar;
    }
    return null;
  }

  function renderWeek(state) {
    const now = new Date();
    const todayDay = Math.floor(Date.now() / 1000 / DAY_SECONDS);
    const days = [];

    for (let offset = 6; offset >= 0; offset -= 1) {
      const dayNumber = todayDay - offset;
      const date = new Date(dayNumber * DAY_SECONDS * 1000);
      let checked = false;

      if (state?.checkedIn && offset === 0) checked = true;
      if (!checked && state?.lastDay && state?.streak) {
        const streakStart = state.lastDay - state.streak + 1;
        checked = dayNumber >= streakStart && dayNumber <= state.lastDay;
      }
      days.push({
        dayNumber,
        label: date.toLocaleDateString("en-US", { weekday: "short", timeZone: "UTC" }).slice(0, 2),
        date: date.getUTCDate(),
        checked,
        today: offset === 0,
      });
    }

    els["checkin-week"].innerHTML = days.map((day) => `
      <div class="checkin-day${day.checked ? " checked" : ""}${day.today ? " today" : ""}" title="${day.checked ? "Checked in" : "No check-in"}">
        <span>${day.label}</span>
        <strong>${day.date}</strong>
        <i>${day.checked ? "✓" : ""}</i>
      </div>
    `).join("");
  }

  function renderAlert(type, message, actionButton = null) {
    els["checkin-alerts"].innerHTML = "";
    const alert = document.createElement("div");
    alert.className = `alert alert-${type}`;
    alert.innerHTML = `<div class="alert-message">${escapeHtml(message)}</div>`;
    if (actionButton) alert.appendChild(actionButton);
    els["checkin-alerts"].appendChild(alert);
  }

  function clearAlerts() {
    if (els["checkin-alerts"]) els["checkin-alerts"].innerHTML = "";
  }

  function showToast(message) {
    els["copy-toast"].textContent = message;
    els["copy-toast"].classList.add("is-visible");
    window.clearTimeout(showToast.timer);
    showToast.timer = window.setTimeout(() => els["copy-toast"].classList.remove("is-visible"), 2600);
  }

  function shortAddress(address) {
    return `${address.slice(0, 6)}...${address.slice(-4)}`;
  }

  function formatUtcDate(date) {
    return date.toLocaleDateString("en-US", {
      weekday: "long",
      month: "short",
      day: "numeric",
      timeZone: "UTC",
    });
  }

  function escapeHtml(value) {
    return String(value)
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;");
  }
})(typeof window !== "undefined" ? window : globalThis);
