import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { IFCLoader } from "web-ifc-three/IFCLoader";
import {
  IFCOPENINGELEMENT,
  IFCGEOGRAPHICELEMENT,
  IFCGEOGRAPHICELEMENTTYPE,
  IFCSPACE,
  IFCRELDEFINESBYPROPERTIES,
} from "web-ifc";
import { MeshBVH, acceleratedRaycast } from "three-mesh-bvh";

// Categorias que ficam ocultas por padrão ao carregar um modelo (elementos
// de família do Revit que normalmente atrapalham a visualização): Piso,
// Telhado e Vazio. O usuário pode trazê-los de volta com o botão
// "Restaurar" da barra de ferramentas. A Topografia (Sólido Topográfico)
// também fica oculta por padrão, mas tem um botão próprio na barra de
// ferramentas pra mostrar/ocultar a qualquer momento.
//
// Importante: "Piso" e "Telhado" são reconhecidos só pelo Nome do
// elemento (ver DEFAULT_HIDDEN_NAME_PREFIXES), nunca pela classe IFC —
// classes como IfcSlab/IfcRoof também são usadas por lajes e coberturas
// estruturais legítimas que não são a família "Piso"/"Telhado" do Revit
// e que não devem ficar ocultas. "Vazio" é a exceção: elementos
// IfcOpeningElement são sempre aberturas/vãos, então ocultamos também
// pela classe IFC.
const DEFAULT_HIDDEN_TYPES = [IFCOPENINGELEMENT];
const TOPOGRAPHY_TYPES = [IFCGEOGRAPHICELEMENT, IFCGEOGRAPHICELEMENTTYPE];

/* =====================================================================
   Elementos do DOM
   ===================================================================== */
const canvas = document.getElementById("viewer-canvas");
const viewport = document.getElementById("viewport");
const dropHint = document.getElementById("drop-hint");
const fileInput = document.getElementById("file-input");
const btnOpen = document.getElementById("btn-open");
const fileNameEl = document.getElementById("file-name");
const btnTheme = document.getElementById("btn-theme");
const iconSun = document.getElementById("icon-theme-sun");
const iconMoon = document.getElementById("icon-theme-moon");
const btnFullscreen = document.getElementById("btn-fullscreen");

const progressOverlay = document.getElementById("progress-overlay");
const progressFill = document.getElementById("progress-bar-fill");
const progressLabel = document.getElementById("progress-label");

const toolHome = document.getElementById("tool-home");
const toolPan = document.getElementById("tool-pan");
const toolWireframe = document.getElementById("tool-wireframe");
const toolSection = document.getElementById("tool-section");
const toolExplode = document.getElementById("tool-explode");
const toolMeasure = document.getElementById("tool-measure");
const toolTopo = document.getElementById("tool-topo");
const toolTree = document.getElementById("tool-tree");
const toolReset = document.getElementById("tool-reset");

const sectionPanel = document.getElementById("section-panel");
const sectionSlider = document.getElementById("section-slider");
const sectionFlipBtn = document.getElementById("section-flip");
const axisButtons = sectionPanel.querySelectorAll(".axis-toggle button");

const explodePanel = document.getElementById("explode-panel");
const explodeSlider = document.getElementById("explode-slider");

const measureBadge = document.getElementById("measure-badge");

const sidebar = document.getElementById("sidebar");
const sidebarTabs = document.querySelectorAll("#sidebar-tabs button");
const tabProperties = document.getElementById("tab-properties");
const tabTree = document.getElementById("tab-tree");
const tabViews = document.getElementById("tab-views");
const viewsEmpty = document.getElementById("views-empty");
const viewsContent = document.getElementById("views-content");

const propertiesEmpty = document.getElementById("properties-empty");
const propertiesContent = document.getElementById("properties-content");
const propElementTitle = document.getElementById("prop-element-title");
const propElementType = document.getElementById("prop-element-type");
const propGroups = document.getElementById("prop-groups");
const propIsolateBtn = document.getElementById("prop-isolate");
const propHideBtn = document.getElementById("prop-hide");
const propClearBtn = document.getElementById("prop-clear");

const treeRoot = document.getElementById("tree-root");
const toast = document.getElementById("toast");

/* =====================================================================
   Tema (claro / escuro)
   ===================================================================== */
