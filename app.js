// =========================================================
// 1. CONFIGURAÇÃO SUPABASE
// =========================================================
const SUPABASE_URL = "https://mamtvsatpsbvsvujuvcg.supabase.co";
const SUPABASE_PUBLISHABLE_KEY = "sb_publishable_Q-3hi0zc-DIT7ohpEs_OAw_53Bpdz6Z";

const supabaseClient = window.supabase.createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY);

// =========================================================
// 2. DETECÇÃO AUTOMÁTICA DE AMBIENTE (HOMOLOGAÇÃO vs PRODUÇÃO)
// =========================================================
const hostname = window.location.hostname;
const IS_TEST_ENV =
  hostname === "localhost" ||
  hostname === "127.0.0.1" ||
  hostname.includes("-git-dev-") ||
  hostname.includes("preview");

if (IS_TEST_ENV) {
  document.getElementById("env-banner").classList.remove("hidden");
}

// =========================================================
// 3. IDENTIFICADOR ANÔNIMO E CONTROLE ANTI-SPAM (SEM LOGIN)
// =========================================================
function getDeviceHash() {
  let hash = localStorage.getItem("agua_americana_device_id");
  if (!hash) {
    hash = "dev_" + crypto.randomUUID();
    localStorage.setItem("agua_americana_device_id", hash);
  }
  return hash;
}

function canSubmitCheckin() {
  if (IS_TEST_ENV) return true; // Em homologação permite testar várias vezes
  const lastSubmit = localStorage.getItem("agua_americana_last_checkin");
  if (!lastSubmit) return true;
  const hoursPassed = (Date.now() - Number(lastSubmit)) / (1000 * 60 * 60);
  return hoursPassed >= 6; // Trava de 6 horas por navegador em produção
}

// =========================================================
// 4. INICIALIZAÇÃO DO MAPA (AMERICANA - SP)
// =========================================================
const AMERICANA_COORDS = [-22.7392, -47.3314];
const AMERICANA_BOUNDS = L.latLngBounds(
  [-22.8200, -47.4200], // Sudoeste
  [-22.6600, -47.2400]  // Nordeste
);

const map = L.map("map", {
  center: AMERICANA_COORDS,
  zoom: 13,
  minZoom: 12,
  maxBounds: AMERICANA_BOUNDS
});

L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
  attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>'
}).addTo(map);

const activeMarkersLayer = L.layerGroup().addTo(map);
let draftMarker = null;
let selectedPoint = null;

// =========================================================
// 5. GEOCODIFICAÇÃO REVERSA (DESCOBRIR O BAIRRO PELO NOMINATIM)
// =========================================================
async function resolveNeighborhood(lat, lng) {
  try {
    const url = `https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${lat}&lon=${lng}&zoom=16&addressdetails=1`;
    const res = await fetch(url, {
      headers: { "Accept-Language": "pt-BR" }
    });
    const data = await res.json();
    const addr = data.address || {};

    const city = addr.city || addr.town || addr.municipality || "";
    if (city && !city.toLowerCase().includes("americana")) {
      return { valid: false, bairro: city };
    }

    const bairro =
      addr.suburb ||
      addr.neighbourhood ||
      addr.quarter ||
      addr.residential ||
      "Centro / Região não especificada";

    return { valid: true, bairro };
  } catch (err) {
    console.warn("Falha no Nominatim, usando fallback:", err);
    return { valid: true, bairro: "Americana (Bairro não identificado)" };
  }
}

async function selectLocationOnMap(lat, lng) {
  const locationLabel = document.getElementById("location-label");
  const btnCheckin = document.getElementById("btn-checkin");

  // Arredonda para 4 casas decimais (~11m) para preservar privacidade da residência
  const roundedLat = Number(lat.toFixed(4));
  const roundedLng = Number(lng.toFixed(4));

  if (draftMarker) {
    map.removeLayer(draftMarker);
  }

  draftMarker = L.marker([roundedLat, roundedLng]).addTo(map);
  locationLabel.textContent = "Identificando bairro...";
  btnCheckin.disabled = true;

  const geo = await resolveNeighborhood(roundedLat, roundedLng);

  if (!geo.valid) {
    locationLabel.textContent = `Local fora de Americana (${geo.bairro}). Selecione um ponto dentro do município.`;
    selectedPoint = null;
    return;
  }

  selectedPoint = {
    lat: roundedLat,
    lng: roundedLng,
    bairro: geo.bairro
  };

  locationLabel.textContent = `${geo.bairro} (${roundedLat}, ${roundedLng})`;
  btnCheckin.disabled = false;
}

// Clique manual no mapa
map.on("click", (e) => {
  selectLocationOnMap(e.latlng.lat, e.latlng.lng);
});

// Botão de GPS do navegador
document.getElementById("btn-gps").addEventListener("click", () => {
  const feedback = document.getElementById("feedback-msg");
  feedback.textContent = "";

  if (!navigator.geolocation) {
    feedback.className = "feedback-msg error";
    feedback.textContent = "Seu navegador não suporta geolocalização. Clique diretamente no mapa.";
    return;
  }

  navigator.geolocation.getCurrentPosition(
    (pos) => {
      const { latitude, longitude } = pos.coords;
      map.setView([latitude, longitude], 15);
      selectLocationOnMap(latitude, longitude);
    },
    () => {
      feedback.className = "feedback-msg error";
      feedback.textContent = "Permissão de GPS negada. Toque diretamente sobre a sua rua no mapa.";
    },
    { enableHighAccuracy: true, timeout: 8000 }
  );
});

