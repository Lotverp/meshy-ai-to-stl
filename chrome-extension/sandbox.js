let modulePromise;

function signature(hostname, timestamp) {
  let hash = BigInt("14695981039346656037");
  const prime = BigInt("1099511628211");
  const mask = BigInt("0xFFFFFFFFFFFFFFFF");

  function mix(text) {
    for (let i = 0; i < text.length; i++) {
      hash ^= BigInt(text.charCodeAt(i));
      hash = (hash * prime) & mask;
    }
  }

  mix("Meshy_Crypto_Key");
  mix(`${hostname}:${timestamp}`);
  hash ^= hash >> 33n;
  hash = (hash * BigInt("0xff51afd7ed558ccd")) & mask;
  hash ^= hash >> 33n;
  hash = (hash * BigInt("0xc4ceb9fe1a85ec53")) & mask;
  hash ^= hash >> 33n;
  return hash.toString(16).padStart(16, "0");
}

async function getMeshyModule(decoderJs, decoderWasm) {
  if (!modulePromise) {
    modulePromise = (async () => {
      let Module;
      let options;

      if (decoderJs && decoderWasm) {
        const jsText = new TextDecoder().decode(new Uint8Array(decoderJs));
        const patched = jsText
          .replace(/import\.meta\.url/g, "location.href")
          .replace(/export\s+default\s+Module\s*;?/, "return Module;");
        const factory = new Function("location", patched);
        Module = factory(location);
        options = {
          wasmBinary: new Uint8Array(decoderWasm),
          printErr: () => {},
        };
      } else {
        ({ default: Module } = await import("./vendor/mesh_loader.js"));
        options = {
          locateFile: (path) => new URL(`./vendor/${path}`, location.href).href,
          printErr: () => {},
        };
      }

      const mod = await Module(options);
      const hostname = "www.meshy.ai";
      const timestamp = Date.now();
      if (!mod.authorize(hostname, timestamp, signature(hostname, timestamp))) {
        throw new Error("Could not authorize the Meshy decoder.");
      }
      return mod;
    })().catch((error) => {
      modulePromise = null;
      throw error;
    });
  }
  return modulePromise;
}

const readers = {
  5120: { size: 1, read: (b, o) => b.getInt8(o) },
  5121: { size: 1, read: (b, o) => b.getUint8(o) },
  5122: { size: 2, read: (b, o) => b.getInt16(o, true) },
  5123: { size: 2, read: (b, o) => b.getUint16(o, true) },
  5125: { size: 4, read: (b, o) => b.getUint32(o, true) },
  5126: { size: 4, read: (b, o) => b.getFloat32(o, true) },
};

const typeCounts = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT2: 4, MAT3: 9, MAT4: 16 };

const sharedTextDecoder = new TextDecoder();

function readGlb(buffer, { jsonOnly = false } = {}) {
  const bytes = new Uint8Array(buffer);
  const view = new DataView(buffer);
  if (bytes.length < 12 || view.getUint32(0, true) !== 0x46546c67 || view.getUint32(4, true) !== 2) {
    throw new Error("The decoder did not return a valid GLB.");
  }

  let offset = 12;
  let json;
  let bin;
  while (offset + 8 <= bytes.length) {
    const length = view.getUint32(offset, true);
    const type = view.getUint32(offset + 4, true);
    const chunk = bytes.subarray(offset + 8, offset + 8 + length);
    if (type === 0x4e4f534a) { // "JSON"
      json = JSON.parse(sharedTextDecoder.decode(chunk));
      if (jsonOnly) return { json, bin: null };
    } else if (type === 0x004e4942) { // "BIN\0"
      bin = chunk;
    }
    offset += 8 + length;
  }
  if (!json || (!jsonOnly && !bin)) throw new Error("GLB is missing JSON/BIN chunks.");
  return { json, bin };
}

function normalized(value, componentType) {
  if (componentType === 5120) return Math.max(value / 127, -1);
  if (componentType === 5121) return value / 255;
  if (componentType === 5122) return Math.max(value / 32767, -1);
  if (componentType === 5123) return value / 65535;
  return value;
}

function accessorReader(gltf, bin, index) {
  const accessor = gltf.accessors[index];
  const bufferView = gltf.bufferViews[accessor.bufferView];
  const reader = readers[accessor.componentType];
  const itemSize = typeCounts[accessor.type];
  if (!reader || !itemSize) throw new Error(`Unsupported GLB accessor: ${index}`);

  const view = new DataView(bin.buffer, bin.byteOffset, bin.byteLength);
  const stride = bufferView.byteStride || reader.size * itemSize;
  const start = (bufferView.byteOffset || 0) + (accessor.byteOffset || 0);

  return {
    count: accessor.count,
    get(item) {
      const values = [];
      const base = start + item * stride;
      for (let i = 0; i < itemSize; i++) {
        let value = reader.read(view, base + i * reader.size);
        if (accessor.normalized) value = normalized(value, accessor.componentType);
        values.push(value);
      }
      return values;
    },
  };
}

function multiply(a, b) {
  const out = new Array(16).fill(0);
  for (let row = 0; row < 4; row++) {
    for (let col = 0; col < 4; col++) {
      for (let k = 0; k < 4; k++) out[row * 4 + col] += a[row * 4 + k] * b[k * 4 + col];
    }
  }
  return out;
}

function matrixFromNode(node) {
  if (node.matrix) return node.matrix;
  const t = node.translation || [0, 0, 0];
  const s = node.scale || [1, 1, 1];
  const q = node.rotation || [0, 0, 0, 1];
  const [x, y, z, w] = q;
  const x2 = x + x, y2 = y + y, z2 = z + z;
  const xx = x * x2, xy = x * y2, xz = x * z2;
  const yy = y * y2, yz = y * z2, zz = z * z2;
  const wx = w * x2, wy = w * y2, wz = w * z2;
  return [
    (1 - yy - zz) * s[0], (xy - wz) * s[1], (xz + wy) * s[2], t[0],
    (xy + wz) * s[0], (1 - xx - zz) * s[1], (yz - wx) * s[2], t[1],
    (xz - wy) * s[0], (yz + wx) * s[1], (1 - xx - yy) * s[2], t[2],
    0, 0, 0, 1,
  ];
}

function transform(m, p) {
  return [
    m[0] * p[0] + m[1] * p[1] + m[2] * p[2] + m[3],
    m[4] * p[0] + m[5] * p[1] + m[6] * p[2] + m[7],
    m[8] * p[0] + m[9] * p[1] + m[10] * p[2] + m[11],
  ];
}

function faceNormal(a, b, c) {
  const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2];
  const vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
  let nx = uy * vz - uz * vy;
  let ny = uz * vx - ux * vz;
  let nz = ux * vy - uy * vx;
  const len = Math.hypot(nx, ny, nz) || 1;
  return [nx / len, ny / len, nz / len];
}

function collectMeshNodes(gltf) {
  const scene = gltf.scenes[gltf.scene || 0];
  const nodes = [];
  const identity = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

  function visit(index, parent) {
    const node = gltf.nodes[index];
    const world = multiply(parent, matrixFromNode(node));
    if (node.mesh !== undefined) nodes.push({ node, world });
    for (const child of node.children || []) visit(child, world);
  }

  for (const index of scene.nodes || []) visit(index, identity);
  return nodes;
}

