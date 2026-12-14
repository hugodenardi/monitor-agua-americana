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
const protocol = window.location.protocol;
const IS_TEST_ENV =
  protocol === "file:" ||
  hostname === "" ||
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
    hash = "dev_" + (window.crypto && crypto.randomUUID ? crypto.randomUUID() : Math.random().toString(36).substring(2, 15));
    localStorage.setItem("agua_americana_device_id", hash);
  }
  return hash;
}

function canSubmitCheckin() {
  if (IS_TEST_ENV) return true;
  const lastSubmit = localStorage.getItem("agua_americana_last_checkin");
  if (!lastSubmit) return true;
  const hoursPassed = (Date.now() - Number(lastSubmit)) / (1000 * 60 * 60);
  return hoursPassed >= 6;
}

// =========================================================
// 4. INICIALIZAÇÃO DO MAPA (AMERICANA - SP)
// =========================================================
const AMERICANA_COORDS = [-22.7392, -47.3314];
const AMERICANA_BOUNDS = L.latLngBounds(
  [-22.8200, -47.4200],
  [-22.6600, -47.2400]
);

const esriStreets = L.tileLayer(
  "https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/{z}/{y}/{x}",
  {
    attribution: "Tiles &copy; Esri &mdash; Source: Esri, HERE, Garmin, USGS",
    maxZoom: 19
  }
);

const esriSatellite = L.tileLayer(
  "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}",
  {
    attribution: "Tiles &copy; Esri &mdash; Source: Esri, Maxar, Earthstar Geographics",
    maxZoom: 19
  }
);

const osmLayer = L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
  attribution: "&copy; OpenStreetMap contributors",
  maxZoom: 19
});

const map = L.map("map", {
  center: AMERICANA_COORDS,
  zoom: 13,
  minZoom: 12,
  maxBounds: AMERICANA_BOUNDS,
  layers: [esriStreets],
  tap: true,
  tapTolerance: 15
});

L.control.layers(
  {
    "Mapa Urbano": esriStreets,
    "Satélite": esriSatellite,
    "OpenStreetMap": osmLayer
  },
  null,
  { position: "topright" }
).addTo(map);

const activeMarkersLayer = L.layerGroup().addTo(map);
let draftMarker = null;
let selectedPoint = null;

// =========================================================
// 5. GEOCODIFICAÇÃO REVERSA + BAIRRO OFICIAL DOS CORREIOS (VIACEP)
// =========================================================
async function resolveOfficialNeighborhoodViaCEP(cep, street) {
  try {
    const cleanCep = (cep || "").replace(/\D/g, "");
    if (cleanCep.length === 8) {
      const res = await fetch(`https://viacep.com.br/ws/${cleanCep}/json/`);
      const data = await res.json();
      if (!data.erro && data.bairro) {
        return data.bairro;
      }
    }

    if (street && street.length >= 4) {
      const cleanStreet = encodeURIComponent(street.trim());
      const res = await fetch(`https://viacep.com.br/ws/SP/Americana/${cleanStreet}/json/`);
      const list = await res.json();
      if (Array.isArray(list) && list.length > 0 && list[0].bairro) {
        return list[0].bairro;
      }
    }
  } catch (e) {
    console.warn("ViaCEP indisponível, usando fallback:", e);
  }
  return null;
}

async function resolveNeighborhood(lat, lng) {
  try {
    const url = `https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${lat}&lon=${lng}&zoom=17&addressdetails=1`;
    const res = await fetch(url, {
      headers: { "Accept-Language": "pt-BR" }
    });
    const data = await res.json();
    const addr = data.address || {};

    const city = addr.city || addr.town || addr.municipality || "";
    if (city && !city.toLowerCase().includes("americana")) {
      return { valid: false, bairro: city, rua: "" };
    }

    const rua = addr.road || addr.pedestrian || "";
    const cep = addr.postcode || "";
    const officialBairro = await resolveOfficialNeighborhoodViaCEP(cep, rua);

    const bairro =
      officialBairro ||
      addr.suburb ||
      addr.neighbourhood ||
      addr.quarter ||
      "Centro / Região não especificada";

    return { valid: true, bairro, rua };
  } catch (err) {
    console.warn("Falha na geocodificação:", err);
    return { valid: true, bairro: "Americana (Bairro não identificado)", rua: "" };
  }
}

