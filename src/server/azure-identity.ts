import { HttpError } from "@/server/http";

interface ManagedIdentityToken {
  access_token: string;
  expires_on?: string | number;
  expires_in?: string | number;
}

const tokens = new Map<string, { value: string; expiresAt: number }>();
const pending = new Map<string, Promise<string>>();

/** A managed identity token for an Azure resource, such as https://storage.azure.com/. */
export async function azureToken(resource: string): Promise<string> {
  const cached = tokens.get(resource);
  if (cached && cached.expiresAt - Date.now() > 60_000) return cached.value;
  const inflight = pending.get(resource);
  if (inflight) return inflight;
  const request = (async () => {
    const endpoint =
      process.env.IDENTITY_ENDPOINT ?? "http://169.254.169.254/metadata/identity/oauth2/token";
    const url = new URL(endpoint);
    url.searchParams.set("resource", resource);
    url.searchParams.set("api-version", process.env.IDENTITY_ENDPOINT ? "2019-08-01" : "2018-02-01");
    if (process.env.AZURE_CLIENT_ID) url.searchParams.set("client_id", process.env.AZURE_CLIENT_ID);
    const headers = new Headers();
    if (process.env.IDENTITY_ENDPOINT) {
      if (!process.env.IDENTITY_HEADER) throw new HttpError(503, "Managed identity unavailable");
      headers.set("X-IDENTITY-HEADER", process.env.IDENTITY_HEADER);
    } else {
      headers.set("Metadata", "true");
    }
    let response: Response;
    try {
      response = await fetch(url, { headers, signal: AbortSignal.timeout(15_000) });
    } catch {
      throw new HttpError(503, "Managed identity unavailable");
    }
    const result = (await response.json().catch(() => null)) as ManagedIdentityToken | null;
    if (!response.ok || !result?.access_token) {
      throw new HttpError(503, "Managed identity unavailable");
    }
    tokens.set(resource, {
      value: result.access_token,
      expiresAt:
        Number(result.expires_on ?? 0) * 1000 ||
        Date.now() + Number(result.expires_in ?? 300) * 1000,
    });
    return result.access_token;
  })().finally(() => pending.delete(resource));
  pending.set(resource, request);
  return request;
}