function cssVar(name) {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

function applyTheme(theme) {
  document.documentElement.setAttribute("data-theme", theme);
  iconSun.classList.toggle("hidden", theme === "dark");
  iconMoon.classList.toggle("hidden", theme !== "dark");
  try { localStorage.setItem("ifc-viewer-theme", theme); } catch (e) { /* ignora */ }
  updateGridColor();
  if (orthoCameraReady) onThemeChanged2D();
}

function initTheme() {
  let theme = "light";
  try {
    const saved = localStorage.getItem("ifc-viewer-theme");
    if (saved) theme = saved;
    else if (window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches) theme = "dark";
  } catch (e) { /* ignora */ }
  applyTheme(theme);
}

btnTheme.addEventListener("click", () => {
  const current = document.documentElement.getAttribute("data-theme") === "dark" ? "dark" : "light";
  applyTheme(current === "dark" ? "light" : "dark");
});

/* =====================================================================
   Cena three.js
   ===================================================================== */
const scene = new THREE.Scene();
// fica verdadeiro depois que a câmera ortográfica das vistas 2D é criada
// (o laço de render e o resize começam antes desse trecho do arquivo)
var orthoCameraReady = false;
// cor de fundo da cena 3D (acompanha o tema; ver updateGridColor)
var background3D = null;

const camera = new THREE.PerspectiveCamera(55, 1, 0.05, 10000);
camera.position.set(12, 10, 12);

const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, preserveDrawingBuffer: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.outputEncoding = THREE.sRGBEncoding;
// planos de corte locais (ferramenta de corte e vistas 2D)
renderer.localClippingEnabled = true;

const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true;
controls.dampingFactor = 0.08;
controls.screenSpacePanning = true;
controls.mouseButtons = {
  LEFT: THREE.MOUSE.ROTATE,
  MIDDLE: THREE.MOUSE.DOLLY,
  RIGHT: THREE.MOUSE.PAN,
};

const hemiLight = new THREE.HemisphereLight(0xffffff, 0x555566, 1.1);
scene.add(hemiLight);

const dirLight = new THREE.DirectionalLight(0xffffff, 1.1);
dirLight.position.set(8, 14, 6);
scene.add(dirLight);

const dirLight2 = new THREE.DirectionalLight(0xffffff, 0.35);
dirLight2.position.set(-8, 6, -10);
scene.add(dirLight2);

// Grid de chão desativado (sem grade na cena). O fundo do WebGL é opaco
// e cobre o gradiente do CSS, então a cor de fundo da cena 3D precisa
// acompanhar o tema manualmente.
function updateGridColor() {
  const color = cssVar("--canvas-bg-top") || "#dfe4e8";
  background3D = new THREE.Color(color);
  scene.background = background3D;
}

function resizeRenderer() {
  const w = viewport.clientWidth;
  const h = viewport.clientHeight;
  if (w === 0 || h === 0) return;
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
  renderer.setSize(w, h, false);
  if (typeof updateOrthoFrustum === "function" && orthoCameraReady) updateOrthoFrustum();
}

new ResizeObserver(resizeRenderer).observe(viewport);
resizeRenderer();

function animate() {
  requestAnimationFrame(animate);
  // a mini planta é desenhada (só quando muda) antes do quadro principal
  if (orthoCameraReady && minimapDirty) renderMinimapToCanvas();
  if (orthoCameraReady && view2D) {
    scene.background = paperColor;
    renderer.render(scene, orthoCamera);
  } else {
    if (background3D) scene.background = background3D;
    controls.update();
    renderer.render(scene, camera);
  }
}
animate();

/* =====================================================================
   Carregamento IFC
   ===================================================================== */
const ifcLoader = new IFCLoader();
const ifcManager = ifcLoader.ifcManager;

let wasmReady = ifcManager.setWasmPath("wasm/").catch((err) => {
  console.error("Falha ao carregar o WASM do web-ifc:", err);
  showToast("Não foi possível carregar o mecanismo IFC (verifique a pasta wasm/).");
});

// Modelos grandes: não gerar geometria de IfcSpace/IfcOpeningElement
// (nunca são mostrados) e trazer as coordenadas para perto da origem
// (modelos georreferenciados perdem precisão em float32).
ifcManager.parser.setupOptionalCategories({ [IFCSPACE]: false, [IFCOPENINGELEMENT]: false });
ifcManager.applyWebIfcConfig({ COORDINATE_TO_ORIGIN: true });

// libera a interface entre lotes de trabalho pesado (evita "página não
// responde" com obras grandes)
const yieldUI = () => new Promise((r) => setTimeout(r, 0));

function setProgress(label, fraction) {
  progressOverlay.classList.remove("hidden");
  progressLabel.textContent = label + (fraction != null ? " " + Math.round(fraction * 100) + "%" : "");
  if (fraction != null) progressFill.style.width = Math.round(fraction * 100) + "%";
}

ifcManager.setOnProgress((event) => {
  const pct = event.total ? Math.round((event.loaded / event.total) * 100) : null;
  progressOverlay.classList.remove("hidden");
  if (pct !== null) {
    progressFill.style.width = pct + "%";
    progressLabel.textContent = "Carregando modelo… " + pct + "%";
  } else {
    progressFill.style.width = "60%";
    progressLabel.textContent = "Carregando modelo…";
  }
});

let currentModel = null;
let currentModelID = null;
let modelBox = null;
let allElementIds = new Set();

async function loadIfcFile(file) {
  try {
    await wasmReady;
    setProgress("Lendo arquivo…", 0.03);

    const buffer = await file.arrayBuffer();
    clearModel();
    await yieldUI();

    const model = await ifcLoader.parse(buffer);
    scene.add(model);
    model.updateMatrixWorld(true);

    currentModel = model;
    currentModelID = model.modelID;

    // índice espacial (BVH) só na malha principal: o hover/clique deixa de
    // testar todos os triângulos a cada movimento do mouse
    setProgress("Preparando seleção…", null);
    await yieldUI();
    try {
      model.geometry.boundsTree = new MeshBVH(model.geometry);
      model.raycast = acceleratedRaycast;
    } catch (e) {
      console.warn("BVH indisponível; seleção sem aceleração.", e);
    }

    allElementIds = collectGeometryIds(model);
    modelBox = new THREE.Box3().setFromObject(model);

    await scanModelData();
    await applyDefaultCategoryFilters();

    applyFaceColorCoding();
    // direção da obra (Transição 01 → última transição, ou geometria),
    // antes da mini planta ser montada (ela é agendada, não imediata)
    computeBridgeDirection();
    fitCameraToBox(modelBox);

    fileNameEl.textContent = file.name;
    dropHint.classList.add("hidden");

    setProgress("Montando árvore do modelo…", null);
    await yieldUI();
    await buildTree();
  } catch (err) {
    console.error(err);
    showToast("Não foi possível abrir este arquivo IFC.");
  } finally {
    progressOverlay.classList.add("hidden");
    progressFill.style.width = "0%";
  }
}

// Lê, numa única passada direto do web-ifc, o Nome de cada elemento e os
// campos do bloco "Texto" (NOME, CODIGO, FACE, TRAMO, TRANSICAO, APOIO...).
// Os Psets são lidos uma vez cada (o Revit compartilha Psets entre
// elementos) e só os de nome "Texto" têm as propriedades resolvidas — bem
// mais leve que pedir os Psets elemento por elemento.
async function scanModelData() {
  elementInfo = new Map();
  const api = ifcManager.ifcAPI;
  const mid = currentModelID;
  const ids = Array.from(allElementIds);
  const BATCH = 2500;

  for (let i = 0; i < ids.length; i++) {
    const id = ids[i];
    let name = "";
    try {
      const line = api.GetLine(mid, id, false);
      name = (line && line.Name && line.Name.value) || "";
    } catch (e) { /* ignora */ }
    elementInfo.set(id, {
      name,
      family: normalizePhrase(name.split(":")[0] || ""),
      isDano: matchesRtDanoFamily(name),
      fields: {},
      nome: null,
      codigo: null,
    });
    if (i % BATCH === 0) {
      setProgress("Lendo elementos…", (i / ids.length) * 0.4);
      await yieldUI();
    }
  }

  let rels = null;
  try { rels = api.GetLineIDsWithType(mid, IFCRELDEFINESBYPROPERTIES); } catch (e) { rels = null; }
  const total = rels ? rels.size() : 0;
  const psetCache = new Map();
  for (let i = 0; i < total; i++) {
    let rel = null;
    try { rel = api.GetLine(mid, rels.get(i), false); } catch (e) { rel = null; }
    const psetId = rel && rel.RelatingPropertyDefinition && rel.RelatingPropertyDefinition.value;
    if (psetId) {
      let fields = psetCache.get(psetId);
      if (fields === undefined) {
        fields = null;
        try {
          const pset = api.GetLine(mid, psetId, false);
          if (pset && pset.Name && normalizeForMatch(pset.Name.value) === "texto" && Array.isArray(pset.HasProperties)) {
            fields = {};
            for (const ref of pset.HasProperties) {
              const prop = api.GetLine(mid, ref.value, false);
              const key = normalizeForMatch((prop && prop.Name && prop.Name.value) || "");
              if (!key) continue;
              const val = prop.NominalValue ? prop.NominalValue.value : (prop.Value ? prop.Value.value : null);
              fields[key] = val === null || val === undefined ? null : String(val);
            }
          }
        } catch (e) { fields = null; }
        psetCache.set(psetId, fields);
      }
      if (fields) {
        for (const obj of rel.RelatedObjects || []) {
          const info = elementInfo.get(obj && obj.value);
          if (info) Object.assign(info.fields, fields);
        }
      }
    }
    if (i % BATCH === 0) {
      setProgress("Lendo propriedades…", 0.4 + (i / Math.max(total, 1)) * 0.6);
      await yieldUI();
    }
  }

  elementInfo.forEach((info) => {
    info.nome = info.fields.nome || null;
    info.codigo = info.fields.codigo || null;
  });
}

// Nomes de família/categoria do Revit cujos elementos ficam ocultos por
// padrão. O Revit costuma gravar o Nome do elemento no IFC como
// "Família:Tipo:ID" (ex.: "Sólido topográfico:Generic - 1000mm:1770586"),
// então comparamos o primeiro trecho (antes dos ":") com esta lista,
// ignorando acentos/maiúsculas.
const DEFAULT_HIDDEN_NAME_PREFIXES = ["piso", "telhado"];
const TOPOGRAPHY_NAME_PREFIX = "solido topografico";

function normalizeForMatch(str) {
  return (str || "")
    .toString()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .trim();
}

function matchesDefaultHiddenName(name) {
  const firstSegment = normalizeForMatch(name).split(":")[0].trim();
  if (!firstSegment) return false;
  return DEFAULT_HIDDEN_NAME_PREFIXES.some(
    (prefix) => firstSegment === prefix || firstSegment.startsWith(prefix + " ")
  );
}

// Famílias de vazio (ex.: "Vazio:...", "VAZ_ALA:VAZ_ALA:5037378") nunca
// aparecem — nem no 3D, nem nas vistas, nem pelo "Restaurar".
function matchesVazioName(name) {
  const first = normalizeForMatch(name).split(":")[0].replace(/[\s_\-]+/g, " ").trim();
  return /^vaz(io)?( |$)/.test(first);
}

// Nome exibido para elementos de dano: só "DANO_FACE_<letra>" (sempre sem
// o S de RT_DANOS), tirado do Nome do elemento; sem letra, só "DANO".
// Ex.: "RT_DANO_FACE:RT_DANO_FACE_D_DANO_RETANGULAR:5055925" → "DANO_FACE_D".
function shortDanoName(name) {
  const segs = (name || "").split(":");
  const tryMatch = (str) => normalizeForMatch(str).replace(/[\s\-]+/g, "_").match(/danos?_face_([a-f])(?![a-z0-9])/);
  const m = tryMatch(segs[1] || "") || tryMatch(name || "");
  return m ? "DANO_FACE_" + m[1].toUpperCase() : "DANO";
}

function matchesTopographyName(name) {
  const firstSegment = normalizeForMatch(name).split(":")[0].trim();
  if (!firstSegment) return false;
  return firstSegment === TOPOGRAPHY_NAME_PREFIX || firstSegment.startsWith(TOPOGRAPHY_NAME_PREFIX + " ");
}

// ids dos elementos de Sólido Topográfico do modelo atual (populado em
// applyDefaultCategoryFilters) — usado pelo botão de mostrar/ocultar
// topografia pra saber o que ligar/desligar, independente das demais
// categorias ocultas por padrão.
let topoIds = new Set();
let topoVisible = false;
let vazioIds = new Set();

// Oculta por padrão os elementos das categorias do Revit "Piso", "Telhado"
// e "Vazio" (e também a Topografia, que some a propriedade `topoVisible`
// controla), usando o mesmo mecanismo de ocultação (hiddenIds +
// rebuildVisibilityFilter) já usado pelo botão "Ocultar" — restaurável a
// qualquer momento pelo botão "Restaurar", ou, no caso da topografia, pelo
// botão dedicado na barra de ferramentas.
//
// Duas estratégias são combinadas porque o mapeamento de categoria do
// Revit para classe IFC varia conforme a configuração de exportação:
// 1) pela classe IFC (funciona quando o Revit exporta como IfcSlab,
//    IfcRoof, IfcGeographicElement ou IfcOpeningElement);
// 2) pelo nome do elemento (necessário quando o Revit exporta a família
//    como IfcBuildingElementProxy — caso comum para "Sólido topográfico"
//    e para famílias genéricas de "Piso"/"Telhado"/"Vazio").
async function applyDefaultCategoryFilters() {
  if (currentModelID === null) return;
  topoIds = new Set();
  vazioIds = new Set();
  topoVisible = false;

  const idsOfType = async (type) => {
    try { return (await ifcManager.getAllItemsOfType(currentModelID, type, false)) || []; } catch (e) { return []; }
  };
  for (const type of DEFAULT_HIDDEN_TYPES) {
    for (const id of await idsOfType(type)) {
      if (!allElementIds.has(id)) continue;
      hiddenIds.add(id);
      if (type === IFCOPENINGELEMENT) vazioIds.add(id);
    }
  }
  for (const type of TOPOGRAPHY_TYPES) {
    for (const id of await idsOfType(type)) {
      if (!allElementIds.has(id)) continue;
      topoIds.add(id);
      hiddenIds.add(id);
    }
  }

  // nomes já lidos em scanModelData (sem uma consulta ao IFC por elemento)
  elementInfo.forEach((info, id) => {
    const name = info.name || "";
    if (matchesVazioName(name)) {
      vazioIds.add(id);
      hiddenIds.add(id);
    } else if (matchesTopographyName(name)) {
      topoIds.add(id);
      hiddenIds.add(id);
    } else if (matchesDefaultHiddenName(name)) {
      hiddenIds.add(id);
    }
  });

  updateTopoToggleUI();
  rebuildVisibilityFilter();
}

// Liga/desliga a visibilidade da topografia (Sólido Topográfico),
// independente das outras categorias ocultas por padrão.
function setTopoVisible(visible) {
  topoVisible = visible;
  if (visible) topoIds.forEach((id) => hiddenIds.delete(id));
  else topoIds.forEach((id) => hiddenIds.add(id));
  rebuildVisibilityFilter();
  updateTopoToggleUI();
}

function updateTopoToggleUI() {
  if (!toolTopo) return;
  toolTopo.classList.toggle("active", topoVisible);
  toolTopo.title = topoVisible ? "Ocultar topografia" : "Mostrar topografia";
}

// Elementos de família "RT_DANO"/"RT_DANOS" (marcações de dano/inspeção)
// têm um parâmetro de texto "FACE" (A–F) que define uma cor fixa no 3D,
// independente de hover/seleção. O nome de cada família é reconhecido do
// mesmo jeito que as categorias ocultas por padrão (primeiro trecho do
// Nome do elemento, antes do ":").
function matchesRtDanoFamily(name) {
  const normalized = normalizeForMatch(name).replace(/_/g, " ").replace(/\s+/g, " ").trim();
  const firstSegment = normalized.split(":")[0].trim();
  return /^rt\s*danos?(\s|$)/.test(firstSegment);
}

// Blocos de propriedade que ficam visíveis no painel — um conjunto para
// elementos RT_DANO/RT_DANOS e outro para todos os demais elementos
// (nomes de grupo já normalizados — sem acento/maiúsculas).
const DANO_VISIBLE_GROUPS = new Set(["cotas", "resultados da analise", "texto"]);
const OTHER_VISIBLE_GROUPS = new Set(["pset_quantitytakeoff", "cotas", "texto"]);


// Extrai a letra do FACE a partir do próprio Nome do elemento (ex.:
// "RT_DANO_FACE:RT_DANO_FACE_C_DANO_RETANGULAR:5055903" → "C"), pra
// quando a propriedade "FACE" não existir ou estiver vazia — o Revit
// sempre grava "FACE_X"/"FACE X" em algum trecho do Nome.
function extractFaceLetterFromName(name) {
  const normalized = normalizeForMatch(name).replace(/_/g, " ");
  const match = normalized.match(/\bface\s*([a-f])\b/);
  return match ? match[1].toUpperCase() : null;
}

// mapa letra do parâmetro FACE -> id(s) de elementos com essa letra,
// calculado uma vez ao carregar o modelo e reaplicado (updateFaceColorSubsets)
// sempre que a visibilidade muda (ocultar/isolar/restaurar), pra a cor
// nunca "vazar" pra fora do que está de fato visível na cena.
let faceColorAssignments = new Map();

// Campos de texto usados para agrupar elementos em "vistas" de navegação
// rápida (aba "Vistas" na barra lateral) — lidos do bloco "Texto" de
// qualquer elemento do modelo, igual o Revit grava TRAMO/TRANSIÇÃO/APOIO.
const VIEW_GROUP_FIELDS = [
  { key: "tramo", label: "Tramo" },
  { key: "transicao", label: "Transição" },
  { key: "apoio", label: "Apoio" },
];

// viewGroups: Map<fieldKey, Map<valorNormalizado, { label, value, ids: Set }>>
let viewGroups = new Map();

// Remove do valor a palavra do próprio campo (ex.: APOIO = "APOIO 01" → "01"),
// pra que "01" e "APOIO 01" caiam no mesmo grupo e o botão não saia
// "APOIO APOIO 01".
function stripFieldWord(fieldKey, value) {
  const norm = normalizeForMatch(value).replace(/[\s_\-]+/g, " ").trim();
  const stripped = norm.startsWith(fieldKey + " ") ? norm.slice(fieldKey.length + 1).trim() : norm;
  const rawWords = value.trim().split(/[\s_\-]+/);
  const displayValue = norm.startsWith(fieldKey + " ") ? rawWords.slice(1).join(" ") : value.trim();
  return { key: stripped, display: displayValue || value.trim() };
}



// Informações por elemento usadas pelas vistas 2D e pela mini planta:
// família (1º trecho do Nome, normalizado), NOME e CODIGO do bloco Texto.
let elementInfo = new Map();

// Danos de pista/tabuleiro — saem da vista PLANTA junto com o pavimento
// (continuam aparecendo na vista TABULEIRO).
const PISTA_DANO_NAMES = [
  "ancoragem inadequada da defensa metalica",
  "berco para junta danificado",
  "buraco na pista",
  "calcada destruida",
  "desnivel na pista",
  "guarda rodas ou barreira destruido",
  "guarda corpo destruido",
  "junta danificada",
  "pavimento danificado",
];

function normalizePhrase(str) {
  return normalizeForMatch(str).replace(/[\s_\-]+/g, " ").trim();
}

function isPistaDanoName(nome) {
  const n = normalizePhrase(nome || "");
  return !!n && PISTA_DANO_NAMES.some((p) => n.startsWith(p));
}

// Único laço que passa por todos os elementos do modelo buscando, de uma
// vez, (1) a cor por FACE dos elementos de Dano e (2) os campos
// Tramo/Transição/Apoio usados nos botões de vista — evita duas
// varreduras completas do modelo.
function applyFaceColorCoding() {
  faceColorAssignments = new Map();
  viewGroups = new Map();
  if (currentModelID === null) return;

  elementInfo.forEach((info, id) => {
    if (info.isDano) {
      let letter = (info.fields.face || "").toString().trim().toUpperCase();
      if (!FACE_COLOR_MATERIALS[letter]) {
        // propriedade "FACE" ausente/vazia ou com valor inesperado — tenta
        // extrair a letra diretamente do Nome do elemento.
        letter = extractFaceLetterFromName(info.name) || "";
      }
      if (FACE_COLOR_MATERIALS[letter]) {
        if (!faceColorAssignments.has(letter)) faceColorAssignments.set(letter, new Set());
        faceColorAssignments.get(letter).add(id);
      }
    }

    VIEW_GROUP_FIELDS.forEach(({ key: fieldKey, label }) => {
      const raw = info.fields[fieldKey];
      const value = (raw || "").toString().trim();
      if (!value || normalizeForMatch(value) === "null") return;
      const { key: normValue, display } = stripFieldWord(fieldKey, value);
      if (!viewGroups.has(fieldKey)) viewGroups.set(fieldKey, new Map());
      const valueMap = viewGroups.get(fieldKey);
      if (!valueMap.has(normValue)) valueMap.set(normValue, { label, value: display, ids: new Set() });
      valueMap.get(normValue).ids.add(id);
    });
  });

  updateFaceColorSubsets();
  buildViewButtonsUI();
  buildLegends();
  invalidateMinimapPlan();
}

// Recria os subsets de cor por letra do FACE considerando apenas os ids
// que estão de fato visíveis no momento (fora de hiddenIds e, se houver
// isolamento ativo, dentro dele) — chamada tanto no carregamento quanto
// toda vez que rebuildVisibilityFilter roda.
function updateFaceColorSubsets() {
  if (currentModelID === null) return;
  const visibleSet = isolatedId !== null
    ? new Set([isolatedId])
    : new Set(Array.from(allElementIds).filter((id) => !hiddenIds.has(id)));

  Object.keys(FACE_COLOR_MATERIALS).forEach((letter) => {
    try { ifcManager.removeSubset(currentModelID, FACE_COLOR_MATERIALS[letter], "face-" + letter); } catch (e) {}
    const assigned = faceColorAssignments.get(letter);
    if (!assigned) return;
    const ids = Array.from(assigned).filter((id) => visibleSet.has(id));
    if (!ids.length) return;
    const mesh = ifcManager.createSubset({
      modelID: currentModelID,
      ids,
      removePrevious: true,
      customID: "face-" + letter,
      scene,
      material: FACE_COLOR_MATERIALS[letter],
    });
    alignSubsetToModel(mesh);
  });
}

function clearFaceColorSubsets() {
  Object.keys(FACE_COLOR_MATERIALS).forEach((letter) => {
    try { ifcManager.removeSubset(currentModelID, FACE_COLOR_MATERIALS[letter], "face-" + letter); } catch (e) {}
  });
  faceColorAssignments = new Map();
}

function clearModel() {
  if (currentModel) {
    try { ifcManager.removeSubset(currentModelID, SELECT_MATERIAL, "selection"); } catch (e) {}
    try { ifcManager.removeSubset(currentModelID, HOVER_MATERIAL, "hover"); } catch (e) {}
    try { ifcManager.removeSubset(currentModelID, undefined, "visible-filtered"); } catch (e) {}
    clearFaceColorSubsets();
    clearExplodeSubsets();
    scene.remove(currentModel);
    try { ifcManager.close(currentModelID, scene); } catch (e) {}
  }
  currentModel = null;
  currentModelID = null;
  modelBox = null;
  allElementIds = new Set();
  selectedID = null;
  hoveredID = null;
  hiddenIds.clear();
  isolatedId = null;
  measurePoints.length = 0;
  clearMeasureHelpers();
  updateMeasureBadge();
  showPropertiesEmpty();
  treeRoot.innerHTML = "";
  exit2DView();
  viewGroups = new Map();
  elementInfo = new Map();
  elementBoxesCache = null;
  buildViewButtonsUI();
  rebuildMinimap();
}

function collectGeometryIds(model) {
  const attr = model.geometry.getAttribute("expressID");
  const ids = new Set();
  if (attr) {
    for (let i = 0; i < attr.count; i++) ids.add(attr.getX(i));
  }
  return ids;
}

btnOpen.addEventListener("click", () => fileInput.click());
fileInput.addEventListener("change", () => {
  if (fileInput.files && fileInput.files[0]) loadIfcFile(fileInput.files[0]);
  fileInput.value = "";
});

["dragenter", "dragover"].forEach((evt) => {
  viewport.addEventListener(evt, (e) => {
    e.preventDefault();
    viewport.classList.add("dragover");
  });
});
["dragleave", "drop"].forEach((evt) => {
  viewport.addEventListener(evt, (e) => {
    e.preventDefault();
    viewport.classList.remove("dragover");
  });
});
viewport.addEventListener("drop", (e) => {
  const file = e.dataTransfer.files && e.dataTransfer.files[0];
  if (file) loadIfcFile(file);
});

/* =====================================================================
   Câmera — enquadrar (fit to view)
   ===================================================================== */
function fitCameraToBox(box, margin = 1.35) {
  if (!box || box.isEmpty()) return;
  const size = new THREE.Vector3();
  const center = new THREE.Vector3();
  box.getSize(size);
  box.getCenter(center);

  const maxDim = Math.max(size.x, size.y, size.z, 0.5);
  const fov = camera.fov * (Math.PI / 180);
  let dist = (maxDim / 2) / Math.tan(fov / 2);
  dist *= margin;

  const dir = new THREE.Vector3(1, 0.8, 1).normalize();
  camera.position.copy(center).addScaledVector(dir, dist);
  camera.near = Math.max(dist / 1000, 0.01);
  camera.far = dist * 1000;
  camera.updateProjectionMatrix();

  controls.target.copy(center);
  controls.update();
}

// Os subconjuntos (subsets) criados com `scene` explícito viram filhos
// diretos da cena (para não herdar a visibilidade do modelo original) e
// por isso precisam copiar manualmente a rotação/posição do modelo.
function alignSubsetToModel(mesh) {
  if (!mesh || !currentModel) return;
  mesh.quaternion.copy(currentModel.quaternion);
  mesh.position.copy(currentModel.position);
  mesh.scale.copy(currentModel.scale);
}

function computeBoxForIds(model, idSet) {
  const posAttr = model.geometry.getAttribute("position");
  const idAttr = model.geometry.getAttribute("expressID");
  const box = new THREE.Box3();
  const v = new THREE.Vector3();
  let any = false;
  for (let i = 0; i < posAttr.count; i++) {
    if (idSet.has(idAttr.getX(i))) {
      v.fromBufferAttribute(posAttr, i);
      box.expandByPoint(v);
      any = true;
    }
  }
  if (!any) return null;
  box.applyMatrix4(model.matrixWorld);
  return box;
}

/* =====================================================================
   Vistas 2D — planta, tabuleiro, laterais e cortes (estilo folha do
   Revit): câmera ortográfica sem rotação (só pan e zoom), fundo de papel,
   o que é cortado em cinza com contorno escuro, o que está além em
   "projeção" (preenchimento claro + linhas), danos hachurados na cor da
   FACE. Os desenhos ficam em camadas próprias (LAYER_2D para a vista
   principal, LAYER_MINI para a mini planta) — o modelo 3D continua
   intacto na camada 0.
   ===================================================================== */
const LAYER_2D = 1;
const LAYER_MINI = 2;

// Direção da obra (horizontal, em coordenadas do three.js), calculada ao
// carregar: da Transição 01 para a última transição — ou, sem transições,
// pela direção principal da geometria. Obras giradas na planta ficam
// sempre na horizontal nas vistas, com a Transição 01 à esquerda.
let bridgeDir = new THREE.Vector3(1, 0, 0);
// faixa da obra visível ao longo do eixo (para "EST." e afastamentos)
let bridgeRangeA = null;

function bridgeDirection() {
  return bridgeDir.clone();
}
const WORLD_UP = new THREE.Vector3(0, 1, 0);
// lado direito de quem anda no sentido crescente da obra
function bridgeRightSide() {
  return new THREE.Vector3().crossVectors(bridgeDirection(), WORLD_UP).normalize();
}


// Limites de um conjunto de pontos no referencial de uma vista (direita,
// cima, profundidade) — enquadra certo mesmo com a obra girada na planta.
function makeExtents() {
  return { rMin: Infinity, rMax: -Infinity, uMin: Infinity, uMax: -Infinity, fMin: Infinity, fMax: -Infinity };
}
function expandExtents(ext, v, right, up, forward) {
  const r = v.dot(right), u = v.dot(up), f = v.dot(forward);
  if (r < ext.rMin) ext.rMin = r;
  if (r > ext.rMax) ext.rMax = r;
  if (u < ext.uMin) ext.uMin = u;
  if (u > ext.uMax) ext.uMax = u;
  if (f < ext.fMin) ext.fMin = f;
  if (f > ext.fMax) ext.fMax = f;
}
function extentsEmpty(ext) {
  return !ext || !isFinite(ext.rMin);
}
function viewRight(forward, up) {
  return new THREE.Vector3().crossVectors(forward, up).normalize();
}
function boxToExtents(box, forward, up) {
  const ext = makeExtents();
  const right = viewRight(forward, up);
  const v = new THREE.Vector3();
  for (let i = 0; i < 8; i++) {
    v.set(i & 1 ? box.max.x : box.min.x, i & 2 ? box.max.y : box.min.y, i & 4 ? box.max.z : box.min.z);
    expandExtents(ext, v, right, up, forward);
  }
  return ext;
}

// faixa [min, max] dos vértices de um conjunto de elementos ao longo de dir
function rangeAlongIds(ids, dir) {
  const posAttr = currentModel.geometry.getAttribute("position");
  const idArr = currentModel.geometry.getAttribute("expressID").array;
  const mw = currentModel.matrixWorld;
  const v = new THREE.Vector3();
  let lo = Infinity, hi = -Infinity;
  for (let i = 0; i < posAttr.count; i++) {
    if (!ids.has(idArr[i])) continue;
    const d = v.fromBufferAttribute(posAttr, i).applyMatrix4(mw).dot(dir);
    if (d < lo) lo = d;
    if (d > hi) hi = d;
  }
  return isFinite(lo) ? [lo, hi] : null;
}

function boxRangeAlong(box, dir) {
  const c = box.getCenter(new THREE.Vector3()).dot(dir);
  const h = box.getSize(new THREE.Vector3()).multiplyScalar(0.5);
  const r = Math.abs(h.x * dir.x) + Math.abs(h.y * dir.y) + Math.abs(h.z * dir.z);
  return [c - r, c + r];
}

function computeBridgeDirection() {
  const center = (entry) => { const b = groupBox(entry); return b ? b.getCenter(new THREE.Vector3()) : null; };
  const sortedGroup = (key) => {
    const m = viewGroups.get(key);
    return m ? Array.from(m.values()).sort((a, b) => naturalCompare(a.value, b.value)) : [];
  };
  const trans = sortedGroup("transicao");
  let dir = null;
  if (trans.length >= 2) {
    const a = center(trans[0]), b = center(trans[trans.length - 1]);
    if (a && b) { dir = b.sub(a); dir.y = 0; if (dir.length() < 0.5) dir = null; }
  }
  if (!dir) {
    // direção principal (PCA) dos vértices visíveis, no plano horizontal
    const posAttr = currentModel.geometry.getAttribute("position");
    const idArr = currentModel.geometry.getAttribute("expressID").array;
    const mw = currentModel.matrixWorld;
    const v = new THREE.Vector3();
    const step = Math.max(1, Math.floor(posAttr.count / 200000));
    let n = 0, mx = 0, mz = 0, sxx = 0, szz = 0, sxz = 0;
    for (let i = 0; i < posAttr.count; i += step) {
      if (hiddenIds.has(idArr[i])) continue;
      v.fromBufferAttribute(posAttr, i).applyMatrix4(mw);
      n++;
      const dx = v.x - mx, dz = v.z - mz;
      mx += dx / n; mz += dz / n;
      sxx += dx * (v.x - mx); szz += dz * (v.z - mz); sxz += dx * (v.z - mz);
    }
    const ang = 0.5 * Math.atan2(2 * sxz, sxx - szz);
    dir = new THREE.Vector3(Math.cos(ang), 0, Math.sin(ang));
    // sentido: Transição 01 (ou Apoio 01) à esquerda; sem eles, +X do IFC
    const ref = trans[0] || sortedGroup("apoio")[0];
    const c0 = ref ? center(ref) : null;
    if (c0) {
      if (c0.dot(dir) > new THREE.Vector3(mx, 0, mz).dot(dir)) dir.negate();
    } else if (dir.x < -1e-6 || (Math.abs(dir.x) <= 1e-6 && dir.z > 0)) {
      dir.negate();
    }
  }
  dir.normalize();
  // alinhamento exato quando a obra já está praticamente nos eixos
  const snap = (val) => (Math.abs(val) < Math.sin(0.3 * Math.PI / 180) ? 0 : val);
  dir.set(snap(dir.x), 0, snap(dir.z)).normalize();
  bridgeDir = dir;
  const visibleIds = new Set();
  allElementIds.forEach((id) => { if (!hiddenIds.has(id)) visibleIds.add(id); });
  bridgeRangeA = rangeAlongIds(visibleIds, dir);
}

const orthoCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 100000);
orthoCamera.layers.set(LAYER_2D);
const miniCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 100000);
miniCamera.layers.set(LAYER_MINI);
[hemiLight, dirLight, dirLight2].forEach((l) => { l.layers.enable(LAYER_2D); l.layers.enable(LAYER_MINI); });
let orthoHalfHeight = 10;

