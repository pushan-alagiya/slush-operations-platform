import { Body, Controller, Get, Inject, Post, Query, Req, Res } from '@nestjs/common';
import type { Response } from 'express';
import { Public } from './decorators';
import type { AuthenticatedRequest } from './identity.types';
import { OAuthService } from './oauth.service';

@Controller()
export class OAuthController {
  constructor(@Inject(OAuthService) private readonly oauthService: OAuthService) {}

  @Get('.well-known/oauth-authorization-server')
  @Public()
  metadata() {
    return this.oauthService.getServerMetadata();
  }

  @Post('api/v1/oauth/register')
  @Public()
  register(
    @Body() body: { client_name?: string; redirect_uris?: string[]; scope?: string }
  ) {
    return this.oauthService.registerClient(body);
  }

  @Get('oauth/authorize')
  @Public()
  async authorizePage(
    @Query('client_id') clientId: string,
    @Query('redirect_uri') redirectUri: string,
    @Query('code_challenge') codeChallenge: string,
    @Query('code_challenge_method') codeChallengeMethod: string,
    @Query('scope') scope: string,
    @Query('resource') resource: string,
    @Query('state') state: string,
    @Res() res: Response
  ) {
    const validated = await this.oauthService.validateAuthorizeRequest({
      client_id: clientId,
      redirect_uri: redirectUri,
      code_challenge: codeChallenge,
      code_challenge_method: codeChallengeMethod,
      scope,
      resource,
    });

    const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>Slush OAuth 2.1 Consent</title>
  <style>
    body { background: #090D16; color: #F8FAFC; font-family: Inter, system-ui, sans-serif; display: grid; place-items: center; min-height: 100vh; margin: 0; }
    .card { background: #111827; border: 1px solid #1F2A3C; border-radius: 12px; padding: 28px; width: 100%; max-width: 420px; }
    h1 { font-size: 20px; margin: 0 0 8px; }
    p { color: #94A3B8; font-size: 13px; line-height: 1.5; }
    label { display: block; font-size: 12px; color: #94A3B8; margin: 12px 0 4px; }
    input { width: 100%; box-sizing: border-box; background: #090D16; color: #F8FAFC; border: 1px solid #1F2A3C; border-radius: 8px; padding: 10px; }
    button { margin-top: 18px; width: 100%; background: #FF2E93; color: #FFF; border: 0; border-radius: 8px; padding: 11px; font-weight: 600; cursor: pointer; }
    .scopes { background: #172033; padding: 10px 12px; border-radius: 8px; font-size: 12px; margin: 12px 0; }
  </style>
</head>
<body>
  <div class="card">
    <h1>Authorize ${validated.client.client_name}</h1>
    <p>Resource: <code>${validated.resourceUri}</code></p>
    <div class="scopes">Requested scopes: <strong>${validated.grantedScopes.join(', ')}</strong></div>
    <form method="POST" action="/oauth/authorize">
      <input type="hidden" name="client_id" value="${clientId}" />
      <input type="hidden" name="redirect_uri" value="${redirectUri}" />
      <input type="hidden" name="code_challenge" value="${codeChallenge}" />
      <input type="hidden" name="scope" value="${validated.grantedScopes.join(' ')}" />
      <input type="hidden" name="resource" value="${validated.resourceUri}" />
      <input type="hidden" name="state" value="${state || ''}" />
      <label>Demo Email</label>
      <input name="email" type="email" value="vol.prod@demo.slush.internal" required />
      <label>Password</label>
      <input name="password" type="password" value="SlushDemo2027!" required />
      <button type="submit">Approve & Connect MCP</button>
    </form>
  </div>
</body>
</html>`;
    res.type('html').send(html);
  }

  @Post('oauth/authorize')
  @Public()
  async authorizeSubmit(
    @Body()
    body: {
      email: string;
      password: string;
      client_id: string;
      redirect_uri: string;
      code_challenge: string;
      scope: string;
      resource: string;
      state?: string;
    },
    @Req() req: AuthenticatedRequest,
    @Res() res: Response
  ) {
    const code = await this.oauthService.issueAuthorizationCode(body, {
      correlationId: req.correlationId,
      ip: req.ip,
    });
    const url = new URL(body.redirect_uri);
    url.searchParams.set('code', code);
    if (body.state) url.searchParams.set('state', body.state);
    res.redirect(302, url.toString());
  }

  @Post('oauth/token')
  @Public()
  tokenAlias(
    @Body()
    body: {
      grant_type: string;
      code?: string;
      code_verifier?: string;
      client_id?: string;
      resource?: string;
      refresh_token?: string;
    },
    @Req() req: AuthenticatedRequest
  ) {
    return this.oauthService.exchangeToken(body, {
      correlationId: req.correlationId,
      ip: req.ip,
    });
  }

  @Post('api/v1/oauth/token')
  @Public()
  tokenV1(
    @Body()
    body: {
      grant_type: string;
      code?: string;
      code_verifier?: string;
      client_id?: string;
      resource?: string;
      refresh_token?: string;
    },
    @Req() req: AuthenticatedRequest
  ) {
    return this.oauthService.exchangeToken(body, {
      correlationId: req.correlationId,
      ip: req.ip,
    });
  }
}
