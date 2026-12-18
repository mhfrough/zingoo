import { Controller, Get, ParseUUIDPipe, Query, Request } from '@nestjs/common';
import { ApiOperation, ApiQuery, ApiTags } from '@nestjs/swagger';
import { Roles } from '../auth/roles.decorator';
import { ROLES } from '../common/enums';
import { ActionsService } from './actions.service';

/** What is open and who has to act on it, for every login (staff, distributor, manufacturer). */
@ApiTags('notifications')
@Controller('notifications')
export class ActionsController {
  constructor(private readonly service: ActionsService) {}

  @Get('pending')
  @Roles(...ROLES)
  @ApiOperation({ summary: 'The pending-actions sidebar and the unread count in one call' })
  @ApiQuery({ name: 'distributorId', required: false, description: 'staff on the distributor portal: also what this distributor has to do' })
  @ApiQuery({ name: 'manufacturerId', required: false, description: 'staff on the manufacturer portal: also what this manufacturer has to do' })
  pending(
    @Request() req: any,
    @Query('distributorId', new ParseUUIDPipe({ optional: true })) distributorId?: string,
    @Query('manufacturerId', new ParseUUIDPipe({ optional: true })) manufacturerId?: string,
  ) {
    return this.service.pending(req.user, { distributorId, manufacturerId });
  }

  @Get('badges')
  @Roles(...ROLES)
  @ApiOperation({ summary: 'The numbers on the menu and the tabs: what waits on this login per page and tab, plus orders waiting for the manufacturer' })
  @ApiQuery({ name: 'distributorId', required: false, description: 'staff on the distributor portal: also the badges of this distributor\'s tabs' })
  @ApiQuery({ name: 'manufacturerId', required: false, description: 'staff on the manufacturer portal: also the badges of this manufacturer\'s tabs' })
  badges(
    @Request() req: any,
    @Query('distributorId', new ParseUUIDPipe({ optional: true })) distributorId?: string,
    @Query('manufacturerId', new ParseUUIDPipe({ optional: true })) manufacturerId?: string,
  ) {
    return this.service.badges(req.user, { distributorId, manufacturerId });
  }

  @Get('counts')
  @Roles(...ROLES)
  @ApiOperation({ summary: 'Unread notices and open items this login has to act on' })
  counts(@Request() req: any) {
    return this.service.counts(req.user);
  }

  @Get('waiting')
  @Roles(...ROLES)
  @ApiOperation({ summary: 'Every open item this login can see, who it waits on and where it is done' })
  waiting(@Request() req: any) {
    return this.service.waiting(req.user);
  }
}
