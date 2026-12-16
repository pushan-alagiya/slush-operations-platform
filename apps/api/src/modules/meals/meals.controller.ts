import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  Inject,
  Param,
  Post,
  Put,
  Query,
  Req,
} from '@nestjs/common';
import { reserveMealSchema, updateDietarySchema } from '@slush/validation';
import { RequireIdempotency, RequireScopes, Roles } from '../identity/decorators';
import type { AuthenticatedRequest } from '../identity/identity.types';
import { MealsService } from './meals.service';

@Controller('api/v1')
export class MealsController {
  constructor(@Inject(MealsService) private readonly mealsService: MealsService) {}

  @Get('meals/available')
  @RequireScopes('slush:volunteer:read')
  async listAvailable(
    @Req() req: AuthenticatedRequest,
    @Query('date') serviceDate?: string,
    @Query('mealType') mealType?: 'LUNCH' | 'DINNER'
  ) {
    return this.mealsService.listAvailableMealSlots(req.user!, { serviceDate, mealType });
  }

  @Get('volunteers/me/meals')
  @RequireScopes('slush:volunteer:read')
  async getMyMeals(@Req() req: AuthenticatedRequest) {
    return this.mealsService.getMyMeals(req.user!);
  }

  @Put('volunteers/me/dietary')
  @RequireIdempotency()
  async updateDietary(@Body() body: unknown, @Req() req: AuthenticatedRequest) {
    const parsed = updateDietarySchema.parse(body);
    return this.mealsService.updateDietaryPreferences(req.user!, parsed, {
      correlationId: req.correlationId,
      ip: req.ip,
    });
  }

  @Post('meals/reservations')
  @RequireScopes('slush:volunteer:write')
  @RequireIdempotency()
  async reserveMeal(@Body() body: unknown, @Req() req: AuthenticatedRequest) {
    const parsed = reserveMealSchema.parse(body);
    return this.mealsService.reserveMeal(req.user!, parsed, {
      correlationId: req.correlationId,
      ip: req.ip,
    });
  }

  @Delete('meals/reservations/:id')
  @RequireScopes('slush:volunteer:write')
  @RequireIdempotency()
  async cancelReservation(@Param('id') id: string, @Req() req: AuthenticatedRequest) {
    return this.mealsService.cancelMealReservation(req.user!, id, {
      correlationId: req.correlationId,
      ip: req.ip,
    });
  }

  @Get('meals/catering-summary')
  @Roles('SUPER_ADMIN', 'SLUSH_STAFF')
  async getCateringSummary(
    @Req() req: AuthenticatedRequest,
    @Query('date') serviceDate?: string
  ) {
    return this.mealsService.getCateringSummary(req.user!, serviceDate);
  }

  @Get('meals/catering-export')
  @Roles('SUPER_ADMIN', 'SLUSH_STAFF')
  @Header('Content-Type', 'text/csv; charset=utf-8')
  @Header('Content-Disposition', 'attachment; filename="slush-catering-summary.csv"')
  async exportCateringCsv(
    @Req() req: AuthenticatedRequest,
    @Query('date') serviceDate?: string
  ): Promise<string> {
    return this.mealsService.exportCateringCsv(req.user!, serviceDate);
  }
}