function glbToBinaryStl(buffer) {
  const { json, bin } = readGlb(buffer);
  const meshNodes = collectMeshNodes(json);
  let triangleCount = 0;

  for (const { node } of meshNodes) {
    const mesh = json.meshes[node.mesh];
    for (const primitive of mesh.primitives || []) {
      if (primitive.mode !== undefined && primitive.mode !== 4) continue;
      if (primitive.attributes?.POSITION === undefined) throw new Error("GLB is missing POSITION.");
      const indices = primitive.indices === undefined ? null : accessorReader(json, bin, primitive.indices);
      const positions = accessorReader(json, bin, primitive.attributes.POSITION);
      triangleCount += Math.floor((indices ? indices.count : positions.count) / 3);
    }
  }

  const out = new ArrayBuffer(84 + triangleCount * 50);
  const bytes = new Uint8Array(out);
  const view = new DataView(out);
  bytes.set(new TextEncoder().encode("Converted from Meshy GLB"));
  view.setUint32(80, triangleCount, true);

  let offset = 84;
  function writeVector(v) {
    view.setFloat32(offset, v[0], true); offset += 4;
    view.setFloat32(offset, v[1], true); offset += 4;
    view.setFloat32(offset, v[2], true); offset += 4;
  }

  for (const { node, world } of meshNodes) {
    const mesh = json.meshes[node.mesh];
    for (const primitive of mesh.primitives || []) {
      if (primitive.mode !== undefined && primitive.mode !== 4) continue;
      const positions = accessorReader(json, bin, primitive.attributes.POSITION);
      const indices = primitive.indices === undefined ? null : accessorReader(json, bin, primitive.indices);
      const count = indices ? indices.count : positions.count;

      for (let i = 0; i + 2 < count; i += 3) {
        const ia = indices ? indices.get(i)[0] : i;
        const ib = indices ? indices.get(i + 1)[0] : i + 1;
        const ic = indices ? indices.get(i + 2)[0] : i + 2;
        const a = transform(world, positions.get(ia));
        const b = transform(world, positions.get(ib));
        const c = transform(world, positions.get(ic));
        writeVector(faceNormal(a, b, c));
        writeVector(a);
        writeVector(b);
        writeVector(c);
        view.setUint16(offset, 0, true);
        offset += 2;
      }
    }
  }

  return out;
}

function readImageBytes(gltf, bin, imageIndex) {
  const image = gltf.images?.[imageIndex];
  if (!image) return null;

  if (image.bufferView !== undefined) {
    const bv = gltf.bufferViews?.[image.bufferView];
    if (!bv) return null;
    const start = bv.byteOffset || 0;
    const length = bv.byteLength || 0;
    const bytes = bin.subarray(start, start + length);
    const mime = image.mimeType || "image/png";
    return { bytes, mime, ext: imageExtFromMime(mime) };
  }

  if (typeof image.uri === "string" && image.uri.startsWith("data:")) {
    const match = image.uri.match(/^data:([^;,]+)?(?:;base64)?,(.*)$/);
    if (!match) return null;
    const mime = match[1] || "image/png";
    const isBase64 = image.uri.includes(";base64,");
    const bytes = isBase64
      ? Uint8Array.from(atob(match[2]), (c) => c.charCodeAt(0))
      : new TextEncoder().encode(decodeURIComponent(match[2]));
    return { bytes, mime, ext: imageExtFromMime(mime) };
  }

  return null;
}

function imageExtFromMime(mime) {
  const lower = String(mime || "").toLowerCase();
  if (lower.includes("jpeg") || lower.includes("jpg")) return "jpg";
  if (lower.includes("webp")) return "webp";
  return "png";
}

function extractMaterialsAndTextures(gltf, bin) {
  const texturesByImageIndex = new Map();
  const textures = [];

  function resolveTexture(textureInfo) {
    if (!textureInfo || textureInfo.index === undefined) return null;
    const tex = gltf.textures?.[textureInfo.index];
    if (!tex || tex.source === undefined) return null;
    if (texturesByImageIndex.has(tex.source)) return texturesByImageIndex.get(tex.source);
    const image = readImageBytes(gltf, bin, tex.source);
    if (!image) return null;
    const idx = textures.length;
    const filename = `texture_${idx}.${image.ext}`;
    const entry = {
      index: idx,
      imageIndex: tex.source,
      filename,
      mime: image.mime,
      bytes: image.bytes,
    };
    textures.push(entry);
    texturesByImageIndex.set(tex.source, entry);
    return entry;
  }

  const materials = (gltf.materials || []).map((mat, i) => {
    const pbr = mat.pbrMetallicRoughness || {};
    return {
      index: i,
      name: sanitizeName(mat.name, `material_${i + 1}`),
      baseColorFactor: Array.isArray(pbr.baseColorFactor) ? pbr.baseColorFactor : [1, 1, 1, 1],
      metallicFactor: typeof pbr.metallicFactor === "number" ? pbr.metallicFactor : 1,
      roughnessFactor: typeof pbr.roughnessFactor === "number" ? pbr.roughnessFactor : 1,
      emissiveFactor: Array.isArray(mat.emissiveFactor) ? mat.emissiveFactor : [0, 0, 0],
      baseColorTexture: resolveTexture(pbr.baseColorTexture),
      metallicRoughnessTexture: resolveTexture(pbr.metallicRoughnessTexture),
      normalTexture: resolveTexture(mat.normalTexture),
      emissiveTexture: resolveTexture(mat.emissiveTexture),
    };
  });

  return { materials, textures };
}

function invertMat4(m) {
  // m is row-major 16-element array; return row-major inverse or identity if singular.
  const out = new Array(16);
  out[0] = m[5]*m[10]*m[15] - m[5]*m[11]*m[14] - m[9]*m[6]*m[15] + m[9]*m[7]*m[14] + m[13]*m[6]*m[11] - m[13]*m[7]*m[10];
  out[4] = -m[4]*m[10]*m[15] + m[4]*m[11]*m[14] + m[8]*m[6]*m[15] - m[8]*m[7]*m[14] - m[12]*m[6]*m[11] + m[12]*m[7]*m[10];
  out[8] = m[4]*m[9]*m[15] - m[4]*m[11]*m[13] - m[8]*m[5]*m[15] + m[8]*m[7]*m[13] + m[12]*m[5]*m[11] - m[12]*m[7]*m[9];
  out[12] = -m[4]*m[9]*m[14] + m[4]*m[10]*m[13] + m[8]*m[5]*m[14] - m[8]*m[6]*m[13] - m[12]*m[5]*m[10] + m[12]*m[6]*m[9];
  out[1] = -m[1]*m[10]*m[15] + m[1]*m[11]*m[14] + m[9]*m[2]*m[15] - m[9]*m[3]*m[14] - m[13]*m[2]*m[11] + m[13]*m[3]*m[10];
  out[5] = m[0]*m[10]*m[15] - m[0]*m[11]*m[14] - m[8]*m[2]*m[15] + m[8]*m[3]*m[14] + m[12]*m[2]*m[11] - m[12]*m[3]*m[10];
  out[9] = -m[0]*m[9]*m[15] + m[0]*m[11]*m[13] + m[8]*m[1]*m[15] - m[8]*m[3]*m[13] - m[12]*m[1]*m[11] + m[12]*m[3]*m[9];
  out[13] = m[0]*m[9]*m[14] - m[0]*m[10]*m[13] - m[8]*m[1]*m[14] + m[8]*m[2]*m[13] + m[12]*m[1]*m[10] - m[12]*m[2]*m[9];
  out[2] = m[1]*m[6]*m[15] - m[1]*m[7]*m[14] - m[5]*m[2]*m[15] + m[5]*m[3]*m[14] + m[13]*m[2]*m[7] - m[13]*m[3]*m[6];
  out[6] = -m[0]*m[6]*m[15] + m[0]*m[7]*m[14] + m[4]*m[2]*m[15] - m[4]*m[3]*m[14] - m[12]*m[2]*m[7] + m[12]*m[3]*m[6];
  out[10] = m[0]*m[5]*m[15] - m[0]*m[7]*m[13] - m[4]*m[1]*m[15] + m[4]*m[3]*m[13] + m[12]*m[1]*m[7] - m[12]*m[3]*m[5];
  out[14] = -m[0]*m[5]*m[14] + m[0]*m[6]*m[13] + m[4]*m[1]*m[14] - m[4]*m[2]*m[13] - m[12]*m[1]*m[6] + m[12]*m[2]*m[5];
  out[3] = -m[1]*m[6]*m[11] + m[1]*m[7]*m[10] + m[5]*m[2]*m[11] - m[5]*m[3]*m[10] - m[9]*m[2]*m[7] + m[9]*m[3]*m[6];
  out[7] = m[0]*m[6]*m[11] - m[0]*m[7]*m[10] - m[4]*m[2]*m[11] + m[4]*m[3]*m[10] + m[8]*m[2]*m[7] - m[8]*m[3]*m[6];
  out[11] = -m[0]*m[5]*m[11] + m[0]*m[7]*m[9] + m[4]*m[1]*m[11] - m[4]*m[3]*m[9] - m[8]*m[1]*m[7] + m[8]*m[3]*m[5];
  out[15] = m[0]*m[5]*m[10] - m[0]*m[6]*m[9] - m[4]*m[1]*m[10] + m[4]*m[2]*m[9] + m[8]*m[1]*m[6] - m[8]*m[2]*m[5];
  let det = m[0]*out[0] + m[1]*out[4] + m[2]*out[8] + m[3]*out[12];
  if (!Number.isFinite(det) || Math.abs(det) < 1e-12) {
    return [1,0,0,0, 0,1,0,0, 0,0,1,0, 0,0,0,1];
  }
  det = 1 / det;
  for (let i = 0; i < 16; i++) out[i] *= det;
  return out;
}