// =========================================================
// 6. ENVIO DO CHECK-IN PARA O SUPABASE
// =========================================================
document.getElementById("btn-checkin").addEventListener("click", async () => {
  const feedback = document.getElementById("feedback-msg");
  const btnCheckin = document.getElementById("btn-checkin");

  if (!selectedPoint) return;

  if (!canSubmitCheckin()) {
    feedback.className = "feedback-msg error";
    feedback.textContent = "Você já registrou um alerta recentemente. Aguarde 6 horas para novo envio.";
    return;
  }

  btnCheckin.disabled = true;
  btnCheckin.textContent = "Registrando...";

  const payload = {
    latitude: selectedPoint.lat,
    longitude: selectedPoint.lng,
    bairro: selectedPoint.bairro,
    device_hash: getDeviceHash(),
    is_test: IS_TEST_ENV
  };

  const { error } = await supabaseClient.from("checkins_agua").insert([payload]);

  btnCheckin.textContent = "Registrar falta de água aqui";

  if (error) {
    console.error(error);
    feedback.className = "feedback-msg error";
    feedback.textContent = "Erro ao registrar alerta. Verifique se o ponto está dentro de Americana.";
    btnCheckin.disabled = false;
    return;
  }

  localStorage.setItem("agua_americana_last_checkin", String(Date.now()));
  feedback.className = "feedback-msg success";
  feedback.textContent = `Alerta registrado com sucesso no bairro ${selectedPoint.bairro}!`;

  if (draftMarker) {
    map.removeLayer(draftMarker);
    draftMarker = null;
  }
  selectedPoint = null;
  document.getElementById("location-label").textContent = "Registro concluído! Obrigado por colaborar.";

  await loadDashboardData();
});

// =========================================================
// 7. CARREGAMENTO DO MAPA (24H) E RANKING POR BAIRROS (12 MESES)
// =========================================================
async function loadDashboardData() {
  const oneYearAgo = new Date();
  oneYearAgo.setFullYear(oneYearAgo.getFullYear() - 1);

  const { data, error } = await supabaseClient
    .from("checkins_agua")
    .select("created_at, latitude, longitude, bairro")
    .eq("is_test", IS_TEST_ENV)
    .gte("created_at", oneYearAgo.toISOString())
    .order("created_at", { ascending: false });

  if (error) {
    console.error("Erro ao carregar dados:", error);
    return;
  }

  const now = Date.now();
  const twentyFourHoursMs = 24 * 60 * 60 * 1000;

  // Filtra relatos ativos das últimas 24h para o mapa
  const activeAlerts = data.filter((item) => now - new Date(item.created_at).getTime() <= twentyFourHoursMs);

  activeMarkersLayer.clearLayers();
  activeAlerts.forEach((alert) => {
    const timeFormatted = new Date(alert.created_at).toLocaleTimeString("pt-BR", {
      hour: "2-digit",
      minute: "2-digit"
    });

    L.circleMarker([alert.latitude, alert.longitude], {
      radius: 10,
      fillColor: "#d93025",
      color: "#ffffff",
      weight: 2,
      opacity: 1,
      fillOpacity: 0.8
    })
      .bindPopup(`<strong>Falta de água relatada</strong><br>Bairro: ${alert.bairro}<br>Horário: ${timeFormatted}`)
      .addTo(activeMarkersLayer);
  });

  document.getElementById("active-count").textContent =
    activeAlerts.length === 1
      ? "1 alerta ativo nas últimas 24h"
      : `${activeAlerts.length} alertas ativos nas últimas 24h`;

  renderNeighborhoodRanking(data);
}

function renderNeighborhoodRanking(records) {
  const tbody = document.getElementById("ranking-body");

  if (!records || records.length === 0) {
    tbody.innerHTML = `<tr><td colspan="4" class="empty-state">Nenhum registro neste ambiente ainda.</td></tr>`;
    return;
  }

  // Agrupa ocorrências por bairro e estima horas sem abastecimento (janela de 6h por evento único/dia no bairro)
  const stats = {};
  records.forEach((rec) => {
    const b = rec.bairro;
    const dayKey = rec.created_at.slice(0, 10);
    if (!stats[b]) {
      stats[b] = { totalRelatos: 0, diasAfetados: new Set() };
    }
    stats[b].totalRelatos += 1;
    stats[b].diasAfetados.add(dayKey);
  });

  const ranking = Object.entries(stats)
    .map(([bairro, info]) => {
      const horasEstimadas = info.diasAfetados.size * 6; // Estimativa conservadora de 6h por dia crítico
      const indice = Math.round(info.totalRelatos * 1.5 + horasEstimadas * 0.5);
      return {
        bairro,
        relatos: info.totalRelatos,
        horas: horasEstimadas,
        indice
      };
    })
    .sort((a, b) => b.indice - a.indice)
    .slice(0, 10);

  tbody.innerHTML = ranking
    .map(
      (item, index) => `
      <tr>
        <td><strong>${index + 1}º</strong></td>
        <td>${item.bairro}</td>
        <td>${item.relatos} (${item.horas}h est.)</td>
        <td><span class="badge-index">${item.indice} pts</span></td>
      </tr>
    `
    )
    .join("");
}

// Inicializa dados ao abrir a página
loadDashboardData();