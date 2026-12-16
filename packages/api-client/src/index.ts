export interface ApiClientConfig {
  baseUrl: string;
  bearerToken?: string;
}

export async function getHealth(config: ApiClientConfig): Promise<{ status: string; db: string }> {
  const res = await fetch(`${config.baseUrl}/health`, {
    headers: config.bearerToken ? { Authorization: `Bearer ${config.bearerToken}` } : undefined,
  });
  if (!res.ok) {
    throw new Error(`API health check failed: ${res.status}`);
  }
  return res.json() as Promise<{ status: string; db: string }>;
}