function rowMajorToColMajor(m) {
  return [
    m[0], m[4], m[8], m[12],
    m[1], m[5], m[9], m[13],
    m[2], m[6], m[10], m[14],
    m[3], m[7], m[11], m[15],
  ];
}

function colMajorToRowMajor(m) {
  return [
    m[0], m[4], m[8], m[12],
    m[1], m[5], m[9], m[13],
    m[2], m[6], m[10], m[14],
    m[3], m[7], m[11], m[15],
  ];
}

function collectNodeParents(gltf) {
  const parents = new Map();
  (gltf.nodes || []).forEach((node, idx) => {
    for (const child of node.children || []) parents.set(child, idx);
  });
  return parents;
}

function collectNodeWorldMatrices(gltf) {
  const world = new Map();
  const identity = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
  const scene = gltf.scenes?.[gltf.scene || 0];
  function visit(index, parent) {
    const node = gltf.nodes?.[index];
    if (!node) return;
    const mat = multiply(parent, matrixFromNode(node));
    world.set(index, mat);
    for (const child of node.children || []) visit(child, mat);
  }
  for (const index of scene?.nodes || []) visit(index, identity);
  return world;
}

function extractSkins(gltf, bin) {
  const nodeParents = collectNodeParents(gltf);
  const nodeWorlds = collectNodeWorldMatrices(gltf);
  const identity = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

  return (gltf.skins || []).map((skin, skinIdx) => {
    const joints = skin.joints || [];
    const jointSet = new Set(joints);
    const ibmReader = skin.inverseBindMatrices !== undefined
      ? accessorReader(gltf, bin, skin.inverseBindMatrices)
      : null;

    const jointInfos = joints.map((nodeIndex, jIdx) => {
      const node = gltf.nodes?.[nodeIndex] || {};
      const parentNodeIndex = nodeParents.get(nodeIndex);
      const localParentJoint = parentNodeIndex !== undefined && jointSet.has(parentNodeIndex)
        ? parentNodeIndex
        : null;
      const worldMat = nodeWorlds.get(nodeIndex) || identity;
      const ibmCol = ibmReader ? ibmReader.get(jIdx) : rowMajorToColMajor(invertMat4(worldMat));
      const ibmRow = colMajorToRowMajor(ibmCol);
      return {
        nodeIndex,
        parentJointNodeIndex: localParentJoint,
        name: sanitizeName(node.name, `joint_${skinIdx}_${jIdx}`),
        translation: node.translation || [0, 0, 0],
        worldMatrixCol: rowMajorToColMajor(worldMat),
        inverseBindRow: ibmRow,
        inverseBindCol: ibmCol,
      };
    });

    return {
      index: skinIdx,
      name: sanitizeName(skin.name, `skin_${skinIdx + 1}`),
      joints: jointInfos,
    };
  });
}

function inspectGlbFeatures(buffer) {
  try {
    const { json } = readGlb(buffer, { jsonOnly: true });
    return {
      hasTextures: Boolean(
        (json.images && json.images.length > 0) ||
        (json.textures && json.textures.length > 0)
      ),
      hasRig: Boolean(
        (json.skins && json.skins.length > 0) ||
        (json.animations && json.animations.length > 0)
      ),
    };
  } catch {
    return { hasTextures: false, hasRig: false };
  }
}

function extractSceneData(buffer) {
  const { json, bin } = readGlb(buffer);
  const { materials, textures } = extractMaterialsAndTextures(json, bin);
  const skins = extractSkins(json, bin);
  const meshNodes = collectMeshNodes(json);
  const meshes = [];

  for (const { node, world } of meshNodes) {
    const mesh = json.meshes[node.mesh];
    const skinIndex = node.skin !== undefined ? node.skin : null;
    for (let primitiveIndex = 0; primitiveIndex < (mesh.primitives || []).length; primitiveIndex++) {
      const primitive = mesh.primitives[primitiveIndex];
      if (primitive.mode !== undefined && primitive.mode !== 4) continue;
      if (primitive.attributes?.POSITION === undefined) throw new Error("GLB is missing POSITION.");

      const positionsReader = accessorReader(json, bin, primitive.attributes.POSITION);
      const normalsReader = primitive.attributes?.NORMAL !== undefined
        ? accessorReader(json, bin, primitive.attributes.NORMAL)
        : null;
      const uvsReader = primitive.attributes?.TEXCOORD_0 !== undefined
        ? accessorReader(json, bin, primitive.attributes.TEXCOORD_0)
        : null;
      const jointsReader = primitive.attributes?.JOINTS_0 !== undefined
        ? accessorReader(json, bin, primitive.attributes.JOINTS_0)
        : null;
      const weightsReader = primitive.attributes?.WEIGHTS_0 !== undefined
        ? accessorReader(json, bin, primitive.attributes.WEIGHTS_0)
        : null;
      const indicesReader = primitive.indices === undefined
        ? null
        : accessorReader(json, bin, primitive.indices);

      const vertices = [];
      const normals = [];
      const uvs = [];
      const joints = [];
      const weights = [];
      for (let i = 0; i < positionsReader.count; i++) {
        vertices.push(transform(world, positionsReader.get(i)));
        if (normalsReader) {
          const n = normalsReader.get(i);
          const tx = world[0] * n[0] + world[1] * n[1] + world[2] * n[2];
          const ty = world[4] * n[0] + world[5] * n[1] + world[6] * n[2];
          const tz = world[8] * n[0] + world[9] * n[1] + world[10] * n[2];
          const len = Math.hypot(tx, ty, tz) || 1;
          normals.push([tx / len, ty / len, tz / len]);
        }
        if (uvsReader) uvs.push(uvsReader.get(i));
        if (jointsReader && weightsReader) {
          joints.push(jointsReader.get(i));
          weights.push(weightsReader.get(i));
        }
      }

      const indices = [];
      const count = indicesReader ? indicesReader.count : positionsReader.count;
      for (let i = 0; i + 2 < count; i += 3) {
        const a = indicesReader ? indicesReader.get(i)[0] : i;
        const b = indicesReader ? indicesReader.get(i + 1)[0] : i + 1;
        const c = indicesReader ? indicesReader.get(i + 2)[0] : i + 2;
        indices.push(a, b, c);
      }

      if (!indices.length) continue;
      const baseName = sanitizeName(mesh.name || node.name, `mesh_${meshes.length + 1}`);
      meshes.push({
        name: `${baseName}_${primitiveIndex + 1}`,
        vertices,
        normals: normals.length === vertices.length ? normals : null,
        uvs: uvs.length === vertices.length ? uvs : null,
        joints: joints.length === vertices.length ? joints : null,
        weights: weights.length === vertices.length ? weights : null,
        skinIndex,
        materialIndex: primitive.material !== undefined ? primitive.material : null,
        indices,
      });
    }
  }

  if (!meshes.length) throw new Error("GLB does not contain triangle meshes.");
  return {
    meshes,
    materials,
    textures,
    skins,
    hasTextures: textures.length > 0,
    hasRig: Boolean(skins.length > 0 || (json.animations && json.animations.length > 0)),
  };
}

