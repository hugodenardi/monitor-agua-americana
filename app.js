// =========================================================
// 1. CONFIGURAÇÃO SUPABASE
// =========================================================
const SUPABASE_URL = "https://mamtvsatpsbvsvujuvcg.supabase.co";
const SUPABASE_PUBLISHABLE_KEY = "sb_publishable_Q-3hi0zc-DIT7ohpEs_OAw_53Bpdz6Z";

const supabaseClient = window.supabase.createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY);

// =========================================================
// 2. SEGURANÇA (ANTI-XSS) E DETECÇÃO DE AMBIENTE
// =========================================================
function escapeHTML(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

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
    hash =
      "dev_" +
      (window.crypto && crypto.randomUUID
        ? crypto.randomUUID()
        : Math.random().toString(36).substring(2, 15));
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

// Ícone quadrado laranja para os alertas do próprio dispositivo (acessível)
const myAlertIcon = L.divIcon({
  className: "custom-square-marker",
  html: '<div class="my-alert-square"></div>',
  iconSize: [20, 20],
  iconAnchor: [10, 10],
  popupAnchor: [0, -10]
});

const activeMarkersLayer = L.layerGroup().addTo(map);
let draftMarker = null;
let selectedPoint = null;

// =========================================================
// 5. GEOCODIFICAÇÃO REVERSA + BAIRRO OFICIAL (VIACEP) + BUSCA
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

async function selectLocationOnMap(lat, lng, overrideGeo = null) {
  const locationLabel = document.getElementById("location-label");
  const btnCheckin = document.getElementById("btn-checkin");
  const feedback = document.getElementById("feedback-msg");

  feedback.textContent = "";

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

  const geo = overrideGeo || (await resolveNeighborhood(roundedLat, roundedLng));

  if (!geo.valid) {
    locationLabel.textContent = `Local fora de Americana (${geo.bairro}). Selecione um ponto dentro do município.`;
    selectedPoint = null;
    return;
  }

  selectedPoint = {
    lat: roundedLat,
    lng: roundedLng,
    bairro: geo.bairro.slice(0, 100)
  };

  const ruaText = geo.rua ? `${geo.rua} — ` : "";
  locationLabel.textContent = `${ruaText}${geo.bairro}`;
  btnCheckin.disabled = false;
}

// Busca textual por Rua, Bairro ou CEP (com resolução oficial via ViaCEP)
async function searchAddressInAmericana() {
  const input = document.getElementById("address-search-input");
  const btnSearch = document.getElementById("btn-search-address");
  const feedback = document.getElementById("feedback-msg");
  const rawQuery = input.value.trim();

  if (rawQuery.length < 3) {
    feedback.className = "feedback-msg error";
    feedback.textContent = "Digite pelo menos 3 caracteres para buscar uma rua, bairro ou CEP.";
    return;
  }

  btnSearch.disabled = true;
  btnSearch.textContent = "Buscando...";
  feedback.textContent = "";

  try {
    const cleanDigits = rawQuery.replace(/\D/g, "");
    const isCep = cleanDigits.length === 8 && /^[\d\s-]+$/.test(rawQuery);

    let searchText = `${rawQuery}, Americana, SP, Brasil`;
    let overrideGeo = null;

    if (isCep) {
      const cepRes = await fetch(`https://viacep.com.br/ws/${cleanDigits}/json/`);
      const cepData = await cepRes.json();

      if (cepData.erro) {
        feedback.className = "feedback-msg error";
        feedback.textContent = "CEP não encontrado na base dos Correios. Verifique os números digitados.";
        return;
      }

      if (cepData.localidade && cepData.localidade.toLowerCase() !== "americana") {
        feedback.className = "feedback-msg error";
        feedback.textContent = `Este CEP pertence a ${cepData.localidade}/${cepData.uf}, fora de Americana-SP.`;
        return;
      }

      const ruaViaCep = cepData.logradouro || "";
      const bairroViaCep = cepData.bairro || "Centro / Região não especificada";

      searchText = ruaViaCep
        ? `${ruaViaCep}, ${bairroViaCep}, Americana, SP, Brasil`
        : `${bairroViaCep}, Americana, SP, Brasil`;

      overrideGeo = {
        valid: true,
        bairro: bairroViaCep,
        rua: ruaViaCep
      };
    }

    const encodedQuery = encodeURIComponent(searchText);
    const url = `https://nominatim.openstreetmap.org/search?format=jsonv2&q=${encodedQuery}&viewbox=-47.4200,-22.6600,-47.2400,-22.8200&bounded=1&limit=1`;
    const res = await fetch(url, {
      headers: { "Accept-Language": "pt-BR" }
    });
    const results = await res.json();

    if (!Array.isArray(results) || results.length === 0) {
      feedback.className = "feedback-msg error";
      feedback.textContent = "Endereço não encontrado no mapa de Americana. Tente buscar pelo nome da rua ou toque no mapa.";
      return;
    }

    const lat = Number(results[0].lat);
    const lon = Number(results[0].lon);
    map.setView([lat, lon], 16);
    await selectLocationOnMap(lat, lon, overrideGeo);
  } catch (err) {
    console.error("Erro na busca de endereço:", err);
    feedback.className = "feedback-msg error";
    feedback.textContent = "Não foi possível consultar o endereço agora. Toque diretamente no mapa.";
  } finally {
    btnSearch.disabled = false;
    btnSearch.textContent = "Buscar";
  }
}

document.getElementById("btn-search-address").addEventListener("click", searchAddressInAmericana);
document.getElementById("address-search-input").addEventListener("keydown", function (e) {
  if (e.key === "Enter") {
    e.preventDefault();
    searchAddressInAmericana();
  }
});

map.on("click", function (e) {
  selectLocationOnMap(e.latlng.lat, e.latlng.lng);
});

document.getElementById("btn-gps").addEventListener("click", function () {
  const feedback = document.getElementById("feedback-msg");
  const btnGps = document.getElementById("btn-gps");

  if (!navigator.geolocation) {
    feedback.className = "feedback-msg error";
    feedback.textContent = "Seu navegador não suporta GPS. Busque o endereço ou toque no mapa.";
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
        feedback.textContent = "Acesso à localização negado. Use a busca acima ou toque direto no mapa.";
      } else if (err.code === 3) {
        feedback.textContent = "Tempo esgotado ao buscar GPS. Use a busca acima ou toque no mapa.";
      } else {
        feedback.textContent = "Não foi possível obter o GPS agora. Use a busca ou toque no mapa.";
      }
    },
    { enableHighAccuracy: true, timeout: 10000, maximumAge: 0 }
  );
});