// view2D: null no modo 3D; no modo 2D guarda a definição da vista atual
let view2D = null;
let drawingRoot = null;
let miniMarker = null;
let miniDef = null;
const paperColor = new THREE.Color(0xffffff);
orthoCameraReady = true;

function drawingPalette() {
  const dark = document.documentElement.getAttribute("data-theme") === "dark";
  return dark
    ? { paper: 0x1d1f23, fill: 0x24272c, planLower: 0x3b3f46, edge: 0x7d838d, edgeStrong: 0xd5d9df, cut: 0x565b63, cutEdge: 0xeef0f2, marker: 0x4ea1ff }
    : { paper: 0xffffff, fill: 0xffffff, planLower: 0xe1e1e1, edge: 0x9b9b9b, edgeStrong: 0x3f3f3f, cut: 0xd1d1d1, cutEdge: 0x3a3a3a, marker: 0x1677ff };
}
paperColor.setHex(drawingPalette().paper);

// Posiciona uma câmera ortográfica enquadrando os limites `ext` (no
// referencial da vista), olhando na direção `forward` com `up` para cima.
// Devolve a meia-altura do frustum.
function placeOrthoCamera(cam, ext, forward, up, aspect, margin) {
  const right = viewRight(forward, up);
  const width = ext.rMax - ext.rMin;
  const height = ext.uMax - ext.uMin;
  const depth = ext.fMax - ext.fMin;
  const halfH = Math.max(height / 2, width / 2 / aspect, 0.5) * margin;
  const center = new THREE.Vector3()
    .addScaledVector(right, (ext.rMin + ext.rMax) / 2)
    .addScaledVector(up, (ext.uMin + ext.uMax) / 2)
    .addScaledVector(forward, (ext.fMin + ext.fMax) / 2);
  const back = depth / 2 + Math.max(width, height, depth, 1) + 10;
  cam.up.copy(up);
  cam.position.copy(center).addScaledVector(forward, -back);
  cam.near = 0.1;
  cam.far = back * 2 + depth;
  cam.zoom = 1;
  cam.lookAt(center);
  cam.left = -halfH * aspect;
  cam.right = halfH * aspect;
  cam.top = halfH;
  cam.bottom = -halfH;
  cam.updateProjectionMatrix();
  cam.updateMatrixWorld();
  return halfH;
}

function updateOrthoFrustum() {
  const aspect = (viewport.clientWidth || 1) / (viewport.clientHeight || 1);
  orthoCamera.left = -orthoHalfHeight * aspect;
  orthoCamera.right = orthoHalfHeight * aspect;
  orthoCamera.top = orthoHalfHeight;
  orthoCamera.bottom = -orthoHalfHeight;
  orthoCamera.updateProjectionMatrix();
  onOrthoCameraChanged();
}

function fitOrthoToExtents(ext, forward, up, margin = 1.08) {
  if (extentsEmpty(ext)) return;
  const W = viewport.clientWidth || 1;
  const H = viewport.clientHeight || 1;
  // área livre do desenho: abaixo da barra da vista e acima da dica de
  // navegação
  const left = 12, top = 58, right = W - 12;
  const bottom = H - Math.max(36, legendsReserve());
  const regionW = Math.max(right - left, 120);
  const regionH = Math.max(bottom - top, 120);
  const halfRegion = placeOrthoCamera(orthoCamera, ext, forward, up, regionW / regionH, margin);
  orthoHalfHeight = halfRegion * H / regionH;
  const worldPerPx = (2 * orthoHalfHeight) / H;
  const rightVec = new THREE.Vector3().crossVectors(forward, up).normalize();
  const dx = (left + right) / 2 - W / 2;
  const dy = (top + bottom) / 2 - H / 2;
  orthoCamera.position.addScaledVector(rightVec, -dx * worldPerPx).addScaledVector(up, dy * worldPerPx);
  updateOrthoFrustum();
  orthoCamera.updateMatrixWorld();
  onOrthoCameraChanged();
}

function screenToWorld2D(clientX, clientY) {
  const rect = canvas.getBoundingClientRect();
  const v = new THREE.Vector3(
    ((clientX - rect.left) / rect.width) * 2 - 1,
    -((clientY - rect.top) / rect.height) * 2 + 1,
    0
  );
  orthoCamera.updateMatrixWorld();
  return v.unproject(orthoCamera);
}

// Navegação 2D: arrastar (qualquer botão) move, roda dá zoom no cursor.
let pan2DLast = null;
canvas.addEventListener("pointerdown", (e) => {
  if (!view2D) return;
  pan2DLast = { x: e.clientX, y: e.clientY };
});
window.addEventListener("pointermove", (e) => {
  if (!view2D || !pan2DLast) return;
  const a = screenToWorld2D(pan2DLast.x, pan2DLast.y);
  const b = screenToWorld2D(e.clientX, e.clientY);
  orthoCamera.position.add(a.sub(b));
  orthoCamera.updateMatrixWorld();
  pan2DLast = { x: e.clientX, y: e.clientY };
  onOrthoCameraChanged();
});
window.addEventListener("pointerup", () => { pan2DLast = null; });
canvas.addEventListener("contextmenu", (e) => { if (view2D) e.preventDefault(); });
canvas.addEventListener("wheel", (e) => {
  if (!view2D) return;
  e.preventDefault();
  const before = screenToWorld2D(e.clientX, e.clientY);
  const factor = Math.exp(-e.deltaY * 0.0015);
  orthoCamera.zoom = Math.min(Math.max(orthoCamera.zoom * factor, 0.05), 400);
  orthoCamera.updateProjectionMatrix();
  const after = screenToWorld2D(e.clientX, e.clientY);
  orthoCamera.position.add(before.sub(after));
  orthoCamera.updateMatrixWorld();
  onOrthoCameraChanged();
}, { passive: false });

// ids desenhados: os visíveis (respeita ocultar/isolar), menos os
// excluídos pela vista. A mini planta ignora o isolamento pra continuar
// servindo de mapa da obra inteira.
function drawableIds(excludeIds, ignoreIsolation) {
  const ids = new Set();
  allElementIds.forEach((id) => {
    if (excludeIds && excludeIds.has(id)) return;
    const hidden = ignoreIsolation ? hiddenIds.has(id) : isElementHidden(id);
    if (!hidden) ids.add(id);
  });
  return ids;
}

function faceLetterById() {
  const map = new Map();
  faceColorAssignments.forEach((set, letter) => set.forEach((id) => map.set(id, letter)));
  return map;
}

// Caixa (em coordenadas de mundo) de cada elemento — uma passada pelos
// vértices, guardada até trocar de modelo.
let elementBoxesCache = null;
function getElementBoxes() {
  if (elementBoxesCache) return elementBoxesCache;
  const map = new Map();
  if (!currentModel) return map;
  const posAttr = currentModel.geometry.getAttribute("position");
  const idAttr = currentModel.geometry.getAttribute("expressID");
  const mw = currentModel.matrixWorld;
  const v = new THREE.Vector3();
  for (let i = 0; i < posAttr.count; i++) {
    const id = idAttr.getX(i);
    v.fromBufferAttribute(posAttr, i).applyMatrix4(mw);
    let b = map.get(id);
    if (!b) { b = new THREE.Box3(); map.set(id, b); }
    b.expandByPoint(v);
  }
  elementBoxesCache = map;
  return map;
}

function groupBox(entry) {
  if (!entry._box) entry._box = computeBoxForIds(currentModel, entry.ids);
  return entry._box;
}

// Fotos de drone (DC_FOTOS_DRONE) não são estrutura: ficam fora de todas
// as vistas 2D e da mini planta.
function droneIds() {
  const out = new Set();
  elementInfo.forEach((info, id) => { if (info.family.startsWith("dc fotos drone")) out.add(id); });
  return out;
}

// Vista PLANTA: sem pavimento, sem os danos de pista e sem as fotos de
// drone. Vista TABULEIRO: só sem as fotos de drone.
function planExcludedIds(variant) {
  const out = new Set();
  elementInfo.forEach((info, id) => {
    if (info.family.startsWith("dc fotos drone")) { out.add(id); return; }
    if (variant !== "planta") return;
    if (!info.isDano && info.family.includes("pavimento")) out.add(id);
    else if (info.isDano && isPistaDanoName(info.nome)) out.add(id);
  });
  return out;
}

function isVigaId(id) {
  const info = elementInfo.get(id);
  if (!info || info.isDano) return false;
  return /\b(viga|longarina|transversina)\b/.test(info.family);
}

// longarina = mais comprida no sentido da obra do que na transversal
function isLongitudinal(id) {
  const ids = new Set([id]);
  const a = rangeAlongIds(ids, bridgeDirection());
  const r = rangeAlongIds(ids, bridgeRightSide());
  if (!a || !r) return false;
  return a[1] - a[0] >= r[1] - r[0];
}

// danos encostados numa caixa (ex.: na face de um apoio) — entram na
// fatia do corte pra não serem cortados pela metade
function danoBoxesNear(box, pad) {
  const boxes = getElementBoxes();
  const grown = box.clone().expandByScalar(pad);
  const out = [];
  faceColorAssignments.forEach((set) => set.forEach((id) => {
    const b = boxes.get(id);
    if (b && !hiddenIds.has(id) && b.intersectsBox(grown)) out.push(b);
  }));
  return out;
}

// Material de preenchimento hachurado (linhas verticais em espaço de tela)
// para os danos, igual ao padrão de hachura das vistas de danos do Revit.
function makeHatchMaterial(colorHex, planes) {
  const mat = new THREE.MeshBasicMaterial({
    color: colorHex,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    clippingPlanes: planes,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
  });
  mat.onBeforeCompile = (shader) => {
    shader.fragmentShader = shader.fragmentShader.replace(
      "#include <dithering_fragment>",
      "#include <dithering_fragment>\n" +
        "  float hatchLine = step(mod(gl_FragCoord.x, 6.0), 1.4);\n" +
        "  gl_FragColor.a = max(hatchLine, 0.14);"
    );
  };
  mat.customProgramCacheKey = () => "dano-hatch";
  return mat;
}

function disposeObject(root) {
  if (!root) return;
  scene.remove(root);
  root.traverse((o) => {
    if (o.geometry) {
      // os desenhos reaproveitam o buffer de posições do modelo: tira o
      // atributo antes de descartar, senão o buffer do próprio modelo 3D
      // seria apagado da placa de vídeo junto
      if (o.geometry.userData.sharedPosition) o.geometry.deleteAttribute("position");
      o.geometry.dispose();
    }
    if (o.material) o.material.dispose();
  });
}

function disposeDrawing() {
  disposeObject(drawingRoot);
  drawingRoot = null;
}

