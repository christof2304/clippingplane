const viewer = new Cesium.Viewer("cesiumContainer", {
  infoBox: false,
  selectionIndicator: false,
  terrain: Cesium.Terrain.fromWorldTerrain(),
});
const scene = viewer.scene;

// ========== STATE ==========
let tileset;
let clippingPlanes;
let selectedPlaneIndex = -1;
let sliderRange = 100;
let isClamped = false;
let showPlanes = true;

let drawMode = false;
let firstClickPoint = null;
let drawingEntities = [];

let clipToWorld = new Cesium.Matrix4();
let worldToClip = new Cesium.Matrix4();
let modelMatrixHeight = 0.0;

const hPlane = {
  label: "Horizontal (Z)",
  normal: new Cesium.Cartesian3(0.0, 0.0, -1.0),
  color: Cesium.Color.CYAN,
  distance: 0.0,
};

const vPlane = {
  label: "Vertical (custom)",
  normal: new Cesium.Cartesian3(0.0, -1.0, 0.0),
  color: Cesium.Color.LIME,
  distance: 0.0,
  tangent1: new Cesium.Cartesian3(),
  tangent2: new Cesium.Cartesian3(),
  defined: false,
};

let hPlaneEntity;
let vPlaneEntity;
let vOutlineEntity;

// ========== UI ==========
const toolbar = document.getElementById("toolbar");
toolbar.innerHTML = `
  <div style="display:flex; align-items:center; flex-wrap:wrap; gap:4px;">
    <label style="color:#fff;">Token:</label>
    <input id="ionToken" type="text" placeholder="Your Cesium Ion Access Token"
      style="width:220px; padding:4px; font-size:11px;">
    <label style="color:#fff;">Asset ID:</label>
    <input id="assetId" type="text" value="" placeholder="e.g. 2757769"
      style="width:90px; padding:4px;">
    <button id="btnLoad" style="padding:6px 12px; cursor:pointer;">📦 Load</button>
    <button id="btnReset" style="padding:6px 12px; cursor:pointer;">🔄 Reset</button>
    <button id="btnDrawCut" style="padding:6px 12px; cursor:pointer;">✂️ Draw Cut Line</button>
    <label style="color:#fff;">
      <input type="checkbox" id="chkUnion"> Union
    </label>
    <label style="color:#fff;">
      <input type="checkbox" id="chkClamp"> Clamp to Ground
    </label>
    <label style="color:#fff;">
      <input type="checkbox" id="chkPlanes" checked> Show Planes
    </label>
    <span id="status" style="color:#fff; margin-left:6px;"></span>
  </div>
  <div style="display:flex; align-items:center; gap:8px; margin-top:6px;">
    <label style="color:cyan; min-width:70px;">Horizontal:</label>
    <input id="sliderH" type="range" min="-100" max="100" value="0" step="0.5"
      style="flex:1; max-width:300px; accent-color:cyan;">
    <span id="valH" style="color:cyan; min-width:50px;">0.0</span>
  </div>
  <div style="display:flex; align-items:center; gap:8px; margin-top:4px;">
    <label style="color:lime; min-width:70px;">Vertical:</label>
    <input id="sliderV" type="range" min="-100" max="100" value="0" step="0.5"
      style="flex:1; max-width:300px; accent-color:lime;" disabled>
    <span id="valV" style="color:lime; min-width:50px;">–</span>
  </div>
`;

const sliderH = document.getElementById("sliderH");
const sliderV = document.getElementById("sliderV");
const valH = document.getElementById("valH");
const valV = document.getElementById("valV");

document.getElementById("btnLoad").addEventListener("click", () => {
  const token = document.getElementById("ionToken").value.trim();
  const id = parseInt(document.getElementById("assetId").value, 10);

  if (!token) {
    setStatus("Please enter your Cesium Ion Access Token.");
    return;
  }
  if (isNaN(id) || id <= 0) {
    setStatus("Please enter a valid Asset ID.");
    return;
  }

  Cesium.Ion.defaultAccessToken = token;
  loadTileset(id);
});

document.getElementById("assetId").addEventListener("keydown", (e) => {
  if (e.key === "Enter") document.getElementById("btnLoad").click();
});

