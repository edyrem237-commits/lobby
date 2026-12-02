// Drag-and-drop / clipboard images: a 3D ghost shows where a paper-image card
// would land; drop or Ctrl+V creates it through the existing asset pipeline.
import * as THREE from 'three';
import { app, markDirty, requestRender } from '../state.js';
import { $, show, toast } from './dom.js';
import { importImageFile, ACCEPTED } from './assets.js';
import { addAssetToBoard } from './boardEditor.js';
import { landingFromClient, landingFromCrosshair, newImageCard } from '../interact.js';
import { fmtBytes } from '../util.js';
import { isModelFile, importModelFile, previewModelSize } from './models.js';
import { newModel } from '../interact.js';

const IMAGE_RE = /\.(jpe?g|png|webp|gif)$/i;
let ghost = null;
let ghostTex = null;
let lastClient = null;
let dragDepth = 0;

export function isImageFile(file) {
  if (!file) return false;
  const t = (file.type || '').toLowerCase();
  if (ACCEPTED.includes(t)) return true;
  if (t.startsWith('image/') && /jpeg|jpg|png|webp|gif/.test(t)) return true;
  return IMAGE_RE.test(file.name || '');
}

function withImageType(file) {
  if (file.type && ACCEPTED.includes(file.type)) return file;
  const name = file.name || 'image.png';
  const ext = (name.split('.').pop() || 'png').toLowerCase();
  const mime = ext === 'jpg' || ext === 'jpeg' ? 'image/jpeg' : ext === 'webp' ? 'image/webp' : ext === 'gif' ? 'image/gif' : 'image/png';
  return new File([file], name, { type: mime });
}

function inTextField(target) {
  if (!target) return false;
  const el = target.nodeType === 3 ? target.parentElement : target;
  if (!el || !el.closest) return false;
  if (['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName)) return true;
  if (el.isContentEditable) return true;
  return !!el.closest('#paperBody, #paperTitle, #paperEditor, #boardTextEdit, #search, .ProseMirror, [contenteditable="true"]');
}

function editorBlocksWorldPlace() {
  return app.mode === 'paper' || app.mode === 'flashcards' || app.mode === 'typewriter' || app.mode === 'image' || app.mode === 'model';
}

function ensureGhost() {
  if (ghost) return ghost;
  const mat = new THREE.MeshBasicMaterial({
    color: 0xffffff, transparent: true, opacity: 0.55, side: THREE.DoubleSide, depthWrite: false,
  });
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), mat);
  const frame = new THREE.LineSegments(
    new THREE.EdgesGeometry(new THREE.PlaneGeometry(1, 1)),
    new THREE.LineBasicMaterial({ color: 0x4fb3ff, transparent: true, opacity: 0.95, depthTest: false }),
  );
  frame.renderOrder = 998;
  const boxMat = new THREE.MeshBasicMaterial({ color: 0x93c5fd, transparent: true, opacity: 0.4, depthWrite: false });
  const box = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), boxMat);
  const boxFrame = new THREE.LineSegments(
    new THREE.EdgesGeometry(new THREE.BoxGeometry(1, 1, 1)),
    new THREE.LineBasicMaterial({ color: 0x4fb3ff, transparent: true, opacity: 0.95, depthTest: false }),
  );
  boxFrame.renderOrder = 998;
  box.visible = false; boxFrame.visible = false;
  const group = new THREE.Group();
  group.name = 'imageDropGhost';
  group.add(mesh);
  group.add(frame);
  group.add(box);
  group.add(boxFrame);
  group.visible = false;
  group.userData.mesh = mesh;
  group.userData.frame = frame;
  group.userData.box = box;
  group.userData.boxFrame = boxFrame;
  app.scene.add(group);
  ghost = group;
  return ghost;
}

function setGhostTexture(url) {
  const g = ensureGhost();
  const mesh = g.userData.mesh;
  if (ghostTex) { ghostTex.dispose(); ghostTex = null; }
  if (!url) { mesh.material.map = null; mesh.material.color.set(0x93c5fd); mesh.material.needsUpdate = true; return; }
  const loader = new THREE.TextureLoader();
  loader.load(url, (tex) => {
    tex.colorSpace = THREE.SRGBColorSpace;
    ghostTex = tex;
    mesh.material.map = tex;
    mesh.material.color.set(0xffffff);
    mesh.material.needsUpdate = true;
    requestRender();
  });
}

function poseSize(assetW, assetH) {
  const maxS = 0.45, ar = (assetW || 1) / Math.max(1, assetH || 1);
  return ar >= 1 ? [maxS, maxS / ar] : [maxS * ar, maxS];
}