// Monta o desenho de uma vista a partir da geometria do modelo: uma única
// passada pelos triângulos separa os elementos em categorias (elementos
// comuns, faixa superior/inferior na planta, danos por letra de FACE),
// cada uma com seu preenchimento + arestas. Nos cortes, preenche a seção
// cortada (stencil) e desenha o contorno dela.
function buildDrawing(def, layer, { ignoreIsolation = false, edgeAngle = 25 } = {}) {
  const pal = drawingPalette();
  const geom = currentModel.geometry;
  const posAttr = geom.getAttribute("position");
  const idAttr = geom.getAttribute("expressID");
  const index = geom.index ? geom.index.array : null;
  const triCount = index ? index.length / 3 : posAttr.count / 3;
  const vIndex = (k) => (index ? index[k] : k);
  const mw = currentModel.matrixWorld;

  const visible = drawableIds(def.excludeIds, ignoreIsolation);
  const faceOf = faceLetterById();
  const planes = def.planes;

  // Planta: elementos cuja base fica na metade de cima da altura visível
  // (tabuleiro, vigas, transversinas, travessas...) ficam transparentes,
  // com contorno forte; os de baixo (pilares, blocos, fundações) opacos.
  let upperIds = null;
  if (def.kind === "plan" && !def.opaque) {
    const boxes = getElementBoxes();
    let yMin = Infinity, yMax = -Infinity;
    visible.forEach((id) => {
      const b = boxes.get(id);
      if (!b) return;
      yMin = Math.min(yMin, b.min.y);
      yMax = Math.max(yMax, b.max.y);
    });
    const threshold = yMin + (yMax - yMin) * 0.5;
    upperIds = new Set();
    visible.forEach((id) => {
      const b = boxes.get(id);
      if (b && b.min.y >= threshold) upperIds.add(id);
    });
  }

  // categoria de cada elemento (calculada uma vez por id)
  const catKeys = [];
  const catIndexOf = new Map();
  const catOfId = new Map();
  const catFor = (id) => {
    let c = catOfId.get(id);
    if (c !== undefined) return c;
    let key = null;
    if (visible.has(id)) {
      const letter = faceOf.get(id);
      if (letter) key = "dano-" + letter;
      else if (upperIds) key = upperIds.has(id) ? "upper" : "lower";
      else key = "base";
    }
    if (key === null) c = -1;
    else {
      c = catIndexOf.get(key);
      if (c === undefined) { c = catKeys.length; catKeys.push(key); catIndexOf.set(key, c); }
    }
    catOfId.set(id, c);
    return c;
  };

  // duas passadas com arrays tipados (conta, depois preenche): bem menos
  // memória que arrays comuns em obras com milhões de triângulos
  const idArr = idAttr.array;
  const triCat = new Int16Array(triCount);
  const counts = [];
  let visibleTris = 0;
  for (let t = 0; t < triCount; t++) {
    const c = catFor(idArr[vIndex(t * 3)]);
    triCat[t] = c;
    if (c < 0) continue;
    counts[c] = (counts[c] || 0) + 1;
    visibleTris++;
  }
  const bucketArrays = catKeys.map((_, c) => new Uint32Array((counts[c] || 0) * 3));
  const fill = catKeys.map(() => 0);
  const wantAll = def.kind === "section";
  const allIdx = wantAll ? new Uint32Array(visibleTris * 3) : null;
  let allFill = 0;
  for (let t = 0; t < triCount; t++) {
    const c = triCat[t];
    if (c < 0) continue;
    const a = vIndex(t * 3), b = vIndex(t * 3 + 1), d = vIndex(t * 3 + 2);
    const arr = bucketArrays[c];
    let f = fill[c];
    arr[f] = a; arr[f + 1] = b; arr[f + 2] = d;
    fill[c] = f + 3;
    if (allIdx) { allIdx[allFill] = a; allIdx[allFill + 1] = b; allIdx[allFill + 2] = d; allFill += 3; }
  }
  const buckets = new Map();
  catKeys.forEach((key, c) => buckets.set(key, bucketArrays[c]));

  const root = new THREE.Group();
  const modelSpace = new THREE.Group();
  modelSpace.matrixAutoUpdate = false;
  modelSpace.matrix.copy(mw);
  root.add(modelSpace);

  const makeGeom = (indices) => {
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", posAttr);
    g.setIndex(new THREE.BufferAttribute(indices, 1));
    g.userData.sharedPosition = true;
    return g;
  };
  const addFillAndEdges = (indices, fillMat, edgeColor, opts = {}) => {
    const g = makeGeom(indices);
    const mesh = new THREE.Mesh(g, fillMat);
    mesh.renderOrder = opts.fillOrder || 3;
    modelSpace.add(mesh);
    const lines = new THREE.LineSegments(
      new THREE.EdgesGeometry(g, edgeAngle),
      new THREE.LineBasicMaterial({ color: edgeColor, clippingPlanes: planes })
    );
    lines.renderOrder = opts.edgeOrder || 4;
    modelSpace.add(lines);
  };
  const opaqueFill = (color) => new THREE.MeshBasicMaterial({
    color, clippingPlanes: planes,
    polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1,
  });

  buckets.forEach((indices, key) => {
    if (key.startsWith("dano-")) {
      const color = faceDisplayHex(key.slice(5));
      addFillAndEdges(indices, makeHatchMaterial(color, planes), color, { fillOrder: 6, edgeOrder: 7 });
    } else if (key === "upper") {
      const mat = new THREE.MeshBasicMaterial({
        color: pal.planLower, transparent: true, opacity: 0.22, depthWrite: false,
        side: THREE.DoubleSide, clippingPlanes: planes,
      });
      addFillAndEdges(indices, mat, pal.edgeStrong, { fillOrder: 5, edgeOrder: 5 });
    } else if (key === "lower") {
      addFillAndEdges(indices, opaqueFill(pal.planLower), pal.edge);
    } else {
      addFillAndEdges(indices, opaqueFill(pal.fill), def.kind === "plan" ? pal.edgeStrong : pal.edge);
    }
  });

  const vRight = viewRight(def.forward, def.up);
  const ext = makeExtents();
  if (def.kind === "section" && allIdx && allIdx.length) {
    const cutPlane = planes[0];
    const allGeom = makeGeom(allIdx);
    const stencilBase = {
      depthWrite: false, depthTest: false, colorWrite: false,
      stencilWrite: true, stencilFunc: THREE.AlwaysStencilFunc, clippingPlanes: [cutPlane],
    };
    const back = new THREE.MeshBasicMaterial({
      ...stencilBase, side: THREE.BackSide,
      stencilFail: THREE.IncrementWrapStencilOp, stencilZFail: THREE.IncrementWrapStencilOp, stencilZPass: THREE.IncrementWrapStencilOp,
    });
    const front = new THREE.MeshBasicMaterial({
      ...stencilBase, side: THREE.FrontSide,
      stencilFail: THREE.DecrementWrapStencilOp, stencilZFail: THREE.DecrementWrapStencilOp, stencilZPass: THREE.DecrementWrapStencilOp,
    });
    const backMesh = new THREE.Mesh(allGeom, back);
    const frontMesh = new THREE.Mesh(allGeom, front);
    backMesh.renderOrder = 1;
    frontMesh.renderOrder = 1;
    modelSpace.add(backMesh, frontMesh);

    // contorno da seção (interseção triângulo × plano) + caixa do conteúdo
    const segs = [];
    const p = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
    const d = [0, 0, 0];
    const towardCamera = def.forward.clone().multiplyScalar(-0.002);
    const farPlanes = planes.slice(1);
    for (let k = 0; k < allIdx.length; k += 3) {
      for (let j = 0; j < 3; j++) {
        p[j].fromBufferAttribute(posAttr, allIdx[k + j]).applyMatrix4(mw);
        d[j] = cutPlane.distanceToPoint(p[j]);
        if (!planes.some((pl) => pl.distanceToPoint(p[j]) < -1e-6)) expandExtents(ext, p[j], vRight, def.up, def.forward);
      }
      const pts = [];
      for (let j = 0; j < 3; j++) {
        const j2 = (j + 1) % 3;
        if ((d[j] > 0 && d[j2] < 0) || (d[j] < 0 && d[j2] > 0)) {
          pts.push(new THREE.Vector3().lerpVectors(p[j], p[j2], d[j] / (d[j] - d[j2])));
        } else if (d[j] === 0) {
          pts.push(p[j].clone());
        }
      }
      if (pts.length >= 2) {
        if (farPlanes.some((pl) => pl.distanceToPoint(pts[0]) < 0 && pl.distanceToPoint(pts[1]) < 0)) continue;
        expandExtents(ext, pts[0], vRight, def.up, def.forward);
        expandExtents(ext, pts[1], vRight, def.up, def.forward);
        segs.push(pts[0].add(towardCamera), pts[1].add(towardCamera));
      }
    }
    if (segs.length) {
      const cutLines = new THREE.LineSegments(
        new THREE.BufferGeometry().setFromPoints(segs),
        new THREE.LineBasicMaterial({ color: pal.cutEdge })
      );
      cutLines.renderOrder = 8;
      root.add(cutLines);
    }

    // tampa: só pinta onde o stencil ficou diferente de zero (material cortado)
    const capSize = (modelBox ? modelBox.getSize(new THREE.Vector3()).length() : 100) * 3;
    const cap = new THREE.Mesh(
      new THREE.PlaneGeometry(capSize, capSize),
      new THREE.MeshBasicMaterial({
        color: pal.cut,
        stencilWrite: true, stencilRef: 0, stencilFunc: THREE.NotEqualStencilFunc,
        stencilFail: THREE.ReplaceStencilOp, stencilZFail: THREE.ReplaceStencilOp, stencilZPass: THREE.ReplaceStencilOp,
      })
    );
    const center = modelBox ? modelBox.getCenter(new THREE.Vector3()) : new THREE.Vector3();
    cutPlane.projectPoint(center, cap.position);
    cap.lookAt(cap.position.clone().sub(def.forward));
    cap.renderOrder = 2;
    cap.onAfterRender = (r) => r.clearStencil();
    root.add(cap);
  } else {
    const v = new THREE.Vector3();
    for (let i = 0; i < posAttr.count; i++) {
      if (!visible.has(idArr[i])) continue;
      expandExtents(ext, v.fromBufferAttribute(posAttr, i).applyMatrix4(mw), vRight, def.up, def.forward);
    }
  }

  root.traverse((o) => o.layers.set(layer));
  return { root, ext: extentsEmpty(ext) && modelBox ? boxToExtents(modelBox, def.forward, def.up) : ext };
}

function rebuild2DView() {
  disposeDrawing();
  if (!view2D || !currentModel) return;
  const { root, ext } = buildDrawing(view2D, LAYER_2D);
  scene.add(root);
  drawingRoot = root;
  view2D.ext = ext;
}

const view2DBar = document.getElementById("view2d-bar");
const view2DTitle = document.getElementById("view2d-title");
const view2DFlip = document.getElementById("view2d-flip");
const view2DExit = document.getElementById("view2d-exit");
const hintTextEl = document.getElementById("hint-text");
const HINT_3D = hintTextEl ? hintTextEl.textContent : "";

// 20% da distância até o apoio/transição vizinho do lado de onde se olha
// (igual às linhas de corte do exemplo), entre 1,5 m e 8 m — longe o
// bastante pra que nada do corte encoste nos danos do apoio.
function apoioCutOffset(box, forward) {
  const c = box.getCenter(new THREE.Vector3()).dot(forward);
  let gap = Infinity;
  ["apoio", "transicao"].forEach((k) => {
    const m = viewGroups.get(k);
    if (!m) return;
    m.forEach((entry) => {
      const b = groupBox(entry);
      if (!b) return;
      const nc = b.getCenter(new THREE.Vector3()).dot(forward);
      if (nc < c - 0.5) gap = Math.min(gap, c - nc);
    });
  });
  if (!isFinite(gap) && bridgeRangeA) {
    const lo = forward.dot(bridgeDirection()) > 0 ? bridgeRangeA[0] : -bridgeRangeA[1];
    gap = c - lo;
  }
  if (!isFinite(gap)) gap = 15;
  return Math.min(Math.max(gap * 0.2, 1.5), 8);
}

// Monta a definição de uma vista a partir do pedido:
// { kind: "plan", variant: "planta"|"tabuleiro" }
// { kind: "side", side: "right"|"left" }
// { kind: "section", mode: "apoio"|"transicao"|"tramo"|"element"|"station", ids?, station?, label }
// { kind: "section", axis: "long", ids, label }   (corte longitudinal)
function buildViewDefinition(spec, flipped) {
  const A = bridgeDirection();
  const R = bridgeRightSide();
  if (spec.kind === "plan") {
    // de cima, sentido crescente da obra para a direita, lado esquerdo em
    // cima (com a obra ao longo do X do IFC, isso é o norte do Revit)
    const tab = spec.variant === "tabuleiro";
    return {
      kind: "plan", opaque: tab, title: tab ? "TABULEIRO" : "PLANTA",
      forward: new THREE.Vector3(0, -1, 0), up: R.clone().negate(), planes: [],
      excludeIds: planExcludedIds(spec.variant),
    };
  }
  if (spec.kind === "side") {
    const right = spec.side === "right";
    return {
      kind: "side", title: right ? "LATERAL DIREITA" : "LATERAL ESQUERDA",
      forward: right ? R.clone().negate() : R.clone(), up: WORLD_UP.clone(), planes: [],
      excludeIds: droneIds(),
    };
  }

  const eps = 0.05;
  const makePlanes = (forward, cutAt, farAt) => [
    new THREE.Plane(forward.clone(), -cutAt),
    new THREE.Plane(forward.clone().negate(), farAt),
  ];

  // ---- corte longitudinal (viga): plano paralelo ao eixo da obra
  if (spec.axis === "long") {
    const box = computeBoxForIds(currentModel, spec.ids);
    if (!box) return null;
    // por padrão olha a viga pelo lado de fora mais próximo
    let fromRight = modelBox
      ? box.getCenter(new THREE.Vector3()).dot(R) >= modelBox.getCenter(new THREE.Vector3()).dot(R)
      : true;
    if (flipped) fromRight = !fromRight;
    const forward = fromRight ? R.clone().negate() : R.clone();
    const rg = rangeAlongIds(spec.ids, forward);
    if (!rg) return null;
    let lo = rg[0];
    const hi = rg[1];
    danoBoxesNear(box, 0.6).forEach((b) => { lo = Math.min(lo, boxRangeAlong(b, forward)[0]); });
    return {
      kind: "section", axis: "long", title: "CORTE LONGITUDINAL — " + spec.label,
      forward, up: WORLD_UP.clone(), planes: makePlanes(forward, lo - 0.3, hi + eps),
      excludeIds: droneIds(),
      dirLabel: fromRight ? "LD" : "LE",
      dirTitle: fromRight ? "Vendo o lado direito — clique para ver o lado esquerdo" : "Vendo o lado esquerdo — clique para ver o lado direito",
      marker: { axis: "R", value: (lo - 0.3) * (forward.dot(R) > 0 ? 1 : -1), forward },
    };
  }

  // ---- cortes transversais
  let lookBackward = false;
  let box = null;
  if (spec.mode !== "station") {
    box = computeBoxForIds(currentModel, spec.ids);
    if (!box) return null;
    // transições: por padrão olha a partir do vão em direção à ponta (face
    // do encontro voltada para dentro, a que se inspeciona)
    if (spec.mode === "transicao" && modelBox) {
      lookBackward = box.getCenter(new THREE.Vector3()).dot(A) < modelBox.getCenter(new THREE.Vector3()).dot(A);
    }
  }
  if (flipped) lookBackward = !lookBackward;
  const forward = lookBackward ? A.clone().negate() : A.clone();

  let cutAt, farAt;
  if (spec.mode === "station") {
    const s = spec.station * (lookBackward ? -1 : 1);
    cutAt = s;
    farAt = s + 2.0;
  } else {
    const rg = rangeAlongIds(spec.ids, forward);
    if (!rg) return null;
    let lo = rg[0];
    const hi = rg[1];
    if (spec.mode === "tramo") {
      cutAt = (lo + hi) / 2;
      farAt = hi + eps;
    } else {
      danoBoxesNear(box, 0.6).forEach((b) => { lo = Math.min(lo, boxRangeAlong(b, forward)[0]); });
      const offset = spec.mode === "apoio" ? apoioCutOffset(box, forward) : 0.3;
      cutAt = lo - offset;
      farAt = hi + eps;
    }
  }
  const crescente = !lookBackward;
  return {
    kind: "section", axis: "trans", title: "CORTE — " + spec.label,
    forward, up: WORLD_UP.clone(), planes: makePlanes(forward, cutAt, farAt),
    excludeIds: droneIds(),
    dirLabel: crescente ? "Crescente" : "Decrescente",
    dirTitle: crescente ? "Olhando no sentido crescente — clique para o decrescente" : "Olhando no sentido decrescente — clique para o crescente",
    marker: { axis: "A", value: cutAt * (crescente ? 1 : -1), forward },
  };
}

function enter2DView(spec, { flipped = false } = {}) {
  if (!currentModel) return;
  const def = buildViewDefinition(spec, flipped);
  if (!def) return;

  // ferramentas que só fazem sentido no 3D
  if (explodeActive) setExplodeActive(false);
  if (sectionActive) toolSection.click();

  view2D = { ...def, spec, flipped };
  controls.enabled = false;
  highlightHover(null);
  HOVER_MATERIAL.clippingPlanes = def.planes;
  SELECT_MATERIAL.clippingPlanes = def.planes;
  if (selectedID !== null) highlightSelection(selectedID);

  rebuild2DView();
  setLegendsVisible(true);
  if (!extentsEmpty(view2D.ext)) fitOrthoToExtents(view2D.ext, def.forward, def.up);
  computeDanoLabels();

  view2DTitle.textContent = def.title;
  const hasDir = def.kind === "section";
  view2DFlip.classList.toggle("hidden", !hasDir);
  if (hasDir) {
    view2DFlip.textContent = def.dirLabel;
    view2DFlip.title = def.dirTitle;
  }
  view2DBar.classList.remove("hidden");
  if (hintTextEl) hintTextEl.textContent = "Arrastar: mover · Roda: zoom · Clique: propriedades";
  markActiveViewButton();
  syncMinimapToView();
}

function exit2DView() {
  if (!view2D) return;
  view2D = null;
  disposeDrawing();
  setLegendsVisible(false);
  clearDanoLabels();
  controls.enabled = true;
  HOVER_MATERIAL.clippingPlanes = null;
  SELECT_MATERIAL.clippingPlanes = null;
  view2DBar.classList.add("hidden");
  if (hintTextEl) hintTextEl.textContent = HINT_3D;
  updateGridColor();
  markActiveViewButton();
  syncMinimapToView();
}

// Redesenha mantendo o enquadramento (visibilidade/tema mudaram)
function refresh2DView() {
  if (!view2D) return;
  rebuild2DView();
  computeDanoLabels();
}

function onThemeChanged2D() {
  paperColor.setHex(drawingPalette().paper);
  if (currentModel) buildLegends();
  refresh2DView();
  invalidateMinimapPlan();
}

view2DExit.addEventListener("click", exit2DView);
view2DFlip.addEventListener("click", () => {
  if (view2D && view2D.kind === "section") enter2DView(view2D.spec, { flipped: !view2D.flipped });
});

function fit2DToBox(box) {
  if (!view2D || !box) return;
  fitOrthoToExtents(boxToExtents(box, view2D.forward, view2D.up), view2D.forward, view2D.up, 1.6);
}

function markActiveViewButton() {
  const key = view2D ? view2D.spec.key : null;
  viewsContent.querySelectorAll(".view-btn").forEach((b) => {
    b.classList.toggle("active", !!key && b.dataset.viewKey === key);
  });
}


/* ------------------------------------- legendas e códigos nas vistas 2D */
const legendFaces = document.getElementById("legend-faces");
const legendFacesList = document.getElementById("legend-faces-list");
const legendDanos = document.getElementById("legend-danos");
const legendDanosList = document.getElementById("legend-danos-list");
const danoLabelsEl = document.getElementById("dano-labels");
let danoLabels = [];   // { id, code, pos, el }

function hexCss(hex) {
  return "#" + hex.toString(16).padStart(6, "0");
}

// Faces: A a E sempre, F só se existir no modelo; com a cor e a hachura do desenho.
// Danos: catálogo de todos os danos do modelo — cada CODIGO aparece uma
// vez com seu NOME (o código sempre corresponde ao mesmo tipo de dano).
function buildLegends() {
  legendFacesList.innerHTML = "";
  // A a E sempre; a FACE F só se existir algum dano com ela no modelo
  const faceF = faceColorAssignments.has("F") && faceColorAssignments.get("F").size > 0;
  Object.keys(FACE_COLOR_HEX).filter((l) => l !== "F" || faceF).forEach((letter) => {
    const row = document.createElement("div");
    row.className = "legend-face";
    const sw = document.createElement("span");
    sw.className = "legend-swatch";
    const c = hexCss(faceDisplayHex(letter));
    sw.style.color = c;
    sw.style.background = "repeating-linear-gradient(90deg, " + c + " 0 1.5px, transparent 1.5px 5px)";
    row.appendChild(sw);
    row.appendChild(document.createTextNode("FACE " + letter));
    legendFacesList.appendChild(row);
  });

  const catalog = new Map();
  elementInfo.forEach((info) => {
    if (!info.isDano) return;
    const code = (info.codigo || "").toString().trim();
    if (!code || normalizeForMatch(code) === "null") return;
    if (!catalog.has(code)) catalog.set(code, (info.nome || "").toString().trim().toUpperCase());
    else if (!catalog.get(code) && info.nome) catalog.set(code, info.nome.toString().trim().toUpperCase());
  });
  legendDanosList.innerHTML = "";
  const codes = Array.from(catalog.keys()).sort(naturalCompare);
  if (!codes.length) {
    const empty = document.createElement("div");
    empty.className = "legend-empty";
    empty.textContent = "Nenhum dano cadastrado no modelo.";
    legendDanosList.appendChild(empty);
  }
  codes.forEach((code) => {
    const row = document.createElement("div");
    row.className = "legend-dano";
    const c = document.createElement("span");
    c.className = "legend-dano-code";
    c.textContent = code;
    const n = document.createElement("span");
    n.textContent = catalog.get(code) || "—";
    row.appendChild(c);
    row.appendChild(n);
    legendDanosList.appendChild(row);
  });
}

