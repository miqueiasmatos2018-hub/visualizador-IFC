import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { IFCLoader } from "web-ifc-three/IFCLoader";
import {
  IFCOPENINGELEMENT,
  IFCGEOGRAPHICELEMENT,
  IFCGEOGRAPHICELEMENTTYPE,
} from "web-ifc";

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
  if (orthoCameraReady && view2D) {
    scene.background = paperColor;
    renderer.render(scene, orthoCamera);
  } else {
    if (background3D) scene.background = background3D;
    controls.update();
    renderer.render(scene, camera);
  }
  if (orthoCameraReady) renderMinimap();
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
    progressOverlay.classList.remove("hidden");
    progressFill.style.width = "5%";
    progressLabel.textContent = "Lendo arquivo…";

    const buffer = await file.arrayBuffer();
    clearModel();

    const model = await ifcLoader.parse(buffer);
    scene.add(model);

    // web-ifc-three já entrega a geometria com Y como eixo vertical
    // (equivalente à convenção do three.js), então nenhuma rotação extra
    // é necessária aqui.
    model.updateMatrixWorld(true);

    currentModel = model;
    currentModelID = model.modelID;
    allElementIds = collectGeometryIds(model);

    modelBox = new THREE.Box3().setFromObject(model);
    await applyDefaultCategoryFilters();

    // eixo da obra pelo que fica visível (sem topografia, piso, vazios),
    // pra um terreno mais largo que a ponte não inverter o eixo
    const structBox = new THREE.Box3();
    getElementBoxes().forEach((b, id) => { if (!hiddenIds.has(id)) structBox.union(b); });
    const axisSize = (structBox.isEmpty() ? modelBox : structBox).getSize(new THREE.Vector3());
    bridgeAxis = axisSize.x >= axisSize.z ? "x" : "z";

    await applyFaceColorCoding();
    fitCameraToBox(modelBox);

    fileNameEl.textContent = file.name;
    dropHint.classList.add("hidden");

    await buildTree();
  } catch (err) {
    console.error(err);
    showToast("Não foi possível abrir este arquivo IFC.");
  } finally {
    progressOverlay.classList.add("hidden");
    progressFill.style.width = "0%";
  }
}

// Nomes de família/categoria do Revit cujos elementos ficam ocultos por
// padrão. O Revit costuma gravar o Nome do elemento no IFC como
// "Família:Tipo:ID" (ex.: "Sólido topográfico:Generic - 1000mm:1770586"),
// então comparamos o primeiro trecho (antes dos ":") com esta lista,
// ignorando acentos/maiúsculas.
const DEFAULT_HIDDEN_NAME_PREFIXES = ["piso", "telhado", "vazio"];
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
  let changed = false;
  topoIds = new Set();
  topoVisible = false;

  for (const type of DEFAULT_HIDDEN_TYPES) {
    let ids = [];
    try {
      ids = (await ifcManager.getAllItemsOfType(currentModelID, type, false)) || [];
    } catch (e) {
      ids = [];
    }
    for (const id of ids) {
      if (allElementIds.has(id) && !hiddenIds.has(id)) {
        hiddenIds.add(id);
        changed = true;
      }
    }
  }

  for (const type of TOPOGRAPHY_TYPES) {
    let ids = [];
    try {
      ids = (await ifcManager.getAllItemsOfType(currentModelID, type, false)) || [];
    } catch (e) {
      ids = [];
    }
    for (const id of ids) {
      if (!allElementIds.has(id)) continue;
      topoIds.add(id);
      if (!hiddenIds.has(id)) {
        hiddenIds.add(id);
        changed = true;
      }
    }
  }

  for (const id of allElementIds) {
    if (hiddenIds.has(id)) continue;
    let name = "";
    try {
      const props = await ifcManager.getItemProperties(currentModelID, id, false);
      name = ifcValueToString(props && props.Name) || "";
    } catch (e) {
      name = "";
    }
    if (matchesDefaultHiddenName(name)) {
      hiddenIds.add(id);
      changed = true;
    } else if (matchesTopographyName(name)) {
      topoIds.add(id);
      hiddenIds.add(id);
      changed = true;
    }
  }

  updateTopoToggleUI();
  if (changed) rebuildVisibilityFilter();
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

