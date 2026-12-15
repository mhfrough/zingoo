import { Module } from '@nestjs/common';
import { ManufacturingModule } from '../manufacturing/manufacturing.module';
import { SetupModule } from '../setup/setup.module';
import { ActionsController } from './actions.controller';
import { ActionsService } from './actions.service';

/** The pending-actions sidebar: reads every flow, so it sits above them (the notifications module only sends). */
@Module({
  imports: [ManufacturingModule, SetupModule],
  controllers: [ActionsController],
  providers: [ActionsService],
})
export class ActionsModule {}