function setLegendsVisible(visible) {
  legendFaces.classList.toggle("hidden", !visible);
  legendDanos.classList.toggle("hidden", !visible);
}

// espaço que as legendas ocupam embaixo (o desenho é enquadrado acima)
function legendsReserve() {
  if (legendFaces.classList.contains("hidden")) return 0;
  return Math.max(40 + legendFaces.offsetHeight, 12 + legendDanos.offsetHeight) + 10;
}

function boxOutsidePlane(box, plane) {
  const v = new THREE.Vector3();
  for (let i = 0; i < 8; i++) {
    v.set(i & 1 ? box.max.x : box.min.x, i & 2 ? box.max.y : box.min.y, i & 4 ? box.max.z : box.min.z);
    if (plane.distanceToPoint(v) >= 0) return false;
  }
  return true;
}

// o dano aparece na vista? (raio da câmera até o centro dele: o primeiro
// elemento atingido, dentro da fatia, precisa ser o próprio dano)
function danoVisibleInView(id, center) {
  const ndc = center.clone().project(orthoCamera);
  raycaster.setFromCamera(new THREE.Vector2(ndc.x, ndc.y), orthoCamera);
  const planes = view2D.planes || [];
  let firstDist = null;
  for (const hit of raycaster.intersectObject(currentModel, false)) {
    if (hit.faceIndex === undefined) continue;
    if (planes.length && planes.some((pl) => pl.distanceToPoint(hit.point) < -1e-4)) continue;
    const hid = ifcManager.getExpressId(currentModel.geometry, hit.faceIndex);
    if (isElementHidden(hid) || (view2D.excludeIds && view2D.excludeIds.has(hid))) continue;
    if (firstDist === null) firstDist = hit.distance;
    if (hit.distance > firstDist + 0.06) return false;
    if (hid === id) return true;
  }
  return false;
}

// Código de cada dano desenhado no meio dele. Calculado ao montar a vista
// (a visibilidade só depende da direção da vista); a posição na tela é
// atualizada a cada pan/zoom, com tamanho fixo em pixels.
function computeDanoLabels() {
  danoLabelsEl.innerHTML = "";
  danoLabels = [];
  if (!view2D || !currentModel) return;
  const drawn = drawableIds(view2D.excludeIds, false);
  const boxes = getElementBoxes();
  const planes = view2D.planes || [];
  // na planta o tabuleiro é transparente: tudo que está desenhado aparece
  const checkOcclusion = !(view2D.kind === "plan" && !view2D.opaque);
  faceColorAssignments.forEach((set, letter) => set.forEach((id) => {
    if (!drawn.has(id)) return;
    const info = elementInfo.get(id);
    const code = info && info.codigo ? info.codigo.toString().trim() : "";
    if (!code || normalizeForMatch(code) === "null") return;
    const b = boxes.get(id);
    if (!b) return;
    if (planes.some((pl) => boxOutsidePlane(b, pl))) return;
    const center = b.getCenter(new THREE.Vector3());
    if (checkOcclusion && !danoVisibleInView(id, center)) return;
    const el = document.createElement("div");
    el.className = "dano-label";
    el.style.color = hexCss(faceDisplayHex(letter));
    const span = document.createElement("span");
    span.textContent = code;
    el.appendChild(span);
    danoLabelsEl.appendChild(el);
    danoLabels.push({ id, code, pos: center, el });
  }));
  positionDanoLabels();
}

function positionDanoLabels() {
  if (!danoLabels.length) return;
  orthoCamera.updateMatrixWorld();
  const w = viewport.clientWidth, h = viewport.clientHeight;
  const v = new THREE.Vector3();
  danoLabels.forEach((l) => {
    v.copy(l.pos).project(orthoCamera);
    const x = (v.x + 1) / 2 * w;
    const y = (1 - v.y) / 2 * h;
    const inside = x > -40 && x < w + 40 && y > -20 && y < h + 20;
    l.el.style.display = inside ? "" : "none";
    if (inside) l.el.style.transform = "translate(" + x.toFixed(1) + "px, " + y.toFixed(1) + "px) translate(-50%, -50%)";
  });
}

function clearDanoLabels() {
  danoLabelsEl.innerHTML = "";
  danoLabels = [];
}

// tudo que depende da câmera 2D (retângulo da mini planta, códigos)
function onOrthoCameraChanged() {
  updateMinimapFrame();
  positionDanoLabels();
}

/* --------------------------------------------------------- mini planta */
// Fica no topo do painel de Vistas. É desenhada pelo mesmo renderizador
// da cena (num canto do canvas principal, antes do quadro normal) e
// copiada para o canvas próprio — assim a geometria não é carregada duas
// vezes na placa de vídeo. Só redesenha quando algo muda.
const minimapEl = document.getElementById("minimap");
const minimapCanvas = document.getElementById("minimap-canvas");
const minimapCtx = minimapCanvas.getContext("2d");
const minimapToggle = document.getElementById("minimap-toggle");
const minimapHint = document.getElementById("minimap-hint");
const minimapModeBtns = Array.from(minimapEl.querySelectorAll(".minimap-modes button"));
const minimapLongBtn = minimapModeBtns.find((b) => b.dataset.mode === "long");
const MINIMAP_HINT_PLAN = "Clique para abrir um corte";
const MINIMAP_HINT_LONG = "Clique num tramo para dar zoom";

let minimapMode = "plan";      // "plan" | "long"
let minimapLongAvailable = false;
let minimapDirty = false;
let miniPlanCache = null;      // { root, def } da planta (reaproveitada)
let miniLongRoot = null;
let miniFrame = null;
let minimapTimer = null;

function setMinimapHint(text) {
  minimapHint.textContent = text || (minimapMode === "long" ? MINIMAP_HINT_LONG : MINIMAP_HINT_PLAN);
}

// zoom e deslocamento horizontal da mini planta (roda do mouse, arrastar
// e barra de rolagem). A base é o enquadramento da obra inteira.
let miniZoom = 1;
let miniPan = 0;          // deslocamento ao longo da horizontal da mini
let miniBase = null;      // { pos, right, halfW, contentW }

function fitMiniCamera() {
  if (!miniDef || extentsEmpty(miniDef.ext)) return;
  const w = minimapCanvas.clientWidth || 250;
  const h = minimapCanvas.clientHeight || 150;
  const halfH = placeOrthoCamera(miniCamera, miniDef.ext, miniDef.forward, miniDef.up, w / h, 1.08);
  const contentH = Math.max(miniDef.ext.uMax - miniDef.ext.uMin, 0.5);
  miniBase = {
    pos: miniCamera.position.clone(),
    right: viewRight(miniDef.forward, miniDef.up),
    halfW: halfH * (w / h),
    contentW: miniDef.ext.rMax - miniDef.ext.rMin,
    // zoom máximo: até a altura da obra preencher a mini (a altura inteira
    // fica sempre visível; daí em diante rola-se na horizontal)
    maxZoom: Math.max(1, (2 * halfH) / (contentH * 1.15)),
  };
  applyMiniView();
}

function miniMaxPan() {
  if (!miniBase) return 0;
  const visHalf = miniBase.halfW / miniZoom;
  return Math.max(0, miniBase.contentW / 2 + miniBase.contentW * 0.02 - visHalf);
}

function applyMiniView() {
  if (!miniBase) return;
  miniZoom = Math.min(Math.max(miniZoom, 1), miniBase.maxZoom);
  const maxPan = miniMaxPan();
  miniPan = Math.min(Math.max(miniPan, -maxPan), maxPan);
  miniCamera.zoom = miniZoom;
  miniCamera.position.copy(miniBase.pos).addScaledVector(miniBase.right, miniPan);
  miniCamera.updateProjectionMatrix();
  miniCamera.updateMatrixWorld();
  updateMinimapScrollbar();
  updateMinimapTramoTag();
  minimapDirty = true;
}

function resetMiniView() {
  miniZoom = 1;
  miniPan = 0;
}

// a planta muda quando a visibilidade ou o tema mudam
function invalidateMinimapPlan() {
  if (miniPlanCache) {
    disposeObject(miniPlanCache.root);
    miniPlanCache = null;
  }
  scheduleMinimap();
}

// junta várias chamadas seguidas (ocultar, restaurar, carregar...) numa só
function scheduleMinimap() {
  clearTimeout(minimapTimer);
  minimapTimer = setTimeout(rebuildMinimap, 30);
}

function rebuildMinimap() {
  clearTimeout(minimapTimer);
  if (miniPlanCache) scene.remove(miniPlanCache.root);
  disposeObject(miniLongRoot);
  miniLongRoot = null;
  if (!currentModel) {
    if (miniPlanCache) { disposeObject(miniPlanCache.root); miniPlanCache = null; }
    miniDef = null;
    minimapEl.classList.add("hidden");
    updateMinimapMarker();
    updateMinimapFrame();
    return;
  }
  minimapEl.classList.remove("hidden");

  if (minimapMode === "long" && minimapLongAvailable && view2D) {
    const { root, ext } = buildDrawing(view2D, LAYER_MINI, { edgeAngle: 35 });
    miniLongRoot = root;
    scene.add(root);
    miniDef = { kind: view2D.kind, forward: view2D.forward, up: view2D.up, ext };
  } else {
    if (!miniPlanCache) {
      const def = buildViewDefinition({ kind: "plan", variant: "planta" }, false);
      const { root, ext } = buildDrawing(def, LAYER_MINI, { ignoreIsolation: true, edgeAngle: 35 });
      def.ext = ext;
      miniPlanCache = { root, def };
    }
    scene.add(miniPlanCache.root);
    miniDef = miniPlanCache.def;
  }
  minimapModeBtns.forEach((b) => b.classList.toggle("active", b.dataset.mode === (miniLongRoot ? "long" : "plan")));
  updateTramoButtons();
  setMinimapHint();
  fitMiniCamera();
  updateMinimapMarker();
  updateMinimapFrame();
}

function setMinimapMode(mode) {
  const next = mode === "long" && minimapLongAvailable ? "long" : "plan";
  if (next === minimapMode && (next === "plan" || miniLongRoot)) return;
  minimapMode = next;
  resetMiniView();
  rebuildMinimap();
}

minimapModeBtns.forEach((b) => b.addEventListener("click", () => setMinimapMode(b.dataset.mode)));

// Na planta: marca do corte aberto (linha + setas no sentido da vista).
function updateMinimapMarker() {
  disposeObject(miniMarker);
  miniMarker = null;
  minimapDirty = true;
  if (miniLongRoot || !view2D || !view2D.marker || !miniDef || extentsEmpty(miniDef.ext)) return;
  const { axis, value, forward } = view2D.marker;
  const ext = miniDef.ext;
  // referencial da planta: direita = sentido da obra (A), cima = lado
  // esquerdo (−R), profundidade = para baixo
  const right = viewRight(miniDef.forward, miniDef.up);
  const up = miniDef.up;
  const toWorld = (r, u) => new THREE.Vector3()
    .addScaledVector(right, r).addScaledVector(up, u).addScaledVector(miniDef.forward, ext.fMin - 1);
  let p0, p1, lineDir;
  if (axis === "A") {
    const padU = (ext.uMax - ext.uMin) * 0.06;
    p0 = toWorld(value, ext.uMin - padU);
    p1 = toWorld(value, ext.uMax + padU);
  } else {
    const padR = (ext.rMax - ext.rMin) * 0.04;
    p0 = toWorld(ext.rMin - padR, -value);
    p1 = toWorld(ext.rMax + padR, -value);
  }
  lineDir = p1.clone().sub(p0);
  const len = lineDir.length();
  lineDir.normalize();
  const span = Math.max(ext.rMax - ext.rMin, ext.uMax - ext.uMin, 1);
  const thick = Math.max(span * 0.006, 0.05);
  const base = p0.clone().add(p1).multiplyScalar(0.5);

  const color = drawingPalette().marker;
  const group = new THREE.Group();
  const holder = new THREE.Group();
  const bar = new THREE.Mesh(new THREE.PlaneGeometry(len, thick), new THREE.MeshBasicMaterial({ color, depthTest: false, side: THREE.DoubleSide }));
  bar.rotation.x = -Math.PI / 2;
  holder.add(bar);
  holder.rotation.y = Math.atan2(-lineDir.z, lineDir.x);
  holder.position.copy(base);
  group.add(holder);

  const arrowSize = thick * 4;
  const fwd = new THREE.Vector3(forward.x, 0, forward.z).normalize();
  const side = new THREE.Vector3().crossVectors(fwd, WORLD_UP).normalize();
  [p0, p1].forEach((at) => {
    const g = new THREE.BufferGeometry().setFromPoints([
      at.clone().addScaledVector(fwd, arrowSize * 1.6),
      at.clone().addScaledVector(side, arrowSize),
      at.clone().addScaledVector(side, -arrowSize),
    ]);
    group.add(new THREE.Mesh(g, new THREE.MeshBasicMaterial({ color, depthTest: false, side: THREE.DoubleSide })));
  });

  group.traverse((o) => { o.layers.set(LAYER_MINI); o.renderOrder = 50; });
  scene.add(group);
  miniMarker = group;
}

// No modo longitudinal: retângulo da área que está aparecendo na vista
// principal (acompanha pan/zoom).
function updateMinimapFrame() {
  disposeObject(miniFrame);
  miniFrame = null;
  minimapDirty = true;
  if (!miniLongRoot || !view2D) return;
  orthoCamera.updateMatrixWorld();
  const pts = [[-1, -1], [1, -1], [1, 1], [-1, 1], [-1, -1]].map(([x, y]) => new THREE.Vector3(x, y, 0).unproject(orthoCamera));
  const line = new THREE.Line(
    new THREE.BufferGeometry().setFromPoints(pts),
    new THREE.LineBasicMaterial({ color: drawingPalette().marker, depthTest: false })
  );
  line.layers.set(LAYER_MINI);
  line.renderOrder = 60;
  scene.add(line);
  miniFrame = line;
}

function renderMinimapToCanvas() {
  minimapDirty = false;
  if (!miniDef || minimapEl.classList.contains("hidden") || minimapEl.classList.contains("collapsed")) return;
  const cssW = minimapCanvas.clientWidth;
  const cssH = minimapCanvas.clientHeight;
  if (!cssW || !cssH) return;
  const size = renderer.getSize(new THREE.Vector2());
  if (cssW > size.x || cssH > size.y) { minimapDirty = true; return; }
  const dpr = renderer.getPixelRatio();
  const pw = Math.round(cssW * dpr);
  const ph = Math.round(cssH * dpr);
  if (minimapCanvas.width !== pw || minimapCanvas.height !== ph) {
    minimapCanvas.width = pw;
    minimapCanvas.height = ph;
  }
  const prevBg = scene.background;
  scene.background = paperColor;
  renderer.setScissorTest(true);
  renderer.setViewport(0, 0, cssW, cssH);
  renderer.setScissor(0, 0, cssW, cssH);
  renderer.render(scene, miniCamera);
  minimapCtx.clearRect(0, 0, pw, ph);
  minimapCtx.drawImage(renderer.domElement, 0, renderer.domElement.height - ph, pw, ph, 0, 0, pw, ph);
  renderer.setScissorTest(false);
  renderer.setViewport(0, 0, size.x, size.y);
  scene.background = prevBg;
}

new ResizeObserver(() => { if (miniDef) fitMiniCamera(); }).observe(minimapCanvas);

function minimapNDC(clientX, clientY) {
  const r = minimapCanvas.getBoundingClientRect();
  pointerNDC.x = ((clientX - r.left) / r.width) * 2 - 1;
  pointerNDC.y = -((clientY - r.top) / r.height) * 2 + 1;
  return pointerNDC;
}

