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

function readGlb(buffer) {
  const bytes = new Uint8Array(buffer);
  const view = new DataView(buffer);
  if (new TextDecoder().decode(bytes.slice(0, 4)) !== "glTF" || view.getUint32(4, true) !== 2) {
    throw new Error("The decoder did not return a valid GLB.");
  }

  let offset = 12;
  let json;
  let bin;
  while (offset < bytes.length) {
    const length = view.getUint32(offset, true);
    const type = new TextDecoder().decode(bytes.slice(offset + 4, offset + 8));
    const chunk = bytes.slice(offset + 8, offset + 8 + length);
    if (type === "JSON") json = JSON.parse(new TextDecoder().decode(chunk));
    if (type === "BIN\0") bin = chunk;
    offset += 8 + length;
  }
  if (!json || !bin) throw new Error("GLB is missing JSON/BIN chunks.");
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

function glbToObj(buffer) {
  const { json, bin } = readGlb(buffer);
  const meshNodes = collectMeshNodes(json);
  const lines = ["# Converted from Meshy GLB"];
  let vertexOffset = 0;
  let objectIndex = 0;

  for (const { node, world } of meshNodes) {
    const mesh = json.meshes[node.mesh];
    for (let primitiveIndex = 0; primitiveIndex < (mesh.primitives || []).length; primitiveIndex++) {
      const primitive = mesh.primitives[primitiveIndex];
      if (primitive.mode !== undefined && primitive.mode !== 4) continue;
      if (primitive.attributes?.POSITION === undefined) throw new Error("GLB is missing POSITION.");

      const positions = accessorReader(json, bin, primitive.attributes.POSITION);
      const indices = primitive.indices === undefined ? null : accessorReader(json, bin, primitive.indices);
      const objectName = String(mesh.name || node.name || `mesh_${objectIndex + 1}`)
        .replace(/[^a-z0-9_.-]+/gi, "_");
      lines.push(`o ${objectName}_${primitiveIndex + 1}`);

      for (let i = 0; i < positions.count; i++) {
        const point = transform(world, positions.get(i));
        lines.push(`v ${point[0]} ${point[1]} ${point[2]}`);
      }

      const count = indices ? indices.count : positions.count;
      for (let i = 0; i + 2 < count; i += 3) {
        const a = (indices ? indices.get(i)[0] : i) + vertexOffset + 1;
        const b = (indices ? indices.get(i + 1)[0] : i + 1) + vertexOffset + 1;
        const c = (indices ? indices.get(i + 2)[0] : i + 2) + vertexOffset + 1;
        lines.push(`f ${a} ${b} ${c}`);
      }

      vertexOffset += positions.count;
      objectIndex++;
    }
  }

  if (!objectIndex) throw new Error("GLB does not contain triangle meshes.");
  return new TextEncoder().encode(`${lines.join("\n")}\n`).buffer;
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

function glbTo3mf(buffer) {
  const meshes = extractTriangleMeshes(buffer);
  const objectLines = [];
  const itemLines = [];

  for (let i = 0; i < meshes.length; i++) {
    const mesh = meshes[i];
    const id = i + 1;
    const verts = mesh.vertices.map((v) => `          <vertex x="${v[0]}" y="${v[1]}" z="${v[2]}" />`).join("\n");
    const tris = [];
    for (let t = 0; t < mesh.indices.length; t += 3) {
      tris.push(`          <triangle v1="${mesh.indices[t]}" v2="${mesh.indices[t + 1]}" v3="${mesh.indices[t + 2]}" />`);
    }
    objectLines.push(
      `    <object id="${id}" name="${xmlEscape(mesh.name)}" type="model">`,
      `      <mesh>`,
      `        <vertices>`,
      verts,
      `        </vertices>`,
      `        <triangles>`,
      tris.join("\n"),
      `        </triangles>`,
      `      </mesh>`,
      `    </object>`,
    );
    itemLines.push(`    <item objectid="${id}" />`);
  }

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

  const model = `<?xml version="1.0" encoding="UTF-8"?>
<model unit="meter" xml:lang="en-US" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">
  <metadata name="Title">Converted from Meshy GLB</metadata>
  <resources>
${objectLines.join("\n")}
  </resources>
  <build>
${itemLines.join("\n")}
  </build>
</model>
`;

  return buildZipStore([
    { name: "[Content_Types].xml", data: contentTypes },
    { name: "_rels/.rels", data: rels },
    { name: "3D/3dmodel.model", data: model },
  ]);
}

function glbToDxf(buffer) {
  const meshes = extractTriangleMeshes(buffer);
  const lines = [
    "0", "SECTION",
    "2", "HEADER",
    "9", "$ACADVER",
    "1", "AC1009",
    "0", "ENDSEC",
    "0", "SECTION",
    "2", "ENTITIES",
  ];

  for (const mesh of meshes) {
    for (let i = 0; i < mesh.indices.length; i += 3) {
      const a = mesh.vertices[mesh.indices[i]];
      const b = mesh.vertices[mesh.indices[i + 1]];
      const c = mesh.vertices[mesh.indices[i + 2]];
      lines.push(
        "0", "3DFACE",
        "8", "0",
        "10", String(a[0]), "20", String(a[1]), "30", String(a[2]),
        "11", String(b[0]), "21", String(b[1]), "31", String(b[2]),
        "12", String(c[0]), "22", String(c[1]), "32", String(c[2]),
        "13", String(c[0]), "23", String(c[1]), "33", String(c[2]),
      );
    }
  }

  lines.push("0", "ENDSEC", "0", "EOF", "");
  return new TextEncoder().encode(lines.join("\n")).buffer;
}

function glbToFbx(buffer) {
  const meshes = extractTriangleMeshes(buffer);
  const geometryBlocks = [];
  const modelBlocks = [];
  const connections = [];

  for (let i = 0; i < meshes.length; i++) {
    const mesh = meshes[i];
    const geomId = 1000000 + i * 2 + 1;
    const modelId = 1000000 + i * 2 + 2;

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
  }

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
    `\tCount: ${meshes.length * 2}`,
    `\tObjectType: "Model" {`,
    `\t\tCount: ${meshes.length}`,
    `\t}`,
    `\tObjectType: "Geometry" {`,
    `\t\tCount: ${meshes.length}`,
    `\t}`,
    `}`,
    `Objects:  {`,
    ...geometryBlocks,
    ...modelBlocks,
    `}`,
    `Connections:  {`,
    ...connections,
    `}`,
    ``,
  ].join("\n");

  return new TextEncoder().encode(fbx).buffer;
}

function glbToUsdz(buffer) {
  const meshes = extractTriangleMeshes(buffer);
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

  for (const mesh of meshes) {
    const faceCounts = new Array(mesh.indices.length / 3).fill(3);
    const points = mesh.vertices.map((v) => `(${v[0]}, ${v[1]}, ${v[2]})`).join(", ");

    lines.push(
      `    def Mesh "${mesh.name}"`,
      `    {`,
      `        int[] faceVertexCounts = [${faceCounts.join(", ")}]`,
      `        int[] faceVertexIndices = [${mesh.indices.join(", ")}]`,
      `        point3f[] points = [${points}]`,
    );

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
  return buildZipStore([{ name: "model.usda", data: lines.join("\n") }], 64);
}

async function convert(buffer, format, decoderJs, decoderWasm) {
  const mod = await getMeshyModule(decoderJs, decoderWasm);
  const result = mod.processMeshyFile(new Uint8Array(buffer));
  if (!result?.success) throw new Error(result?.error || "Failed to decode .meshy.");
  const glb = result.data instanceof Uint8Array ? result.data.buffer.slice(result.data.byteOffset, result.data.byteOffset + result.data.byteLength) : result.data;
  if (format === "glb") return glb;
  if (format === "obj") return glbToObj(glb);
  if (format === "stl") return glbToBinaryStl(glb);
  if (format === "3mf") return glbTo3mf(glb);
  if (format === "fbx") return glbToFbx(glb);
  if (format === "usdz") return glbToUsdz(glb);
  if (format === "dxf") return glbToDxf(glb);
  throw new Error(`Unsupported output format: ${format}`);
}

window.addEventListener("message", async (event) => {
  if (event.data?.type !== "convert") return;
  try {
    const output = await convert(
      event.data.buffer,
      event.data.format,
      event.data.decoderJs,
      event.data.decoderWasm
    );
    event.source.postMessage({ id: event.data.id, ok: true, output }, event.origin, [output]);
  } catch (error) {
    event.source.postMessage({ id: event.data.id, ok: false, error: error.message }, event.origin);
  }
});