// =========================================================
// 6. ENVIO DO CHECK-IN E ENCERRAMENTO ("ÁGUA VOLTOU")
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
    feedback.textContent = `Erro ao registrar: ${error.message || "falha de conexão"}`;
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

async function markAlertAsResolved(alertId, buttonEl) {
  const feedback = document.getElementById("feedback-msg");
  if (buttonEl) {
    buttonEl.disabled = true;
    buttonEl.textContent = "Atualizando...";
  }

  const { data, error } = await supabaseClient.rpc("resolver_checkin", {
    p_id: alertId,
    p_device_hash: getDeviceHash()
  });

  if (error || !data) {
    console.error("Erro ao encerrar alerta:", error);
    feedback.className = "feedback-msg error";
    feedback.textContent = "Não foi possível encerrar este alerta (apenas o autor original pode encerrá-lo).";
    if (buttonEl) {
      buttonEl.disabled = false;
      buttonEl.textContent = "✅ A água já voltou aqui";
    }
    return;
  }

  map.closePopup();
  feedback.className = "feedback-msg success";
  feedback.textContent = "Abastecimento marcado como normalizado! Obrigado pela atualização.";
  await loadDashboardData();
}

map.on("popupopen", function (e) {
  const popupNode = e.popup.getElement();
  if (!popupNode) return;
  const resolveBtn = popupNode.querySelector(".popup-resolve-btn");
  if (resolveBtn) {
    resolveBtn.addEventListener("click", function () {
      const alertId = resolveBtn.getAttribute("data-id");
      if (alertId) {
        markAlertAsResolved(alertId, resolveBtn);
      }
    });
  }
});

