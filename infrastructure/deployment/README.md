# Oracle Cloud Always Free ARM64 Deployment Guide

Target host: Ubuntu 24.04 ARM64 (`2 OCPUs`, `12 GB RAM`) with Docker Engine & Compose v2.

## 1. Environment Variables
Create `.env` on the VM from `.env.example` and replace secrets and public HTTPS domains:
- `JWT_SECRET` (32+ random bytes)
- `QR_SIGNING_SECRET` (32+ random bytes)
- `OAUTH_ISSUER=https://ops.yourdomain.com`
- `MCP_RESOURCE_URL=https://ops.yourdomain.com/mcp`
- `NEXT_PUBLIC_API_URL=https://ops.yourdomain.com/api/v1`

## 2. Database Initialization
```bash
docker compose up -d postgres
pnpm install
pnpm db:migrate
pnpm db:seed
```

## 3. Start Application Stack & Nginx Reverse Proxy
1. Open ports `80` and `443` in Oracle Cloud VCN Security List / `ufw`.
2. Obtain TLS certificates via Certbot or Cloudflare Origin CA and place `infrastructure/nginx/slush.conf` in Nginx.
3. Start containers:
```bash
docker compose up --build -d
```

## 4. Connect Claude & ChatGPT Remote MCP
- **Remote MCP URL:** `https://ops.yourdomain.com/mcp`
- **OAuth Discovery:** `https://ops.yourdomain.com/.well-known/oauth-protected-resource`
- **Test User:** `vol.prod@demo.slush.internal` / `SlushDemo2027!`
