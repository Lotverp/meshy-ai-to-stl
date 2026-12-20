const dot = document.getElementById("status-dot");
const badge = document.getElementById("model-count");

async function updateStatus() {
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab?.id) return;

    const response = await chrome.runtime
      .sendMessage({ type: "get-meshy-requests", tabId: tab.id })
      .catch(() => null);
    const count = response?.links?.length || 0;

    if (count > 0) {
      dot.classList.add("ready");
      badge.classList.add("ready");
      badge.textContent = count === 1 ? "1 modello pronto" : `${count} modelli pronti`;
    } else if (/meshy\.ai/i.test(tab.url || "")) {
      dot.classList.add("ready");
      badge.textContent = "Su meshy.ai";
    } else {
      badge.textContent = "Apri meshy.ai";
    }
  } catch {
    badge.textContent = "Pronta";
  }
}

document.addEventListener("DOMContentLoaded", updateStatus);
