import { Module } from '@nestjs/common';
import { NotificationsModule } from '../notifications/notifications.module';
import { GroupsController } from './groups.controller';
import { GroupsService } from './groups.service';
import { RotationService } from './rotation.service';

@Module({
  imports: [NotificationsModule],
  controllers: [GroupsController],
  providers: [GroupsService, RotationService],
  exports: [GroupsService, RotationService],
})
export class GroupsModule {}
