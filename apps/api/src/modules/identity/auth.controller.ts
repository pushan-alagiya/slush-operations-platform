import { Body, Controller, Get, Inject, Post, Req, Res, UnauthorizedException } from '@nestjs/common';
import { consentSchema, loginSchema } from '@slush/validation';
import type { Response } from 'express';
import { Public, RequireIdempotency } from './decorators';
import { AuthService } from './auth.service';
import type { AuthenticatedRequest } from './identity.types';

@Controller('api/v1/auth')
export class AuthController {
  constructor(@Inject(AuthService) private readonly authService: AuthService) {}

  @Post('login')
  @Public()
  async login(
    @Body() body: unknown,
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) res: Response
  ) {
    const parsed = loginSchema.parse(body);
    const result = await this.authService.login(parsed.email, parsed.password, {
      correlationId: req.correlationId,
      ip: req.ip,
    });

    res.cookie('slush_refresh', result.refreshToken, {
      httpOnly: true,
      sameSite: 'lax',
      secure: process.env.NODE_ENV === 'production',
      path: '/api/v1/auth',
      maxAge: 7 * 24 * 60 * 60 * 1000,
    });

    return {
      accessToken: result.accessToken,
      expiresIn: result.expiresIn,
      user: result.user,
    };
  }

  @Post('refresh')
  @Public()
  async refresh(
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) res: Response
  ) {
    const token = req.cookies?.slush_refresh as string | undefined;
    if (!token) {
      throw new UnauthorizedException({
        title: 'Refresh cookie missing',
        code: 'REFRESH_COOKIE_MISSING',
      });
    }

    const result = await this.authService.refresh(token, {
      correlationId: req.correlationId,
      ip: req.ip,
    });

    res.cookie('slush_refresh', result.refreshToken, {
      httpOnly: true,
      sameSite: 'lax',
      secure: process.env.NODE_ENV === 'production',
      path: '/api/v1/auth',
      maxAge: 7 * 24 * 60 * 60 * 1000,
    });

    return { accessToken: result.accessToken, expiresIn: result.expiresIn };
  }

  @Post('logout')
  async logout(
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) res: Response
  ) {
    const token = req.cookies?.slush_refresh as string | undefined;
    await this.authService.logout(token, req.user?.userId, {
      correlationId: req.correlationId,
      ip: req.ip,
    });
    res.clearCookie('slush_refresh', { path: '/api/v1/auth' });
    return { status: 'logged_out' };
  }

  @Get('me')
  async me(@Req() req: AuthenticatedRequest) {
    return this.authService.getMe(req.user!);
  }

  @Post('consent')
  @RequireIdempotency()
  async recordConsent(@Body() body: unknown, @Req() req: AuthenticatedRequest) {
    const parsed = consentSchema.parse(body);
    return this.authService.recordConsent(req.user!, parsed, {
      correlationId: req.correlationId,
      ip: req.ip,
    });
  }
}