function glbToObjOrZip(buffer) {
  const { meshes, materials, textures } = extractSceneData(buffer);
  const useMtl = materials.length > 0 && textures.length > 0;
  const writer = createChunkedTextWriter();
  writer.write("# Converted from Meshy GLB\n");
  if (useMtl) writer.write("mtllib model.mtl\n");

  let vertexOffset = 0;
  let normalOffset = 0;
  let uvOffset = 0;

  for (const mesh of meshes) {
    writer.write(`o ${mesh.name}\n`);
    const mat = mesh.materialIndex !== null ? materials[mesh.materialIndex] : null;
    if (useMtl && mat) writer.write(`usemtl ${mat.name}\n`);

    for (const v of mesh.vertices) {
      writer.write(`v ${v[0]} ${v[1]} ${v[2]}\n`);
    }
    if (mesh.uvs) {
      for (const uv of mesh.uvs) {
        writer.write(`vt ${uv[0]} ${1 - uv[1]}\n`);
      }
    }
    if (mesh.normals) {
      for (const n of mesh.normals) {
        writer.write(`vn ${n[0]} ${n[1]} ${n[2]}\n`);
      }
    }

    const hasUv = Boolean(mesh.uvs);
    const hasNorm = Boolean(mesh.normals);
    const indices = mesh.indices;
    for (let i = 0; i < indices.length; i += 3) {
      const ia = indices[i], ib = indices[i + 1], ic = indices[i + 2];
      if (hasUv && hasNorm) {
        writer.write(
          `f ${ia + vertexOffset + 1}/${ia + uvOffset + 1}/${ia + normalOffset + 1} ` +
          `${ib + vertexOffset + 1}/${ib + uvOffset + 1}/${ib + normalOffset + 1} ` +
          `${ic + vertexOffset + 1}/${ic + uvOffset + 1}/${ic + normalOffset + 1}\n`
        );
      } else if (hasUv) {
        writer.write(
          `f ${ia + vertexOffset + 1}/${ia + uvOffset + 1} ` +
          `${ib + vertexOffset + 1}/${ib + uvOffset + 1} ` +
          `${ic + vertexOffset + 1}/${ic + uvOffset + 1}\n`
        );
      } else if (hasNorm) {
        writer.write(
          `f ${ia + vertexOffset + 1}//${ia + normalOffset + 1} ` +
          `${ib + vertexOffset + 1}//${ib + normalOffset + 1} ` +
          `${ic + vertexOffset + 1}//${ic + normalOffset + 1}\n`
        );
      } else {
        writer.write(`f ${ia + vertexOffset + 1} ${ib + vertexOffset + 1} ${ic + vertexOffset + 1}\n`);
      }
    }

    vertexOffset += mesh.vertices.length;
    if (hasUv) uvOffset += mesh.uvs.length;
    if (hasNorm) normalOffset += mesh.normals.length;
  }

  const objBytes = writer.toUint8Array();
  if (!useMtl) {
    return {
      output: objBytes.buffer,
      extension: "obj",
      mimeType: "model/obj",
      hasTextures: false,
      hasRig: false,
    };
  }

  const mtlLines = ["# Converted from Meshy GLB"];
  for (const mat of materials) {
    const [r, g, b, a] = mat.baseColorFactor;
    mtlLines.push(
      `newmtl ${mat.name}`,
      `Kd ${r} ${g} ${b}`,
      `d ${a}`,
      `Pm ${mat.metallicFactor}`,
      `Pr ${mat.roughnessFactor}`,
    );
    if (mat.emissiveFactor.some((v) => v > 0)) {
      mtlLines.push(`Ke ${mat.emissiveFactor[0]} ${mat.emissiveFactor[1]} ${mat.emissiveFactor[2]}`);
    }
    if (mat.baseColorTexture) mtlLines.push(`map_Kd ${mat.baseColorTexture.filename}`);
    if (mat.normalTexture) mtlLines.push(`map_Bump ${mat.normalTexture.filename}`);
    if (mat.emissiveTexture) mtlLines.push(`map_Ke ${mat.emissiveTexture.filename}`);
    mtlLines.push("");
  }

  const files = [
    { name: "model.obj", data: objBytes },
    { name: "model.mtl", data: mtlLines.join("\n") },
    ...textures.map((tex) => ({ name: tex.filename, data: tex.bytes })),
  ];

  return {
    output: buildZipStore(files),
    extension: "zip",
    mimeType: "application/zip",
    hasTextures: true,
    hasRig: false,
  };
}