document.getElementById("ionToken").addEventListener("keydown", (e) => {
  if (e.key === "Enter") document.getElementById("btnLoad").click();
});

document.getElementById("btnReset").addEventListener("click", () => resetAll());
document.getElementById("btnDrawCut").addEventListener("click", () => startDrawMode());
document.getElementById("chkUnion").addEventListener("change", (e) => {
  if (clippingPlanes) clippingPlanes.unionClippingRegions = e.target.checked;
});

document.getElementById("chkClamp").addEventListener("change", async (e) => {
  if (!tileset) return;
  if (e.target.checked) {
    await clampToGround();
  } else {
    unclamp();
  }
});

document.getElementById("chkPlanes").addEventListener("change", (e) => {
  showPlanes = e.target.checked;
  if (hPlaneEntity) hPlaneEntity.show = showPlanes;
  if (vPlaneEntity) vPlaneEntity.show = showPlanes && vPlane.defined;
  if (vOutlineEntity) vOutlineEntity.show = showPlanes && vPlane.defined;
});

sliderH.addEventListener("input", () => {
  hPlane.distance = parseFloat(sliderH.value);
  valH.textContent = hPlane.distance.toFixed(1);
});

sliderV.addEventListener("input", () => {
  if (!vPlane.defined || !clippingPlanes) return;
  vPlane.distance = parseFloat(sliderV.value);
  const plane = clippingPlanes.get(1);
  plane.distance = -vPlane.distance;
  valV.textContent = vPlane.distance.toFixed(1);
});

const statusEl = document.getElementById("status");
function setStatus(text) { statusEl.textContent = text; }

function updateSliderRange() {
  if (!tileset) return;
  sliderRange = Math.round(tileset.boundingSphere.radius * 1.5);
  sliderH.min = -sliderRange;
  sliderH.max = sliderRange;
  sliderH.step = Math.max(0.1, sliderRange / 500).toFixed(1);
  sliderV.min = -sliderRange;
  sliderV.max = sliderRange;
  sliderV.step = sliderH.step;
}

function syncSliders() {
  sliderH.value = hPlane.distance;
  valH.textContent = hPlane.distance.toFixed(1);

  if (vPlane.defined) {
    sliderV.disabled = false;
    sliderV.value = vPlane.distance;
    valV.textContent = vPlane.distance.toFixed(1);
  } else {
    sliderV.disabled = true;
    sliderV.value = 0;
    valV.textContent = "–";
  }
}

// ========== CLAMP TO GROUND ==========
async function clampToGround() {
  if (!tileset) return;

  setStatus("Sampling terrain height...");

  try {
    const rootCenter = Cesium.Matrix4.getTranslation(
      tileset.root.transform, new Cesium.Cartesian3(),
    );
    const rootCarto = Cesium.Cartographic.fromCartesian(rootCenter);

    await viewer.scene.terrainProvider.readyPromise;

    const samples = await Cesium.sampleTerrainMostDetailed(
      viewer.terrainProvider,
      [Cesium.Cartographic.clone(rootCarto)],
    );

    const terrainHeight = samples[0].height || 0;
    const heightOffset = terrainHeight - rootCarto.height;

    const up = Cesium.Cartesian3.normalize(
      rootCenter, new Cesium.Cartesian3(),
    );
    const translation = Cesium.Cartesian3.multiplyByScalar(
      up, heightOffset, new Cesium.Cartesian3(),
    );

    tileset.modelMatrix = Cesium.Matrix4.fromTranslation(translation);
    isClamped = true;

    rebuildClippingPlanes();

    await viewer.zoomTo(
      tileset,
      new Cesium.HeadingPitchRange(0.5, -0.2, tileset.boundingSphere.radius * 4.0),
    );

    setStatus(`Clamped to terrain (offset: ${heightOffset.toFixed(1)}m).`);
  } catch (error) {
    console.log("Terrain sampling error:", error);
    setStatus("Could not sample terrain – try again.");
    document.getElementById("chkClamp").checked = false;
  }
}

function unclamp() {
  if (!tileset) return;

  tileset.modelMatrix = Cesium.Matrix4.IDENTITY;
  isClamped = false;

  rebuildClippingPlanes();

  viewer.zoomTo(
    tileset,
    new Cesium.HeadingPitchRange(0.5, -0.2, tileset.boundingSphere.radius * 4.0),
  );

  setStatus("Unclamped. Model at original position.");
}

