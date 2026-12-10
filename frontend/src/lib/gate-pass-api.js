import { cloudRequestJson } from "./cloud.js";

function errorMessage(body) {
  if (typeof body === "string") return body;
  if (Array.isArray(body)) return body.map(errorMessage).join(" ");
  if (body && typeof body === "object") return Object.entries(body).map(([key, value]) => `${["error", "detail", "non_field_errors"].includes(key) ? "" : `${key.replaceAll("_", " ")}: `}${errorMessage(value)}`).join(" ");
  return "";
}
async function request(path, payload, signal) {
  const response = await cloudRequestJson(path, payload ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload), signal } : { signal });
  const body = await response.json();
  if (!response.ok) throw new Error(errorMessage(body) || "The gate pass could not be saved. Please retry.");
  return body;
}
export const loadGateVisits = (storeId, signal) => request(`/api/gate/visits/?store_id=${encodeURIComponent(storeId)}&capabilities=1`, null, signal);
export const createGateVisit = (payload) => request("/api/gate/visits/", payload);
export const updateGateMovement = (id, action, payload) => request(`/api/gate/visits/${encodeURIComponent(id)}/${action}/`, payload);
export const loadGateReport = (storeId, filters = {}, signal) => {
  const params = new URLSearchParams({ store_id: storeId });
  for (const key of ["from_date", "to_date", "basis", "status", "query", "page", "page_size"]) {
    if (filters[key] !== undefined && filters[key] !== "") params.set(key, filters[key]);
  }
  return request(`/api/gate/report/?${params}`, null, signal);
};

export async function loadAllGateReport(storeId, filters, signal) {
  let page = 1, snapshot;
  const results = [];
  do {
    const response = await loadGateReport(storeId, { ...filters, page, page_size: 500 }, signal);
    snapshot ||= response;
    results.push(...response.results);
    page = response.next_page;
  } while (page);
  return { ...snapshot, results, count: results.length };
}