// Modo planta: o que está sob o cursor e qual corte abrir — transição >
// apoio > viga (longarina → longitudinal, transversina → transversal) >
// corte transversal naquela posição do tabuleiro.
let groupSpecById = new Map();
let lastMiniPickId = null;   // elemento escolhido na última busca da planta
function minimapPlanTarget(clientX, clientY) {
  lastMiniPickId = null;
  if (!currentModel || !miniDef || miniLongRoot) return null;
  // elementos finos (vigas) viram 1–2 px na mini planta: além do ponto
  // exato, testa alguns pixels em volta procurando transição/apoio/viga
  const offsets = [[0, 0], [3, 0], [-3, 0], [0, 3], [0, -3], [6, 0], [-6, 0], [0, 6], [0, -6]];
  let first = null;
  let best = null;
  for (let o = 0; o < offsets.length; o++) {
    raycaster.setFromCamera(minimapNDC(clientX + offsets[o][0], clientY + offsets[o][1]), miniCamera);
    const hits = raycaster.intersectObject(currentModel, false);
    for (const hit of hits) {
      if (hit.faceIndex === undefined) continue;
      const id = ifcManager.getExpressId(currentModel.geometry, hit.faceIndex);
      if (hiddenIds.has(id) || (miniDef.excludeIds && miniDef.excludeIds.has(id))) continue;
      if (o === 0 && !first) { first = hit.point; lastMiniPickId = id; }
      const g = groupSpecById.get(id);
      let rank = 9;
      if (g) rank = g.mode === "transicao" ? 0 : 1;
      else if (isVigaId(id)) rank = 2;
      if (rank < 9 && (!best || rank < best.rank)) best = { id, rank };
    }
    if (best && o === 0) break;  // o ponto exato já acertou algo útil
  }
  if (best) lastMiniPickId = best.id;
  if (best && best.rank <= 1) return groupSpecById.get(best.id);
  if (best && best.rank === 2) {
    const info = elementInfo.get(best.id) || {};
    const label = ((info.family || "viga").toUpperCase() + (info.codigo ? " " + info.codigo : "")).trim();
    if (isLongitudinal(best.id)) return { key: "long:" + best.id, kind: "section", axis: "long", ids: new Set([best.id]), label };
    return { key: "elem:" + best.id, kind: "section", mode: "element", ids: new Set([best.id]), label };
  }
  if (first) {
    const A = bridgeDirection();
    const s = first.dot(A);
    const start = bridgeRangeA ? bridgeRangeA[0] : 0;
    return { key: "station", kind: "section", mode: "station", station: s, label: "EST. " + (s - start).toFixed(2).replace(".", ",") + " m" };
  }
  return null;
}

// Modo longitudinal: qual tramo está sob o cursor (pela posição ao longo
// do eixo da obra). Devolve { label, lo, hi } no eixo do three.js.
function minimapTramoAt(clientX, clientY) {
  if (!miniLongRoot || !view2D) return null;
  miniCamera.updateMatrixWorld();
  const p = minimapNDC(clientX, clientY).clone();
  const A = bridgeDirection();
  const c = new THREE.Vector3(p.x, p.y, 0).unproject(miniCamera).dot(A);
  const tramos = viewGroups.get("tramo");
  let best = null;
  if (tramos) {
    tramos.forEach((entry) => {
      if (!entry._rangeA) entry._rangeA = rangeAlongIds(entry.ids, A);
      if (!entry._rangeA) return;
      const [lo, hi] = entry._rangeA;
      const inside = c >= lo && c <= hi;
      const dist = inside ? 0 : Math.min(Math.abs(c - lo), Math.abs(c - hi));
      const len = hi - lo;
      if (!best || dist < best.dist || (dist === best.dist && len < best.len)) {
        best = { dist, len, lo, hi, label: (entry.label + " " + entry.value).toUpperCase() };
      }
    });
  }
  if (best && best.dist < Math.max(best.len * 0.5, 1)) return best;
  // sem tramos no modelo: aproxima um trecho em volta do clique
  const ext = view2D.ext;
  if (extentsEmpty(ext)) return null;
  const half = (ext.rMax - ext.rMin) * 0.15;
  return { lo: c - half, hi: c + half, label: "TRECHO" };
}

// lo/hi estão no eixo da obra (A); nas vistas longitudinais o eixo A é a
// horizontal da tela, no sentido + ou − conforme o lado de onde se olha
function zoomMainToTramo(t) {
  if (!view2D || extentsEmpty(view2D.ext)) return;
  const ext = { ...view2D.ext };
  const pad = (t.hi - t.lo) * 0.03;
  const sgn = bridgeDirection().dot(viewRight(view2D.forward, view2D.up)) >= 0 ? 1 : -1;
  const a = (t.lo - pad) * sgn, b = (t.hi + pad) * sgn;
  ext.rMin = Math.min(a, b);
  ext.rMax = Math.max(a, b);
  fitOrthoToExtents(ext, view2D.forward, view2D.up, 1.04);
  setMinimapHint("Zoom: " + t.label);
  // mini planta com zoom: rola até o tramo escolhido
  if (miniBase && miniZoom > 1) {
    const mid = ((t.lo + t.hi) / 2) * bridgeDirection().dot(miniBase.right);
    const baseMid = miniBase.pos.dot(miniBase.right);
    miniPan = mid - baseMid;
    applyMiniView();
  }
  const list = tramosOnScreen();
  const idx = list.findIndex((x) => x.label === t.label);
  currentTramoIdx = idx >= 0 ? idx : null;
  updateTramoButtons();
}

minimapCanvas.addEventListener("click", (e) => {
  if (miniDragMoved) { miniDragMoved = false; return; }   // foi arrasto, não clique
  if (miniLongRoot) {
    const t = minimapTramoAt(e.clientX, e.clientY);
    if (t) zoomMainToTramo(t);
    return;
  }
  const spec = minimapPlanTarget(e.clientX, e.clientY);
  if (spec) enter2DView(spec);
});


// roda do mouse: zoom na mini planta, centrado no cursor
minimapCanvas.addEventListener("wheel", (e) => {
  if (!miniBase) return;
  e.preventDefault();
  const at = () => {
    const p = minimapNDC(e.clientX, e.clientY).clone();
    return new THREE.Vector3(p.x, p.y, 0).unproject(miniCamera).dot(miniBase.right);
  };
  const before = at();
  miniZoom *= Math.exp(-e.deltaY * 0.0015);
  applyMiniView();
  const after = at();
  miniPan += before - after;
  applyMiniView();
}, { passive: false });

// arrastar na mini planta rola na horizontal (um clique sem arrastar
// continua abrindo o corte / dando zoom no tramo)
let miniDrag = null;
let miniDragMoved = false;
minimapCanvas.addEventListener("pointerdown", (e) => {
  if (!miniBase) return;
  miniDrag = { x: e.clientX, pan: miniPan };
  miniDragMoved = false;
});
window.addEventListener("pointermove", (e) => {
  if (!miniDrag || !miniBase) return;
  const dx = e.clientX - miniDrag.x;
  if (Math.abs(dx) > 4) miniDragMoved = true;
  if (!miniDragMoved) return;
  const worldPerPx = (2 * miniBase.halfW / miniZoom) / (minimapCanvas.clientWidth || 1);
  miniPan = miniDrag.pan - dx * worldPerPx;
  applyMiniView();
});
window.addEventListener("pointerup", () => { miniDrag = null; });

// barra de rolagem
const minimapTrack = document.getElementById("minimap-track");
const minimapThumb = document.getElementById("minimap-thumb");
const minimapPrev = document.getElementById("minimap-prev");
const minimapNext = document.getElementById("minimap-next");

function scrollGeometry() {
  const visW = 2 * miniBase.halfW / miniZoom;
  const maxPan = miniMaxPan();
  const total = visW + 2 * maxPan;
  return { visW, maxPan, total };
}

function updateMinimapScrollbar() {
  if (!miniBase) return;
  const { visW, maxPan, total } = scrollGeometry();
  minimapThumb.style.width = (visW / total) * 100 + "%";
  minimapThumb.style.left = ((miniPan + maxPan) / total) * 100 + "%";
  minimapTrack.classList.toggle("disabled", maxPan <= 0);
}

let thumbDrag = null;
minimapThumb.addEventListener("pointerdown", (e) => {
  if (!miniBase) return;
  e.stopPropagation();
  thumbDrag = { x: e.clientX, pan: miniPan };
  minimapThumb.classList.add("dragging");
  minimapThumb.setPointerCapture(e.pointerId);
});
minimapThumb.addEventListener("pointermove", (e) => {
  if (!thumbDrag) return;
  const { total } = scrollGeometry();
  miniPan = thumbDrag.pan + ((e.clientX - thumbDrag.x) / minimapTrack.clientWidth) * total;
  applyMiniView();
});
minimapThumb.addEventListener("pointerup", () => { thumbDrag = null; minimapThumb.classList.remove("dragging"); });
minimapTrack.addEventListener("pointerdown", (e) => {
  if (!miniBase || e.target !== minimapTrack) return;
  // clique na trilha: centraliza a janela ali
  const { maxPan, total } = scrollGeometry();
  const frac = (e.clientX - minimapTrack.getBoundingClientRect().left) / minimapTrack.clientWidth;
  miniPan = frac * total - total / 2;
  miniPan = Math.min(Math.max(miniPan, -maxPan), maxPan);
  applyMiniView();
});

// tramos na ordem em que aparecem na tela (esquerda → direita)
let currentTramoIdx = null;
function tramosOnScreen() {
  const m = viewGroups.get("tramo");
  if (!m || !view2D) return [];
  const A = bridgeDirection();
  const sgn = A.dot(viewRight(view2D.forward, view2D.up)) >= 0 ? 1 : -1;
  const out = [];
  m.forEach((entry) => {
    if (!entry._rangeA) entry._rangeA = rangeAlongIds(entry.ids, A);
    if (!entry._rangeA) return;
    const [lo, hi] = entry._rangeA;
    out.push({ lo, hi, label: (entry.label + " " + entry.value).toUpperCase(), screen: ((lo + hi) / 2) * sgn });
  });
  out.sort((a, b) => a.screen - b.screen);
  return out;
}

function updateTramoButtons() {
  const list = miniLongRoot ? tramosOnScreen() : [];
  const show = list.length > 0;
  minimapPrev.classList.toggle("hidden", !show);
  minimapNext.classList.toggle("hidden", !show);
  if (!show) return;
  // os botões seguem a tela: ‹ vai para o tramo à esquerda, › para o da
  // direita. "Anterior/seguinte" depende de qual lado se está olhando.
  const crescenteToRight = bridgeDirection().dot(viewRight(view2D.forward, view2D.up)) >= 0;
  minimapPrev.title = crescenteToRight ? "Tramo anterior" : "Tramo seguinte";
  minimapNext.title = crescenteToRight ? "Tramo seguinte" : "Tramo anterior";
  minimapPrev.disabled = currentTramoIdx !== null && currentTramoIdx <= 0;
  minimapNext.disabled = currentTramoIdx !== null && currentTramoIdx >= list.length - 1;
}

function stepTramo(delta) {
  const list = tramosOnScreen();
  if (!list.length) return;
  let idx;
  if (currentTramoIdx === null) idx = delta > 0 ? 0 : list.length - 1;
  else idx = Math.min(Math.max(currentTramoIdx + delta, 0), list.length - 1);
  zoomMainToTramo(list[idx]);
}
minimapPrev.addEventListener("click", () => stepTramo(-1));
minimapNext.addEventListener("click", () => stepTramo(1));


// Etiquetas sobre a mini planta: no alto, o tramo que está no centro dela
// (quando há zoom); embaixo, o elemento sob o mouse.
const minimapTramoTag = document.getElementById("minimap-tramo");
const minimapElemTag = document.getElementById("minimap-elem");

function elementLabel(id) {
  const info = elementInfo.get(id);
  if (!info) return "";
  if (info.isDano) return (info.nome || "DANO").toUpperCase();
  const fam = (info.family || "").toUpperCase();
  return (fam + (info.codigo ? " " + info.codigo : "")).trim() || info.name;
}

function updateMinimapTramoTag() {
  if (!miniBase || miniZoom <= 1.01 || !miniDef) { minimapTramoTag.classList.add("hidden"); return; }
  const tramos = viewGroups.get("tramo");
  if (!tramos) { minimapTramoTag.classList.add("hidden"); return; }
  miniCamera.updateMatrixWorld();
  const A = bridgeDirection();
  const c = new THREE.Vector3(0, 0, 0).unproject(miniCamera).dot(A);
  let best = null;
  tramos.forEach((entry) => {
    if (!entry._rangeA) entry._rangeA = rangeAlongIds(entry.ids, A);
    if (!entry._rangeA) return;
    const [lo, hi] = entry._rangeA;
    if (c < lo || c > hi) return;
    if (!best || hi - lo < best.len) best = { len: hi - lo, label: (entry.label + " " + entry.value).toUpperCase() };
  });
  minimapTramoTag.textContent = best ? best.label : "";
  minimapTramoTag.classList.toggle("hidden", !best);
}

// elemento sob o mouse no modo longitudinal (ignora o que está fora da fatia)
function minimapLongElementAt(clientX, clientY) {
  if (!miniLongRoot || !view2D) return null;
  raycaster.setFromCamera(minimapNDC(clientX, clientY), miniCamera);
  const planes = view2D.planes || [];
  for (const hit of raycaster.intersectObject(currentModel, false)) {
    if (hit.faceIndex === undefined) continue;
    if (planes.some((pl) => pl.distanceToPoint(hit.point) < -1e-4)) continue;
    const id = ifcManager.getExpressId(currentModel.geometry, hit.faceIndex);
    if (isElementHidden(id) || (view2D.excludeIds && view2D.excludeIds.has(id))) continue;
    return id;
  }
  return null;
}

function setMinimapElemTag(id) {
  const label = id !== null && id !== undefined ? elementLabel(id) : "";
  minimapElemTag.textContent = label;
  minimapElemTag.classList.toggle("hidden", !label);
}

let miniHoverPending = false;
minimapCanvas.addEventListener("pointermove", (e) => {
  if (miniHoverPending) return;
  miniHoverPending = true;
  requestAnimationFrame(() => {
    miniHoverPending = false;
    if (miniLongRoot) {
      const t = minimapTramoAt(e.clientX, e.clientY);
      setMinimapHint(t ? "Zoom: " + t.label : null);
      setMinimapElemTag(minimapLongElementAt(e.clientX, e.clientY));
      return;
    }
    const spec = minimapPlanTarget(e.clientX, e.clientY);
    setMinimapHint(spec ? "Abrir: " + (spec.axis === "long" ? "corte longitudinal — " : "corte — ") + spec.label : null);
    setMinimapElemTag(lastMiniPickId);
  });
});
minimapCanvas.addEventListener("pointerleave", () => { setMinimapHint(); setMinimapElemTag(null); });

minimapToggle.addEventListener("click", () => {
  const collapsed = minimapEl.classList.toggle("collapsed");
  minimapToggle.textContent = collapsed ? "+" : "–";
  minimapDirty = true;
});

// chamado ao entrar/sair de uma vista 2D: em cortes longitudinais e
// laterais a mini planta oferece (e já abre) o modo longitudinal
function syncMinimapToView() {
  const longKind = !!view2D && ((view2D.kind === "section" && view2D.axis === "long") || view2D.kind === "side");
  minimapLongAvailable = longKind;
  minimapLongBtn.classList.toggle("hidden", !longKind);
  if (longKind) minimapLongBtn.textContent = view2D.kind === "side" ? "Lateral" : "Longitudinal";
  const prevKey = syncMinimapToView.lastKey;
  const key = view2D ? (view2D.kind + ":" + (view2D.axis || "") + ":" + (view2D.spec && view2D.spec.key)) : "3d";
  if (key !== prevKey) resetMiniView();
  syncMinimapToView.lastKey = key;
  minimapMode = longKind ? "long" : "plan";
  currentTramoIdx = null;
  rebuildMinimap();
}

function naturalCompare(a, b) {
  return a.localeCompare(b, "pt-BR", { numeric: true, sensitivity: "base" });
}

// Monta os botões do painel "Vistas": planta/tabuleiro/laterais sempre;
// cortes por Transição/Apoio/Tramo a partir dos campos do bloco Texto
// (populados em applyFaceColorCoding).
function buildViewButtonsUI() {
  viewsContent.innerHTML = "";
  groupSpecById = new Map();

  if (!currentModel) {
    viewsEmpty.classList.remove("hidden");
    viewsContent.classList.add("hidden");
    return;
  }
  viewsEmpty.classList.add("hidden");
  viewsContent.classList.remove("hidden");

  const addGroup = (title, items) => {
    const groupEl = document.createElement("div");
    groupEl.className = "view-group";
    const titleEl = document.createElement("div");
    titleEl.className = "view-group-title";
    titleEl.textContent = title;
    groupEl.appendChild(titleEl);
    items.forEach(({ label, spec }) => {
      const btn = document.createElement("button");
      btn.className = "view-btn";
      btn.textContent = label;
      btn.dataset.viewKey = spec.key;
      btn.addEventListener("click", () => enter2DView(spec));
      groupEl.appendChild(btn);
    });
    viewsContent.appendChild(groupEl);
  };

  addGroup("Planta e laterais", [
    { label: "PLANTA", spec: { key: "plan", kind: "plan", variant: "planta" } },
    { label: "TABULEIRO", spec: { key: "tabuleiro", kind: "plan", variant: "tabuleiro" } },
    { label: "LATERAL DIREITA", spec: { key: "side-right", kind: "side", side: "right" } },
    { label: "LATERAL ESQUERDA", spec: { key: "side-left", kind: "side", side: "left" } },
  ]);

  const sectionGroups = [
    { key: "transicao", title: "Cortes — Transições" },
    { key: "apoio", title: "Cortes — Apoios" },
    { key: "tramo", title: "Cortes — Tramos" },
  ];
  sectionGroups.forEach(({ key, title }) => {
    const valueMap = viewGroups.get(key);
    if (!valueMap || !valueMap.size) return;
    const entries = Array.from(valueMap.values()).sort((a, b) => naturalCompare(a.value, b.value));
    addGroup(title, entries.map((entry) => {
      const label = (entry.label + " " + entry.value).toUpperCase();
      const spec = { key: key + ":" + normalizeForMatch(entry.value), kind: "section", mode: key, label, ids: entry.ids };
      if (key !== "tramo") entry.ids.forEach((id) => { if (!groupSpecById.has(id)) groupSpecById.set(id, spec); });
      return { label, spec };
    }));
  });

  markActiveViewButton();
}

toolHome.addEventListener("click", () => {
  exit2DView();
  if (modelBox) fitCameraToBox(modelBox);
});

/* =====================================================================
   Órbita / Pan (alternância do botão esquerdo)
   ===================================================================== */