export function ghostState() {
  if (!ghost || !ghost.visible) return { visible: false };
  const p = ghost.position;
  return { visible: true, x: p.x, y: p.y, z: p.z };
}

export function hideGhost() {
  if (ghost) ghost.visible = false;
  show('dropZone', false);
  requestRender();
}

export function showGhostAt(pose, size = [0.45, 0.3], kind = 'image') {
  if (!pose?.pos) { hideGhost(); return null; }
  const g = ensureGhost();
  const isModel = kind === 'model';
  g.userData.mesh.visible = !isModel;
  g.userData.frame.visible = !isModel;
  g.userData.box.visible = isModel;
  g.userData.boxFrame.visible = isModel;
  g.position.copy(pose.pos);
  if (isModel) {
    const w = size.w || size[0] || 0.2, h = size.h || size[1] || 0.2, d = size.d || size[2] || 0.2;
    g.quaternion.identity();
    g.position.y += h / 2;
    g.scale.set(w, h, d);
  } else {
    g.quaternion.copy(pose.quat);
    g.scale.set(size[0], size[1], 1);
  }
  g.visible = true;
  show('dropZone', true);
  requestRender();
  return ghostState();
}

export function landingAtClient(clientX, clientY) {
  if (clientX == null || clientY == null) return landingFromCrosshair();
  return landingFromClient(clientX, clientY);
}

function filesFrom(dt) {
  if (!dt) return [];
  const list = dt.files && dt.files.length ? [...dt.files] : [];
  if (list.length) return list;
  if (dt.items) {
    return [...dt.items].filter((it) => it.kind === 'file').map((it) => it.getAsFile()).filter(Boolean);
  }
  return [];
}

function hasFilePayload(dt) {
  const types = dt?.types ? [...dt.types] : [];
  return types.includes('Files') || types.includes('application/x-moz-file') || (dt?.items && [...dt.items].some((it) => it.kind === 'file'));
}

export function updateGhostFromEvent(e, previewFile) {
  lastClient = { x: e.clientX, y: e.clientY };
  if (editorBlocksWorldPlace() || app.mode === 'board' || app.readOnly) { hideGhost(); return null; }
  const pose = landingAtClient(e.clientX, e.clientY);
  if (previewFile && isModelFile(previewFile)) {
    return showGhostAt(pose, previewModelSize(previewFile), 'model');
  }
  let size = [0.45, 0.3];
  if (previewFile && previewFile.width && previewFile.height) size = poseSize(previewFile.width, previewFile.height);
  return showGhostAt(pose, size, 'image');
}

async function previewFirst(file) {
  if (file && isModelFile(file)) { setGhostTexture(null); return; }
  if (!file || !isImageFile(file)) { setGhostTexture(null); return; }
  try {
    const url = URL.createObjectURL(file);
    setGhostTexture(url);
    setTimeout(() => URL.revokeObjectURL(url), 8000);
  } catch { setGhostTexture(null); }
}

export async function placeModelFiles(fileList, pose0, { offset = 0.28 } = {}) {
  if (app.readOnly) { toast('Read-only save'); return []; }
  const models = (fileList || []).filter(isModelFile);
  if (!models.length) return [];
  const placed = [];
  for (let i = 0; i < models.length; i++) {
    try {
      const { asset, reused, format, bytes } = await importModelFile(models[i]);
      if (bytes > 20 * 1024 * 1024) toast(`Large model file (${fmtBytes(bytes)}). It may run slowly on this machine.`);
      let pose = pose0;
      if (pose?.pos && i > 0) {
        const right = new THREE.Vector3(1, 0, 0);
        if (pose.quat) right.applyQuaternion(pose.quat);
        right.y = 0; if (right.lengthSq() < 1e-6) right.set(1, 0, 0);
        right.normalize();
        pose = { pos: pose.pos.clone().addScaledVector(right, offset * i), quat: pose.quat };
      }
      const rec = await newModel(asset, (app.mode === 'board' || editorBlocksWorldPlace()) ? null : pose, { format });
      placed.push({ rec, asset, reused });
      toast(reused
        ? `"${asset.name}" is already stored; reused it (saved once)`
        : `Imported model ${asset.name} (${fmtBytes(asset.size)})`);
    } catch (err) {
      toast('Model import failed: ' + err.message, { kind: 'err' });
    }
  }
  requestRender();
  return placed;
}

