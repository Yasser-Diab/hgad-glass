function cleanText(value) {
  return String(value ?? "").trim();
}

export function supplierOrderRowTone({ status, totalCost } = {}) {
  const cost = Number(totalCost);
  if (!Number.isFinite(cost) || cost === 0) return "zero-cost";

  const normalizedStatus = cleanText(status).toLocaleLowerCase();
  if (normalizedStatus === "collected") return "delivered";
  if (normalizedStatus === "ordered") return "ordered";
  return "in-progress";
}

export function supplierOrderCustomerProject(order = {}) {
  return [
    cleanText(order.customerName ?? order.customer_name),
    cleanText(order.project)
  ].filter(Boolean).join(" / ") || "بدون عميل / مشروع";
}