// ========== REBUILD CLIPPING PLANES ==========
function rebuildClippingPlanes() {
  const savedH = hPlane.distance;
  const savedV = vPlane.distance;
  const savedVDefined = vPlane.defined;
  const savedVNormal = vPlane.normal ? Cesium.Cartesian3.clone(vPlane.normal) : null;
  const savedVTangent1 = vPlane.tangent1 ? Cesium.Cartesian3.clone(vPlane.tangent1) : null;
  const savedVTangent2 = vPlane.tangent2 ? Cesium.Cartesian3.clone(vPlane.tangent2) : null;
  const savedUnion = clippingPlanes ? clippingPlanes.unionClippingRegions : false;

  if (tileset && tileset.clippingPlanes) {
    tileset.clippingPlanes = undefined;
  }
  clippingPlanes = null;

  if (hPlaneEntity) { viewer.entities.remove(hPlaneEntity); hPlaneEntity = null; }
  if (vPlaneEntity) { viewer.entities.remove(vPlaneEntity); vPlaneEntity = null; }
  if (vOutlineEntity) { viewer.entities.remove(vOutlineEntity); vOutlineEntity = null; }

  hPlane.distance = savedH;
  vPlane.distance = savedV;

  createClippingPlanes();

  clippingPlanes.unionClippingRegions = savedUnion;

  if (savedVDefined) {
    vPlane.normal = savedVNormal;
    vPlane.tangent1 = savedVTangent1;
    vPlane.tangent2 = savedVTangent2;
    vPlane.distance = savedV;
    vPlane.defined = true;

    const plane = clippingPlanes.get(1);
    plane.normal = Cesium.Cartesian3.clone(savedVNormal);
    plane.distance = -savedV;

    vPlaneEntity.show = showPlanes;
    vOutlineEntity.show = showPlanes;
  }

  syncSliders();
}

// ========== RESET ==========
function resetAll() {
  hPlane.distance = 0.0;
  vPlane.distance = 0.0;
  vPlane.defined = false;

  drawingEntities.forEach((e) => viewer.entities.remove(e));
  drawingEntities = [];

  if (vPlaneEntity) vPlaneEntity.show = false;
  if (vOutlineEntity) vOutlineEntity.show = false;

  firstClickPoint = null;
  drawMode = false;
  scene.canvas.style.cursor = "default";

  syncSliders();
  setStatus("Reset. Drag cyan plane or click ✂️ for cut line.");
}

// ========== CLEANUP ==========
function cleanupTileset() {
  if (tileset && tileset.clippingPlanes) {
    tileset.clippingPlanes = undefined;
  }
  clippingPlanes = null;

  if (hPlaneEntity) { viewer.entities.remove(hPlaneEntity); hPlaneEntity = null; }
  if (vPlaneEntity) { viewer.entities.remove(vPlaneEntity); vPlaneEntity = null; }
  if (vOutlineEntity) { viewer.entities.remove(vOutlineEntity); vOutlineEntity = null; }

  drawingEntities.forEach((e) => viewer.entities.remove(e));
  drawingEntities = [];

  if (tileset) {
    viewer.scene.primitives.remove(tileset);
    tileset = null;
  }

  selectedPlaneIndex = -1;
  drawMode = false;
  firstClickPoint = null;
  isClamped = false;

  hPlane.distance = 0.0;
  vPlane.distance = 0.0;
  vPlane.defined = false;

  document.getElementById("chkClamp").checked = false;
  syncSliders();
}

// ========== DRAW MODE ==========
function startDrawMode() {
  if (!tileset) { setStatus("Load a tileset first."); return; }

  drawingEntities.forEach((e) => viewer.entities.remove(e));
  drawingEntities = [];

  drawMode = true;
  firstClickPoint = null;
  scene.canvas.style.cursor = "crosshair";
  setStatus("Click first point on the model...");
}