// =========================================================
// 7. CARREGAMENTO DO MAPA (24H ATIVOS) E RANKING (12 MESES)
// =========================================================
async function loadDashboardData() {
  const oneYearAgo = new Date();
  oneYearAgo.setFullYear(oneYearAgo.getFullYear() - 1);

  const { data, error } = await supabaseClient
    .from("checkins_agua")
    .select("id, created_at, latitude, longitude, bairro, device_hash, resolvido, resolvido_at")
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
  const myHash = getDeviceHash();

  const activeAlerts = data.filter(
    (item) =>
      !item.resolvido &&
      now - new Date(item.created_at).getTime() <= twentyFourHoursMs
  );

  activeMarkersLayer.clearLayers();
  activeAlerts.forEach((alert) => {
    const timeFormatted = new Date(alert.created_at).toLocaleTimeString("pt-BR", {
      hour: "2-digit",
      minute: "2-digit"
    });
    const safeBairro = escapeHTML(alert.bairro);
    const safeId = escapeHTML(alert.id);
    const isOwnAlert = alert.device_hash === myHash;

    if (isOwnAlert) {
      const ownPopupHtml = `
        <div class="popup-content">
          <strong>Seu alerta de falta de água</strong><br>
          Bairro: ${safeBairro}<br>
          Início: ${escapeHTML(timeFormatted)}
          <button type="button" class="popup-resolve-btn" data-id="${safeId}">
            ✅ A água já voltou aqui
          </button>
        </div>
      `;

      L.marker([alert.latitude, alert.longitude], { icon: myAlertIcon })
        .bindPopup(ownPopupHtml)
        .addTo(activeMarkersLayer);
    } else {
      const communityPopupHtml = `
        <div class="popup-content">
          <strong>Falta de água relatada</strong><br>
          Bairro: ${safeBairro}<br>
          Início: ${escapeHTML(timeFormatted)}
          <span class="popup-owner-note">Apenas o morador que registrou este ponto pode encerrá-lo.</span>
        </div>
      `;

      L.circleMarker([alert.latitude, alert.longitude], {
        radius: 10,
        fillColor: "#d93025",
        color: "#ffffff",
        weight: 2,
        opacity: 1,
        fillOpacity: 0.85
      })
        .bindPopup(communityPopupHtml)
        .addTo(activeMarkersLayer);
    }
  });

  document.getElementById("active-count").textContent =
    activeAlerts.length === 1
      ? "1 alerta ativo agora"
      : `${activeAlerts.length} alertas ativos agora`;

  renderNeighborhoodRanking(data);
}

function renderNeighborhoodRanking(records) {
  const tbody = document.getElementById("ranking-body");

  if (!records || records.length === 0) {
    tbody.innerHTML = `<tr><td colspan="4" class="empty-state">Nenhum registro neste ambiente ainda.</td></tr>`;
    return;
  }

  const nowMs = Date.now();
  const stats = {};

  records.forEach((rec) => {
    const b = rec.bairro;
    if (!stats[b]) {
      stats[b] = { totalRelatos: 0, horasAcumuladas: 0 };
    }

    const startMs = new Date(rec.created_at).getTime();
    const endMs =
      rec.resolvido && rec.resolvido_at
        ? new Date(rec.resolvido_at).getTime()
        : nowMs;

    const diffHours = Math.max(0.5, Math.min(24, (endMs - startMs) / (1000 * 60 * 60)));

    stats[b].totalRelatos += 1;
    stats[b].horasAcumuladas += diffHours;
  });

  const ranking = Object.entries(stats)
    .map(([bairro, info]) => {
      const horasArredondadas = Math.round(info.horasAcumuladas * 10) / 10;
      const indice = Math.round(info.totalRelatos * 1.5 + horasArredondadas * 0.5);
      return {
        bairro,
        relatos: info.totalRelatos,
        horas: horasArredondadas,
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
        <td>${escapeHTML(item.bairro)}</td>
        <td>${item.relatos} (${item.horas}h)</td>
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
    const lastVisit = sessionStorage.getItem("agua_americana_visit_logged");
    if (lastVisit) return;

    const isMobile = /Android|iPhone|iPad|iPod|Opera Mini|IEMobile/i.test(navigator.userAgent);
    const dispositivo = isMobile ? "Mobile" : "Desktop";

    let cidade = "Não identificada";
    let estado = "-";
    let pais = "-";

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

loadDashboardData();
logPageVisit();