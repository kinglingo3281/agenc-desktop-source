// Only Desktop's browser sign-in issues this grant. Keep the project with its bearer.
export const businessAgent = "antigravity-business" as const;
export function cloudProject(project: unknown): project is string {
  return typeof project === "string" && /^[a-z][a-z0-9-]{4,28}[a-z0-9]$/.test(project);
}
export function decodeBusinessGrant(sealedValue: string) {
  if (!sealedValue.startsWith("vertex.") || sealedValue.length > 8192) return null;
  try {
    const g = JSON.parse(Buffer.from(sealedValue.slice(7), "base64url").toString("utf8"));
    if (
      !cloudProject(g.project) ||
      typeof g.access !== "string" ||
      !/^[\w.~-]{16,4096}$/.test(g.access) ||
      !Number.isSafeInteger(g.expires)
    )
      return null;
    // The Google account the grant was made for (agy's login id), so a renewal can refuse another account.
    const subject = typeof g.subject === "string" && /^[A-Za-z0-9_.-]{1,128}$/.test(g.subject) ? (g.subject as string) : undefined;
    return { project: g.project, access: g.access as string, expires: g.expires as number, ...(subject && { subject }) };
  } catch {
    return null;
  }
}

export function readBusinessGrant(value: string) {
  const grant = decodeBusinessGrant(value);
  return grant && grant.expires > Date.now() ? grant : null;
}

export function vertexModelUrl(project: string, model: string) {
  if (!cloudProject(project)) throw new Error("Invalid Cloud project.");
  return "https://aiplatform.googleapis.com/v1/projects/" + project + "/locations/global/publishers/google/models/" + model;
}