// ========== VERTICAL PLANE: CORNERS IN CLIP SPACE ==========
function getVerticalPlaneCorners() {
  if (!tileset) return [];

  const size = tileset.boundingSphere.radius * 2.5;
  const halfSize = size / 2;

  const center = Cesium.Cartesian3.multiplyByScalar(
    vPlane.normal, vPlane.distance, new Cesium.Cartesian3(),
  );

  const corners = [];
  const signs = [[-1, -1], [1, -1], [1, 1], [-1, 1]];

  for (const [s1, s2] of signs) {
    const corner = Cesium.Cartesian3.clone(center);

    const offset1 = Cesium.Cartesian3.multiplyByScalar(
      vPlane.tangent1, s1 * halfSize, new Cesium.Cartesian3(),
    );
    const offset2 = Cesium.Cartesian3.multiplyByScalar(
      vPlane.tangent2, s2 * halfSize, new Cesium.Cartesian3(),
    );

    Cesium.Cartesian3.add(corner, offset1, corner);
    Cesium.Cartesian3.add(corner, offset2, corner);

    const worldCorner = Cesium.Matrix4.multiplyByPoint(
      clipToWorld, corner, new Cesium.Cartesian3(),
    );
    corners.push(worldCorner);
  }

  return corners;
}

// ========== CLICK HANDLER ==========
const clickHandler = new Cesium.ScreenSpaceEventHandler(scene.canvas);
clickHandler.setInputAction(function (movement) {
  if (!drawMode) return;

  const worldPos = scene.pickPosition(movement.position);
  if (!Cesium.defined(worldPos)) {
    setStatus("Could not pick surface – try again.");
    return;
  }

  if (!firstClickPoint) {
    firstClickPoint = Cesium.Cartesian3.clone(worldPos);

    const marker = viewer.entities.add({
      position: firstClickPoint,
      point: {
        pixelSize: 14,
        color: Cesium.Color.YELLOW,
        outlineColor: Cesium.Color.BLACK,
        outlineWidth: 2,
        disableDepthTestDistance: Number.POSITIVE_INFINITY,
      },
    });
    drawingEntities.push(marker);

    setStatus("Click second point to define the cut direction...");
  } else {
    const secondClickPoint = Cesium.Cartesian3.clone(worldPos);

    const marker2 = viewer.entities.add({
      position: secondClickPoint,
      point: {
        pixelSize: 14,
        color: Cesium.Color.YELLOW,
        outlineColor: Cesium.Color.BLACK,
        outlineWidth: 2,
        disableDepthTestDistance: Number.POSITIVE_INFINITY,
      },
    });
    drawingEntities.push(marker2);

    const line = viewer.entities.add({
      polyline: {
        positions: [firstClickPoint, secondClickPoint],
        width: 3,
        material: new Cesium.PolylineArrowMaterialProperty(Cesium.Color.YELLOW),
        depthFailMaterial: new Cesium.PolylineArrowMaterialProperty(
          Cesium.Color.YELLOW.withAlpha(0.4),
        ),
      },
    });
    drawingEntities.push(line);

    computeVerticalPlane(firstClickPoint, secondClickPoint);

    drawMode = false;
    firstClickPoint = null;
    scene.canvas.style.cursor = "default";
  }
}, Cesium.ScreenSpaceEventType.LEFT_CLICK);

// ========== COMPUTE VERTICAL PLANE IN CLIP SPACE ==========
function computeVerticalPlane(p1, p2) {
  const clip1 = Cesium.Matrix4.multiplyByPoint(
    worldToClip, p1, new Cesium.Cartesian3(),
  );
  const clip2 = Cesium.Matrix4.multiplyByPoint(
    worldToClip, p2, new Cesium.Cartesian3(),
  );

  const dir = Cesium.Cartesian3.subtract(clip2, clip1, new Cesium.Cartesian3());
  dir.z = 0.0;

  if (Cesium.Cartesian3.magnitude(dir) < 0.001) {
    setStatus("Points too close together – try again.");
    return;
  }

  Cesium.Cartesian3.normalize(dir, dir);

  const normal = new Cesium.Cartesian3(-dir.y, dir.x, 0.0);
  Cesium.Cartesian3.normalize(normal, normal);

  const midpoint = Cesium.Cartesian3.midpoint(clip1, clip2, new Cesium.Cartesian3());
  const distance = Cesium.Cartesian3.dot(normal, midpoint);

  vPlane.normal = Cesium.Cartesian3.clone(normal);
  vPlane.distance = distance;
  vPlane.tangent1 = Cesium.Cartesian3.clone(dir);
  vPlane.tangent2 = new Cesium.Cartesian3(0, 0, 1);
  vPlane.defined = true;

  const plane = clippingPlanes.get(1);
  plane.normal = Cesium.Cartesian3.clone(normal);
  plane.distance = -distance;

  vPlaneEntity.show = showPlanes;
  vOutlineEntity.show = showPlanes;

  syncSliders();
  setStatus("Cut line set! Drag green plane or use slider. ✂️ for new direction.");
}

