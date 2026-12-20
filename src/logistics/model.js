const arabicDigits = "\u0660\u0661\u0662\u0663\u0664\u0665\u0666\u0667\u0668\u0669";
const easternDigits = "\u06f0\u06f1\u06f2\u06f3\u06f4\u06f5\u06f6\u06f7\u06f8\u06f9";

export function latinDigits(value) {
  return String(value ?? "").replace(/[\u0660-\u0669\u06f0-\u06f9]/g, (digit) => String(Math.max(arabicDigits.indexOf(digit), easternDigits.indexOf(digit))));
}

export function parseGlassScan(value) {
  const code = latinDigits(value).trim().toUpperCase();
  if (!/^[POS][0-9]{10,18}$/.test(code)) return null;
  return { code, kind: { P: "piece", O: "order", S: "shipment" }[code[0]] };
}

export function groupStagedPieces(pieces) {
  const groups = new Map();
  for (const piece of pieces) {
    const key = piece.order_id;
    if (!groups.has(key)) groups.set(key, { order: piece.order_no, project: piece.project, pieces: [] });
    groups.get(key).pieces.push(piece);
  }
  return [...groups.values()];
}

export function stageScannedPieces(current, candidates, mode) {
  const known = new Set(current.map((piece) => piece.code));
  const supplier = current[0]?.supplier_id;
  const added = [];
  for (const piece of candidates || []) {
    if (piece.state !== "ready" || !parseGlassScan(piece.code) || known.has(piece.code)) continue;
    if (mode === "load" && (supplier || added[0]?.supplier_id) && ((supplier || added[0]?.supplier_id) !== piece.supplier_id ||
      !!(current[0] || added[0])?.factory_only !== !!piece.factory_only)) continue;
    known.add(piece.code);
    added.push({ ...piece, outcome: "received", note: "" });
  }
  return [...current, ...added];
}

export function confirmedBatch(mode, id, vehicle, staged) {
  if (!id || !staged.length || staged.length > 5000) return null;
  if (mode === "load") {
    if (!vehicle.trim()) return null;
    return { in_batch: id, in_vehicle: vehicle.trim(), in_codes: staged.map((piece) => piece.code) };
  }
  if (staged.some((piece) => piece.outcome === "damaged" && !piece.note.trim())) return null;
  return { in_batch: id, in_items: staged.map((piece) => ({ code: piece.code, state: piece.outcome, note: piece.outcome === "damaged" ? piece.note.trim() : "" })) };
}

export function missingRpc(error) {
  return error?.code === "PGRST202" || error?.code === "42883";
}

export async function glassRpc(client, name, args = {}) {
  if (!client) throw new Error("GLASS_OFFLINE");
  const { data, error } = await client.rpc(name, args);
  if (error) throw Object.assign(new Error(error.message), { code: error.code });
  return data;
}