let panModeActive = false;
toolPan.addEventListener("click", () => {
  panModeActive = !panModeActive;
  controls.mouseButtons.LEFT = panModeActive ? THREE.MOUSE.PAN : THREE.MOUSE.ROTATE;
  toolPan.classList.toggle("active", panModeActive);
  toolPan.title = panModeActive ? "Modo pan ativo (clique para voltar à órbita)" : "Alternar órbita / pan (botão esquerdo)";
});

/* =====================================================================
   Wireframe
   ===================================================================== */
let wireframeActive = false;
toolWireframe.addEventListener("click", () => {
  if (!currentModel) return;
  exit2DView();
  wireframeActive = !wireframeActive;
  toolWireframe.classList.toggle("active", wireframeActive);
  const materials = Array.isArray(currentModel.material) ? currentModel.material : [currentModel.material];
  materials.forEach((m) => { if (m) m.wireframe = wireframeActive; });
});

/* =====================================================================
   Plano de corte (seção)
   ===================================================================== */
let sectionActive = false;
let sectionAxis = "y";
const clipPlane = new THREE.Plane(new THREE.Vector3(0, 0, -1), 0);
let sectionFlipped = false;

function axisVector(axis) {
  if (axis === "x") return new THREE.Vector3(1, 0, 0);
  if (axis === "y") return new THREE.Vector3(0, 1, 0);
  return new THREE.Vector3(0, 0, 1);
}

function updateClipPlaneFromSlider() {
  if (!modelBox) return;
  const axisIdx = sectionAxis === "x" ? "x" : sectionAxis === "y" ? "y" : "z";
  const min = modelBox.min[axisIdx];
  const max = modelBox.max[axisIdx];
  const t = Number(sectionSlider.value) / 100;
  const worldPos = min + (max - min) * t;

  const normal = axisVector(sectionAxis).multiplyScalar(sectionFlipped ? 1 : -1);
  clipPlane.normal.copy(normal);
  clipPlane.constant = sectionFlipped ? -worldPos : worldPos;
}

function applyClipping() {
  const planes = sectionActive ? [clipPlane] : [];
  // sempre ligado: as vistas 2D usam planos de corte próprios
  renderer.localClippingEnabled = true;
  if (currentModel) {
    const materials = Array.isArray(currentModel.material) ? currentModel.material : [currentModel.material];
    materials.forEach((m) => { if (m) { m.clippingPlanes = planes; m.clipShadows = true; } });
  }
}

toolSection.addEventListener("click", () => {
  if (!sectionActive) exit2DView();
  sectionActive = !sectionActive;
  toolSection.classList.toggle("active", sectionActive);
  sectionPanel.classList.toggle("hidden", !sectionActive);
  if (sectionActive) updateClipPlaneFromSlider();
  applyClipping();
});

axisButtons.forEach((btn) => {
  btn.addEventListener("click", () => {
    axisButtons.forEach((b) => b.classList.remove("active"));
    btn.classList.add("active");
    sectionAxis = btn.dataset.axis;
    updateClipPlaneFromSlider();
    applyClipping();
  });
});

sectionSlider.addEventListener("input", () => {
  updateClipPlaneFromSlider();
  applyClipping();
});

sectionFlipBtn.addEventListener("click", () => {
  sectionFlipped = !sectionFlipped;
  updateClipPlaneFromSlider();
  applyClipping();
});

/* =====================================================================
   Explodir por pavimento
   ===================================================================== */
let explodeActive = false;
let explodeGroups = null; // [{ id, name, ids, mesh, baseOffset }]

async function computeExplodeGroups() {
  if (currentModelID === null) return [];
  const structure = await ifcManager.getSpatialStructure(currentModelID, false);
  const containerTypes = new Set(["IFCPROJECT", "IFCSITE", "IFCBUILDING", "IFCBUILDINGSTOREY", "IFCSPACE"]);
  const buckets = new Map();

  function walk(node, storeyKey) {
    let key = storeyKey;
    if (node.type === "IFCBUILDINGSTOREY") {
      key = node.expressID;
      if (!buckets.has(key)) buckets.set(key, { id: node.expressID, name: null, ids: [] });
    }
    if (!containerTypes.has(node.type)) {
      const bucketKey = key === null ? "none" : key;
      if (!buckets.has(bucketKey)) buckets.set(bucketKey, { id: null, name: "Sem pavimento", ids: [] });
      buckets.get(bucketKey).ids.push(node.expressID);
    }
    (node.children || []).forEach((c) => walk(c, key));
  }
  walk(structure, null);

  const groups = Array.from(buckets.values()).filter((g) => g.ids.length > 0);
  for (const g of groups) {
    if (g.id !== null) {
      try {
        const props = await ifcManager.getItemProperties(currentModelID, g.id, false);
        g.name = ifcValueToString(props && props.Name) || ("Pavimento " + g.id);
      } catch (e) {
        g.name = "Pavimento " + g.id;
      }
    }
  }
  return groups;
}

function clearExplodeSubsets() {
  if (explodeGroups) {
    explodeGroups.forEach((g) => {
      try { ifcManager.removeSubset(currentModelID, undefined, "explode-" + g.id); } catch (e) {}
    });
  }
  explodeGroups = null;
  if (currentModel) currentModel.visible = true;
}

async function setExplodeActive(active) {
  explodeActive = active;
  toolExplode.classList.toggle("active", explodeActive);
  explodePanel.classList.toggle("hidden", !explodeActive);

  if (!currentModel) return;

  if (active) {
    // explodir e isolar/ocultar não se combinam neste visualizador
    hiddenIds.clear();
    isolatedId = null;
    topoVisible = true;
    updateTopoToggleUI();
    try { ifcManager.removeSubset(currentModelID, undefined, "visible-filtered"); } catch (e) {}

    explodeSlider.value = "0";
    const groups = await computeExplodeGroups();
    if (groups.length <= 1) {
      showToast("Não há pavimentos suficientes para explodir este modelo.");
      explodeActive = false;
      toolExplode.classList.remove("active");
      explodePanel.classList.add("hidden");
      return;
    }
    groups.forEach((g) => {
      const box = computeBoxForIds(currentModel, new Set(g.ids));
      g.centerY = box ? (box.min.y + box.max.y) / 2 : 0;
    });
    groups.sort((a, b) => a.centerY - b.centerY);

    currentModel.visible = false;
    groups.forEach((g, idx) => {
      const mesh = ifcManager.createSubset({
        modelID: currentModelID,
        ids: g.ids.filter((id) => !vazioIds.has(id)),
        removePrevious: true,
        customID: "explode-" + g.id,
        scene,
      });
      alignSubsetToModel(mesh);
      g.mesh = mesh;
      g.baseY = mesh.position.y;
      g.order = idx;
    });
    explodeGroups = groups;
  } else {
    clearExplodeSubsets();
  }
  applyExplodeOffset();
}

function applyExplodeOffset() {
  if (!explodeActive || !explodeGroups || !modelBox) return;
  const modelHeight = Math.max(modelBox.max.y - modelBox.min.y, 1);
  const gap = modelHeight * 0.6 * (Number(explodeSlider.value) / 100);
  const mid = (explodeGroups.length - 1) / 2;
  explodeGroups.forEach((g) => {
    g.mesh.position.y = g.baseY + (g.order - mid) * gap;
  });
}

toolExplode.addEventListener("click", () => {
  if (!explodeActive) exit2DView();
  setExplodeActive(!explodeActive);
});
explodeSlider.addEventListener("input", applyExplodeOffset);

/* =====================================================================
   Medição de distância
   ===================================================================== */
let measureActive = false;
const measurePoints = [];
let measureHelperGroup = null;

function clearMeasureHelpers() {
  if (measureHelperGroup) {
    scene.remove(measureHelperGroup);
    measureHelperGroup.traverse((o) => {
      if (o.geometry) o.geometry.dispose();
      if (o.material) o.material.dispose();
    });
    measureHelperGroup = null;
  }
}

function updateMeasureBadge() {
  if (!measureActive) {
    measureBadge.classList.add("hidden");
    return;
  }
  measureBadge.classList.remove("hidden");
  if (measurePoints.length === 0) {
    measureBadge.innerHTML = "Clique em dois pontos do modelo para medir a distância.";
  } else if (measurePoints.length === 1) {
    measureBadge.innerHTML = "Clique no segundo ponto…";
  } else {
    const d = measurePoints[0].distanceTo(measurePoints[1]);
    measureBadge.innerHTML = "Distância: <strong>" + d.toFixed(2) + " m</strong> &nbsp;·&nbsp; clique para medir novamente";
  }
}

function addMeasurePoint(point) {
  if (measurePoints.length >= 2) {
    measurePoints.length = 0;
    clearMeasureHelpers();
  }
  measurePoints.push(point.clone());

  if (!measureHelperGroup) {
    measureHelperGroup = new THREE.Group();
    scene.add(measureHelperGroup);
  }
  const markerGeom = new THREE.SphereGeometry(Math.max(modelBox ? modelBox.getSize(new THREE.Vector3()).length() * 0.004 : 0.05, 0.01), 12, 12);
  const markerMat = new THREE.MeshBasicMaterial({ color: 0xff7a00, depthTest: false });
  const marker = new THREE.Mesh(markerGeom, markerMat);
  marker.position.copy(point);
  marker.renderOrder = 999;
  marker.layers.enable(LAYER_2D);
  measureHelperGroup.add(marker);

  if (measurePoints.length === 2) {
    const lineGeom = new THREE.BufferGeometry().setFromPoints(measurePoints);
    const lineMat = new THREE.LineBasicMaterial({ color: 0xff7a00, depthTest: false });
    const line = new THREE.Line(lineGeom, lineMat);
    line.renderOrder = 999;
    line.layers.enable(LAYER_2D);
    measureHelperGroup.add(line);
  }
  updateMeasureBadge();
}

function setMeasureActive(active) {
  measureActive = active;
  toolMeasure.classList.toggle("active", measureActive);
  measurePoints.length = 0;
  clearMeasureHelpers();
  updateMeasureBadge();
}

toolMeasure.addEventListener("click", () => setMeasureActive(!measureActive));

toolTopo.addEventListener("click", () => setTopoVisible(!topoVisible));

/* =====================================================================
   Seleção / hover (raycasting)
   ===================================================================== */
const raycaster = new THREE.Raycaster();
const pointerNDC = new THREE.Vector2();
let selectedID = null;
let hoveredID = null;
const hiddenIds = new Set();
let isolatedId = null;

// Verdadeiro se o elemento não está sendo renderizado no momento (oculto
// pelo botão "Ocultar", pelas categorias ocultas por padrão, ou por estar
// fora do isolamento atual) — usado para impedir hover/seleção (no 3D e na
// árvore) de elementos que não aparecem na cena.
function isElementHidden(id) {
  // nós da árvore espacial (projeto, terreno, edificação, pavimento) não
  // são geometria própria — não entram em allElementIds — e continuam
  // sempre selecionáveis (apenas mostram suas propriedades).
  if (!allElementIds.has(id)) return false;
  if (isolatedId !== null) return id !== isolatedId;
  return hiddenIds.has(id);
}

const HOVER_COLOR = new THREE.Color(0x3ea6f2);
const SELECT_COLOR = new THREE.Color(0xff7a00);

// O web-ifc-three identifica cada subconjunto (subset) por
// modelID + material.uuid + customID. Por isso o MESMO objeto de
// material precisa ser reaproveitado em toda chamada de hover/seleção —
// caso contrário cada clique/hover cria um subset novo e permanente,
// nunca substituído nem removido (os destaques ficam acumulando).
const HOVER_MATERIAL = new THREE.MeshBasicMaterial({
  color: HOVER_COLOR, transparent: true, opacity: 0.45, depthTest: true,
  polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4,
});
const SELECT_MATERIAL = new THREE.MeshBasicMaterial({
  color: SELECT_COLOR, transparent: true, opacity: 0.55, depthTest: true,
  polygonOffset: true, polygonOffsetFactor: -6, polygonOffsetUnits: -6,
});

// Cor fixa por letra do parâmetro "FACE" (elementos de família
// RT_DANO/RT_DANOS). Usa polygonOffset mais fraco que hover/seleção pra
// que o destaque de hover/clique continue aparecendo por cima da cor.
const FACE_COLOR_HEX = {
  A: 0xe53935, // vermelho
  B: 0x1e88e5, // azul
  C: 0x43a047, // verde
  D: 0x8e24aa, // violeta
  E: 0x111111, // preto
  F: 0xfb8c00, // laranja
};
// cor usada nas vistas 2D, na legenda e nos códigos: no tema escuro a
// FACE E (preta) vira cinza claro, senão some no fundo escuro
function faceDisplayHex(letter) {
  const dark = document.documentElement.getAttribute("data-theme") === "dark";
  return dark && letter === "E" ? 0xcfcfcf : FACE_COLOR_HEX[letter];
}
const FACE_COLOR_MATERIALS = {};
Object.keys(FACE_COLOR_HEX).forEach((letter) => {
  FACE_COLOR_MATERIALS[letter] = new THREE.MeshBasicMaterial({
    color: FACE_COLOR_HEX[letter],
    transparent: false,
    depthTest: true,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
  });
});

function pickAt(clientX, clientY) {
  if (!currentModel) return null;
  const rect = canvas.getBoundingClientRect();
  pointerNDC.x = ((clientX - rect.left) / rect.width) * 2 - 1;
  pointerNDC.y = -((clientY - rect.top) / rect.height) * 2 + 1;
  raycaster.setFromCamera(pointerNDC, view2D ? orthoCamera : camera);
  // currentModel é a malha única com TODA a geometria (mesmo a de elementos
  // ocultos — eles só deixam de ser desenhados via o subset "visible-filtered"
  // e model.visible=false, o que não afeta o raycast). Por isso não basta
  // pegar o primeiro acerto: percorremos os acertos em ordem de distância e
  // ignoramos os que caem em elemento oculto, pra achar o que está atrás dele.
  const hits = raycaster.intersectObject(currentModel, false);
  const planes = view2D ? view2D.planes : [];
  let first = null;
  for (const hit of hits) {
    if (hit.faceIndex === undefined) continue;
    // nas vistas de corte, ignora o que foi cortado fora da fatia
    if (planes.length && planes.some((pl) => pl.distanceToPoint(hit.point) < -1e-4)) continue;
    const expressID = ifcManager.getExpressId(currentModel.geometry, hit.faceIndex);
    if (isElementHidden(expressID)) continue;
    if (view2D && view2D.excludeIds && view2D.excludeIds.has(expressID)) continue;
    const result = { expressID, point: hit.point };
    // na planta o tabuleiro fica transparente por cima de tudo: um dano
    // visível por baixo dele tem prioridade no clique
    if (view2D && view2D.kind === "plan") {
      if (!first) first = result;
      if (faceLetterById().has(expressID)) return result;
      continue;
    }
    return result;
  }
  return first;
}

function highlightHover(id) {
  if (id !== null && isElementHidden(id)) id = null;
  if (hoveredID === id) return;
  hoveredID = id;
  if (id === null) {
    try { ifcManager.removeSubset(currentModelID, HOVER_MATERIAL, "hover"); } catch (e) {}
    return;
  }
  const mesh = ifcManager.createSubset({
    modelID: currentModelID,
    ids: [id],
    removePrevious: true,
    customID: "hover",
    scene,
    material: HOVER_MATERIAL,
  });
  alignSubsetToModel(mesh);
  if (mesh) mesh.layers.enable(LAYER_2D);
}

function highlightSelection(id) {
  selectedID = id;
  if (id === null) {
    try { ifcManager.removeSubset(currentModelID, SELECT_MATERIAL, "selection"); } catch (e) {}
    return;
  }
  const mesh = ifcManager.createSubset({
    modelID: currentModelID,
    ids: [id],
    removePrevious: true,
    customID: "selection",
    scene,
    material: SELECT_MATERIAL,
  });
  alignSubsetToModel(mesh);
  if (mesh) mesh.layers.enable(LAYER_2D);
}

async function selectElement(id, { focus = false } = {}) {
  if (id !== null && isElementHidden(id)) return;
  highlightSelection(id);
  await showProperties(id);
  highlightTreeSelection(id);
  if (focus && currentModel) {
    const box = computeBoxForIds(currentModel, new Set([id]));
    if (box && view2D) fit2DToBox(box);
    else if (box) fitCameraToBox(box, 2.2);
  }
}

function clearSelection() {
  highlightSelection(null);
  showPropertiesEmpty();
  highlightTreeSelection(null);
}

/* --- interação do ponteiro: distingue clique de arraste (órbita) --- */
let pointerDownPos = null;
let pointerDownTime = 0;

canvas.addEventListener("pointerdown", (e) => {
  pointerDownPos = { x: e.clientX, y: e.clientY };
  pointerDownTime = performance.now();
});

canvas.addEventListener("pointerup", (e) => {
  if (!pointerDownPos) return;
  const dx = e.clientX - pointerDownPos.x;
  const dy = e.clientY - pointerDownPos.y;
  const dist = Math.sqrt(dx * dx + dy * dy);
  const elapsed = performance.now() - pointerDownTime;
  pointerDownPos = null;
  if (dist > 5 || elapsed > 700) return; // foi um arraste (órbita/pan), não um clique

  const hit = pickAt(e.clientX, e.clientY);

  if (measureActive) {
    if (hit) addMeasurePoint(hit.point);
    return;
  }

  if (hit) selectElement(hit.expressID);
  else clearSelection();
});

canvas.addEventListener("dblclick", (e) => {
  const hit = pickAt(e.clientX, e.clientY);
  if (hit) selectElement(hit.expressID, { focus: true });
});