// ========== HORIZONTAL PLANE UPDATE ==========
function hPlaneUpdate() {
  if (!clippingPlanes) return new Cesium.Plane(hPlane.normal, hPlane.distance);
  const plane = clippingPlanes.get(0);
  plane.distance = hPlane.distance;
  return new Cesium.Plane(hPlane.normal, hPlane.distance);
}

// ========== CREATE CLIPPING PLANES ==========
function createClippingPlanes() {
  const boundingSphere = tileset.boundingSphere;
  const radius = boundingSphere.radius;

  let modelMatrix = Cesium.Matrix4.IDENTITY;
  if (!Cesium.Matrix4.equals(tileset.root.transform, Cesium.Matrix4.IDENTITY)) {
    const transformCenter = Cesium.Matrix4.getTranslation(
      tileset.root.transform, new Cesium.Cartesian3(),
    );
    const transformCarto = Cesium.Cartographic.fromCartesian(transformCenter);
    const bsCarto = Cesium.Cartographic.fromCartesian(boundingSphere.center);
    modelMatrixHeight = bsCarto.height - transformCarto.height;
    modelMatrix = Cesium.Matrix4.fromTranslation(
      new Cesium.Cartesian3(0.0, 0.0, modelMatrixHeight),
    );
  }

  Cesium.Matrix4.multiply(tileset.root.transform, modelMatrix, clipToWorld);
  Cesium.Matrix4.inverse(clipToWorld, worldToClip);

  clippingPlanes = new Cesium.ClippingPlaneCollection({
    planes: [
      new Cesium.ClippingPlane(hPlane.normal, hPlane.distance),
      new Cesium.ClippingPlane(vPlane.normal, vPlane.distance),
    ],
    unionClippingRegions: false,
    edgeWidth: 1.0,
    edgeColor: Cesium.Color.WHITE,
  });

  if (!Cesium.Matrix4.equals(modelMatrix, Cesium.Matrix4.IDENTITY)) {
    clippingPlanes.modelMatrix = Cesium.Matrix4.clone(modelMatrix);
  }

  tileset.clippingPlanes = clippingPlanes;

  hPlaneEntity = viewer.entities.add({
    position: boundingSphere.center,
    plane: {
      dimensions: new Cesium.Cartesian2(radius * 2.5, radius * 2.5),
      material: hPlane.color.withAlpha(0.1),
      plane: new Cesium.CallbackProperty(hPlaneUpdate, false),
      outline: true,
      outlineColor: hPlane.color,
    },
    properties: { planeIndex: 0 },
    show: showPlanes,
  });

  vPlaneEntity = viewer.entities.add({
    polygon: {
      hierarchy: new Cesium.CallbackProperty(() => {
        if (!vPlane.defined || !tileset) return new Cesium.PolygonHierarchy([]);
        const corners = getVerticalPlaneCorners();
        return new Cesium.PolygonHierarchy(corners);
      }, false),
      material: vPlane.color.withAlpha(0.1),
      perPositionHeight: true,
    },
    properties: { planeIndex: 1 },
    show: false,
  });

  vOutlineEntity = viewer.entities.add({
    polyline: {
      positions: new Cesium.CallbackProperty(() => {
        if (!vPlane.defined || !tileset) return [];
        const corners = getVerticalPlaneCorners();
        corners.push(corners[0]);
        return corners;
      }, false),
      width: 2,
      material: vPlane.color,
      clampToGround: false,
    },
    show: false,
  });

  updateSliderRange();
  syncSliders();
  setStatus("Drag cyan plane or click ✂️ to draw a vertical cut line.");
}

