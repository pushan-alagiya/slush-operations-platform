import { Module } from '@nestjs/common';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';
import { DelegationController } from './delegation.controller';
import { JwtAuthGuard } from './jwt-auth.guard';
import { OAuthController } from './oauth.controller';
import { OAuthService } from './oauth.service';
import { RbacGuard } from './rbac.guard';

@Module({
  controllers: [AuthController, OAuthController, DelegationController],
  providers: [AuthService, OAuthService, JwtAuthGuard, RbacGuard],
  exports: [AuthService, OAuthService, JwtAuthGuard, RbacGuard],
})
export class IdentityModule {}
