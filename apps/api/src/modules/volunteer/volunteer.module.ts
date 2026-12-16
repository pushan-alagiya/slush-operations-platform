import { Module } from '@nestjs/common';
import { OrganisationModule } from '../organisation/organisation.module';
import { OnboardingService } from './onboarding.service';
import { VolunteerController } from './volunteer.controller';
import { VolunteerService } from './volunteer.service';

@Module({
  imports: [OrganisationModule],
  controllers: [VolunteerController],
  providers: [VolunteerService, OnboardingService],
  exports: [VolunteerService, OnboardingService],
})
export class VolunteerModule {}