// ========== LOAD TILESET ==========
async function loadTileset(assetId) {
  setStatus(`Loading asset ${assetId}...`);
  cleanupTileset();

  try {
    tileset = await Cesium.Cesium3DTileset.fromIonAssetId(assetId);
    viewer.scene.primitives.add(tileset);

    const extras = tileset.asset.extras;
    if (
      Cesium.defined(extras) &&
      Cesium.defined(extras.ion) &&
      Cesium.defined(extras.ion.defaultStyle)
    ) {
      tileset.style = new Cesium.Cesium3DTileStyle(extras.ion.defaultStyle);
    }

    await viewer.zoomTo(
      tileset,
      new Cesium.HeadingPitchRange(0.5, -0.2, tileset.boundingSphere.radius * 4.0),
    );

    scene.globe.depthTestAgainstTerrain = true;
    scene.pickTranslucentDepth = true;

    createClippingPlanes();

    setStatus(`Asset ${assetId} loaded. Drag cyan plane or click ✂️.`);
  } catch (error) {
    console.log(`Error loading tileset: ${error}`);
    setStatus(`Error loading asset ${assetId}: ${error.message}`);
  }
}

// ========== DRAG ==========
const downHandler = new Cesium.ScreenSpaceEventHandler(scene.canvas);
downHandler.setInputAction(function (movement) {
  if (drawMode) return;

  const pickedObject = scene.pick(movement.position);
  if (!Cesium.defined(pickedObject) || !Cesium.defined(pickedObject.id)) return;

  const entity = pickedObject.id;
  if (entity.properties && entity.properties.planeIndex) {
    selectedPlaneIndex = entity.properties.planeIndex.getValue();

    if (selectedPlaneIndex === 0) {
      hPlaneEntity.plane.material = hPlane.color.withAlpha(0.05);
      hPlaneEntity.plane.outlineColor = Cesium.Color.WHITE;
    }

    scene.screenSpaceCameraController.enableInputs = false;
    scene.canvas.style.cursor = "ns-resize";

    const label = selectedPlaneIndex === 0 ? hPlane.label : vPlane.label;
    setStatus(`Dragging: ${label}`);
  }
}, Cesium.ScreenSpaceEventType.LEFT_DOWN);

const upHandler = new Cesium.ScreenSpaceEventHandler(scene.canvas);
upHandler.setInputAction(function () {
  if (selectedPlaneIndex === 0 && hPlaneEntity) {
    hPlaneEntity.plane.material = hPlane.color.withAlpha(0.1);
    hPlaneEntity.plane.outlineColor = hPlane.color;
  }
  selectedPlaneIndex = -1;
  scene.screenSpaceCameraController.enableInputs = true;
  scene.canvas.style.cursor = "default";
  setStatus("Drag plane or click ✂️ for new cut line.");
}, Cesium.ScreenSpaceEventType.LEFT_UP);

const dragHandler = new Cesium.ScreenSpaceEventHandler(scene.canvas);
dragHandler.setInputAction(function (movement) {
  if (selectedPlaneIndex < 0 || !clippingPlanes) return;

  const deltaY = movement.startPosition.y - movement.endPosition.y;

  if (selectedPlaneIndex === 0) {
    hPlane.distance += deltaY;
  } else {
    vPlane.distance += deltaY;
    const plane = clippingPlanes.get(1);
    plane.distance = -vPlane.distance;
  }

  syncSliders();
}, Cesium.ScreenSpaceEventType.MOUSE_MOVE);

// ========== HOVER ==========
const hoverHandler = new Cesium.ScreenSpaceEventHandler(scene.canvas);
hoverHandler.setInputAction(function (movement) {
  if (selectedPlaneIndex >= 0 || drawMode) return;

  const pickedObject = scene.pick(movement.endPosition);
  if (
    Cesium.defined(pickedObject) &&
    Cesium.defined(pickedObject.id) &&
    pickedObject.id.properties &&
    pickedObject.id.properties.planeIndex
  ) {
    scene.canvas.style.cursor = "ns-resize";
  } else {
    scene.canvas.style.cursor = "default";
  }
}, Cesium.ScreenSpaceEventType.MOUSE_MOVE);

// ========== READY ==========
setStatus("Enter your Cesium Ion token and an Asset ID, then click Load.");