export async function placeImageFiles(fileList, pose0, { offset = 0.16 } = {}) {
  if (app.readOnly) { toast('Read-only save'); return []; }
  const images = (fileList || []).filter(isImageFile).map(withImageType);
  const others = (fileList || []).filter((f) => !isImageFile(f) && !isModelFile(f) && !/\.json$/i.test(f.name || ''));
  if (!images.length) {
    if (others.length) toast('That is not an image file (try jpg, png, webp, or gif).');
    return [];
  }
  const placed = [];
  for (let i = 0; i < images.length; i++) {
    try {
      const { asset, reused } = await importImageFile(images[i]);
      let rec;
      if (app.mode === 'board') {
        rec = addAssetToBoard(asset);
      } else {
        let pose = pose0;
        if (pose?.pos && i > 0) {
          const right = new THREE.Vector3(1, 0, 0).applyQuaternion(pose.quat);
          right.y = 0; if (right.lengthSq() < 1e-6) right.set(1, 0, 0);
          right.normalize();
          pose = { pos: pose.pos.clone().addScaledVector(right, offset * i), quat: pose.quat };
        }
        rec = newImageCard(asset, pose);
      }
      placed.push({ rec, asset, reused });
      markDirty('image-import');
      toast(reused
        ? `"${asset.name}" is already stored; reused it (saved once)`
        : `Imported ${asset.name}: ${asset.width}×${asset.height}, ${fmtBytes(asset.size)} (${asset.mime})`);
    } catch (err) {
      toast('Image import failed: ' + err.message, { kind: 'err' });
    }
  }
  requestRender();
  return placed;
}

export function initImageDrop() {
  window.addEventListener('dragenter', (e) => {
    if (!hasFilePayload(e.dataTransfer)) return;
    dragDepth++;
    e.preventDefault();
    const files = filesFrom(e.dataTransfer);
    const img = files.find(isImageFile);
    const mdl = files.find(isModelFile);
    if (img) previewFirst(img);
    if (hasFilePayload(e.dataTransfer)) updateGhostFromEvent(e, mdl || img);
    else show('dropZone', true);
  });
  window.addEventListener('dragover', (e) => {
    if (!hasFilePayload(e.dataTransfer)) return;
    e.preventDefault();
    try { e.dataTransfer.dropEffect = 'copy'; } catch {}
    const files = filesFrom(e.dataTransfer);
    updateGhostFromEvent(e, files.find(isModelFile) || files.find(isImageFile));
  });
  window.addEventListener('dragleave', (e) => {
    dragDepth = Math.max(0, dragDepth - 1);
    if (e.relatedTarget == null || dragDepth === 0) { dragDepth = 0; hideGhost(); }
  });
  window.addEventListener('drop', async (e) => {
    const files = filesFrom(e.dataTransfer);
    const hasFiles = hasFilePayload(e.dataTransfer) || files.length;
    if (!hasFiles) return;
    e.preventDefault();
    dragDepth = 0;
    const pose = landingAtClient(e.clientX, e.clientY);
    hideGhost();
    const json = files.find((f) => /\.json$/i.test(f.name || ''));
    const placePose = (app.mode === 'board' || editorBlocksWorldPlace()) ? null : pose;
    if (files.some(isModelFile)) await placeModelFiles(files, placePose);
    if (files.some(isImageFile)) await placeImageFiles(files, placePose);
    const leftover = files.filter((f) => !isImageFile(f) && !isModelFile(f) && !/\.json$/i.test(f.name || ''));
    if (leftover.length && !files.some(isImageFile) && !files.some(isModelFile)) {
      toast('That is not an image or 3D model (try jpg, png, webp, gif, stl, or 3mf).');
    }
    if (json && !files.some(isImageFile) && !files.some(isModelFile)) {
      const text = await json.text();
      const { importText } = await import('../saveio.js');
      await importText(text, json.name).catch(() => {});
    }
  });
  window.addEventListener('paste', async (e) => {
    if (inTextField(e.target)) return;
    if (app.mode === 'paper') return;
    const files = filesFrom(e.clipboardData);
    const images = files.filter(isImageFile);
    if (!images.length) return;
    e.preventDefault();
    const pose = (app.mode === 'walk')
      ? landingFromCrosshair()
      : landingAtClient(lastClient?.x, lastClient?.y);
    await placeImageFiles(images, (app.mode === 'board' || editorBlocksWorldPlace()) ? null : pose);
  });
  window.addEventListener('pointermove', (e) => { lastClient = { x: e.clientX, y: e.clientY }; }, { passive: true });
}

export const imageDropApi = {
  ghost: ghostState,
  show: (x, y) => updateGhostFromEvent({ clientX: x, clientY: y }),
  hide: hideGhost,
  landing: landingAtClient,
  place: placeImageFiles,
  placeModels: placeModelFiles,
  isImage: isImageFile,
  isModel: isModelFile,
};