function findFaceValue(psets) {
  for (const pset of psets || []) {
    for (const p of (pset && pset.HasProperties) || []) {
      if (!p || typeof p !== "object") continue;
      const key = ifcValueToString(p.Name);
      if (key && normalizeForMatch(key) === "face") {
        return ifcValueToString("NominalValue" in p ? p.NominalValue : p.Value);
      }
    }
  }
  return null;
}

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

function extractViewGroupFields(psets) {
  const found = {};
  for (const pset of psets || []) {
    const psetName = normalizeForMatch(ifcValueToString(pset && pset.Name) || "");
    if (psetName !== "texto") continue;
    for (const p of (pset && pset.HasProperties) || []) {
      if (!p || typeof p !== "object") continue;
      const keyNorm = normalizeForMatch(ifcValueToString(p.Name) || "");
      const fieldDef = VIEW_GROUP_FIELDS.find((f) => f.key === keyNorm);
      if (!fieldDef) continue;
      const rawValue = ifcValueToString("NominalValue" in p ? p.NominalValue : p.Value);
      const trimmed = (rawValue || "").toString().trim();
      if (!trimmed || normalizeForMatch(trimmed) === "null") continue;
      found[fieldDef.key] = { label: fieldDef.label, value: trimmed };
    }
  }
  return found;
}

