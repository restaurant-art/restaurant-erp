export function unitLabel(unit) {
  return ["pcs", "pc", "piece", "pieces"].includes(String(unit || "").trim().toLowerCase()) ? "PCS" : unit;
}

// Preserve the selected saved spelling while offering each displayed unit once.
export function distinctUnitOptions(units, selected) {
  const options = new Map();
  for (const unit of units.filter(Boolean)) {
    const label = String(unitLabel(unit)).toLowerCase();
    if (!options.has(label) || unit === selected) options.set(label, unit);
  }
  return [...options.values()];
}
