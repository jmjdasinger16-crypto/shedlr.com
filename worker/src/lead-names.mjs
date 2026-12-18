// First/last name handling for leads. Exports to SalesGodCRM need the two
// columns separately, so leads store first_name and last_name alongside the
// combined `name` that the portals and older code still read.

const tidy = (value, max) => String(value ?? "").replace(/\s+/g, " ").trim().slice(0, max);

// Splits a combined name at the first space: "Mary Ann Smith" -> "Mary" / "Ann Smith".
export function splitName(full) {
  const name = tidy(full, 120);
  const i = name.indexOf(" ");
  return i === -1 ? { first_name: name, last_name: "" } : { first_name: name.slice(0, i), last_name: name.slice(i + 1) };
}

// Resolves a lead's name from separate first/last fields when present, otherwise
// by splitting `name`. With `require`, both parts must be filled in.
export function resolveLeadName(data = {}, { require = true } = {}) {
  const hasParts = data.first_name !== undefined || data.last_name !== undefined;
  const parts = hasParts
    ? { first_name: tidy(data.first_name, 60), last_name: tidy(data.last_name, 60) }
    : splitName(data.name);
  const first_name = parts.first_name.slice(0, 60);
  const last_name = parts.last_name.slice(0, 60);
  const name = [first_name, last_name].filter(Boolean).join(" ").slice(0, 120);
  if (!first_name) return { error: "First name is required." };
  if (require && !last_name) return { error: "Last name is required." };
  return { first_name, last_name, name };
}

// Stored columns win; leads saved before the split fall back to splitting `name`.
export function leadNameParts(row = {}) {
  if (row.first_name || row.last_name) return { first_name: row.first_name || "", last_name: row.last_name || "" };
  return splitName(row.name);
}
