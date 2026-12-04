import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Put, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { JwtPayload } from '../auth/strategies/jwt.strategy';
import { NotificationsService } from './notifications.service';
import { RegisterPushTokenDto } from './dto/register-push-token.dto';

@UseGuards(JwtAuthGuard)
@Controller('notifications')
export class NotificationsController {
  constructor(private readonly notificationsService: NotificationsService) {}

  @Get()
  list(@CurrentUser() user: JwtPayload) {
    return this.notificationsService.listForUser(user.sub);
  }

  // Jeton Expo Push de l'appareil, après la permission accordée.
  @Put('push-token')
  @HttpCode(204)
  registerPushToken(@CurrentUser() user: JwtPayload, @Body() dto: RegisterPushTokenDto) {
    return this.notificationsService.registerPushToken(user.sub, dto.token);
  }

  // Déconnexion : l'appareil ne doit plus recevoir les push de ce compte.
  @Delete('push-token')
  @HttpCode(204)
  clearPushToken(@CurrentUser() user: JwtPayload) {
    return this.notificationsService.clearPushToken(user.sub);
  }

  @Patch(':id/read')
  markRead(@CurrentUser() user: JwtPayload, @Param('id') id: string) {
    return this.notificationsService.markRead(id, user.sub);
  }
}