function xmlEscape(text) {
  return String(text)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function sanitizeName(value, fallback) {
  const cleaned = String(value || fallback).replace(/[^a-z0-9_.-]+/gi, "_");
  return /^[a-z_]/i.test(cleaned) ? cleaned : `_${cleaned}`;
}

function extractTriangleMeshes(buffer) {
  const { json, bin } = readGlb(buffer);
  const meshNodes = collectMeshNodes(json);
  const meshes = [];

  for (const { node, world } of meshNodes) {
    const mesh = json.meshes[node.mesh];
    for (let primitiveIndex = 0; primitiveIndex < (mesh.primitives || []).length; primitiveIndex++) {
      const primitive = mesh.primitives[primitiveIndex];
      if (primitive.mode !== undefined && primitive.mode !== 4) continue;
      if (primitive.attributes?.POSITION === undefined) throw new Error("GLB is missing POSITION.");

      const positionsReader = accessorReader(json, bin, primitive.attributes.POSITION);
      const normalsReader = primitive.attributes?.NORMAL !== undefined
        ? accessorReader(json, bin, primitive.attributes.NORMAL)
        : null;
      const uvsReader = primitive.attributes?.TEXCOORD_0 !== undefined
        ? accessorReader(json, bin, primitive.attributes.TEXCOORD_0)
        : null;
      const indicesReader = primitive.indices === undefined
        ? null
        : accessorReader(json, bin, primitive.indices);

      const vertices = [];
      const normals = [];
      const uvs = [];
      for (let i = 0; i < positionsReader.count; i++) {
        vertices.push(transform(world, positionsReader.get(i)));
        if (normalsReader) {
          const n = normalsReader.get(i);
          const tx = world[0] * n[0] + world[1] * n[1] + world[2] * n[2];
          const ty = world[4] * n[0] + world[5] * n[1] + world[6] * n[2];
          const tz = world[8] * n[0] + world[9] * n[1] + world[10] * n[2];
          const len = Math.hypot(tx, ty, tz) || 1;
          normals.push([tx / len, ty / len, tz / len]);
        }
        if (uvsReader) {
          uvs.push(uvsReader.get(i));
        }
      }

      const indices = [];
      const count = indicesReader ? indicesReader.count : positionsReader.count;
      for (let i = 0; i + 2 < count; i += 3) {
        const a = indicesReader ? indicesReader.get(i)[0] : i;
        const b = indicesReader ? indicesReader.get(i + 1)[0] : i + 1;
        const c = indicesReader ? indicesReader.get(i + 2)[0] : i + 2;
        indices.push(a, b, c);
      }

      if (!indices.length) continue;
      const baseName = sanitizeName(mesh.name || node.name, `mesh_${meshes.length + 1}`);
      meshes.push({
        name: `${baseName}_${primitiveIndex + 1}`,
        vertices,
        normals: normals.length === vertices.length ? normals : null,
        uvs: uvs.length === vertices.length ? uvs : null,
        indices,
      });
    }
  }

  if (!meshes.length) throw new Error("GLB does not contain triangle meshes.");
  return meshes;
}

const crcTable = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(bytes) {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    c = crcTable[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function buildZipStore(files, alignTo = 0) {
  const encoder = new TextEncoder();
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const file of files) {
    const nameBytes = encoder.encode(file.name);
    const data = file.data instanceof Uint8Array ? file.data : encoder.encode(file.data);
    const crc = crc32(data);

    let extra = new Uint8Array(0);
    if (alignTo > 0) {
      const base = offset + 30 + nameBytes.length;
      let pad = (alignTo - (base % alignTo)) % alignTo;
      if (pad > 0 && pad < 4) pad += alignTo;
      if (pad >= 4) {
        extra = new Uint8Array(pad);
        const extraView = new DataView(extra.buffer);
        extraView.setUint16(0, 0x1986, true);
        extraView.setUint16(2, pad - 4, true);
      }
    }

    const localHeader = new Uint8Array(30);
    const lh = new DataView(localHeader.buffer);
    lh.setUint32(0, 0x04034b50, true);
    lh.setUint16(4, 20, true);
    lh.setUint16(6, 0, true);
    lh.setUint16(8, 0, true); // STORE (uncompressed)
    lh.setUint16(10, 0, true);
    lh.setUint16(12, 0, true);
    lh.setUint32(14, crc, true);
    lh.setUint32(18, data.length, true);
    lh.setUint32(22, data.length, true);
    lh.setUint16(26, nameBytes.length, true);
    lh.setUint16(28, extra.length, true);

    const centralHeader = new Uint8Array(46);
    const ch = new DataView(centralHeader.buffer);
    ch.setUint32(0, 0x02014b50, true);
    ch.setUint16(4, 20, true);
    ch.setUint16(6, 20, true);
    ch.setUint16(8, 0, true);
    ch.setUint16(10, 0, true);
    ch.setUint16(12, 0, true);
    ch.setUint16(14, 0, true);
    ch.setUint32(16, crc, true);
    ch.setUint32(20, data.length, true);
    ch.setUint32(24, data.length, true);
    ch.setUint16(28, nameBytes.length, true);
    ch.setUint16(30, 0, true);
    ch.setUint16(32, 0, true);
    ch.setUint16(34, 0, true);
    ch.setUint16(36, 0, true);
    ch.setUint32(38, 0, true);
    ch.setUint32(42, offset, true);

    localParts.push(localHeader, nameBytes, extra, data);
    centralParts.push(centralHeader, nameBytes);
    offset += localHeader.length + nameBytes.length + extra.length + data.length;
  }

  const centralOffset = offset;
  let centralSize = 0;
  for (const part of centralParts) centralSize += part.length;

  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(4, 0, true);
  ev.setUint16(6, 0, true);
  ev.setUint16(8, files.length, true);
  ev.setUint16(10, files.length, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, centralOffset, true);
  ev.setUint16(20, 0, true);

  const total = offset + centralSize + eocd.length;
  const out = new Uint8Array(total);
  let pos = 0;
  for (const part of [...localParts, ...centralParts, eocd]) {
    out.set(part, pos);
    pos += part.length;
  }
  return out.buffer;
}

function createChunkedTextWriter(flushChars = 262144) {
  const encoder = new TextEncoder();
  const chunks = [];
  let buf = "";
  let totalBytes = 0;

  function flush() {
    if (!buf) return;
    const bytes = encoder.encode(buf);
    chunks.push(bytes);
    totalBytes += bytes.length;
    buf = "";
  }

  return {
    write(str) {
      buf += str;
      if (buf.length >= flushChars) flush();
    },
    toUint8Array() {
      flush();
      const out = new Uint8Array(totalBytes);
      let pos = 0;
      for (const chunk of chunks) {
        out.set(chunk, pos);
        pos += chunk.length;
      }
      return out;
    },
    toArrayBuffer() {
      return this.toUint8Array().buffer;
    },
  };
}

function fmtNum(n) {
  return Number.isFinite(n) ? Number(n.toFixed(6)) : 0;
}

function glbTo3mf(buffer) {
  const meshes = extractTriangleMeshes(buffer);
  const writer = createChunkedTextWriter();
  const itemLines = [];

  writer.write(
    `<?xml version="1.0" encoding="UTF-8"?>\n` +
    `<model unit="meter" xml:lang="en-US" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">\n` +
    `  <metadata name="Title">Converted from Meshy GLB</metadata>\n` +
    `  <resources>\n`
  );

  for (let i = 0; i < meshes.length; i++) {
    const mesh = meshes[i];
    const id = i + 1;
    writer.write(`    <object id="${id}" name="${xmlEscape(mesh.name)}" type="model">\n      <mesh>\n        <vertices>\n`);
    for (let v = 0; v < mesh.vertices.length; v++) {
      const p = mesh.vertices[v];
      writer.write(`          <vertex x="${p[0]}" y="${p[1]}" z="${p[2]}" />\n`);
    }
    writer.write(`        </vertices>\n        <triangles>\n`);
    for (let t = 0; t < mesh.indices.length; t += 3) {
      writer.write(`          <triangle v1="${mesh.indices[t]}" v2="${mesh.indices[t + 1]}" v3="${mesh.indices[t + 2]}" />\n`);
    }
    writer.write(`        </triangles>\n      </mesh>\n    </object>\n`);
    itemLines.push(`    <item objectid="${id}" />`);
  }

  writer.write(`  </resources>\n  <build>\n${itemLines.join("\n")}\n  </build>\n</model>\n`);

  const contentTypes = `<?xml version="1.0" encoding="UTF-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml" />
  <Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml" />
</Types>
`;

  const rels = `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Target="/3D/3dmodel.model" Id="rel0" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel" />
</Relationships>
`;

  return buildZipStore([
    { name: "[Content_Types].xml", data: contentTypes },
    { name: "_rels/.rels", data: rels },
    { name: "3D/3dmodel.model", data: writer.toUint8Array() },
  ]);
}

function glbToDxf(buffer) {
  const meshes = extractTriangleMeshes(buffer);
  const writer = createChunkedTextWriter();
  writer.write("0\nSECTION\n2\nHEADER\n9\n$ACADVER\n1\nAC1009\n0\nENDSEC\n0\nSECTION\n2\nENTITIES\n");

  for (const mesh of meshes) {
    const verts = mesh.vertices;
    const indices = mesh.indices;
    for (let i = 0; i < indices.length; i += 3) {
      const a = verts[indices[i]];
      const b = verts[indices[i + 1]];
      const c = verts[indices[i + 2]];
      const cx = fmtNum(c[0]), cy = fmtNum(c[1]), cz = fmtNum(c[2]);
      writer.write(
        `0\n3DFACE\n8\n0\n` +
        `10\n${fmtNum(a[0])}\n20\n${fmtNum(a[1])}\n30\n${fmtNum(a[2])}\n` +
        `11\n${fmtNum(b[0])}\n21\n${fmtNum(b[1])}\n31\n${fmtNum(b[2])}\n` +
        `12\n${cx}\n22\n${cy}\n32\n${cz}\n` +
        `13\n${cx}\n23\n${cy}\n33\n${cz}\n`
      );
    }
  }

  writer.write("0\nENDSEC\n0\nEOF\n");
  return writer.toArrayBuffer();
}

function glbToFbx(buffer) {
  const { meshes, materials, textures, skins, hasTextures, hasRig } = extractSceneData(buffer);
  const geometryBlocks = [];
  const modelBlocks = [];
  const materialBlocks = [];
  const textureBlocks = [];
  const videoBlocks = [];
  const nodeAttrBlocks = [];
  const deformerBlocks = [];
  const connections = [];

  let nextId = 1000000;
  const allocId = () => ++nextId;

  const modelIdByMeshIndex = [];
  const geomIdByMeshIndex = [];
  const materialIdByIndex = new Map();
  const videoIdByTexIndex = new Map();
  const textureIdByTexIndex = new Map();
  const jointModelIdBySkinAndNode = new Map();

  let modelCount = 0;
  let geomCount = 0;
  let materialCount = 0;
  let textureCount = 0;
  let videoCount = 0;
  let nodeAttrCount = 0;
  let deformerCount = 0;

  // Materials, Videos & Textures
  if (materials.length > 0) {
    for (const tex of textures) {
      const vidId = allocId();
      const texId = allocId();
      videoIdByTexIndex.set(tex.index, vidId);
      textureIdByTexIndex.set(tex.index, texId);
      videoCount++;
      textureCount++;

      videoBlocks.push(
        `\tVideo: ${vidId}, "Video::${tex.filename}", "Clip" {`,
        `\t\tType: "Clip"`,
        `\t\tFileName: "${tex.filename}"`,
        `\t\tRelativeFilename: "${tex.filename}"`,
        `\t}`,
      );

      textureBlocks.push(
        `\tTexture: ${texId}, "Texture::${tex.filename}", "" {`,
        `\t\tType: "TextureVideoClip"`,
        `\t\tVersion: 202`,
        `\t\tTextureName: "Texture::${tex.filename}"`,
        `\t\tFileName: "${tex.filename}"`,
        `\t\tRelativeFilename: "${tex.filename}"`,
        `\t\tModelUVTranslation: 0,0`,
        `\t\tModelUVScaling: 1,1`,
        `\t}`,
      );

      connections.push(
        `\t;Video::${tex.filename}, Texture::${tex.filename}`,
        `\tC: "OO",${vidId},${texId}`,
      );
    }

    for (const mat of materials) {
      const matId = allocId();
      materialIdByIndex.set(mat.index, matId);
      materialCount++;
      const [r, g, b] = mat.baseColorFactor;
      const [er, eg, eb] = mat.emissiveFactor;

      materialBlocks.push(
        `\tMaterial: ${matId}, "Material::${mat.name}", "" {`,
        `\t\tVersion: 102`,
        `\t\tShadingModel: "phong"`,
        `\t\tMultiLayer: 0`,
        `\t\tProperties70:  {`,
        `\t\t\tP: "DiffuseColor", "Color", "", "A",${r},${g},${b}`,
        `\t\t\tP: "EmissiveColor", "Color", "", "A",${er},${eg},${eb}`,
        `\t\t\tP: "Shininess", "Number", "", "A",${Math.max(1, (1 - mat.roughnessFactor) * 100)}`,
        `\t\t}`,
        `\t}`,
      );

      if (mat.baseColorTexture) {
        const texId = textureIdByTexIndex.get(mat.baseColorTexture.index);
        if (texId) {
          connections.push(`\tC: "OP",${texId},${matId},"DiffuseColor"`);
        }
      }
      if (mat.normalTexture) {
        const texId = textureIdByTexIndex.get(mat.normalTexture.index);
        if (texId) {
          connections.push(`\tC: "OP",${texId},${matId},"NormalMap"`);
        }
      }
      if (mat.emissiveTexture) {
        const texId = textureIdByTexIndex.get(mat.emissiveTexture.index);
        if (texId) {
          connections.push(`\tC: "OP",${texId},${matId},"EmissiveColor"`);
        }
      }
    }
  }

  // Skeleton joints (LimbNode)
  for (const skin of skins) {
    for (const joint of skin.joints) {
      const attrId = allocId();
      const jModelId = allocId();
      nodeAttrCount++;
      modelCount++;
      jointModelIdBySkinAndNode.set(`${skin.index}:${joint.nodeIndex}`, jModelId);

      nodeAttrBlocks.push(
        `\tNodeAttribute: ${attrId}, "NodeAttribute::${joint.name}", "LimbNode" {`,
        `\t\tTypeFlags: "Skeleton"`,
        `\t}`,
      );

      const [tx, ty, tz] = joint.translation || [0, 0, 0];
      modelBlocks.push(
        `\tModel: ${jModelId}, "Model::${joint.name}", "LimbNode" {`,
        `\t\tVersion: 232`,
        `\t\tProperties70:  {`,
        `\t\t\tP: "Lcl Translation", "Lcl Translation", "", "A",${tx},${ty},${tz}`,
        `\t\t}`,
        `\t\tShading: Y`,
        `\t\tCulling: "CullingOff"`,
        `\t}`,
      );

      connections.push(`\tC: "OO",${attrId},${jModelId}`);
    }

    for (const joint of skin.joints) {
      const jModelId = jointModelIdBySkinAndNode.get(`${skin.index}:${joint.nodeIndex}`);
      const parentModelId = joint.parentJointNodeIndex !== null
        ? jointModelIdBySkinAndNode.get(`${skin.index}:${joint.parentJointNodeIndex}`)
        : 0;
      connections.push(`\tC: "OO",${jModelId},${parentModelId || 0}`);
    }
  }

  // Meshes
  for (let i = 0; i < meshes.length; i++) {
    const mesh = meshes[i];
    const geomId = allocId();
    const modelId = allocId();
    geomIdByMeshIndex.push(geomId);
    modelIdByMeshIndex.push(modelId);
    geomCount++;
    modelCount++;

    const flatVerts = [];
    for (const v of mesh.vertices) flatVerts.push(v[0], v[1], v[2]);

    const polyIndices = [];
    for (let t = 0; t < mesh.indices.length; t += 3) {
      polyIndices.push(mesh.indices[t], mesh.indices[t + 1], -mesh.indices[t + 2] - 1);
    }

    const layerSections = [];
    const layerElements = [];

    if (mesh.normals) {
      const flatNormals = [];
      for (const n of mesh.normals) flatNormals.push(n[0], n[1], n[2]);
      layerSections.push(
        `\t\tLayerElementNormal: 0 {`,
        `\t\t\tVersion: 101`,
        `\t\t\tName: ""`,
        `\t\t\tMappingInformationType: "ByVertice"`,
        `\t\t\tReferenceInformationType: "Direct"`,
        `\t\t\tNormals: *${flatNormals.length} {`,
        `\t\t\t\ta: ${flatNormals.join(",")}`,
        `\t\t\t}`,
        `\t\t}`,
      );
      layerElements.push(
        `\t\t\tLayerElement:  {`,
        `\t\t\t\tType: "LayerElementNormal"`,
        `\t\t\t\tTypedIndex: 0`,
        `\t\t\t}`,
      );
    }

    if (mesh.uvs) {
      const flatUvs = [];
      for (const uv of mesh.uvs) flatUvs.push(uv[0], 1 - uv[1]);
      layerSections.push(
        `\t\tLayerElementUV: 0 {`,
        `\t\t\tVersion: 101`,
        `\t\t\tName: "UVMap"`,
        `\t\t\tMappingInformationType: "ByVertice"`,
        `\t\t\tReferenceInformationType: "Direct"`,
        `\t\t\tUV: *${flatUvs.length} {`,
        `\t\t\t\ta: ${flatUvs.join(",")}`,
        `\t\t\t}`,
        `\t\t}`,
      );
      layerElements.push(
        `\t\t\tLayerElement:  {`,
        `\t\t\t\tType: "LayerElementUV"`,
        `\t\t\t\tTypedIndex: 0`,
        `\t\t\t}`,
      );
    }

    if (mesh.materialIndex !== null && materialIdByIndex.has(mesh.materialIndex)) {
      layerSections.push(
        `\t\tLayerElementMaterial: 0 {`,
        `\t\t\tVersion: 101`,
        `\t\t\tName: ""`,
        `\t\t\tMappingInformationType: "AllSame"`,
        `\t\t\tReferenceInformationType: "IndexToDirect"`,
        `\t\t\tMaterials: *1 {`,
        `\t\t\t\ta: 0`,
        `\t\t\t}`,
        `\t\t}`,
      );
      layerElements.push(
        `\t\t\tLayerElement:  {`,
        `\t\t\t\tType: "LayerElementMaterial"`,
        `\t\t\t\tTypedIndex: 0`,
        `\t\t\t}`,
      );
    }

    geometryBlocks.push(
      `\tGeometry: ${geomId}, "Geometry::${mesh.name}", "Mesh" {`,
      `\t\tVertices: *${flatVerts.length} {`,
      `\t\t\ta: ${flatVerts.join(",")}`,
      `\t\t}`,
      `\t\tPolygonVertexIndex: *${polyIndices.length} {`,
      `\t\t\ta: ${polyIndices.join(",")}`,
      `\t\t}`,
      `\t\tGeometryVersion: 124`,
      ...layerSections,
      `\t\tLayer: 0 {`,
      `\t\t\tVersion: 100`,
      ...layerElements,
      `\t\t}`,
      `\t}`,
    );

    modelBlocks.push(
      `\tModel: ${modelId}, "Model::${mesh.name}", "Mesh" {`,
      `\t\tVersion: 232`,
      `\t\tProperties70:  {`,
      `\t\t\tP: "ScalingMax", "Vector3D", "Vector", "",0,0,0`,
      `\t\t\tP: "DefaultAttributeIndex", "int", "Integer", "",0`,
      `\t\t}`,
      `\t\tShading: T`,
      `\t\tCulling: "CullingOff"`,
      `\t}`,
    );

    connections.push(
      `\t;Geometry::${mesh.name}, Model::${mesh.name}`,
      `\tC: "OO",${geomId},${modelId}`,
      `\t;Model::${mesh.name}, Model::RootNode`,
      `\tC: "OO",${modelId},0`,
    );

    if (mesh.materialIndex !== null && materialIdByIndex.has(mesh.materialIndex)) {
      const matId = materialIdByIndex.get(mesh.materialIndex);
      connections.push(`\tC: "OO",${matId},${modelId}`);
    }

    // Skinning / Clusters
    if (mesh.skinIndex !== null && mesh.joints && mesh.weights && skins[mesh.skinIndex]) {
      const skin = skins[mesh.skinIndex];
      const skinDeformerId = allocId();
      deformerCount++;

      deformerBlocks.push(
        `\tDeformer: ${skinDeformerId}, "Deformer::${skin.name}_${mesh.name}", "Skin" {`,
        `\t\tVersion: 101`,
        `\t\tLink_DeformAcuracy: 50`,
        `\t}`,
      );
      connections.push(`\tC: "OO",${skinDeformerId},${geomId}`);

      const perJoint = skin.joints.map(() => ({ indices: [], weights: [] }));
      for (let vIdx = 0; vIdx < mesh.joints.length; vIdx++) {
        const j4 = mesh.joints[vIdx];
        const w4 = mesh.weights[vIdx];
        for (let k = 0; k < 4; k++) {
          const jSlot = j4[k];
          const w = w4[k];
          if (w > 1e-6 && perJoint[jSlot]) {
            perJoint[jSlot].indices.push(vIdx);
            perJoint[jSlot].weights.push(w);
          }
        }
      }

      for (let jSlot = 0; jSlot < skin.joints.length; jSlot++) {
        const influence = perJoint[jSlot];
        if (!influence.indices.length) continue;
        const joint = skin.joints[jSlot];
        const jModelId = jointModelIdBySkinAndNode.get(`${skin.index}:${joint.nodeIndex}`);
        if (!jModelId) continue;
        const clusterId = allocId();
        deformerCount++;

        deformerBlocks.push(
          `\tDeformer: ${clusterId}, "SubDeformer::${joint.name}", "Cluster" {`,
          `\t\tVersion: 100`,
          `\t\tUserData: "", ""`,
          `\t\tIndexes: *${influence.indices.length} {`,
          `\t\t\ta: ${influence.indices.join(",")}`,
          `\t\t}`,
          `\t\tWeights: *${influence.weights.length} {`,
          `\t\t\ta: ${influence.weights.join(",")}`,
          `\t\t}`,
          `\t\tTransform: *16 {`,
          `\t\t\ta: ${joint.inverseBindCol.join(",")}`,
          `\t\t}`,
          `\t\tTransformLink: *16 {`,
          `\t\t\ta: ${joint.worldMatrixCol.join(",")}`,
          `\t\t}`,
          `\t}`,
        );

        connections.push(
          `\tC: "OO",${clusterId},${skinDeformerId}`,
          `\tC: "OO",${jModelId},${clusterId}`,
        );
      }
    }
  }

  const defEntries = [
    `\tObjectType: "Model" {\n\t\tCount: ${modelCount}\n\t}`,
    `\tObjectType: "Geometry" {\n\t\tCount: ${geomCount}\n\t}`,
  ];
  if (materialCount) defEntries.push(`\tObjectType: "Material" {\n\t\tCount: ${materialCount}\n\t}`);
  if (textureCount) defEntries.push(`\tObjectType: "Texture" {\n\t\tCount: ${textureCount}\n\t}`);
  if (videoCount) defEntries.push(`\tObjectType: "Video" {\n\t\tCount: ${videoCount}\n\t}`);
  if (nodeAttrCount) defEntries.push(`\tObjectType: "NodeAttribute" {\n\t\tCount: ${nodeAttrCount}\n\t}`);
  if (deformerCount) defEntries.push(`\tObjectType: "Deformer" {\n\t\tCount: ${deformerCount}\n\t}`);
  const totalDefCount = modelCount + geomCount + materialCount + textureCount + videoCount + nodeAttrCount + deformerCount;

  const fbx = [
    `; FBX 7.4.0 project file`,
    `; Converted from Meshy GLB`,
    `FBXHeaderExtension:  {`,
    `\tFBXHeaderVersion: 1003`,
    `\tFBXVersion: 7400`,
    `\tEncryptionType: 0`,
    `}`,
    `GlobalSettings:  {`,
    `\tVersion: 1000`,
    `\tProperties70:  {`,
    `\t\tP: "UpAxis", "int", "Integer", "",1`,
    `\t\tP: "UpAxisSign", "int", "Integer", "",1`,
    `\t\tP: "FrontAxis", "int", "Integer", "",2`,
    `\t\tP: "FrontAxisSign", "int", "Integer", "",1`,
    `\t\tP: "CoordAxis", "int", "Integer", "",0`,
    `\t\tP: "CoordAxisSign", "int", "Integer", "",1`,
    `\t\tP: "UnitScaleFactor", "double", "Number", "",100`,
    `\t}`,
    `}`,
    `Definitions:  {`,
    `\tVersion: 100`,
    `\tCount: ${totalDefCount}`,
    ...defEntries,
    `}`,
    `Objects:  {`,
    ...nodeAttrBlocks,
    ...geometryBlocks,
    ...modelBlocks,
    ...materialBlocks,
    ...textureBlocks,
    ...videoBlocks,
    ...deformerBlocks,
    `}`,
    `Connections:  {`,
    ...connections,
    `}`,
    ``,
  ].join("\n");

  return {
    output: new TextEncoder().encode(fbx).buffer,
    extension: "fbx",
    mimeType: "application/octet-stream",
    hasTextures,
    hasRig,
  };
}

function glbToUsdz(buffer) {
  const { meshes, materials, textures, hasTextures, hasRig } = extractSceneData(buffer);
  const lines = [
    `#usda 1.0`,
    `(`,
    `    defaultPrim = "Scene"`,
    `    metersPerUnit = 1`,
    `    upAxis = "Y"`,
    `)`,
    ``,
    `def Xform "Scene"`,
    `{`,
  ];

  const usedMaterials = new Set(meshes.map((m) => m.materialIndex).filter((idx) => idx !== null));
  if (usedMaterials.size > 0 && materials.length > 0) {
    lines.push(`    def Scope "Materials"`, `    {`);
    for (const matIdx of usedMaterials) {
      const mat = materials[matIdx];
      if (!mat) continue;
      const [r, g, b] = mat.baseColorFactor;
      const [er, eg, eb] = mat.emissiveFactor;
      lines.push(
        `        def Material "${mat.name}"`,
        `        {`,
        `            token outputs:surface.connect = </Scene/Materials/${mat.name}/PBRShader.outputs:surface>`,
        `            def Shader "PBRShader"`,
        `            {`,
        `                uniform token info:id = "UsdPreviewSurface"`,
      );

      if (mat.baseColorTexture) {
        lines.push(`                color3f inputs:diffuseColor.connect = </Scene/Materials/${mat.name}/BaseColorTex.outputs:rgb>`);
      } else {
        lines.push(`                color3f inputs:diffuseColor = (${r}, ${g}, ${b})`);
      }

      if (mat.normalTexture) {
        lines.push(`                normal3f inputs:normal.connect = </Scene/Materials/${mat.name}/NormalTex.outputs:rgb>`);
      }

      if (mat.emissiveTexture) {
        lines.push(`                color3f inputs:emissiveColor.connect = </Scene/Materials/${mat.name}/EmissiveTex.outputs:rgb>`);
      } else if (er || eg || eb) {
        lines.push(`                color3f inputs:emissiveColor = (${er}, ${eg}, ${eb})`);
      }

      lines.push(
        `                float inputs:metallic = ${mat.metallicFactor}`,
        `                float inputs:roughness = ${mat.roughnessFactor}`,
        `                token outputs:surface`,
        `            }`,
      );

      const hasAnyTex = mat.baseColorTexture || mat.normalTexture || mat.emissiveTexture;
      if (hasAnyTex) {
        lines.push(
          `            def Shader "PrimvarReader"`,
          `            {`,
          `                uniform token info:id = "UsdPrimvarReader_float2"`,
          `                token inputs:varname = "st"`,
          `                float2 outputs:result`,
          `            }`,
        );
      }

      const emitTex = (shaderName, tex, sourceColorSpace) => {
        if (!tex) return;
        lines.push(
          `            def Shader "${shaderName}"`,
          `            {`,
          `                uniform token info:id = "UsdUVTexture"`,
          `                asset inputs:file = @textures/${tex.filename}@`,
          `                float2 inputs:st.connect = </Scene/Materials/${mat.name}/PrimvarReader.outputs:result>`,
          `                token inputs:sourceColorSpace = "${sourceColorSpace}"`,
          `                float3 outputs:rgb`,
          `            }`,
        );
      };
      emitTex("BaseColorTex", mat.baseColorTexture, "sRGB");
      emitTex("NormalTex", mat.normalTexture, "raw");
      emitTex("EmissiveTex", mat.emissiveTexture, "sRGB");

      lines.push(`        }`);
    }
    lines.push(`    }`);
  }

  for (const mesh of meshes) {
    const faceCounts = new Array(mesh.indices.length / 3).fill(3);
    const points = mesh.vertices.map((v) => `(${v[0]}, ${v[1]}, ${v[2]})`).join(", ");
    const mat = mesh.materialIndex !== null ? materials[mesh.materialIndex] : null;

    lines.push(
      `    def Mesh "${mesh.name}"`,
      `    {`,
      `        int[] faceVertexCounts = [${faceCounts.join(", ")}]`,
      `        int[] faceVertexIndices = [${mesh.indices.join(", ")}]`,
      `        point3f[] points = [${points}]`,
    );

    if (mat) {
      lines.push(`        rel material:binding = </Scene/Materials/${mat.name}>`);
    }

    if (mesh.normals) {
      const normals = mesh.normals.map((n) => `(${n[0]}, ${n[1]}, ${n[2]})`).join(", ");
      lines.push(
        `        normal3f[] normals = [${normals}] (`,
        `            interpolation = "vertex"`,
        `        )`,
      );
    }

    if (mesh.uvs) {
      const st = mesh.uvs.map((uv) => `(${uv[0]}, ${1 - uv[1]})`).join(", ");
      lines.push(
        `        texCoord2f[] primvars:st = [${st}] (`,
        `            interpolation = "vertex"`,
        `        )`,
      );
    }

    lines.push(
      `        uniform token subdivisionScheme = "none"`,
      `    }`,
    );
  }

  lines.push(`}`, ``);
  const zipFiles = [
    { name: "model.usda", data: lines.join("\n") },
    ...textures.map((tex) => ({ name: `textures/${tex.filename}`, data: tex.bytes })),
  ];
  return {
    output: buildZipStore(zipFiles, 64),
    extension: "usdz",
    mimeType: "model/vnd.usdz+zip",
    hasTextures,
    hasRig,
  };
}

function isGlbBuffer(buffer) {
  if (!buffer || buffer.byteLength < 12) return false;
  const view = new DataView(buffer);
  return view.getUint32(0, true) === 0x46546c67 && view.getUint32(4, true) === 2;
}

async function convert(buffer, format, decoderJs, decoderWasm) {
  let glb;
  if (isGlbBuffer(buffer)) {
    glb = buffer;
  } else {
    const mod = await getMeshyModule(decoderJs, decoderWasm);
    const result = mod.processMeshyFile(new Uint8Array(buffer));
    if (!result?.success) throw new Error(result?.error || "Failed to decode .meshy.");
    glb = result.data instanceof Uint8Array
      ? (result.data.byteOffset === 0 && result.data.byteLength === result.data.buffer.byteLength
          ? result.data.buffer
          : result.data.buffer.slice(result.data.byteOffset, result.data.byteOffset + result.data.byteLength))
      : result.data;
  }

  if (format === "glb") {
    const features = inspectGlbFeatures(glb);
    return {
      output: glb,
      extension: "glb",
      mimeType: "model/gltf-binary",
      ...features,
    };
  }
  if (format === "obj") return glbToObjOrZip(glb);
  if (format === "stl") {
    return { output: glbToBinaryStl(glb), extension: "stl", mimeType: "model/stl", hasTextures: false, hasRig: false };
  }
  if (format === "3mf") {
    return { output: glbTo3mf(glb), extension: "3mf", mimeType: "model/3mf", hasTextures: false, hasRig: false };
  }
  if (format === "fbx") return glbToFbx(glb);
  if (format === "usdz") return glbToUsdz(glb);
  if (format === "dxf") {
    return { output: glbToDxf(glb), extension: "dxf", mimeType: "application/dxf", hasTextures: false, hasRig: false };
  }
  throw new Error(`Unsupported output format: ${format}`);
}

window.addEventListener("message", async (event) => {
  if (event.data?.type !== "convert") return;
  try {
    const result = await convert(
      event.data.buffer,
      event.data.format,
      event.data.decoderJs,
      event.data.decoderWasm
    );
    event.source.postMessage(
      {
        id: event.data.id,
        ok: true,
        output: result.output,
        extension: result.extension,
        mimeType: result.mimeType,
        hasTextures: result.hasTextures,
        hasRig: result.hasRig,
      },
      event.origin,
      [result.output]
    );
  } catch (error) {
    event.source.postMessage({ id: event.data.id, ok: false, error: error.message }, event.origin);
  }
});