let hoverPending = false;
canvas.addEventListener("pointermove", (e) => {
  if (measureActive || hoverPending) return;
  hoverPending = true;
  requestAnimationFrame(() => {
    hoverPending = false;
    const hit = pickAt(e.clientX, e.clientY);
    highlightHover(hit ? hit.expressID : null);
    canvas.style.cursor = hit ? "pointer" : "default";
  });
});

canvas.addEventListener("pointerleave", () => highlightHover(null));

/* =====================================================================
   Painel de propriedades
   ===================================================================== */
function ifcValueToString(v) {
  if (v === null || v === undefined) return null;
  if (typeof v === "object") {
    if ("value" in v) return v.value === null || v.value === undefined ? null : String(v.value);
    return null;
  }
  return String(v);
}

// Arredonda valores numéricos (medidas como altura, comprimento, volume
// etc.) para 2 casas decimais. Só mexe em strings que são um número puro
// com ponto decimal (ex.: "6.499999999999999" → "6.50"); valores já
// formatados como texto (com unidade, vírgula decimal, ou sem casas
// decimais, como um código) ficam como estão.
function formatNumericValue(value) {
  if (value === null || value === undefined) return value;
  const str = String(value).trim();
  // reconhece números no formato IFC/STEP (ponto decimal, opcionalmente
  // com expoente, ex.: "6.499999999999999", "10.", "1.5E+02") — não mexe
  // em textos já formatados com vírgula (padrão brasileiro) nem em
  // valores sem ponto decimal (códigos, IDs).
  if (/^-?\d+\.\d*(?:[eE][+-]?\d+)?$/.test(str)) {
    const num = parseFloat(str);
    if (!Number.isNaN(num)) return num.toFixed(2);
  }
  return value;
}

// Campos removidos e campos promovidos ao topo especificamente para
// elementos de Danos (RT_DANO/RT_DANOS), no bloco "Texto" e "Cotas".
const DANO_REMOVED_FIELDS = {
  cotas: new Set(["raio"]),
  texto: new Set(["extensao relativa dano"]),
};
const DANO_TOP_FIELDS_TEXTO = ["nome", "hospedeiro", "codigo hospedeiro"];

function processRowsForGroup(psetNameNormalized, rows, isDanoElement) {
  if (!isDanoElement) return rows;
  const removed = DANO_REMOVED_FIELDS[psetNameNormalized];
  let result = removed ? rows.filter(([key]) => !removed.has(normalizeForMatch(key))) : rows;

  if (psetNameNormalized === "texto") {
    const top = [];
    const rest = [];
    result.forEach((row) => {
      const norm = normalizeForMatch(row[0]);
      if (DANO_TOP_FIELDS_TEXTO.includes(norm)) top.push(row);
      else rest.push(row);
    });
    top.sort((a, b) => DANO_TOP_FIELDS_TEXTO.indexOf(normalizeForMatch(a[0])) - DANO_TOP_FIELDS_TEXTO.indexOf(normalizeForMatch(b[0])));
    result = [...top, ...rest];
  }

  return result;
}

function showPropertiesEmpty() {
  propertiesEmpty.classList.remove("hidden");
  propertiesContent.classList.add("hidden");
}

async function showProperties(id) {
  if (currentModelID === null) return;
  let ifcClass = "";
  try { ifcClass = await ifcManager.getIfcType(currentModelID, id); } catch (e) { ifcClass = ""; }

  try {
    const [itemProps, psets, typeProps] = await Promise.all([
      ifcManager.getItemProperties(currentModelID, id, false),
      ifcManager.getPropertySets(currentModelID, id, true).catch(() => []),
      ifcManager.getTypeProperties(currentModelID, id, true).catch(() => []),
    ]);

    propertiesEmpty.classList.add("hidden");
    propertiesContent.classList.remove("hidden");

    const name = ifcValueToString(itemProps && itemProps.Name) || ("Elemento #" + id);
    propElementTitle.textContent = matchesRtDanoFamily(name) ? shortDanoName(name) : name;
    propElementTitle.title = name;
    propElementType.textContent = ifcClass || "";

    propGroups.innerHTML = "";

    // O painel mostra só um conjunto fixo de blocos de propriedade, que
    // varia conforme a família do elemento: RT_DANO/RT_DANOS mostra Cotas,
    // Resultados da Análise e Texto; qualquer outra família mostra
    // Pset_QuantityTakeOff, Cotas e Texto. O restante (Geral, Tipo, outros
    // Psets) fica oculto pra não poluir a leitura.
    const isDanoElement = matchesRtDanoFamily(name);
    const allowedGroups = isDanoElement ? DANO_VISIBLE_GROUPS : OTHER_VISIBLE_GROUPS;
    const showGroup = (title) => allowedGroups.has(normalizeForMatch(title));

    // grupo com dados gerais do elemento
    if (showGroup("Geral")) {
      appendPropGroup("Geral", [
        ["ExpressID", String(id)],
        ["GlobalId", ifcValueToString(itemProps && itemProps.GlobalId)],
        ["Nome", ifcValueToString(itemProps && itemProps.Name)],
        ["Descrição", ifcValueToString(itemProps && itemProps.Description)],
        ["Tag", ifcValueToString(itemProps && itemProps.Tag)],
      ]);
    }

    // conjuntos de propriedades (Psets) — inclui abas de texto como "Texto" do Revit.
    // Ordem dos blocos: comuns → NOME (Pset_QuantityTakeOff), TEXTO, COTAS;
    // danos → TEXTO, RESULTADOS DA ANÁLISE, COTAS.
    const blocks = [];
    (psets || []).forEach((pset) => {
      const psetName = ifcValueToString(pset.Name) || "Propriedades";
      if (!showGroup(psetName)) return;
      const norm = normalizeForMatch(psetName);
      let rows = [];
      (pset.HasProperties || []).forEach((p) => {
        if (!p || typeof p !== "object") return;
        const key = ifcValueToString(p.Name) || "—";
        let value = null;
        if ("NominalValue" in p) value = ifcValueToString(p.NominalValue);
        else if ("Value" in p) value = ifcValueToString(p.Value);
        rows.push([key, formatNumericValue(value)]);
      });
      rows = processRowsForGroup(norm, rows, isDanoElement);
      let title = psetName;
      if (norm === "pset_quantitytakeoff") {
        // bloco renomeado para NOME, só com os valores (sem o rótulo "Reference")
        title = "NOME";
        rows = rows.map(([, v]) => [null, v]);
      }
      if (rows.length) blocks.push({ norm, title, rows });
    });
    const order = isDanoElement
      ? ["texto", "resultados da analise", "cotas"]
      : ["pset_quantitytakeoff", "texto", "cotas"];
    const rank = (n) => { const i = order.indexOf(n); return i < 0 ? order.length : i; };
    blocks.sort((a, b) => rank(a.norm) - rank(b.norm));
    blocks.forEach((b) => appendPropGroup(b.title, b.rows));

    // propriedades do tipo (IfcType associado)
    if (showGroup("Tipo")) {
      (typeProps || []).forEach((tp) => {
        if (!tp || typeof tp !== "object") return;
        const rows = [];
        Object.keys(tp).forEach((k) => {
          if (["expressID", "type", "HasPropertySets"].includes(k)) return;
          const val = ifcValueToString(tp[k]);
          if (val !== null) rows.push([k, val]);
        });
        if (rows.length) appendPropGroup("Tipo", rows);
      });
    }
  } catch (err) {
    console.error(err);
    showToast("Não foi possível carregar as propriedades deste elemento.");
  }
}

function appendPropGroup(title, rows) {
  const filtered = rows.filter(([, v]) => v !== null && v !== undefined && v !== "");
  if (!filtered.length) return;
  const group = document.createElement("div");
  group.className = "prop-group";
  const heading = document.createElement("div");
  heading.className = "prop-group-title";
  heading.textContent = title;
  group.appendChild(heading);
  filtered.forEach(([key, value]) => {
    const row = document.createElement("div");
    row.className = "prop-row";
    const v = document.createElement("div");
    v.className = "prop-value";
    v.textContent = value;
    if (key !== null && key !== undefined && key !== "") {
      const k = document.createElement("div");
      k.className = "prop-key";
      k.textContent = key;
      row.appendChild(k);
    }
    row.appendChild(v);
    group.appendChild(row);
  });
  propGroups.appendChild(group);
}

propClearBtn.addEventListener("click", clearSelection);

propIsolateBtn.addEventListener("click", () => {
  if (selectedID === null) return;
  if (explodeActive) setExplodeActive(false);
  isolatedId = selectedID;
  hiddenIds.clear();
  rebuildVisibilityFilter();
  const box = computeBoxForIds(currentModel, new Set([selectedID]));
  if (box) fitCameraToBox(box, 2.2);
});

propHideBtn.addEventListener("click", () => {
  if (selectedID === null) return;
  if (explodeActive) setExplodeActive(false);
  hiddenIds.add(selectedID);
  isolatedId = null;
  rebuildVisibilityFilter();
  clearSelection();
});

toolReset.addEventListener("click", () => {
  hiddenIds.clear();
  vazioIds.forEach((id) => hiddenIds.add(id));
  isolatedId = null;
  topoVisible = true;
  updateTopoToggleUI();
  rebuildVisibilityFilter();
});

function rebuildVisibilityFilter() {
  if (!currentModel) return;
  try { ifcManager.removeSubset(currentModelID, undefined, "visible-filtered"); } catch (e) {}

  if (isolatedId === null && hiddenIds.size === 0) {
    currentModel.visible = true;
    updateTreeSelectableStates();
    updateFaceColorSubsets();
    refresh2DView();
    invalidateMinimapPlan();
    return;
  }

  currentModel.visible = false;
  let ids;
  if (isolatedId !== null) {
    ids = [isolatedId];
  } else {
    ids = Array.from(allElementIds).filter((id) => !hiddenIds.has(id));
  }
  const mesh = ifcManager.createSubset({
    modelID: currentModelID,
    ids,
    removePrevious: true,
    customID: "visible-filtered",
    scene,
  });
  alignSubsetToModel(mesh);
  updateTreeSelectableStates();
  updateFaceColorSubsets();
  refresh2DView();
  invalidateMinimapPlan();
}

// Atualiza o estado (des)habilitado de cada folha da árvore do modelo para
// refletir quais elementos estão de fato visíveis na cena no momento —
// elementos ocultos (padrão, pelo botão "Ocultar" ou fora do isolamento)
// ficam com aparência apagada e não respondem a clique.
function updateTreeSelectableStates() {
  treeRoot.querySelectorAll(".tree-leaf").forEach((el) => {
    const id = Number(el.dataset.expressId);
    el.classList.toggle("tree-leaf-disabled", isElementHidden(id));
  });
}

/* =====================================================================
   Árvore do modelo (estrutura espacial)
   ===================================================================== */
const TYPE_LABELS = {
  IFCPROJECT: "Projeto",
  IFCSITE: "Terreno",
  IFCBUILDING: "Edificação",
  IFCBUILDINGSTOREY: "Pavimento",
  IFCSPACE: "Espaço",
};

// A árvore é montada sob demanda: os filhos de cada nó só viram DOM quando
// o nó é aberto (obras grandes têm dezenas de milhares de elementos).
let treeNodeParent = new Map();
let treeDetailsById = new Map();

async function buildTree() {
  treeRoot.innerHTML = "";
  treeNodeParent = new Map();
  treeDetailsById = new Map();
  if (currentModelID === null) return;
  const structure = await ifcManager.getSpatialStructure(currentModelID, false);
  const index = (node, parent) => {
    if (parent) treeNodeParent.set(node.expressID, parent);
    (node.children || []).forEach((c) => index(c, node));
  };
  index(structure, null);
  treeRoot.appendChild(renderTreeNode(structure, true));
}

function renderTreeNode(node, isRoot = false) {
  const hasChildren = node.children && node.children.length > 0;

  if (hasChildren) {
    const details = document.createElement("details");
    details.dataset.expressId = String(node.expressID);

    const summary = document.createElement("summary");
    summary.innerHTML =
      '<svg class="caret" viewBox="0 0 24 24" fill="currentColor"><path d="M9 6l6 6-6 6z"/></svg>' +
      '<span class="tree-label">' + escapeHtml(TYPE_LABELS[node.type] || node.type) + "</span>" +
      '<span class="tree-type">#' + node.expressID + "</span>";
    summary.addEventListener("click", (e) => {
      // o clique expande/colapsa (comportamento nativo do <details>) e
      // também mostra as propriedades deste nó; duplo clique aproxima a câmera
      if (e.target.closest(".caret")) return;
      selectElement(node.expressID);
    });
    summary.addEventListener("dblclick", (e) => {
      e.preventDefault();
      selectElement(node.expressID, { focus: true });
    });
    details.appendChild(summary);

    const list = document.createElement("ul");
    details.appendChild(list);
    let rendered = false;
    details._renderChildren = () => {
      if (rendered) return;
      rendered = true;
      const frag = document.createDocumentFragment();
      node.children.forEach((child) => {
        const li = document.createElement("li");
        li.appendChild(renderTreeNode(child));
        frag.appendChild(li);
      });
      list.appendChild(frag);
    };
    treeDetailsById.set(node.expressID, details);

    // nome real do nó (projeto, terreno, pavimento...) quando é aberto
    let nameLoaded = false;
    const loadName = async () => {
      if (nameLoaded) return;
      nameLoaded = true;
      try {
        const props = await ifcManager.getItemProperties(currentModelID, node.expressID, false);
        const name = ifcValueToString(props && props.Name);
        if (name) summary.querySelector(".tree-label").textContent = name;
      } catch (e) { /* ignora */ }
    };
    details.addEventListener("toggle", () => {
      if (!details.open) return;
      details._renderChildren();
      loadName();
    });
    if (isRoot) {
      details.open = true;
      details._renderChildren();
      loadName();
    }
    return details;
  }

  // nó folha — elemento físico selecionável
  const leaf = document.createElement("div");
  leaf.className = "tree-leaf";
  leaf.dataset.expressId = String(node.expressID);
  const info = elementInfo.get(node.expressID);
  leaf.innerHTML = '<span class="dot"></span><span class="tree-label"></span>';
  leaf.querySelector(".tree-label").textContent = info
    ? (info.isDano ? shortDanoName(info.name) : (info.name || ("Elemento #" + node.expressID)))
    : ("Elemento #" + node.expressID);
  if (info && info.name) leaf.title = info.name;
  leaf.classList.toggle("tree-leaf-disabled", isElementHidden(node.expressID));
  leaf.addEventListener("click", () => {
    if (isElementHidden(node.expressID)) return;
    selectElement(node.expressID);
  });
  leaf.addEventListener("dblclick", () => {
    if (isElementHidden(node.expressID)) return;
    selectElement(node.expressID, { focus: true });
  });
  if (!info) {
    ifcManager.getItemProperties(currentModelID, node.expressID, false).then((props) => {
      const name = ifcValueToString(props && props.Name);
      if (name) leaf.querySelector(".tree-label").textContent = matchesRtDanoFamily(name) ? shortDanoName(name) : name;
    }).catch(() => {});
  }
  return leaf;
}

function highlightTreeSelection(id) {
  treeRoot.querySelectorAll(".tree-leaf.selected").forEach((el) => el.classList.remove("selected"));
  if (id === null) return;
  // garante que o caminho até o elemento já esteja montado na árvore
  const chain = [];
  let parent = treeNodeParent.get(id);
  while (parent) {
    chain.unshift(parent);
    parent = treeNodeParent.get(parent.expressID);
  }
  chain.forEach((node) => {
    const d = treeDetailsById.get(node.expressID);
    if (d) d._renderChildren();
  });
  const el = treeRoot.querySelector('.tree-leaf[data-express-id="' + id + '"]');
  if (el) {
    el.classList.add("selected");
    el.scrollIntoView({ block: "nearest" });
    let parent = el.closest("details");
    while (parent) {
      parent.open = true;
      parent = parent.parentElement ? parent.parentElement.closest("details") : null;
    }
  }
}

function escapeHtml(str) {
  return String(str).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

/* =====================================================================
   Abas da barra lateral
   ===================================================================== */
sidebarTabs.forEach((btn) => {
  btn.addEventListener("click", () => {
    sidebarTabs.forEach((b) => b.classList.remove("active"));
    btn.classList.add("active");
    const tab = btn.dataset.tab;
    tabProperties.classList.toggle("active", tab === "properties");
    tabTree.classList.toggle("active", tab === "tree");
    if (tabViews) tabViews.classList.toggle("active", tab === "views");
  });
});

toolTree.addEventListener("click", () => {
  sidebar.classList.toggle("collapsed");
  toolTree.classList.toggle("active", !sidebar.classList.contains("collapsed"));
});

const viewsPanel = document.getElementById("views-panel");
const toolViews = document.getElementById("tool-views");
toolViews.addEventListener("click", () => {
  viewsPanel.classList.toggle("collapsed");
  toolViews.classList.toggle("active", !viewsPanel.classList.contains("collapsed"));
});

/* =====================================================================
   Tela cheia
   ===================================================================== */
btnFullscreen.addEventListener("click", () => {
  if (!document.fullscreenElement) document.documentElement.requestFullscreen().catch(() => {});
  else document.exitFullscreen().catch(() => {});
});

/* =====================================================================
   Utilitário — mensagens (toast)
   ===================================================================== */
let toastTimer = null;
function showToast(message) {
  toast.textContent = message;
  toast.classList.remove("hidden");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.add("hidden"), 4000);
}

/* =====================================================================
   Inicialização
   ===================================================================== */
initTheme();
updateGridColor();
updateTopoToggleUI();
toolTree.classList.add("active");