function findTextoField(psets, fieldNorm) {
  for (const pset of psets || []) {
    if (normalizeForMatch(ifcValueToString(pset && pset.Name) || "") !== "texto") continue;
    for (const p of (pset && pset.HasProperties) || []) {
      if (!p || typeof p !== "object") continue;
      if (normalizeForMatch(ifcValueToString(p.Name) || "") !== fieldNorm) continue;
      return ifcValueToString("NominalValue" in p ? p.NominalValue : p.Value);
    }
  }
  return null;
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
async function applyFaceColorCoding() {
  faceColorAssignments = new Map();
  viewGroups = new Map();
  elementInfo = new Map();
  if (currentModelID === null) return;

  for (const id of allElementIds) {
    let name = "";
    try {
      const props = await ifcManager.getItemProperties(currentModelID, id, false);
      name = ifcValueToString(props && props.Name) || "";
    } catch (e) {
      continue;
    }

    const isDano = matchesRtDanoFamily(name);

    let psets = null;
    try {
      psets = await ifcManager.getPropertySets(currentModelID, id, true);
    } catch (e) {
      psets = null;
    }

    elementInfo.set(id, {
      family: normalizePhrase(name.split(":")[0] || ""),
      name,
      nome: findTextoField(psets, "nome"),
      codigo: findTextoField(psets, "codigo"),
      isDano,
    });

    if (isDano) {
      let letter = (findFaceValue(psets) || "").toString().trim().toUpperCase();
      if (!FACE_COLOR_MATERIALS[letter]) {
        // propriedade "FACE" ausente/vazia ou com valor inesperado — tenta
        // extrair a letra diretamente do Nome do elemento.
        letter = extractFaceLetterFromName(name) || "";
      }
      if (FACE_COLOR_MATERIALS[letter]) {
        if (!faceColorAssignments.has(letter)) faceColorAssignments.set(letter, new Set());
        faceColorAssignments.get(letter).add(id);
      }
    }

    const groupFields = extractViewGroupFields(psets);
    Object.keys(groupFields).forEach((fieldKey) => {
      const { label, value } = groupFields[fieldKey];
      const { key: normValue, display } = stripFieldWord(fieldKey, value);
      if (!viewGroups.has(fieldKey)) viewGroups.set(fieldKey, new Map());
      const valueMap = viewGroups.get(fieldKey);
      if (!valueMap.has(normValue)) valueMap.set(normValue, { label, value: display, ids: new Set() });
      valueMap.get(normValue).ids.add(id);
    });
  }

  updateFaceColorSubsets();
  buildViewButtonsUI();
  rebuildMinimap();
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

// Eixo horizontal predominante do modelo ("x" ou "z", em coordenadas do
// three.js), calculado ao carregar. O web-ifc converte IFC→three como
// (X, Z, −Y), então o sentido "crescente" da obra é +X do IFC (three +x)
// ou +Y do IFC (three −z).
let bridgeAxis = "x";

function bridgeDirection() {
  return bridgeAxis === "x" ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 0, -1);
}
const WORLD_UP = new THREE.Vector3(0, 1, 0);
// lado direito de quem anda no sentido crescente da obra
function bridgeRightSide() {
  return new THREE.Vector3().crossVectors(bridgeDirection(), WORLD_UP).normalize();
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
let miniRoot = null;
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

// Posiciona uma câmera ortográfica enquadrando a caixa, olhando na direção
// `forward` com `up` para cima na tela. Devolve a meia-altura do frustum.
function placeOrthoCamera(cam, box, forward, up, aspect, margin) {
  const size = box.getSize(new THREE.Vector3());
  const center = box.getCenter(new THREE.Vector3());
  const right = new THREE.Vector3().crossVectors(forward, up).normalize();
  const width = Math.abs(size.x * right.x) + Math.abs(size.y * right.y) + Math.abs(size.z * right.z);
  const height = Math.abs(size.x * up.x) + Math.abs(size.y * up.y) + Math.abs(size.z * up.z);
  const halfH = Math.max(height / 2, width / 2 / aspect, 0.5) * margin;

  const diag = Math.max(size.length(), 1);
  const span = (modelBox ? modelBox.getSize(new THREE.Vector3()).length() : diag) + diag;
  cam.up.copy(up);
  cam.position.copy(center).addScaledVector(forward, -span);
  cam.near = 0.1;
  cam.far = span * 3;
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
  if (miniDef) fitMiniCamera();
}

function fitOrthoToBox(box, forward, up, margin = 1.08) {
  if (!box || box.isEmpty()) return;
  const W = viewport.clientWidth || 1;
  const H = viewport.clientHeight || 1;
  // área livre do desenho: abaixo da barra da vista, acima da dica de
  // navegação e à esquerda da mini planta (quando ela está aberta)
  const left = 12, top = 58, bottom = H - 36;
  let right = W - 12;
  if (!minimapEl.classList.contains("hidden") && !minimapEl.classList.contains("collapsed")) {
    right = W - (minimapEl.offsetWidth + 24);
  }
  const regionW = Math.max(right - left, 120);
  const regionH = Math.max(bottom - top, 120);
  const halfRegion = placeOrthoCamera(orthoCamera, box, forward, up, regionW / regionH, margin);
  orthoHalfHeight = halfRegion * H / regionH;
  const worldPerPx = (2 * orthoHalfHeight) / H;
  const rightVec = new THREE.Vector3().crossVectors(forward, up).normalize();
  const dx = (left + right) / 2 - W / 2;
  const dy = (top + bottom) / 2 - H / 2;
  orthoCamera.position.addScaledVector(rightVec, -dx * worldPerPx).addScaledVector(up, dy * worldPerPx);
  updateOrthoFrustum();
  orthoCamera.updateMatrixWorld();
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
  const b = getElementBoxes().get(id);
  if (!b) return false;
  const size = b.getSize(new THREE.Vector3());
  const A = bridgeDirection(), R = bridgeRightSide();
  const extA = Math.abs(size.x * A.x) + Math.abs(size.z * A.z);
  const extR = Math.abs(size.x * R.x) + Math.abs(size.z * R.z);
  return extA >= extR;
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
    if (o.geometry) o.geometry.dispose();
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
function buildDrawing(def, layer, { ignoreIsolation = false } = {}) {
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

  const buckets = new Map();
  const allIdx = [];
  const push = (key, a, b, c) => {
    let arr = buckets.get(key);
    if (!arr) { arr = []; buckets.set(key, arr); }
    arr.push(a, b, c);
  };
  for (let t = 0; t < triCount; t++) {
    const a = vIndex(t * 3), b = vIndex(t * 3 + 1), c = vIndex(t * 3 + 2);
    const id = idAttr.getX(a);
    if (!visible.has(id)) continue;
    allIdx.push(a, b, c);
    const letter = faceOf.get(id);
    if (letter) push("dano-" + letter, a, b, c);
    else if (upperIds) push(upperIds.has(id) ? "upper" : "lower", a, b, c);
    else push("base", a, b, c);
  }

  const root = new THREE.Group();
  const modelSpace = new THREE.Group();
  modelSpace.matrixAutoUpdate = false;
  modelSpace.matrix.copy(mw);
  root.add(modelSpace);

  const makeGeom = (indices) => {
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", posAttr);
    g.setIndex(indices);
    return g;
  };
  const addFillAndEdges = (indices, fillMat, edgeColor, opts = {}) => {
    const g = makeGeom(indices);
    const mesh = new THREE.Mesh(g, fillMat);
    mesh.renderOrder = opts.fillOrder || 3;
    modelSpace.add(mesh);
    const lines = new THREE.LineSegments(
      new THREE.EdgesGeometry(g, 25),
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
      const color = FACE_COLOR_HEX[key.slice(5)];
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

  const contentBox = new THREE.Box3();
  if (def.kind === "section" && allIdx.length) {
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
        if (!planes.some((pl) => pl.distanceToPoint(p[j]) < -1e-6)) contentBox.expandByPoint(p[j]);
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
        contentBox.expandByPoint(pts[0]).expandByPoint(pts[1]);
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
    const boxes = getElementBoxes();
    visible.forEach((id) => { const b = boxes.get(id); if (b) contentBox.union(b); });
  }

  root.traverse((o) => o.layers.set(layer));
  return { root, contentBox: contentBox.isEmpty() ? (modelBox ? modelBox.clone() : null) : contentBox };
}

function rebuild2DView() {
  disposeDrawing();
  if (!view2D || !currentModel) return;
  const { root, contentBox } = buildDrawing(view2D, LAYER_2D);
  scene.add(root);
  drawingRoot = root;
  view2D.contentBox = contentBox;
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
  if (!isFinite(gap) && modelBox) {
    const lo = Math.min(modelBox.min.dot(forward), modelBox.max.dot(forward));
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
    const along = (pt) => pt.dot(forward);
    let lo = Math.min(along(box.min), along(box.max));
    const hi = Math.max(along(box.min), along(box.max));
    danoBoxesNear(box, 0.6).forEach((b) => { lo = Math.min(lo, along(b.min), along(b.max)); });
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
  const along = (pt) => pt.dot(forward);

  let cutAt, farAt;
  if (spec.mode === "station") {
    const s = spec.station * (lookBackward ? -1 : 1);
    cutAt = s;
    farAt = s + 2.0;
  } else {
    let lo = Math.min(along(box.min), along(box.max));
    const hi = Math.max(along(box.min), along(box.max));
    if (spec.mode === "tramo") {
      cutAt = (lo + hi) / 2;
      farAt = hi + eps;
    } else {
      danoBoxesNear(box, 0.6).forEach((b) => { lo = Math.min(lo, along(b.min), along(b.max)); });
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
  if (view2D.contentBox) fitOrthoToBox(view2D.contentBox, def.forward, def.up);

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
  updateMinimapMarker();
}

function exit2DView() {
  if (!view2D) return;
  view2D = null;
  disposeDrawing();
  controls.enabled = true;
  HOVER_MATERIAL.clippingPlanes = null;
  SELECT_MATERIAL.clippingPlanes = null;
  view2DBar.classList.add("hidden");
  if (hintTextEl) hintTextEl.textContent = HINT_3D;
  updateGridColor();
  markActiveViewButton();
  updateMinimapMarker();
}

// Redesenha mantendo o enquadramento (visibilidade/tema mudaram)
function refresh2DView() {
  if (!view2D) return;
  rebuild2DView();
}

function onThemeChanged2D() {
  paperColor.setHex(drawingPalette().paper);
  refresh2DView();
  rebuildMinimap();
}

view2DExit.addEventListener("click", exit2DView);
view2DFlip.addEventListener("click", () => {
  if (view2D && view2D.kind === "section") enter2DView(view2D.spec, { flipped: !view2D.flipped });
});

function fit2DToBox(box) {
  if (!view2D || !box) return;
  fitOrthoToBox(box, view2D.forward, view2D.up, 1.6);
}

function markActiveViewButton() {
  const key = view2D ? view2D.spec.key : null;
  viewsContent.querySelectorAll(".view-btn").forEach((b) => {
    b.classList.toggle("active", !!key && b.dataset.viewKey === key);
  });
}

/* --------------------------------------------------------- mini planta */
const minimapEl = document.getElementById("minimap");
const minimapView = document.getElementById("minimap-view");
const minimapToggle = document.getElementById("minimap-toggle");
const minimapHead = minimapEl.querySelector(".minimap-head span");
const MINIMAP_HINT = minimapHead.textContent;

function fitMiniCamera() {
  if (!miniDef || !miniDef.contentBox) return;
  const w = minimapView.clientWidth || 300;
  const h = minimapView.clientHeight || 170;
  placeOrthoCamera(miniCamera, miniDef.contentBox, miniDef.forward, miniDef.up, w / h, 1.08);
}

function rebuildMinimap() {
  disposeObject(miniRoot);
  miniRoot = null;
  if (!currentModel) {
    miniDef = null;
    minimapEl.classList.add("hidden");
    updateMinimapMarker();
    return;
  }
  minimapEl.classList.remove("hidden");
  miniDef = buildViewDefinition({ kind: "plan", variant: "planta" }, false);
  const { root, contentBox } = buildDrawing(miniDef, LAYER_MINI, { ignoreIsolation: true });
  miniRoot = root;
  scene.add(root);
  miniDef.contentBox = contentBox;
  fitMiniCamera();
  updateMinimapMarker();
}

// Marca de corte na mini planta: a linha do corte aberto + setas no sentido
// em que se está olhando (como a marca de corte do Revit).
function updateMinimapMarker() {
  disposeObject(miniMarker);
  miniMarker = null;
  if (!view2D || !view2D.marker || !miniDef || !miniDef.contentBox) return;
  const { axis, value, forward } = view2D.marker;
  const A = bridgeDirection(), R = bridgeRightSide();
  const box = miniDef.contentBox;
  const size = box.getSize(new THREE.Vector3());
  const center = box.getCenter(new THREE.Vector3());
  const lineDir = axis === "A" ? R : A;     // a linha corre na direção perpendicular ao corte
  const normalDir = axis === "A" ? A : R;
  const extent = Math.abs(size.x * lineDir.x) + Math.abs(size.z * lineDir.z);
  const len = extent * 1.12;
  const thick = Math.max(size.length() * 0.006, 0.05);
  const y = box.max.y + 1;

  const base = center.clone();
  base.addScaledVector(normalDir, value - center.dot(normalDir));
  base.y = y;

  const mat = new THREE.MeshBasicMaterial({ color: drawingPalette().marker, depthTest: false, side: THREE.DoubleSide });
  const group = new THREE.Group();
  const bar = new THREE.Mesh(new THREE.PlaneGeometry(len, thick), mat);
  bar.rotation.x = -Math.PI / 2;
  const holder = new THREE.Group();
  holder.add(bar);
  holder.rotation.y = Math.atan2(-lineDir.z, lineDir.x);
  holder.position.copy(base);
  group.add(holder);

  // setas nas duas pontas apontando para onde se olha
  const arrowSize = thick * 4;
  const fwd = new THREE.Vector3(forward.x, 0, forward.z).normalize();
  const side = new THREE.Vector3().crossVectors(fwd, WORLD_UP).normalize();
  [-1, 1].forEach((sgn) => {
    const at = base.clone().addScaledVector(lineDir, sgn * len / 2);
    const tip = at.clone().addScaledVector(fwd, arrowSize * 1.6);
    const l = at.clone().addScaledVector(side, arrowSize);
    const r = at.clone().addScaledVector(side, -arrowSize);
    const g = new THREE.BufferGeometry().setFromPoints([tip, l, r]);
    group.add(new THREE.Mesh(g, mat.clone()));
  });

  group.traverse((o) => { o.layers.set(LAYER_MINI); o.renderOrder = 50; });
  scene.add(group);
  miniMarker = group;
}

function renderMinimap() {
  if (!miniRoot || minimapEl.classList.contains("hidden") || minimapEl.classList.contains("collapsed")) return;
  const cr = canvas.getBoundingClientRect();
  const r = minimapView.getBoundingClientRect();
  const x = r.left - cr.left;
  const y = cr.bottom - r.bottom;
  if (r.width <= 0 || r.height <= 0) return;
  const prevBg = scene.background;
  scene.background = paperColor;
  renderer.setScissorTest(true);
  renderer.setViewport(x, y, r.width, r.height);
  renderer.setScissor(x, y, r.width, r.height);
  renderer.render(scene, miniCamera);
  renderer.setScissorTest(false);
  renderer.setViewport(0, 0, cr.width, cr.height);
  scene.background = prevBg;
}

// Descobre o que está sob o cursor na mini planta e qual corte abrir:
// transição > apoio > viga (longarina → longitudinal, transversina →
// transversal) > corte transversal naquela posição do tabuleiro.
let groupSpecById = new Map();
function minimapTarget(clientX, clientY) {
  if (!currentModel || !miniDef) return null;
  const r = minimapView.getBoundingClientRect();
  pointerNDC.x = ((clientX - r.left) / r.width) * 2 - 1;
  pointerNDC.y = -((clientY - r.top) / r.height) * 2 + 1;
  raycaster.setFromCamera(pointerNDC, miniCamera);
  const hits = raycaster.intersectObject(currentModel, false);
  let first = null;
  let best = null;
  for (const hit of hits) {
    if (hit.faceIndex === undefined) continue;
    const id = ifcManager.getExpressId(currentModel.geometry, hit.faceIndex);
    if (hiddenIds.has(id) || miniDef.excludeIds.has(id)) continue;
    if (!first) first = hit.point;
    const g = groupSpecById.get(id);
    let rank = 9;
    if (g) rank = g.mode === "transicao" ? 0 : 1;
    else if (isVigaId(id)) rank = 2;
    if (rank < 9 && (!best || rank < best.rank)) best = { id, rank };
    if (best && best.rank === 0) break;
  }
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
    const start = modelBox ? Math.min(modelBox.min.dot(A), modelBox.max.dot(A)) : 0;
    return { key: "station", kind: "section", mode: "station", station: s, label: "EST. " + (s - start).toFixed(2).replace(".", ",") + " m" };
  }
  return null;
}

minimapView.addEventListener("click", (e) => {
  const spec = minimapTarget(e.clientX, e.clientY);
  if (spec) enter2DView(spec);
});

let miniHoverPending = false;
minimapView.addEventListener("pointermove", (e) => {
  if (miniHoverPending) return;
  miniHoverPending = true;
  requestAnimationFrame(() => {
    miniHoverPending = false;
    const spec = minimapTarget(e.clientX, e.clientY);
    if (!spec) { minimapHead.textContent = MINIMAP_HINT; return; }
    minimapHead.textContent = "Abrir: " + (spec.axis === "long" ? "corte longitudinal — " : "corte — ") + spec.label;
  });
});
minimapView.addEventListener("pointerleave", () => { minimapHead.textContent = MINIMAP_HINT; });

minimapToggle.addEventListener("click", () => {
  const collapsed = minimapEl.classList.toggle("collapsed");
  minimapToggle.textContent = collapsed ? "+" : "–";
});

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
        ids: g.ids,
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
    propElementTitle.textContent = name;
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

    // conjuntos de propriedades (Psets) — inclui abas de texto como "Texto" do Revit
    (psets || []).forEach((pset) => {
      const psetName = ifcValueToString(pset.Name) || "Propriedades";
      if (!showGroup(psetName)) return;
      let rows = [];
      (pset.HasProperties || []).forEach((p) => {
        if (!p || typeof p !== "object") return;
        const key = ifcValueToString(p.Name) || "—";
        let value = null;
        if ("NominalValue" in p) value = ifcValueToString(p.NominalValue);
        else if ("Value" in p) value = ifcValueToString(p.Value);
        rows.push([key, formatNumericValue(value)]);
      });
      rows = processRowsForGroup(normalizeForMatch(psetName), rows, isDanoElement);
      if (rows.length) appendPropGroup(psetName, rows);
    });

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
    const k = document.createElement("div");
    k.className = "prop-key";
    k.textContent = key;
    const v = document.createElement("div");
    v.className = "prop-value";
    v.textContent = value;
    row.appendChild(k);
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
    rebuildMinimap();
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
  rebuildMinimap();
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

async function buildTree() {
  treeRoot.innerHTML = "";
  if (currentModelID === null) return;
  const structure = await ifcManager.getSpatialStructure(currentModelID, false);
  const rootEl = renderTreeNode(structure, true);
  treeRoot.appendChild(rootEl);
}

function renderTreeNode(node, isRoot = false) {
  const hasChildren = node.children && node.children.length > 0;

  if (hasChildren) {
    const details = document.createElement("details");
    if (isRoot) details.open = true;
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
    node.children.forEach((child) => {
      const li = document.createElement("li");
      li.appendChild(renderTreeNode(child));
      list.appendChild(li);
    });
    details.appendChild(list);

    // busca o nome real (lazy) quando o nó é expandido
    let nameLoaded = isRoot;
    details.addEventListener("toggle", async () => {
      if (details.open && !nameLoaded) {
        nameLoaded = true;
        try {
          const props = await ifcManager.getItemProperties(currentModelID, node.expressID, false);
          const name = ifcValueToString(props && props.Name);
          if (name) {
            summary.querySelector(".tree-label").textContent = name;
          }
        } catch (e) { /* ignora */ }
      }
    });

    return details;
  }

  // nó folha — elemento físico selecionável
  const leaf = document.createElement("div");
  leaf.className = "tree-leaf";
  leaf.dataset.expressId = String(node.expressID);
  leaf.innerHTML = '<span class="dot"></span><span class="tree-label">Elemento #' + node.expressID + "</span>";
  leaf.classList.toggle("tree-leaf-disabled", isElementHidden(node.expressID));
  leaf.addEventListener("click", () => {
    if (isElementHidden(node.expressID)) return;
    selectElement(node.expressID);
  });
  leaf.addEventListener("dblclick", () => {
    if (isElementHidden(node.expressID)) return;
    selectElement(node.expressID, { focus: true });
  });

  // busca o nome real de forma assíncrona (não bloqueia a montagem da árvore)
  ifcManager.getItemProperties(currentModelID, node.expressID, false).then((props) => {
    const name = ifcValueToString(props && props.Name);
    if (name) leaf.querySelector(".tree-label").textContent = name;
  }).catch(() => {});

  return leaf;
}

function highlightTreeSelection(id) {
  treeRoot.querySelectorAll(".tree-leaf.selected").forEach((el) => el.classList.remove("selected"));
  if (id === null) return;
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
