import assert from "node:assert/strict";
import test from "node:test";

import {
  supplierOrderCustomerProject,
  supplierOrderRowTone
} from "../src/supplierOrderSummary.js";

test("supplier summary rows prioritize a zero-cost warning over workflow state", () => {
  assert.equal(supplierOrderRowTone({ status: "collected", totalCost: 0 }), "zero-cost");
  assert.equal(supplierOrderRowTone({ status: "ordered", totalCost: 0 }), "zero-cost");
});

test("supplier summary rows expose delivered, ordered, and in-progress states", () => {
  assert.equal(supplierOrderRowTone({ status: "collected", totalCost: 100 }), "delivered");
  assert.equal(supplierOrderRowTone({ status: "ordered", totalCost: 100 }), "ordered");
  assert.equal(supplierOrderRowTone({ status: "fabrication", totalCost: 100 }), "in-progress");
});

test("supplier summary uses a concise customer and project label", () => {
  assert.equal(supplierOrderCustomerProject({ customerName: "العميل", project: "المشروع" }), "العميل / المشروع");
  assert.equal(supplierOrderCustomerProject({ customer_name: "العميل" }), "العميل");
  assert.equal(supplierOrderCustomerProject({}), "بدون عميل / مشروع");
});
