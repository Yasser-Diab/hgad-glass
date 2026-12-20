import { normalizeSearch } from "./workspace.js";

const nameKey = (name) => normalizeSearch(name);
const keyById = (id) => `id:${id}`;
export const documentKey = (order) => String(order?.id || order?.orderNo || "");

export function buildPartyRelations(records = [], orders = [], kind = "customer", payments = []) {
  const groups = new Map();
  const names = new Map();
  for (const record of records) {
    const id = String(record.id || "");
    const name = String(record.name || "").trim();
    if (!id || !name) continue;
    const key = keyById(id);
    groups.set(key, { ...record, id, name, key, orders: [], payments: [] });
    const matching = names.get(nameKey(name)) || [];
    matching.push(key);
    names.set(nameKey(name), matching);
  }

  function attach(record, collection) {
    const id = String(record[`${kind}Id`] || record[`${kind}_id`] || "");
    const name = String(record[`${kind}Name`] || record[`${kind}_name`] || "").trim();
    if (!id && !name) return "";
    const matching = names.get(nameKey(name)) || [];
    const key = id ? keyById(id) : matching.length === 1 ? matching[0] : `name:${nameKey(name)}`;
    if (!groups.has(key)) groups.set(key, { id, name, key, legacy: true, ambiguous: !id && matching.length > 1, orders: [], payments: [] });
    if (name && !groups.get(key).name) groups.get(key).name = name;
    groups.get(key)[collection].push(record);
    return key;
  }

  const orderKeys = new Map(orders.map((order) => [documentKey(order), attach(order, "orders")]));
  payments.forEach((payment) => attach(payment, "payments"));
  return { groups: [...groups.values()], orderKeys };
}

export function groupCustomerProjects(orders) {
  const projects = new Map();
  for (const order of orders) {
    const name = String(order.project || "").trim();
    const key = nameKey(name);
    if (!projects.has(key)) projects.set(key, { key, name, orders: [] });
    projects.get(key).orders.push(order);
  }
  return [...projects.values()];
}
