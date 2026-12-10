// Groq occasionally returns Markdown despite plain-text instructions.
// Preserve table labels and values without rendering provider-supplied HTML/URLs.
export function readableVestyText(value) {
  const lines = String(value ?? "").replace(/\*\*([^\n]+?)\*\*/g, "$1").replace(/`([^`]+)`/g, "$1").split("\n");
  const result = [];
  for (let i = 0; i < lines.length; i += 1) {
    if (lines[i].trim().startsWith("|") && /^[\s|:-]+$/.test(lines[i + 1] || "")) {
      const cells = line => line.trim().replace(/^\||\|$/g, "").split("|").map(cell => cell.trim());
      const labels = cells(lines[i]); i += 2;
      while (i < lines.length && lines[i].trim().startsWith("|")) {
        result.push(cells(lines[i]).map((cell, j) => `${labels[j] || "Value"}: ${cell}`).join("\n"), ""); i += 1;
      }
      i -= 1;
    } else result.push(lines[i]);
  }
  return result.join("\n");
}