async function selectLocationOnMap(lat, lng) {
  const locationLabel = document.getElementById("location-label");
  const btnCheckin = document.getElementById("btn-checkin");
  const feedback = document.getElementById("feedback-msg");

  feedback.textContent = "";

  // Valida se está dentro dos limites aproximados de Americana-SP
  if (lat < -22.8200 || lat > -22.6600 || lng < -47.4200 || lng > -47.2400) {
    locationLabel.textContent = "Coordenada fora dos limites de Americana-SP.";
    btnCheckin.disabled = true;
    selectedPoint = null;
    return;
  }

  const roundedLat = Number(lat.toFixed(4));
  const roundedLng = Number(lng.toFixed(4));

  if (draftMarker) {
    map.removeLayer(draftMarker);
  }

  draftMarker = L.marker([roundedLat, roundedLng]).addTo(map);
  locationLabel.textContent = "Consultando endereço e bairro oficial...";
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

  const ruaText = geo.rua ? `${geo.rua} — ` : "";
  locationLabel.textContent = `${ruaText}${geo.bairro}`;
  btnCheckin.disabled = false;
}

// Evento de clique/toque no mapa (funciona no Chrome Desktop e Safari iOS)
map.on("click", function (e) {
  selectLocationOnMap(e.latlng.lat, e.latlng.lng);
});

// Botão de GPS (iOS Safari e Desktop)
document.getElementById("btn-gps").addEventListener("click", function () {
  const feedback = document.getElementById("feedback-msg");
  const btnGps = document.getElementById("btn-gps");

  if (!navigator.geolocation) {
    feedback.className = "feedback-msg error";
    feedback.textContent = "Seu navegador não suporta GPS. Toque diretamente no mapa.";
    return;
  }

  feedback.className = "feedback-msg info";
  feedback.textContent = "Solicitando permissão de localização ao navegador...";
  btnGps.disabled = true;

  navigator.geolocation.getCurrentPosition(
    function (pos) {
      btnGps.disabled = false;
      feedback.textContent = "";
      const { latitude, longitude } = pos.coords;
      map.setView([latitude, longitude], 16);
      selectLocationOnMap(latitude, longitude);
    },
    function (err) {
      btnGps.disabled = false;
      feedback.className = "feedback-msg error";
      if (err.code === 1) {
        feedback.textContent = "Acesso à localização negado. Libere nas configurações do navegador ou toque direto no mapa.";
      } else if (err.code === 3) {
        feedback.textContent = "Tempo esgotado ao buscar GPS. Toque diretamente sobre a sua rua no mapa.";
      } else {
        feedback.textContent = "Não foi possível obter o GPS agora. Toque diretamente no mapa.";
      }
    },
    { enableHighAccuracy: true, timeout: 10000, maximumAge: 0 }
  );
});

// =========================================================
// 6. ENVIO DO CHECK-IN PARA O SUPABASE
// =========================================================
document.getElementById("btn-checkin").addEventListener("click", async function () {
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
    feedback.textContent = "Erro ao registrar alerta. Verifique a conexão e tente novamente.";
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
    document.getElementById("active-count").textContent = "Erro ao carregar alertas";
    return;
  }

  const now = Date.now();
  const twentyFourHoursMs = 24 * 60 * 60 * 1000;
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
      fillOpacity: 0.85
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
      const horasEstimadas = info.diasAfetados.size * 6;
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
// =========================================================
// 8. LOG ANÔNIMO DE ACESSOS COM CIDADE/ESTADO (SEM LOGIN)
// =========================================================
async function logPageVisit() {
  try {
    // Evita duplicar o log se o mesmo usuário der F5 em menos de 30 minutos
    const lastVisit = sessionStorage.getItem("agua_americana_visit_logged");
    if (lastVisit) return;

    const isMobile = /Android|iPhone|iPad|iPod|Opera Mini|IEMobile/i.test(navigator.userAgent);
    const dispositivo = isMobile ? "Mobile" : "Desktop";

    let cidade = "Não identificada";
    let estado = "-";
    let pais = "-";

    // Consulta leve e gratuita de geolocalização por IP (sem pedir permissão de GPS)
    try {
      const geoRes = await fetch("https://ipwho.is/");
      const geoData = await geoRes.json();
      if (geoData && geoData.success) {
        cidade = geoData.city || "Não identificada";
        estado = geoData.region_code || geoData.region || "-";
        pais = geoData.country || "-";
      }
    } catch (e) {
      console.warn("Geolocalização por IP indisponível:", e);
    }

    const { error } = await supabaseClient.from("acessos_site").insert([
      {
        cidade,
        estado,
        pais,
        dispositivo,
        device_hash: getDeviceHash(),
        is_test: IS_TEST_ENV
      }
    ]);

    if (!error) {
      sessionStorage.setItem("agua_americana_visit_logged", "true");
    }
  } catch (err) {
    console.warn("Erro silencioso no log de visita:", err);
  }
}

logPageVisit();
loadDashboardData();