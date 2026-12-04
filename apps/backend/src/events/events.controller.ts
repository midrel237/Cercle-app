import { Body, Controller, Get, Param, Post, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { JwtPayload } from '../auth/strategies/jwt.strategy';
import { EventsService } from './events.service';
import { CreateEventDto } from './dto/create-event.dto';
import { ContributeEventDto } from './dto/contribute-event.dto';

@UseGuards(JwtAuthGuard)
@Controller('events')
export class EventsController {
  constructor(private readonly eventsService: EventsService) {}

  @Post()
  create(@CurrentUser() user: JwtPayload, @Body() dto: CreateEventDto) {
    return this.eventsService.create(user.sub, dto);
  }

  @Get('group/:groupId')
  findForGroup(@CurrentUser() user: JwtPayload, @Param('groupId') groupId: string) {
    return this.eventsService.findForGroup(groupId, user.sub);
  }

  @Get(':id')
  findOne(@CurrentUser() user: JwtPayload, @Param('id') id: string) {
    return this.eventsService.findOne(id, user.sub);
  }

  /**
   * Écran 56 — déclarer sa cotisation à une cagnotte (le paiement Mobile
   * Money est initié via POST /payments/prepare avec eventId, Phase 3).
   */
  @Post(':id/contribute')
  contribute(
    @CurrentUser() user: JwtPayload,
    @Param('id') id: string,
    @Body() dto: ContributeEventDto,
  ) {
    return this.eventsService.contribute(id, user.sub, dto);
  }

  /** Confirmation interne appelée après le webhook agrégateur. */
  @Post('confirm-contribution')
  confirmContribution(@CurrentUser() user: JwtPayload, @Body() dto: { transactionId: string }) {
    return this.eventsService.confirmEventContribution(dto.transactionId, user.sub);
  }

  // Le caissier confirme avoir versé la cagnotte clôturée au bénéficiaire.
  @Post(':id/payout')
  confirmPayout(@CurrentUser() user: JwtPayload, @Param('id') id: string) {
    return this.eventsService.confirmPayout(id, user.sub);
  }

  @Post(':id/close')
  close(@CurrentUser() user: JwtPayload, @Param('id') id: string) {
    return this.eventsService.close(id, user.sub);
  }
}
